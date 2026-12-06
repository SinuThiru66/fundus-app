"""Image tier w2400 (0.3.7 WP-S2): WebP 2400 px made on request and by the backfill run."""
import json

import pytest
from PIL import Image

from fundus import cli, image_tiers, projects
from fundus import exhibits as ex
from fundus.store import Store
from test_exhibits import page, png_bytes, reg, write, projects as projects_root  # noqa: F401


def _sha(store, eid):
    return store.db.execute("SELECT v.png_sha FROM exhibit e JOIN exhibit_version v ON v.exhibit_id = e.id "
                            "AND v.n = e.current_version WHERE e.id = ?", (eid,)).fetchone()[0]


def _slide(store, root, rel, w=3840, h=2160, rgb=(10, 20, 30)):
    r = reg(store, write(root, rel, page(rel.rsplit("/", 1)[-1]), png=png_bytes(w, h, rgb)))
    return r["exhibit_id"], _sha(store, r["exhibit_id"])


def test_ensure_tier_makes_webp_once(store, projects_root):
    _, sha = _slide(store, projects_root, "Contoso/exhibits/a")
    p = image_tiers.ensure_tier(store, sha, "w2400")
    assert p == ex.file_path(store, sha, "w2400.webp") and p.is_file()
    with Image.open(p) as im:
        assert im.format == "WEBP" and im.size == (2400, 1350)
    before = p.stat().st_mtime_ns
    assert image_tiers.ensure_tier(store, sha, "w2400") == p
    assert p.stat().st_mtime_ns == before
    assert not list(p.parent.glob("*.tmp*"))


def test_never_upscaled(store, projects_root):
    _, sha = _slide(store, projects_root, "Contoso/exhibits/small", 1200, 675, (200, 10, 10))
    with Image.open(image_tiers.ensure_tier(store, sha, "w2400")) as im:
        assert im.size == (1200, 675)


def test_errors(store, projects_root):
    _, sha = _slide(store, projects_root, "Contoso/exhibits/a")
    with pytest.raises(ValueError):
        image_tiers.ensure_tier(store, sha, "w9999")
    with pytest.raises(ValueError):
        image_tiers.tier_ext("w9999")
    with pytest.raises(LookupError):
        image_tiers.ensure_tier(store, "0" * 64, "w2400")


def test_resolve_file_makes_tier(store, projects_root):
    _, sha = _slide(store, projects_root, "Contoso/exhibits/a")
    assert not ex.file_path(store, sha, "w2400.webp").exists()
    p, ctype, _eid = ex.resolve_file(store, f"{sha}.w2400.webp", include_internal=True)
    assert p.is_file() and ctype == "image/webp"
    with pytest.raises(ValueError):
        ex.resolve_file(store, f"{sha}.w2400.png")
    with pytest.raises(LookupError):
        ex.resolve_file(store, f"{'0' * 64}.w2400.webp", include_internal=True)


def test_backfill_dry_run_then_real(store, projects_root):
    _slide(store, projects_root, "Contoso/exhibits/a")
    _slide(store, projects_root, "Contoso/exhibits/b", rgb=(1, 2, 3))
    dry = image_tiers.backfill(store, dry_run=True)
    assert dry["candidates"] == 2 and dry["made"] == 2 and dry["bytes"] == 0 and dry["dry_run"] is True
    assert not list(ex.files_dir(store).rglob("*.w2400.webp"))
    res = image_tiers.backfill(store)
    assert res["made"] == 2 and res["bytes"] > 0 and res["missing"] == 0
    assert len(list(ex.files_dir(store).rglob("*.w2400.webp"))) == 2
    again = image_tiers.backfill(store)
    assert again["made"] == 0 and again["skipped"] == 2


def test_backfill_missing_png_counted(store, projects_root):
    _, sha = _slide(store, projects_root, "Contoso/exhibits/a")
    ex.file_path(store, sha, "png").unlink()
    res = image_tiers.backfill(store)
    assert res["candidates"] == 1 and res["missing"] == 1 and res["made"] == 0


def test_backfill_project_and_favorites(store, projects_root):
    _slide(store, projects_root, "Contoso/exhibits/a")
    s = ex.create_set(store, "contoso", "Board", folders=["board"])
    _, fav_sha = _slide(store, projects_root, "Contoso/board/b", rgb=(5, 5, 5))
    _slide(store, projects_root, "Northwind/exhibits/c", rgb=(9, 9, 9))
    assert image_tiers.backfill(store, project="contoso", dry_run=True)["candidates"] == 2
    assert image_tiers.backfill(store, favorites=True, dry_run=True)["candidates"] == 0
    projects.set_set_favorites(store, [s["id"]])
    res = image_tiers.backfill(store, favorites=True)
    assert res["candidates"] == 1 and res["made"] == 1
    assert ex.file_path(store, fav_sha, "w2400.webp").is_file()
    assert image_tiers.backfill(store, project="northwind", favorites=True, dry_run=True)["candidates"] == 0


def test_backfill_favorites_include_pinned_deck_versions(store, projects_root):
    from fundus import decks
    s = ex.create_set(store, "contoso", "Board", folders=["board"])
    eid, old_sha = _slide(store, projects_root, "Contoso/board/b", rgb=(5, 5, 5))
    decks.set_sequence(store, "contoso", "deck-1", [str(eid)], title="Deck", set_ref=s["id"])
    _, new_sha = _slide(store, projects_root, "Contoso/board/b", rgb=(6, 6, 6))
    assert new_sha != old_sha
    store.db.execute("UPDATE exhibit_sequence_item SET version = 1")
    store.db.commit()
    projects.set_set_favorites(store, [s["id"]])
    res = image_tiers.backfill(store, favorites=True)
    assert res["candidates"] == 2 and res["made"] == 2


def test_cli_tiers(store, projects_root, capsys):
    _slide(store, projects_root, "Contoso/exhibits/a")
    assert cli.main(["--db", str(store.path), "exhibits", "tiers", "--dry-run"]) == 0
    out = json.loads(capsys.readouterr().out)
    assert out["candidates"] == 1 and out["dry_run"] is True
    st = Store(store.path)
    try:
        assert not list(ex.files_dir(st).rglob("*.w2400.webp"))
    finally:
        st.close()


def test_route_serves_tier_without_counting_a_view(tmp_path, projects_root):
    from fundus import mcp_server as m
    m.configure(tmp_path / "srv.sqlite")
    try:
        server = m.build_server()
        from mcp.server.transport_security import TransportSecuritySettings
        app = server.streamable_http_app(streamable_http_path="/mcp", host="127.0.0.1",
                                         transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False))
        from starlette.testclient import TestClient
        c = TestClient(app)
        with m._lock:
            st = m._store()
            _, sha = _slide(st, projects_root, "Contoso/exhibits/a")
        r = c.get(f"/exhibits/{sha}.w2400.webp?include_internal=1")
        assert r.status_code == 200 and r.headers["content-type"] == "image/webp" and r.content[:4] == b"RIFF"
        with m._lock:
            assert m._store().db.execute("SELECT count(*) FROM exhibit_view").fetchone()[0] == 0
        assert c.get(f"/exhibits/{sha}.png?include_internal=1").status_code == 200
        with m._lock:
            assert m._store().db.execute("SELECT count(*) FROM exhibit_view").fetchone()[0] == 1
    finally:
        m.configure(m.DEFAULT_DB)
