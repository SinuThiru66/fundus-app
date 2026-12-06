"""fundus/log.py (v0.3.1 WP-2): idempotent setup without duplicate handlers, the RECENT ring of WARNING+ records
(with the last traceback line), GET /api/admin/logs, and one replaced silent except that now logs (fundus.today)."""
import logging
import time

from fundus import log as flog


def _tag(name: str) -> str:
    return f"{name}-{time.time_ns()}"


def test_setup_twice_does_not_duplicate_handlers():
    root = logging.getLogger("fundus")
    flog.setup("fundus-test")
    n = len(root.handlers)
    flog.setup("fundus-test-2", level="WARNING")        # idempotent: the second call does nothing
    assert len(root.handlers) == n
    assert any(isinstance(h, flog._RecentHandler) for h in root.handlers)


def test_warning_of_a_module_logger_appears_in_recent():
    flog.setup("fundus-test")
    logging.getLogger("fundus").setLevel(logging.WARNING)   # independent of who set up first (the CLI uses WARNING)
    tag = _tag("boom")
    flog.get("fundus.x").warning(tag)
    items = flog.recent(level="WARNING")
    assert items[0]["message"] == tag                    # newest first
    assert items[0]["logger"] == "fundus.x" and items[0]["level"] == "WARNING"
    assert set(items[0]) == {"ts", "level", "logger", "message", "exc"}


def test_exc_info_keeps_the_last_traceback_line():
    flog.setup("fundus-test")
    logging.getLogger("fundus").setLevel(logging.WARNING)
    msg = _tag("wrapped")
    try:
        raise ValueError("deep failure 42")
    except ValueError:
        flog.get("fundus.x").warning(msg, exc_info=True)
    top = flog.recent(limit=1)[0]
    assert top["message"] == msg
    assert top["exc"] and top["exc"].endswith("ValueError: deep failure 42")


def test_logs_api_returns_items(store):
    from fundus import mcp_server as m
    from test_reviews import call
    m.configure(store.path)
    flog.setup("fundus-mcp")
    tag = _tag("api-warning")
    flog.get("fundus.mcp_server").warning(tag)          # logging a message is fine – no secret is logged by the route
    code, d = call(m, m.admin_api, path="/api/admin/logs", query=b"limit=10&level=WARNING", path_params={"sub": "logs"})
    assert code == 200 and isinstance(d["items"], list)
    assert any(i["message"] == tag for i in d["items"])
    assert all(set(i) == {"ts", "level", "logger", "message", "exc"} for i in d["items"])
    code, d = call(m, m.admin_api, path="/api/admin/logs", query=b"limit=3", path_params={"sub": "logs"})
    assert code == 200 and len(d["items"]) <= 3


def test_today_logs_the_failure_it_used_to_swallows(store, monkeypatch):
    from fundus import query, today
    flog.setup("fundus-test")
    records = []

    class _Collect(logging.Handler):
        def emit(self, record):
            records.append(record)

    handler = _Collect(level=logging.DEBUG)
    lg = logging.getLogger("fundus.today")
    old_level = lg.level
    lg.addHandler(handler)
    lg.setLevel(logging.DEBUG)

    def boom(*a, **k):
        raise RuntimeError("update targets down")

    monkeypatch.setattr(query, "update_targets", boom)
    try:
        out = today.attention(store)
    finally:
        lg.removeHandler(handler)
        lg.setLevel(old_level)
    assert isinstance(out, dict)                        # the page still renders without the optional part
    debugs = [r for r in records if r.levelno == logging.DEBUG and "update targets" in r.getMessage()]
    assert debugs and debugs[0].exc_info and debugs[0].exc_info[0] is RuntimeError