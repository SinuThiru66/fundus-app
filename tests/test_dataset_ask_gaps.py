"""Gap tests: dataset_ask – validation of the question, the empty catalogue and the llm= override. Fake LLM only."""
import pytest

from fundus import dataset_ask as da
from test_dataset_ask import FakeLLM, make


@pytest.fixture(autouse=True)
def _env(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDUS_DATASET_DIR", str(tmp_path / "datasets"))
    yield
    da.set_llm(None)


def test_short_question_and_empty_catalogue(store, tmp_path):
    fake = FakeLLM({"terms": [], "candidates": []}, {"answer": "nein", "summary": "x", "hits": [], "related": []})
    with pytest.raises(ValueError):
        da.ask(store, "  ", llm=fake)
    r = da.ask(store, "Gibt es Datensätze?", llm=fake)           # no datasets at all
    assert r["answer"] == "nein" and r["hits"] == [] and r["candidates"] == 0
    assert fake.calls == []                                      # the model is never called without a catalogue


def test_llm_override_bypasses_the_cache(store, tmp_path):
    a, b, c = make(store, tmp_path)
    fake1 = FakeLLM({"terms": [], "candidates": [f"dataset:{a}"]},
                    {"answer": "ja", "summary": "erste Antwort", "hits": [{"ref": f"dataset:{a}", "fit": "direkt", "why": "w",
                                                                             "columns": ["AI_share_postings"]}],
                         "related": []})
    fake2 = FakeLLM({"terms": [], "candidates": [f"dataset:{a}"]},
                    {"answer": "nein", "summary": "zweite Antwort", "hits": [], "related": []})
    r1 = da.ask(store, "Jobpostings?", llm=fake1)
    r2 = da.ask(store, "Jobpostings?", llm=fake2)
    assert r1["summary"] == "erste Antwort" and r2["summary"] == "zweite Antwort"
    assert r1["cached"] is False and r2["cached"] is False
    assert len(fake1.calls) == 2 and len(fake2.calls) == 2


def test_cache_is_used_without_llm_argument(store, tmp_path):
    a, b, c = make(store, tmp_path)
    fake = FakeLLM({"terms": [], "candidates": [f"dataset:{a}"]},
                   {"answer": "ja", "summary": "s", "hits": [{"ref": f"dataset:{a}", "fit": "direkt", "why": "w",
                                                                 "columns": ["date"]}], "related": []})
    da.set_llm(fake)
    r = da.ask(store, "Zeitraum der Jobpostings?")
    assert r["cached"] is False
    r2 = da.ask(store, "Zeitraum der Jobpostings?")
    assert r2["cached"] is True
    assert len(fake.calls) == 2                                    # one model run, not two
