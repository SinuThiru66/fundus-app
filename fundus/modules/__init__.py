"""Fundus modules (0.3.1 WP-3): the optional areas – research, media, cloud, app (0.3.7) – with one registry.

An installation registers only the MCP tools and REST routes of the modules it uses: `fundus/admin.py` (portal) and
`fundus/mcp_server.py` (server) decide per module from the settings `module_research` / `module_media` / `module_cloud`
('auto' | 'on' | 'off'). The module files themselves live in `fundus/modules/research.py`, `media.py` and `cloud.py`
and use the helpers of `fundus.mcp_server` (no duplicated plumbing)."""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable


@dataclass(frozen=True)
class Route:
    path: str
    methods: tuple[str, ...]
    handler: Callable
    name: str


@dataclass(frozen=True)
class Module:
    name: str                    # 'research' | 'media' | 'cloud' | 'app'
    label: str                   # German, e.g. 'Forschung'
    tools: Callable[[], list]    # returns the MCP tool functions (lazy, avoids import cycles)
    routes: Callable[[], list[Route]]
    auto: Callable[[object], bool]   # given a Store: is the module in use ('auto' mode)
    on_start: Callable[[], None] | None = None   # background starters (e.g. cloud poller), called by the server


def all_modules() -> list[Module]:
    # importing fundus.mcp_server first guarantees it loads completely (its tail binds the moved tools); the module
    # files import it back at their first line, which is safe once it is fully in sys.modules.
    from fundus import mcp_server  # noqa: F401
    from fundus.modules import research, media, cloud, app
    return [research.MODULE, media.MODULE, cloud.MODULE, app.MODULE]


def mode(name) -> str:
    """'auto' | 'on' | 'off' from the settings (module_<name>; default 'auto')."""
    from fundus import config
    return str(config.get(f"module_{name}") or "auto")


def enabled(store) -> dict[str, bool]:
    """Per module: on → True, off → False, auto → module.auto(store) (the portal's sidebar decision, as 0.3)."""
    out = {}
    for mod in all_modules():
        m = mode(mod.name)
        out[mod.name] = True if m == "on" else False if m == "off" else bool(mod.auto(store))
    return out


def enabled_modules(store) -> list[Module]:
    en = enabled(store)
    return [mod for mod in all_modules() if en.get(mod.name)]