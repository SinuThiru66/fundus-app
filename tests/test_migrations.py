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
    assert st.migration["applied"] == ["baseline-0.3.0", "schema-sql-refresh", "teams-0.3.5"]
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
    assert res["to"] == migrations.LATEST and len(res["applied"]) == 3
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
    assert [m["name"] for m in out["pending"]] == ["baseline-0.3.0", "schema-sql-refresh", "teams-0.3.5"]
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