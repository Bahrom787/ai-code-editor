"""The providers of the contract, connections to them, and settings without secrets."""

from dataclasses import asdict, dataclass, field, fields
from urllib.parse import urlsplit, urlunsplit

from .data import load
from .errors import AiError
from .network import INTERNET, network_of_url
from .model import Params

_DATA = load("providers")
PROVIDERS: dict[str, dict] = _DATA["providers"]
VERSION: int = _DATA["contract"]


def canonical_kind(kind: str) -> str:
    kind = _DATA["aliases"].get(kind, kind)
    if kind not in PROVIDERS:
        raise AiError("bad-address", f"unknown provider: {kind}")
    return kind


@dataclass
class Connection:
    kind: str
    base_url: str = ""
    model: str = ""
    id: str = ""
    name: str = ""
    params: Params = field(default_factory=Params)
    connect_seconds: float = 10
    first_token_seconds: float | None = None  # None: 300 s for local servers (a model may load), 120 s otherwise
    idle_seconds: float = 120
    window: int | None = None  # set by the user when the server does not say it

    def __post_init__(self) -> None:
        self.kind = canonical_kind(self.kind)
        self.base_url = api_base(self.kind, self.base_url or PROVIDERS[self.kind]["base"])
        self.id = self.id or self.kind
        self.name = self.name or PROVIDERS[self.kind]["name"]
        if self.first_token_seconds is None:
            self.first_token_seconds = 120 if self.network == INTERNET else 300

    @property
    def spec(self) -> dict:
        return PROVIDERS[self.kind]

    @property
    def network(self) -> str:
        return network_of_url(self.base_url)

    @property
    def paid(self) -> bool:
        return bool(self.spec["paid"]) and self.network == INTERNET


def api_base(kind: str, raw: str) -> str:
    """The address the API lives at. An address typed without a path gets the provider's usual one;
    a path that was typed is kept, so addresses saved by the applications go on working."""
    try:
        url = urlsplit(raw.strip())
        host = url.hostname
        _ = url.port
    except ValueError as exc:
        raise AiError("bad-address", "not a valid address") from exc
    if url.scheme not in ("http", "https") or not host:
        raise AiError("bad-address", "the address must start with http:// or https://")
    if url.username or url.password:
        raise AiError("bad-address", "put the key in the key field, not in the address")
    if url.scheme == "http" and network_of_url(raw.strip()) == INTERNET:
        raise AiError("bad-address", "servers on the internet need https://")
    path = url.path.rstrip("/")
    if PROVIDERS[kind]["dialect"] == "gemini":
        for tail in ("/openai", "/v1beta"):
            path = path.removesuffix(tail)
    elif PROVIDERS[kind]["dialect"] == "anthropic":
        path = path.removesuffix("/v1")
    elif not path:
        path = PROVIDERS[kind]["root"]
    return urlunsplit((url.scheme, url.netloc, path, "", ""))


_EXPORTED = ("id", "kind", "name", "base_url", "model", "connect_seconds", "first_token_seconds", "idle_seconds", "window")


def export_settings(connections: list[Connection], routing: dict | None = None, limits: dict | None = None) -> dict:
    """Settings to carry to another application or computer. Built from a list of allowed fields, so a
    key can never be among them; the reader is told which connections need one."""
    return {
        "format": "ai-core-settings",
        "version": 1,
        "connections": [
            {**{k: getattr(c, k) for k in _EXPORTED}, "params": {k: v for k, v in asdict(c.params).items() if v is not None},
             "needs_key": c.spec["key"] == "required"}
            for c in connections
        ],
        "routing": routing or {},
        "limits": limits or {},
    }


def import_settings(data: dict) -> list[Connection]:
    if not isinstance(data, dict) or data.get("format") != "ai-core-settings" or data.get("version") != 1:
        raise AiError("bad-request", "not an ai-core settings file")
    allowed = {f.name for f in fields(Params)}
    return [
        Connection(**{k: c[k] for k in _EXPORTED if c.get(k) is not None},
                   params=Params(**{k: v for k, v in (c.get("params") or {}).items() if k in allowed}))
        for c in data.get("connections") or []
    ]
