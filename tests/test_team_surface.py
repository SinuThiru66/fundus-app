"""Shared projects (WP-E): the MCP tool fundus_team / team_tool, the CLI fundus team status, the REST
/api/team/status route and the fundus_help('team') topic. Reuses the fixtures of test_team.py (A is the
owner, B joins) – never network beyond the fake Firebase, never the live data."""
import json
from datetime import timedelta

import pytest

from fundus import cli
from fundus import mcp_server as m
from fundus import team as tm
from fundus import package as pk
from fundus.modules import cloud as mc
from test_team import env, _setup  # noqa: F401,F811  (the fixture and the shared setup)
from test_exhibits import projects as projects_root  # noqa: F401  (fixture)


# 1. MCP: team_tool on the owner's store
def test_status_shows_the_team(env):
    r1, r2, res = _setup(env)
    out = mc.team_tool(env["a"], "status", project=r1["project"])
    teams = out["teams"]
    assert len(teams) == 1
    assert teams[0]["id"] == res["team"] and teams[0]["role"] == "owner"
    assert teams[0]["project"] == r1["project"]


def test_checkout_per_ref_results(env):
    r1, r2, res = _setup(env)
    t = res["team"]
    tm.accept(env["b"], t, project="workshop-b")
    tm.sync(env["a"], t)
    gid1 = pk.global_id(env["a"], r1["exhibit_id"])
    gid2 = pk.global_id(env["a"], r2["exhibit_id"])
    tm.checkout(env["b"], gid1)
    out = mc.team_tool(env["a"], "checkout", refs=[gid1, gid2])
    by_ref = {r.get("ref") or r.get("gid"): r for r in out["results"]}
    assert by_ref[gid1]["status"] == "locked_by_team"
    assert "sinu@example.invalid" in by_ref[gid1]["message"]
    assert by_ref[gid2]["status"] == "checked_out"


def test_release_expired_preview_needs_no_confirm(env):
    r1, r2, res = _setup(env)
    t = res["team"]
    tm.accept(env["b"], t, project="workshop-b")
    tm.sync(env["a"], t)
    gid = pk.global_id(env["a"], r1["exhibit_id"])
    tm.checkout(env["b"], gid)
    lk = env["fb"].docs[f"cloud_teams/{t}/items/{gid}"]["lock"]
    lk["expires"] = lk["expires"] - timedelta(minutes=31)
    tm.sync(env["a"], t)
    out = mc.team_tool(env["a"], "release_expired", team=t)
    assert out["preview"] and out["expired"][0]["by"] == "sinu@example.invalid"
    assert env["fb"].docs[f"cloud_teams/{t}/items/{gid}"]["lock"] is not None   # preview changes nothing


def test_unknown_action_raises_value_error(env):
    with pytest.raises(ValueError, match="action:"):
        mc.team_tool(env["a"], "nonsense")


# 2. MCP tool: fundus_team answers JSON errors, never raises
@pytest.fixture
def db(tmp_path):
    m.configure(tmp_path / "surface.sqlite")
    yield
    m.configure(m.DEFAULT_DB)


def test_fundus_team_unknown_action_answers_error_json(db):
    out = json.loads(m.fundus_team("nonsense"))
    assert "error" in out and "action" in out["error"]


def test_fundus_team_status_answers_json(db):
    out = json.loads(m.fundus_team("status"))
    assert "teams" in out and isinstance(out["teams"], list)


# 3. CLI smoke
def test_cli_team_status(tmp_path):
    path = tmp_path / "t.sqlite"
    from fundus import Store
    st = Store(path)
    st.close()
    assert cli.main(["--db", str(path), "team", "status"]) == 0


# 4. REST: GET /api/team/status answers 200 JSON
def test_rest_team_status(tmp_path, projects_root):
    m.configure(tmp_path / "t.sqlite")
    try:
        server = m.build_server()
        from mcp.server.transport_security import TransportSecuritySettings
        app = server.streamable_http_app(streamable_http_path="/mcp",
                                        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
                                        host="127.0.0.1")
        from starlette.testclient import TestClient
        client = TestClient(app)
        r = client.get("/api/team/status")
        assert r.status_code == 200
        assert r.headers.get("content-type", "").startswith("application/json")
        assert "teams" in r.json()
    finally:
        m.configure(m.DEFAULT_DB)


# 5. Help topic
def test_help_team_topic_mentions_release_expired_and_confirm():
    text = m.fundus_help("team")
    assert "release_expired" in text and "confirm" in text
