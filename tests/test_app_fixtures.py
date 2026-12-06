"""Contract test Python ↔ Swift (0.3.7 WP-S7, CONCEPT 5.8): the app fixtures checked into the companion iPhone-app repository
(FundusKit/Tests/FundusKitTests/Fixtures/server/) must equal what tools/make_app_fixtures.py makes from the current server
code. A change of the app API shape fails here until the fixtures are regenerated (and then the Swift tests decode them).

Skipped where the Fundus-Mobile checkout is missing; another location via FUNDUS_APP_FIXTURES=<folder>."""
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "tools" / "make_app_fixtures.py"
FIXTURES = Path(os.environ.get("FUNDUS_APP_FIXTURES")
                or Path.home() / "Projects/Software/Fundus-Mobile/FundusKit/Tests/FundusKitTests/Fixtures/server")


def _run(*args, cwd=ROOT):
    return subprocess.run([sys.executable, str(SCRIPT), *args], cwd=cwd, capture_output=True, text=True, timeout=300)


@pytest.mark.skipif(not FIXTURES.is_dir(), reason=f"no Fundus-Mobile fixtures at {FIXTURES}")
def test_checked_in_fixtures_match_server_code(tmp_path):
    r = _run("--check", "--out", str(FIXTURES), "--tmp", str(tmp_path))
    assert r.returncode == 0, f"fixtures out of date:\n{r.stderr[-3000:]}"


def test_generator_is_deterministic_and_clean(tmp_path):
    """Two runs give byte-identical files; no token, no absolute path, fixed times; the shapes the Swift tests rely on."""
    import json
    out = tmp_path / "fx"
    r = _run("--out", str(out), "--tmp", str(tmp_path / "t"))
    assert r.returncode == 0, r.stderr[-3000:]
    r2 = _run("--check", "--out", str(out), "--tmp", str(tmp_path / "t"))
    assert r2.returncode == 0, r2.stderr[-3000:]
    texts = {p.name: p.read_text() for p in out.glob("*.json")}
    assert sorted(texts) == ["changes.json", "hello.json", "library.json", "search.json", "set-12.json"]
    for name, t in texts.items():
        assert "fdk_" not in t and "token" not in t and str(tmp_path) not in t and "/home/" not in t, name
    hello, lib, m, ch, se = (json.loads(texts[f"{n}.json"]) for n in ("hello", "library", "set-12", "changes", "search"))
    assert hello["device"] == {"id": 3, "name": "Test-iPhone"} and hello["server_time"] == "2026-12-05T08:12:03Z"
    assert [s["id"] for s in lib["sets"]] == [40, 12, 13] and lib["favorites"] == [12]
    assert len(m["slides"]) == 6 and sum(s["kind"] == "section" for s in m["slides"]) == 2
    assert {s["confidence"] for s in m["slides"]} >= {0, 1, 2} and any(s.get("archived") for s in m["slides"])
    assert any(s["speaker_notes"] for s in m["slides"])
    handout, kurz = m["decks"]
    assert (handout["name"], handout["default"], handout["short_label"], handout["label_derived"]) == ("deck-handout", True, "Handout", False)
    assert (kurz["name"], kurz["default"], kurz["label_derived"]) == ("deck-kurz", False, True) and kurz["items"][0]["title"]
    assert ch["sets"]["12"]["state"] == "changed" and ch["sets"]["41"] == {"state": "removed"}
    assert se["slides"] and se["slides"][0]["set_id"] == 12 and len(se["slides"][0]["decks"]) == 2
