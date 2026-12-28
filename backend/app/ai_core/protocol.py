"""Requests and answers of the three APIs providers speak: OpenAI-style, Anthropic and Gemini.

Pure functions and one stream reader; nothing here touches the network."""

import json
import re
from collections.abc import Iterator
from dataclasses import dataclass, field

from .errors import RULES, AiError, classify_text, error_of
from .model import Event, Message, ModelInfo, Params, ToolCall, ToolSpec
from .registry import Connection
from .thinking import Unwrap, parse_arguments

_AUDIO = re.compile(r"^data:audio/([a-z0-9.+-]{1,20});base64,([A-Za-z0-9+/=]+)$")
_IMAGE = re.compile(r"^data:(image/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$")


@dataclass
class HttpRequest:
    method: str
    url: str
    headers: dict[str, str] = field(default_factory=dict)
    body: dict | None = None


def _headers(conn: Connection, key: str | None) -> dict[str, str]:
    dialect = conn.spec["dialect"]
    out = {"accept": "application/json"}
    if dialect == "anthropic":
        out["anthropic-version"] = conn.spec["version"]
    if key:
        name, value = {"anthropic": ("x-api-key", key), "gemini": ("x-goog-api-key", key)}.get(dialect, ("authorization", f"Bearer {key}"))
        out[name] = value
    return out


def _pictures(message: Message) -> list[tuple[str, str]]:
    found = []
    for url in message.images:
        match = _IMAGE.match(url)
        if not match:
            raise AiError("bad-request", "images must be PNG, JPEG, WebP or GIF data, not links")
        found.append((match.group(1), match.group(2)))
    return found


def _sounds(message: Message) -> list[tuple[str, str]]:
    found = [_AUDIO.match(url) for url in message.audio]
    if not all(found):
        raise AiError("bad-request", "sound must be data, not a link")
    return [(m.group(1), m.group(2)) for m in found if m]


def _effort(conn: Connection, params: Params, info: ModelInfo | None) -> str | None:
    """The effort to send: as set, unless the server lists efforts for this model and it is not there."""
    effort = params.effort
    if not effort or not conn.spec["effort"]:
        return None
    listed = info.efforts if info else None
    if listed is None:
        return None if conn.spec["effort"] == "listed" else effort
    if effort in listed:
        return effort
    return "off" if effort == "none" and "off" in listed else None


def build_chat(
    conn: Connection,
    key: str | None,
    messages: list[Message],
    *,
    model: str = "",
    params: Params | None = None,
    tools: list[ToolSpec] | None = None,
    schema: dict | None = None,
    json_mode: bool = False,
    stream: bool = True,
    info: ModelInfo | None = None,
) -> HttpRequest:
    model = model or conn.model
    if not model:
        raise AiError("no-model")
    p = params or conn.params
    if schema is None and json_mode and "json_object" not in conn.spec["json"]:
        # LM Studio takes only a schema. An open one asks for "some JSON object".
        schema = {"type": "object"} if conn.kind == "lmstudio" else None
    build = {"openai": _openai, "anthropic": _anthropic, "gemini": _gemini}[conn.spec["dialect"]]
    request = build(conn, model, messages, p, tools or [], schema, json_mode, stream, info)
    request.headers = {**_headers(conn, key), "content-type": "application/json"}
    return request


def _sampling(conn: Connection, p: Params) -> dict:
    return {name: getattr(p, name) for name in conn.spec["sampling"] if getattr(p, name) not in (None, [])}


def _openai(conn, model, messages, p, tools, schema, json_mode, stream, info) -> HttpRequest:
    def wire(m: Message) -> dict:
        if m.role == "tool":
            return {"role": "tool", "tool_call_id": m.tool_call_id, "content": m.content}
        out: dict = {"role": m.role, "content": m.content}
        media = [{"type": "image_url", "image_url": {"url": f"data:{mime};base64,{data}"}} for mime, data in _pictures(m)]
        media += [{"type": "input_audio", "input_audio": {"data": data, "format": kind}} for kind, data in _sounds(m)]
        if media:
            out["content"] = [{"type": "text", "text": m.content}, *media]
        if m.tool_calls:
            out["tool_calls"] = [
                {"id": c.id, "type": "function",
                 "function": {"name": c.name, "arguments": json.dumps(c.arguments, ensure_ascii=False, separators=(",", ":"))}, **(c.opaque or {})}
                for c in m.tool_calls
            ]
        return out

    body: dict = {"model": model, "messages": [wire(m) for m in messages], "stream": stream, **_sampling(conn, p)}
    if stream and conn.spec["usage"]:
        body["stream_options"] = {"include_usage": True}
    if p.max_tokens:
        body[conn.spec["maxTokens"]] = p.max_tokens
    effort = _effort(conn, p, info)
    if effort:
        how = conn.spec["effort"]
        if how == "reasoning":
            body["reasoning"] = {"effort": effort}
        elif how == "enable_thinking":
            body["enable_thinking"] = effort != "none"
            if effort != "none":
                body["reasoning_effort"] = effort
        else:
            body["reasoning_effort"] = effort
    if tools:
        body["tools"] = [
            {"type": "function", "function": {"name": t.name, "description": t.description, "parameters": t.parameters}} for t in tools
        ]
    if schema is not None and "json_schema" in conn.spec["json"]:
        body["response_format"] = {"type": "json_schema", "json_schema": {"name": "answer", "schema": schema}}
    elif schema is not None or json_mode:
        body["response_format"] = {"type": "json_object"}
    return HttpRequest("POST", f"{conn.base_url}/chat/completions", body=body)


def _anthropic(conn, model, messages, p, tools, schema, json_mode, stream, info) -> HttpRequest:
    system, wire = _anthropic_messages(messages)
    body: dict = {"model": model, "max_tokens": p.max_tokens or 4096, "stream": stream, "messages": wire}
    if system:
        body["system"] = system
    if p.stop:
        body["stop_sequences"] = p.stop
    if tools:
        body["tools"] = [{"name": t.name, "description": t.description, "input_schema": t.parameters} for t in tools]
    output: dict = {}
    effort = _effort(conn, p, info)
    if effort and effort not in ("none", "minimal"):
        output["effort"] = effort
    if schema is not None:
        output["format"] = {"type": "json_schema", "schema": schema}
    if output:
        body["output_config"] = output
    return HttpRequest("POST", f"{conn.base_url}/v1/messages", body=body)


def _anthropic_messages(messages: list[Message]) -> tuple[str, list[dict]]:
    out: list[dict] = []

    def add(role: str, blocks: list[dict]) -> None:
        if out and out[-1]["role"] == role:
            out[-1]["content"] += blocks  # results of parallel calls belong in one turn
        elif blocks:
            out.append({"role": role, "content": blocks})

    for m in messages:
        if m.role == "tool":
            add("user", [{"type": "tool_result", "tool_use_id": m.tool_call_id, "content": m.content}])
        elif m.role == "assistant":
            text = [{"type": "text", "text": m.content}] if m.content else []
            add("assistant", text + [{"type": "tool_use", "id": c.id, "name": c.name, "input": c.arguments} for c in m.tool_calls])
        elif m.role == "user":
            if m.audio:
                raise AiError("bad-request", "this service takes no sound")
            pictures = [{"type": "image", "source": {"type": "base64", "media_type": mime, "data": data}} for mime, data in _pictures(m)]
            add("user", pictures + ([{"type": "text", "text": m.content}] if m.content else []))
    return "\n\n".join(m.content for m in messages if m.role == "system" and m.content), out


def _gemini(conn, model, messages, p, tools, schema, json_mode, stream, info) -> HttpRequest:
    contents: list[dict] = []
    names = {c.id: c.name for m in messages for c in m.tool_calls}

    def add(role: str, parts: list[dict]) -> None:
        if contents and contents[-1]["role"] == role:
            contents[-1]["parts"] += parts
        elif parts:
            contents.append({"role": role, "parts": parts})

    for m in messages:
        if m.role == "tool":
            add("user", [{"functionResponse": {"name": names.get(m.tool_call_id or "", m.name or "tool"), "response": {"result": m.content}}}])
        elif m.role == "assistant":
            text = [{"text": m.content}] if m.content else []
            add("model", text + [{"functionCall": {"name": c.name, "args": c.arguments}, **(c.opaque or {})} for c in m.tool_calls])
        elif m.role == "user":
            media = _pictures(m) + [(f"audio/{kind}", data) for kind, data in _sounds(m)]
            add("user", [{"inlineData": {"mimeType": mime, "data": data}} for mime, data in media] + ([{"text": m.content}] if m.content else []))
    names_of = {"temperature": "temperature", "top_p": "topP", "stop": "stopSequences", "seed": "seed"}
    config: dict = {names_of[k]: v for k, v in _sampling(conn, p).items()}
    if p.max_tokens:
        config["maxOutputTokens"] = p.max_tokens
    if schema is not None or json_mode:
        config["responseMimeType"] = "application/json"
        if schema is not None:
            config["responseJsonSchema"] = schema
    body: dict = {"contents": contents}
    system = "\n\n".join(m.content for m in messages if m.role == "system" and m.content)
    if system:
        body["systemInstruction"] = {"parts": [{"text": system}]}
    if config:
        body["generationConfig"] = config
    if tools:
        body["tools"] = [{"functionDeclarations": [{"name": t.name, "description": t.description, "parametersJsonSchema": t.parameters} for t in tools]}]
    action = "streamGenerateContent?alt=sse" if stream else "generateContent"
    return HttpRequest("POST", f"{conn.base_url}/v1beta/models/{model.removeprefix('models/')}:{action}", body=body)


# ---------- models ----------
def build_models(conn: Connection, key: str | None) -> HttpRequest:
    path = {"anthropic": "/v1/models?limit=1000", "gemini": "/v1beta/models?pageSize=1000"}.get(conn.spec["dialect"], "/models")
    return HttpRequest("GET", conn.base_url + path, _headers(conn, key))


def server_root(conn: Connection) -> str:
    """The server's address without the API's path, where LM Studio and Ollama keep their own API."""
    return conn.base_url.removesuffix(conn.spec["root"]) if conn.spec["root"] else conn.base_url


def build_details(conn: Connection, key: str | None, model: str = "") -> list[HttpRequest]:
    """Extra requests that say more about models than the common list does. All of them are optional."""
    root, headers = server_root(conn), _headers(conn, key)
    if conn.spec["details"] == "lmstudio":
        return [HttpRequest("GET", f"{root}/api/v1/models", headers), HttpRequest("GET", f"{root}/api/v0/models", headers)]
    if conn.spec["details"] == "ollama":
        show = [HttpRequest("POST", f"{root}/api/show", {**headers, "content-type": "application/json"}, {"model": model})] if model else []
        return [HttpRequest("GET", f"{root}/api/ps", headers), *show]
    return []


def build_count(conn: Connection, key: str | None, model: str, messages: list[Message]) -> HttpRequest | None:
    """A request that has the server count the tokens exactly, where it has such a thing."""
    if conn.spec["count"] != "anthropic":
        return None
    system, wire = _anthropic_messages(messages)
    base = f"{server_root(conn)}/inference/anthropic" if conn.kind == "magnitude" else conn.base_url
    headers = {**_headers(conn, key), "content-type": "application/json"}
    headers.setdefault("anthropic-version", "2023-06-01")
    return HttpRequest("POST", f"{base}/v1/messages/count_tokens", headers, {"model": model, "messages": wire, **({"system": system} if system else {})})


def _num(value: object) -> int | None:
    return int(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0 else None


def _price(value: object) -> float | None:
    """Prices come as strings, in dollars per token."""
    try:
        price = float(value)  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    return round(price * 1_000_000, 6) if price >= 0 else None


def _supported(caps: dict, name: str) -> bool | None:
    entry = caps.get(name)
    return entry.get("supported") if isinstance(entry, dict) and isinstance(entry.get("supported"), bool) else None


def _strings(value: object) -> list[str] | None:
    return [str(v)[:60] for v in value if isinstance(v, str)] if isinstance(value, list) else None


def _dict(value: object) -> dict:
    return value if isinstance(value, dict) else {}


def parse_models(conn: Connection, data: object) -> list[ModelInfo]:
    """The model list. Raises bad-address when the answer is not a model list at all."""
    dialect = conn.spec["dialect"]
    items = _dict(data).get("models" if dialect == "gemini" else "data")
    if not isinstance(items, list):
        said = error_of(data)
        raise AiError("bad-address", said[1] if said else "the server answered, but not with a model list")
    out = []
    for item in items:
        if not isinstance(item, dict):
            continue
        ident = item.get("name" if dialect == "gemini" else "id")
        if not isinstance(ident, str) or not ident or len(ident) > 300:
            continue
        if dialect == "gemini":
            methods = _strings(item.get("supportedGenerationMethods"))
            out.append(ModelInfo(
                ident.removeprefix("models/"), name=item.get("displayName"), context_max=_num(item.get("inputTokenLimit")),
                max_output=_num(item.get("outputTokenLimit")),
                text="generateContent" in methods if methods is not None else None,
                embeddings="embedContent" in methods if methods is not None else None,
            ))
            continue
        if dialect == "anthropic":
            caps = _dict(item.get("capabilities"))
            effort = _dict(caps.get("effort"))
            efforts = [e for e in ("low", "medium", "high", "xhigh", "max") if _supported(effort, e)] if effort else None
            out.append(ModelInfo(
                ident, name=item.get("display_name"), context_max=_num(item.get("max_input_tokens")), max_output=_num(item.get("max_tokens")),
                efforts=efforts, images=_supported(caps, "image_input"), documents=_supported(caps, "pdf_input"),
                structured=_supported(caps, "structured_outputs"), text=True,
            ))
            continue
        top = _dict(item.get("top_provider"))
        inputs = _strings(_dict(item.get("architecture")).get("input_modalities"))
        outputs = _strings(_dict(item.get("architecture")).get("output_modalities"))
        params = _strings(item.get("supported_parameters"))
        pricing = _dict(item.get("pricing"))
        name = item.get("name")
        out.append(ModelInfo(
            ident, name=name if isinstance(name, str) and name != ident else None,
            context_max=_num(item.get("context_length")) or _num(top.get("context_length")),
            max_output=_num(top.get("max_completion_tokens")),
            efforts=_strings(_dict(item.get("reasoning")).get("supported_efforts")),
            images="image" in inputs if inputs is not None else None,
            audio="audio" in inputs if inputs is not None else None,
            documents="file" in inputs if inputs is not None else None,
            tools="tools" in params if params is not None else None,
            structured=bool({"structured_outputs", "response_format"} & set(params)) if params is not None else None,
            text="text" in outputs if outputs is not None else None,
            price_in=_price(pricing.get("prompt")), price_out=_price(pricing.get("completion")),
        ))
    return out


def apply_details(conn: Connection, models: list[ModelInfo], url: str, data: object) -> list[ModelInfo]:
    """Adds what LM Studio's and Ollama's own APIs say. Ids stay the ones the chat API accepts."""
    body = _dict(data)
    by_id = {m.id: m for m in models}
    if url.endswith("/api/v1/models"):
        for item in body.get("models") or []:
            loaded = [i for i in item.get("loaded_instances") or [] if isinstance(i, dict)]
            ids = {item.get("key"), item.get("selected_variant"), *(i.get("id") for i in loaded)}
            caps = _dict(item.get("capabilities"))
            for model in [by_id[i] for i in ids if i in by_id]:
                config = _dict(next((i.get("config") for i in loaded if i.get("id") == model.id), loaded[0].get("config") if loaded else {}))
                model.name = item.get("display_name") or model.name
                model.loaded = bool(loaded)
                model.context_max = _num(item.get("max_context_length"))
                model.context_loaded = _num(config.get("context_length"))
                model.parallel = _num(config.get("parallel"))
                model.quantization = _dict(item.get("quantization")).get("name")
                model.size_bytes = _num(item.get("size_bytes"))
                model.embeddings = item.get("type") == "embedding"
                model.text = item.get("type") == "llm"
                if caps:
                    model.images = caps.get("vision") if isinstance(caps.get("vision"), bool) else None
                    model.tools = caps.get("trained_for_tool_use") if isinstance(caps.get("trained_for_tool_use"), bool) else None
                    model.efforts = _strings(_dict(caps.get("reasoning")).get("allowed_options"))
    elif url.endswith("/api/v0/models"):
        for item in body.get("data") or []:
            model = by_id.get(item.get("id"))
            if model and model.loaded is None:  # the v1 answer is richer and wins
                model.loaded = item.get("state") == "loaded"
                model.context_max = _num(item.get("max_context_length"))
                model.context_loaded = _num(item.get("loaded_context_length"))
                model.quantization = item.get("quantization")
                model.embeddings = item.get("type") == "embeddings"
                model.text = item.get("type") in ("llm", "vlm")
                model.images = item.get("type") == "vlm" if item.get("type") in ("llm", "vlm") else None
    elif url.endswith("/api/ps"):
        running = {i.get("model") or i.get("name"): i for i in body.get("models") or [] if isinstance(i, dict)}
        for model in models:
            item = running.get(model.id)
            model.loaded = item is not None
            model.context_loaded = _num(item.get("context_length")) if item else None
    return models


def apply_show(model: ModelInfo, data: object) -> ModelInfo:
    """Ollama's /api/show for one model."""
    body = _dict(data)
    caps = _strings(body.get("capabilities"))
    if caps is not None:
        model.text, model.images = "completion" in caps, "vision" in caps
        model.tools, model.embeddings = "tools" in caps, "embedding" in caps
    model.context_max = next((_num(v) for k, v in _dict(body.get("model_info")).items() if k.endswith(".context_length")), model.context_max)
    efforts = _dict(body.get("thinking")).get("values")
    if isinstance(efforts, list):
        model.efforts = [str(e) for e in efforts if isinstance(e, str)]
    return model


# ---------- answers ----------
def _anthropic_input(usage: dict) -> int:
    """All tokens read. Anthropic counts those that went through its cache separately."""
    return sum(_num(usage.get(name)) or 0 for name in ("input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"))


class StreamReader:
    """Feeds on the bytes of an answer and gives events. Works for streamed and whole answers."""

    def __init__(self, dialect: str) -> None:
        self.dialect = dialect
        self._buffer = ""
        self._data: list[str] = []
        self._calls: dict[int, dict] = {}
        self._unwrap = Unwrap()
        self._usage: dict = {}
        self.finished = False  # the server said the answer is complete
        self.finish_reason: str | None = None

    def feed(self, chunk: str) -> Iterator[Event]:
        """Gives events one by one, so text that came before a failure in the same piece is not lost."""
        *lines, self._buffer = (self._buffer + chunk).split("\n")
        for line in lines:
            yield from self._line(line.rstrip("\r"))

    def _line(self, line: str) -> list[Event]:
        if line.startswith("data:"):
            self._data.append(line[5:].removeprefix(" "))
            return []
        if line or not self._data:
            return []  # comments, event names, keep-alives
        data, self._data = "\n".join(self._data), []
        return self.data(data)

    def data(self, data: str) -> list[Event]:
        if data.strip() == "[DONE]":
            self.finished = True
            return []
        try:
            chunk = json.loads(data)
        except ValueError:
            return []
        return self.chunk(chunk) if isinstance(chunk, dict) else []

    def chunk(self, chunk: dict) -> list[Event]:
        failed = error_of(chunk) if chunk.get("error") else None
        if failed:
            code, text = failed
            status = _dict(chunk["error"]).get("code")
            found = RULES["codes"].get(code or "") or classify_text(text) or RULES["status"].get(str(status)) or "server"
            raise AiError(found, text)
        return {"openai": self._openai, "anthropic": self._anthropic, "gemini": self._gemini}[self.dialect](chunk)

    def end(self) -> list[Event]:
        """The connection closed. Raises `interrupted` when the server had not finished."""
        events = self._line(self._buffer.rstrip("\r")) if self._buffer else []
        self._buffer = ""
        events += self._line("")
        rest = self._unwrap.finish()
        if rest:
            events.append(Event("text", rest))
        if not self.finished and self.finish_reason is None:
            raise Interrupted(events)
        if self._usage:
            events.append(Event("usage", data=self._usage))
        calls = [
            ToolCall(s["id"] or f"call_{i}", s["name"], parse_arguments(s["arguments"]), s.get("opaque"))
            for i, s in sorted(self._calls.items()) if s["name"]
        ] or self._unwrap.calls or self._unwrap.thought_calls
        if calls:
            events.append(Event("tool_calls", tool_calls=calls))
        events.append(Event("finish", data={"reason": self.finish_reason or "stop"}))
        return events

    def _use(self, **counts: object) -> None:
        self._usage.update({k: int(v) for k, v in counts.items() if isinstance(v, (int, float)) and not isinstance(v, bool)})

    def _openai(self, chunk: dict) -> list[Event]:
        events: list[Event] = []
        usage = _dict(chunk.get("usage"))
        if usage:
            self._use(input=usage.get("prompt_tokens"), output=usage.get("completion_tokens"),
                      cached=_dict(usage.get("prompt_tokens_details")).get("cached_tokens"),
                      reasoning=_dict(usage.get("completion_tokens_details")).get("reasoning_tokens"))
        timings = _dict(chunk.get("timings"))
        if timings:  # llama.cpp style: Magnitude, llama.cpp server
            names = {"prompt_per_second": "prompt_per_second", "predicted_per_second": "tokens_per_second", "cache_n": "cached"}
            events.append(Event("timings", data={new: v for old, new in names.items() if isinstance(v := timings.get(old), (int, float))}))
        for choice in chunk.get("choices") or []:
            part = _dict(choice.get("delta")) or _dict(choice.get("message"))
            thought = part.get("reasoning_content") or part.get("reasoning")
            if isinstance(thought, str) and thought:
                events.append(Event("reasoning", thought))
            if isinstance(part.get("content"), str) and part["content"]:
                text, thought = self._unwrap.feed(part["content"])
                if thought:
                    events.append(Event("reasoning", thought))
                if text:
                    events.append(Event("text", text))
            for n, piece in enumerate(part.get("tool_calls") or []):
                slot = self._calls.setdefault(piece.get("index", n), {"id": "", "name": "", "arguments": ""})
                function = _dict(piece.get("function"))
                slot["id"] = piece.get("id") or slot["id"]
                slot["name"] = function.get("name") or slot["name"]
                arguments = function.get("arguments")
                slot["arguments"] = arguments if isinstance(arguments, dict) else slot["arguments"] + (arguments or "")
                if piece.get("extra_content"):
                    slot["opaque"] = {"extra_content": piece["extra_content"]}
            reason = choice.get("finish_reason")
            if reason == "error":
                raise AiError("server", "the provider failed while answering")
            self.finish_reason = reason or self.finish_reason
        return events

    def _anthropic(self, chunk: dict) -> list[Event]:
        kind, events = chunk.get("type"), []
        if kind == "message":  # a whole answer
            for n, block in enumerate(chunk.get("content") or []):
                events += self._anthropic({"type": "content_block_start", "index": n, "content_block": block})
            usage = _dict(chunk.get("usage"))
            self._use(input=_anthropic_input(usage), output=usage.get("output_tokens"), cached=usage.get("cache_read_input_tokens"))
            self.finish_reason, self.finished = chunk.get("stop_reason"), True
        elif kind == "message_start":
            usage = _dict(_dict(chunk.get("message")).get("usage"))
            self._use(input=_anthropic_input(usage), cached=usage.get("cache_read_input_tokens"))
        elif kind == "content_block_start":
            block = _dict(chunk.get("content_block"))
            if block.get("type") == "tool_use":
                self._calls[chunk.get("index", 0)] = {"id": block.get("id") or "", "name": block.get("name") or "", "arguments": block.get("input") or ""}
            elif block.get("type") == "text" and block.get("text"):
                events.append(Event("text", block["text"]))
            elif block.get("type") == "thinking" and block.get("thinking"):
                events.append(Event("reasoning", block["thinking"]))
        elif kind == "content_block_delta":
            delta = _dict(chunk.get("delta"))
            if delta.get("text"):
                events.append(Event("text", delta["text"]))
            elif delta.get("thinking"):
                events.append(Event("reasoning", delta["thinking"]))
            elif delta.get("partial_json") and chunk.get("index") in self._calls:
                slot = self._calls[chunk["index"]]
                slot["arguments"] = (slot["arguments"] if isinstance(slot["arguments"], str) else "") + delta["partial_json"]
        elif kind == "message_delta":
            self._use(output=_dict(chunk.get("usage")).get("output_tokens"))
            self.finish_reason = _dict(chunk.get("delta")).get("stop_reason") or self.finish_reason
        elif kind == "message_stop":
            self.finished = True
        return events

    def _gemini(self, chunk: dict) -> list[Event]:
        events: list[Event] = []
        candidate = next(iter(chunk.get("candidates") or []), {})
        for part in _dict(candidate.get("content")).get("parts") or []:
            call = part.get("functionCall")
            if isinstance(call, dict):
                n = len(self._calls)
                opaque = {"thoughtSignature": part["thoughtSignature"]} if part.get("thoughtSignature") else None
                self._calls[n] = {"id": call.get("id") or f"call_{n}", "name": call.get("name") or "", "arguments": call.get("args") or {}, "opaque": opaque}
            elif part.get("text"):
                events.append(Event("reasoning" if part.get("thought") else "text", part["text"]))
        usage = _dict(chunk.get("usageMetadata"))
        if usage:
            self._use(input=usage.get("promptTokenCount"), output=usage.get("candidatesTokenCount"),
                      cached=usage.get("cachedContentTokenCount"), reasoning=usage.get("thoughtsTokenCount"))
        blocked = _dict(chunk.get("promptFeedback")).get("blockReason")
        if blocked:
            raise AiError("bad-request", f"the provider blocked the request: {blocked}")
        reason = candidate.get("finishReason")
        if reason and reason != "FINISH_REASON_UNSPECIFIED":
            self.finish_reason = str(reason).lower()
        return events


class Interrupted(AiError):
    """The connection ended before the answer did. `events` holds what was still in the buffer."""

    def __init__(self, events: list[Event]) -> None:
        super().__init__("interrupted")
        self.events = events


def parse_json_answer(text: str) -> dict:
    """The JSON object of an answer, also when the model wrapped it in a fence or in words."""
    text = text.strip()
    fence = re.match(r"^```(?:json)?\s*(.*?)```$", text, re.S)
    start, end = text.find("{"), text.rfind("}")
    for candidate in (text, fence.group(1) if fence else None, text[start:end + 1] if 0 <= start < end else None):
        if not candidate:
            continue
        try:
            value = json.loads(candidate)
        except ValueError:
            continue
        if isinstance(value, dict):
            return value
    raise AiError("bad-json", text[:120])
