"""Logging for Fundus (v0.3.1 WP-2): one setup per process instead of silent ``except Exception: pass``.

Modules get their logger with ``log = fundus.log.get(__name__)`` and call ``log.info`` / ``log.warning(..., exc_info=True)``
where an error used to vanish. Records of WARNING and above are kept as dicts in :data:`RECENT` (last 200, thread-safe)
and served by ``GET /api/admin/logs`` to the portal (Verwaltung › System).

Never log secrets: no API keys, tokens, passwords, request bodies of /api/admin/settings, Authorization headers.
"""
from __future__ import annotations

import collections
import logging
import logging.handlers
import threading
import time
import traceback
from pathlib import Path

RECENT = collections.deque(maxlen=200)          # recent WARNING+ records as dicts, for /api/admin/logs

_lock = threading.RLock()                       # guards RECENT and the one-time setup
_configured = False

ROOT = "fundus"                                 # the root of the Fundus log tree: children like "fundus.photos" inherit
FORMAT = "%(asctime)s %(levelname)s %(name)s: %(message)s"


class _RecentHandler(logging.Handler):
    """Appends {ts, level, logger, message, exc} of every record >= WARNING to RECENT (last line of the traceback)."""

    def emit(self, record: logging.LogRecord) -> None:
        if record.levelno < logging.WARNING:
            return
        try:
            exc = None
            if record.exc_info and record.exc_info[0] is not None:
                lines = traceback.format_exception(*record.exc_info)
                exc = lines[-1].strip() if lines else None
            item = {"ts": time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(record.created)),
                    "level": record.levelname, "logger": record.name, "message": record.getMessage(), "exc": exc}
            with _lock:
                RECENT.append(item)
        except Exception:      # noqa: BLE001 – logging must never break the caller
            pass


def setup(service: str = "fundus", level: str | None = None, logfile: Path | None = None) -> None:
    """Set up logging once per process (the second call does nothing): the root logger "fundus" (the ``service`` name
    is kept for the caller's identity), level from the argument, else config ``log_level`` / $FUNDUS_LOG_LEVEL / "INFO";
    handler 1: StreamHandler(stderr) – journald shows it. Handler 2: RotatingFileHandler (5 MB, 3 backups) when a
    logfile is given (server: <data dir>/logs/fundus.log; the folder is created). Handler 3: the RECENT ring."""
    global _configured
    with _lock:
        if _configured:
            return
        _configured = True
    from fundus import config
    if level is None:
        level = str(config.get("log_level", "FUNDUS_LOG_LEVEL", "INFO"))
    root = logging.getLogger(ROOT)
    root.setLevel(getLevelNumber(level))
    root.propagate = False                       # the Fundus tree has its own handlers; uvicorn/pytest roots stay clean
    fmt = logging.Formatter(FORMAT)
    err = logging.StreamHandler()                # stderr
    err.setFormatter(fmt)
    root.addHandler(err)
    if logfile is not None:
        logfile = Path(logfile)
        logfile.parent.mkdir(parents=True, exist_ok=True)
        fh = logging.handlers.RotatingFileHandler(logfile, maxBytes=5_000_000, backupCount=3, encoding="utf-8")
        fh.setFormatter(fmt)
        root.addHandler(fh)
    root.addHandler(_RecentHandler())


def get(name: str) -> logging.Logger:
    """The logger of a module: ``log = fundus.log.get(__name__)``."""
    return logging.getLogger(name)


def recent(limit: int = 100, level: str = "WARNING") -> list[dict]:
    """The recent records from ``level`` up (RECENT only holds WARNING+), newest first."""
    threshold = getLevelNumber(level)
    with _lock:
        return [r for r in reversed(RECENT) if getLevelNumber(r["level"]) >= threshold][:max(0, int(limit))]


def getLevelNumber(level) -> int:
    """Level name ("WARNING") or number to a number; anything unknown counts as WARNING."""
    if isinstance(level, bool):
        return logging.WARNING
    if isinstance(level, int):
        return level
    try:
        n = logging.getLevelName(str(level).upper())
    except Exception:      # noqa: BLE001
        return logging.WARNING
    return n if isinstance(n, int) else logging.WARNING