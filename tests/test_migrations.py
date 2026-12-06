"""Versioned database migrations (fundus/migrations.py, PRAGMA user_version) and `fundus db` in the CLI."""
import json
import re
import sqlite3
from pathlib import Path

import pytest

from fundus import migrations
from fundus.store import Store

SCHEMA_SQL = Path(migrations.__file__).parent / "schema.sql"


def _schema_tables() -> set[str]:
    names = re.findall(r"CREATE\s+(?:VIRTUAL\s+)?(?:TABLE)\s+IF\s+NOT\s+EXISTS\s+\"?(\w+)", SCHEMA_SQL.read_text(), re.I)
    return set(names) - {"sqlite_sequence"}


def test_fresh_database_is_migrated(tmp_path):
    st = Store(tmp_path / "t.sqlite")
    assert migrations.current(st.db) == migrations.LATEST
    assert st.migration["applied"] == ["baseline-0.3.0", "schema-sql-refresh", "teams-0.3.5",
                                     "self-review-0.3.6", "app-device",
                                     "sequence-label-default", "exhibit-speaker-notes"]
    assert st.migration["to"] == migrations.LATEST
    assert st.migration["backup"] is None                      # a fresh (empty) database needs no backup
    have = {r[0] for r in st.db.execute("SELECT name FROM sqlite_master")}
    assert _schema_tables() <= have
    st.close()


def test_old_database_migrates_once_and_keeps_data(tmp_path):
    p = tmp_path / "t.sqlite"
    st = Store(p)
    with st.batch("t"):
        q = st.add("quote", {"text": "Alles bleibt.", "speaker": "Falk"})
    st.db.execute("PRAGMA user_version = 0")                   # a database from before the migration era
    st.db.commit()
    st.close()
    st = Store(p)                                              # reopen: migrations 1 and 2 run, nothing is dropped
    assert migrations.current(st.db) == migrations.LATEST
    assert tuple(st.db.execute("SELECT text, speaker FROM quote WHERE id = ?", (q,)).fetchone()) == ("Alles bleibt.", "Falk")
    backups = list(tmp_path.glob("backup-before-migration-v0-to-v*-*.sqlite"))
    assert len(backups) == 1
    con = sqlite3.connect(backups[0])
    assert con.execute("SELECT count(*) FROM quote").fetchone()[0] == 1         # the backup holds the data
    con.close()
    st.close()
    st = Store(p)                                              # a second open is the fast path: no further migrations
    assert migrations.current(st.db) == migrations.LATEST
    assert st.migration is None
    st.close()


def test_database_from_newer_fundus_is_refused(tmp_path):
    p = tmp_path / "t.sqlite"
    st = Store(p)
    st.close()
    con = sqlite3.connect(p)
    con.execute(f"PRAGMA user_version = {migrations.LATEST + 1}")
    con.commit()
    con.close()
    with pytest.raises(RuntimeError, match="neueren Fundus-Version"):
        Store(p)


def test_failing_migration_names_itself_and_keeps_backup(tmp_path, monkeypatch):
    p = tmp_path / "t.sqlite"
    st = Store(p)
    st.close()
    con = sqlite3.connect(p)
    con.execute("PRAGMA user_version = 0")
    con.commit()
    con.close()

    def boom(db):
        raise ValueError("kaputt")

    monkeypatch.setattr(migrations, "MIGRATIONS", [migrations.Migration(1, "kaputt-migration", boom)])
    with pytest.raises(RuntimeError, match="kaputt-migration") as exc:
        Store(p)
    assert "v1" in str(exc.value)
    con = sqlite3.connect(p)
    assert migrations.current(con) == 0                        # rolled back, version unchanged
    con.close()
    assert list(tmp_path.glob("backup-before-migration-v0-to-v*.sqlite"))   # the backup stays


def test_baseline_migration_is_idempotent(tmp_path):
    p = tmp_path / "t.sqlite"
    st = Store(p)
    vocab_n = st.db.execute("SELECT count(*) FROM vocab").fetchone()[0]
    migrations._baseline_030(st.db)                            # run migration 1 a second time on the full database
    assert st.db.execute("SELECT count(*) FROM vocab").fetchone()[0] == vocab_n
    st.db.execute("PRAGMA user_version = 0")                   # and once more through migrate()
    st.db.commit()
    res = migrations.migrate(st.db, p, log=lambda m: None)
    assert res["to"] == migrations.LATEST and len(res["applied"]) == migrations.LATEST
    assert st.db.execute("SELECT count(*) FROM vocab").fetchone()[0] == vocab_n
    st.close()


def test_cli_db_status_and_migrate(tmp_path, capsys):
    from fundus import cli
    p = tmp_path / "cli.sqlite"
    st = Store(p)
    st.close()
    capsys.readouterr()                                        # the setup migrations logged; status must parse cleanly
    con = sqlite3.connect(p)
    con.execute("PRAGMA user_version = 0")
    con.commit()
    con.close()
    assert cli.main(["--db", str(p), "db", "status"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["file"] == str(p) and out["bytes"] > 0
    assert out["schema_version"] == 0 and out["latest"] == migrations.LATEST
    assert [m["name"] for m in out["pending"]] == ["baseline-0.3.0", "schema-sql-refresh", "teams-0.3.5",
                                     "self-review-0.3.6", "app-device",
                                     "sequence-label-default", "exhibit-speaker-notes"]
    assert out["last_backup"] is None
    assert cli.main(["--db", str(p), "db", "migrate"]) == 0
    capsys.readouterr()
    assert migrations.current(p) == migrations.LATEST
    capsys.readouterr()
    assert cli.main(["--db", str(p), "db", "status"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["schema_version"] == migrations.LATEST and out["pending"] == []
    assert out["last_backup"] and Path(out["last_backup"]).is_file()
    assert cli.main(["--db", str(tmp_path / "nope.sqlite"), "db", "status"]) == 1


def test_cli_db_backup_and_restore(tmp_path, capsys):
    from fundus import cli
    p = tmp_path / "cli.sqlite"
    st = Store(p)
    st.close()
    capsys.readouterr()                                        # the setup migrations logged
    bk = tmp_path / "bk.sqlite"
    assert cli.main(["--db", str(p), "db", "backup", "--out", str(bk)]) == 0
    assert json.loads(capsys.readouterr().out)["backup"] == str(bk)
    assert bk.is_file()
    con = sqlite3.connect(p)                                   # lose the schema_version marker
    con.execute("DELETE FROM meta WHERE key = 'schema_version'")
    con.commit()
    con.close()
    assert cli.main(["--db", str(p), "db", "restore", str(bk)]) == 1     # without --yes: refuses, changes nothing
    con = sqlite3.connect(p)
    assert con.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone() is None
    con.close()
    not_a_db = tmp_path / "random.sqlite"
    not_a_db.write_bytes(b"not sqlite")
    assert cli.main(["--db", str(p), "db", "restore", str(not_a_db), "--yes"]) == 1        # not a SQLite file
    assert cli.main(["--db", str(p), "db", "restore", str(bk), "--yes"]) == 0
    capsys.readouterr()
    con = sqlite3.connect(p)
    assert con.execute("SELECT value FROM meta WHERE key = 'schema_version'").fetchone()[0] == "1"
    con.close()
    assert list(tmp_path.glob("backup-before-restore-*.sqlite"))     # the current database was backed up first

def test_migration_4_rebuilds_feedback_and_keeps_rows(tmp_path):
    """A v3 database (old feedback table without scope) gets review.mode/self_pos, review_self_progress and a feedback
    table that allows set notes – ids, rows and item_check links stay."""
    p = tmp_path / "t.sqlite"
    st = Store(p)
    db = st.db
    db.execute("PRAGMA foreign_keys = OFF")
    db.execute("DROP TABLE feedback")    # recreate the 0.3.5 shape
    db.execute("""CREATE TABLE feedback (id INTEGER PRIMARY KEY, review_id INTEGER REFERENCES review(id) ON DELETE SET NULL,
        exhibit_id INTEGER NOT NULL REFERENCES exhibit(id) ON DELETE CASCADE, version INTEGER NOT NULL,
        source TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open','in_progress','incorporated','answered','rejected','decision')),
        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
    db.execute("INSERT INTO exhibit_set(id, project, slug, title) VALUES (1, 'p', 'main', 'Main')")
    db.execute("INSERT INTO exhibit(id, project, set_id, slug, title) VALUES (7, 'p', 1, 's', 'S')")
    db.execute("INSERT INTO feedback(id, exhibit_id, version, source, text) VALUES (41, 7, 1, 'owner', 'zu hell')")
    db.execute("INSERT INTO reviewer(id, kind, last_name) VALUES (1, 'ai', 'g')")
    db.execute("INSERT INTO item_check(target_kind, target_id, reviewer_id, verdict, feedback_id) "
               "VALUES ('document', '1', 1, 'ok', 41)")
    db.commit()
    migrations._self_review_036(db)
    cols = [r[1] for r in db.execute("PRAGMA table_info(feedback)")]
    assert "scope" in cols
    assert db.execute("SELECT text, scope FROM feedback WHERE id = 41").fetchone()[:] == ("zu hell", "slide")
    assert db.execute("SELECT feedback_id FROM item_check").fetchone()[0] == 41
    assert {"mode", "self_pos"} <= {r[1] for r in db.execute("PRAGMA table_info(review)")}
    db.execute("INSERT INTO review(id, project, title, scope, mode) VALUES (3, 'p', 'R', 'set', 'self')")
    db.execute("INSERT INTO feedback(review_id, exhibit_id, version, source, text, scope, status) "
               "VALUES (3, NULL, 0, 'owner', 'Satz zu lang', 'set', 'withdrawn')")
    with pytest.raises(sqlite3.IntegrityError):    # a slide note still needs its slide
        db.execute("INSERT INTO feedback(exhibit_id, version, source, text) VALUES (NULL, 1, 'owner', 'x')")
    migrations._self_review_036(db)                 # idempotent
    st.close()


def test_migration_5_adds_app_device_and_is_idempotent(tmp_path):
    """A v4 database (0.3.6, no app_device) gets the device table from migration 5; data stays, a second run is a no-op."""
    p = tmp_path / "t.sqlite"
    st = Store(p)
    with st.batch("t"):
        q = st.add("quote", {"text": "Bleibt.", "speaker": "Falk"})
    st.db.execute("DROP TABLE app_device")
    st.db.execute("PRAGMA user_version = 4")
    st.db.commit()
    res = migrations.migrate(st.db, p, log=lambda m: None)
    assert res["from"] == 4 and res["applied"] == ["app-device", "sequence-label-default", "exhibit-speaker-notes"]
    cols = {r[1] for r in st.db.execute("PRAGMA table_info(app_device)")}
    assert {"id", "name", "token_hash", "scope", "created_at", "created_by", "last_seen_at", "revoked_at"} <= cols
    assert st.db.execute("SELECT text FROM quote WHERE id = ?", (q,)).fetchone()[0] == "Bleibt."
    migrations._app_device_037(st.db)                 # idempotent
    st.db.execute("INSERT INTO app_device(name, token_hash) VALUES ('a', 'h')")
    with pytest.raises(sqlite3.IntegrityError):       # the hash is unique
        st.db.execute("INSERT INTO app_device(name, token_hash) VALUES ('b', 'h')")
    st.close()
