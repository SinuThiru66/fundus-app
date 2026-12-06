"""MCP tool smoke tests: every tool in fundus.mcp_server.TOOLS answers with a JSON string or a readable error message –
never raises. Tools needing data get a tiny fixture (one document + observation, one exhibit)."""
import json

import pytest

from fundus import mcp_server as m
from fundus import exhibits as ex


@pytest.fixture
def db(tmp_path, monkeypatch):
    from test_exhibits import page, png_bytes, reg, write
    root = tmp_path / "Projects"
    root.mkdir()
    monkeypatch.setattr(ex, "PROJECTS_ROOT", root)
    monkeypatch.setattr(ex, "PUBLIC_URL", "http://fundus.test")
    path = tmp_path / "tools.sqlite"
    m.configure(path)
    st = m._store()
    doc = st.document("Dealer AI survey 2024", url="https://cdk.example/2024", publisher="CDK Global", published="2024-11")
    st.add("observation", {"metric": "Dealers using AI", "value": 55, "unit": "%", "period": "2024",
                           "document_id": doc})
    p = write(root, "Contoso/exhibits/gov", page("Dealer AI survey"), png=png_bytes(rgb=(10, 20, 30)))
    reg(st, p)
    yield path
    m.configure(m.DEFAULT_DB)


def minimal_args():
    return {
        "fundus_search": {"text": "ai"},
        "fundus_get": {"refs": ["observation:999999"]},
        "fundus_entity": {"name": "no-such-entity"},
        "fundus_series": {"action": "find", "text": "dealers"},
        "fundus_overview": {},
        "fundus_update_targets": {},
        "fundus_forecasts": {},
        "fundus_add": {},
        "fundus_update": {"kind": "observation", "id": "999999", "changes": {"note": "x"}},
        "fundus_vocab": {},
        "fundus_help": {},
        "fundus_exhibit": {"id_or_slug": "no-such-exhibit"},
        "fundus_exhibit_manage": {"action": "trash_list"},
        "fundus_exhibit_set": {},
        "fundus_exhibit_deck": {"action": "list"},
        "fundus_exhibit_link": {"exhibit": "no-such-exhibit", "items": ["observation:999999"]},
        "fundus_review": {},
        "fundus_feedback": {},
        "fundus_feedback_resolve": {"ids": ["F-0001"], "outcome": "answered", "note": "x"},
        "fundus_slide_search": {"action": "saved_list"},
        "fundus_slides": {"refs": ["search:nope"]},
        "fundus_dataset_add": {"paths": []},
        "fundus_dataset_search": {"question": "ai"},
        "fundus_dataset": {},
        "fundus_hypothesis": {},
        "fundus_finding": {},
        "fundus_research_search": {"question": "ai"},
        "fundus_research_series": {},
        "fundus_photo_search": {"question": "test"},
        "fundus_photo": {"ref": "photo:999999"},
        "fundus_cloud": {},
        "fundus_team": {},
    }


def test_every_tool_answers_json_or_error_message(db):
    args = minimal_args()
    assert set(args) == {t.__name__ for t in m.TOOLS}
    for t in m.TOOLS:
        out = t(**args[t.__name__])
        assert isinstance(out, str), f"{t.__name__} did not answer a str: {type(out)}"
        out = out.strip()
        assert out, f"{t.__name__} answered with an empty string"
        try:
            json.loads(out)
        except ValueError:
            # a readable error/guidance message is fine (fundus_help returns plain text)
            assert len(out) > 20, f"{t.__name__} answered with something unreadable: {out!r}"
