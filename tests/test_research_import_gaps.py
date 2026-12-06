"""Gap tests: research_import – a tiny fake _analysen folder import (series, hypothesis, frozen pre-registration) and
the dry run, which must change nothing."""
import pytest

from fundus import research_import as ri
from fundus import research as rs

PROPOSAL = """# Serie 99: Dealers and AI

## Summary

A fake proposal for the import test.

## Hypotheses

- **H99.1**: The share of dealers using AI grows in 2026 (+) *all dealer panel data*
"""

KURZ = """# H99.1 — Result (2026-11-01)

## Pre-registration

**Data:** Dealer panel 2024-2026

**Method:** OLS on the panel

**Decision rule:** an effect above 1pp counts

**Sample:** 120 dealers

**Measures:** share of dealers using AI

## Interpretation

Summary text here
"""


def _folder(tmp_path):
    root = tmp_path / "_analysen" / "serie-99"
    root.mkdir(parents=True)
    (root / "RESEARCH-PROPOSAL.md").write_text(PROPOSAL, encoding="utf-8")
    res = root / "ergebnisse" / "H99.1"
    res.mkdir(parents=True)
    (res / "kurz.md").write_text(KURZ, encoding="utf-8")
    (res / "prereg.stamp").write_text("2026-10-31 12:00", encoding="utf-8")
    return tmp_path / "_analysen"


def test_import_series_hypothesis_and_frozen_prereg(store, tmp_path):
    root = _folder(tmp_path)
    out = ri.run(store, root)
    assert out["dry_run"] is False
    assert out["totals"]["series"] == 1 and out["totals"]["hypotheses"] == 1
    assert out["totals"]["preregs_frozen"] == 1
    s = rs.series_get(store, "serie-99")
    assert s and s["title"] == "Dealers and AI"
    h = store.db.execute("SELECT * FROM hypothesis WHERE series_id = ? AND code = 'H99.1'", (s["id"],)).fetchone()
    assert h and "share of dealers using AI" in h["statement"]
    p = store.db.execute("SELECT * FROM hypothesis_prereg WHERE hypothesis_id = ?", (h["id"],)).fetchone()
    assert p and p["frozen_at"] == "2026-10-31 12:00:00" and p["time_source"] == "stamp"
    assert "H99.1" in (h["aliases"] or "") or h["code"] == "H99.1"


def test_dry_run_writes_nothing(store, tmp_path):
    root = _folder(tmp_path)
    out = ri.run(store, root, dry_run=True)
    assert out["dry_run"] is True
    assert out["totals"]["hypotheses"] == 1                     # the report counts what it would change
    assert store.db.execute("SELECT count(*) FROM research_series WHERE source LIKE 'imported:%'").fetchone()[0] == 0
    assert store.db.execute("SELECT count(*) FROM hypothesis WHERE source LIKE 'imported:%'").fetchone()[0] == 0
    assert store.db.execute("SELECT count(*) FROM hypothesis_prereg").fetchone()[0] == 0
