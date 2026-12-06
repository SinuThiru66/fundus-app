"""Evidence table of the portal (fundus/evidence_api.py, GET /api/evidence)."""
import json

import pytest

from fundus import evidence_api as ev


@pytest.fixture
def data(store):
    with store.batch("t"):
        doc = store.document("CDK Dealer Survey 2026", url="https://example.org/cdk", publisher="CDK Global", published="2026-03")
        o1 = store.add("observation", {"metric": "Dealers using AI", "value": 41.0, "unit": "%", "period": "2025", "geo": "US",
                                       "document_id": doc, "status": "verified", "locator": "p. 4",
                                       "quote_context": "Four in ten dealers use AI."},
                       tags={"industry": ["automotive-retail"], "topic": ["ai-adoption"], "region": ["us"]}, origin=("acme", "f", "1"))
        o2 = store.add("observation", {"metric": "Dealers planning AI", "value": 22.0, "unit": "%", "period": "2026", "geo": "US",
                                       "document_id": doc, "status": "verified"}, origin=("acme", "f", "2"))
        o3 = store.add("observation", {"metric": "Internal board survey", "value": 3.0, "period": "2024", "visibility": "internal"},
                       origin=("contoso", "f", "3"))
        qu = store.add("quote", {"text": "AI will change car retail", "speaker": "Jane Doe", "role": "CEO", "organisation": "Acme",
                                 "said_on": "2026-05", "document_id": doc}, origin=("acme", "f", "4"))
        fc = store.add("forecast", {"statement": "Revenue at least 100", "value_low": 100.0, "unit": "USD bn", "target_period": "2030"},
                       origin=("x", "f", "6"))
        fa = store.add("fact", {"kind": "regulation", "title": "EU AI Act", "date": "2024-08", "geo": "EU"}, origin=("x", "f", "5"))
        # an independent check (Gemini) on o1; o2 stays verified by a session only
        rid = store.db.execute("INSERT INTO reviewer(kind, last_name) VALUES ('ai', 'Gemini')").lastrowid
        store.db.execute("INSERT INTO item_check(target_kind, target_id, reviewer_id, verdict) VALUES ('observation', ?, ?, 'ok')",
                         (str(o1), rid))
        # o1 is shown on one slide (and on one in the trash, which does not count)
        for proj in ("contoso", "_trash"):
            sid = store.db.execute("INSERT INTO exhibit_set(project, slug, title, is_default) VALUES (?, 'main', 'Main', 1)",
                                   (proj,)).lastrowid
            eid = store.db.execute("INSERT INTO exhibit(project, set_id, slug, title) VALUES (?, ?, 'ai-share', 'AI share')",
                                   (proj, sid)).lastrowid
            store.db.execute("INSERT INTO exhibit_link(exhibit_id, target_kind, target_id, role) VALUES (?, 'observation', ?, 'data')",
                             (eid, str(o1)))
    ev._cache.clear()
    return {"doc": doc, "o1": o1, "o2": o2, "o3": o3, "quote": qu, "fact": fa, "forecast": fc}


def _refs(res):
    return [it["ref"] for it in res["items"]]


def test_listing_columns_status_and_slides(store, data):
    res = ev.listing(store, {})
    assert res["total"] == 6 == res["all"]
    by = {it["ref"]: it for it in res["items"]}
    o1 = by[f"observation:{data['o1']}"]
    assert o1["status"] == "verified_independent" and o1["slides"] == 1 and o1["slide_refs"][0]["ref"] == "contoso/ai-share"
    assert o1["source"]["publisher"] == "CDK Global" and o1["source"]["url"] == "https://example.org/cdk" and o1["year"] == "2025"
    assert by[f"observation:{data['o2']}"]["status"] == "verified_session"
    assert by[f"observation:{data['o3']}"]["visibility"] == "internal"          # owner view: internal included, marked
    assert by[f"quote:{data['quote']}"]["sub"].startswith("Jane Doe, CEO")
    assert by[f"fact:{data['fact']}"]["sub"] == "regulation"
    assert by[f"forecast:{data['forecast']}"]["value_text"] == "≥ 100" and by[f"forecast:{data['forecast']}"]["year"] == "2030"
    f = res["facets"]
    assert {x["value"]: x["n"] for x in f["kind"]}["observation"] == 3
    st = {x["value"]: x["n"] for x in f["status"]}
    assert st["verified_independent"] == 1 and st["verified_session"] == 1 and st["unverified"] == 4
    assert {x["value"]: x["n"] for x in f["used"]} == {"1": 1, "0": 5}
    assert f["industry"][0]["value"] == "automotive-retail"


def test_filters_facets_sort_and_paging(store, data):
    res = ev.listing(store, {"kind": "observation", "status": "verified_session,verified_independent"}, sort="value", direction="asc")
    assert _refs(res) == [f"observation:{data['o2']}", f"observation:{data['o1']}"]
    # facet counts leave their own filter out: the kind facet still counts quotes and facts
    kinds = {x["value"]: x["n"] for x in res["facets"]["kind"]}
    assert kinds["quote"] == 0 and kinds["observation"] == 2                    # status filter applies to the kind facet
    res = ev.listing(store, {"kind": "observation"})
    assert {x["value"]: x["n"] for x in res["facets"]["kind"]}["quote"] == 1
    assert ev.listing(store, {"used": "1"})["total"] == 1
    assert ev.listing(store, {"industry": "automotive"})["total"] == 1          # narrower vocabulary values match
    assert ev.listing(store, {"visibility": "internal"})["total"] == 1
    assert ev.listing(store, {"year_from": "2026", "year_to": "2026"})["total"] == 2   # o2 (2026) and the quote (2026-05)
    assert ev.listing(store, {"project": "contoso"})["total"] == 1
    p1 = ev.listing(store, {}, offset=0, limit=2)
    p2 = ev.listing(store, {}, offset=2, limit=2)
    assert len(p1["items"]) == 2 and not set(_refs(p1)) & set(_refs(p2))
    with pytest.raises(ValueError):
        ev.listing(store, {"kind": "nope"})


def test_search_uses_full_text(store, data):
    res = ev.listing(store, {"q": "dealers planning"})
    assert _refs(res)[0] == f"observation:{data['o2']}" and res["sort"] == "relevance"
    assert res["mode"] == "lexical" and "fallback" in res                      # no embedder in tests
    assert ev.listing(store, {"q": "dealers", "status": "verified_independent"})["total"] == 1


def test_cache_follows_changes(store, data):
    assert ev.listing(store, {})["total"] == 6
    with store.batch("t"):
        store.add("study", {"finding": "AI raises productivity", "n": 500}, origin=("x", "f", "9"))
    assert ev.listing(store, {})["total"] == 7


def test_detail_citation_and_csv(store, data):
    d = ev.detail(store, "observation", data["o1"])
    assert d["status_class"] == "verified_independent" and d["checks"][0]["reviewer"] == "Gemini"
    assert d["slides_total"] == 1 and d["slides"][0]["project"] == "contoso"
    assert d["citation"] == "CDK Global (2026): CDK Dealer Survey 2026. https://example.org/cdk, p. 4"
    assert d["copy_text"].startswith("Dealers using AI: 41 % (2025, US). Quelle: CDK Global (2026)")
    q = ev.detail(store, "quote", data["quote"])
    assert q["copy_text"].startswith("„AI will change car retail“ – Jane Doe, CEO, Acme. Quelle:")
    f = ev.detail(store, "fact", data["fact"])
    assert f["kind"] == "fact" and f["fact_kind"] == "regulation" and f["citation"] == "ohne Quelle"
    with pytest.raises(LookupError):
        ev.detail(store, "observation", 999999)
    text = ev.csv_text(store, {"kind": "observation"}, sort="value", direction="desc")
    lines = text.lstrip("﻿").strip().split("\r\n")
    assert lines[0].startswith("Ref;Art;Kennzahl") and len(lines) == 4 and lines[1].startswith(f"observation:{data['o1']};")


def test_due_lists_series(store, data):
    with store.batch("t"):
        store.series("cdk-ai", "Dealers using AI", unit="%", frequency="annual", next_expected="2020-01")
    d = ev.due(store)
    assert any(t["id"] == "cdk-ai" and t["reason"] == "overdue" for t in d["targets"])


def test_portal_route(store, data):
    from fundus import mcp_server as m
    from test_reviews import call
    m.configure(store.path)
    code, res = call(m, m.evidence_api, path="/api/evidence", query=b"kind=quote&limit=5")
    assert code == 200 and res["total"] == 1 and res["items"][0]["kind"] == "quote"
    code, one = call(m, m.evidence_api, path=f"/api/evidence/observation/{data['o1']}",
                     path_params={"kind": "observation", "iid": data["o1"]})
    assert code == 200 and one["ref"] == f"observation:{data['o1']}"
    code, err = call(m, m.evidence_api, path="/api/evidence", query=b"kind=bogus")
    assert code == 400 and "unknown kind" in err["error"]
    code, due = call(m, m.evidence_api, path="/api/evidence", query=b"due=1")
    assert code == 200 and "targets" in due
    from starlette.applications import Starlette
    from starlette.routing import Route
    from starlette.testclient import TestClient
    with TestClient(Starlette(routes=[Route("/api/evidence", m.evidence_api)])) as c:
        r = c.get("/api/evidence?format=csv&kind=observation")
        assert r.status_code == 200 and r.headers["content-type"].startswith("text/csv") and "attachment" in r.headers["content-disposition"]
        assert json.dumps(r.text).count("observation:") == 3
