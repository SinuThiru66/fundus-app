"""Shared projects (fundus.team) with two Fundus installations A and B against the fake Firebase (tests/fake_firebase.py,
rules mirrored in Python) – never network. A starts the team, B joins, locks, check-in, sync, expiry, collisions,
removing a member (new epoch)."""
import json
import subprocess
from datetime import timedelta

import pytest

from fundus import Store, cloud, team, team_db as tdb
from fundus import cloud_crypto as cc
from fundus import exhibits as ex
from fundus import package as pk
from fake_firebase import FakeFirebase
from test_exhibits import page, png_bytes, write

FAST = {"alg": "argon2id", "v": 1, "t": 1, "m": 8192, "p": 1}


@pytest.fixture
def env(tmp_path, monkeypatch):
    root = tmp_path / "Projects"
    root.mkdir()
    monkeypatch.setattr(ex, "PROJECTS_ROOT", root)
    monkeypatch.setattr(ex, "PUBLIC_URL", "http://fundus.test")
    monkeypatch.setattr(ex, "SKILL_DIR", tmp_path / "no-skill")
    monkeypatch.delenv("FUNDUS_CLOUD_DIR", raising=False)
    f = FakeFirebase()
    monkeypatch.setattr(cloud, "http", f)
    monkeypatch.setattr(cc, "KDF_VERSIONS", {1: FAST})
    a = Store(tmp_path / "a" / "fundus.sqlite")
    b = Store(tmp_path / "b" / "fundus.sqlite")
    c = Store(tmp_path / "c" / "fundus.sqlite")
    for s, email in ((a, "falk@example.invalid"), (b, "sinu@example.invalid"), (c, "chris@example.invalid")):
        cloud.connect(cloud.cloud_dir(s), email, f"passwort-{email}")
    # mutual contacts, confirmed (fingerprints compared by phone)
    for s, others in ((a, ["sinu@example.invalid", "chris@example.invalid"]), (b, ["falk@example.invalid"]),
                      (c, ["falk@example.invalid"])):
        cloud.lookup(cloud.cloud_dir(s), others)
        for o in others:
            cloud.set_contact(cloud.cloud_dir(s), o, "confirm")
    yield {"root": root, "a": a, "b": b, "c": c, "fb": f, "tmp": tmp_path}
    for s in (a, b, c):
        s.close()


def slide(store, root, rel, title, rgb):
    files = write(root, rel, page(title), png=png_bytes(rgb=rgb))
    return ex.register(store, files["html"], files["png"], find=False)


def _setup(env):
    a, root = env["a"], env["root"]
    r1 = slide(a, root, "Workshop/folien/markt.html", "Der Markt wächst", (200, 30, 30))
    r2 = slide(a, root, "Workshop/folien/kunden.html", "Kunden wollen mehr", (30, 200, 30))
    res = team.create(a, r1["project"], ["sinu@example.invalid"])
    return r1, r2, res


def test_create_uploads_everything_encrypted_and_invites(env):
    r1, r2, res = _setup(env)
    fbk = env["fb"]
    t = res["team"]
    assert res["uploaded"]["slides"] == 2 and res["invited"][0]["email"] == "sinu@example.invalid"
    doc = fbk.docs[f"cloud_teams/{t}"]
    assert doc["members"] == [doc["owner_uid"]] and doc["epoch"] == 1
    # Firebase sees no titles, no project name, no slide content
    dump = json.dumps({k: v for k, v in fbk.docs.items()}, default=str) + b"".join(fbk.blobs.values()).decode("latin-1")
    for secret in ("Der Markt wächst", "Kunden wollen mehr", "workshop", "Workshop"):
        assert secret not in dump
    items = [p for p in fbk.docs if p.startswith(f"cloud_teams/{t}/items/")]
    assert len(items) >= 3                                  # 2 slides + the set
    assert tdb.team_for_project(env["a"], r1["project"])["role"] == "owner"


def test_join_checkout_checkin_sync_round_trip(env):
    a, b, root = env["a"], env["b"], env["root"]
    r1, r2, res = _setup(env)
    t = res["team"]
    inv = team.invitations(b)["invitations"]
    assert inv[0]["team"] == t and inv[0]["from"] == "falk@example.invalid" and inv[0]["confirmed"] and "error" not in inv[0]
    acc = team.accept(b, t, project="workshop-b")
    assert acc["project"] == "workshop-b"
    assert sum(len(x["applied"]) for x in acc["sync"]["teams"]) >= 3
    gid = pk.global_id(a, r1["exhibit_id"])
    mine_b = pk.match(b, gid)
    assert mine_b is not None and mine_b["project"] == "workshop-b"
    # A's Fundus confirms the new member (signed member list), then B checks out; A cannot
    team.sync(a, t)
    assert team.checkout(b, gid)["status"] == "checked_out"
    with pytest.raises(team.LockedByTeam) as e:
        team.checkout(a, gid)
    assert "sinu@example.invalid" in str(e.value)
    # B edits (new local version) and checks in → head v2, lock free
    files = write(root, "Workshop-B/folien/markt.html", page("Der Markt wächst schneller"), png=png_bytes(rgb=(10, 10, 250)))
    ex.register(b, files["html"], files["png"], project="workshop-b", set_ref=str(mine_b["set_id"]), find=False)
    out = team.checkin(b, gid)
    assert out["status"] == "checked_in" and out["version"] == 2
    doc = env["fb"].docs[f"cloud_teams/{t}/items/{gid}"]
    assert doc["lock"] is None and doc["head"]["version"] == 2
    # A syncs: new version of its own slide (same global id), marked "new from Sinu"
    s = team.sync(a, t)
    applied = [x for x in s["teams"][0]["applied"] if x["gid"] == gid]
    assert applied and applied[0]["action"] == "new_version"
    row = a.db.execute("SELECT current_version FROM exhibit WHERE id = ?", (r1["exhibit_id"],)).fetchone()
    assert row[0] == 2
    assert tdb.get_item(a, t, gid)["new_from"] == "sinu@example.invalid"


def test_lock_expiry_and_release_expired_needs_confirm(env):
    a, b = env["a"], env["b"]
    r1, r2, res = _setup(env)
    t = res["team"]
    team.accept(b, t, project="workshop-b")
    team.sync(a, t)
    gid = pk.global_id(a, r1["exhibit_id"])
    team.checkout(b, gid)
    # B vanished, no heartbeat for 31 minutes: the lock expired
    lk = env["fb"].docs[f"cloud_teams/{t}/items/{gid}"]["lock"]
    lk["expires"] = lk["expires"] - timedelta(minutes=31)
    lk["since"] = lk["since"] - timedelta(minutes=31)
    team.sync(a, t)
    prev = team.release_expired(a, t)
    assert prev["preview"] and prev["expired"][0]["by"] == "sinu@example.invalid"
    assert env["fb"].docs[f"cloud_teams/{t}/items/{gid}"]["lock"] is not None
    done = team.release_expired(a, t, confirm=True, actor="Falk im Portal")
    assert done["released"] and env["fb"].docs[f"cloud_teams/{t}/items/{gid}"]["lock"] is None
    ev = tdb.events(a, t)
    assert any(e["kind"] == "release" and e["actor"] == "Falk im Portal" for e in ev)


def test_rules_refuse_foreign_checkin_and_double_lock(env):
    """Directly against the (mirrored) rules: only the lock holder checks in; version must rise by exactly 1."""
    a, b = env["a"], env["b"]
    r1, r2, res = _setup(env)
    t = res["team"]
    team.accept(b, t, project="workshop-b")
    team.sync(a, t)
    gid = pk.global_id(a, r1["exhibit_id"])
    team.checkout(a, gid)
    sess_b = cloud.Session.load(cloud.cloud_dir(b))
    doc, ut = sess_b.get_doc(f"cloud_teams/{t}/items/{gid}")
    head = {**doc["head"], "version": 2, "author_uid": sess_b.uid}
    with pytest.raises(cloud.HttpError) as e:
        sess_b.put(f"cloud_teams/{t}/items/{gid}", {"head": head, "lock": None}, mask=["head", "lock"])
    assert e.value.code == 403
    sess_a = cloud.Session.load(cloud.cloud_dir(a))
    doc, ut = sess_a.get_doc(f"cloud_teams/{t}/items/{gid}")
    with pytest.raises(cloud.HttpError):                   # +2 is refused even for the holder
        sess_a.put(f"cloud_teams/{t}/items/{gid}", {"head": {**doc["head"], "version": 3}, "lock": None}, mask=["head", "lock"])
    # a non-member cannot read anything
    sess_c = cloud.Session.load(cloud.cloud_dir(env["c"]))
    with pytest.raises(cloud.HttpError):
        sess_c.get_doc(f"cloud_teams/{t}")


def test_draft_collision_becomes_copy(env):
    a, b, root = env["a"], env["b"], env["root"]
    r1, r2, res = _setup(env)
    t = res["team"]
    team.accept(b, t, project="workshop-b")
    team.sync(a, t)
    gid = pk.global_id(a, r1["exhibit_id"])
    mine_b = pk.match(b, gid)
    # B renders offline (no lock) → draft
    tdb.upsert_item(b, t, gid, "slide", local_state="draft")
    files = write(root, "Workshop-B/folien/markt.html", page("Fassung Sinu"), png=png_bytes(rgb=(1, 2, 3)))
    ex.register(b, files["html"], files["png"], project="workshop-b", set_ref=str(mine_b["set_id"]), find=False)
    # meanwhile A checks out, changes, checks in (head v2)
    team.checkout(a, gid)
    files = write(root, "Workshop/folien/markt.html", page("Fassung Falk"), png=png_bytes(rgb=(9, 9, 9)))
    ex.register(a, files["html"], files["png"], find=False)
    assert team.checkin(a, gid)["version"] == 2
    # B's draft goes in as a copy, A's slide stays untouched
    out = team.checkin(b, gid)
    assert out["status"] == "conflict_copy" and out["copy"]["status"] == "checked_in"
    assert env["fb"].docs[f"cloud_teams/{t}/items/{gid}"]["head"]["version"] == 2
    assert f"cloud_teams/{t}/items/{out['copy_gid']}" in env["fb"].docs


def test_remove_member_new_epoch(env):
    a, b, c = env["a"], env["b"], env["c"]
    r1, r2, res = _setup(env)
    t = res["team"]
    team.accept(b, t, project="workshop-b")
    team.invite(a, t, ["chris@example.invalid"])
    team.accept(c, t, project="workshop-c")
    team.sync(a, t)
    gid = pk.global_id(a, r1["exhibit_id"])
    team.checkout(c, gid)
    prev = team.remove_member(a, t, "chris@example.invalid")
    assert prev["preview"] and prev["new_epoch"] == 2
    assert env["fb"].docs[f"cloud_teams/{t}"]["epoch"] == 1          # preview changes nothing
    out = team.remove_member(a, t, "chris@example.invalid", confirm=True)
    assert out["epoch"] == 2
    doc = env["fb"].docs[f"cloud_teams/{t}"]
    assert env["fb"].users["chris@example.invalid"]["uid"] not in doc["members"]
    assert "2" in doc["keys"][env["fb"].users["sinu@example.invalid"]["uid"]]
    assert "2" not in doc["keys"].get(env["fb"].users["chris@example.invalid"]["uid"], {})
    # the removed member's lock is free for the others now
    assert team.checkout(b, gid)["status"] == "checked_out"
    # and the removed member can no longer read the team
    err = team.sync(c, t)["errors"]
    assert err and err[0]["team"] == t


def test_invite_requires_confirmed_contact(env):
    a = env["a"]
    slide(a, env["root"], "Solo/folien/x.html", "Allein", (5, 5, 5))
    cloud.set_contact(cloud.cloud_dir(a), "chris@example.invalid", "unconfirm")
    with pytest.raises(PermissionError, match="bestätigt"):
        team.create(a, "solo", ["chris@example.invalid"])
