"""Choosing a model by the kind of question. Optional: off until the user turns it on.

Rules that never bend: a model picked by hand wins; a request never moves to a network farther from
the user's computer than the one they chose, unless they allowed that connection."""

import re
from dataclasses import dataclass, field

from .data import load
from .network import farther
from .registry import Connection
from .model import ModelInfo

_DATA = load("routing")
CATEGORIES: tuple[str, ...] = tuple(_DATA["categories"])
_RULES = [(rule[0], re.compile(rule[1], 0 if "case" in rule[2:] else re.I)) for rule in _DATA["rules"]]
SAMPLE = 4000  # characters looked at


def classify(text: str, *, documents: bool = False, hint: str | None = None) -> tuple[str, str]:
    """The category of a question and how it was found: hint (the application knows), rule or default."""
    if hint in CATEGORIES:
        return hint, "hint"
    if documents:
        return "documents", "rule"
    found = next((category for category, pattern in _RULES if pattern.search(text[:SAMPLE])), None)
    return (found, "rule") if found else ("quick", "default")


@dataclass
class Decision:
    connection: Connection
    model: str
    category: str
    reason: str  # manual, off, no-route, routed, needs-consent, not-capable
    wanted: str | None = None  # the connection a route pointed to, when it was not used


@dataclass
class Routes:
    """`table` maps a category to {"connection": id, "model": name}."""

    enabled: bool = False
    table: dict[str, dict] = field(default_factory=dict)
    # Connections on the internet that routing and fallback may use. The user adds them one by one.
    allowed: set[str] = field(default_factory=set)


def _may_go(current: Connection, target: Connection, allowed: set[str]) -> bool:
    return target.id == current.id or not farther(target.network, current.network) or target.id in allowed


def capable(info: ModelInfo | None, *, images: bool = False, tools: bool = False, tokens: int = 0) -> bool:
    """False only when the server says the model cannot do it. Unknown is not a refusal."""
    if info is None:
        return True
    return not ((images and info.images is False) or (tools and info.tools is False) or (tokens and info.window and tokens > info.window))


def route(
    text: str,
    current: Connection,
    connections: dict[str, Connection],
    routes: Routes,
    *,
    manual: bool = False,
    hint: str | None = None,
    images: bool = False,
    documents: bool = False,
    tools: bool = False,
    tokens: int = 0,
    models: dict[tuple[str, str], ModelInfo] | None = None,
) -> Decision:
    category, _ = classify(text, documents=documents, hint=hint)
    stay = lambda reason, wanted=None: Decision(current, current.model, category, reason, wanted)  # noqa: E731
    if manual:
        return stay("manual")
    if not routes.enabled:
        return stay("off")
    entry = routes.table.get(category) or {}
    target = connections.get(entry.get("connection") or current.id)
    model = entry.get("model") or (target.model if target else "")
    if not entry or target is None or not model:
        return stay("no-route")
    if not _may_go(current, target, routes.allowed):
        return stay("needs-consent", target.id)
    if not capable((models or {}).get((target.id, model)), images=images, tools=tools, tokens=tokens):
        return stay("not-capable", target.id)
    return Decision(target, model, category, "routed")


FALLBACK_CODES = frozenset({"unreachable", "timeout", "server", "rate-limited", "model-not-found", "no-model-loaded", "out-of-memory", "no-credits"})


def fallback_allowed(current: Connection, backup: Connection | None, code: str, allowed: set[str]) -> bool:
    """Whether a failed request may go to the backup model instead."""
    return backup is not None and code in FALLBACK_CODES and backup is not current and _may_go(current, backup, allowed)
