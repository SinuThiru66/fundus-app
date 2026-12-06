"""Gap tests: slide_search – aspect grouping fallback without a model; saved search round trip."""
import pytest

from fundus import slide_search as ss
from test_gemini import build
from test_exhibits import projects as projects_root  # noqa: F401  (fixture)


class _FailChat:
    def complete(self, system, user):
        raise RuntimeError("model busy")


def test_aspect_grouping_falls_back_without_a_model(store, projects_root):
    doc, obs, s = build(store, projects_root)
    a, b = s[0]["exhibit_id"], s[1]["exhibit_id"]
    r = ss.search(store, "Dealers", chat=_FailChat(), aspects=True, include_internal=True)
    assert r["count"] == 2
    assert len(r["aspects"]) == 1
    assert set(r["aspects"][0]["slides"]) == {a, b}
    assert "model busy" in r["aspects_note"]
    # without aspects the hits come through without any model call at all
    r2 = ss.search(store, "Dealers", aspects=False, include_internal=True)
    assert r2["count"] == 2 and "aspects" not in r2


def test_search_requires_a_question_and_filters_by_year(store, projects_root):
    doc, obs, s = build(store, projects_root)
    with pytest.raises(ValueError):
        ss.search(store, "  ", include_internal=True)
    r = ss.search(store, "Dealers", years="2020", aspects=False, include_internal=True)
    assert r["count"] == 0
    y = ss.search(store, "Dealers", aspects=False, include_internal=True)["slides"][0]["year"]
    assert ss.search(store, "Dealers", years=str(y), aspects=False, include_internal=True)["count"] == 2


def test_saved_search_round_trip(store, projects_root):
    doc, obs, s = build(store, projects_root)
    a, b = s[0]["exhibit_id"], s[1]["exhibit_id"]
    c = ss.save(store, "Round trip", [a, b], question="Dealers")
    assert c["ref"] == "search:round-trip" and c["count"] == 2
    assert [g["name"] for g in ss.list_collections(store)] == ["Round trip"]
    got = ss.resolve_refs(store, ["search:round-trip"])
    assert {x["id"] for x in got["slides"]} == {a, b}
    u = ss.update(store, "search:round-trip", add=[b])        # already in the search: nothing new
    assert u["count"] == 2
    assert ss.delete(store, "search:round-trip")["name"] == "Round trip"
    assert ss.list_collections(store) == []
