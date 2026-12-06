"""Device tokens of the iPhone app (fundus/devices.py, 0.3.7 WP-S1): token format, only the hash stored, authenticate
codes, revoke, throttled last_seen_at, listing without hashes, CLI and admin REST (same origin). Tokens are made at run
time in temporary databases – never a token in code or fixtures."""
import hashlib
import json
import re
from datetime import datetime, timedelta, timezone

import pytest

from fundus import devices
from fundus.devices import AuthError

B32_TOKEN = re.compile(r"^fdk_[A-Z2-7]{52}$")
T0 = datetime(2026, 12, 6, 10, 0, 0, tzinfo=timezone.utc)


def _code(store, header, **kw):
    with pytest.raises(AuthError) as e:
        devices.authenticate(store, header, **kw)
    return e.value.code


def test_create_returns_token_once_and_stores_only_the_hash(store):
    d = devices.create(store, "  Falks   iPhone ", actor="test", base_url="https://spark.example.ts.net/")
    assert set(d) == {"id", "name", "scope", "token", "pair_path"}
    assert d["name"] == "Falks iPhone" and d["scope"] == "all"
    assert B32_TOKEN.match(d["token"]) and len(d["token"]) == 4 + 52
    assert d["pair_path"] == ("fundus://pair?u=https%3A%2F%2Fspark.example.ts.net&t=" + d["token"])
    row = store.db.execute("SELECT * FROM app_device WHERE id = ?", (d["id"],)).fetchone()
    assert row["token_hash"] == hashlib.sha256(d["token"].encode()).hexdigest()
    assert row["created_by"] == "test" and row["revoked_at"] is None
    dump = json.dumps([dict(r) for r in store.db.execute("SELECT * FROM app_device")])
    assert d["token"] not in dump                                   # the token itself is nowhere in the table
    assert devices.create(store, "Zweites", base_url="http://x")["token"] != d["token"]


def test_create_validates_name(store):
    with pytest.raises(ValueError):
        devices.create(store, "   ", base_url="http://x")
    with pytest.raises(ValueError):
        devices.create(store, "x" * 81, base_url="http://x")
    with pytest.raises(ValueError):
        devices.create(store, "ok", scope="projects:a", base_url="http://x")


def test_changelog_never_holds_token_or_hash(store):
    d = devices.create(store, "iPhone", actor="test", base_url="http://x")
    devices.revoke(store, d["id"], actor="test")
    h = hashlib.sha256(d["token"].encode()).hexdigest()
    rows = store.db.execute("SELECT * FROM changelog WHERE item_kind = 'app_device'").fetchall()
    assert [r["action"] for r in rows] == ["create", "revoke"]
    text = json.dumps([dict(r) for r in store.db.execute("SELECT * FROM changelog")])
    assert d["token"] not in text and h not in text and d["token"][4:] not in text


def test_authenticate_ok_returns_device_without_hash(store):
    d = devices.create(store, "iPhone", base_url="http://x")
    dev = devices.authenticate(store, f"Bearer {d['token']}", now=T0)
    assert dev["id"] == d["id"] and dev["name"] == "iPhone" and dev["status"] == "active"
    assert "token_hash" not in dev and "token" not in dev
    assert dev["last_seen_at"] == "2026-12-06 10:00:00"


@pytest.mark.parametrize("header", [None, "", "   ", "Bearer", "Bearer   "])
def test_authenticate_missing(store, header):
    assert _code(store, header) == "token_missing"


def test_authenticate_wrong_scheme_and_malformed(store):
    d = devices.create(store, "iPhone", base_url="http://x")
    assert _code(store, f"Basic {d['token']}") == "token_invalid"           # only the Bearer scheme
    assert _code(store, d["token"]) == "token_invalid"                      # token without scheme
    assert _code(store, f"Bearer {d['token']} extra") == "token_invalid"
    assert _code(store, "Bearer fdk_short") == "token_invalid"
    assert _code(store, f"Bearer {d['token'].lower()}") == "token_invalid"  # Base32 is upper case; the token is exact


def test_authenticate_unknown_and_tampered_token(store):
    d = devices.create(store, "iPhone", base_url="http://x")
    assert _code(store, f"Bearer {devices.new_token()}") == "token_invalid"
    last = d["token"][-1]
    tampered = d["token"][:-1] + ("A" if last != "A" else "B")
    assert _code(store, f"Bearer {tampered}") == "token_invalid"


def test_header_spacing_and_scheme_case(store):
    """Documented behaviour: the scheme is case-insensitive (RFC 7235), surrounding/repeated spaces and tabs are fine."""
    d = devices.create(store, "iPhone", base_url="http://x")
    for h in (f"bearer {d['token']}", f"BEARER {d['token']}", f"  Bearer    {d['token']}  ", f"Bearer\t{d['token']}"):
        assert devices.authenticate(store, h, touch_seen=False)["id"] == d["id"]


def test_each_token_belongs_to_its_own_device(store):
    a = devices.create(store, "iPhone", base_url="http://x")
    b = devices.create(store, "iPad", base_url="http://x")
    assert devices.authenticate(store, f"Bearer {a['token']}", touch_seen=False)["id"] == a["id"]
    assert devices.authenticate(store, f"Bearer {b['token']}", touch_seen=False)["id"] == b["id"]
    devices.revoke(store, b["id"], actor="test")
    assert _code(store, f"Bearer {b['token']}") == "token_revoked"
    assert devices.authenticate(store, f"Bearer {a['token']}", touch_seen=False)["id"] == a["id"]   # a is untouched


def test_revoke(store):
    d = devices.create(store, "iPhone", base_url="http://x")
    assert devices.authenticate(store, f"Bearer {d['token']}", touch_seen=False)["id"] == d["id"]
    r = devices.revoke(store, d["id"], actor="test")
    assert r["status"] == "revoked" and r["revoked_by"] == "test" and r["already"] is False
    assert _code(store, f"Bearer {d['token']}") == "token_revoked"
    again = devices.revoke(store, d["id"], actor="other")
    assert again["already"] is True and again["revoked_by"] == "test"
    with pytest.raises(LookupError):
        devices.revoke(store, 999)
    with pytest.raises(ValueError):
        devices.revoke(store, "abc")


def test_touch_writes_at_most_every_300_seconds(store):
    d = devices.create(store, "iPhone", base_url="http://x")
    seen = lambda: store.db.execute("SELECT last_seen_at FROM app_device WHERE id = ?", (d["id"],)).fetchone()[0]
    assert devices.touch(store, d["id"], now=T0) is True
    assert seen() == "2026-12-06 10:00:00"
    assert devices.touch(store, d["id"], now=T0 + timedelta(seconds=120)) is False
    devices.authenticate(store, f"Bearer {d['token']}", now=T0 + timedelta(seconds=299))
    assert seen() == "2026-12-06 10:00:00"                          # no write within 300 s
    assert devices.touch(store, d["id"], now=T0 + timedelta(seconds=300)) is True
    assert seen() == "2026-12-06 10:05:00"
    devices.authenticate(store, f"Bearer {d['token']}", now=T0 + timedelta(seconds=900))
    assert seen() == "2026-12-06 10:15:00"
    devices.revoke(store, d["id"])
    assert devices.touch(store, d["id"], now=T0 + timedelta(hours=1)) is False     # revoked devices are not touched


def test_listing_without_hashes(store):
    a = devices.create(store, "iPhone", base_url="http://x")
    b = devices.create(store, "iPad", base_url="http://x")
    devices.revoke(store, a["id"])
    items = devices.listing(store)
    assert [i["id"] for i in items] == [b["id"], a["id"]]
    assert [i["status"] for i in items] == ["active", "revoked"]
    for i in items:
        assert "token_hash" not in i and "token" not in i
    text = json.dumps(items)
    assert a["token"] not in text and hashlib.sha256(a["token"].encode()).hexdigest() not in text


def test_auth_error_codes():
    assert AuthError("token_revoked").message
    with pytest.raises(ValueError):
        AuthError("nope")


# ---------------------------------------------------------------- CLI
def test_cli_create_list_revoke(tmp_path, capsys):
    from fundus import cli
    from fundus.store import Store
    p = tmp_path / "cli.sqlite"
    Store(p).close()
    capsys.readouterr()
    assert cli.main(["--db", str(p), "devices", "create", "Falks iPhone"]) == 0
    out = capsys.readouterr().out
    assert "nur einmal sichtbar" in out
    token = next(w for w in out.split() if w.startswith("fdk_") and B32_TOKEN.match(w))
    assert cli.main(["--db", str(p), "devices", "list"]) == 0
    items = json.loads(capsys.readouterr().out)
    assert items[0]["name"] == "Falks iPhone" and items[0]["status"] == "active"
    assert token not in json.dumps(items)
    st = Store(p)
    assert devices.authenticate(st, f"Bearer {token}", touch_seen=False)["id"] == items[0]["id"]
    st.close()
    capsys.readouterr()
    assert cli.main(["--db", str(p), "devices", "revoke", str(items[0]["id"])]) == 0
    assert json.loads(capsys.readouterr().out)["status"] == "revoked"
    st = Store(p)
    assert _code(st, f"Bearer {token}") == "token_revoked"
    st.close()
    assert cli.main(["--db", str(p), "devices", "create"]) == 1          # no name
    assert cli.main(["--db", str(p), "devices", "revoke", "99"]) == 1    # unknown id


# ---------------------------------------------------------------- admin REST
@pytest.fixture
def client(tmp_path):
    from fundus import mcp_server as m
    m.configure(tmp_path / "t.sqlite")
    server = m.build_server()
    from mcp.server.transport_security import TransportSecuritySettings
    app = server.streamable_http_app(streamable_http_path="/mcp",
                                    transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
                                    host="127.0.0.1")
    from starlette.testclient import TestClient
    yield TestClient(app), m
    m.configure(m.DEFAULT_DB)


def test_admin_devices_create_list_revoke(client):
    c, m = client
    r = c.post("/api/admin/devices", json={"action": "create", "name": "Falks iPhone"})
    assert r.status_code == 200
    d = r.json()
    assert B32_TOKEN.match(d["token"]) and d["pair_path"].startswith("fundus://pair?u=http%3A%2F%2Ftestserver&t=fdk_")
    r = c.get("/api/admin/devices")
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    items = r.json()["items"]
    assert items[0]["id"] == d["id"] and "token_hash" not in items[0] and d["token"] not in r.text
    assert devices.authenticate(m._store(), f"Bearer {d['token']}", touch_seen=False)["id"] == d["id"]
    r = c.post("/api/admin/devices", json={"action": "revoke", "id": d["id"]})
    assert r.status_code == 200 and r.json()["status"] == "revoked"
    assert c.post("/api/admin/devices", json={"action": "revoke", "id": 999}).status_code == 404
    assert c.post("/api/admin/devices", json={"action": "create", "name": ""}).status_code == 400
    assert c.post("/api/admin/devices", json={"action": "explode"}).status_code == 400


def test_admin_devices_cross_origin_refused(client):
    c, m = client
    r = c.post("/api/admin/devices", json={"action": "create", "name": "evil"}, headers={"origin": "http://evil.example"})
    assert r.status_code == 403
    assert devices.listing(m._store()) == []
    r = c.post("/api/admin/devices", json={"action": "create", "name": "ok"}, headers={"origin": "http://testserver"})
    assert r.status_code == 200
