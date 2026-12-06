"""Modules (fundus/modules, 0.3.1 WP-3): the registry decides per module ('on'/'off' from the settings, 'auto' = in
use); build_server registers the tools and routes of the modules an installation serves; the moved tools and handlers
keep their old names on mcp_server. Never network, never the live data (temporary DBs and configs)."""
import asyncio
import json

import pytest
from PIL import Image

from fundus import admin, config, modules
from fundus import mcp_server as m

MEDIA_ROUTES = {"/photos/{name}", "/api/photos", "/api/photos/meta", "/api/photos/upload", "/api/photos/bulk",
                "/api/photos/{pid:int}", "/api/photo-groups", "/api/photo-groups/{gid:int}", "/api/media-shares"}


@pytest.fixture
def files(tmp_path, monkeypatch):
    """The config pattern of test_admin.py: a private config file, never the live one."""
    cfg = tmp_path / "config.json"
    cfg.write_text("{}")
    monkeypatch.setenv("FUNDUS_CONFIG", str(cfg))
    config._cache.clear()
    yield cfg
    config._cache.clear()


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "modules.sqlite"
    m.configure(path)
    yield path
    m.configure(m.DEFAULT_DB)


def set_modes(files, **modes):
    files.write_text(json.dumps(modes))
    config._cache.clear()


def jpeg(path, rgb=(120, 60, 30)):
    path.parent.mkdir(parents=True, exist_ok=True)
    Image.new("RGB", (64, 48), rgb).save(path, "JPEG")
    return path


def tool_names(server):
    return {t.name for t in asyncio.run(server.list_tools())}


def route_paths(server):
    return {getattr(r, "path", "") for r in server._custom_starlette_routes}


def test_modules_and_labels():
    mods = {mod.name: mod for mod in modules.all_modules()}
    assert set(mods) == {"research", "media", "cloud", "app"}
    assert mods["research"].label == "Forschung" and mods["media"].label == "Mediathek"
    assert mods["cloud"].label == "Fundus Cloud"
    assert mods["cloud"].on_start is not None                     # the poller moved with the module
    for mod in modules.all_modules():                             # the routes keep the paths and names of 0.3
        paths = {r.path for r in mod.routes()}
        assert paths and all(r.methods and r.handler and r.name for r in mod.routes())
    assert {r.path for r in mods["media"].routes()} == MEDIA_ROUTES


def test_enabled_respects_on_off_auto(db, files, tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDUS_PHOTO_DIR", str(tmp_path / "photos"))
    assert modules.enabled(m._store()) == {"research": False, "media": False, "cloud": False, "app": False}   # 'auto', nothing in use
    assert admin.modules(m._store()) == modules.enabled(m._store())                             # the portal agrees

    set_modes(files, module_research="on")
    assert modules.enabled(m._store())["research"] is True        # 'on' shows even without entries
    set_modes(files, module_research="off", module_media="on")
    en = modules.enabled(m._store())
    assert en["research"] is False and en["media"] is True and en["cloud"] is False

    set_modes(files, module_research="auto")                      # 'auto': a hypothesis makes the module used
    assert modules.enabled(m._store())["research"] is False
    got = json.loads(m.fundus_hypothesis("create", statement="Naive LLM codes overstate the effect", direction="+"))
    assert got["id"] and got.get("code")
    assert modules.enabled(m._store())["research"] is True

    set_modes(files, module_research="on", module_media="off")
    assert modules.enabled(m._store())["research"] is True and modules.enabled(m._store())["media"] is False

    monkeypatch.setenv("module_x", "")                            # nothing else reads it; mode() only sees module_<name>
    (tmp_path / "cloud").mkdir()
    (tmp_path / "cloud" / "cloud.sqlite").write_bytes(b"")
    assert modules.enabled(m._store())["cloud"] is True           # 'auto': connected once a cloud dir exists


def test_build_server_registers_module_tools_and_routes(db, files):
    default = tool_names(m.build_server())
    assert default == {f.__name__ for f in m.TOOLS}               # 'auto': everything a 0.3 server listed is still there

    set_modes(files, module_media="off", module_cloud="off")
    off = m.build_server()
    names, paths = tool_names(off), route_paths(off)
    assert not names & {"fundus_photo", "fundus_photo_search", "fundus_photo_import"}      # tools not listed
    assert not paths & MEDIA_ROUTES                               # and their routes are not registered (404)
    assert not paths & {"/api/cloud/{sub}", "/api/team/{sub}", "/api/received", "/api/sent"}
    assert {"fundus_search", "fundus_hypothesis", "fundus_dataset"} <= names                # core stays
    assert {"/api/stats", "/api/research", "/api/exhibits"} <= paths

    set_modes(files, module_media="on", module_cloud="on")
    on = m.build_server()
    assert {"fundus_photo", "fundus_photo_search", "fundus_cloud", "fundus_team"} <= tool_names(on)
    assert MEDIA_ROUTES <= route_paths(on) and {"/api/cloud/{sub}", "/api/team/{sub}", "/api/received", "/api/sent"} <= route_paths(on)


def test_moved_tools_and_handlers_keep_their_names(db):
    assert m.TOOLS is m.ALL_TOOLS and len(m.CORE_TOOLS) == len(m.TOOLS) - 8
    assert m.fundus_hypothesis in m.TOOLS and m.fundus_research_search in m.TOOLS
    from fundus.modules import cloud as mc, media as mm, research as mr
    assert m.fundus_hypothesis is mr.fundus_hypothesis and m.fundus_finding is mr.fundus_finding
    assert m.fundus_research_search is mr.fundus_research_search and m.fundus_research_series is mr.fundus_research_series
    assert m.fundus_photo is mm.fundus_photo and m.fundus_photo_import is mm.fundus_photo_import
    assert m.fundus_cloud is mc.fundus_cloud and m.fundus_team is mc.fundus_team
    assert m.research_api is mr.research_api and m.photos_api is mm.photos_api
    assert m.photo_file is mm.photo_file and m.photo_upload is mm.photo_upload
    assert m.photo_groups_api is mm.photo_groups_api and m.media_shares_api is mm.media_shares_api
    assert m.cloud_api is mc.cloud_api and m.received_api is mc.received_api and m.sent_api is mc.sent_api