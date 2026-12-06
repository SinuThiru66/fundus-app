"""Shared projects end-to-end against the Firebase emulator (Auth + Firestore + Storage with the REAL rules from
review-app/firestore.rules and storage.rules). Skipped in the normal suite; run with

    cd review-app && JAVA_HOME=~/.local/jdk PATH=~/.local/jdk/bin:$PATH firebase emulators:exec --project demo-fundus \
        --config firebase.emu.json --only auth,firestore,storage \
        "cd .. && FUNDUS_EMULATOR=1 .venv/bin/python -m pytest -q tests/test_team_emulator.py"

(firebase.emu.json: firestore 8780, storage 9199, auth 9099). Two/three local Fundus installations: create, invite,
accept, concurrent checkout, check-in, sync, collision, expired lock, removing a member – and direct rule probes."""
import os
from datetime import datetime, timedelta, timezone

import pytest

pytestmark = pytest.mark.skipif(not os.environ.get("FUNDUS_EMULATOR"), reason="needs the Firebase emulator (FUNDUS_EMULATOR=1)")

from fundus import Store, cloud, team, team_db as tdb  # noqa: E402
from fundus import cloud_crypto as cc  # noqa: E402
from fundus import exhibits as ex  # noqa: E402
from fundus import package as pk  # noqa: E402
from test_exhibits import page, png_bytes, write  # noqa: E402

FAST = {"alg": "argon2id", "v": 1, "t": 1, "m": 8192, "p": 1}


@pytest.fixture
def env(tmp_path, monkeypatch):
    import urllib.request
    run = datetime.now().strftime("%H%M%S%f")
    monkeypatch.setattr(cloud, "ID_TK", "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:")
    monkeypatch.setattr(cloud, "SECURE_TOKEN", "http://127.0.0.1:9099/securetoken.googleapis.com/v1/token")
    monkeypatch.setattr(cloud, "FS", "http://127.0.0.1:8780/v1/")
    monkeypatch.setattr(cloud, "ST", "http://127.0.0.1:9199/v0/b/")
    monkeypatch.setattr(cloud, "PROJECT", "demo-fundus")
    monkeypatch.setattr(cloud, "BUCKET", "demo-fundus.appspot.com")
    monkeypatch.setattr(cc, "KDF_VERSIONS", {1: FAST})
    root = tmp_path / "Projects"
    root.mkdir()
    monkeypatch.setattr(ex, "PROJECTS_ROOT", root)
    monkeypatch.setattr(ex, "PUBLIC_URL", "http://fundus.test")
    monkeypatch.setattr(ex, "SKILL_DIR", tmp_path / "no-skill")
    monkeypatch.delenv("FUNDUS_CLOUD_DIR", raising=False)
    stores, emails = {}, {}
    for k in ("a", "b", "c"):
        stores[k] = Store(tmp_path / k / "fundus.sqlite")
        emails[k] = f"{k}{run}@example.invalid"
        cloud.connect(cloud.cloud_dir(stores[k]), emails[k], f"passwort-{k}-{run}")
    for k, others in (("a", ["b", "c"]), ("b", ["a"]), ("c", ["a"])):
        cloud.lookup(cloud.cloud_dir(stores[k]), [emails[o] for o in others])
        for o in others:
            cloud.set_contact(cloud.cloud_dir(stores[k]), emails[o], "confirm")
    yield {"root": root, **stores, "email": emails}
    for s in stores.values():
        s.close()


def slide(store, root, rel, title, rgb):
    files = write(root, rel, page(title), png=png_bytes(rgb=rgb))
    return ex.register(store, files["html"], files["png"], find=False)


def test_full_flow_with_real_rules(env):
    a, b, c, root, em = env["a"], env["b"], env["c"], env["root"], env["email"]
    r1 = slide(a, root, "Workshop/folien/markt.html", "Der Markt wächst", (200, 30, 30))
    slide(a, root, "Workshop/folien/kunden.html", "Kunden wollen mehr", (30, 200, 30))
    res = team.create(a, r1["project"], [em["b"]])
    t = res["team"]
    assert res["uploaded"]["slides"] == 2
    # B sees and accepts the invitation; the rules let B add only itself
    inv = team.invitations(b)["invitations"]
    assert inv and inv[0]["team"] == t and "error" not in inv[0], inv
    acc = team.accept(b, t, project="workshop-b")
    assert not any(x["errors"] for x in acc["sync"]["teams"]), acc
    team.sync(a, t)                      # owner signs the new member list
    gid = pk.global_id(a, r1["exhibit_id"])
    # concurrent checkout: B first, A is refused by the rules / compare-and-set
    assert team.checkout(b, gid)["status"] == "checked_out"
    with pytest.raises(team.LockedByTeam):
        team.checkout(a, gid)
    mine_b = pk.match(b, gid)
    files = write(root, "Workshop-B/folien/markt.html", page("Der Markt wächst schneller"), png=png_bytes(rgb=(10, 10, 250)))
    ex.register(b, files["html"], files["png"], project="workshop-b", set_ref=str(mine_b["set_id"]), find=False)
    assert team.checkin(b, gid)["version"] == 2
    s = team.sync(a, t)
    assert [x for x in s["teams"][0]["applied"] if x["gid"] == gid], s
    # C (not a member) can read nothing
    sess_c = cloud.Session.load(cloud.cloud_dir(c))
    with pytest.raises(cloud.HttpError) as e:
        sess_c.get_doc(f"cloud_teams/{t}")
    assert e.value.code == 403
    # direct rule probes: B cannot check in without the lock, nor jump versions, nor change members
    sess_b = cloud.Session.load(cloud.cloud_dir(b))
    doc, ut = sess_b.get_doc(f"cloud_teams/{t}/items/{gid}")
    now = datetime.now(timezone.utc).replace(microsecond=0)
    with pytest.raises(cloud.HttpError):
        sess_b.put(f"cloud_teams/{t}/items/{gid}", {"head": {**doc["head"], "version": 3, "author_uid": sess_b.uid, "at": now},
                                                    "lock": None}, mask=["head", "lock"])
    with pytest.raises(cloud.HttpError):
        sess_b.put(f"cloud_teams/{t}", {"members": [sess_b.uid]}, mask=["members"])
    with pytest.raises(cloud.HttpError):          # a lock longer than 2 hours
        sess_b.put(f"cloud_teams/{t}/items/{gid}", {"lock": {"uid": sess_b.uid, "email": em["b"], "since": now,
                                                             "expires": now + timedelta(hours=3)}}, mask=["lock"])
    # invite C, C joins, owner removes C → new epoch; C's lock becomes free for B
    team.invite(a, t, [em["c"]])
    team.accept(c, t, project="workshop-c")
    team.sync(a, t)
    team.checkout(c, gid)
    out = team.remove_member(a, t, em["c"], confirm=True)
    assert out["epoch"] == 2
    assert team.checkout(b, gid)["status"] == "checked_out"
    with pytest.raises(cloud.HttpError):
        sess_c.get_doc(f"cloud_teams/{t}/items/{gid}")
    # B checks in under the new epoch; A can read it
    files = write(root, "Workshop-B/folien/markt.html", page("Epoche zwei"), png=png_bytes(rgb=(5, 99, 5)))
    ex.register(b, files["html"], files["png"], project="workshop-b", set_ref=str(mine_b["set_id"]), find=False)
    assert team.checkin(b, gid)["version"] == 3
    s = team.sync(a, t)
    assert not s["teams"][0]["errors"], s
    # the storage rules: a non-member cannot download a version
    with pytest.raises(cloud.HttpError):
        sess_c.download(f"cloud_teams/{t}/{gid}/v3.bin", env["root"] / "x.bin")


def test_expired_lock_release_with_real_rules(env):
    a, b, root, em = env["a"], env["b"], env["root"], env["email"]
    r1 = slide(a, root, "Solo/folien/x.html", "Eins", (1, 2, 3))
    t = team.create(a, r1["project"], [em["b"]])["team"]
    team.accept(b, t, project="solo-b")
    team.sync(a, t)
    gid = pk.global_id(a, r1["exhibit_id"])
    # B takes a lock that expires in 1 second (allowed: ≤ 2 h), then vanishes
    sess_b = cloud.Session.load(cloud.cloud_dir(b))
    doc, ut = sess_b.get_doc(f"cloud_teams/{t}/items/{gid}")
    now = datetime.now(timezone.utc)
    sess_b.put(f"cloud_teams/{t}/items/{gid}", {"lock": {"uid": sess_b.uid, "email": em["b"], "since": now,
                                                         "expires": now + timedelta(seconds=1)}}, mask=["lock"], update_time=ut)
    import time
    time.sleep(2)
    prev = team.release_expired(a, t)
    assert prev["preview"] and prev["expired"]
    done = team.release_expired(a, t, confirm=True, actor="test")
    assert done["released"]
    assert team.checkout(a, gid)["status"] == "checked_out"


def test_legacy_pq_rotation_with_real_rules(env):
    """Finding M3 against the real rules: a team member whose record still has the format-1 wrapped_pq rotates its PQ keys
    on connect (compare-and-set + field delete pass the rules), and still opens the team's epoch key sealed to the old
    ML-KEM key (kem_sk_prev)."""
    import json as _json
    import shutil
    from fundus import firebase as fb
    a, b, root, em = env["a"], env["b"], env["root"], env["email"]
    r1 = slide(a, root, "Rot/folien/eins.html", "Eins", (10, 20, 30))
    t = team.create(a, r1["project"], [em["b"]])["team"]
    team.accept(b, t, project="rot-b")
    team.sync(a, t)
    cb = cloud.cloud_dir(b)
    old = _json.loads((cb / "identity.json").read_text())
    # make B's record a 0.3.5–0.3.7.1 one (admin write, the rules no longer allow wrapped_pq)
    url = f"{cloud.FS}projects/{cloud.PROJECT}/databases/(default)/documents/cloud_users/{old['uid']}"
    cloud.http("PATCH", url + "?updateMask.fieldPaths=wrapped_pq&updateMask.fieldPaths=wrapped_pq_pw",
               body={"fields": fb.fields({"wrapped_pq": cloud.pq.legacy_wrap_pq(old)})}, headers={"Authorization": "Bearer owner"})
    cloud.disconnect(cb)
    shutil.rmtree(cb / "teams", ignore_errors=True)                  # a fresh machine: no cached epoch keys
    r = cloud.connect(cb, em["b"], f"passwort-b-{em['b'][1:].split('@')[0]}")
    assert r["pq_keys"] == "rotated"
    rec = cloud.http("GET", url, headers={"Authorization": "Bearer owner"})["fields"]
    assert "wrapped_pq" not in rec and "wrapped_pq_pw" in rec
    new = _json.loads((cb / "identity.json").read_text())
    assert new["kem_pk"] != old["kem_pk"] and new["kem_sk_prev"] == [old["kem_sk"]]
    out = team.sync(b, t)
    assert not out["errors"] and not any(x["errors"] for x in out["teams"]), out
    out = team.sync(a, t)
    assert not out["errors"] and not any(x["errors"] for x in out["teams"]), out
