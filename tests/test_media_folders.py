"""Mediathek folders (nested albums) and folders shared over Fundus Cloud (fundus.media_share): tree, filter with
subfolders, writable received folders (0.3.5), package round trip with a fake transport, rights never widened,
incremental sync (additions, metadata updates, removals), splitting, the cloud path with the fake Firebase – never
network."""
import json
import zipfile

import pytest
from PIL import Image

from fundus import Store, media_share as ms, photos


@pytest.fixture(autouse=True)
def _env(monkeypatch):
    monkeypatch.delenv("FUNDUS_PHOTO_DIR", raising=False)     # every store keeps its photos next to its database
    monkeypatch.setenv("FUNDUS_SENDER_NAME", "Falk")
    yield


def _store(tmp_path, name):
    d = tmp_path / name
    d.mkdir()
    return Store(d / "fundus.sqlite")


def _jpeg(path, rgb):
    im = Image.new("RGB", (900, 600), rgb)
    for x in range(0, 900, 40):
        for y in range(0, 600, 9):
            im.putpixel((x, y), (255 - rgb[0], 255 - rgb[1], 255 - rgb[2]))
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path, "JPEG")
    return path


def _import(st, tmp_path, rgbs, **kw):
    files = [_jpeg(tmp_path / "in" / f"p{'-'.join(map(str, c))}.jpg", c) for c in rgbs]
    return photos.import_paths(st, files, **kw)["ids"]


# ------------------------------------------------------------------ folders
def test_folder_tree_nesting_filter_and_delete(tmp_path):
    st = _store(tmp_path, "a")
    ids = _import(st, tmp_path, [(10, 20, 30), (200, 40, 40), (40, 200, 40)], album="Institut/Mitarbeitende")
    inst = photos.folder_path_id(st, "Institut")
    staff = photos.folder_path_id(st, "Institut/Mitarbeitende")
    assert photos._group(st, staff)["parent_id"] == inst
    alumni = photos.create_group(st, "album", "Alumni", parent_id=inst)["id"]
    photos.add_to_group(st, alumni, [ids[0]])
    photos.add_to_group(st, inst, [ids[1]])           # a photo can be in several folders
    tree = photos.folder_tree(st)
    top = next(t for t in tree if t["id"] == inst)
    assert {c["title"] for c in top["children"]} == {"Mitarbeitende", "Alumni"}
    assert top["n"] == 1 and top["n_total"] == 3      # distinct photos with subfolders
    # filter: folder with subfolders, or only directly inside
    assert photos.search(st, group=inst, purpose="all")["total"] == 3
    assert photos.search(st, group=inst, purpose="all", subfolders=False)["total"] == 1
    assert photos.search(st, group="Institut/Mitarbeitende", purpose="all")["total"] == 3
    assert [x["title"] for x in photos.folder_path(st, staff)] == ["Institut", "Mitarbeitende"]
    # move and cycles
    with pytest.raises(ValueError):
        photos.update_group(st, inst, parent_id=staff)
    photos.update_group(st, alumni, parent_id=None, title="Ehemalige")
    assert photos._group(st, alumni)["parent_id"] is None
    photos.move_to_group(st, inst, alumni, [ids[1]])
    assert photos.search(st, group=alumni, purpose="all")["total"] == 2
    # delete: folder and subfolders, never the photos
    r = photos.delete_group(st, inst)
    assert set(r["folders"]) == {inst, staff}
    assert st.db.execute("SELECT COUNT(*) FROM photo").fetchone()[0] == 3
    st.close()


def test_survey_cannot_nest(tmp_path):
    st = _store(tmp_path, "a")
    s = photos.create_group(st, "survey", "Feldstudie")["id"]
    with pytest.raises(ValueError):
        photos.create_group(st, "album", "Unter", parent_id=s)
    with pytest.raises(ValueError):
        photos.create_group(st, "survey", "X", parent_id=photos.create_group(st, "album", "Ordner")["id"])
    st.close()


# ------------------------------------------------------------------ sharing: fake transport
class Wire:
    """Fake transport: 'sends' a package by receiving it at every recipient store right away."""

    def __init__(self, receivers):
        self.receivers, self.sent = receivers, []

    def __call__(self, path, manifest, recipients, progress=None):
        self.sent.append({"manifest": manifest, "names": zipfile.ZipFile(path).namelist(), "recipients": recipients})
        for email in recipients:
            self.receivers[email].last = ms.receive(self.receivers[email].store, path, sender="falk@example.invalid")
        return {"package_id": manifest["package_id"]}


class Peer:
    def __init__(self, store):
        self.store, self.last = store, None


def _setup_share(tmp_path, usage="publication", purpose="internal"):
    a, b = _store(tmp_path, "a"), _store(tmp_path, "b")
    ids = _import(a, tmp_path, [(10, 20, 30), (200, 40, 40)], album="Institut/Mitarbeitende", usage=usage)
    inst = photos.folder_path_id(a, "Institut")
    wire = Wire({"anna@example.invalid": Peer(b)})
    sh = ms.create(a, inst, ["anna@example.invalid"], purpose=purpose, confirm_rights=True)
    return a, b, ids, inst, wire, sh


def test_roundtrip_creates_writable_copy_and_keeps_rights(tmp_path):
    a, b, ids, inst, wire, sh = _setup_share(tmp_path, usage="teaching")
    photos.update(a, ids[0], {"faces": "yes", "consent": "unknown", "credit": "Uni X Website"})
    photos.set_tags(a, ids[0], add=[{"dim": "keyword", "value": "portrait"}])
    r = ms.sync(a, sh["id"], send=wire)
    assert r["new"] == 2 and len(r["packages"]) == 1
    names = wire.sent[0]["names"]
    assert any(n.endswith(".orig.jpg") for n in names) and any(n.endswith(".thumb.jpg") for n in names)
    got = wire.receivers["anna@example.invalid"].last
    assert got["new"] == 2
    root = b.db.execute("SELECT * FROM photo_group WHERE id = ?", (got["folder"],)).fetchone()
    assert root["title"] == "Institut – von falk@example.invalid" and root["received_from"]
    sub = b.db.execute("SELECT * FROM photo_group WHERE parent_id = ?", (root["id"],)).fetchone()
    assert sub["title"] == "Mitarbeitende"
    p = b.db.execute("SELECT * FROM photo WHERE sha = (SELECT sha FROM photo WHERE id = ?)", (ids[0],)).fetchone()
    p = b.db.execute("SELECT * FROM photo WHERE sha = ?", (a.db.execute("SELECT sha FROM photo WHERE id = ?", (ids[0],)).fetchone()[0],)).fetchone()
    assert (p["usage"], p["consent"], p["faces"], p["credit"]) == ("teaching", "unknown", "yes", "Uni X Website")
    assert p["received_from"] == "falk@example.invalid"
    assert photos.file_path(b, p["sha"], "slide.jpg").is_file()
    assert ("keyword", "portrait") in {(t["dim"], t["value"]) for t in photos.get(b, p["id"])["tags"]}
    # the copy is writable (0.3.5): rename it, add a photo to it, set the title
    photos.update_group(b, root["id"], title="Mein Institut")
    photos.update_group(b, sub["id"], title="Meine Mitarbeitenden")
    photos.add_to_group(b, root["id"], [p["id"]])
    assert photos.groups(b, root["id"])[0]["n"] == 1                 # directly inside
    assert photos.update(b, p["id"], {"title": "Eigene Überschrift des Empfängers"})["title"] == "Eigene Überschrift des Empfängers"
    # rights stay narrower-only, credit stays (the copy is writable, not editable by the sender)
    with pytest.raises(PermissionError):
        photos.update(b, p["id"], {"usage": "publication"})
    with pytest.raises(PermissionError):
        photos.update(b, p["id"], {"credit": "ich"})
    assert photos.update(b, p["id"], {"usage": "internal"})["usage"] == "internal"
    assert photos.search(b, group=root["id"], purpose="all")["total"] == 2
    a.close(); b.close()


def test_incremental_sync_adds_updates_and_marks_removals(tmp_path):
    a, b, ids, inst, wire, sh = _setup_share(tmp_path)
    ms.sync(a, sh["id"], send=wire)
    assert ms.plan(a, sh["id"])["new"] == []                       # nothing pending after a sync
    assert ms.sync(a, sh["id"], send=wire)["packages"] == []
    # addition in a subfolder, rights narrowed, one removed
    new = _import(a, tmp_path, [(90, 90, 200)], album="Institut/Neu")
    photos.update(a, ids[0], {"usage": "internal"})
    staff = photos.folder_path_id(a, "Institut/Mitarbeitende")
    photos.remove_from_group(a, staff, [ids[1]])
    pl = ms.plan(a, sh["id"])
    assert len(pl["new"]) == 1 and len(pl["changed"]) == 1 and len(pl["removed"]) == 1 and pl["tree_changed"]
    r = ms.sync(a, sh["id"], send=wire)
    names = wire.sent[-1]["names"]
    sha_changed = a.db.execute("SELECT sha FROM photo WHERE id = ?", (ids[0],)).fetchone()[0]
    assert not any(sha_changed in n for n in names)               # metadata only, no files again
    got = wire.receivers["anna@example.invalid"].last
    assert got["new"] == 1 and got["removed"] == 1 and got["updated"] == 1
    assert b.db.execute("SELECT usage FROM photo WHERE sha = ?", (sha_changed,)).fetchone()[0] == "internal"
    removed_sha = a.db.execute("SELECT sha FROM photo WHERE id = ?", (ids[1],)).fetchone()[0]
    rp = b.db.execute("SELECT id FROM photo WHERE sha = ?", (removed_sha,)).fetchone()
    assert rp, "removal by the sender never deletes the photo"
    assert b.db.execute("SELECT removed_by_sender_at FROM photo_group_item WHERE photo_id = ?", (rp[0],)).fetchone()[0]
    root = got["folder"]
    titles = {r[0] for r in b.db.execute("SELECT title FROM photo_group WHERE parent_id = ?", (root,))}
    assert titles == {"Mitarbeitende", "Neu"}
    assert photos.search(b, group=root, purpose="all")["total"] == 2       # removed entry hidden from the folder
    # sender widens rights again: the recipient keeps the narrower value
    photos.update(a, ids[0], {"usage": "publication"})
    ms.sync(a, sh["id"], send=wire)
    assert b.db.execute("SELECT usage FROM photo WHERE sha = ?", (sha_changed,)).fetchone()[0] == "internal"
    assert r["new"] == 1
    a.close(); b.close()


def test_second_package_keeps_copy_caption_but_takes_narrower_rights(tmp_path):
    a, b, ids, inst, wire, sh = _setup_share(tmp_path)
    a.db.execute("UPDATE photo SET caption_de = ? WHERE id = ?", ("Beschreibung des Absenders", ids[0]))
    a.db.commit()
    ms.sync(a, sh["id"], send=wire)                                     # first package: both photos arrive
    sha0 = a.db.execute("SELECT sha FROM photo WHERE id = ?", (ids[0],)).fetchone()[0]
    rb = b.db.execute("SELECT * FROM photo WHERE sha = ?", (sha0,)).fetchone()
    assert rb["caption_de"] == "Beschreibung des Absenders"
    # sender changes the caption of the existing item and narrows usage, and adds a new item
    a.db.execute("UPDATE photo SET caption_de = ? WHERE id = ?", ("Neue Beschreibung des Absenders", ids[0]))
    a.db.commit()
    photos.update(a, ids[0], {"usage": "internal"})
    new = _import(a, tmp_path, [(7, 130, 200)], album="Institut/Mitarbeitende")
    r = ms.sync(a, sh["id"], send=wire)
    assert r["new"] == 1 and r["packages"]                            # the new item went out
    rb = b.db.execute("SELECT * FROM photo WHERE sha = ?", (sha0,)).fetchone()
    assert rb["caption_de"] == "Beschreibung des Absenders"            # the copy keeps its own caption
    assert rb["usage"] == "internal"                                   # the narrower rights still apply
    assert b.db.execute("SELECT COUNT(*) FROM photo").fetchone()[0] == 3
    new_sha = a.db.execute("SELECT sha FROM photo WHERE id = ?", (new[0],)).fetchone()[0]
    assert b.db.execute("SELECT 1 FROM photo WHERE sha = ?", (new_sha,)).fetchone()
    root = wire.receivers["anna@example.invalid"].last["folder"]
    sub = b.db.execute("SELECT id FROM photo_group WHERE parent_id = ?", (root,)).fetchone()
    assert photos.search(b, group=sub[0], purpose="all")["total"] == 3
    a.close(); b.close()


def test_unconfirmed_sender_gets_narrowest_rights_and_no_confirmed_captions(tmp_path):
    """Security review Dec 2026: a package of an unconfirmed sender never lands as usable content – consent unknown,
    usage internal, status new, tags proposed, so neither teaching nor external searches return it."""
    a, b, ids, inst, wire, sh = _setup_share(tmp_path, usage="publication")
    for i in ids:
        photos.update(a, i, {"consent": "yes", "faces": "no"})
    a.db.execute("UPDATE photo SET status = 'confirmed'")
    a.db.commit()
    photos.set_tags(a, ids[0], add=[{"dim": "keyword", "value": "portrait"}])
    a.db.execute("UPDATE photo_tag SET state = 'confirmed'")
    a.db.commit()
    parts = ms.build(a, sh["id"], tmp_path / "out")
    got = ms.receive(b, parts[0]["path"], sender="mallory@example.invalid", confirmed=False)
    assert got["new"] == 2 and got["confirmed"] is False
    rows = b.db.execute("SELECT * FROM photo").fetchall()
    assert {(r["consent"], r["usage"], r["status"]) for r in rows} == {("unknown", "internal", "new")}
    assert {r[0] for r in b.db.execute("SELECT state FROM photo_tag")} <= {"proposed"}
    n_ext = b.db.execute(f"SELECT COUNT(*) FROM photo p WHERE {photos.cleared_sql('external')}").fetchone()[0]
    n_teach = b.db.execute(f"SELECT COUNT(*) FROM photo p WHERE {photos.cleared_sql('teaching')}").fetchone()[0]
    assert n_ext == 0 and n_teach == 0
    # the same package from a confirmed sender keeps the sender's rights
    c = _store(tmp_path, "c")
    ms.receive(c, parts[0]["path"], sender="falk@example.invalid")
    assert {(r["consent"], r["usage"]) for r in c.db.execute("SELECT consent, usage FROM photo")} == {("yes", "publication")}
    a.close(); b.close(); c.close()


def test_dedupe_with_own_photo_takes_stricter_rights_only(tmp_path):
    a, b, ids, inst, wire, sh = _setup_share(tmp_path, usage="internal")
    # the recipient already has the same file as own photo, cleared for publication
    own = _import(b, tmp_path, [(10, 20, 30)])[0]
    assert photos.get(b, own)["usage"] == "publication"
    ms.sync(a, sh["id"], send=wire)
    got = wire.receivers["anna@example.invalid"].last
    assert got["existing"] == 1 and got["new"] == 1
    assert got["narrowed"] and got["narrowed"][0]["own"] and got["narrowed"][0]["fields"] == ["usage"]
    row = b.db.execute("SELECT usage, received_from FROM photo WHERE id = ?", (own,)).fetchone()
    assert row["usage"] == "internal" and row["received_from"] is None    # still own, but narrower
    assert b.db.execute("SELECT COUNT(*) FROM photo").fetchone()[0] == 2  # no duplicate
    a.close(); b.close()


def test_check_warns_and_purpose_filters(tmp_path):
    a = _store(tmp_path, "a")
    ids = _import(a, tmp_path, [(1, 2, 3), (50, 60, 70), (200, 10, 10)], album="Leute")
    photos.update(a, ids[0], {"usage": "internal"})
    photos.update(a, ids[1], {"consent": "no"})
    g = photos.folder_path_id(a, "Leute")
    c = ms.check(a, g, "internal")
    assert c["count"] == 2 and c["refused_consent"] == 1              # consent 'no' never travels
    assert c["restricted_count"] >= 1 and "usage_internal" in c["restricted"][0]["reasons"]
    assert ms.check(a, g, "external")["excluded_by_purpose"] >= 1
    r = ms.create(a, g, ["x@example.invalid"])
    assert r["needs_confirmation"]
    with pytest.raises(ValueError):
        ms.create(a, photos.create_group(a, "survey", "S")["id"], ["x@example.invalid"], confirm_rights=True)
    a.close()


def test_left_share_is_not_filed_again(tmp_path):
    a, b, ids, inst, wire, sh = _setup_share(tmp_path)
    ms.sync(a, sh["id"], send=wire)
    root = wire.receivers["anna@example.invalid"].last["folder"]
    photos.delete_group(b, root)
    _import(a, tmp_path, [(5, 5, 250)], album="Institut")
    ms.sync(a, sh["id"], send=wire)
    assert wire.receivers["anna@example.invalid"].last.get("left")
    assert not b.db.execute("SELECT 1 FROM photo_group WHERE received_from IS NOT NULL").fetchone()
    a.close(); b.close()


def test_large_shares_are_split(tmp_path, monkeypatch):
    a, b, ids, inst, wire, sh = _setup_share(tmp_path)
    monkeypatch.setattr(ms, "MAX_PACKAGE_BYTES", 1)                    # every item its own package
    r = ms.sync(a, sh["id"], send=wire)
    assert len(r["packages"]) == 2
    assert [p["manifest"]["share"]["part"] for p in wire.sent] == [1, 2]
    assert b.db.execute("SELECT COUNT(*) FROM photo").fetchone()[0] == 2
    a.close(); b.close()


def test_sync_due_debounces(tmp_path, monkeypatch):
    a, b, ids, inst, wire, sh = _setup_share(tmp_path)
    assert ms.sync_due(a, send=wire)["synced"]                        # first send goes at once
    _import(a, tmp_path, [(7, 140, 7)], album="Institut")
    assert ms.sync_due(a, send=wire)["waiting"] == [sh["id"]]          # folder just changed
    monkeypatch.setattr(ms, "DEBOUNCE_SECONDS", 0)
    monkeypatch.setattr(ms, "MIN_INTERVAL_SECONDS", 0)
    assert ms.sync_due(a, send=wire)["synced"][0]["new"] == 1
    a.close(); b.close()


def test_receive_rejects_tampered_original(tmp_path):
    a, b, ids, inst, wire, sh = _setup_share(tmp_path)
    out = tmp_path / "pk"
    part = ms.build(a, sh["id"], out)[0]
    bad = tmp_path / "bad.zip"
    with zipfile.ZipFile(part["path"]) as zin, zipfile.ZipFile(bad, "w") as zout:
        for n in zin.namelist():
            data = zin.read(n)
            zout.writestr(n, data + b"x" if ".orig." in n else data)
    with pytest.raises(ValueError):
        ms.receive(b, bad, sender="falk@example.invalid")
    with zipfile.ZipFile(part["path"]) as zin, zipfile.ZipFile(bad, "w") as zout:
        for n in zin.namelist():
            zout.writestr(n, zin.read(n))
        zout.writestr("../evil.sh", "x")
    with pytest.raises(ValueError):
        ms.receive(b, bad, sender="falk@example.invalid")
    a.close(); b.close()


# ------------------------------------------------------------------ the real cloud path with the fake Firebase
def test_cloud_send_and_poll_media_package(tmp_path, monkeypatch):
    from test_cloud import FAST, FakeFirebase
    from fundus import cloud, cloud_crypto as cc
    f = FakeFirebase()
    monkeypatch.setattr(cloud, "http", f)
    monkeypatch.setattr(cc, "KDF_VERSIONS", {1: FAST})
    monkeypatch.delenv("FUNDUS_CLOUD_DIR", raising=False)
    a, b = _store(tmp_path, "a"), _store(tmp_path, "b")
    cloud.connect(cloud.cloud_dir(a), "falk@example.invalid", "ein langes Passwort 1")
    cloud.connect(cloud.cloud_dir(b), "anna@example.invalid", "ein langes Passwort 2")
    _import(a, tmp_path, [(10, 20, 30), (200, 40, 40)], album="Institut")
    g = photos.folder_path_id(a, "Institut")
    sh = ms.create(a, g, ["anna@example.invalid"], confirm_rights=True)
    r = ms.sync(a, sh["id"])
    assert r["packages"][0]["package_id"]
    # security review Dec 2026: media of an unconfirmed sender are held in the mailbox, nothing is filed
    polled = cloud.poll(b)
    assert not polled["received"] and polled["held"][0]["state"] == "held_unconfirmed" and not polled["errors"]
    assert b.db.execute("SELECT COUNT(*) FROM photo").fetchone()[0] == 0
    pid = r["packages"][0]["package_id"]
    assert not (f.docs[f"cloud_packages/{pid}"].get("picked_up") or {})
    n_downloads = len(f.downloads)
    assert cloud.poll(b)["held"] == [] and len(f.downloads) == n_downloads       # no new download while it waits
    cloud.set_contact(cloud.cloud_dir(b), "falk@example.invalid", "confirm")
    polled = cloud.poll(b)
    assert polled["received"] and not polled["errors"] and polled["received"][0]["confirmed"] is True
    assert b.db.execute("SELECT COUNT(*) FROM photo WHERE received_from = 'falk@example.invalid'").fetchone()[0] == 2
    assert b.db.execute("SELECT title FROM photo_group WHERE received_from IS NOT NULL AND parent_id IS NULL").fetchone()[0] \
        == "Institut – von falk@example.invalid"
    a.close(); b.close()


# ------------------------------------------------------------------ MCP and portal API
def test_mcp_folders_and_share(tmp_path, monkeypatch):
    import json as _j
    from fundus import mcp_server as m
    monkeypatch.setenv("FUNDUS_CLOUD_DIR", str(tmp_path / "nocloud"))
    st = _store(tmp_path, "a")
    m.configure(st.path)
    try:
        f = _jpeg(tmp_path / "in" / "staff.jpg", (30, 60, 90))
        out = _j.loads(m.fundus_photo_import([str(f)], folder="Institut/Mitarbeitende", usage="internal", annotate=False))
        assert out["imported"] == 1 and out["folder"]["path"] == "Institut / Mitarbeitende"
        tree = _j.loads(m.fundus_photo(action="folders"))["folders"]
        assert tree[0]["title"] == "Institut" and tree[0]["children"][0]["n"] == 1
        made = _j.loads(m.fundus_photo(action="folder_create", title="Alumni", parent="Institut"))
        assert made["parent_id"] == tree[0]["id"]
        pid = out["ids"][0]
        assert _j.loads(m.fundus_photo(action="folder_add", folder="Institut/Alumni", ids=[f"photo:{pid}"]))["added"] == 1
        assert _j.loads(m.fundus_photo(action="folder_update", folder=str(made["id"]), title="Ehemalige"))["title"] == "Ehemalige"
        hits = _j.loads(m.fundus_photo_search(group="Institut", purpose="internal"))
        assert hits["total"] == 1
        chk = _j.loads(m.fundus_photo(action="share_check", folder="Institut"))
        assert chk["count"] == 1 and chk["restricted_count"] == 1
        r = _j.loads(m.fundus_photo(action="share", folder="Institut", recipients=["anna@example.invalid"]))
        assert r["needs_confirmation"]
        r = _j.loads(m.fundus_photo(action="share", folder="Institut", recipients=["anna@example.invalid"], confirm_rights=True))
        assert r["id"] and "nicht mit Fundus Cloud verbunden" in r["sending"]
        sh = _j.loads(m.fundus_photo(action="shares"))
        assert sh["shares"][0]["pending"]["new"] == 1
        assert "error" in _j.loads(m.fundus_photo(action="nonsense"))
        assert _j.loads(m.fundus_photo(action="folder_delete", folder="Institut"))["deleted"] == 3
        assert _j.loads(m.fundus_photo(f"photo:{pid}"))["id"] == pid
    finally:
        st.close()
        m.configure(m.DEFAULT_DB)


def test_portal_folder_api(tmp_path, monkeypatch):
    from test_reviews import call
    from fundus import mcp_server as m
    monkeypatch.setenv("FUNDUS_CLOUD_DIR", str(tmp_path / "nocloud"))
    st = _store(tmp_path, "a")
    m.configure(st.path)
    try:
        ids = _import(st, tmp_path, [(10, 20, 30), (90, 20, 30)])
        code, top = call(m, m.photo_groups_api, "POST", "/api/photo-groups", body={"kind": "album", "title": "Institut"})
        code, sub = call(m, m.photo_groups_api, "POST", "/api/photo-groups", body={"kind": "album", "title": "Team", "parent_id": top["id"]})
        assert code == 200 and sub["parent_id"] == top["id"]
        code, _ = call(m, m.photos_api, "POST", "/api/photos/bulk", body={"ids": ids, "action": "group_add", "group": sub["id"]})
        assert code == 200
        code, out = call(m, m.photos_api, query=f"group={top['id']}".encode(), path="/api/photos")
        assert code == 200 and out["total"] == 2
        code, out = call(m, m.photos_api, query=f"group={top['id']}&sub=0".encode(), path="/api/photos")
        assert out["total"] == 0
        code, tree = call(m, m.photo_groups_api, query=b"tree=1", path="/api/photo-groups")
        assert tree["folders"][0]["n_total"] == 2
        code, mv = call(m, m.photos_api, "POST", "/api/photos/bulk", body={"ids": ids[:1], "action": "group_move", "from": sub["id"], "group": top["id"]})
        assert code == 200 and mv["moved"] == 1
        code, err = call(m, m.photo_groups_api, "POST", f"/api/photo-groups/{top['id']}", path_params={"gid": top["id"]},
                         body={"action": "update", "parent_id": sub["id"]})
        assert code == 400
        code, chk = call(m, m.media_shares_api, "POST", "/api/media-shares", body={"action": "check", "folder": top["id"]})
        assert code == 200 and chk["count"] == 2
        code, cr = call(m, m.media_shares_api, "POST", "/api/media-shares",
                        body={"action": "create", "folder": top["id"], "recipients": ["anna@example.invalid"], "confirm_rights": True})
        assert code == 200 and cr["id"]
        code, ls = call(m, m.media_shares_api, path="/api/media-shares")
        assert code == 200 and ls["shares"][0]["id"] == cr["id"] and ls["received"] == []
        code, meta = call(m, m.photos_api, path="/api/photos/meta")
        g = next(x for x in meta["groups"] if x["id"] == top["id"])
        assert g["shared"][0]["recipients"] == ["anna@example.invalid"]
        code, stp = call(m, m.media_shares_api, "POST", "/api/media-shares", body={"action": "stop", "share": cr["id"]})
        assert stp["state"] == "stopped"
    finally:
        st.close()
        m.configure(m.DEFAULT_DB)
