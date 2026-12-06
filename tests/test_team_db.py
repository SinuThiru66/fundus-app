"""Team tables (migration 3, 0.3.5) and fundus/team_db.py."""
import sqlite3
from datetime import datetime, timedelta, timezone

import pytest

from fundus import team_db
from fundus import migrations
from fundus.store import Store


def _iso(dt):
    return dt.isoformat(timespec="seconds")


def _future():
    return _iso(datetime.now(timezone.utc) + timedelta(hours=1))


def _past():
    return _iso(datetime.now(timezone.utc) - timedelta(hours=1))


def test_migration_to_v3(tmp_path):
    p = tmp_path / "t.sqlite"
    st = Store(p)
    st.close()
    con = sqlite3.connect(p)
    for t in ("team_event", "team_item", "team_member", "team"):
        con.execute(f"DROP TABLE IF EXISTS {t}")
    con.execute("PRAGMA user_version = 2")
    con.commit()
    con.close()
    st = Store(p)
    assert migrations.current(st.db) == migrations.LATEST
    have = {r[0] for r in st.db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    assert {"team", "team_member", "team_item", "team_event"} <= have
    res = migrations.migrate(st.db, p, log=lambda m: None)      # a second run is a no-op
    assert res["applied"] == [] and res["to"] == migrations.LATEST
    st.close()


def test_add_get_team_for_project(store):
    t = team_db.add_team(store, "team-1", "projekt-x", "uid-owner", role="owner")
    assert t["id"] == "team-1" and t["project"] == "projekt-x"
    assert t["owner_uid"] == "uid-owner" and t["role"] == "owner" and t["state"] == "active"
    assert t["epoch"] == 1 and t["invited_by"] is None and t["created"]
    assert team_db.get_team(store, "team-1")["id"] == "team-1"
    assert team_db.get_team(store, "nope") is None
    assert team_db.team_for_project(store, "projekt-x")["id"] == "team-1"
    assert team_db.team_for_project(store, "ander") is None
    with pytest.raises(sqlite3.IntegrityError):                  # one ACTIVE team per project
        team_db.add_team(store, "team-2", "projekt-x", "uid-other", role="owner")
    # but a second team in another state (invited) is fine
    team_db.add_team(store, "team-2", "projekt-x", "uid-other", role="owner", state="invited")
    assert team_db.team_for_project(store, "projekt-x")["id"] == "team-1"


def test_list_teams_newest_first(store):
    team_db.add_team(store, "team-a", "proj-a", "uid-1", role="owner")
    team_db.add_team(store, "team-b", "proj-b", "uid-1", role="owner")
    names = [t["id"] for t in team_db.list_teams(store)]
    assert set(names) == {"team-a", "team-b"}
    assert names == ["team-b", "team-a"]                          # created desc (same second: id desc)
    assert [t["id"] for t in team_db.list_teams(store, state="left")] == []


def test_set_team_and_unknown_field(store):
    team_db.add_team(store, "team-1", "projekt-x", "uid-owner", role="owner")
    team_db.set_team(store, "team-1", epoch=3, synced_at=_iso(datetime.now(timezone.utc)))
    t = team_db.get_team(store, "team-1")
    assert t["epoch"] == 3 and t["synced_at"]
    with pytest.raises(ValueError, match="Unbekannte"):
        team_db.set_team(store, "team-1", bogus=1)


def test_members_owner_first_and_include_removed(store):
    team_db.add_team(store, "team-1", "projekt-x", "uid-owner", role="owner")
    team_db.upsert_member(store, "team-1", "uid-owner", "owner@example.com", role="owner")
    team_db.upsert_member(store, "team-1", "uid-alice", "alice@example.com", role="member")
    team_db.upsert_member(store, "team-1", "uid-bob", "bob@example.com", role="member")
    team_db.upsert_member(store, "team-1", "uid-carol", "carol@example.com", state="removed")
    got = team_db.members(store, "team-1")
    assert [m["uid"] for m in got] == ["uid-owner", "uid-alice", "uid-bob"]
    assert all(m["uid"] != "uid-carol" for m in got)
    with_removed = team_db.members(store, "team-1", include_removed=True)
    assert [m["uid"] for m in with_removed] == ["uid-owner", "uid-alice", "uid-bob", "uid-carol"]
    # upsert: same uid updates email/role/state (joined kept), fingerprint kept when not given
    team_db.upsert_member(store, "team-1", "uid-alice", "alice2@example.com", role="member")
    m = next(m for m in team_db.members(store, "team-1") if m["uid"] == "uid-alice")
    assert m["email"] == "alice2@example.com"


def test_items_upsert_update_filters_validation(store):
    team_db.add_team(store, "team-1", "projekt-x", "uid-owner", role="owner")
    row = team_db.upsert_item(store, "team-1", "gid-1", "slide", version=1, head_sha="abc")
    assert row["version"] == 1 and row["kind"] == "slide"
    row = team_db.upsert_item(store, "team-1", "gid-1", "slide", version=2, head_sha="def")
    assert row["version"] == 2 and row["head_sha"] == "def"
    team_db.upsert_item(store, "team-1", "gid-2", "deck", version=1)
    team_db.upsert_item(store, "team-1", "gid-3", "slide", local_state="draft")
    assert {r["gid"] for r in team_db.items(store, "team-1", kind="slide")} == {"gid-1", "gid-3"}
    assert {r["gid"] for r in team_db.items(store, "team-1", local_state="draft")} == {"gid-3"}
    assert {r["gid"] for r in team_db.items(store, "team-1", locked=False)} == {"gid-1", "gid-2", "gid-3"}
    with pytest.raises(ValueError, match="Kind"):
        team_db.upsert_item(store, "team-1", "gid-4", "banana")
    with pytest.raises(ValueError, match="Unbekannte"):
        team_db.upsert_item(store, "team-1", "gid-4", "slide", unknown_field=1)
    with pytest.raises(ValueError, match="local_state"):
        team_db.upsert_item(store, "team-1", "gid-4", "slide", local_state="weird")
    with pytest.raises(ValueError, match="local_state"):
        team_db.items(store, "team-1", local_state="weird")


def test_set_lock_clear_lock_and_lock_summary(store):
    team_db.add_team(store, "team-1", "projekt-x", "uid-owner", role="owner")
    team_db.upsert_item(store, "team-1", "gid-me", "slide")
    team_db.upsert_item(store, "team-1", "gid-foreign", "slide")
    team_db.upsert_item(store, "team-1", "gid-expired", "slide")
    team_db.set_lock(store, "team-1", "gid-me", "uid-me", "me@example.com", _iso(datetime.now(timezone.utc)), _future())
    team_db.set_lock(store, "team-1", "gid-foreign", "uid-other", "other@example.com", _iso(datetime.now(timezone.utc)), _future())
    team_db.set_lock(store, "team-1", "gid-expired", "uid-other", "other@example.com", _past(), _past())
    summary = team_db.lock_summary(store, "team-1", "uid-me")
    assert summary["locked"] == 3 and summary["mine"] == 1 and summary["expired"] == 1
    assert summary["by"] == {"me@example.com": 1, "other@example.com": 2}
    assert {r["gid"] for r in team_db.items(store, "team-1", locked=True)} == {"gid-me", "gid-foreign", "gid-expired"}
    team_db.clear_lock(store, "team-1", "gid-me")
    assert team_db.lock_summary(store, "team-1", "uid-me")["mine"] == 0
    assert team_db.get_item(store, "team-1", "gid-me")["lock_uid"] is None


def test_log_event_and_events_since_limit_detail(store):
    team_db.add_team(store, "team-1", "projekt-x", "uid-owner", role="owner")
    team_db.log_event(store, "team-1", "checkin", gid="gid-1", uid="uid-1",
                      email="me@example.com", actor="poller", detail={"version": 2})
    team_db.log_event(store, "team-1", "sync", gid="gid-2", actor="poller")
    team_db.log_event(store, "team-1", "lock", gid="gid-3")
    got = team_db.events(store, "team-1")
    assert len(got) == 3
    assert [e["kind"] for e in got] == ["lock", "sync", "checkin"]        # newest first
    assert got[0]["detail"] is None
    assert got[2]["detail"] == {"version": 2}                              # detail parsed back
    assert [e["gid"] for e in team_db.events(store, "team-1", limit=1)] == ["gid-3"]
    store.db.execute("UPDATE team_event SET at = ? WHERE kind = 'checkin'",
                     ("2020-01-01T00:00:00+00:00",))
    store.db.commit()
    since = "2025-01-01T00:00:00+00:00"
    assert [e["kind"] for e in team_db.events(store, "team-1", since=since)] == ["lock", "sync"]
    assert [e["kind"] for e in team_db.events(store)] == ["lock", "sync", "checkin"]
    with pytest.raises(ValueError, match="Kind"):
        team_db.log_event(store, "team-1", "nonsense")


def test_item_for_gid_ignores_left_teams(store):
    team_db.add_team(store, "team-1", "projekt-x", "uid-owner", role="owner")
    team_db.add_team(store, "team-2", "projekt-y", "uid-owner", role="owner")
    team_db.upsert_item(store, "team-2", "gid-left", "slide")
    assert team_db.item_for_gid(store, "gid-left")["team"] == "team-2"
    team_db.set_team(store, "team-2", state="left")
    assert team_db.item_for_gid(store, "gid-left") is None
    # active team item is returned with the team
    team_db.upsert_item(store, "team-1", "gid-active", "slide")
    assert team_db.item_for_gid(store, "gid-active")["team"] == "team-1"
