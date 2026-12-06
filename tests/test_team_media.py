"""Mediathek folders in a team (fundus.team_media) with two Fundus installations against the fake Firebase: both add
pictures, both see everything, descriptions follow (last change wins), rights never widen, removals – never network."""
import pytest
from PIL import Image

from fundus import photos, team, team_media as tm, team_db as tdb
from test_team import env, _setup  # noqa: F401


@pytest.fixture(autouse=True)
def _photos_env(monkeypatch):
    monkeypatch.delenv("FUNDUS_PHOTO_DIR", raising=False)
    yield


def _jpeg(path, rgb):
    im = Image.new("RGB", (900, 600), rgb)
    for x in range(0, 900, 40):
        for y in range(0, 600, 9):
            im.putpixel((x, y), (255 - rgb[0], 255 - rgb[1], 255 - rgb[2]))
    path.parent.mkdir(parents=True, exist_ok=True)
    im.save(path, "JPEG")
    return path


def _import(st, tmp, name, rgbs, album):
    files = [_jpeg(tmp / name / f"p{'-'.join(map(str, c))}.jpg", c) for c in rgbs]
    return photos.import_paths(st, files, album=album)["ids"]


def _team(env):
    r1, r2, res = _setup(env)
    t = res["team"]
    team.accept(env["b"], t, project="workshop-b")
    team.sync(env["a"], t)
    return r1, t


def _n(st, folder_id):
    return st.db.execute("SELECT count(*) FROM photo_group_item WHERE group_id = ? AND removed_by_sender_at IS NULL",
                         (folder_id,)).fetchone()[0]


def test_both_add_both_see_everything(env):
    a, b, tmp = env["a"], env["b"], env["tmp"]
    r1, t = _team(env)
    _import(a, tmp, "ina", [(10, 20, 30), (200, 40, 40)], album="Werkstatt")
    fa = photos.folder_path_id(a, "Werkstatt")
    out = tm.share_folder(a, fa, project=r1["project"])
    assert len([x for x in out["sync"]["teams"][0]["pushed"] if x["kind"] == "media"]) == 2
    # Firebase sees nothing readable
    blob = b"".join(env["fb"].blobs.values())
    assert b"Werkstatt" not in blob and b"JFIF" not in blob
    rb = tm.sync(b, t)["teams"][0]
    assert not rb["errors"], rb
    fb_ = tm.folders(b, t)["folders"]
    assert len(fb_) == 1 and fb_[0]["title"] == "Werkstatt" and fb_[0]["pictures"] == 2
    # B adds one picture into the team folder → arrives at A
    ib = _import(b, tmp, "inb", [(40, 200, 40)], album="Eigenes")
    photos.add_to_group(b, fb_[0]["id"], ib)
    assert any(x["kind"] == "media" for x in tm.sync(b, t)["teams"][0]["pushed"])
    ra = tm.sync(a, t)["teams"][0]
    assert any(x["kind"] == "media" and x["new"] for x in ra["pulled"]), ra
    assert _n(a, fa) == 3
    # nothing is echoed back: a second round on both sides sends nothing
    assert not tm.sync(a, t)["teams"][0]["pushed"] and not tm.sync(b, t)["teams"][0]["pushed"]


def test_description_follows_rights_never_widen_and_removal(env):
    a, b, tmp = env["a"], env["b"], env["tmp"]
    r1, t = _team(env)
    ids = _import(a, tmp, "ina", [(10, 20, 30)], album="Spital")
    fa = photos.folder_path_id(a, "Spital")
    tm.share_folder(a, fa, project=r1["project"])
    tm.sync(b, t)
    sha = a.db.execute("SELECT sha FROM photo WHERE id = ?", (ids[0],)).fetchone()[0]
    pb = b.db.execute("SELECT id, usage FROM photo WHERE sha = ?", (sha,)).fetchone()
    # A changes the title and narrows usage → B gets both; B widening locally is never sent as wider to A's stricter view
    a.db.execute("UPDATE photo SET title = 'Flur im Spital', usage = 'internal' WHERE id = ?", (ids[0],))
    a.db.commit()
    assert tm.sync(a, t)["teams"][0]["pushed"]
    tm.sync(b, t)
    row = b.db.execute("SELECT title, usage FROM photo WHERE id = ?", (pb["id"],)).fetchone()
    assert row["title"] == "Flur im Spital" and row["usage"] == "internal"
    b.db.execute("UPDATE photo SET usage = 'publication' WHERE id = ?", (pb["id"],))
    b.db.commit()
    tm.sync(b, t)
    tm.sync(a, t)
    assert a.db.execute("SELECT usage FROM photo WHERE id = ?", (ids[0],)).fetchone()[0] == "internal"
    # A takes the picture out of the team folder → B's team folder loses it, the picture stays
    a.db.execute("DELETE FROM photo_group_item WHERE group_id = ? AND photo_id = ?", (fa, ids[0]))
    a.db.commit()
    assert tm.sync(a, t)["teams"][0]["removed"]
    tm.sync(b, t)
    fb_id = tm.folders(b, t)["folders"][0]["id"]
    assert _n(b, fb_id) == 0
    assert b.db.execute("SELECT count(*) FROM photo WHERE sha = ?", (sha,)).fetchone()[0] == 1


def test_non_member_cannot_read_media(env):
    a, c, tmp = env["a"], env["c"], env["tmp"]
    r1, t = _team(env)
    _import(a, tmp, "ina", [(1, 2, 3)], album="Geheim")
    tm.share_folder(a, photos.folder_path_id(a, "Geheim"), project=r1["project"])
    from fundus import cloud
    sess_c = cloud.Session.load(cloud.cloud_dir(c))
    with pytest.raises(cloud.HttpError):
        sess_c.list(f"cloud_teams/{t}/media")
