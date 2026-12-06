"""MCP surface (0.3.1 WP-4): the slim description limits, the consolidated tools with their actions and the batch
calls. Every removed tool name is absent from the registered tools but still callable as a plain function; every
new action is reachable (minimal args on a temporary store answer JSON, no crash). Never the live data."""
import asyncio
import inspect
import json

import pytest

from fundus import mcp_server as m
from fundus import modules

DOC_MAX = 900          # characters per tool docstring
TOTAL_MAX = 26500      # characters of doc + signature over ALL registered tools (32 since 0.3.5)
INSTR_MAX = 2800       # characters of the server INSTRUCTIONS
TOOLS_MAX = 32         # registered tools with every module on

REMOVED = ["fundus_exhibit_copy", "fundus_exhibit_move", "fundus_exhibit_trash", "fundus_exhibit_archive",
           "fundus_exhibit_lock", "fundus_exhibit_favorite", "fundus_exhibit_add", "fundus_resolve_forecast",
           "fundus_mark_checked", "fundus_saved_search", "fundus_photo_import", "fundus_crosswalk",
           "fundus_add_vocab", "fundus_find_series", "fundus_add_series"]

DOC = {"title": "Dealer AI survey 2024", "url": "https://cdk.example/2024", "publisher": "CDK Global",
       "publisher_type": "vendor", "published": "2024-11"}
TAGS = {"industry": ["automotive-retail"], "topic": ["ai-adoption"], "region": ["us"]}


@pytest.fixture
def db(tmp_path):
    path = tmp_path / "surface.sqlite"
    m.configure(path)
    yield path
    m.configure(m.DEFAULT_DB)


def all_tools():
    return [*m.CORE_TOOLS, *[f for mod in modules.all_modules() for f in mod.tools()]]


def call(fn, *a, **kw):
    out = json.loads(fn(*a, **kw))
    assert isinstance(out, (dict, list)), "a tool must answer JSON"
    return out


def test_tool_count_and_registration(db):
    tools = all_tools()
    assert len(tools) == 32  # 24 core + research (4) + media (2) + cloud (2: cloud, team)
    assert len(tools) <= TOOLS_MAX
    names = {f.__name__ for f in tools}
    assert len(names) == len(tools)                                  # no tool registered twice
    server = m.build_server()
    assert {t.name for t in asyncio.run(server.list_tools())} == names


def test_description_limits(db):
    total = 0
    for t in all_tools():
        doc = t.__doc__ or ""
        assert len(doc) <= DOC_MAX, f"{t.__name__}: {len(doc)} > {DOC_MAX}"
        assert "Details: fundus_help(" in doc or t.__name__ == "fundus_help", t.__name__
        total += len(doc) + len(str(inspect.signature(t)))
    assert total <= TOTAL_MAX, total
    assert len(m.INSTRUCTIONS) <= INSTR_MAX, len(m.INSTRUCTIONS)
    for must in ("fundus_add", "confidence >= 2", "never do it yourself", "fundus_help", "{PORTAL}"):
        assert must in m.INSTRUCTIONS                                 # the workflow and the placeholder stay


def test_removed_names_absent_from_tools_but_still_callable():
    names = {f.__name__ for f in all_tools()}
    assert not names & set(REMOVED)
    for name in REMOVED:                                              # old names: plain functions for tests/CLI
        assert callable(getattr(m, name, None)), name


def test_exhibit_manage_actions_reachable(db):
    for action in ("copy", "move", "trash", "restore", "trash_list", "archive", "unarchive", "archive_list",
                   "lock", "lock_status", "lock_history", "favorite", "add", "unlock"):
        out = call(m.fundus_exhibit_manage, action)
        assert isinstance(out, dict)                                  # JSON, not a crash (errors included)
    assert "error" in call(m.fundus_exhibit_manage, "trash")          # trash needs target + refs
    assert "error" in call(m.fundus_exhibit_manage, "add")            # add needs refs=[html, png]
    assert "unlock" in call(m.fundus_exhibit_manage, "unlock")["error"].lower()   # the PermissionError text stays


def test_series_actions(db):
    s = call(m.fundus_series, action="add", id="s-ai", name="Dealers using AI", unit="%", frequency="annual")
    assert s["series_id"] == "s-ai"
    again = call(m.fundus_series, action="add", id="s-ai", name="Dealers using AI", unit="%")
    assert again["series_id"] == "s-ai"
    twin = call(m.fundus_series, action="add", id="s-other", name="Dealers using AI", unit="%")
    assert twin.get("exists") == "series:s-ai"                       # same definition, another id: reported, not written
    f = call(m.fundus_series, action="find", text="dealers")
    assert f[0]["id"] == "s-ai"
    g = call(m.fundus_series, series_id="s-ai")
    assert g["name"] == "Dealers using AI"
    assert "error" in call(m.fundus_series, action="get")
    assert "error" in call(m.fundus_series, action="nonsense")


def test_vocab_add_action(db):
    v = call(m.fundus_vocab)
    assert "topic" in v
    a = call(m.fundus_vocab, action="add", facet="topic", value="Ambient Scribes", label="Ambient scribes",
             parent="genai")
    assert a["value"] == "ambient-scribes"
    assert "error" in call(m.fundus_vocab, action="add", facet="topic")
    assert "error" in call(m.fundus_vocab, action="nonsense")


def test_update_targets_mark_checked_action(db):
    call(m.fundus_series, action="add", id="s1", name="Dealers using AI", frequency="annual")
    call(m.fundus_add, "observation", {"metric": "Dealers using AI", "value": 55, "unit": "%", "period": "2024",
                                       "series_id": "s1"}, document=DOC, tags=TAGS)
    assert call(m.fundus_update_targets)["targets"][0]["id"] == "s1"
    c = call(m.fundus_update_targets, action="mark_checked", ref="s1", next_expected="2027-11",
             update_hint="cdk.example, November")
    assert c["next_expected"] == "2027-11"
    assert call(m.fundus_update_targets)["total"] == 0
    assert "error" in call(m.fundus_update_targets, action="mark_checked")
    assert "error" in call(m.fundus_update_targets, action="nonsense")


def test_forecasts_resolve_action(db):
    call(m.fundus_series, action="add", id="s-ai", name="Dealers using AI", unit="%", frequency="annual")
    f = call(m.fundus_add, "forecast", {"statement": "By 2025, 60% of dealers will use AI", "value": 60, "unit": "%",
                                        "target_period": "2025", "made_on": "2023-05", "series_id": "s-ai"},
             document=DOC, tags=TAGS)
    o = call(m.fundus_add, "observation", {"metric": "Dealers using AI", "value": 61, "unit": "%", "period": "2025",
                                           "series_id": "s-ai"}, document=DOC, tags=TAGS)
    assert call(m.fundus_forecasts)["total"] == 1
    r = call(m.fundus_forecasts, action="resolve", id=f["id"], outcome="hit", observation_id=o["id"],
             note="CDK 2025 edition")
    assert r["outcome"] == "hit" and r["actual_value"] == 61
    assert "error" in call(m.fundus_forecasts, action="resolve")
    assert "error" in call(m.fundus_forecasts, action="nonsense")


def test_add_items_batch(db):
    ok = {"kind": "quote", "fields": {"text": "Advisors stay"}, "document": DOC, "tags": TAGS}
    bad = {"kind": "quote", "fields": {"text": "x"}, "tags": {"industry": ["space"], "topic": ["ai"]}}
    dup = {"kind": "quote", "fields": {"text": "Advisors stay"}, "document": DOC, "tags": TAGS}
    r = call(m.fundus_add, items=[ok, bad, dup, {"kind": "wrong"}, "not a dict"])
    assert r["added"] == 1 and r["duplicates"] == 1 and r["errors"] == 3
    by_index = {x["index"]: x for x in r["results"]}
    assert by_index[0]["ok"] and by_index[0]["ref"].startswith("quote:")
    assert not by_index[1]["ok"] and "unknown vocabulary" in by_index[1]["error"]
    assert by_index[2]["ok"] and by_index[2]["duplicate"] and by_index[2]["ref"] == by_index[0]["ref"]
    assert not by_index[3]["ok"] and "kind must be" in by_index[3]["error"]
    assert not by_index[4]["ok"]
    assert "error" in call(m.fundus_add, items=[{"kind": "quote", "fields": {"text": "t"}}] * 101)


def test_get_refs_batch(db):
    q = call(m.fundus_add, "quote", {"text": "Advisors stay"}, document=DOC, tags=TAGS)
    got = call(m.fundus_get, refs=[f"quote:{q['id']}", "quote:999999", "nonsense"])
    assert got["items"][0]["text"] == "Advisors stay"
    assert got["missing"] == ["quote:999999", "nonsense"]
    assert "error" in call(m.fundus_get)


def test_slide_search_saved_actions(db):
    assert isinstance(call(m.fundus_slide_search, action="saved_list"), dict)
    assert "error" in call(m.fundus_slide_search, action="saved_show", ref="search:nope")
    assert "error" in call(m.fundus_slide_search, action="saved_delete", ref="search:nope")
    assert "error" in call(m.fundus_slide_search, action="saved_show")
    assert "error" in call(m.fundus_slide_search, action="nonsense")
    s = call(m.fundus_slide_search, favorites=True, aspects=False)
    assert "slides" in s


def test_dataset_crosswalk_action(db):
    out = call(m.fundus_dataset, action="crosswalk")
    assert "code_systems" in out and "crosswalks" in out
    assert "error" in call(m.fundus_dataset, action="nonsense-without-ref")


def test_photo_import_action(db, tmp_path):
    from PIL import Image
    jpg = tmp_path / "x.jpg"
    Image.new("RGB", (32, 24), (90, 60, 30)).save(jpg, "JPEG")
    out = call(m.fundus_photo, action="import", paths=[str(jpg)], survey="Werk 2018", annotate=False)
    assert out["imported"] == 1
    assert "error" in call(m.fundus_photo, action="import")


def test_help_tool(db):
    idx = m.fundus_help()
    assert isinstance(idx, str) and "add" in idx and "datasets" in idx
    for topic in ("add", "datasets", "research", "slides", "photos", "cloud", "team"):
        text = m.fundus_help(topic)
        assert isinstance(text, str) and len(text) > 500, topic
    assert "unknown topic" in m.fundus_help("nope")
    server = m.build_server()
    res = asyncio.run(server.call_tool("fundus_help", {"topic": "index"}))
    assert "Fundus help" in res.content[0].text