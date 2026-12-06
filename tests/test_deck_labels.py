"""Short label and default deck of ordered decks (0.3.7 WP-S5a): migration 6, decks.set_label / set_default, the app's
library, CLI and the portal route POST /api/decks/<id>. Temporary databases only."""
import json
import sqlite3

import pytest

from fundus import app_api, decks, locks, migrations
from fundus import exhibits as ex
from fundus.store import Store
from test_decks import build
from test_exhibits import projects as projects_root  # noqa: F401  (fixture)

PROJECT = "acme-dealerships"


def two_decks(store, projects_root) -> dict:
    s = build(projects_root, store, 4)
    ids = [str(x[1]["exhibit_id"]) for x in s]
    sid = store.db.execute("SELECT set_id FROM exhibit WHERE id = ?", (int(ids[0]),)).fetchone()[0]
    a = decks.set_sequence(store, PROJECT, "deck-a", ids[:3], title="Deck A", set_ref=sid)
    b = decks.set_sequence(store, PROJECT, "deck-b", ids[1:], title="Deck B", set_ref=sid)
    app_api._clear_cache()
    return {"a": a["id"], "b": b["id"], "set": sid}


def _is_default(store, did) -> int:
    return store.db.execute("SELECT is_default FROM exhibit_sequence WHERE id = ?", (did,)).fetchone()[0]


def test_migration_6_on_old_database(tmp_path):
    p = tmp_path / "t.sqlite"
    st = Store(p)
    db = st.db
    db.execute("PRAGMA foreign_keys = OFF")
    db.execute("DROP INDEX IF EXISTS ux_exhibit_sequence_default")
    db.execute("ALTER TABLE exhibit_sequence RENAME TO exhibit_sequence_new")
    db.execute("""CREATE TABLE exhibit_sequence (id INTEGER PRIMARY KEY, project TEXT NOT NULL, name TEXT NOT NULL, title TEXT,
        set_id INTEGER REFERENCES exhibit_set(id) ON DELETE SET NULL, source TEXT NOT NULL CHECK (source IN ('manifest','pdf')),
        pdf_path TEXT, pdf_sha TEXT, pages INTEGER, matched INTEGER,
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (project, name))""")
    db.execute("DROP TABLE exhibit_sequence_new")
    db.execute("INSERT INTO exhibit_set(id, project, slug, title) VALUES (1, 'p', 'main', 'Main')")
    db.execute("INSERT INTO exhibit_sequence(id, project, name, set_id, source) VALUES (5, 'p', 'deck', 1, 'manifest')")
    db.execute("PRAGMA user_version = 5")
    db.commit()
    assert "short_label" not in {r[1] for r in db.execute("PRAGMA table_info(exhibit_sequence)")}
    res = migrations.migrate(db, p, log=lambda m: None)
    assert res["from"] == 5 and "sequence-label-default" in res["applied"]
    assert {"short_label", "is_default"} <= {r[1] for r in db.execute("PRAGMA table_info(exhibit_sequence)")}
    assert db.execute("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'ux_exhibit_sequence_default'").fetchone()
    assert db.execute("SELECT name, is_default, short_label FROM exhibit_sequence WHERE id = 5").fetchone()[:] == ("deck", 0, None)
    migrations._sequence_label_default_037(db)
    migrations._sequence_label_default_037(db)
    st.close()


def test_label_rules(store, projects_root):
    d = two_decks(store, projects_root)
    assert decks.set_label(store, d["a"], "x" * 24)["short_label"] == "x" * 24
    with pytest.raises(ValueError):
        decks.set_label(store, d["a"], "x" * 25)
    r = decks.set_label(store, d["a"], "  Handout  ")
    assert r == {"deck": d["a"], "name": "deck-a", "short_label": "Handout"}
    assert decks.get_sequence(store, d["a"])["short_label"] == "Handout"
    assert decks.set_label(store, d["a"], "")["short_label"] is None
    assert store.db.execute("SELECT short_label FROM exhibit_sequence WHERE id = ?", (d["a"],)).fetchone()[0] is None
    assert decks.set_label(store, f"{PROJECT}/deck-b", None)["short_label"] is None
    log = store.db.execute("SELECT detail FROM changelog WHERE item_kind = 'exhibit_sequence' AND item_id = ? "
                           "AND action = 'update' ORDER BY id", (str(d["a"]),)).fetchall()
    assert any("short_label" in json.loads(r[0]) for r in log)


def test_default_switches(store, projects_root):
    d = two_decks(store, projects_root)
    r = decks.set_default(store, d["a"], True)
    assert r == {"deck": d["a"], "name": "deck-a", "set_id": d["set"], "default": True}
    assert _is_default(store, d["a"]) == 1
    decks.set_default(store, d["b"], True)
    assert _is_default(store, d["a"]) == 0 and _is_default(store, d["b"]) == 1
    assert decks.get_sequence(store, d["b"])["is_default"] is True
    decks.set_default(store, d["b"], False)
    assert _is_default(store, d["a"]) == 0 and _is_default(store, d["b"]) == 0
    with pytest.raises(sqlite3.IntegrityError):
        store.db.execute("UPDATE exhibit_sequence SET is_default = 1 WHERE id IN (?, ?)", (d["a"], d["b"]))
    store.db.rollback()
    store.db.execute("UPDATE exhibit_sequence SET set_id = NULL WHERE id = ?", (d["a"],))
    store.db.commit()
    with pytest.raises(ValueError):
        decks.set_default(store, d["a"], True)


def test_locked_set_refuses(store, projects_root):
    d = two_decks(store, projects_root)
    locks.lock(store, set_ref=d["set"])
    with pytest.raises(PermissionError):
        decks.set_label(store, d["a"], "Kurz")
    with pytest.raises(PermissionError):
        decks.set_default(store, d["a"], True)


def test_library_shows_label_and_default(store, projects_root):
    d = two_decks(store, projects_root)
    decks.set_label(store, d["a"], "Handout")
    decks.set_default(store, d["a"], True)
    app_api._clear_cache()
    lib = app_api.library(store)
    s = next(x for x in lib["sets"] if x["id"] == d["set"])
    a = next(x for x in s["decks"] if x["id"] == d["a"])
    b = next(x for x in s["decks"] if x["id"] == d["b"])
    assert a["short_label"] == "Handout" and a["label_derived"] is False and a["default"] is True
    assert b["label_derived"] is True and b["default"] is False


def test_cli(store, projects_root, capsys, monkeypatch):
    from fundus import cli
    d = two_decks(store, projects_root)
    assert cli.main(["--db", str(store.path), "exhibits", "deck", "label", str(d["a"]), "Kurzfassung"]) in (0, None)
    assert json.loads(capsys.readouterr().out)["short_label"] == "Kurzfassung"
    assert cli.main(["--db", str(store.path), "exhibits", "deck", "default", str(d["a"])]) in (0, None)
    assert json.loads(capsys.readouterr().out)["default"] is True
    assert cli.main(["--db", str(store.path), "exhibits", "deck", "default", str(d["a"]), "--off"]) in (0, None)
    assert json.loads(capsys.readouterr().out)["default"] is False
    assert cli.main(["--db", str(store.path), "exhibits", "deck", "label", str(d["a"]), ""]) in (0, None)
    assert json.loads(capsys.readouterr().out)["short_label"] is None
    st = Store(store.path)
    assert st.db.execute("SELECT short_label, is_default FROM exhibit_sequence WHERE id = ?", (d["a"],)).fetchone()[:] == (None, 0)
    st.close()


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
    info["store"] = st
    yield TestClient(asgi), info
    m.configure(m.DEFAULT_DB)


def test_deck_route(portal):
    c, info = portal
    url = f"/api/decks/{info['a']}"
    r = c.post(url, json={"short_label": "Kurz"}, headers={"Origin": "https://evil.example"})
    assert r.status_code == 403
    assert c.post(url, json={}).status_code == 400
    assert c.post(url, json={"short_label": "x" * 25}).status_code == 400
    assert c.post(url, json={"default": "yes"}).status_code == 400
    assert c.post("/api/decks/999999", json={"default": True}).status_code == 404
    r = c.post(url, json={"short_label": "Kurz", "default": True})
    assert r.status_code == 200
    body = r.json()
    assert body["id"] == info["a"] and body["short_label"] == "Kurz" and body["is_default"] is True
    r = c.post(url, json={"short_label": None})
    assert r.status_code == 200 and r.json()["short_label"] is None
