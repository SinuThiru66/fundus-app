"""Data in projects (fundus.project_data): datasets assigned to portal projects – many-to-many, projects without slides
appear in the gallery, assigned internal datasets are visible to sessions of that project, fundus_dataset_add with
assign_project, the sidebar data in /api/exhibits, trash/merge of projects, and the description input of a
documents-only dataset (interview transcripts) for the local model."""
import json
import zipfile

import pytest

from fundus import datasets as ds
from fundus import exhibits as ex
from fundus import mcp_server as m
from fundus import project_data as pd
from fundus import trash
from test_exhibits import page, png_bytes, reg, write, projects as projects_root  # noqa: F401  (fixture)
from test_reviews import call


@pytest.fixture(autouse=True)
def _env(tmp_path, monkeypatch):
    monkeypatch.setenv("FUNDUS_DATASET_DIR", str(tmp_path / "datasets"))
    yield
    ds.set_llm(None)
    m.configure(m.DEFAULT_DB)


def table(tmp_path, name="umfrage", visibility="public", project=None, store=None):
    d = tmp_path / f"in-{name}"
    d.mkdir()
    (d / f"{name}.csv").write_text("land,jahr,wert\nCH,2024,1\nDE,2024,2\n")
    return ds.add(store, [d], title=f"Tabelle {name}", visibility=visibility, project=project, actor="test")


def transcripts(tmp_path):
    d = tmp_path / "interviews"
    d.mkdir()
    (d / "interview-01.txt").write_text(
        "Interviewer: Wie nutzen Sie heute digitale Werkzeuge in der Pflege, und was hat sich im letzten Jahr verändert?\n"
        "Pflegefachperson: Wir dokumentieren fast alles am Tablet, aber die Übergabe läuft immer noch mündlich am Bett.\n"
        "Interviewer: Was würden Sie sich wünschen, wenn Sie an die Nachtschicht denken, und warum gerade das?\n"
        "Pflegefachperson: Weniger Doppelerfassung, ehrlich gesagt, das kostet uns jede Nacht fast eine Stunde Zeit.\n" * 3)
    with zipfile.ZipFile(d / "interview-02.docx", "w") as z:
        z.writestr("word/document.xml", '<?xml version="1.0"?><w:document xmlns:w="x"><w:body>'
                   '<w:p><w:r><w:t>Interview 2 – Stationsleitung</w:t></w:r></w:p>'
                   '<w:p><w:r><w:t>Frage: Welche Rolle spielt KI bei der Einsatzplanung?</w:t></w:r></w:p></w:body></w:document>')
    (d / "leitfaden.md").write_text("# Interviewleitfaden\n1. Werkzeuge\n2. Übergabe\n")
    return d


class FakeLLM:
    model = "fake"

    def __init__(self):
        self.prompts = []

    def complete(self, system, user):
        self.prompts.append(user)
        return {"summary_en": "Three interviews with nursing staff.", "summary_de": "Drei Interviews mit Pflegenden.",
                "keywords": ["interviews", "nursing"], "unit_of_observation": "one interview", "columns": {},
                "industry": [], "topic": [], "region": []}


def test_assign_unassign_many_to_many(store, tmp_path):
    a = table(tmp_path, "a", store=store)
    b = table(tmp_path, "b", store=store)
    r = pd.assign(store, a["ref"], "Acme Dealerships", folder="Rohdaten", actor="test")
    assert r["project"] == "acme-dealerships" and r["folder"] == "Rohdaten" and r["changed"]
    pd.assign(store, a["ref"], "northwind", actor="test")
    pd.assign(store, b["slug"], "acme-dealerships", actor="test")
    again = pd.assign(store, a["ref"], "acme-dealerships", actor="test")              # idempotent, folder kept
    assert not again["changed"] and again["folder"] == "Rohdaten"
    assert [x["project"] for x in pd.dataset_projects(store, a["dataset"])] == ["northwind", "acme-dealerships"]
    items = pd.project_datasets(store, "acme-dealerships")
    assert [x["id"] for x in items] == [a["dataset"], b["dataset"]]                      # position order
    assert items[0]["icon"] == "table" and items[0]["folder"] == "Rohdaten" and items[0]["rows"] == 2
    assert ds.get(store, a["ref"])["projects"][0]["project"] == "northwind"
    hit = next(d for d in ds.search(store, "Tabelle")["datasets"] if d["id"] == a["dataset"])   # both tables match equally
    assert {x["project"] for x in hit["projects"]} == {"northwind", "acme-dealerships"}
    pd.unassign(store, a["ref"], "acme-dealerships", actor="test")
    assert [x["id"] for x in pd.project_datasets(store, "acme-dealerships")] == [b["dataset"]]
    with pytest.raises(LookupError):
        pd.unassign(store, a["ref"], "acme-dealerships")
    with pytest.raises(ValueError):
        pd.assign(store, a["ref"], "  ")
    acts = [r[0] for r in store.db.execute("SELECT action FROM changelog WHERE item_kind = 'dataset' AND item_id = ? "
                                           "AND action IN ('assign', 'unassign') ORDER BY id", (str(a["dataset"]),))]
    assert acts == ["assign", "assign", "unassign"]
    assert ds.get(store, a["ref"])["visibility"] == "public"                             # assigning changes nothing else
    ds.remove(store, b["ref"])                                                           # deleted: not listed
    assert pd.project_datasets(store, "acme-dealerships") == []
    with pytest.raises(ValueError):
        pd.assign(store, b["ref"], "northwind")


def test_project_without_slides_in_gallery_and_api(store, tmp_path, projects_root):
    reg(store, write(projects_root, "Contoso/exhibits/cost", page("Kosten im Service"), png=png_bytes(rgb=(1, 2, 3))))
    t = table(tmp_path, "t", store=store)
    with zipfile.ZipFile(tmp_path / "x.docx", "w") as z:
        z.writestr("word/document.xml", "<w:document xmlns:w='x'><w:p>Hallo</w:p></w:document>")
    doc = ds.add(store, [tmp_path / "x.docx"], title="Interviews", visibility="internal", actor="test")
    pd.assign(store, t["ref"], "contoso", actor="test")
    pd.assign(store, doc["ref"], "interviews-2026", actor="test")
    g = {p["project"]: p for p in ex.gallery(store)["projects"]}
    assert g["contoso"]["exhibits"] == 1 and [x["id"] for x in g["contoso"]["datasets"]] == [t["dataset"]]
    assert g["contoso"]["datasets"][0]["icon"] == "table"
    assert g["interviews-2026"]["exhibits"] == 0 and g["interviews-2026"]["sets"] == []
    item = g["interviews-2026"]["datasets"][0]
    assert item["icon"] == "document" and item["visibility"] == "internal" and item["slug"] == doc["slug"]
    one = ex.gallery(store, "interviews-2026")                                          # project page without slides
    assert one["exhibits"] == [] and one["datasets"][0]["documents_n"] == 1
    m.configure(store.path)
    code, ov = call(m, m.exhibit_api, path="/api/exhibits")
    assert code == 200 and any(p["project"] == "interviews-2026" and p["datasets"] for p in ov["projects"])
    did = t["dataset"]
    code, d = call(m, m.datasets_api, "POST", f"/api/datasets/{did}", path_params={"did": did},
                   body={"action": "assign", "project": "interviews-2026", "folder": None})
    assert code == 200 and {x["project"] for x in d["projects"]} == {"contoso", "interviews-2026"}
    code, d = call(m, m.datasets_api, "POST", f"/api/datasets/{did}", path_params={"did": did},
                   body={"action": "unassign", "project": "contoso"})
    assert code == 200 and [x["project"] for x in d["projects"]] == ["interviews-2026"]
    code, d = call(m, m.datasets_api, path=f"/api/datasets/{did}", path_params={"did": did})
    assert code == 200 and d["projects"][0]["project"] == "interviews-2026"


def test_visibility_for_project_sessions(store, tmp_path):
    m.configure(store.path)
    t = table(tmp_path, "geheim", visibility="internal", project="innovation-data", store=store)
    assert json.loads(m.fundus_dataset_search("geheim", project="kunde-x"))["total"] == 0
    assert "error" in json.loads(m.fundus_dataset(t["ref"], project="kunde-x"))
    out = json.loads(m.fundus_dataset(t["ref"], action="assign", project="kunde-x"))
    assert out["project"] == "kunde-x" and out["projects"][0]["project"] == "kunde-x"
    assert json.loads(m.fundus_dataset_search("geheim", project="kunde-x"))["total"] == 1
    assert json.loads(m.fundus_dataset_search("geheim"))["total"] == 0                        # still internal elsewhere
    g = json.loads(m.fundus_dataset(t["ref"], project="kunde-x"))
    assert g["visibility"] == "internal" and g["project"] == "innovation-data"            # unchanged
    assert "error" in json.loads(m.fundus_dataset(t["ref"], project="anderes-projekt"))
    json.loads(m.fundus_dataset(t["ref"], action="unassign", project="kunde-x"))
    assert "error" in json.loads(m.fundus_dataset(t["ref"], project="kunde-x"))


def test_dataset_add_with_assign_project(store, tmp_path):
    m.configure(store.path)
    d = transcripts(tmp_path)
    out = json.loads(m.fundus_dataset_add([str(d)], title="Interviews Pflege", visibility="internal",
                                          assign_project=["Northwind", "pflege-studie"], folder="Interviews"))
    assert out["tables"] == [] and sorted(out["documents"]) == ["interview-01.txt", "interview-02.docx", "leitfaden.md"]
    assert [x["project"] for x in out["projects"]] == ["northwind", "pflege-studie"]
    assert all(x["folder"] == "Interviews" for x in out["projects"])
    assert "documents" in out["description"]
    bad = json.loads(m.fundus_dataset_add([str(d)], title="X", assign_project="  "))     # empty: no assignment
    assert "error" not in bad and "projects" not in bad
    n = store.db.execute("SELECT count(*) FROM dataset").fetchone()[0]
    err = json.loads(m.fundus_dataset_add([str(d)], title="Y", assign_project="_trash"))
    assert "error" in err and store.db.execute("SELECT count(*) FROM dataset").fetchone()[0] == n   # nothing stored
    txt = tmp_path / "gesetz.html"
    txt.write_text("<h1>Gesetz</h1><p>Art. 1 Zweck</p>")
    t = json.loads(m.fundus_dataset_add([str(txt)], title="Gesetz", text=True, act_type="law", valid_from="2026-01-01",
                                        assign_project="pflege-studie"))
    assert t["projects"][0]["project"] == "pflege-studie"
    side = {x["id"]: x for x in pd.sidebar(store)["pflege-studie"]}
    assert side[t["dataset"]]["icon"] == "text" and side[out["dataset"]]["icon"] == "document"
    folder = tmp_path / "ref"
    folder.mkdir()
    (folder / "README.md").write_text("Rohdaten")
    r = json.loads(m.fundus_dataset_add([str(folder)], title="Ref", reference=True, assign_project="pflege-studie"))
    assert "error" not in r and r["projects"][0]["project"] == "pflege-studie"


def test_documents_only_describe_input(store, tmp_path):
    d = transcripts(tmp_path)
    r = ds.add(store, [d], title="Interviews Pflege", actor="test")
    assert r["tables"] == []                                         # prose .txt stays a document
    llm = FakeLLM()
    ds.describe_one(store, r["dataset"], llm)
    p = llm.prompts[0]
    assert "Beginning of the documents" in p and "Pflegefachperson" in p and "Stationsleitung" in p
    assert "never repeat names of private persons" in p
    inp = ds.doc_inputs(store, ds._row(store, r["dataset"]))
    assert inp["chars"] <= ds.DOC_EXCERPT_CHARS and len(inp["files"]) <= ds.DOC_EXCERPT_FILES
    row = ds._row(store, r["dataset"])
    ann = json.loads(row["annotation"])
    assert row["status"] == "described" and ann["input"]["excerpt_chars"] == inp["chars"]
    assert row["summary_de"] == "Drei Interviews mit Pflegenden."
    big = tmp_path / "lang.txt"
    big.write_text(("Das ist ein langer Satz aus einem Transkript ohne Tabellenform. " * 40 + "\n") * 200)
    r2 = ds.add(store, [big], title="Lang", actor="test")
    assert r2["tables"] == []
    assert len(ds.doc_inputs(store, ds._row(store, r2["dataset"]))["excerpts"]) <= ds.DOC_EXCERPT_PER_FILE + 100


def test_tabular_txt_still_a_table(store, tmp_path):
    f = tmp_path / "werte.txt"
    f.write_text("a;b;c\n1;2;3\n4;5;6\n")
    assert ds.add(store, [f], title="Werte", actor="test")["tables"][0]["rows"] == 2


def test_trash_and_merge_projects_keep_data(store, tmp_path, projects_root):
    reg(store, write(projects_root, "Contoso/exhibits/cost", page("Kosten im Service"), png=png_bytes(rgb=(1, 2, 3))))
    reg(store, write(projects_root, "Acme/exhibits/dealer", page("Händler mit KI"), png=png_bytes(rgb=(9, 9, 1))))
    t = table(tmp_path, "t", store=store)
    u = table(tmp_path, "u", store=store)
    pd.assign(store, t["ref"], "contoso", actor="test")
    tid = trash.trash_project(store, "contoso", actor="test")["trash_id"]
    assert "contoso" not in [p["project"] for p in ex.gallery(store)["projects"]]          # hidden while in the trash
    assert pd.dataset_projects(store, t["dataset"])[0]["project"] == "contoso"             # assignment kept
    assert ds._row(store, t["dataset"])["removed_at"] is None                            # the dataset is untouched
    trash.restore(store, tid, actor="test")
    g = {p["project"]: p for p in ex.gallery(store)["projects"]}
    assert [x["id"] for x in g["contoso"]["datasets"]] == [t["dataset"]]                   # back with its data
    pd.assign(store, u["ref"], "contoso", actor="test")
    pd.assign(store, u["ref"], "acme", actor="test")
    trash.move_project(store, "contoso", "acme", actor="test")
    assert {x["id"] for x in pd.project_datasets(store, "acme")} == {t["dataset"], u["dataset"]}
    assert pd.project_datasets(store, "contoso") == []
    tid = trash.trash_project(store, "acme", actor="test")["trash_id"]
    trash.purge(store, [tid], actor="test")
    assert pd.project_datasets(store, "acme") == [] and ds._row(store, t["dataset"])["removed_at"] is None
