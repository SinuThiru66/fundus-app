"""A fake Firebase (Auth, Firestore REST, Storage v0) for Fundus Cloud and shared projects – never network.

Implements what fundus.cloud.Session uses: sign-in/up, token refresh, GET/PATCH/DELETE of documents (updateMask,
currentDocument.exists / .updateTime preconditions → 409/412 like Firestore), listing a (sub)collection, runQuery with one
field filter, Storage upload/download/delete. Every write is checked against a Python mirror of the security rules in
review-app/firestore.rules and storage.rules (cloud_users, cloud_directory, cloud_packages, cloud_teams/**,
cloud_team_invites) – a denied write raises HttpError(403, PERMISSION_DENIED) as the real service does. The real rules are
exercised separately against the Firebase emulator (tests/test_team_emulator.py).
"""
from __future__ import annotations

import itertools
import urllib.parse
from datetime import datetime, timedelta, timezone

from fundus import cloud
from fundus import firebase as fb

_tick = itertools.count(1)


def _now():
    return datetime.now(timezone.utc)


class Denied(Exception):
    pass


def _need(cond, why="rules"):
    if not cond:
        raise Denied(why)


class FakeFirebase:
    def __init__(self):
        self.users, self.docs, self.utime, self.blobs, self.calls = {}, {}, {}, {}, []
        self.clock_skew = timedelta(0)            # tests move "server time" forward to expire locks

    # ------------------------------------------------------------ plumbing
    def time(self):
        return _now() + self.clock_skew

    def _uid(self, headers):
        auth = (headers or {}).get("Authorization", "")
        tok = auth.split(" ", 1)[1] if " " in auth else ""
        assert tok.startswith("tok-"), "request without user token"
        return tok[4:]

    def _email(self, uid):
        return next((e for e, u in self.users.items() if u["uid"] == uid), None)

    def _err(self, code, msg):
        raise cloud.HttpError(code, msg)

    def _doc_json(self, path, d):
        return {"name": f"projects/p/databases/(default)/documents/{path}", "fields": fb.fields(d),
                "updateTime": self.utime.get(path)}

    def _touch(self, path):
        self.utime[path] = f"2026-12-05T00:00:00.{next(_tick):06d}Z"

    def __call__(self, method, url, *, body=None, data=None, headers=None, out=None, timeout=120, max_bytes=None):
        self.calls.append((method, url.split("?")[0]))
        u = urllib.parse.urlsplit(url)
        qs = urllib.parse.parse_qs(u.query)
        if url.startswith(cloud.ID_TK):
            op = u.path.rsplit(":", 1)[1]
            email, pw = body["email"], body["password"]
            if op == "signUp":
                if email in self.users:
                    self._err(400, "EMAIL_EXISTS")
                self.users[email] = {"uid": f"U{len(self.users) + 1}x", "pw": pw}
            elif email not in self.users or self.users[email]["pw"] != pw:
                self._err(400, "INVALID_LOGIN_CREDENTIALS")
            uid = self.users[email]["uid"]
            return {"localId": uid, "email": email, "idToken": f"tok-{uid}", "refreshToken": f"ref-{uid}", "expiresIn": "3600"}
        if url.startswith(cloud.SECURE_TOKEN):
            ref = urllib.parse.parse_qs(data.decode())["refresh_token"][0]
            return {"id_token": "tok-" + ref[4:], "refresh_token": ref, "expires_in": "3600"}
        if url.startswith(cloud.FS):
            return self._firestore(method, u, qs, body, headers)
        if url.startswith(cloud.ST):
            return self._storage(method, u, qs, data, headers, out)
        raise AssertionError(f"unexpected {method} {url}")

    # ------------------------------------------------------------ Firestore
    def _firestore(self, method, u, qs, body, headers):
        if u.path.endswith("documents:commit"):     # one masked update with an updateTime precondition (Session.put)
            import urllib.parse as _up
            w = body["writes"][0]
            name = w["update"]["name"]
            qs2 = {"updateMask.fieldPaths": w.get("updateMask", {}).get("fieldPaths", [])}
            for k, v in (w.get("currentDocument") or {}).items():
                qs2[f"currentDocument.{k}"] = [str(v).lower() if isinstance(v, bool) else v]
            self._firestore("PATCH", _up.urlparse("http://fake/v1/" + name), qs2, {"fields": w["update"]["fields"]}, headers)
            return {"writeResults": [{}]}
        uid = self._uid(headers)
        path = u.path.split("/documents", 1)[1].lstrip("/")
        if u.path.endswith("documents:runQuery"):
            q = body["structuredQuery"]
            coll, f = q["from"][0]["collectionId"], q["where"]["fieldFilter"]
            val = fb.dec(f["value"])
            rows = []
            for p, d in self.docs.items():
                if p.count("/") != 1 or not p.startswith(coll + "/"):
                    continue
                v = d.get(f["field"]["fieldPath"])
                if (val in (v or [])) if f["op"] == "ARRAY_CONTAINS" else v == val:
                    try:
                        self._read_rule(uid, p, d)
                    except Denied:
                        self._err(403, "PERMISSION_DENIED: list")
                    rows.append({"document": self._doc_json(p, d)})
            return rows
        segs = path.split("/")
        if method == "GET" and len(segs) % 2 == 1:           # list a collection
            out = []
            for p, d in sorted(self.docs.items()):
                if p.rsplit("/", 1)[0] == path:
                    try:
                        self._read_rule(uid, p, d)
                    except Denied:
                        self._err(403, "PERMISSION_DENIED: list")
                    out.append(self._doc_json(p, d))
            return {"documents": out}
        d = self.docs.get(path)
        if method == "GET":
            if d is None:
                self._err(404, "NOT_FOUND")
            try:
                self._read_rule(uid, path, d)
            except Denied:
                self._err(403, "PERMISSION_DENIED")
            return self._doc_json(path, d)
        if method == "DELETE":
            if d is not None:
                try:
                    self._delete_rule(uid, path, d)
                except Denied:
                    self._err(403, "PERMISSION_DENIED")
                del self.docs[path]
                self.utime.pop(path, None)
            return {}
        if method == "PATCH":
            new = {k: fb.dec(v) for k, v in body["fields"].items()}
            if qs.get("currentDocument.exists") == ["false"] and d is not None:
                self._err(409, "ALREADY_EXISTS")
            if qs.get("currentDocument.exists") == ["true"] and d is None:
                self._err(404, "NOT_FOUND")
            if "currentDocument.updateTime" in qs and (d is None or self.utime.get(path) != qs["currentDocument.updateTime"][0]):
                self._err(400, "FAILED_PRECONDITION")
            mask = qs.get("updateMask.fieldPaths")
            if mask:
                res = dict(d or {})
                for m in mask:
                    if "." in m:
                        top, key = m.split(".", 1)
                        key = key.strip("`")
                        res[top] = {**(res.get(top) or {}), key: new[top][key]}
                    elif m in new:
                        res[m] = new[m]
                    else:
                        res.pop(m, None)
            else:
                res = new
            try:
                self._write_rule(uid, path, d, res, mask)
            except Denied as e:
                self._err(403, f"PERMISSION_DENIED: {e}")
            self.docs[path] = res
            self._touch(path)
            return self._doc_json(path, res)
        raise AssertionError(f"unexpected {method} {path}")

    # ------------------------------------------------------------ rules (mirror of firestore.rules)
    def _team(self, t):
        return self.docs.get(f"cloud_teams/{t}") or {}

    def _member(self, uid, t):
        return uid in (self._team(t).get("members") or [])

    def _read_rule(self, uid, path, d):
        s = path.split("/")
        if s[0] == "cloud_users":
            _need(s[1] == uid)
        elif s[0] == "cloud_directory":
            pass
        elif s[0] == "cloud_packages":
            _need(uid == d["from_uid"] or uid in d["to_uids"])
        elif s[0] == "cloud_teams":
            if len(s) == 2:
                inv = self.docs.get(f"cloud_team_invites/{s[1]}_{uid}")
                _need(self._member(uid, s[1]) or (inv is not None and inv.get("state") == "open"))
            else:
                _need(self._member(uid, s[1]))
        elif s[0] == "cloud_team_invites":
            _need(d["to_uid"] == uid or d["from_uid"] == uid)
        else:
            raise Denied("no rule")

    def _delete_rule(self, uid, path, d):
        s = path.split("/")
        if s[0] == "cloud_packages":
            _need(d["from_uid"] == uid)
        elif s[0] == "cloud_teams":
            _need(self._team(s[1]).get("owner_uid") == uid)
        elif s[0] == "cloud_team_invites":
            _need(d["from_uid"] == uid or d["to_uid"] == uid)
        elif s[0] in ("cloud_users",):
            _need(s[1] == uid)
        else:
            raise Denied("no delete rule")

    def _soon(self, ts):
        return isinstance(ts, datetime) and abs(ts - self.time()) < timedelta(minutes=5)

    def _lock_ok(self, uid, lk):
        return (isinstance(lk, dict) and set(lk) <= {"uid", "email", "since", "expires"} and lk.get("uid") == uid
                and lk.get("email") == self._email(uid)
                and isinstance(lk.get("expires"), datetime) and self.time() < lk["expires"] <= self.time() + timedelta(minutes=125))

    def _lock_free(self, t, lk):
        return lk is None or lk["expires"] < self.time() or lk.get("uid") not in (self._team(t).get("members") or [])

    def _head_ok(self, uid, t, h, v):
        return (isinstance(h, dict) and set(h) <= {"version", "path", "size", "epoch", "author_uid", "at", "sig", "kind"}
                and h.get("version") == v and h.get("author_uid") == uid and h.get("epoch") == self._team(t).get("epoch")
                and isinstance(h.get("size"), int) and h["size"] <= 52428800 and self._soon(h.get("at")))

    @staticmethod
    def _changed(old, new):
        keys = set(old or {}) | set(new or {})
        return {k for k in keys if (old or {}).get(k) != (new or {}).get(k)}

    def _write_rule(self, uid, path, old, new, mask):
        s = path.split("/")
        coll = s[0]
        if coll == "cloud_users":
            _need(s[1] == uid)
            _need(set(new) <= {"email", "box_pk", "sign_pk", "fingerprint", "wrapped_pw", "wrapped_recovery", "kdf", "created",
                               "app", "kem_pk", "dsa_pk", "pq_binding", "fingerprint_pq", "wrapped_pq_pw"}, "cloud_users keys")
            _need(len(new.get("wrapped_pq_pw") or "") <= 1500, "wrapped_pq_pw size")
        elif coll == "cloud_directory":
            _need(new["uid"] == uid and (old is None or old["uid"] == uid))
            _need(set(new) <= {"uid", "box_pk", "sign_pk", "fingerprint", "updated", "kem_pk", "dsa_pk", "pq_binding",
                               "fingerprint_pq"}, "directory keys")
        elif coll == "cloud_packages":
            if old is None:
                _need(new["from_uid"] == uid)
            elif uid == old["from_uid"]:
                _need(mask == ["ready"])
            else:
                _need(uid in old["to_uids"] and mask == [f"picked_up.`{uid}`"])
        elif coll == "cloud_team_invites":
            self._invite_rule(uid, s[1], old, new)
        elif coll == "cloud_teams" and len(s) == 2:
            self._team_rule(uid, s[1], old, new)
        elif coll == "cloud_teams" and s[2] == "items":
            self._item_rule(uid, s[1], old, new)
        elif coll == "cloud_teams" and s[2] in ("media", "folders"):
            _need(self._member(uid, s[1]), "member")
            kind = "media" if s[2] == "media" else "folder"
            if old is None:
                _need(set(new) <= {"kind", "head", "removed", "meta_enc", "created_by"} and new["kind"] == kind
                      and self._head_ok(uid, s[1], new["head"], 1) and new["removed"] is False and new["created_by"] == uid)
            else:
                _need(self._changed(old, new) <= {"head", "removed", "meta_enc"}
                      and self._head_ok(uid, s[1], new["head"], old["head"]["version"] + 1), "media update")
        elif coll == "cloud_teams" and s[2] == "events":
            _need(old is None and self._member(uid, s[1]) and new.get("uid") == uid and self._soon(new.get("at"))
                  and new.get("kind") in ("checkin", "lock", "release", "delete", "member", "media")
                  and (new.get("gid") is None or (isinstance(new["gid"], str) and len(new["gid"]) <= 100)), "event")
        else:
            raise Denied(f"no rule for {path}")

    def _team_rule(self, uid, t, old, new):
        if old is None:
            _need(new["owner_uid"] == uid and new["members"] == [uid] and new["epoch"] == 1
                  and set(new["keys"]) <= {uid}, "team create")
            return
        ch = self._changed(old, new)
        if old["owner_uid"] == uid:
            _need(ch <= {"members", "epoch", "keys", "meta_enc", "members_sig"} and new["owner_uid"] == old["owner_uid"]
                  and new["epoch"] >= old["epoch"] and uid in new["members"], "owner update")
            return
        inv = self.docs.get(f"cloud_team_invites/{t}_{uid}")
        if uid not in old["members"]:
            _need(inv is not None and inv["to_uid"] == uid and inv["state"] == "open" and inv["epoch"] == old["epoch"]
                  and ch <= {"members", "keys"} and new["members"] == old["members"] + [uid]
                  and self._changed(old.get("keys"), new.get("keys")) <= {uid}, "join")
            return
        _need(ch <= {"members"} and new["members"] == [m for m in old["members"] if m != uid], "leave")

    def _item_rule(self, uid, t, old, new):
        _need(self._member(uid, t), "member")
        if old is None:
            _need(set(new) <= {"kind", "head", "lock", "deleted", "meta_enc", "created_by"}
                  and new["kind"] in ("slide", "deck", "set") and self._head_ok(uid, t, new["head"], 1)
                  and new.get("lock") is None and new.get("deleted") is False and new.get("created_by") == uid, "item create")
            return
        ch = self._changed(old, new)
        ol, nl = old.get("lock"), new.get("lock")
        checkout = ch <= {"lock"} and self._lock_free(t, ol) and self._lock_ok(uid, nl) and self._soon(nl.get("since"))
        beat = (ch <= {"lock"} and ol is not None and ol["uid"] == uid and self._lock_ok(uid, nl)
                and nl.get("since") == ol.get("since"))
        checkin = (ch <= {"head", "lock", "meta_enc"} and ol is not None and ol["uid"] == uid
                   and self._head_ok(uid, t, new.get("head"), old["head"]["version"] + 1) and nl is None)
        release = ch <= {"lock"} and nl is None and ol is not None and (ol["uid"] == uid or self._lock_free(t, ol))
        delete = (ch <= {"deleted", "lock"} and ol is not None and ol["uid"] == uid and new.get("deleted") is True
                  and nl is None)
        _need(checkout or beat or checkin or release or delete, "item update")

    def _invite_rule(self, uid, iid, old, new):
        if old is None:
            t = self._team(new["team"])
            _need(iid == f"{new['team']}_{new['to_uid']}" and t.get("owner_uid") == uid and new["from_uid"] == uid
                  and new["from_email"] == self._email(uid) and new["epoch"] == t.get("epoch") and new["state"] == "open"
                  and self._soon(new.get("created")), "invite create")
            return
        _need(old["to_uid"] == uid and old["state"] == "open" and self._changed(old, new) <= {"state"}
              and new["state"] in ("accepted", "declined"), "invite answer")

    # ------------------------------------------------------------ Storage
    def _storage(self, method, u, qs, data, headers, out):
        uid = self._uid({"Authorization": headers["Authorization"]})
        if method == "POST":
            name = qs["name"][0]
            if name.startswith("cloud_packages/"):
                pid = name.split("/")[1].split(".")[0]
                assert self.docs[f"cloud_packages/{pid}"]["from_uid"] == uid
            elif name.startswith("cloud_teams/"):
                t = name.split("/")[1]
                if not self._member(uid, t) or name in self.blobs:
                    self._err(403, "storage: not a member or exists")
            else:
                raise AssertionError(name)
            chunks = []
            while True:
                b = data.read(1 << 16)
                if not b:
                    break
                chunks.append(b)
            self.blobs[name] = b"".join(chunks)
            return {}
        name = urllib.parse.unquote(u.path.split("/o/", 1)[1])
        if name.startswith("cloud_teams/") and not self._member(uid, name.split("/")[1]):
            self._err(403, "storage: not a member")
        if name not in self.blobs:
            self._err(404, "Not Found")
        if method == "GET":
            with open(out, "wb") as f:
                f.write(self.blobs[name])
            return None
        if method == "DELETE":
            if name.startswith("cloud_teams/"):
                _ok = self._team(name.split("/")[1]).get("owner_uid") == uid
                if not _ok:
                    self._err(403, "storage: delete only by owner")
            del self.blobs[name]
            return {}
        raise AssertionError(method)
