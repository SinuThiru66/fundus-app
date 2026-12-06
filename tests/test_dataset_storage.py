"""Storage-saving datasets (fundus.dataset_storage): origin inference, evict guard, samples, preview/query on evicted
datasets, rehydrate (same checksum vs new version, mocked fetcher), lineage display, candidates and paths reports."""
import json
import shutil

import pytest

from fundus import dataset_catalog as cat
from fundus import dataset_storage as dst
from fundus import datasets as ds


@pytest.fixture(autouse=True)
def _env(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDUS_DATASET_DIR", str(tmp_path / "datasets"))
    monkeypatch.setenv("FUNDUS_DATA_ROOT", str(tmp_path / "Fundus-Data"))
    yield
    ds.set_llm(None)


def _csv(dirp, name="t.csv", n=1500):
    dirp.mkdir(parents=True, exist_ok=True)
    p = dirp / name
    p.write_text("id,val,cat\n" + "".join(f"{i},{i * 1.5},c{i % 7}\n" for i in range(n)))
    return p


def _downloaded(store, tmp_path, n=1500, **kw):
    src = _csv(tmp_path / "Fundus-Data" / "raw" / "bfs", n=n)
    kw = {"title": "BFS Tabelle", "publisher": "Bundesamt für Statistik", "url_": "https://example.org/data/t.csv", **kw}
    r = ds.add(store, [src], **kw)
    return r, src


# ------------------------------------------------------------------ origin
def test_origin_inference(store, tmp_path):
    a, _ = _downloaded(store, tmp_path)
    assert dst.origin_of(store, ds._row(store, a["dataset"])) == {"origin": "downloaded", "source": "inferred",
                                                                  "reason": "öffentliche Quelle (URL/Herausgeber)"}
    der = ds.add(store, [_csv(tmp_path / "x", "d.csv", 5)], title="Abgeleitet", inputs=[a["ref"]])
    assert dst.origin_of(store, ds._row(store, der["dataset"]))["origin"] == "derived"
    ana = ds.add(store, [_csv(tmp_path / "Fundus-Data" / "_analysen" / "s5", "r.csv", 5)], title="Analyse",
                 url_="https://example.org/x")
    assert dst.origin_of(store, ds._row(store, ana["dataset"]))["origin"] == "derived"
    own = ds.add(store, [_csv(tmp_path / "y", "i.csv", 5)], title="Interviews", visibility="internal")
    assert dst.origin_of(store, ds._row(store, own["dataset"]))["origin"] == "own"
    unk = ds.add(store, [_csv(tmp_path / "z", "u.csv", 5)], title="Unklar")
    assert dst.origin_of(store, ds._row(store, unk["dataset"]))["origin"] == "own"          # unsure → own
    # manual correction (and back to inferred)
    out = ds.update(store, unk["ref"], {"origin": "downloaded"})
    assert out["origin"] == "downloaded" and out["origin_source"] == "set"
    assert ds.update(store, unk["ref"], {"origin": ""})["origin_source"] == "inferred"
    with pytest.raises(ValueError):
        ds.update(store, unk["ref"], {"origin": "stolen"})
    # visible in search hits and the catalog facets
    hit = ds.search(store, "BFS")["datasets"][0]
    assert hit["origin"] == "downloaded" and hit["holding"] == "stored"
    c = cat.catalog(store)
    assert {x["value"] for x in c["facets"]["origin"]} >= {"downloaded", "derived", "own"}


# ------------------------------------------------------------------ evict guard
def test_evict_refused_for_own_derived_and_without_recipe(store, tmp_path):
    a, _ = _downloaded(store, tmp_path)
    own = ds.add(store, [_csv(tmp_path / "y", "i.csv", 5)], title="Interviews", visibility="internal")
    with pytest.raises(PermissionError, match="Herkunft 'own'"):
        dst.evict(store, own["ref"])
    der = ds.add(store, [_csv(tmp_path / "x", "d.csv", 5)], title="Abgeleitet", inputs=[a["ref"]], url_="https://example.org/d")
    with pytest.raises(PermissionError, match="Herkunft 'derived'"):
        dst.evict(store, der["ref"])
    # downloaded by hand but no URL and no script: no recipe
    bare = ds.add(store, [_csv(tmp_path / "b", "b.csv", 5)], title="Ohne Rezept", origin="downloaded")
    with pytest.raises(PermissionError, match="kein Rezept"):
        dst.evict(store, bare["ref"])
    # an explicit 'own' wins over a public URL
    ds.update(store, a["ref"], {"origin": "own"})
    with pytest.raises(PermissionError):
        dst.evict(store, a["ref"])
    assert ds._row(store, a["dataset"])["evicted_at"] is None
    assert ds.preview(store, a["ref"])["rows"]          # nothing was touched


def test_evict_dry_run_changes_nothing(store, tmp_path):
    a, _ = _downloaded(store, tmp_path)
    plan = dst.evict(store, a["ref"], dry_run=True)
    assert plan["dry_run"] and plan["bytes_freed"] > 0 and plan["files"] == 1
    t = ds._tables(store, ds._row(store, a["dataset"]))[0]
    assert ds.file_path(store, t["sha"], t["ext"]).is_file() and ds._row(store, a["dataset"])["evicted_at"] is None


# ------------------------------------------------------------------ evict: sample, files, preview, query
def test_evict_writes_sample_deletes_files_keeps_metadata(store, tmp_path):
    a, src = _downloaded(store, tmp_path)
    d0 = ds.get(store, a["ref"])
    t = ds._tables(store, ds._row(store, a["dataset"]))[0]
    orig, pq = ds.file_path(store, t["sha"], t["ext"]), ds.file_path(store, t["parquet_sha"], "parquet")
    res = dst.evict(store, a["ref"], actor="test")
    assert res["evicted"] and res["samples"] == 1 and res["files_deleted"] == 2
    assert not orig.exists() and not pq.exists() and src.exists()       # source in Fundus-Data kept without delete_source
    s = store.db.execute("SELECT * FROM dataset_sample").fetchone()
    assert s["rows"] == dst.SAMPLE_MAX and dst.sample_path(store, s["sha"]).is_file()
    d = ds.get(store, a["ref"])
    assert d["holding"] == "evicted" and d["notice"].startswith("AUSGELAGERT") and "rehydrate" in d["notice"]
    assert d["rows"] == d0["rows"] == 1500 and d["tables_detail"][0]["columns"] == d0["tables_detail"][0]["columns"]
    td = d["tables_detail"][0]
    assert td["evicted"] and td["path"] is None and td["sample_rows"] == 1000 and td["sha"] == t["sha"]
    rec = json.loads(ds._row(store, a["dataset"])["recipe"])
    assert rec["expected"]["files"][0]["sha"] == t["sha"] and rec["expected"]["files"][0]["parquet_sha"] == t["parquet_sha"]
    assert d["recipe"]["source_urls"] == ["https://example.org/data/t.csv"]
    # preview from the sample, query refused with the German notice
    p = ds.preview(store, a["ref"], limit=50)
    assert p["sample"] and p["total"] == 1000 and p["total_full"] == 1500 and len(p["rows"]) == 50 and "Stichprobe" in p["notice"]
    with pytest.raises(ValueError, match="ausgelagert – Metadaten und Stichprobe vorhanden"):
        ds.query(store, a["ref"], "SELECT count(*) FROM t")
    # fixity skips evicted files; catalog shows the holding
    assert cat.fixity(store, all=True)["failed"] == []
    item = next(x for x in cat.catalog(store)["datasets"] if x["id"] == a["dataset"])
    assert item["holding"] == "evicted" and item["bytes_disk"] == 0
    with pytest.raises(PermissionError, match="bereits ausgelagert"):
        dst.evict(store, a["ref"])


def test_evict_keeps_files_shared_with_other_datasets(store, tmp_path):
    a, src = _downloaded(store, tmp_path)
    b = ds.add(store, [src], title="Gleiche Datei, eigene Analyse", visibility="internal")
    t = ds._tables(store, ds._row(store, a["dataset"]))[0]
    res = dst.evict(store, a["ref"])
    assert res["shared_kept"] == 2 and res["files_deleted"] == 0
    assert ds.file_path(store, t["sha"], t["ext"]).is_file()
    assert ds.query(store, b["ref"], "SELECT count(*) AS n FROM t")["rows"] == [[1500]]


def test_evict_delete_source_only_matching_files(store, tmp_path):
    a, src = _downloaded(store, tmp_path)
    res = dst.evict(store, a["ref"], delete_source=True)
    assert res["source_deleted"] == 1 and not src.exists()


def test_evict_refuses_multiple_versions_without_flag(store, tmp_path):
    a, src = _downloaded(store, tmp_path)
    ds.add(store, [_csv(tmp_path / "v2", "t.csv", 20)], dataset=a["ref"])
    with pytest.raises(PermissionError, match="all_versions"):
        dst.evict(store, a["ref"])
    assert dst.evict(store, a["ref"], all_versions=True)["files"] == 2


# ------------------------------------------------------------------ rehydrate
def test_rehydrate_identical_restores_same_version(store, tmp_path):
    a, src = _downloaded(store, tmp_path)
    keep = tmp_path / "copy.csv"
    shutil.copyfile(src, keep)
    dst.evict(store, a["ref"], delete_source=True)

    def fetch(recipe, staging):
        assert recipe["expected"]["files"][0]["name"] == "t.csv"
        p = staging / "t.csv"
        shutil.copyfile(keep, p)
        return [p]
    res = dst.rehydrate(store, a["ref"], fetcher=fetch, actor="test")
    assert res["result"] == "identical" and res["version"] == 1 and res["files_restored"] == 1
    d = ds.get(store, a["ref"])
    assert d["holding"] == "stored" and d["version"] == 1 and "notice" not in d
    assert ds.query(store, a["ref"], "SELECT count(*) FROM t")["rows"] == [[1500]]
    assert dst.status_of(store, a["dataset"])["state"] == "done"
    assert store.db.execute("SELECT count(*) FROM changelog WHERE action = 'rehydrate'").fetchone()[0] == 1


def test_rehydrate_different_becomes_new_version(store, tmp_path):
    a, src = _downloaded(store, tmp_path)
    dst.evict(store, a["ref"])

    def fetch(recipe, staging):
        p = staging / "t.csv"
        p.write_text("id,val,cat\n1,2,c1\n")       # the source changed meanwhile
        return [p]
    res = dst.rehydrate(store, a["ref"], fetcher=fetch, actor="test")
    assert res["result"] == "new_version" and res["version"] == 2 and res["previous_version"] == 1
    assert res["deviation"]["missing"][0]["name"] == "t.csv" and "Abweichung" in res["message"]
    d = ds.get(store, a["ref"])
    assert d["holding"] == "stored" and d["version"] == 2 and d["rows"] == 1
    # version 1 stays described and evicted – never overwritten
    v1 = store.db.execute("SELECT evicted_at, rows FROM dataset_file WHERE dataset_id = ? AND version = 1", (a["dataset"],)).fetchone()
    assert v1["evicted_at"] and v1["rows"] == 1500


def test_rehydrate_failure_recorded_and_not_evicted_refused(store, tmp_path):
    a, _ = _downloaded(store, tmp_path)
    with pytest.raises(ValueError, match="nicht ausgelagert"):
        dst.rehydrate(store, a["ref"], fetcher=lambda r, s: [])
    dst.evict(store, a["ref"])
    with pytest.raises(RuntimeError):
        dst.rehydrate(store, a["ref"], fetcher=lambda r, s: [])
    assert dst.status_of(store, a["dataset"])["state"] == "failed"
    assert ds._row(store, a["dataset"])["evicted_at"]


def test_recipe_update_keeps_expected_checksums(store, tmp_path):
    a, _ = _downloaded(store, tmp_path)
    dst.evict(store, a["ref"])
    out = ds.update(store, a["ref"], {"recipe": {"download_urls": ["https://example.org/t.csv"], "command": "curl -o $FUNDUS_REHYDRATE_DIR/t.csv https://example.org/t.csv"}})
    assert out["recipe"]["download_urls"] == ["https://example.org/t.csv"] and out["recipe"]["expected_checksums"] == 1
    with pytest.raises(ValueError):
        ds.update(store, a["ref"], {"recipe": {"download_urls": ["ftp://x"]}})
    with pytest.raises(ValueError):
        ds.update(store, a["ref"], {"recipe": {"evil": 1}})


# ------------------------------------------------------------------ lineage
def test_derived_stays_complete_and_lineage_marks_evicted_input(store, tmp_path):
    a, _ = _downloaded(store, tmp_path)
    der = ds.add(store, [_csv(tmp_path / "x", "d.csv", 5)], title="Abgeleitet", inputs=[a["ref"]])
    dst.evict(store, a["ref"])
    d = ds.get(store, der["ref"])
    assert d["holding"] == "stored" and ds.query(store, der["ref"], "SELECT count(*) FROM t")["rows"] == [[5]]
    inp = d["inputs"][0]
    assert inp["evicted"] and inp["evicted_note"] == "Input ausgelagert, anforderbar"
    node = next(n for n in d["lineage"]["nodes"] if n["ref"] == a["ref"])
    assert node["evicted"] and node["note"] == "Input ausgelagert, anforderbar"


# ------------------------------------------------------------------ reports
def test_candidates_report(store, tmp_path):
    a, _ = _downloaded(store, tmp_path)
    own = ds.add(store, [_csv(tmp_path / "y", "i.csv", 50)], title="Interviews", visibility="internal")
    cat.log_use(store, a["dataset"], "show")
    cat.log_use(store, a["dataset"], "preview")
    rep = dst.candidates(store, min_gb=0)
    by = {x["ref"]: x for x in rep["items"]}
    assert by[a["ref"]]["evictable"] and by[a["ref"]]["recipe"] and by[a["ref"]]["origin"] == "downloaded"
    assert by[a["ref"]]["last_real_use"] and by[a["ref"]]["source_in_fundus_data_files"] == 1
    assert not by[own["ref"]]["evictable"] and any("own" in w for w in by[own["ref"]]["why_not"])
    assert dst.candidates(store, min_gb=5)["items"] == []
    txt = dst.table(rep["items"], [("ref", "Ref", 12), ("evictable", "auslagerbar", 6)])
    assert "| dataset:" in txt


def test_paths_audit(store, tmp_path):
    a, _ = _downloaded(store, tmp_path)
    root = tmp_path / "Fundus-Data"
    _csv(root / "_analysen" / "s1", "r.csv", 3)
    _csv(root / "loose" / "x", "u.csv", 3)
    rep = dst.audit_paths(store, root)
    by = {x["path"]: x for x in rep["folders"]}
    assert by["raw"]["class"] == "raw-downloaded" and by["raw"]["also_stored_in_fundus"] == [a["ref"]]
    assert by["raw/bfs"]["class"] == "raw-downloaded"
    assert by["_analysen"]["class"] == "derived" and by["_analysen"]["keep"]
    assert by["loose"]["class"] == "unregistered"
    assert rep["gb_by_class_top_level"]


# ------------------------------------------------------------------ ingest: drop the source
def test_drop_source_only_for_downloaded(store, tmp_path):
    src = _csv(tmp_path / "stage", "t.csv", 10)
    with pytest.raises(ValueError, match="drop_source"):
        ds.add(store, [src], title="x", drop_source=True)
    assert src.exists()
    r = ds.add(store, [src], title="x", origin="downloaded", url_="https://example.org/t.csv", drop_source=True)
    assert not src.exists() and r["source_dropped"]["deleted"] == [str(src)]
    assert ds.query(store, r["ref"], "SELECT count(*) FROM t")["rows"] == [[10]]


def test_download_rejects_html_error_pages_and_sends_no_names(tmp_path, monkeypatch):
    """A WAF page served with status 200 ('Request Rejected') must not become a data file; the UA carries no personal name."""
    import io
    import urllib.request
    from fundus import dataset_storage as dst
    sent = {}

    class Resp(io.BytesIO):
        def __init__(self, body, ctype):
            super().__init__(body)
            self.headers = {"Content-Type": ctype}
        def __enter__(self):
            return self
        def __exit__(self, *a):
            return False

    def fake(req, timeout=0):
        sent["ua"] = req.get_header("User-agent")
        if req.full_url.endswith("bad.csv"):
            return Resp(b"<html><head><title>Request Rejected</title></head></html>", "text/html")
        return Resp(b"a,b\n1,2\n", "text/csv")

    monkeypatch.setattr(urllib.request, "urlopen", fake)
    with pytest.raises(RuntimeError, match="HTML page"):
        dst._download("https://example.org/bad.csv", tmp_path)
    assert not (tmp_path / "bad.csv").exists() or (tmp_path / "bad.csv").stat().st_size == 0
    p = dst._download("https://example.org/good.csv", tmp_path)
    assert p.read_bytes() == b"a,b\n1,2\n"
    assert sent["ua"] == dst.DOWNLOAD_UA and "@" not in sent["ua"]   # no personal contact in the UA


def test_link_sources_replaces_duplicates_with_read_only_links(store, tmp_path):
    a, src = _downloaded(store, tmp_path)
    own = ds.add(store, [_csv(tmp_path / "Fundus-Data" / "own" / "x", "o.csv", 20)], title="Eigene Erhebung", origin="own")
    own_src = tmp_path / "Fundus-Data" / "own" / "x" / "o.csv"
    root = tmp_path / "Fundus-Data"
    plan = dst.link_sources(store, root=root)
    assert plan["linked"] == 0 and plan["files"] == 1 and plan["items"][0]["ref"] == a["ref"] and not src.is_symlink()
    res = dst.link_sources(store, apply=True, root=root)
    assert res["linked"] == 1 and src.is_symlink() and src.read_text().startswith("id,val,cat")
    target = src.resolve()
    assert target.is_relative_to(ds.files_dir(store).resolve()) and not (target.stat().st_mode & 0o222)
    assert own_src.is_file() and not own_src.is_symlink()          # own data is never touched
    with pytest.raises(PermissionError):
        src.write_text("overwritten")                                # a script cannot change the archive through the link
    assert dst.link_sources(store, apply=True, root=root)["files"] == 0   # idempotent
