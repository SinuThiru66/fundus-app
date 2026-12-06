"""Gap tests: review_loop – the start/stop state machine without Gemini (no generate, no tick)."""
import pytest

from fundus import review_loop as rl
from test_gemini import build
from test_exhibits import projects as projects_root  # noqa: F401  (fixture)


def test_start_status_stop_and_restart(store, projects_root):
    doc, obs, s = build(store, projects_root)
    a = s[0]["exhibit_id"]
    lp = rl.start(store, "acme-dealerships", slides=[str(a)], iterations=3)
    assert lp["state"] == "queued" and lp["max_rounds"] == 3
    st = rl.status(store, lp["loop"])
    assert st["state"] == "queued" and st["round"] == 0 and st["slides"] == 1
    st = rl.stop(store, lp["loop"])
    assert st["state"] == "stopped"
    st = rl.stop(store, lp["loop"])                              # idempotent
    assert st["state"] == "stopped"
    assert rl.list_loops(store, "acme-dealerships")[0]["state"] == "stopped"
    # the project is free again: a new loop can start
    lp2 = rl.start(store, "acme-dealerships", slides=[str(a)], iterations=2)
    assert lp2["state"] == "queued" and lp2["max_rounds"] == 2
    rl.stop(store, lp2["loop"])


def test_start_refuses_a_bad_scope(store, projects_root):
    doc, obs, s = build(store, projects_root)
    with pytest.raises(LookupError):
        rl.start(store, "acme-dealerships", slides=["999999"])
    with pytest.raises(ValueError):
        rl.start(store, "acme-dealerships")                    # no scope at all
    with pytest.raises(ValueError):
        rl.start(store, "acme-dealerships", slides=[str(s[0]["exhibit_id"])], iterations=0)
    with pytest.raises(ValueError):
        rl.start(store, "acme-dealerships", slides=[str(s[0]["exhibit_id"])], iterations=9)


def test_status_and_stop_for_unknown_loop(store, projects_root):
    with pytest.raises(LookupError):
        rl.status(store, 999999)
    with pytest.raises(LookupError):
        rl.stop(store, 999999)
