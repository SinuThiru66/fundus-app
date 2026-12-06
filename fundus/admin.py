"""Administration of this Fundus (portal #verwaltung): settings of the local language model, Gemini (incl. an API key),
the installation name and public address – read, validate, save, test – plus a read-only system overview.

Where values live:
- ordinary settings in the active config file (``config.writable_config_file()``: the existing config file, else
  <data dir>/config.json), written atomically;
- API keys in ``config.secrets_file()`` (<user config dir>/secrets.json, mode 0600). The portal never receives a key:
  only whether one is set. Keys are not logged; the change log records only which settings changed.
- A value set by an environment variable wins over both and is shown locked (the operator set it for the service).

Tests of unsaved values (``test_llm``, ``test_gemini``) use the draft from the form merged over the saved settings and
call the endpoints directly – they never change the running configuration.
"""
from __future__ import annotations

import json
import re
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

import fundus.log
from fundus import config

log = fundus.log.get(__name__)

STARTED = time.time()
_restart_needed: set[str] = set()     # keys saved since the server started that only apply after a restart

# Field kinds: text, url, int, bool, select, secret. "restart": applies only after `systemctl --user restart fundus-mcp`.
_API_OPTIONS = [("openai", "OpenAI-kompatibel (vLLM, LM Studio, llama.cpp)"), ("ollama", "Ollama")]
_AUTH_OPTIONS = [("auto", "Automatisch (Dienstkonto → API-Schlüssel → gcloud)"), ("api_key", "API-Schlüssel"),
                 ("service_account", "Dienstkonto-Schlüsseldatei (Vertex AI)"), ("gcloud", "gcloud-Anmeldung (Vertex AI)")]
_MODULE_OPTIONS = [("auto", "Automatisch"), ("on", "Immer zeigen"), ("off", "Ausblenden")]
_BACKEND_OPTIONS = [("gemini", "Google AI Studio (Gemini API)"), ("vertex", "Vertex AI Express")]

GROUPS = [
    {"id": "general", "title": "Allgemein", "lede": "Name und Adresse dieser Fundus-Installation.", "fields": [
        {"key": "site_label", "label": "Name der Installation", "kind": "text", "restart": True,
         "help": "Erscheint in Statistik und MCP-Hinweisen, z. B. „Spark (Hero)“."},
        {"key": "public_url", "label": "Öffentliche Adresse", "kind": "url", "restart": True,
         "help": "Basis für Links in Antworten (Portal, Folien, Fotos, Datensätze). Leer: die Adresse, an der der Server lauscht."},
        {"key": "module_research", "label": "Modul Forschung", "kind": "select", "options": _MODULE_OPTIONS,
         "help": "Forschungsregister (Hypothesen, Findings). Automatisch: sichtbar, sobald es Einträge gibt."},
        {"key": "module_media", "label": "Modul Mediathek", "kind": "select", "options": _MODULE_OPTIONS,
         "help": "Fotos und Videos der Feldforschung. Automatisch: sichtbar, sobald Medien importiert sind."},
        {"key": "module_cloud", "label": "Modul Fundus Cloud", "kind": "select", "options": _MODULE_OPTIONS,
         "help": "Foliensätze verschlüsselt mit anderen Fundus-Installationen austauschen. Automatisch: sichtbar, sobald verbunden."},
        {"key": "module_app", "label": "Modul iPhone-App", "kind": "select", "options": _MODULE_OPTIONS,
         "help": "Schnittstelle für die iPhone-App (Geräte-Schlüssel unter Verwaltung → Geräte). Automatisch: an, sobald ein Gerät angelegt ist."},
    ]},
    {"id": "llm", "title": "Sprachmodell", "lede": "Sprach-, Bild- und Embedding-Modell für Beschreibungen, Fragen, "
     "Verschlagwortung und semantische Suche – lokal (vLLM, Ollama, LM Studio) oder bei einem externen Anbieter mit "
     "API-Schlüssel (OpenAI-kompatibel). Ohne Modell ausschalten: Fundus arbeitet dann mit Volltextsuche. Änderungen gelten "
     "sofort, auch für laufende Hintergrundjobs.", "fields": [
        {"key": "llm_enabled", "label": "Sprachmodell verwenden", "kind": "bool",
         "help": "Aus: Volltextsuche statt semantischer Suche; Datensätze und Fotos bleiben unbeschrieben."},
        {"key": "llm_api", "label": "Schnittstelle", "kind": "select", "options": _API_OPTIONS},
        {"key": "llm_url", "label": "Server (Chat und Bilder)", "kind": "url", "placeholder": "http://127.0.0.1:8001/v1"},
        {"key": "llm_embed_url", "label": "Server für Embeddings", "kind": "url", "placeholder": "leer = wie oben",
         "help": "Nur nötig, wenn Embeddings auf einem anderen Port laufen (vLLM)."},
        {"key": "llm_api_key", "label": "API-Schlüssel", "kind": "secret",
         "help": "Für externe Anbieter (OpenAI u. a.) oder Server, die einen Bearer-Token verlangen."},
        {"key": "llm_model_text", "label": "Textmodell", "kind": "text", "models": True},
        {"key": "llm_model_vision", "label": "Bildmodell", "kind": "text", "models": True,
         "help": "Muss Bilder annehmen (Fotos und Videos der Mediathek)."},
        {"key": "llm_model_embed", "label": "Embedding-Modell", "kind": "text", "models": True, "warn":
         "Ein anderes Embedding-Modell braucht eine Neuberechnung der Vektoren (fundus embed … --activate), sonst findet die semantische Suche nichts."},
        {"key": "llm_embed_dim", "label": "Gespeicherte Embedding-Dimension", "kind": "int", "min": 64, "max": 8192, "warn":
         "Eine andere Dimension braucht eine Neuberechnung der Vektoren."},
        {"key": "llm_num_ctx", "label": "Kontextfenster (nur Ollama)", "kind": "int", "min": 2048, "max": 1048576},
        {"key": "llm_no_think", "label": "Nachdenken ausschalten", "kind": "bool",
         "help": "Sendet enable_thinking = false (Qwen3 auf vLLM) – sonst verbraucht das Nachdenken die Tokens."},
        {"key": "llm_priority_interactive", "label": "Priorität: Suchen und Fragen", "kind": "int", "min": -100, "max": 100,
         "optional": True, "help": "Nur vLLM mit --scheduling-policy priority, kleiner = wichtiger. Gilt für Suchanfragen, "
         "Gruppierung der Foliensuche und Fragen an Datensätze. Leer: wie Hintergrund."},
        {"key": "llm_priority", "label": "Priorität: Hintergrund", "kind": "int", "min": -100, "max": 100, "optional": True,
         "help": "Beschreibungen, Verschlagwortung von Fotos, Embeddings des Archivs. Leer: nicht senden (zählt bei vLLM als 0)."},
    ]},
    {"id": "gemini", "title": "Gemini", "lede": "Prüfungen von Folien durch Gemini (Prüfschleife). Mit einem API-Schlüssel "
     "aus Google AI Studio geht es ohne Google-Cloud-Projekt; Vertex AI braucht Dienstkonto oder gcloud.", "fields": [
        {"key": "vertex_enabled", "label": "Gemini verwenden", "kind": "bool",
         "help": "Aus: keine Gemini-Prüfungen; die Knöpfe „Mit Gemini prüfen“ verschwinden. Prüfungen durch Personen gehen weiter."},
        {"key": "vertex_auth", "label": "Anmeldung", "kind": "select", "options": _AUTH_OPTIONS},
        {"key": "vertex_api_key", "label": "API-Schlüssel", "kind": "secret",
         "help": "Wird nur auf diesem Rechner gespeichert (secrets.json, nur für dich lesbar) und als Header gesendet."},
        {"key": "vertex_api_backend", "label": "API-Schlüssel gehört zu", "kind": "select", "options": _BACKEND_OPTIONS},
        {"key": "vertex_project", "label": "Google-Cloud-Projekt (Vertex AI)", "kind": "text", "pattern": r"[a-z][a-z0-9-]{4,29}"},
        {"key": "vertex_location", "label": "Region (Vertex AI)", "kind": "text", "placeholder": "global", "pattern": r"[a-z0-9-]{1,40}",
         "help": "Die neuesten Modelle gibt es nur am globalen Endpunkt."},
        {"key": "vertex_key_file", "label": "Dienstkonto-Schlüsseldatei", "kind": "text", "path": True,
         "help": "Pfad auf diesem Rechner. Der Inhalt wird nie angezeigt."},
        {"key": "vertex_models", "label": "Modelle", "kind": "text", "placeholder": "gemini-4-argon=Gemini 4; gemini-3.8-flash=Flash",
         "help": "„id=Bezeichnung; …“ – das erste ist das Standardmodell. Leer: eingebaute Liste."},
        {"key": "vertex_workers", "label": "Folien gleichzeitig prüfen", "kind": "int", "min": 1, "max": 16},
    ]},
]
FIELDS = {f["key"]: f for g in GROUPS for f in g["fields"]}
GENERAL_ENV = {"site_label": ("FUNDUS_SITE_LABEL",), "public_url": ("FUNDUS_PUBLIC_URL",)}
MODULE_KEYS = ("module_research", "module_media", "module_cloud", "module_app")
GEMINI_KEYS = {k for k in FIELDS if k.startswith("vertex_")}


def _envs(key: str) -> tuple:
    return config.LLM_ENV.get(key) or config.VERTEX_ENV.get(key) or GENERAL_ENV.get(key) or ()


def _default(key: str):
    if key in MODULE_KEYS:
        return "auto"
    if key in config.LLM_DEFAULTS:
        return config.LLM_DEFAULTS[key]
    if key in config.VERTEX_DEFAULTS:
        return str(config.default_vertex_key_file()) if key == "vertex_key_file" else config.VERTEX_DEFAULTS[key]
    if key == "site_label":
        return socket.gethostname()
    if key == "public_url":
        return config.url_for(config.server_host(), config.server_port())
    return None


def _current(key: str) -> tuple:
    """(value, origin) as the running server sees it; public_url set by our own announce_server counts as config."""
    envs = _envs(key)
    if key == "public_url" and config.ANNOUNCED_PUBLIC_URL:
        envs = ()
    return config._setting(key, envs, _default(key))


def _shown(f: dict, value):
    if f["kind"] == "bool":
        return config._bool(value)
    if f["kind"] == "int":
        try:
            return None if value in (None, "") else int(value)
        except (TypeError, ValueError):
            return None
    if f["key"] == "vertex_models" and isinstance(value, list):
        return "; ".join(f"{x[0]}={x[-1]}" if isinstance(x, (list, tuple)) else str(x) for x in value)
    return value


def view() -> dict:
    """Every setting with value (never for secrets: only `is_set`), origin, default and whether it is locked by the
    environment. Plus the file locations and the keys that wait for a restart."""
    groups = []
    for g in GROUPS:
        fields = []
        for f in g["fields"]:
            value, origin = _current(f["key"])
            row = {k: v for k, v in f.items() if k != "options"}
            if f.get("options"):
                row["options"] = [{"value": v, "label": lbl} for v, lbl in f["options"]]
            row.update(origin=origin, locked=origin.startswith("env:"))
            if f["kind"] == "secret":
                row["is_set"] = value not in (None, "")
                row["value"] = None
            else:
                row["value"] = _shown(f, value)
                row["default"] = _shown(f, _default(f["key"]))
            if f.get("path") and row.get("value"):
                row["exists"] = Path(str(row["value"])).expanduser().is_file()
            fields.append(row)
        groups.append({k: v for k, v in g.items() if k != "fields"} | {"fields": fields})
    return {"groups": groups, "restart_needed": sorted(_restart_needed),
            "config_file": config.display_path(config.writable_config_file()),
            "secrets_file": config.display_path(config.secrets_file())}


# ---------------------------------------------------------------- validate and save
def _clean(f: dict, raw):
    """Validated value to store, or None = remove (back to the default). Raises ValueError with a German message."""
    k, label = f["kind"], f["label"]
    if raw is None or (isinstance(raw, str) and not raw.strip() and k != "bool"):
        return None
    if k == "bool":
        return config._bool(raw)
    if k == "int":
        try:
            v = int(str(raw).strip())
        except ValueError:
            raise ValueError(f"{label}: ganze Zahl erwartet") from None
        if not f.get("min", -10**9) <= v <= f.get("max", 10**9):
            raise ValueError(f"{label}: zwischen {f.get('min')} und {f.get('max')}")
        return v
    v = str(raw).strip()
    if len(v) > 4096 or "\n" in v or "\r" in v:
        raise ValueError(f"{label}: ungültiger Wert")
    if k == "select" and v not in {o for o, _ in f["options"]}:
        raise ValueError(f"{label}: unbekannte Auswahl „{v}“")
    if f.get("pattern") and not re.fullmatch(f["pattern"], v):     # e.g. the Vertex region goes into a host name
        raise ValueError(f"{label}: ungültiger Wert")
    if k == "url":
        if not v.startswith(("http://", "https://")) or " " in v:
            raise ValueError(f"{label}: Adresse mit http:// oder https:// erwartet")
        v = v.rstrip("/")
    return v


def _write_json(p: Path, data: dict, private: bool) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    if private:
        try:
            os.chmod(p.parent, 0o700)
        except OSError:
            pass
    mode = 0o600 if private else (p.stat().st_mode & 0o777 if p.exists() else 0o644)
    fd, tmp = tempfile.mkstemp(dir=p.parent, prefix=p.name + ".", suffix=".tmp")
    try:
        os.fchmod(fd, mode)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(data, fh, ensure_ascii=False, indent=2)
            fh.write("\n")
        os.replace(tmp, p)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _read_raw(p: Path) -> dict:
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return {}
    except (OSError, ValueError) as e:
        raise ValueError(f"{config.display_path(p)} ist nicht lesbar ({type(e).__name__}) – bitte von Hand prüfen") from None
    if not isinstance(d, dict):
        raise ValueError(f"{config.display_path(p)} enthält kein JSON-Objekt")
    return d


def save(changes: dict, store=None) -> dict:
    """Save {key: value}. Empty/None removes the key (back to the default; for a secret: delete the key). Locked
    (environment) and unknown keys are refused. Returns view() plus `changed` (keys) and `restart` (keys that need one)."""
    if not isinstance(changes, dict) or not changes:
        raise ValueError("keine Änderungen")
    cleaned = {}
    for key, raw in changes.items():
        f = FIELDS.get(key)
        if not f:
            raise ValueError(f"unbekannte Einstellung „{key}“")
        if _current(key)[1].startswith("env:"):
            raise ValueError(f"{f['label']}: per Umgebungsvariable gesetzt ({_current(key)[1][4:]}) – hier nicht änderbar")
        cleaned[key] = _clean(f, raw)
    cfg_path, sec_path = config.writable_config_file(), config.secrets_file()
    cfg, sec = _read_raw(cfg_path), _read_raw(sec_path)
    changed, cfg_dirty, sec_dirty = [], False, False
    for key, v in cleaned.items():
        secret = FIELDS[key]["kind"] == "secret"
        target = sec if secret else cfg
        if secret and key in cfg:          # an older key in the config file moves to secrets.json
            cfg.pop(key)
            cfg_dirty = True
            changed.append(key)
        if v is None and key in target:
            target.pop(key)
        elif v is not None and v != target.get(key):
            target[key] = v
        else:
            continue
        changed.append(key)
        sec_dirty, cfg_dirty = sec_dirty or secret, cfg_dirty or not secret
    changed = sorted(set(changed))
    if not changed:
        return view() | {"changed": [], "restart": []}
    if cfg_dirty:
        _write_json(cfg_path, cfg, private=False)
    if sec_dirty:
        _write_json(sec_path, sec, private=True)
    config._cache.clear()
    restart = [k for k in changed if FIELDS[k].get("restart")]
    _restart_needed.update(restart)
    if "public_url" in changed and config.ANNOUNCED_PUBLIC_URL:      # links in answers use the new address at once
        os.environ["FUNDUS_PUBLIC_URL"] = (cfg.get("public_url") or _default("public_url")).rstrip("/")
    if GEMINI_KEYS & set(changed) and "fundus.gemini" in sys.modules:
        sys.modules["fundus.gemini"].reload()
    if store is not None:
        with store.batch("portal"):
            store.log("portal", "settings", "update", {"changed": changed})    # names only, never values
    return view() | {"changed": changed, "restart": restart}


# ---------------------------------------------------------------- tests
def _draft(draft: dict | None, prefix: str) -> dict:
    """Draft values of one group (keys with prefix), cleaned; secrets only when typed in (else the stored one)."""
    out = {}
    for key, raw in (draft or {}).items():
        f = FIELDS.get(key)
        if not f or not key.startswith(prefix):
            continue
        if f["kind"] == "secret" and (raw is None or str(raw) == ""):
            continue
        out[key[len(prefix):]] = _clean(f, raw)
    return out


def _step(steps: list, sid: str, label: str, fn):
    t = time.monotonic()
    try:
        ok, detail, extra = fn()
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")[:240]
        ok, detail, extra = False, f"HTTP {e.code}: {body}", None
    except Exception as e:     # noqa: BLE001 – a test reports everything
        ok, detail, extra = False, f"{type(e).__name__}: {e}"[:300], None
    steps.append({"id": sid, "label": label, "ok": ok, "detail": detail, "ms": round((time.monotonic() - t) * 1000)})
    return extra


def test_llm(draft: dict | None = None, vision: bool = False) -> dict:
    """Test the local model with the form's values over the saved ones: endpoint and model list, the three configured
    models listed, a JSON answer from the text model, the embedding dimension and (with `vision`) an image answer."""
    from fundus import llm
    s = config.llm_settings()
    follows = s["embed_url"] == s["url"]          # no own embedding server saved: it follows the chat server
    d = _draft(draft, "llm_")
    for k, v in d.items():
        s[k] = config.LLM_DEFAULTS["llm_" + k] if v is None else v
    if not s.get("embed_url") or ("url" in d and "embed_url" not in d and follows):
        s["embed_url"] = s["url"]
    s["url"], s["embed_url"] = str(s["url"]).rstrip("/"), str(s["embed_url"]).rstrip("/")
    saved = config.llm_settings()
    if "api_key" not in d and (s["url"] != str(saved["url"]).rstrip("/") or s["embed_url"] != str(saved["embed_url"]).rstrip("/")):
        s["api_key"] = None        # security review 6.12.2026: the stored key only goes to the saved endpoints
    s["enabled"] = config._bool(s["enabled"])
    steps, served = [], []
    is_oa = s["api"] == "openai"

    def models_at(url):
        if is_oa:
            return [m.get("id") for m in llm.get(llm.openai_base(url) + "/models", 8, s).get("data", [])]
        return [m.get("name") or m.get("model") for m in llm.get(url + "/api/tags", 8, s).get("models", [])]

    def endpoint():
        served.extend(models_at(s["url"]))
        return True, f"{len(served)} Modell(e): {', '.join(served[:6])}{' …' if len(served) > 6 else ''}", None
    _step(steps, "endpoint", f"Server erreichbar ({s['url']})", endpoint)
    if not steps[-1]["ok"]:
        return {"ok": False, "steps": steps, "served": [], "settings": _public(s)}
    if is_oa and s["embed_url"] != s["url"]:
        def emb_endpoint():
            more = models_at(s["embed_url"])
            served.extend(more)
            return True, f"{len(more)} Modell(e): {', '.join(more[:6])}", None
        _step(steps, "embed_endpoint", f"Embedding-Server erreichbar ({s['embed_url']})", emb_endpoint)
    for role, label in (("model_text", "Textmodell"), ("model_vision", "Bildmodell"), ("model_embed", "Embedding-Modell")):
        name = s[role]
        _step(steps, f"{role}_listed", f"{label} „{name}“ angeboten",
              lambda name=name: (llm._have(name, served), "ja" if llm._have(name, served) else "nicht in der Liste des Servers", None))

    def text():
        schema = {"type": "object", "properties": {"capital": {"type": "string"}}, "required": ["capital"]}
        msgs = [{"role": "system", "content": "You answer with JSON only."},
                {"role": "user", "content": 'What is the capital of France? Answer as {"capital": "…"}.'}]
        if is_oa:
            ans = llm.openai_chat_json(s["model_text"], msgs, schema, 200, 120, s)
        else:
            r = llm.post(s["url"] + "/api/chat", {"model": s["model_text"], "messages": msgs, "format": schema, "stream": False,
                                                  "think": False, "options": {"temperature": 0, "num_predict": 200}}, 120, s)
            ans = json.loads(r["message"]["content"])
        ok = isinstance(ans, dict) and "paris" in str(ans.get("capital", "")).lower()
        return ok, f"Antwort: {json.dumps(ans, ensure_ascii=False)[:120]}", None
    _step(steps, "text", "Textmodell antwortet mit JSON", text)

    def embedding():
        if is_oa:
            vec = llm.openai_embed(s["model_embed"], ["Fundus embedding test"], 60, {**s, "url": s["embed_url"]})[0]
        else:
            vec = (llm.post(s["embed_url"] + "/api/embed", {"model": s["model_embed"], "input": ["Fundus embedding test"]},
                            60, s).get("embeddings") or [[]])[0]
        n = len(vec or [])
        ok = n >= int(s["embed_dim"])
        return ok, (f"{n} Dimensionen (gespeichert: {min(n, int(s['embed_dim']))})" if ok else
                    f"Modell liefert {n} Dimensionen, eingestellt sind {s['embed_dim']}"), None
    _step(steps, "embed", "Embedding-Modell liefert Vektoren", embedding)
    if vision:
        def image():
            prompt = 'Which colour is the square in the middle of this picture? Answer with JSON: {"colour": "…"}'
            jpeg = llm._test_jpeg()
            if is_oa:
                msgs = [{"role": "user", "content": [{"type": "text", "text": prompt}, llm.openai_image_part(jpeg)]}]
                ans = llm.openai_chat_json(s["model_vision"], msgs, None, 300, 180, s)
            else:
                import base64
                r = llm.post(s["url"] + "/api/chat", {"model": s["model_vision"], "format": "json", "stream": False, "think": False,
                                                      "messages": [{"role": "user", "content": prompt,
                                                                    "images": [base64.b64encode(jpeg).decode()]}]}, 180, s)
                ans = json.loads(r["message"]["content"])
            colour = str((ans or {}).get("colour", "")).lower() if isinstance(ans, dict) else ""
            ok = "red" in colour or "rot" in colour
            return ok, f"Antwort: {json.dumps(ans, ensure_ascii=False)[:120]}" + ("" if ok else " – rotes Quadrat nicht erkannt"), None
        _step(steps, "vision", "Bildmodell erkennt ein Testbild", image)
    return {"ok": all(x["ok"] for x in steps), "steps": steps, "served": sorted({m for m in served if m}),
            "settings": _public(s)}


def _public(s: dict) -> dict:
    return {k: v for k, v in s.items() if k not in ("api_key", "origin")}


GEMINI_API = "https://generativelanguage.googleapis.com/v1beta"


def test_gemini(draft: dict | None = None) -> dict:
    """Test Gemini with the form's values over the saved ones: sign-in, (API key at AI Studio) the model list, and one
    tiny structured answer from the default model (a fraction of a cent). Keys and tokens never appear in the result."""
    from fundus import gemini
    vx = config.vertex_settings()
    d = _draft(draft, "vertex_")
    for k, v in d.items():
        vx[k] = config.VERTEX_DEFAULTS["vertex_" + k] if v is None else v
    models = _parse_models(vx["models"])
    model_ids = [i for i, _ in models] if models else [i for i, _, _ in gemini.BUILTIN_MODELS]
    model = model_ids[0]
    key = vx.get("api_key")
    key_file = str(Path(str(vx.get("key_file") or config.default_vertex_key_file())).expanduser())
    auth = vx.get("auth") or "auto"
    if auth == "auto":
        auth = "service_account" if os.path.isfile(key_file) else "api_key" if key else "gcloud"
    steps, extra = [], {"auth": auth, "model": model, "models": model_ids}
    headers = {}

    def sign_in():
        if auth == "api_key":
            if not key:
                return False, "kein API-Schlüssel hinterlegt", None
            headers["x-goog-api-key"] = key
            return True, "API-Schlüssel vorhanden (" + ("Google AI Studio" if vx["api_backend"] == "gemini" else "Vertex AI Express") + ")", None
        if auth == "service_account":
            if not os.path.isfile(key_file):
                return False, f"keine Schlüsseldatei unter {config.display_path(Path(key_file))}", None
            headers["Authorization"] = "Bearer " + gemini._sa_token(key_file)[0]
            return True, f"Dienstkonto ({config.display_path(Path(key_file))}) – Token erhalten", None
        headers["Authorization"] = "Bearer " + gemini._gcloud_token()
        return True, "gcloud-Anmeldung – Token erhalten", None
    _step(steps, "credentials", "Anmeldung", sign_in)
    if not steps[-1]["ok"]:
        return {"ok": False, "steps": steps, **extra}
    if auth == "api_key" and vx["api_backend"] == "gemini":
        def listing():
            req = urllib.request.Request(f"{GEMINI_API}/models?pageSize=1000", headers=headers)
            with urllib.request.urlopen(req, timeout=20) as r:
                names = {m.get("name", "").split("/", 1)[-1] for m in json.load(r).get("models", [])}
            missing = [m for m in model_ids if m not in names]
            extra["served"] = sorted(n for n in names if n.startswith("gemini"))
            return not missing, ("alle Modelle verfügbar" if not missing else f"nicht verfügbar: {', '.join(missing)}"), None
        _step(steps, "models", "Modelle beim Schlüssel verfügbar", listing)
    if auth == "api_key":
        url = (f"https://aiplatform.googleapis.com/v1/publishers/google/models/{model}:generateContent"
               if vx["api_backend"] == "vertex" else f"{GEMINI_API}/models/{model}:generateContent")
    else:
        loc = vx["location"]
        host = "aiplatform.googleapis.com" if loc == "global" else f"{loc}-aiplatform.googleapis.com"
        url = f"https://{host}/v1/projects/{vx['project']}/locations/{loc}/publishers/google/models/{model}:generateContent"

    def call():
        body = {"contents": [{"role": "user", "parts": [{"text": 'Reply with the JSON object {"ok": true}.'}]}],
                "generationConfig": {"responseMimeType": "application/json", "maxOutputTokens": 1024, "temperature": 0,
                                     "responseSchema": {"type": "OBJECT", "properties": {"ok": {"type": "BOOLEAN"}}, "required": ["ok"]}}}
        req = urllib.request.Request(url, data=json.dumps(body).encode(), headers={**headers, "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=120) as r:
            d = json.load(r)
        c = (d.get("candidates") or [{}])[0]
        text = "".join(p.get("text", "") for p in (c.get("content") or {}).get("parts", []) if not p.get("thought"))
        ans = json.loads(text or "{}")
        tokens = (d.get("usageMetadata") or {}).get("totalTokenCount")
        return bool(ans.get("ok")), f"Antwort {json.dumps(ans)}, {tokens} Tokens", None
    _step(steps, "model", f"Modell „{model}“ antwortet", call)
    return {"ok": all(x["ok"] for x in steps), "steps": steps, **extra}


def _parse_models(v):
    if not v:
        return None
    if isinstance(v, list):
        return [(str(x[0]), str(x[-1])) if isinstance(x, (list, tuple)) else (str(x), str(x)) for x in v]
    return [(i.strip(), (lbl or i).strip()) for i, _, lbl in (x.partition("=") for x in str(v).split(";") if x.strip())]


# ---------------------------------------------------------------- system overview
def _git() -> dict:
    try:
        out = subprocess.run(["git", "-C", str(config.REPO_ROOT), "log", "-1", "--format=%h%x09%cs%x09%s"],
                             capture_output=True, text=True, timeout=5)
        h, date, subj = (out.stdout.strip().split("\t") + ["", "", ""])[:3]
        dirty = subprocess.run(["git", "-C", str(config.REPO_ROOT), "status", "--porcelain", "--untracked-files=no"],
                               capture_output=True, text=True, timeout=5).stdout.strip()
        return {"commit": h, "date": date, "subject": subj[:120], "modified": bool(dirty)} if h else {}
    except (OSError, subprocess.SubprocessError):
        return {}


def _timers() -> list[dict]:
    if not shutil.which("systemctl"):
        return []
    try:
        out = subprocess.run(["systemctl", "--user", "list-timers", "fundus-*", "--all", "--output=json"],
                             capture_output=True, text=True, timeout=5)
        rows = json.loads(out.stdout or "[]")
    except (OSError, subprocess.SubprocessError, ValueError):
        return []

    def ts(us):
        return time.strftime("%Y-%m-%d %H:%M", time.localtime(us / 1e6)) if us else None
    return [{"unit": r.get("unit"), "service": r.get("activates"), "next": ts(r.get("next")), "last": ts(r.get("last"))}
            for r in rows if isinstance(r, dict)]


def _listen(data: Path) -> str:
    info = config._read_json(config.server_info_file(data))      # written by this server at start (bind address)
    if info.get("host") and info.get("port"):
        return f"{info['host']}:{info['port']}"
    return f"{config.server_host()}:{config.server_port()}"


def system(store) -> dict:
    """Read-only overview: version, server process, database, disk, folders, background timers, counts."""
    db = Path(store.path) if getattr(store, "path", None) else config.default_db()
    size = lambda p: p.stat().st_size if p.exists() else 0     # noqa: E731
    data = db.parent
    backups = sorted(data.glob("backup-*.sqlite"), key=lambda p: p.stat().st_mtime)
    du = shutil.disk_usage(data)
    counts = {}
    for label, sql in (("slides", "SELECT count(*) FROM exhibit"), ("datasets", "SELECT count(*) FROM dataset"),
                       ("photos", "SELECT count(*) FROM photo"), ("items", "SELECT count(*) FROM observation"),
                       ("documents", "SELECT count(*) FROM document")):
        try:
            counts[label] = store.db.execute(sql).fetchone()[0]
        except Exception:     # noqa: BLE001 – optional tables
            log.debug("optional table missing in the system overview", exc_info=True)
    return {
        "version": _git(), "python": sys.version.split()[0], "pid": os.getpid(), "started": time.strftime(
            "%Y-%m-%d %H:%M", time.localtime(STARTED)), "host": socket.gethostname(),
        "public_url": config.public_url(), "listen": _listen(data),
        "database": {"path": config.display_path(db), "bytes": size(db), "wal_bytes": size(Path(str(db) + "-wal")),
                     "backups": len(backups), "backup_bytes": sum(size(p) for p in backups),
                     "last_backup": backups[-1].name if backups else None},
        "disk": {"total": du.total, "free": du.free},
        "folders": {"data": config.display_path(data), "projects_root": config.display_path(config.projects_root()),
                    "mck_skill": config.display_path(config.mck_skill_dir()),
                    "config_file": config.display_path(config.writable_config_file()),
                    "secrets_file": config.display_path(config.secrets_file())},
        "timers": _timers(), "counts": counts, "restart_needed": sorted(_restart_needed),
        "search_health": _search_health(store),
    }


def _search_health(store) -> dict | None:
    """Semantic search state and fallback counter for the system tab (same as GET /api/health)."""
    try:
        from fundus import health
        return health.health(store)
    except Exception:     # noqa: BLE001 – the overview must never fail on it
        log.warning("search health failed in the system overview", exc_info=True)
        return None


# ---------------------------------------------------------------- modules and first steps (0.3)
def _count(store, sql: str) -> int:
    try:
        return int(store.db.execute(sql).fetchone()[0] or 0)
    except Exception:     # noqa: BLE001 – optional tables
        log.debug("optional table missing", exc_info=True)
        return 0


def modules(store) -> dict:
    """Which optional areas the portal shows: research, media, cloud – 'on'/'off' from the settings, 'auto' = only when
    there is something (so a new installation has no empty areas). The decision lives in the module registry
    (fundus/modules/__init__.py: enabled); the server registers the tools and routes of the same modules."""
    from fundus import modules as mods
    return mods.enabled(store)


def evidence_count(store) -> int:
    return sum(_count(store, f"SELECT count(*) FROM {t}") for t in ("observation", "fact", "quote", "study", "practice", "forecast"))


def setup_state(store) -> dict:
    """The five first steps of a new installation and whether each is done (for the checklist on "Heute")."""
    llm = config.llm_settings(with_origin=True)
    vx = config.vertex_settings(with_origin=True)
    mcp_calls = _count(store, "SELECT coalesce(sum(calls), 0) FROM usage")
    steps = [
        {"id": "name", "label": "Name der Installation", "done": config._setting("site_label", ("FUNDUS_SITE_LABEL",), None)[0] not in (None, ""),
         "href": "#verwaltung?t=allgemein"},
        {"id": "mcp", "label": "Claude Code verbinden", "done": mcp_calls > 0,
         "command": f"claude mcp add --transport http fundus {config.public_url()}/mcp"},
        {"id": "llm", "label": "Sprachmodell wählen", "done": not llm["enabled"] or llm["origin"]["url"] != "default"
         or llm["origin"]["enabled"] != "default", "href": "#verwaltung?t=llm"},
        {"id": "gemini", "label": "Gemini-Prüfung (optional)", "done": (not vx["enabled"]) or vx["origin"]["api_key"] != "default"
         or vx["origin"]["key_file"] != "default" or Path(vx["key_file"]).is_file(), "optional": True, "href": "#verwaltung?t=gemini"},
        {"id": "content", "label": "Erste Inhalte", "done": _count(store, "SELECT count(*) FROM exhibit") > 0 or evidence_count(store) > 0},
    ]
    return {"steps": steps, "done": sum(1 for s in steps if s["done"]), "total": len(steps),
            "complete": all(s["done"] for s in steps if not s.get("optional"))}
