"""Security review 6.12.2026: Host check for every route, recipe commands only after terminal approval, admin test
endpoints keep stored secrets at the saved endpoints, Vertex fields validated, executable URLs refused."""
import asyncio
import json

import pytest

from fundus import admin, dataset_storage as dst
from fundus.mcp_server import HostGuard


def _call(app, host, path="/api/health"):
    sent = []

    async def receive():
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(msg):
        sent.append(msg)
    scope = {"type": "http", "method": "GET", "path": path, "headers": [(b"host", host.encode())] if host is not None else []}
    asyncio.run(app(scope, receive, send))
    return sent


async def _ok_app(scope, receive, send):
    await send({"type": "http.response.start", "status": 200, "headers": [(b"content-type", b"text/plain")]})
    await send({"type": "http.response.body", "body": b"ok"})


def test_host_guard_rejects_foreign_hosts_and_adds_frame_headers():
    g = HostGuard(_ok_app, ["127.0.0.1:8010", "fundus.example.ts.net:8010", "127.0.0.1:*", "localhost:*"])
    for bad in ("evil.example:8010", "127.0.0.1:9999", "", None, "127.0.0.1.evil.example:80"):
        assert _call(g, bad)[0]["status"] == 421, bad
    for good in ("127.0.0.1:8010", "127.0.0.1:5555", "LOCALHOST:1", "fundus.example.ts.net"):
        start = _call(g, good)[0]
        assert start["status"] == 200, good
        h = dict(start["headers"])
        assert h[b"x-frame-options"] == b"SAMEORIGIN" and h[b"content-security-policy"] == b"frame-ancestors 'self'"
        assert h[b"referrer-policy"] == b"same-origin"


def test_recipe_command_needs_terminal_approval(store, tmp_path, monkeypatch):
    from fundus import datasets as ds
    from tests.test_dataset_storage import _downloaded
    a, _ = _downloaded(store, tmp_path)
    ref = a["ref"]
    ds.update(store, ref, {"recipe": {"command": "echo hi > \"$FUNDUS_REHYDRATE_DIR/x\""}}, actor="portal")
    row = ds._row(store, ref)
    rec = dst.recipe_of(store, row)
    assert dst.recipe_command(rec)
    assert not dst.command_approved(store, row["id"], rec)
    with pytest.raises(RuntimeError, match="nicht freigegeben"):
        dst.default_fetch({**rec, "_approved": False}, tmp_path)
    dst.approve_command(store, ref)
    assert dst.command_approved(store, row["id"], rec)
    ds.update(store, ref, {"recipe": {"command": "echo changed"}}, actor="portal")      # a changed line needs a new approval
    assert not dst.command_approved(store, row["id"], dst.recipe_of(store, ds._row(store, ref)))


def test_vertex_fields_cannot_change_the_host():
    for key, bad in (("vertex_location", "attacker.example?"), ("vertex_location", "x/y"), ("vertex_project", "a.b/c")):
        with pytest.raises(ValueError):
            admin._clean(admin.FIELDS[key], bad)
    assert admin._clean(admin.FIELDS["vertex_location"], "europe-west6") == "europe-west6"
    assert admin._clean(admin.FIELDS["vertex_project"], "fundus-review") == "fundus-review"


def test_llm_test_does_not_send_the_stored_key_to_a_draft_url(monkeypatch):
    from fundus import config, llm
    base = {**{k[4:]: v for k, v in config.LLM_DEFAULTS.items() if k.startswith("llm_")},
            "url": "http://127.0.0.1:8001/v1", "embed_url": "http://127.0.0.1:8001/v1", "api_key": "sk-STORED", "enabled": True}
    monkeypatch.setattr(config, "llm_settings", lambda: dict(base))
    seen = []
    import urllib.request

    def fake_urlopen(req, *a, **k):
        url = req.full_url if hasattr(req, "full_url") else str(req)
        auth = req.get_header("Authorization") if hasattr(req, "get_header") else None
        seen.append((url, auth))
        raise OSError("no network in tests")
    monkeypatch.setattr(urllib.request, "urlopen", fake_urlopen)
    admin.test_llm({"llm_url": "http://attacker.example/v1"})
    hits = [x for x in seen if "attacker" in x[0]]
    assert hits, seen                       # the test really called the draft endpoint …
    assert all(not auth for _, auth in hits)   # … but without the stored key
    seen.clear()
    admin.test_llm({})                      # saved endpoint: the stored key is still used
    assert any(auth and "sk-STORED" in auth for _, auth in seen), seen


def test_executable_urls_refused(store):
    for bad in ("javascript:alert(1)", " JaVaScRiPt:x", "data:text/html,x", "vbscript:x"):
        with pytest.raises(ValueError):
            store.document("T", url=bad, publisher="P")
    assert store.document("T", url="https://example.org/a", publisher="P")
