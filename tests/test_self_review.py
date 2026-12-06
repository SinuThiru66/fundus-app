"""Self-review (0.3.6): a self-review is a review with mode='self' and its own progress – verdicts per position,
cut sends the slide to the trash (and the undo restores it), set notes and the owner-edit API, the overlay, the API
and review sync skipping self-reviews."""
import asyncio
import json

import pytest

from fundus import locks
from fundus import overlay as ov
from fundus import reviews as rv
from fundus import review_sync as rs
from fundus import self_review as sr
from fundus import trash as tr
from test_exhibits import page, png_bytes, reg, write, projects as projects_root  # noqa: F401  (fixture)
from test_reviews import slides, call
from test_review_sync import Fake


# ------------------------------------------------------------------ start
def test_start_reuse_and_scope(store, projects_root):
    s = slides(store, projects_root, 3)
    r = sr.start(store, "contoso", set_ref="main")
    assert r["mode"] == "self" and r["status"] == "open" and r["slides"] == 3
    assert r["people"] == 0 and r["expires_at"] is None and r["gemini"] is None
    assert r["self"]["pos"] is None and r["self"]["counts"] == {"ok": 0, "fix": 0, "cut": 0} and r["self"]["verdicts"] == {}
    again = sr.start(store, "contoso", set_ref="main")
    assert again["id"] == r["id"]
    other = sr.start(store, "contoso", slides=[s[0]["exhibit_id"]])
    assert other["id"] != r["id"] and other["scope"] == "selection"
    with pytest.raises(ValueError, match="Umfang"):
        sr.start(store, "contoso")
    with pytest.raises(ValueError, match="Personen"):
        rv.create(store, "contoso", slides=[s[0]["exhibit_id"]], mode="self", people=["Keller, Anna"])
    with pytest.raises(ValueError, match="Gemini"):
        rv.create(store, "contoso", slides=[s[0]["exhibit_id"]], mode="self", gemini=True)


# ------------------------------------------------------------------ ok verdict
def test_ok_verdict_changes_nothing(store, projects_root):
    s = slides(store, projects_root, 2)
    r = sr.start(store, "contoso", slides=[s[0]["exhibit_id"], s[1]["exhibit_id"]])
    eid = s[0]["exhibit_id"]
    before = rv.slide_status(store, ids=[eid])[eid]
    out = sr.verdict(store, r["id"], 1, "ok")
    assert out["verdict"] == "ok" and out["counts"] == {"ok": 1, "fix": 0, "cut": 0}
    after = rv.slide_status(store, ids=[eid])[eid]
    assert before["stage"] == after["stage"] and before["level"] == after["level"]
    assert store.db.execute("SELECT count(*) FROM item_check").fetchone()[0] == 0
    assert store.db.execute("SELECT count(*) FROM feedback").fetchone()[0] == 0


# ------------------------------------------------------------------ cut and undo
def test_cut_and_undo(store, projects_root):
    s = slides(store, projects_root, 2)
    r = sr.start(store, "contoso", slides=[s[0]["exhibit_id"], s[1]["exhibit_id"]])
    eid = s[0]["exhibit_id"]
    out = sr.verdict(store, r["id"], 1, "cut")
    trash_id = out["trash_id"]
    assert trash_id and out["feedback_id"]
    assert store.db.execute("SELECT project FROM exhibit WHERE id = ?", (eid,)).fetchone()[0] == "_trash"
    rows = store.db.execute("SELECT * FROM feedback WHERE review_id = ? AND target_kind = 'trash'", (r["id"],)).fetchall()
    assert len(rows) == 1 and rows[0]["status"] == "answered" and "gestrichen" in rows[0]["text"]
    assert rows[0]["target_id"] == str(trash_id) and rows[0]["resolved_by"] == "Falk (Selbst-Review)"
    assert rows[0]["version"] == 1
    assert out["feedback_id"] == rows[0]["id"]
    assert tr.listing(store)["entries"] == 1
    # undo: the slide comes back, the point and the verdict are gone
    out2 = sr.undo(store, r["id"], 1)
    assert store.db.execute("SELECT project FROM exhibit WHERE id = ?", (eid,)).fetchone()[0] == "contoso"
    assert store.db.execute("SELECT count(*) FROM feedback WHERE review_id = ? AND target_kind = 'trash'", (r["id"],)).fetchone()[0] == 0
    assert store.db.execute("SELECT count(*) FROM review_self_progress WHERE review_id = ? AND position = 1", (r["id"],)).fetchone()[0] == 0
    assert out2["verdicts"] == {} and out2["counts"] == {"ok": 0, "fix": 0, "cut": 0}
    # undo of a verdict that does not exist is refused
    with pytest.raises(ValueError):
        sr.undo(store, r["id"], 1)


# ------------------------------------------------------------------ no locks
def test_self_review_locks_nothing(store, projects_root):
    s = slides(store, projects_root, 2)
    r = sr.start(store, "contoso", slides=[s[0]["exhibit_id"], s[1]["exhibit_id"]])
    eid = s[0]["exhibit_id"]
    assert locks.review_locks(store, [eid, s[1]["exhibit_id"]]) == {}
    again = reg(store, write(projects_root, "Contoso/exhibits/slide-0", page("Slide 0 – neu"), png=png_bytes(rgb=(200, 1, 1))))
    assert again["status"] == "new_version"


# ------------------------------------------------------------------ set notes
def test_set_note_in_inbox_group(store, projects_root):
    s = slides(store, projects_root, 2)
    r = sr.start(store, "contoso", set_ref="main")
    f = rv.add(store, None, "Satz-Notiz: Titelzeile vor Kapitel 2", source="owner", review_id=r["id"], scope="set")
    assert f["scope"] == "set" and f["exhibit"] is None
    box = rv.inbox(store, review=r["id"], source="owner")
    assert [p["ref"] for p in box["set_notes"]] == [f["ref"]]
    note = box["set_notes"][0]
    assert note["scope"] == "set" and note["review_mode"] == "self" and note["version"] == 0
    assert [x["exhibit"] for x in box["slides"]] == []                  # no slide points in this inbox
    # a slide note still appears in slides, not in set_notes
    rv.add(store, s[0]["exhibit_id"], "Foliennotiz", source="owner", review_id=r["id"])
    box = rv.inbox(store, review=r["id"], source="owner")
    assert [p["ref"] for p in box["set_notes"]] == [f["ref"]]
    assert [x["exhibit"] for x in box["slides"]] == [s[0]["exhibit_id"]]


# ------------------------------------------------------------------ edit / withdraw
def test_edit_and_withdraw_own(store, projects_root):
    s = slides(store, projects_root, 2)
    r = sr.start(store, "contoso", slides=[s[0]["exhibit_id"]])
    f = rv.add(store, s[0]["exhibit_id"], "Farbe prüfen", source="owner", review_id=r["id"])
    shape = {"tool": "pen", "pts": [0.1, 0.2, 0.5, 0.5]}
    out = rv.edit_own(store, f["ref"], "Farbe prüfen – helleres Magenta", shape=shape)
    assert out["text"] == "Farbe prüfen – helleres Magenta" and out["shape"] == shape
    assert out["source"] == "owner" and out["scope"] == "slide"
    store.db.execute("UPDATE feedback SET status = 'in_progress', claimed_by = 'x', claimed_at = datetime('now') WHERE id = ?", (f["id"],))
    store.db.commit()
    with pytest.raises(ValueError, match="Nur eigene"):
        rv.edit_own(store, f["ref"], "neu")
    with pytest.raises(ValueError, match="Nur eigene"):
        rv.withdraw_own(store, f["ref"])
    store.db.execute("UPDATE feedback SET status = 'open', claimed_by = NULL, claimed_at = NULL WHERE id = ?", (f["id"],))
    store.db.commit()
    out = rv.withdraw_own(store, f["ref"])
    assert out["status"] == "withdrawn"
    with pytest.raises(ValueError, match="Nur eigene"):
        rv.withdraw_own(store, f["ref"])
    with pytest.raises(LookupError):
        rv.edit_own(store, "F-99999", "x")


def test_edit_withdraw_reject_foreign_points(store, projects_root):
    s = slides(store, projects_root, 1)
    r = sr.start(store, "contoso", slides=[s[0]["exhibit_id"]])
    rv.add_reviewer(store, "Keller, Anna")
    person = rv.add(store, s[0]["exhibit_id"], "Deutlich halten", source="person", reviewer_ref="Keller, Anna", review_id=r["id"])
    with pytest.raises(ValueError, match="Nur eigene"):
        rv.edit_own(store, person["ref"], "neu")
    with pytest.raises(ValueError, match="Nur eigene"):
        rv.withdraw_own(store, person["ref"])
    ai = rv.add(store, s[0]["exhibit_id"], "Gemini sieht was", source="ai", review_id=r["id"])
    with pytest.raises(ValueError, match="Nur eigene"):
        rv.edit_own(store, ai["ref"], "neu")
    with pytest.raises(ValueError, match="Nur eigene"):
        rv.withdraw_own(store, ai["ref"])


# ------------------------------------------------------------------ inbox filters
def test_inbox_source_filter_and_pseudo_point(store, projects_root):
    s = slides(store, projects_root, 2)
    r = sr.start(store, "contoso", slides=[s[0]["exhibit_id"], s[1]["exhibit_id"]])
    owner = rv.add(store, s[0]["exhibit_id"], "Falk denkt", source="owner", review_id=r["id"])
    ai = rv.add(store, s[1]["exhibit_id"], "Gemini meldet", source="ai", review_id=r["id"])
    sr.verdict(store, r["id"], 2, "fix")                                  # slide 2 without note → pseudo-point
    box = rv.inbox(store, review=r["id"], source="owner")
    pseudo = [i for x in box["slides"] for i in x["items"] if i.get("needs_owner_input")]
    assert len(pseudo) == 1 and pseudo[0]["exhibit"] == s[1]["exhibit_id"]
    assert pseudo[0]["review_mode"] == "self" and pseudo[0]["slide_verdict"] == "fix" and pseudo[0]["source"] == "owner"
    assert pseudo[0]["scope"] == "slide"
    assert all(i["source"] == "owner" for x in box["slides"] for i in x["items"])
    assert all(i["source"] == "owner" for i in box["set_notes"])
    refs = {i["ref"] for x in box["slides"] for i in x["items"] if i["ref"]}
    assert refs == {owner["ref"]}
    assert sum(1 for x in box["slides"] for i in x["items"] if i["ref"] is None) == 1   # the pseudo-point only
    box_all = rv.inbox(store, review=r["id"])
    assert any(i["source"] == "ai" for x in box_all["slides"] for i in x["items"])
    # a fix with a note does not get a pseudo-point; a note on the slide already shows the slide
    rv.add(store, s[1]["exhibit_id"], "Gemini meldet", source="owner", review_id=r["id"])
    box = rv.inbox(store, review=r["id"], source="owner")
    assert not any(i.get("needs_owner_input") for x in box["slides"] for i in x["items"])


# ------------------------------------------------------------------ overlay
def test_overlay_render_and_cache(store, projects_root):
    s = slides(store, projects_root, 1)
    f = rv.add(store, s[0]["exhibit_id"], "Skizze", source="owner", shape={"tool": "rect", "x": 0.1, "y": 0.1, "w": 0.3, "h": 0.2})
    p1 = ov.render(store, f["id"])
    assert p1 is not None and p1.exists() and p1.suffix == ".png"
    p2 = ov.render(store, f["id"])
    assert p1 == p2 and p2.exists()
    # render of a nonexistent point raises
    with pytest.raises(LookupError):
        ov.render(store, 999999)
    box = rv.inbox(store, exhibit=s[0]["exhibit_id"])
    item = box["slides"][0]["items"][0]
    assert item["overlay_path"] == str(p1) and item["overlay_png"].endswith(f"/api/feedback/{f['id']}/overlay.png")
    assert item["overlay_png"].startswith("http")
    # every shape type renders, legacy pen (pts) included
    eid = s[0]["exhibit_id"]
    for sh in ({"tool": "ellipse", "x": 0.2, "y": 0.2, "w": 0.3, "h": 0.2},
               {"tool": "arrow", "x1": 0.1, "y1": 0.8, "x2": 0.5, "y2": 0.4},
               {"tool": "pen", "strokes": [[0.1, 0.3, 0.2, 0.4, 0.5, 0.3], [0.6, 0.2, 0.7, 0.5]]},
               {"tool": "text", "x": 0.5, "y": 0.5}):
        f_s = rv.add(store, eid, "Form", source="owner", shape=sh)
        p_s = ov.render(store, f_s["id"])
        assert p_s is not None and p_s.exists() and p_s.stat().st_size > 0
    f2 = rv.add(store, s[0]["exhibit_id"], "Ohne Form", source="owner")
    box = rv.inbox(store, exhibit=s[0]["exhibit_id"])
    item2 = [i for x in box["slides"] for i in x["items"] if i["id"] == f2["id"]][0]
    assert "overlay_path" not in item2 and "overlay_png" not in item2
    with pytest.raises(LookupError):
        ov.render(store, 999999)


# ------------------------------------------------------------------ review_sync
def test_sync_skips_self_review(store, projects_root):
    s = slides(store, projects_root, 2)
    r = sr.start(store, "contoso", slides=[s[0]["exhibit_id"], s[1]["exhibit_id"]])
    fc = Fake()
    out = rs.cycle(store, fc)
    assert not out["published"] and out["errors"] == []
    assert fc.docs == {}


# ------------------------------------------------------------------ overview
def test_overview_rows(store, projects_root):
    s = slides(store, projects_root, 3)
    r = sr.start(store, "contoso", slides=[s[0]["exhibit_id"], s[1]["exhibit_id"], s[2]["exhibit_id"]])
    sr.verdict(store, r["id"], 1, "ok")
    sr.verdict(store, r["id"], 2, "fix")
    rv.add(store, s[2]["exhibit_id"], "Sprungbereit", source="owner", review_id=r["id"])
    sr.verdict(store, r["id"], 3, "fix")
    out = sr.overview(store, r["id"])
    assert out["counts"]["folien"] == 3
    assert out["counts"]["ok"] == 1 and out["counts"]["fix"] == 2 and out["counts"]["fix_without_note"] == 1
    assert out["counts"]["notes"] == 1 and out["counts"]["not_reviewed"] == 0
    rows = {row["position"]: row for row in out["rows"]}
    assert rows[1]["verdict"] == "ok" and rows[1]["needs_owner_input"] is False
    assert rows[2]["verdict"] == "fix" and rows[2]["needs_owner_input"] is True and rows[2]["status"] == "wartet auf dich"
    assert rows[3]["verdict"] == "fix" and rows[3]["notes"] == 1 and rows[3]["first_note"] == "Sprungbereit"


# ------------------------------------------------------------------ API
def test_api_routes(store, projects_root, monkeypatch):
    from fundus import mcp_server as m
    doc = None
    monkeypatch.setattr(m, "_check_links_later", lambda rid: None)
    m.configure(store.path)
    try:
        s = slides(store, projects_root, 2)
        # self start (twice: the second call returns the same review)
        code, d = call(m, m.reviews_api, "POST", "/api/reviews",
                       {"mode": "self", "project": "contoso", "slides": [s[0]["exhibit_id"], s[1]["exhibit_id"]]})
        assert code == 200 and d["mode"] == "self" and d["self"]["counts"] == {"ok": 0, "fix": 0, "cut": 0}
        rid = d["id"]
        code, d2 = call(m, m.reviews_api, "POST", "/api/reviews",
                        {"mode": "self", "project": "contoso", "slides": [s[0]["exhibit_id"], s[1]["exhibit_id"]]})
        assert d2["id"] == rid
        # no scope → German error
        code, d = call(m, m.reviews_api, "POST", "/api/reviews", {"mode": "self", "project": "contoso"})
        assert code == 400 and "Umfang" in d["error"]
        # show
        code, d = call(m, m.reviews_api, "GET", f"/api/reviews/{rid}", path_params={"rid": rid})
        assert code == 200 and d["self"]["pos"] is None
        # self_pos
        code, d = call(m, m.reviews_api, "POST", f"/api/reviews/{rid}", {"action": "self_pos", "position": 2},
                       path_params={"rid": rid})
        assert code == 200 and d["pos"] == 2
        # overview before verdicts
        code, d = call(m, m.review_overview_api, "GET", f"/api/reviews/{rid}/overview", path_params={"rid": rid})
        assert code == 200 and d["counts"]["folien"] == 2 and len(d["rows"]) == 2 and d["counts"]["not_reviewed"] == 2
        # ok verdict
        code, d = call(m, m.reviews_api, "POST", f"/api/reviews/{rid}", {"action": "self_verdict", "position": 1, "verdict": "ok"},
                       path_params={"rid": rid})
        assert code == 200 and d["counts"]["ok"] == 1
        # cut verdict via API: the slide goes to the trash
        code, d = call(m, m.reviews_api, "POST", f"/api/reviews/{rid}",
                       {"action": "self_verdict", "position": 2, "verdict": "cut"}, path_params={"rid": rid})
        assert code == 200 and d["trash_id"] and d["feedback_id"]
        gestrichen_fid = d["feedback_id"]
        assert store.db.execute("SELECT project FROM exhibit WHERE id = ?", (s[1]["exhibit_id"],)).fetchone()[0] == "_trash"
        # edit on the answered gestrichen point is rejected (German text)
        code, d = call(m, m.feedback_api, "POST", "/api/feedback", {"id": gestrichen_fid, "action": "edit", "text": "neu"})
        assert code == 400 and "Nur eigene" in d["error"]
        code, d = call(m, m.feedback_api, "POST", "/api/feedback", {"id": gestrichen_fid, "action": "withdraw"})
        assert code == 400 and "Nur eigene" in d["error"]
        # undo restores the slide
        code, d = call(m, m.reviews_api, "POST", f"/api/reviews/{rid}", {"action": "self_undo", "position": 2},
                       path_params={"rid": rid})
        assert code == 200
        assert store.db.execute("SELECT project FROM exhibit WHERE id = ?", (s[1]["exhibit_id"],)).fetchone()[0] == "contoso"
        # overview afterwards: 1 ok, 1 not reviewed
        code, d = call(m, m.review_overview_api, "GET", f"/api/reviews/{rid}/overview", path_params={"rid": rid})
        assert d["counts"]["ok"] == 1 and d["counts"]["not_reviewed"] == 1
        # set note via API
        code, d = call(m, m.feedback_api, "POST", "/api/feedback", {"review": rid, "scope": "set", "text": "Satz-Notiz"})
        assert code == 200 and d["scope"] == "set" and d["exhibit"] is None
        code, d = call(m, m.feedback_api, "GET", "/api/feedback",
                       query=f"review={rid}&source=owner".encode())
        assert code == 200 and d["set_notes"][0]["scope"] == "set" and d["set_notes"][0]["review_mode"] == "self"
        code, d = call(m, m.feedback_api, "GET", "/api/feedback",
                       query=f"review={rid}&source=person".encode())
        assert code == 200 and d["items"] == 0
        # owner point on a slide + edit + overlay
        code, d = call(m, m.feedback_api, "POST", "/api/feedback",
                       {"exhibit": s[0]["exhibit_id"], "text": "Hinweis", "review": rid})
        assert code == 200 and d["scope"] == "slide"
        fid = d["id"]
        code, d = call(m, m.feedback_api, "POST", "/api/feedback",
                       {"id": fid, "action": "edit", "text": "Hinweis 2",
                        "shape": {"tool": "ellipse", "x": 0.1, "y": 0.1, "w": 0.2, "h": 0.1}})
        assert code == 200 and d["text"] == "Hinweis 2" and d["shape"]["tool"] == "ellipse"
        code, d = call(m, m.feedback_api, "POST", "/api/feedback", {"id": fid, "action": "withdraw"})
        assert code == 200 and d["status"] == "withdrawn"
        # the overlay route (image/png, 200) and 404 without a shape
        from starlette.requests import Request
        scope = {"type": "http", "method": "GET", "path": f"/api/feedback/{fid}/overlay.png",
                 "path_params": {"fid": fid}, "query_string": b"",
                 "headers": [(b"host", b"127.0.0.1:8010")]}
        r = asyncio.run(m.feedback_overlay_api(Request(scope)))
        assert r.status_code == 200 and r.media_type == "image/png"
        scope2 = {**scope, "path": "/api/feedback/0/overlay.png", "path_params": {"fid": 0}}
        r = asyncio.run(m.feedback_overlay_api(Request(scope2)))
        assert r.status_code == 404
        # close
        code, d = call(m, m.reviews_api, "POST", f"/api/reviews/{rid}", {"action": "close"},
                       path_params={"rid": rid})
        assert code == 200 and d["status"] == "closed"
    finally:
        m.configure(m.DEFAULT_DB)


def test_cli_review_self(store, projects_root, capsys):
    from fundus import cli
    s = slides(store, projects_root, 2)
    db = ["--db", str(store.path), "review", "self"]
    assert cli.main(db + ["start", "contoso", "--set", "main"]) == 0
    r = json.loads(capsys.readouterr().out)
    assert r["mode"] == "self"
    assert cli.main(db + ["show", str(r["id"])]) == 0
    st = json.loads(capsys.readouterr().out)
    assert st["counts"] == {"ok": 0, "fix": 0, "cut": 0}
    assert cli.main(db + ["overview", str(r["id"])]) == 0
    ov_out = json.loads(capsys.readouterr().out)
    assert ov_out["counts"]["folien"] == 2
    assert cli.main(db + ["start"]) == 1                                 # no scope → error, not a crash


# ------------------------------------------------------------------ portal fields (WP-3)
def test_portal_fields_for_self_review(store, projects_root):
    s = slides(store, projects_root, 3)
    r = sr.start(store, "contoso", slides=[x["exhibit_id"] for x in s])
    assert r["scope_label"] == "3 markierte Folien"
    sr.verdict(store, r["id"], 1, "ok")
    sr.verdict(store, r["id"], 2, "cut")
    note = rv.add(store, s[2]["exhibit_id"], "Quelle fehlt", source="owner", review_id=r["id"])
    gone = rv.add(store, s[2]["exhibit_id"], "doch nicht", source="owner", review_id=r["id"])
    rv.withdraw_own(store, gone["ref"])
    setn = rv.add(store, None, "Kapitel 2 kürzen", source="owner", review_id=r["id"], scope="set")
    # list entry: mode self with the short state (done, notes without trash point and withdrawn, last_at)
    brief = next(x for x in rv.list_reviews(store, project="contoso") if x["id"] == r["id"])
    assert brief["mode"] == "self" and brief["scope_label"] == "3 markierte Folien"
    assert brief["self"]["done"] == 2 and brief["self"]["notes"] == 2 and brief["self"]["last_at"]
    # detail: the trashed slide is marked, current preview fields are there
    full = rv.get(store, r["id"])
    by_pos = {x["position"]: x for x in full["slides_list"]}
    assert by_pos[2]["trashed"] is True and by_pos[1]["trashed"] is False
    assert "current_png" in by_pos[1] and "current_preview" in by_pos[1]
    # overview: counts ignore the trash point and the withdrawn note; header fields for the portal
    out = sr.overview(store, r["id"])
    assert out["counts"]["notes"] == 1 and out["project"] == "contoso" and out["status"] == "open"
    assert out["scope_label"] == "3 markierte Folien" and out["created_at"]
    rows = {row["position"]: row for row in out["rows"]}
    assert rows[2]["verdict"] == "cut" and rows[2]["notes"] == 0 and rows[2]["done_at"]
    assert rows[3]["first_note"] == "Quelle fehlt"
    # inbox: set notes carry project and scope label, slide points their position in the review
    box = rv.inbox(store, review=r["id"], source="owner", status="all")
    assert box["set_notes"][0]["ref"] == setn["ref"] and box["set_notes"][0]["project"] == "contoso"
    assert box["set_notes"][0]["scope_label"] == "3 markierte Folien"
    item = next(i for x in box["slides"] for i in x["items"] if i["ref"] == note["ref"])
    assert item["position"] == 3
    # deck/set label
    r2 = sr.start(store, "contoso", set_ref="main")
    assert r2["scope_label"]


def test_start_continues_after_cut(store, projects_root):
    s = slides(store, projects_root, 3)
    r = sr.start(store, "contoso", set_ref="main")
    gone = next(x["id"] for x in r["slides_list"] if x["position"] == 1)
    sr.verdict(store, r["id"], 1, "cut")                       # that slide leaves the set (trash)
    assert sr.start(store, "contoso", set_ref="main")["id"] == r["id"]
    ids = [x["exhibit_id"] for x in s if x["exhibit_id"] != gone]
    sel = sr.start(store, "contoso", slides=ids)
    pos = next(x["position"] for x in sel["slides_list"] if x["id"] == ids[1])
    sr.verdict(store, sel["id"], pos, "cut")
    assert sr.start(store, "contoso", slides=ids[:1])["id"] == sel["id"]      # the gallery no longer shows the cut one
    sr.undo(store, sel["id"], pos)
    assert sr.start(store, "contoso", slides=ids[:1])["id"] != sel["id"]      # a different selection is a new review


# ------------------------------------------------------------------ UX-CONCEPT §7.3 (WP-5)
def test_ok_verdict_keeps_stage_and_confidence_of_reviewed_slide(store, projects_root):
    """'Passt' on a slide that already carries a stage (eingearbeitet, bestätigt) changes neither review_stage nor
    confidence – slide_status, the search fields and the item_check table stay exactly as they were."""
    from fundus import exhibits as ex
    from test_reviews import evidence
    doc, _obs = evidence(store)
    s = slides(store, projects_root, 2, refs=f"document:{doc}")
    e0 = s[0]["exhibit_id"]
    f = rv.add(store, e0, "Zahl prüfen", source="ai")
    reg(store, write(projects_root, "Contoso/exhibits/slide-0", page("Slide 0 korrigiert").replace(
        "<head>", f'<head><meta name="fundus-refs" content="document:{doc}">', 1), png=png_bytes(rgb=(7, 7, 7))))
    rv.resolve(store, [f["ref"]], "incorporated", "Zahl korrigiert")
    assert rv.slide_status(store, ids=[e0])[e0]["level"] == 2

    def snapshot():
        row = store.db.execute("SELECT * FROM exhibit WHERE id = ?", (e0,)).fetchone()
        hit = ex.summary_fields(store, row)
        checks = store.db.execute("SELECT count(*) FROM item_check").fetchone()[0]
        return rv.slide_status(store, ids=[e0])[e0], hit["review_stage"], hit["confidence"], checks

    for stage_setup in ("incorporated", "confirmed"):
        if stage_setup == "confirmed":
            rv.add_reviewer(store, "Keller, Anna")
            rv.add(store, e0, "", source="person", reviewer_ref="Keller, Anna", kind="check", target=("document", doc), verdict="ok")
        before = snapshot()
        assert before[0]["stage"] == stage_setup
        r = sr.start(store, "contoso", slides=[e0])
        out = sr.verdict(store, r["id"], 1, "ok")
        assert out["verdict"] == "ok"
        assert snapshot() == before                                # stage, level, search fields and checks unchanged
        sr.undo(store, r["id"], 1)                                 # undoing an ok verdict changes nothing either
        assert snapshot() == before


def test_owner_points_never_create_item_checks(store, projects_root):
    """A point with source='owner' – also a check with a target, also when resolved – never becomes an item_check
    (Falk's own judgement is not an independent check); the same check from a person does."""
    from test_reviews import evidence
    doc, obs = evidence(store)
    s = slides(store, projects_root, 1, refs=f"document:{doc}")
    e0 = s[0]["exhibit_id"]
    r = sr.start(store, "contoso", slides=[e0])
    n0 = store.db.execute("SELECT count(*) FROM item_check").fetchone()[0]
    stage0 = rv.verification(store, "document", doc)["stage"]
    for verdict in ("ok", "doubt", "wrong"):
        out = rv.add(store, e0, f"Quelle {verdict}", source="owner", review_id=r["id"], kind="check",
                     target=("document", doc), verdict=verdict)
        assert "verification" not in out
    note = rv.add(store, e0, "Zahl stimmt", source="owner", review_id=r["id"], kind="check",
                  target=("observation", obs), verdict="doubt")
    rv.resolve(store, [note["ref"]], "answered", "geprüft")
    sr.verdict(store, r["id"], 1, "fix")
    assert store.db.execute("SELECT count(*) FROM item_check").fetchone()[0] == n0
    assert rv.verification(store, "document", doc)["stage"] == stage0
    assert all(row[0] == "owner" for row in store.db.execute("SELECT source FROM feedback WHERE review_id = ?", (r["id"],)))
    # the control: a person's check is recorded
    rv.add_reviewer(store, "Keller, Anna")
    rv.add(store, e0, "", source="person", reviewer_ref="Keller, Anna", kind="check", target=("document", doc), verdict="ok")
    assert store.db.execute("SELECT count(*) FROM item_check").fetchone()[0] == n0 + 1


def test_self_review_locks_nothing_during_verdicts_and_notes(store, projects_root):
    """Neither starting, verdicts, notes nor closing freeze a slide: a session can render new versions throughout."""
    s = slides(store, projects_root, 3)
    ids = [x["exhibit_id"] for x in s]
    r = sr.start(store, "contoso", set_ref="main")
    sr.verdict(store, r["id"], 1, "ok")
    sr.verdict(store, r["id"], 2, "fix")
    rv.add(store, ids[1], "Titel kürzen", source="owner", review_id=r["id"], shape={"tool": "rect", "x": 0.1, "y": 0.1, "w": 0.2, "h": 0.2})
    rv.add(store, None, "Kapitel tauschen", source="owner", review_id=r["id"], scope="set")
    assert locks.review_locks(store, ids) == {}
    for i in range(3):
        again = reg(store, write(projects_root, f"Contoso/exhibits/slide-{i}", page(f"Slide {i} – v2"), png=png_bytes(rgb=(90, 9 * i, 1))))
        assert again["status"] == "new_version", again
    # the self-review follows: current version moved on, verdicts stay
    full = rv.get(store, r["id"])
    assert all(x["current"] == 2 for x in full["slides_list"])
    assert sr.overview(store, r["id"])["counts"]["ok"] == 1


def test_cut_undo_removes_point_and_restores_everywhere(store, projects_root):
    """Streichen puts the slide in the trash (out of the set and the gallery listing), Rückgängig restores it to its
    set and removes the 'gestrichen' point from the inbox, so no session sees it any more."""
    s = slides(store, projects_root, 2)
    eid = s[1]["exhibit_id"]
    r = sr.start(store, "contoso", set_ref="main")
    pos = next(x["position"] for x in r["slides_list"] if x["id"] == eid)
    out = sr.verdict(store, r["id"], pos, "cut")
    box = rv.inbox(store, review=r["id"], status="all")
    refs = [i["ref"] for x in box["slides"] for i in x["items"]]
    assert f"F-{out['feedback_id']}" in refs                      # the 'gestrichen' point is in the inbox
    assert tr.listing(store)["entries"] == 1
    sr.undo(store, r["id"], pos)
    assert tr.listing(store)["entries"] == 0
    assert store.db.execute("SELECT project FROM exhibit WHERE id = ?", (eid,)).fetchone()[0] == "contoso"
    box = rv.inbox(store, review=r["id"], status="all")
    assert not any(i.get("target", {}).get("kind") == "trash" or "gestrichen" in (i.get("text") or "")
                   for x in box["slides"] for i in x["items"])
    assert store.db.execute("SELECT count(*) FROM feedback WHERE id = ?", (out["feedback_id"],)).fetchone()[0] == 0
    # the slide is back in the review's list as a normal slide
    by_id = {x["id"]: x for x in rv.get(store, r["id"])["slides_list"]}
    assert by_id[eid]["trashed"] is False


def test_edit_withdraw_rejected_in_progress_and_foreign_via_api(store, projects_root, monkeypatch):
    """The same rule through the portal API: edit/withdraw answer 400 for a point in progress and for a person's or
    Gemini's point, and change nothing."""
    from fundus import mcp_server as m
    monkeypatch.setattr(m, "_check_links_later", lambda rid: None)
    m.configure(store.path)
    try:
        s = slides(store, projects_root, 1)
        e0 = s[0]["exhibit_id"]
        r = sr.start(store, "contoso", slides=[e0])
        own = rv.add(store, e0, "Farbe", source="owner", review_id=r["id"])
        store.db.execute("UPDATE feedback SET status = 'in_progress', claimed_by = 'x', claimed_at = datetime('now') WHERE id = ?", (own["id"],))
        store.db.commit()
        rv.add_reviewer(store, "Keller, Anna")
        person = rv.add(store, e0, "Person", source="person", reviewer_ref="Keller, Anna", review_id=r["id"])
        ai = rv.add(store, e0, "Gemini", source="ai", review_id=r["id"])
        for f in (own, person, ai):
            before = tuple(store.db.execute("SELECT text, status FROM feedback WHERE id = ?", (f["id"],)).fetchone())
            code, d = call(m, m.feedback_api, "POST", "/api/feedback", {"id": f["id"], "action": "edit", "text": "neu"})
            assert code == 400 and "Nur eigene" in d["error"]
            code, d = call(m, m.feedback_api, "POST", "/api/feedback", {"id": f["id"], "action": "withdraw"})
            assert code == 400 and "Nur eigene" in d["error"]
            assert tuple(store.db.execute("SELECT text, status FROM feedback WHERE id = ?", (f["id"],)).fetchone()) == before
    finally:
        m.configure(m.DEFAULT_DB)
