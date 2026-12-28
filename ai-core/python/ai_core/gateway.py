"""Sends requests: consent, secrets, context, limits, queue, retries, timeouts, backup model, figures.

Works with any HTTP client through `Transport`. Nothing is invented: counts and speeds the server
gave are kept apart from what was measured or estimated here."""

import asyncio
import json
import logging
from collections.abc import AsyncIterator, Callable
from contextlib import aclosing
from dataclasses import dataclass, field, replace
from time import monotonic
from typing import Protocol

from .context import estimate_messages, estimate_tokens, fit_context
from .errors import AiError, body_error, classify_http
from .limits import LimitKeeper, Limits, MemoryStore, Price, Slots, Store, retry_delay
from .network import INTERNET
from .privacy import redact
from .protocol import (
    HttpRequest,
    Interrupted,
    StreamReader,
    apply_details,
    apply_show,
    build_chat,
    build_details,
    build_models,
    parse_json_answer,
    parse_models,
)
from .registry import PROVIDERS, Connection
from .routing import capable, fallback_allowed
from .model import Event, Message, ModelInfo, Params, Stats, ToolCall, ToolSpec

log = logging.getLogger("ai_core")
UNKNOWN_LOCAL_WINDOW = 8192  # a careful guess for a local server that does not say its context


class HttpResponse(Protocol):
    status: int
    headers: dict[str, str]  # lower-case names

    def chunks(self) -> AsyncIterator[str]: ...
    async def close(self) -> None: ...


class Transport(Protocol):
    async def open(self, request: HttpRequest, connect_seconds: float) -> HttpResponse:
        """Sends the request and returns when the headers are there. Must not follow redirects.
        Raises AiError: unreachable (never_sent=True when no connection was made), tls or timeout."""


@dataclass
class ChatRequest:
    connection: Connection
    messages: list[Message]
    key: str | None = None
    model: str = ""
    params: Params | None = None
    tools: list[ToolSpec] | None = None
    schema: dict | None = None
    json_mode: bool = False
    # The user agreed that this conversation may go to this service. Needed for servers on the internet.
    consent: bool = False
    subject: str = "local"  # whose limits apply
    limits: Limits = field(default_factory=Limits)
    price: Price | None = None
    info: ModelInfo | None = None  # what is known about the model (from `check`)
    code: bool = False  # the content is source code: redaction leaves out rules made for prose
    known_only: bool = False  # mask only secrets of a known shape (exercises with made-up passwords)
    backup: "ChatRequest | None" = None
    allowed: set[str] = field(default_factory=set)  # internet connections a failure may move to
    stream: bool = True
    headers: dict[str, str] = field(default_factory=dict)  # the application's name for the provider, never a key


@dataclass
class Completion:
    text: str
    reasoning: str
    tool_calls: list[ToolCall]
    stats: Stats
    notices: list[dict]

    def json(self) -> dict:
        return parse_json_answer(self.text)


@dataclass
class Status:
    state: str  # online, no-models, offline, unauthorized, error
    models: list[ModelInfo]
    latency_ms: int | None = None
    error: AiError | None = None


class Gateway:
    def __init__(self, transport: Transport, *, store: Store | None = None, sleep=asyncio.sleep, clock: Callable[[], float] = monotonic) -> None:
        self.transport = transport
        self.keeper = LimitKeeper(store or MemoryStore())
        self.sleep, self.clock = sleep, clock
        self._slots: dict[str, Slots] = {}
        self._ratios: dict[tuple[str, str], float] = {}  # counted/estimated tokens of a model, from its last answer

    # ---------- models ----------
    async def _json(self, request: HttpRequest, conn: Connection, seconds: float = 15) -> object:
        async with asyncio.timeout(seconds):
            response = await self.transport.open(request, conn.connect_seconds)
            try:
                body = "".join([part async for part in response.chunks()])
            finally:
                await response.close()
        if response.status >= 400:
            raise classify_http(response.status, body, response.headers)
        if 300 <= response.status < 400:
            raise AiError("bad-address", "the server redirects elsewhere")
        try:
            return json.loads(body)
        except ValueError:
            raise AiError("bad-address", body_error(body)[1] or "the answer is not JSON") from None

    async def models(self, conn: Connection, key: str | None = None, model: str = "") -> list[ModelInfo]:
        """The models a server offers, with what it says about them. `model` asks for more on one (Ollama)."""
        try:
            models = parse_models(conn, await self._json(build_models(conn, key), conn))
        except TimeoutError:
            raise AiError("timeout") from None
        for request in build_details(conn, key, model):
            try:
                data = await self._json(request, conn, 5)
            except (AiError, TimeoutError):
                continue  # optional: older versions do not have it
            if request.url.endswith("/api/show"):
                models = [apply_show(m, data) if m.id == model else m for m in models]
            else:
                models = apply_details(conn, models, request.url, data)
                if request.url.endswith("/api/v1/models"):
                    break
        return models

    async def check(self, conn: Connection, key: str | None = None) -> Status:
        started = self.clock()
        try:
            models = [m for m in await self.models(conn, key) if m.embeddings is not True or m.text]
        except AiError as error:
            state = {"unauthorized": "unauthorized", "unreachable": "offline", "timeout": "offline"}.get(error.code, "error")
            return Status(state, [], error=error)
        return Status("online" if models else "no-models", models, round((self.clock() - started) * 1000))

    async def detect_local(self) -> list[tuple[Connection, Status]]:
        """Asks the usual local addresses. Nothing on the network is scanned."""
        found = [Connection(kind, connect_seconds=2) for kind, spec in PROVIDERS.items() if spec["place"] == "local"]
        states = await asyncio.gather(*(self.check(c) for c in found))
        return [(c, s) for c, s in zip(found, states, strict=True) if s.state != "offline"]

    # ---------- chat ----------
    def slots(self, conn: Connection, limits: Limits, info: ModelInfo | None) -> Slots:
        size = limits.parallel or (4 if conn.network == INTERNET else (info.parallel if info and info.parallel else 1))
        slots = self._slots.setdefault(conn.base_url, Slots(size, limits.queue))
        slots.size, slots.waiting = size, limits.queue
        return slots

    def load(self) -> dict[str, dict[str, int]]:
        """How many requests each server has now and how many wait."""
        return {url: {"active": s.active, "waiting": len(s.queue)} for url, s in self._slots.items()}

    async def complete(self, request: ChatRequest) -> Completion:
        out = Completion("", "", [], Stats(), [])
        async with aclosing(self.stream(request)) as events:
            async for event in events:
                if event.kind == "text":
                    out.text += event.text
                elif event.kind == "reasoning":
                    out.reasoning += event.text
                elif event.kind == "tool_calls":
                    out.tool_calls = event.tool_calls
                elif event.kind == "notice":
                    out.notices.append(event.data)
                elif event.kind == "done" and event.stats:
                    out.stats = event.stats
        return out

    async def stream(self, request: ChatRequest) -> AsyncIterator[Event]:
        """Yields the answer as it arrives and ends with `done` and its figures. Raises AiError.
        To stop, close the iterator or cancel the task: the connection is closed at once."""
        origin = request
        while True:
            started = False
            try:
                async with aclosing(self._run(request)) as events:
                    async for event in events:
                        started = started or event.kind in ("text", "reasoning", "tool_calls")
                        if event.stats and request is not origin:
                            event.stats.fallback_from = origin.connection.id
                        yield event
                return
            except AiError as error:
                backup = request.backup
                if started or backup is None or not fallback_allowed(origin.connection, backup.connection, error.code, origin.allowed):
                    raise
                if not capable(backup.info, images=any(m.images for m in request.messages), tools=bool(request.tools)):
                    raise
                yield Event("notice", data={"kind": "fallback", "from": request.connection.id, "to": backup.connection.id, "because": error.code})
                request = backup

    def _prepare(self, r: ChatRequest) -> tuple[list[Message], Params, int, list[Event]]:
        conn, notices = r.connection, []
        if conn.network == INTERNET and not r.consent:
            raise AiError("consent", conn.name)
        if conn.spec["key"] == "required" and not r.key:
            raise AiError("unauthorized", "no key")
        if r.info and r.info.images is False and any(m.images for m in r.messages):
            raise AiError("no-vision")
        clean, removed = [], {}
        for m in r.messages:
            text, found = redact(m.content, code=r.code, known_only=r.known_only)
            for kind, count in found.items():
                removed[kind] = removed.get(kind, 0) + count
            clean.append(replace(m, content=text))
        if removed:
            notices.append(Event("notice", data={"kind": "secrets-removed", "found": removed}))
        params = r.params or conn.params
        window = conn.window or (r.info.window if r.info else None) or (UNKNOWN_LOCAL_WINDOW if conn.network != INTERNET else None)
        ceiling = min((n for n in (r.limits.max_output_tokens, r.info.max_output if r.info else None) if n), default=None)
        if ceiling and (params.max_tokens or ceiling + 1) > ceiling:
            params = replace(params, max_tokens=ceiling)
        reserve = min(params.max_tokens or 2048, window // 3) if window else 0
        fit = fit_context(clean, window, reserve=reserve, tools=r.tools, ratio=self._ratios.get((conn.id, r.model or conn.model)))
        if fit.dropped or fit.shortened:
            notices.append(Event("notice", data={"kind": "context-shortened", "dropped": fit.dropped, "shortened": fit.shortened,
                                                 "tokens": fit.tokens, "accuracy": fit.accuracy, "window": window}))
        return fit.messages, params, fit.tokens, notices

    async def _run(self, r: ChatRequest) -> AsyncIterator[Event]:
        conn, model = r.connection, r.model or r.connection.model
        messages, params, tokens, notices = self._prepare(r)
        http = build_chat(conn, r.key, messages, model=model, params=params, tools=r.tools, schema=r.schema, json_mode=r.json_mode,
                          stream=r.stream, info=r.info)
        http.headers = {**r.headers, **http.headers}
        price = r.price or (Price(r.info.price_in, r.info.price_out) if r.info and r.info.price_in is not None and r.info.price_out is not None else None)
        held = await self.keeper.reserve(r.limits, subject=r.subject, provider=conn.id, paid=conn.paid, input_tokens=tokens,
                                         output_tokens=params.max_tokens or 2048, price=price)
        stats = Stats(model=model, provider=conn.kind, context_window=conn.window or (r.info.window if r.info else None))
        answer = _Answer(estimated_input=tokens)
        entered = self.clock()
        sent = False
        try:
            for notice in notices:
                yield notice
            async with self.slots(conn, r.limits, r.info).take():
                stats.queued_ms = round((self.clock() - entered) * 1000)
                while True:
                    try:
                        async with aclosing(self._once(conn, http, answer)) as events:
                            async for event in events:
                                yield event
                        break
                    except AiError as error:
                        sent = sent or not error.never_sent
                        delay = None if answer.first is not None or stats.attempts > r.limits.retries else retry_delay(stats.attempts - 1, error)
                        # A program that is not running does not start by itself within a second.
                        if delay is None or (error.never_sent and conn.network != INTERNET):
                            raise
                        stats.attempts += 1
                        yield Event("notice", data={"kind": "retry", "because": error.code, "seconds": delay})
                        await self.sleep(delay)
            answer.write(stats, self.clock())
            self._learn(conn, model, messages, r.tools, answer)
            if not answer.text.strip() and not answer.called:
                raise AiError("empty-response", "length" if stats.finish in ("length", "max_tokens") else "")
            yield Event("done", stats=stats)
        finally:
            sent = sent or answer.reached
            used_in = answer.usage.get("input", tokens if sent else 0)
            await asyncio.shield(self.keeper.settle(held, used_in, answer.output_tokens(), sent=sent))

    def _learn(self, conn: Connection, model: str, messages: list[Message], tools: list[ToolSpec] | None, answer: "_Answer") -> None:
        counted = answer.usage.get("input")
        if counted and not any(m.images or m.audio for m in messages):
            self._ratios[(conn.id, model)] = counted / max(1, estimate_messages(messages, tools))

    async def _once(self, conn: Connection, http: HttpRequest, answer: "_Answer") -> AsyncIterator[Event]:
        answer.begin(self.clock())
        response = None
        deadline = conn.first_token_seconds or 300
        try:
            async with asyncio.timeout(deadline):
                response = await self.transport.open(http, conn.connect_seconds)
            answer.reached = True
            parts = response.chunks().__aiter__()
            kind = response.headers.get("content-type", "")
            if response.status >= 300 or "application/json" in kind or "text/html" in kind:
                async with asyncio.timeout(deadline):
                    body = "".join([part async for part in parts])
                if response.status >= 400:
                    raise classify_http(response.status, body, response.headers)
                if response.status >= 300:
                    raise AiError("bad-address", "the server redirects elsewhere")
                for event in answer.whole(conn.spec["dialect"], body, self.clock()):
                    yield event
                return
            reader = StreamReader(conn.spec["dialect"])
            seen = False
            while True:
                wait = conn.idle_seconds if answer.first is not None else max(0.01, deadline - (self.clock() - answer.started))
                try:
                    async with asyncio.timeout(wait):
                        part = await anext(parts)
                except StopAsyncIteration:
                    break
                seen = seen or bool(part.strip())
                for event in reader.feed(part):
                    if answer.take(event, self.clock()):
                        yield event
                if reader.finished:
                    break
            try:
                rest = reader.end()
            except Interrupted as cut:
                for event in cut.events:
                    if answer.take(event, self.clock()):
                        yield event
                if answer.first is None:
                    raise AiError("server" if seen else "empty-response", "the connection closed without an answer") from None
                raise
            for event in rest:
                if answer.take(event, self.clock()):
                    yield event
        except TimeoutError:
            raise AiError("timeout" if answer.first is None else "interrupted", "no data in time") from None
        finally:
            if response is not None:
                await asyncio.shield(response.close())


class _Answer:
    """Collects one answer and its figures."""

    def __init__(self, estimated_input: int) -> None:
        self.estimated_input = estimated_input
        self.text = ""
        self.thought = ""
        self.called = False
        self.reached = False  # the server answered: the request counts, whatever came of it
        self.usage: dict = {}
        self.timings: dict = {}
        self.finish: str | None = None
        self.started = 0.0
        self.first: float | None = None
        self.last: float | None = None

    def begin(self, now: float) -> None:
        self.started = now

    def take(self, event: Event, now: float) -> bool:
        """Notes an event; returns whether the caller of the gateway should see it."""
        if event.kind == "usage":
            self.usage = event.data
        elif event.kind == "timings":
            self.timings.update(event.data)
        elif event.kind == "finish":
            self.finish = event.data["reason"]
        else:
            self.first = self.first if self.first is not None else now
            self.last = now
            self.text += event.text if event.kind == "text" else ""
            self.thought += event.text if event.kind == "reasoning" else ""
            self.called = self.called or bool(event.tool_calls)
            return True
        return False

    def whole(self, dialect: str, body: str, now: float) -> list[Event]:
        """An answer that came in one piece, though it may have been asked for as a stream."""
        try:
            data = json.loads(body)
        except ValueError:
            data = None
        reader = StreamReader(dialect)
        if not isinstance(data, dict) or not (data.get("error") or data.get("choices") or data.get("candidates") or data.get("type") == "message"):
            raise AiError("bad-address", body_error(body)[1] or "the answer is not a chat answer")
        events = reader.chunk(data)
        reader.finished = True
        return [e for e in [*events, *reader.end()] if self.take(e, now)]

    def output_tokens(self) -> int:
        return self.usage.get("output") or estimate_tokens(self.text + self.thought)

    def write(self, stats: Stats, now: float) -> None:
        stats.total_ms = round((now - self.started) * 1000)
        stats.ttft_ms = round((self.first - self.started) * 1000) if self.first is not None else None
        stats.tokens_counted = "output" in self.usage
        stats.input_tokens = self.usage.get("input", self.estimated_input)
        stats.output_tokens = self.output_tokens()
        stats.cached_tokens = self.usage.get("cached", self.timings.get("cached"))
        stats.server_tokens_per_second = self.timings.get("tokens_per_second")
        stats.server_prompt_per_second = self.timings.get("prompt_per_second")
        stats.finish = self.finish
        # From the first token to the last. An answer that came in one piece has no such span.
        if self.first is not None and self.last is not None and self.last > self.first and stats.output_tokens > 1:
            stats.tokens_per_second = round((stats.output_tokens - 1) / (self.last - self.first), 1)
        if stats.context_window:
            stats.context_used = round((stats.input_tokens + stats.output_tokens) / stats.context_window, 3)
