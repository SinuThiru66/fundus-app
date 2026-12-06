"""Speaker notes per slide (0.3.7 WP-S5b): migration 7, exhibits.set_speaker_notes / read_notes_md / import_notes, the
app's set manifest and hello, CLI and the portal route POST /api/exhibit-notes. Temporary databases only."""
import json

import pytest

from fundus import app_api, decks, locks
from fundus import exhibits as ex
from test_decks import build
from test_deck_labels import PROJECT, two_decks
from test_exhibits import projects as projects_root  # noqa: F401  (fixture)

SECRET = "Hier die Pointe mit der Zahl betonen."


def _notes(store, eid):
    return store.db.execute("SELECT speaker_notes FROM exhibit WHERE id = ?", (eid,)).fetchone()[0]


def _eid(store, slug):
    return store.db.execute("SELECT id FROM exhibit WHERE project = ? AND slug = ?", (PROJECT, slug)).fetchone()[0]


def test_set_and_clear(store, projects_root):
    build(projects_root, store, 2)
    eid = _eid(store, "slide-0")
    r = ex.set_speaker_notes(store, eid, f"  {SECRET}\n- zweiter Punkt  \n")
    assert r == {"id": eid, "slug": "slide-0", "speaker_notes": f"{SECRET}\n- zweiter Punkt"}
    assert _notes(store, eid) == f"{SECRET}\n- zweiter Punkt"
    assert ex.get(store, eid, include_internal=True)["speaker_notes"] == f"{SECRET}\n- zweiter Punkt"
    for empty in ("", None, "  \n "):
        ex.set_speaker_notes(store, eid, SECRET)
        assert ex.set_speaker_notes(store, eid, empty)["speaker_notes"] is None
        assert _notes(store, eid) is None
    assert ex.get(store, eid, include_internal=True)["speaker_notes"] is None
    assert len(ex.set_speaker_notes(store, eid, "x" * 4000)["speaker_notes"]) == 4000
    with pytest.raises(ValueError):
        ex.set_speaker_notes(store, eid, "x" * 4001)
    ex.set_speaker_notes(store, f"{PROJECT}/slide-1", SECRET)
    log = " ".join(r[0] or "" for r in store.db.execute("SELECT detail FROM changelog WHERE item_kind = 'exhibit'"))
    assert SECRET not in log and "speaker_notes" in log


def test_locked_slide_refuses(store, projects_root):
    build(projects_root, store, 1)
    eid = _eid(store, "slide-0")
    locks.lock(store, exhibit=eid)
    with pytest.raises(PermissionError):
        ex.set_speaker_notes(store, eid, SECRET)


def test_read_notes_md():
    text = "Vorspann ohne Abschnitt\n## slide-0\nErste Zeile\n\nZweite Zeile\n\n##   2  \n- Punkt\n## leer\n"
    assert ex.read_notes_md(text) == {"slide-0": "Erste Zeile\n\nZweite Zeile", "2": "- Punkt", "leer": ""}


def test_import_by_slug_and_number(store, projects_root, tmp_path):
    d = two_decks(store, projects_root)            # deck-b = slide-1, slide-2, slide-3
    md = tmp_path / "NOTES.md"
    md.write_text("## slide-0\nNotiz null\n## 2\nZweite im Deck\n## gibt-es-nicht\nx\n")
    dry = ex.import_notes(store, md, PROJECT, deck=d["b"], dry_run=True)
    assert dry["dry_run"] is True and dry["set"] == 2
    assert _notes(store, _eid(store, "slide-0")) is None and _notes(store, _eid(store, "slide-2")) is None
    r = ex.import_notes(store, md, PROJECT, deck=d["b"])
    assert r["set"] == 2 and r["dry_run"] is False
    assert {s["key"] for s in r["skipped"]} == {"gibt-es-nicht"}
    assert _notes(store, _eid(store, "slide-0")) == "Notiz null"
    assert _notes(store, _eid(store, "slide-2")) == "Zweite im Deck"
    r = ex.import_notes(store, md, PROJECT)       # a number without a deck is skipped
    assert {s["key"] for s in r["skipped"]} == {"2", "gibt-es-nicht"} and r["set"] == 1
    r = ex.import_notes(store, md, PROJECT, set_ref=d["set"], deck=f"{PROJECT}/deck-b")
    assert r["set"] == 2


def test_manifest_rev_and_hello(store, projects_root):
    d = two_decks(store, projects_root)
    eid = _eid(store, "slide-1")
    before = app_api.set_manifest(store, d["set"])
    assert next(s for s in before["slides"] if s["id"] == eid)["speaker_notes"] is None
    ex.set_speaker_notes(store, eid, SECRET)
    app_api._clear_cache()
    after = app_api.set_manifest(store, d["set"])
    assert next(s for s in after["slides"] if s["id"] == eid)["speaker_notes"] == SECRET
    assert after["rev"] != before["rev"]
    assert "speaker_notes" in app_api.hello(store, "missing", None, "0.3.7", "Spark")["features"]


def test_cli(store, projects_root, capsys, tmp_path):
    from fundus import cli
    d = two_decks(store, projects_root)
    eid = _eid(store, "slide-0")
    db = ["--db", str(store.path)]
    assert cli.main(db + ["exhibits", "notes", str(eid), "--text", SECRET]) in (0, None)
    assert json.loads(capsys.readouterr().out)["speaker_notes"] == SECRET
    assert cli.main(db + ["exhibits", "notes", str(eid), "--clear"]) in (0, None)
    assert json.loads(capsys.readouterr().out)["speaker_notes"] is None
    md = tmp_path / "N.md"
    md.write_text("## 1\nErste\n")
    assert cli.main(db + ["exhibits", "notes-import", str(md), "--project", PROJECT, "--deck", str(d["a"]),
                          "--dry-run"]) in (0, None)
    out = json.loads(capsys.readouterr().out)
    assert out["set"] == 1 and out["dry_run"] is True
    assert cli.main(db + ["exhibits", "notes-import", str(md), "--project", PROJECT, "--deck", str(d["a"])]) in (0, None)
    capsys.readouterr()
    assert _notes(store, _eid(store, "slide-0")) == "Erste"


@pytest.fixture
def portal(tmp_path, projects_root):
    from fundus import mcp_server as m
    m.configure(tmp_path / "portal.sqlite")
    server = m.build_server()
    from mcp.server.transport_security import TransportSecuritySettings
    asgi = server.streamable_http_app(streamable_http_path="/mcp", host="127.0.0.1",
                                      transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False))
    from starlette.testclient import TestClient
    with m._lock:
        st = m._store()
        info = two_decks(st, projects_root)
        info["eid"] = _eid(st, "slide-0")
    info["store"] = st
    yield TestClient(asgi), info
    m.configure(m.DEFAULT_DB)


def test_notes_route(portal):
    c, info = portal
    body = {"id": info["eid"], "speaker_notes": SECRET}
    assert c.post("/api/exhibit-notes", json=body, headers={"Origin": "https://evil.example"}).status_code == 403
    assert c.post("/api/exhibit-notes", json={"speaker_notes": SECRET}).status_code == 400
    assert c.post("/api/exhibit-notes", json={"id": info["eid"], "speaker_notes": 5}).status_code == 400
    assert c.post("/api/exhibit-notes", json={"id": info["eid"], "speaker_notes": "x" * 4001}).status_code == 400
    assert c.post("/api/exhibit-notes", json={"id": 999999, "speaker_notes": "x"}).status_code == 404
    r = c.post("/api/exhibit-notes", json=body)
    assert r.status_code == 200 and r.json()["speaker_notes"] == SECRET
    r = c.post("/api/exhibit-notes", json={"id": info["eid"], "speaker_notes": None})
    assert r.status_code == 200 and r.json()["speaker_notes"] is None
