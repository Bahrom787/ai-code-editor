"""One way to talk to language models for every application of the ecosystem.

The contract (providers, error codes, secret patterns, routing rules) is data in `contract/`,
shared with the TypeScript version; both pass the same conformance cases. No dependencies: the
HTTP client is passed in (`httpx_transport` adapts httpx, which every Python backend already uses).

Do not edit a vendored copy inside an application: change `ai-core/` and run `tools/sync.mjs`.
"""

from .context import FitResult, estimate_messages, estimate_tokens, fit_context, limit_text
from .errors import AiError, classify_http, classify_text, message
from .gateway import ChatRequest, Completion, Gateway, HttpResponse, Transport
from .limits import Limits, MemoryStore, Price, Slots
from .model import Event, Message, ModelInfo, Params, Stats, ToolCall, ToolSpec
from .network import INTERNET, PRIVATE, THIS_DEVICE, network_of_url
from .privacy import DATA_CATEGORIES, DataItem, Permissions, gather, is_secret_file, redact
from .registry import PROVIDERS, VERSION, Connection, canonical_kind, export_settings, import_settings
from .routing import CATEGORIES, Decision, classify, fallback_allowed, route

__all__ = [
    "CATEGORIES", "DATA_CATEGORIES", "INTERNET", "PRIVATE", "PROVIDERS", "THIS_DEVICE", "VERSION",
    "AiError", "ChatRequest", "Completion", "Connection", "DataItem", "Decision", "Event", "FitResult", "Gateway",
    "HttpResponse", "Limits", "MemoryStore", "Message", "ModelInfo", "Params", "Permissions", "Price", "Slots", "Stats",
    "ToolCall", "ToolSpec", "Transport", "canonical_kind", "classify", "classify_http", "classify_text",
    "estimate_messages", "estimate_tokens", "export_settings", "fallback_allowed", "fit_context", "gather",
    "import_settings", "is_secret_file", "limit_text", "message", "network_of_url", "redact", "route",
]
