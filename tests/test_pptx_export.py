"""PowerPoint export of decks and slide sets (0.3.1 WP-5, fundus/pptx_export.py): the file and its n slides, notes
with title, so-what, sources and the Fundus reference, the version choice ('deck', 'current', 'verified'),
only_ready skipping unchecked slides, a missing PNG becoming a text slide, the REST download and the MCP action.
Temporary stores and project folders only – never the live data."""
import asyncio
import json
import re
import time
from pathlib import Path

import pytest
from pptx import Presentation
from pptx.enum.shapes import MSO_SHAPE_TYPE
from pptx.util import Inches

from fundus import cli
from fundus import decks
from fundus import exhibits as ex
from fundus import mcp_server as m
from fundus import pptx_export as pe
from test_exhibits import page, png_bytes, reg, write, projects as projects_root  # noqa: F401  (fixture)

COLORS = [(230, 40, 40), (40, 160, 60), (40, 70, 200)]
PPTX_MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"


def build(projects_root, store, n=3):
    out = []
    for i in range(n):
        f = write(projects_root, f"Acme-Dealerships/exhibits-hsg/slide-{i}", page(f"Slide {i}"),
                  png=png_bytes(rgb=COLORS[i]))
        out.append((f, reg(store, f)))
    return out


def notes(p, i=0):
    return p.slides[i].notes_slide.notes_text_frame.text


def test_deck_export_file_and_notes(store, projects_root, tmp_path):
    s = build(projects_root, store, 3)
    decks.set_sequence(store, "acme-dealerships", "deck-a", [str(s[2][0]["png"]), str(s[1][0]["png"])], title="Deck A")
    out = tmp_path / "deck-a.pptx"
    r = pe.export(store, deck="acme-dealerships/deck-a", out=out)
    assert Path(r["path"]) == out and out.is_file() and r["title"] == "Deck A" and r["slides"] == 2 and r["skipped"] == []
    p = Presentation(str(out))
    assert len(p.slides) == 2 and p.core_properties.title == "Deck A" and p.core_properties.author == "Fundus"
    assert p.slide_width == Inches(13.333) and p.slide_height == Inches(7.5)   # 16:9
    first = p.slides[0]
    assert first.shapes[0].shape_type == MSO_SHAPE_TYPE.PICTURE                # the slide image, no title placeholder
    n = notes(p, 0)
    assert f"#{s[2][1]['exhibit_id']}" in n and "Slide 2" in n                 # Fundus reference and title
    assert "Boards need one AI owner" in n                                     # the so-what
    assert "Kaiser Permanente annual report 2025" in n and "Quellen:" in n     # the sources
    assert f"acme-dealerships/main/slide-2 · v1 · Prüfstand" in n           # project/set/slug, version, stage
    assert f"#{s[1][1]['exhibit_id']}" in notes(p, 1)                          # the deck's order decides the slides


def test_version_deck_current_verified(store, projects_root, tmp_path):
    s = build(projects_root, store, 1)
    eid = s[0][1]["exhibit_id"]
    decks.set_sequence(store, "acme-dealerships", "deck-v", [str(s[0][0]["png"])])
    vid = store.db.execute("SELECT id FROM exhibit_version WHERE exhibit_id = ? AND n = 1", (eid,)).fetchone()[0]
    store.db.execute("INSERT INTO exhibit_verified(exhibit_id, version_id, stage, level) VALUES (?, ?, 'checked', 2)", (eid, vid))
    store.db.commit()
    f2 = write(projects_root, "Acme-Dealerships/exhibits-hsg/slide-0", page("Slide 0b"),
               png=png_bytes(rgb=(9, 9, 9)), mtime=time.time() + 10)
    assert reg(store, f2)["version"] == 2                                       # a newer version is current
    deck = "acme-dealerships/deck-v"
    assert "· v1 ·" in notes(Presentation(str(pe.export(store, deck=deck, out=tmp_path / "d.pptx")["path"])))
    assert "· v2 ·" in notes(Presentation(str(pe.export(store, deck=deck, out=tmp_path / "c.pptx",
                                                        version="current")["path"])))
    assert "· v1 ·" in notes(Presentation(str(pe.export(store, deck=deck, out=tmp_path / "f.pptx",
                                                        version="verified")["path"])))   # the pinned version, not the current one
    with pytest.raises(ValueError):
        pe.export(store, deck=deck, out=tmp_path / "x.pptx", version="nope")
    with pytest.raises(ValueError):
        pe.export(store, out=tmp_path / "x.pptx")                               # neither deck nor set


def test_only_ready_skips_unchecked(store, projects_root, tmp_path):
    s = build(projects_root, store, 3)
    decks.set_sequence(store, "acme-dealerships", "deck-r", [str(x[0]["png"]) for x in s])
    deck = "acme-dealerships/deck-r"
    r = pe.export(store, deck=deck, out=tmp_path / "r.pptx", only_ready=True)
    assert r["slides"] == 0 and len(r["skipped"]) == 3                          # all unchecked: none exported
    assert {x["id"] for x in r["skipped"]} == {x[1]["exhibit_id"] for x in s}
    assert all(x["title"] and "confidence" in x["reason"] for x in r["skipped"])
    store.db.execute("INSERT INTO exhibit_check(exhibit_id, version, mode, result) VALUES (?, 1, 'full', 'clean')",
                     (s[1][1]["exhibit_id"],))
    store.db.commit()
    r2 = pe.export(store, deck=deck, out=tmp_path / "r2.pptx", only_ready=True)
    assert r2["slides"] == 1 and len(r2["skipped"]) == 2                        # the checked slide goes through
    assert r2["skipped"][0]["id"] != s[1][1]["exhibit_id"]


def test_set_export_by_slug_and_missing_png(store, projects_root, tmp_path):
    s = build(projects_root, store, 3)
    out = tmp_path / "set.pptx"
    r = pe.export(store, set_ref="acme-dealerships/main", out=out)
    assert r["slides"] == 3 and r["title"] == "Hauptfoliensatz" and out.is_file()
    p = Presentation(str(out))
    slugs = [re.search(r"/main/(slide-\d)", notes(p, i)).group(1) for i in range(3)]
    assert slugs == ["slide-0", "slide-1", "slide-2"]                           # a set exports in slug order
    sha = store.db.execute("SELECT png_sha FROM exhibit_version WHERE exhibit_id = ?", (s[0][1]["exhibit_id"],)).fetchone()[0]
    ex.file_path(store, sha, "png").unlink()                                    # the stored PNG is gone
    r2 = pe.export(store, set_ref="acme-dealerships/main", out=tmp_path / "m.pptx")
    assert r2["slides"] == 3
    text = "\n".join(sh.text_frame.text for sh in Presentation(str(tmp_path / "m.pptx")).slides[0].shapes
                     if sh.has_text_frame)
    assert "Slide 0" in text and "(Bild fehlt)" in text                         # text slide instead of the image


def test_rest_download_and_mcp_action(store, projects_root):
    s = build(projects_root, store, 2)
    d = decks.set_sequence(store, "acme-dealerships", "deck-a", [str(x[0]["png"]) for x in s], title="Deck A")
    sid = ex.list_sets(store, "acme-dealerships")[0]["id"]
    m.configure(store.path)
    try:
        r = json.loads(m.fundus_exhibit_deck(action="pptx", project="acme-dealerships", name="deck-a"))
        assert Path(r["path"]).is_file() and r["slides"] == 2                   # the MCP action returns a path …
        assert r["url"] == f"{ex.PUBLIC_URL}/api/exhibits/export.pptx?deck={d['id']}&version=deck"   # … and the download URL
        assert "error" in json.loads(m.fundus_exhibit_deck(action="pptx", name="nope"))

        def get(qs):
            from starlette.requests import Request
            scope = {"type": "http", "method": "GET", "path": "/api/exhibits/export.pptx", "path_params": {},
                     "query_string": qs.encode(), "headers": []}
            return asyncio.run(m.exhibit_pptx(Request(scope)))
        resp = get(f"deck={d['id']}&version=verified&only_ready=0")
        assert resp.status_code == 200 and resp.media_type == PPTX_MIME        # the file downloads as pptx
        cd = resp.headers["content-disposition"]
        assert "attachment" in cd and 'filename="Deck A.pptx"' in cd
        assert get(f"set={sid}").status_code == 200
        assert get("").status_code == 400                                       # neither deck nor set
        assert get(f"deck={d['id']}&version=nope").status_code == 400
        assert get("deck=999999").status_code == 404 and get("set=999999").status_code == 404
        paths = {getattr(x, "path", "") for x in m.build_server()._custom_starlette_routes}
        assert "/api/exhibits/export.pptx" in paths
    finally:
        m.configure(m.DEFAULT_DB)


def test_cli_pptx(store, projects_root, tmp_path, capsys):
    s = build(projects_root, store, 2)
    decks.set_sequence(store, "acme-dealerships", "deck-a", [str(x[0]["png"]) for x in s])
    db = ["--db", str(store.path), "exhibits"]
    d1, d2 = tmp_path / "cli-deck.pptx", tmp_path / "cli-set.pptx"
    assert cli.main(db + ["deck", "pptx", "acme-dealerships/deck-a", "--out", str(d1)]) == 0
    capsys.readouterr()
    assert cli.main(db + ["set", "pptx", "acme-dealerships/main", "--out", str(d2), "--only-ready"]) == 0
    assert json.loads(capsys.readouterr().out)["slides"] == 0                   # unchecked: nothing exported
    assert len(Presentation(str(d1)).slides) == 2 and d1.is_file()