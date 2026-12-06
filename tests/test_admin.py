"""Administration (fundus/admin.py, /api/admin/…): settings with origin, API keys apart and never returned, validation,
tests of unsaved values, Gemini with an API key, vLLM priority – never network."""
import json
import os
import stat

import pytest

from fundus import admin, config, gemini, llm
from test_llm import Resp, fake_server

REAL_GENERATE = gemini.generate        # taken at import, before conftest blocks Gemini calls


@pytest.fixture
def files(tmp_path, monkeypatch):
    cfg, sec = tmp_path / "config.json", tmp_path / "secrets.json"
    cfg.write_text(json.dumps({"llm_api": "openai", "llm_url": "http://gpu:8001/v1", "llm_model_text": "qwen"}))
    monkeypatch.setenv("FUNDUS_CONFIG", str(cfg))
    monkeypatch.setenv("FUNDUS_SECRETS", str(sec))
    for e in [e for envs in config.LLM_ENV.values() for e in envs] + [e for envs in config.VERTEX_ENV.values() for e in envs]:
        monkeypatch.delenv(e, raising=False)
    config._cache.clear()
    admin._restart_needed.clear()
    yield cfg, sec
    gemini.reload()


def field(v, key):
    return next(f for g in v["groups"] for f in g["fields"] if f["key"] == key)


def test_view_shows_origin_and_never_a_key(files):
    cfg, sec = files
    sec.write_text(json.dumps({"vertex_api_key": "AIza-SECRET"}))
    v = admin.view()
    assert field(v, "llm_url")["value"] == "http://gpu:8001/v1" and field(v, "llm_url")["origin"] == "config"
    assert field(v, "llm_model_vision")["origin"] == "default"
    k = field(v, "vertex_api_key")
    assert k["is_set"] is True and k["value"] is None and k["origin"] == "secrets"
    assert "SECRET" not in json.dumps(v)


def test_save_keys_go_to_secrets_file_0600_and_can_be_removed(files):
    cfg, sec = files
    r = admin.save({"vertex_api_key": " AIza-NEW ", "llm_priority": "10", "site_label": "Spark"})
    assert r["changed"] == ["llm_priority", "site_label", "vertex_api_key"] and r["restart"] == ["site_label"]
    assert json.loads(sec.read_text()) == {"vertex_api_key": "AIza-NEW"}
    assert stat.S_IMODE(os.stat(sec).st_mode) == 0o600
    c = json.loads(cfg.read_text())
    assert c["llm_priority"] == 10 and "vertex_api_key" not in c and c["llm_url"] == "http://gpu:8001/v1"
    assert config.vertex_settings()["api_key"] == "AIza-NEW" and config.llm_settings()["priority"] == 10
    assert "AIza" not in json.dumps(r)
    assert admin.save({"vertex_api_key": ""})["changed"] == ["vertex_api_key"]
    assert json.loads(sec.read_text()) == {} and config.vertex_settings()["api_key"] is None
    assert admin.save({"llm_priority": ""})["changed"] == ["llm_priority"]          # empty = back to the default
    assert "llm_priority" not in json.loads(cfg.read_text())
    assert admin.save({"llm_url": "http://gpu:8001/v1/"})["changed"] == []          # same value (trailing slash) = no change


def test_legacy_key_in_config_moves_to_secrets(files):
    cfg, sec = files
    cfg.write_text(json.dumps({"llm_api_key": "old-token"}))
    config._cache.clear()
    admin.save({"llm_api_key": "new-token"})
    assert "llm_api_key" not in json.loads(cfg.read_text()) and json.loads(sec.read_text())["llm_api_key"] == "new-token"


def test_validation_and_env_lock(files, monkeypatch):
    for bad, msg in (({"llm_url": "ftp://x"}, "http"), ({"llm_embed_dim": "12"}, "zwischen"), ({"llm_api": "grpc"}, "Auswahl"),
                     ({"nope": 1}, "unbekannte"), ({"vertex_api_key": "a\nb"}, "ungültig")):
        with pytest.raises(ValueError, match=msg):
            admin.save(bad)
    monkeypatch.setenv("FUNDUS_LLM_URL", "http://env:1")
    assert field(admin.view(), "llm_url")["locked"] is True
    with pytest.raises(ValueError, match="Umgebungsvariable"):
        admin.save({"llm_url": "http://other:1"})


def test_llm_test_uses_the_draft_and_reports_steps(files, monkeypatch):
    def answer(url, body):
        if url.endswith("/models"):
            return {"data": [{"id": "qwen-new"}, {"id": "emb"}]}
        if url.endswith("/chat/completions"):
            assert body["model"] == "qwen-new" and body["priority"] == 5
            return {"choices": [{"message": {"content": '{"capital": "Paris"}'}, "finish_reason": "stop"}]}
        if url.endswith("/embeddings"):
            return {"data": [{"index": 0, "embedding": [0.1] * 2048}]}
        raise AssertionError(url)
    sent = fake_server(monkeypatch, answer)
    r = admin.test_llm({"llm_url": "http://new:9000/v1", "llm_model_text": "qwen-new", "llm_model_vision": "qwen-new",
                        "llm_model_embed": "emb", "llm_priority": "5"})
    assert r["ok"], r["steps"]
    assert all(s["url"].startswith("http://new:9000/v1") for s in sent)        # the draft, not the saved server
    assert config.llm_settings()["url"] == "http://gpu:8001/v1"               # nothing saved
    assert r["served"] == ["emb", "qwen-new"] and "api_key" not in r["settings"]


def test_llm_test_endpoint_down(files, monkeypatch):
    import urllib.error

    def urlopen(req, timeout=None):
        raise urllib.error.URLError("connection refused")
    monkeypatch.setattr(llm.urllib.request, "urlopen", urlopen)
    r = admin.test_llm({})
    assert r["ok"] is False and len(r["steps"]) == 1 and "refused" in r["steps"][0]["detail"]


def test_priority_only_for_openai(files, monkeypatch):
    sent = fake_server(monkeypatch, lambda url, body: {})
    llm.post("http://x/v1/chat/completions", {"model": "m"}, 5, {"api": "openai", "priority": 10})
    llm.post("http://x/api/chat", {"model": "m"}, 5, {"api": "ollama", "priority": 10})
    llm.post("http://x/v1/chat/completions", {"model": "m"}, 5, {"api": "openai", "priority": None})
    assert [("priority" in s["body"]) for s in sent] == [True, False, False] and sent[0]["body"]["priority"] == 10


def test_gemini_api_key_sign_in_and_header(files, monkeypatch, tmp_path):
    monkeypatch.setattr(gemini, "generate", REAL_GENERATE)            # the real request building, with a fake urlopen
    admin.save({"vertex_api_key": "AIza-KEY", "vertex_key_file": str(tmp_path / "none.json")})
    assert gemini.credentials() == ("api_key", None)                                  # auto: no service account → key
    assert gemini.endpoint("gemini-x").startswith("https://generativelanguage.googleapis.com/v1beta/models/gemini-x")
    admin.save({"vertex_api_backend": "vertex"})
    assert gemini.endpoint("gemini-x") == "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-x:generateContent"
    sent = []

    def urlopen(req, timeout=None):
        sent.append((req.full_url, dict(req.header_items())))
        return Resp(json.dumps({"candidates": [{"content": {"parts": [{"text": '{"ok": true}'}]}}], "usageMetadata": {}}).encode())
    monkeypatch.setattr(gemini.urllib.request, "urlopen", urlopen)
    ans, _ = gemini.generate("gemini-x", [{"text": "hi"}], {"type": "OBJECT"})
    url, headers = sent[0]
    assert ans == {"ok": True} and "AIza" not in url
    assert headers.get("X-goog-api-key") == "AIza-KEY" and "Authorization" not in headers
    admin.save({"vertex_auth": "gcloud"})
    assert gemini.credentials() == ("gcloud", None)
    rep = admin.test_gemini({"vertex_auth": "api_key", "vertex_api_key": ""})        # empty draft key = the stored one
    assert rep["auth"] == "api_key" and rep["steps"][0]["ok"] and "AIza" not in json.dumps(rep)


def test_gemini_reload_applies_workers_and_models(files):
    admin.save({"vertex_workers": "7", "vertex_models": "m1=Eins; m2=Zwei"})
    assert gemini.WORKERS == 7 and gemini.DEFAULT == "m1" and [m[0] for m in gemini.MODELS] == ["m1", "m2"]
    admin.save({"vertex_models": ""})
    assert gemini.MODELS == gemini.BUILTIN_MODELS


def test_rest_api(files, store):
    from fundus import mcp_server as m
    from test_reviews import call
    m.configure(store.path)
    code, v = call(m, m.admin_api, path="/api/admin/settings", path_params={"sub": "settings"})
    assert code == 200 and {g["id"] for g in v["groups"]} == {"general", "llm", "gemini"}
    code, r = call(m, m.admin_api, "POST", "/api/admin/settings", path_params={"sub": "settings"},
                   body={"changes": {"llm_model_text": "qwen-x", "vertex_api_key": "AIza-REST"}})
    assert code == 200 and r["changed"] == ["llm_model_text", "vertex_api_key"] and "AIza" not in json.dumps(r)
    row = store.db.execute("SELECT detail FROM changelog WHERE item_kind='portal' AND item_id='settings'").fetchone()
    assert row and "AIza" not in row[0] and "vertex_api_key" in row[0]
    code, r = call(m, m.admin_api, "POST", "/api/admin/settings", path_params={"sub": "settings"}, body={"changes": {"llm_url": "x"}})
    assert code == 400
    code, r = call(m, m.admin_api, "POST", "/api/admin/settings", path_params={"sub": "settings"},
                   body={"changes": {"llm_model_text": "evil"}}, origin="http://evil.example")
    assert code == 403
    code, s = call(m, m.admin_api, path="/api/admin/system", path_params={"sub": "system"})
    assert code == 200 and s["database"]["bytes"] > 0 and "slides" in s["counts"]


def test_gemini_switch_off_refuses_reviews(files):
    admin.save({"vertex_enabled": False})
    assert gemini.models()["enabled"] is False
    with pytest.raises(ValueError, match="switched off"):
        gemini.check_model(None)
    admin.save({"vertex_enabled": True})
    assert gemini.models()["enabled"] is True and gemini.check_model(None) == gemini.DEFAULT


def test_interactive_priority_for_searches(files, monkeypatch):
    sent = fake_server(monkeypatch, lambda url, body: {})
    s = {"api": "openai", "priority": 10, "priority_interactive": 1}
    llm.post("http://x/v1/embeddings", {"model": "m"}, 5, s)
    with llm.interactive():
        llm.post("http://x/v1/embeddings", {"model": "m"}, 5, s)
        llm.post("http://x/v1/embeddings", {"model": "m"}, 5, {"api": "openai", "priority": 10})   # no own value: background
    assert [x["body"]["priority"] for x in sent] == [10, 1, 10]


def test_pins_today_modules_setup(files, store):
    from fundus import projects, today
    from fundus.exhibits import create_set
    create_set(store, "alpha", "A", folders=["a"])
    create_set(store, "beta", "B", folders=["b"])
    assert projects.set_pins(store, ["beta", "nope", "beta"])["project_pins"] == ["beta"]
    assert projects.get_pins(store) == ["beta"]
    with pytest.raises(ValueError):
        projects.set_pins(store, "beta")
    t = today.today(store, hours=48)
    assert set(t) >= {"decisions", "activity", "attention", "headline"} and t["attention"]["stale_days"] == 14
    m = admin.modules(store)
    assert m == {"research": False, "media": False, "cloud": False, "app": False}
    admin.save({"module_media": "on"})
    assert admin.modules(store)["media"] is True
    s = admin.setup_state(store)
    assert s["total"] == 5 and not s["complete"]


def test_set_favorites_and_presentation_names(files, store):
    from fundus import decks, projects
    from fundus import mcp_server as m
    from fundus.exhibits import create_set
    s = create_set(store, "alpha", "A", folders=["a"])
    sid = s["id"] if isinstance(s, dict) and "id" in s else store.db.execute("SELECT id FROM exhibit_set WHERE slug = 'a'").fetchone()[0]
    assert projects.set_set_favorites(store, [sid, 99999, str(sid)])["set_favorites"] == [sid]
    assert projects.get_set_favorites(store) == [sid]
    # technical deck names are replaced for display; rename sets the real presentation name
    assert decks._technical("Fabrikam-Status-quo-report-2026-11-13-preview", "x")
    assert decks._technical("deck-main", "deck-main") and not decks._technical("D3 Konzeptioneller Teil (HSG)", "D3 Konzeptioneller Teil (HSG)")
    assert decks.pretty_name("Northwind_AI_Deck_2026-10-24") == "Northwind AI Deck 2026-10-24"
    with store.batch("test"):
        store.db.execute("INSERT INTO exhibit_sequence(project, name, title, source) VALUES ('alpha', 'deck_v1', 'deck_v1', 'manifest')")
    d = decks.list_sequences(store, "alpha")[0]
    assert d["title_derived"] and d["title"] == "deck v1"
    decks.rename_sequence(store, "alpha/deck_v1", "Board-Workshop März – KI im Vertrieb")
    d = decks.list_sequences(store, "alpha")[0]
    assert d["title"] == "Board-Workshop März – KI im Vertrieb" and "title_derived" not in d
    m.configure(store.path)
    out = m.exhibit_set(store, "rename", slug=str(sid), title="01 Board-Workshop – KI im Vertrieb")
    assert out["title"] == "01 Board-Workshop – KI im Vertrieb"
