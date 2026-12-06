"""Read API of the iPhone app (fundus/app_api.py + fundus/modules/app.py, 0.3.7 WP-S3): library, set manifest, stable revs,
changes, images, device-token guard, ETag/304, module switch. Temporary databases only; tokens are made at run time."""
import hashlib
import json

import pytest

from fundus import app_api, archive, decks, devices, projects, trash
from fundus import exhibits as ex
from test_exhibits import page, png_bytes, reg, write, projects as projects_root  # noqa: F401

HEX64 = set("0123456789abcdef")


def _slide(store, root, rel, title, rgb, w=640, h=360):
    r = reg(store, write(root, rel, page(title, extra="x" * 1500), png=png_bytes(w, h, rgb)))
    return r["exhibit_id"]


def build_lib(store, root) -> dict:
    """Two projects, three visible sets, an empty set, a trashed set, two decks (one keeps an older version), one archived
    deck slide."""
    _slide(store, root, "Muster-Studie/exhibits/start", "Start", (1, 1, 1))
    a1 = ex.create_set(store, "beispiel-akademie", "01 Auftakt", folders=["auftakt"])
    projects.set_title(store, "beispiel-akademie", "26 Beispiel Akademie")
    projects.set_title(store, "muster-studie", "25 Muster Studie")
    a2 = ex.create_set(store, "beispiel-akademie", "02 Vertiefung", folders=["vertiefung"])
    empty = ex.create_set(store, "beispiel-akademie", "03 Leer", folders=["leer"])
    gone = ex.create_set(store, "beispiel-akademie", "04 Weg", folders=["weg"])
    ids = {}
    for slug, title, rgb in (("teil-1", "Teil 1: Ausgangslage", (10, 10, 10)), ("markt", "Der Markt wächst um 10 Prozent", (20, 20, 20)),
                             ("kunden", "Kundinnen erwarten Beratung", (30, 30, 30)), ("plan", "Drei Schritte führen zum Ziel", (40, 40, 40)),
                             ("anhang-10", "Anhang 10", (50, 50, 50)), ("anhang-9", "Anhang 9", (60, 60, 60))):
        ids[slug] = _slide(store, root, f"Beispiel-Akademie/auftakt/{slug}", title, rgb)
    ids["tief"] = _slide(store, root, "Beispiel-Akademie/vertiefung/tief", "Vertiefung", (70, 70, 70))
    ids["weg"] = _slide(store, root, "Beispiel-Akademie/weg/weg", "Weg", (80, 80, 80))
    decks.set_sequence(store, "beispiel-akademie", "deck-kurz", [str(ids["markt"]), str(ids["kunden"]), str(ids["plan"])],
                       title="Kurzfassung für den Workshop", set_ref=a1["id"])
    _slide(store, root, "Beispiel-Akademie/auftakt/markt", "Der Markt wächst um 12 Prozent", (21, 21, 21))   # v2
    decks.set_sequence(store, "beispiel-akademie", "deck-handout",
                       [str(ids["teil-1"]), str(ids["markt"]), str(ids["plan"]), str(ids["kunden"])],
                       title="Handout – Auftakt", set_ref=a1["id"])
    archive.archive(store, "slide", [ids["kunden"]])
    trash.trash(store, "set", [gone["id"]])
    app_api._clear_cache()
    return {"a1": a1["id"], "a2": a2["id"], "empty": empty["id"], "gone": gone["id"], "ids": ids,
            "kurz": store.db.execute("SELECT id FROM exhibit_sequence WHERE name = 'deck-kurz'").fetchone()[0],
            "handout": store.db.execute("SELECT id FROM exhibit_sequence WHERE name = 'deck-handout'").fetchone()[0]}


@pytest.fixture
def lib(store, projects_root):
    return build_lib(store, projects_root)


# ------------------------------------------------------------------ pure functions
def test_iso_and_shorten():
    assert app_api.iso("2026-12-03 02:28:00") == "2026-12-03T02:28:00Z"
    assert app_api.iso("2026-12-03T03:28:00+01:00") == "2026-12-03T02:28:00Z"
    assert app_api.iso("2026-12-03T02:28:00.5Z") == "2026-12-03T02:28:00Z"
    assert app_api.iso(None) is None
    assert app_api._shorten("Kurzfassung für den Workshop") == "Kurzfassung für den"
    assert app_api._shorten("Handout – Online session for dealers") == "Handout – Online session"
    assert app_api._shorten("Donaudampfschifffahrtsgesellschaft") == "Donaudampfschifffahrtsge"
    assert app_api._natural_key("anhang-9") < app_api._natural_key("anhang-10")


def test_library_shape_and_order(store, lib):
    L = app_api.library(store)
    assert set(L) == {"api", "generated_at", "rev", "project_sort", "favorites", "projects", "sets"}
    assert L["api"] == 1 and L["project_sort"] == "name_asc" and L["generated_at"].endswith("Z") and len(L["rev"]) == 16
    assert [p["id"] for p in L["projects"]] == ["muster-studie", "beispiel-akademie"]       # "25 Muster…" < "26 Beispiel…"
    pa = L["projects"][1]
    assert pa["title"] == "26 Beispiel Akademie" and pa["short"] == "Beispiel Akademie" and pa["position"] == 1
    assert pa["sets"] == [lib["a1"], lib["a2"]]                      # empty set and trashed set are missing
    ids = [s["id"] for s in L["sets"]]
    assert lib["empty"] not in ids and lib["gone"] not in ids
    s1 = next(s for s in L["sets"] if s["id"] == lib["a1"])
    assert s1["slides"] == 5 and s1["favorite"] is False and s1["title"] == "01 Auftakt" and s1["slug"] == "01-auftakt"
    assert [d["name"] for d in s1["decks"]] == ["deck-handout", "deck-kurz"]
    hand, kurz = s1["decks"]
    assert hand["default"] is True and kurz["default"] is False
    assert kurz["short_label"] == "Kurzfassung für den" and kurz["label_derived"] is True and len(kurz["short_label"]) <= 24
    assert hand["title"] == "Handout – Auftakt" and hand["slides"] == 4 and kurz["slides"] == 3
    cover = store.db.execute("SELECT v.png_sha FROM exhibit e JOIN exhibit_version v ON v.exhibit_id = e.id "
                             "AND v.n = e.current_version WHERE e.id = ?", (lib["ids"]["teil-1"],)).fetchone()[0]
    assert s1["cover"] == cover                                      # first slide of the default deck
    for p in L["projects"]:
        assert p["updated_at"].endswith("Z")
    projects.set_set_favorites(store, [lib["a2"], lib["gone"]])
    L2 = app_api.library(store)
    assert L2["favorites"] == [lib["a2"]] and next(s for s in L2["sets"] if s["id"] == lib["a2"])["favorite"] is True
    assert L2["rev"] != L["rev"]
    projects.set_sort(store, "name_desc")
    assert [p["id"] for p in app_api.library(store)["projects"]] == ["beispiel-akademie", "muster-studie"]


def test_manifest(store, lib):
    M = app_api.set_manifest(store, lib["a1"])
    assert set(M) == {"api", "generated_at", "rev", "set", "slides", "all", "decks"}
    assert M["set"] == {"id": lib["a1"], "project": "beispiel-akademie", "project_title": "26 Beispiel Akademie",
                        "title": "01 Auftakt", "updated_at": M["set"]["updated_at"]}
    by = {s["id"]: s for s in M["slides"]}
    ids = lib["ids"]
    markt = by[ids["markt"]]
    assert markt["version"] == 2 and markt["title"] == "Der Markt wächst um 12 Prozent"
    assert set(markt) == {"id", "slug", "kind", "title", "so_what", "notes", "sources", "speaker_notes", "body_text", "version",
                          "img", "w", "h", "confidence", "review_stage", "updated_at"}
    assert set(markt["img"]) <= HEX64 and markt["w"] == 640 and markt["h"] == 360 and markt["speaker_notes"] is None
    assert all(s["body_text"] is None or len(s["body_text"]) <= 1000 for s in M["slides"])
    assert any(s["body_text"] and len(s["body_text"]) == 1000 for s in M["slides"])
    assert by[ids["kunden"]]["archived"] is True
    assert all("archived" not in s for i, s in by.items() if i != ids["kunden"])
    from fundus import reviews
    st = reviews.slide_status(store, ids=list(by))
    for i, s in by.items():
        assert s["confidence"] == st[i]["level"] and s["review_stage"] == st[i]["stage"]
    assert M["all"]["order"] == [ids["teil-1"], ids["markt"], ids["plan"], ids["anhang-9"], ids["anhang-10"]]
    decks_ = {d["name"]: d for d in M["decks"]}
    kurz = decks_["deck-kurz"]
    assert [it["id"] for it in kurz["items"]] == [ids["markt"], ids["kunden"], ids["plan"]]
    first = kurz["items"][0]
    assert first["version"] == 1 and first["title"] == "Der Markt wächst um 10 Prozent" and first["img"] != markt["img"]
    assert "title" not in kurz["items"][2]
    hand = decks_["deck-handout"]
    assert hand["default"] is True and [it["pos"] for it in hand["items"]] == [1, 2, 3, 4]
    assert hand["items"][1]["version"] == 2 and "title" not in hand["items"][1]
    with pytest.raises(LookupError):
        app_api.set_manifest(store, lib["empty"])
    with pytest.raises(LookupError):
        app_api.set_manifest(store, lib["gone"])
    with pytest.raises(LookupError):
        app_api.set_manifest(store, 99999)


def test_rev_stable_and_sensitive(store, lib, projects_root):
    r1 = app_api.set_manifest(store, lib["a1"])["rev"]
    assert app_api.set_manifest(store, lib["a1"])["rev"] == r1
    assert app_api.set_revs(store)[lib["a1"]] == r1                  # cached batch path == single manifest
    app_api._clear_cache()
    assert app_api.set_revs(store)[lib["a1"]] == r1
    lrev = app_api.library(store)["rev"]
    assert app_api.library(store)["rev"] == lrev
    seen = {r1}

    def changed():
        r = app_api.set_manifest(store, lib["a1"])["rev"]
        assert r not in seen and app_api.set_revs(store)[lib["a1"]] == r
        seen.add(r)

    _slide(store, projects_root, "Beispiel-Akademie/auftakt/plan", "Drei Schritte führen zum Ziel", (41, 41, 41))   # new version
    changed()
    ids = lib["ids"]
    decks.set_sequence(store, "beispiel-akademie", "deck-handout", [str(ids["plan"]), str(ids["teil-1"])], set_ref=lib["a1"])
    changed()
    ex.rename_set(store, lib["a1"], title="01 Auftakt neu")
    changed()
    archive.archive(store, "slide", [ids["anhang-9"]])
    changed()
    assert app_api.library(store)["rev"] != lrev
    for sid, rev in app_api.set_revs(store).items():                  # every set: batch rev == single manifest rev
        assert app_api.set_manifest(store, sid)["rev"] == rev


def test_changes(store, lib, projects_root):
    revs = app_api.set_revs(store)
    L = app_api.library(store)
    known = {str(k): v for k, v in revs.items()}
    same = app_api.changes(store, known, L["rev"])
    assert same == {"api": 1, "library_rev": L["rev"], "library_changed": False, "sets": {}}
    _slide(store, projects_root, "Beispiel-Akademie/vertiefung/tief", "Vertiefung", (71, 71, 71))
    trash.trash(store, "set", [lib["a1"]])
    ch = app_api.changes(store, {**known, "424242": "0" * 16}, L["rev"])
    assert ch["library_changed"] is True and ch["library_rev"] != L["rev"]
    assert ch["sets"][str(lib["a1"])] == {"state": "removed"} and ch["sets"]["424242"] == {"state": "removed"}
    c2 = ch["sets"][str(lib["a2"])]
    assert c2["state"] == "changed" and c2["rev"] == app_api.set_manifest(store, lib["a2"])["rev"] and c2["updated_at"].endswith("Z")
    with pytest.raises(ValueError, match="too_many"):
        app_api.changes(store, {str(i): "x" for i in range(501)}, None)
    with pytest.raises(ValueError, match="bad_set_id"):
        app_api.changes(store, {"abc": "x"}, None)


def test_image_file(store, lib):
    sha = app_api.set_manifest(store, lib["a1"])["slides"][0]["img"]
    for tier, ctype in (("preview", "image/png"), ("full", "image/png"), ("w2400", "image/webp")):
        p, t = app_api.image_file(store, sha, tier)
        assert p.is_file() and t == ctype and p.parent.parent == ex.files_dir(store)
    with pytest.raises(ValueError):
        app_api.image_file(store, "../../etc/passwd", "full")
    with pytest.raises(ValueError):
        app_api.image_file(store, sha, "html")
    with pytest.raises(LookupError):
        app_api.image_file(store, "0" * 64, "full")
    weg = store.db.execute("SELECT v.png_sha FROM exhibit_version v WHERE v.exhibit_id = ?", (lib["ids"]["weg"],)).fetchone()[0]
    assert ex.file_path(store, weg, "png").is_file()
    with pytest.raises(LookupError):                                   # the file exists, but the slide is in the trash
        app_api.image_file(store, weg, "full")
    old = app_api.set_manifest(store, lib["a1"])["decks"][1]["items"][0]["img"]    # pinned older version: allowed
    assert app_api.image_file(store, old, "full")[0].is_file()


def test_hello_features(store):
    h = app_api.hello(store, "missing", None, "0.3.7", "Spark")
    assert h["api"] == 1 and h["auth"] == "missing" and "device" not in h and h["server_time"].endswith("Z")
    assert h["features"] == ["tier.w2400", "deck_labels", "speaker_notes", "favorites.write", "search"]
    h = app_api.hello(store, "ok", {"id": 3, "name": "Test", "scope": "all"}, "0.3.7", "Spark")
    assert h["device"] == {"id": 3, "name": "Test"}


# ------------------------------------------------------------------ routes
@pytest.fixture
def app(tmp_path, projects_root):
    from fundus import mcp_server as m
    m.configure(tmp_path / "app.sqlite")
    server = m.build_server()
    from mcp.server.transport_security import TransportSecuritySettings
    asgi = server.streamable_http_app(streamable_http_path="/mcp", host="127.0.0.1",
                                      transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False))
    from starlette.testclient import TestClient
    with m._lock:
        st = m._store()
        info = build_lib(st, projects_root)
        tok = devices.create(st, "Testgerät", base_url="http://x")
        dead = devices.create(st, "Altes Gerät", base_url="http://x")
        devices.revoke(st, dead["id"])
    info.update(token=tok["token"], device_id=tok["id"], dead=dead["token"], store=st)
    yield TestClient(asgi), info
    m.configure(m.DEFAULT_DB)


def _h(token):
    return {"Authorization": f"Bearer {token}"}


GUARDED = [("GET", "/api/app/v1/library"), ("GET", "/api/app/v1/sets/1"), ("POST", "/api/app/v1/changes"),
           ("GET", f"/api/app/v1/img/{'0' * 64}.preview"), ("HEAD", f"/api/app/v1/img/{'0' * 64}.full"),
           ("GET", "/api/app/v1/img/not-a-hash.full"), ("GET", "/api/app/v1/search?q=markt"),
           ("POST", "/api/app/v1/favorites")]


def test_every_route_but_hello_needs_the_token(app):
    c, info = app
    for method, path in GUARDED:
        for headers, code in (({}, "token_missing"), (_h(info["dead"]), "token_revoked"), (_h("fdk_" + "A" * 52), "token_invalid"),
                              ({"Authorization": "Basic Zm9vOmJhcg=="}, None)):
            r = c.request(method, path, headers=headers, json={} if method == "POST" else None)
            assert r.status_code == 401, (method, path, headers)
            assert r.headers["www-authenticate"] == "Bearer"
            assert "access-control-allow-origin" not in r.headers
            if method != "HEAD":
                body = r.json()
                assert body["error"] in devices.CODES and body["message"]
                if code:
                    assert body["error"] == code
                assert info["token"] not in r.text


def test_library_etag_and_304(app):
    c, info = app
    r = c.get("/api/app/v1/library", headers=_h(info["token"]))
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    body = r.json()
    assert r.headers["etag"] == f'"{body["rev"]}"' and body["api"] == 1
    r2 = c.get("/api/app/v1/library", headers={**_h(info["token"]), "If-None-Match": r.headers["etag"]})
    assert r2.status_code == 304 and r2.content == b"" and r2.headers["etag"] == r.headers["etag"]
    r3 = c.get("/api/app/v1/library", headers={**_h(info["token"]), "If-None-Match": f'W/"x", W/{r.headers["etag"]}'})
    assert r3.status_code == 304
    assert c.get("/api/app/v1/library", headers={**_h(info["token"]), "If-None-Match": '"other"'}).status_code == 200
    assert "access-control-allow-origin" not in r.headers
    pre = c.options("/api/app/v1/library", headers={"Origin": "https://evil.example", "Access-Control-Request-Method": "GET"})
    assert "access-control-allow-origin" not in pre.headers


def test_set_route(app):
    c, info = app
    r = c.get(f"/api/app/v1/sets/{info['a1']}", headers=_h(info["token"]))
    assert r.status_code == 200 and r.headers["etag"] == f'"{r.json()["rev"]}"'
    assert c.get(f"/api/app/v1/sets/{info['a1']}", headers={**_h(info["token"]), "If-None-Match": r.headers["etag"]}).status_code == 304
    for sid in (99999, info["empty"], info["gone"]):
        r = c.get(f"/api/app/v1/sets/{sid}", headers=_h(info["token"]))
        assert r.status_code == 404 and r.json() == {"error": "set_not_found", "message": "Foliensatz nicht gefunden."}


def test_changes_route(app):
    c, info = app
    lib_ = c.get("/api/app/v1/library", headers=_h(info["token"])).json()
    known = {str(s["id"]): s["rev"] for s in lib_["sets"]}
    r = c.post("/api/app/v1/changes", headers=_h(info["token"]), json={"library_rev": lib_["rev"], "known": known})
    assert r.status_code == 200 and r.json() == {"api": 1, "library_rev": lib_["rev"], "library_changed": False, "sets": {}}
    r = c.post("/api/app/v1/changes", headers=_h(info["token"]), json={"known": {str(i): "x" for i in range(501)}})
    assert r.status_code == 400 and r.json()["error"] == "too_many" and r.json()["message"]
    for bad in ({"known": []}, {"known": {"abc": "x"}}, {"known": {"1": 5}}):
        r = c.post("/api/app/v1/changes", headers=_h(info["token"]), json=bad)
        assert r.status_code == 400 and r.json()["error"] in ("bad_request", "bad_set_id")
    r = c.post("/api/app/v1/changes", headers={**_h(info["token"]), "Content-Type": "text/plain"}, content=b"{}")
    assert r.status_code == 415
    r = c.post("/api/app/v1/changes", headers={**_h(info["token"]), "Origin": "https://evil.example"}, json={"known": {}})
    assert r.status_code == 403 and "access-control-allow-origin" not in r.headers


def test_img_route(app):
    c, info = app
    st = info["store"]
    M = c.get(f"/api/app/v1/sets/{info['a1']}", headers=_h(info["token"])).json()
    sha = M["slides"][0]["img"]
    views = st.db.execute("SELECT count(*) FROM exhibit_view").fetchone()[0]
    for tier, ctype in (("preview", "image/png"), ("w2400", "image/webp"), ("full", "image/png")):
        r = c.get(f"/api/app/v1/img/{sha}.{tier}", headers=_h(info["token"]))
        assert r.status_code == 200 and r.headers["content-type"] == ctype
        digest = hashlib.sha256(r.content).hexdigest()
        assert r.headers["x-content-sha256"] == digest and r.headers["etag"] == f'"{digest}"'
        assert r.headers["cache-control"] == "private, max-age=31536000, immutable"
        assert int(r.headers["content-length"]) == len(r.content)
    h = c.head(f"/api/app/v1/img/{sha}.full", headers=_h(info["token"]))
    assert h.status_code == 200 and h.content == b""
    assert st.db.execute("SELECT count(*) FROM exhibit_view").fetchone()[0] == views      # not counted as a view
    weg = st.db.execute("SELECT png_sha FROM exhibit_version WHERE exhibit_id = ?", (info["ids"]["weg"],)).fetchone()[0]
    html = st.db.execute("SELECT html_sha FROM exhibit_version WHERE html_sha IS NOT NULL LIMIT 1").fetchone()[0]
    for name in (f"{'0' * 64}.full", f"{weg}.full", f"{sha}.png", f"{sha}.html", f"{html}.full", f"{sha.upper()}.full",
                 f"{sha}.full%00.png", f"{sha}.full.png", "fundus.sqlite"):
        r = c.get(f"/api/app/v1/img/{name}", headers=_h(info["token"]))
        assert r.status_code == 404, name
        assert r.json()["error"] == "not_found"
    for name in ("..%2F..%2Fdata%2Ffundus.sqlite", "%2E%2E/%2E%2E/fundus.sqlite", "..%5C..%5Cfundus.sqlite"):
        r = c.get(f"/api/app/v1/img/{name}", headers=_h(info["token"]))   # the router never hands a path to the handler
        assert r.status_code == 404 and b"SQLite" not in r.content, name


def test_hello_route(app):
    c, info = app
    r = c.get("/api/app/v1/hello")
    assert r.status_code == 200 and r.json()["auth"] == "missing" and "device" not in r.json()
    assert r.headers["cache-control"] == "no-store"
    r = c.get("/api/app/v1/hello", headers=_h(info["token"]))
    assert r.json()["auth"] == "ok" and r.json()["device"] == {"id": info["device_id"], "name": "Testgerät"}
    assert c.get("/api/app/v1/hello", headers=_h(info["dead"])).json()["auth"] == "revoked"
    assert c.get("/api/app/v1/hello", headers=_h("fdk_" + "A" * 52)).json()["auth"] == "invalid"


def test_fixture_shapes_decode(app):
    """The answers carry every key the FundusKit fixtures (the Swift contract, generated by tools/make_app_fixtures.py into
    Fixtures/server; the hand-written ones are gone) have. Since 6 Dec 2026 the app lives in its own repo
    (the companion iPhone-app repository, ~/Projects/Software/Fundus-Mobile); skipped where it is not checked out."""
    import os
    from pathlib import Path
    fx = Path(os.environ.get("FUNDUS_MOBILE") or Path.home() / "Projects/Software/Fundus-Mobile") / "FundusKit/Tests/FundusKitTests/Fixtures/server"
    if not (fx / "library.json").is_file():
        pytest.skip("no FundusKit fixtures (Fundus-Mobile not checked out)")
    c, info = app
    h = _h(info["token"])
    lib_ = c.get("/api/app/v1/library", headers=h).json()
    man = c.get(f"/api/app/v1/sets/{info['a1']}", headers=h).json()
    hel = c.get("/api/app/v1/hello", headers=h).json()
    want = {n: json.loads((fx / f"{n}.json").read_text()) for n in ("library", "set-12", "hello", "changes")}

    def keys(got, ref, where):
        assert set(ref) <= set(got), (where, set(ref) - set(got))

    keys(lib_, want["library"], "library")
    keys(lib_["projects"][0], want["library"]["projects"][0], "project")
    keys(lib_["sets"][0], want["library"]["sets"][0], "set")
    keys(next(s for s in lib_["sets"] if s["decks"])["decks"][0], next(s for s in want["library"]["sets"] if s["decks"])["decks"][0], "deck")
    keys(man, want["set-12"], "manifest")
    keys(man["set"], want["set-12"]["set"], "manifest.set")
    keys(man["slides"][0], want["set-12"]["slides"][0], "slide")
    keys(man["decks"][0], want["set-12"]["decks"][0], "manifest.deck")
    keys(man["decks"][0]["items"][0], want["set-12"]["decks"][0]["items"][0], "item")
    keys(hel, want["hello"], "hello")
    ch = c.post("/api/app/v1/changes", headers=h, json={"known": {"999999": "x"}}).json()
    keys(ch, want["changes"], "changes")
    removed = [v for v in want["changes"]["sets"].values() if v.get("state") == "removed"]
    assert removed and ch["sets"]["999999"] == removed[0]


def test_module_off_removes_routes(tmp_path, monkeypatch):
    from fundus import config
    from fundus import mcp_server as m
    cfg = tmp_path / "config.json"
    cfg.write_text(json.dumps({"module_app": "off"}))
    monkeypatch.setenv("FUNDUS_CONFIG", str(cfg))
    config._cache.clear()
    m.configure(tmp_path / "off.sqlite")
    try:
        server = m.build_server()
        from mcp.server.transport_security import TransportSecuritySettings
        asgi = server.streamable_http_app(streamable_http_path="/mcp", host="127.0.0.1",
                                          transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False))
        from starlette.testclient import TestClient
        c = TestClient(asgi)
        assert c.get("/api/app/v1/hello").status_code == 404
        assert c.get("/api/app/v1/library").status_code == 404
    finally:
        config._cache.clear()
        m.configure(m.DEFAULT_DB)


def test_module_auto_and_polling(store):
    from fundus import mcp_server as m
    from fundus.modules import app as mod
    assert mod.MODULE.auto(store) is False
    d = devices.create(store, "iPhone", base_url="http://x")
    assert mod.MODULE.auto(store) is True
    devices.revoke(store, d["id"])
    assert mod.MODULE.auto(store) is False
    assert m.is_polling("GET", "/api/app/v1/library") and m.is_polling("POST", "/api/app/v1/changes")
    assert not m.is_polling("POST", "/api/app/v1/library") and not m.is_polling("GET", "/api/app/v1/img/x")


# ------------------------------------------------------------------ search and favourites (WP-S4)
def _uebersicht(store, root) -> int:
    s = ex.create_set(store, "beispiel-akademie", "05 Übersicht der Länder", folders=["laender"])
    _slide(store, root, "Beispiel-Akademie/laender/karte", "Karte der Länder", (90, 90, 90))
    app_api._clear_cache()
    return s["id"]


def test_search_sets_projects_and_slides(store, lib, projects_root):
    uid = _uebersicht(store, projects_root)
    r = app_api.search(store, "  ubersicht  ")
    assert r["api"] == 1 and r["q"] == "ubersicht"
    assert r["sets"] == [{"id": uid, "title": "05 Übersicht der Länder", "project": "beispiel-akademie"}]
    r = app_api.search(store, "Beispiel akademie")
    assert {"id": "beispiel-akademie", "title": "26 Beispiel Akademie"} in r["projects"]
    r = app_api.search(store, "Markt")
    markt = next(s for s in r["slides"] if s["id"] == lib["ids"]["markt"])
    assert markt["set_id"] == lib["a1"] and markt["title"] == "Der Markt wächst um 12 Prozent"
    cur = store.db.execute("SELECT v.png_sha FROM exhibit e JOIN exhibit_version v ON v.exhibit_id = e.id "
                           "AND v.n = e.current_version WHERE e.id = ?", (lib["ids"]["markt"],)).fetchone()[0]
    assert markt["img"] == cur
    by_deck = {d["deck_id"]: d for d in markt["decks"]}
    assert by_deck[lib["kurz"]]["pos"] == 1 and by_deck[lib["kurz"]]["of"] == 3
    assert by_deck[lib["handout"]]["pos"] == 2 and by_deck[lib["handout"]]["of"] == 4
    assert all(d["short_label"] for d in markt["decks"])
    assert len(app_api.search(store, "a", limit=1)["sets"]) <= 1


def test_search_hides_archived_and_trashed(store, lib):
    ids = [s["id"] for s in app_api.search(store, "Kundinnen Beratung")["slides"]]
    assert lib["ids"]["kunden"] not in ids                       # archived slide
    ids = [s["id"] for s in app_api.search(store, "Weg")["slides"]]
    assert lib["ids"]["weg"] not in ids                          # slide of a set in the trash
    assert all(s["id"] != lib["gone"] for s in app_api.search(store, "Weg")["sets"])


def test_search_empty_query(store, lib):
    for q in ("", "   ", None):
        with pytest.raises(ValueError):
            app_api.search(store, q)
    with pytest.raises(ValueError):
        app_api.search(store, "x" * (app_api.Q_MAX + 1))


def test_set_favorite(store, lib):
    a1 = lib["a1"]
    assert app_api.set_favorite(store, a1, True, "app:Testgerät")["favorites"] == [a1]
    assert app_api.set_favorite(store, a1, True, "app:Testgerät")["favorites"] == [a1]
    assert app_api.set_favorite(store, lib["a2"], True, "app:Testgerät")["favorites"] == [a1, lib["a2"]]
    assert app_api.set_favorite(store, a1, False, "app:Testgerät")["favorites"] == [lib["a2"]]
    for bad in (99999, lib["empty"], lib["gone"]):
        with pytest.raises(LookupError):
            app_api.set_favorite(store, bad, True, "app:Testgerät")
    with pytest.raises(ValueError):
        app_api.set_favorite(store, a1, "yes", "app:Testgerät")
    rows = store.db.execute("SELECT actor FROM changelog WHERE item_kind = 'portal' AND item_id = 'set_favorites'").fetchall()
    assert rows and all(r[0] == "app:Testgerät" for r in rows)


def test_search_route(app):
    c, info = app
    r = c.get("/api/app/v1/search", params={"q": "Markt"}, headers=_h(info["token"]))
    assert r.status_code == 200 and r.headers["cache-control"] == "no-store"
    assert info["ids"]["markt"] in [s["id"] for s in r.json()["slides"]]
    r = c.get("/api/app/v1/search?q=%20", headers=_h(info["token"]))
    assert r.status_code == 400 and r.json() == {"error": "empty_query", "message": "Suchbegriff fehlt."}
    r = c.get("/api/app/v1/search?q=markt&limit=abc", headers=_h(info["token"]))
    assert r.status_code == 400 and r.json()["error"] == "bad_request"
    r = c.get("/api/app/v1/search?q=markt&limit=abc")
    assert r.status_code == 401 and r.json()["error"] == "token_missing"
    r = c.get("/api/app/v1/search", params={"q": "x" * 500}, headers=_h(info["token"]))
    assert r.status_code == 400 and r.json()["error"] == "query_too_long" and r.json()["message"]


def test_favorites_route(app):
    c, info = app
    st = info["store"]
    r = c.post("/api/app/v1/favorites", headers=_h(info["token"]), json={"set_id": info["a1"], "favorite": True})
    assert r.status_code == 200 and r.json() == {"api": 1, "favorites": [info["a1"]]}
    lib_ = c.get("/api/app/v1/library", headers=_h(info["token"])).json()
    assert lib_["favorites"] == [info["a1"]]
    assert next(s for s in lib_["sets"] if s["id"] == info["a1"])["favorite"] is True
    r = c.post("/api/app/v1/favorites", headers=_h(info["token"]), json={"set_id": info["a1"], "favorite": False})
    assert r.status_code == 200 and r.json()["favorites"] == []
    r = c.post("/api/app/v1/favorites", headers=_h(info["token"]), json={"set_id": 99999, "favorite": True})
    assert r.status_code == 404 and r.json()["error"] == "set_not_found"
    for bad in ({"set_id": "x", "favorite": True}, {"set_id": info["a1"]}, {"set_id": True, "favorite": True},
                {"set_id": info["a1"], "favorite": "true"}):
        r = c.post("/api/app/v1/favorites", headers=_h(info["token"]), json=bad)
        assert r.status_code == 400 and r.json()["error"] == "bad_request", bad
    r = c.post("/api/app/v1/favorites", headers={**_h(info["token"]), "Origin": "https://evil.example"},
               json={"set_id": info["a1"], "favorite": True})
    assert r.status_code == 403
    actors = {a for (a,) in st.db.execute("SELECT actor FROM changelog WHERE item_kind = 'portal' AND item_id = 'set_favorites'")}
    assert actors == {"app:Testgerät"}
