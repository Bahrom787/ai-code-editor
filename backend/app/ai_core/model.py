from dataclasses import dataclass, field
from typing import Any, Literal

Role = Literal["system", "user", "assistant", "tool"]


@dataclass
class ToolSpec:
    name: str
    description: str
    parameters: dict  # JSON Schema of the arguments


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict
    # What the provider wants back unchanged with this call (Gemini's thought signature).
    opaque: dict | None = None


@dataclass
class Message:
    role: Role
    content: str = ""
    images: list[str] = field(default_factory=list)  # data:image/...;base64,... only, never links
    audio: list[str] = field(default_factory=list)  # data:audio/<format>;base64,...
    tool_calls: list[ToolCall] = field(default_factory=list)
    tool_call_id: str | None = None
    name: str | None = None
    # Never dropped when the conversation is shortened (project files, a chosen document).
    pinned: bool = False
    # Material that may be cut from the end when nothing else is left to shorten.
    shrinkable: bool = False


@dataclass
class Params:
    """Only values that are set are sent; what a provider does not accept is left out."""

    temperature: float | None = None
    top_p: float | None = None
    top_k: int | None = None
    presence_penalty: float | None = None
    repeat_penalty: float | None = None
    max_tokens: int | None = None
    stop: list[str] | None = None
    seed: int | None = None
    effort: str | None = None  # none, minimal, low, medium, high, xhigh, max


@dataclass
class ModelInfo:
    """What the server says about a model. None means "not known": nothing is guessed."""

    id: str
    name: str | None = None
    loaded: bool | None = None
    context_max: int | None = None
    context_loaded: int | None = None
    max_output: int | None = None
    quantization: str | None = None
    size_bytes: int | None = None
    parallel: int | None = None
    efforts: list[str] | None = None
    images: bool | None = None
    audio: bool | None = None
    documents: bool | None = None
    tools: bool | None = None
    structured: bool | None = None
    embeddings: bool | None = None
    text: bool | None = None
    price_in: float | None = None  # US dollars per million tokens
    price_out: float | None = None

    @property
    def window(self) -> int | None:
        """The context that applies now. A model that is not loaded yet will be loaded with the server's own
        setting, usually far below the maximum, so then it is not known."""
        return self.context_loaded or (None if self.loaded is False else self.context_max)


@dataclass
class Stats:
    model: str = ""
    provider: str = ""
    queued_ms: int = 0
    ttft_ms: int | None = None  # from sending the request to the first token, thinking included
    total_ms: int = 0
    input_tokens: int | None = None
    output_tokens: int | None = None
    cached_tokens: int | None = None
    tokens_counted: bool = False  # True: the server counted them; False: estimated here
    tokens_per_second: float | None = None  # measured here, from the first token to the last
    server_tokens_per_second: float | None = None  # as the server reports it
    server_prompt_per_second: float | None = None
    context_window: int | None = None
    context_used: float | None = None  # share of the window, 0..1
    finish: str | None = None
    attempts: int = 1
    fallback_from: str | None = None


@dataclass
class Event:
    kind: Literal["text", "reasoning", "tool_calls", "usage", "timings", "finish", "notice", "done"]
    text: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    data: dict[str, Any] = field(default_factory=dict)
    stats: Stats | None = None
