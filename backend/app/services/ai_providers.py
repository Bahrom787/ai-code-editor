"""The models this server can use, through ai_core. Keys never leave the server.

Model ids keep their form ("openrouter:vendor/model", "ollama:name"), so saved chats and settings
go on working. The user always picks the model by hand; a request never moves from a model on this
computer to the internet (see BACKUP_MODEL)."""

import asyncio
import time
from collections.abc import AsyncIterator
from contextlib import aclosing
from dataclasses import asdict

import httpx

from ..ai_core import AiError, ChatRequest, Connection, Event, Gateway, Limits, Message, Params, message
from ..ai_core import ModelInfo as Info
from ..ai_core.gateway import Status
from ..ai_core.httpx_transport import HttpxTransport
from ..config import get_settings
from ..schemas import ModelInfo

OPENROUTER, OLLAMA, LMSTUDIO, MAGNITUDE = PROVIDERS = ("openrouter", "ollama", "lmstudio", "magnitude")
LOCAL = (OLLAMA, LMSTUDIO, MAGNITUDE)
_START_HINT = {
    OLLAMA: "Запустите Ollama.",
    LMSTUDIO: "Откройте LM Studio, вкладка Developer, и включите сервер.",
    MAGNITUDE: "Запустите Magnitude.",
}


class ProviderError(Exception):
    """An error with a message that is safe to show to the user."""


def split_model_id(model_id: str) -> tuple[str, str]:
    provider, _, name = model_id.partition(":")
    if provider not in PROVIDERS or not name:
        raise ProviderError("Неизвестная модель. Выберите модель из списка.")
    return provider, name


_gateway = Gateway(HttpxTransport())
_seen: dict[str, tuple[float, Status]] = {}  # what each server said about its models, and when


def set_transport(transport: httpx.AsyncBaseTransport | None) -> None:
    """For tests: another transport, and nothing remembered."""
    global _gateway
    _gateway = Gateway(HttpxTransport(transport=transport))
    _seen.clear()


def _key(provider: str) -> str | None:
    s = get_settings()
    return {OPENROUTER: s.openrouter_api_key, LMSTUDIO: s.lmstudio_api_key, MAGNITUDE: s.magnitude_api_key}.get(provider) or None


def _enabled(provider: str) -> bool:
    s = get_settings()
    return {OPENROUTER: True, OLLAMA: s.ollama_enabled, LMSTUDIO: s.lmstudio_enabled, MAGNITUDE: s.magnitude_enabled}[provider]


def _connection(provider: str, model: str = "") -> Connection:
    s = get_settings()
    url = {OPENROUTER: s.openrouter_base_url, OLLAMA: s.ollama_base_url, LMSTUDIO: s.lmstudio_base_url, MAGNITUDE: s.magnitude_base_url}[provider]
    seconds = s.ai_request_timeout
    try:
        return Connection(provider, url, model=model, first_token_seconds=seconds, idle_seconds=seconds, connect_seconds=3 if provider in LOCAL else 10)
    except AiError as exc:
        raise ProviderError(f"Неверный адрес {provider.upper()}_BASE_URL в настройках сервера: {exc.detail}") from exc


async def _status(provider: str, max_age: float) -> Status:
    seen = _seen.get(provider)
    # A failure is not remembered for long: the server may be back.
    if seen and time.monotonic() - seen[0] < (min(max_age, 30) if seen[1].error else max_age):
        return seen[1]
    status = await _gateway.check(_connection(provider), _key(provider))
    _seen[provider] = (time.monotonic(), status)
    return status


async def _info(provider: str, name: str) -> Info | None:
    """What is known about one model: its context above all."""
    status = await _status(provider, 3600 if provider == OPENROUTER else 20)
    return next((m for m in status.models if m.id == name), None)


def _explain(error: AiError, provider: str, model: str = "") -> str:
    conn = _connection(provider)
    if error.code == "unauthorized":
        name = f"{provider.upper()}_API_KEY"
        return f"{conn.name} отклонил ключ. Проверьте {name} на сервере." if _key(provider) else f"{conn.name} не настроен: задайте {name} в .env сервера."
    text = message(error, "ru", name=conn.name, model=model)
    if error.code == "unreachable" and provider in LOCAL:
        return f"{conn.name} не отвечает по адресу {conn.base_url}. {_START_HINT[provider]}"
    return f"{text} {error.detail}" if error.code in ("bad-request", "server") and error.detail else text


async def _local_models(provider: str) -> tuple[list[ModelInfo], dict]:
    if not _enabled(provider):
        return [], {"configured": False, "error": f"Отключено в настройках сервера ({provider.upper()}_ENABLED)"}
    try:
        status = await _status(provider, 0)
    except ProviderError as exc:
        return [], {"configured": False, "error": str(exc)}
    if status.error:
        return [], {"configured": False, "error": _explain(status.error, provider)}
    models = [
        ModelInfo(id=f"{provider}:{m.id}", provider=provider, name=m.name or m.id, available=True, context_length=m.window or m.context_max, loaded=m.loaded, local=True)
        for m in status.models
        if m.text is not False
    ]
    return models, {"configured": True, "error": None}


async def _openrouter_models() -> tuple[list[ModelInfo], dict]:
    has_key = bool(_key(OPENROUTER))
    models = []
    for name in get_settings().openrouter_models:
        info = await _info(OPENROUTER, name) if has_key else None
        models.append(ModelInfo(id=f"{OPENROUTER}:{name}", provider=OPENROUTER, name=name, available=has_key, context_length=info.window if info else None))
    return models, {"configured": has_key, "error": None if has_key else "OPENROUTER_API_KEY не задан на сервере"}


async def list_models() -> tuple[list[ModelInfo], dict[str, dict]]:
    found = await asyncio.gather(_openrouter_models(), *(_local_models(p) for p in LOCAL))
    return [m for models, _ in found for m in models], {p: state for p, (_, state) in zip(PROVIDERS, found, strict=True)}


async def context_chars(model_id: str) -> int:
    """How much of a project fits: the configured ceiling, or less for a model with a small context.

    Code takes about 0.3 tokens per character and Russian text about 0.42, so 1.6 characters per token
    of context fill half to two thirds of it. The rest is for the conversation and the answer."""
    ceiling = get_settings().ai_max_context_chars
    provider, name = split_model_id(model_id)
    info = await _info(provider, name)
    window = (info.window if info else None) or (8192 if provider in LOCAL else None)
    return min(ceiling, int(window * 1.6)) if window else ceiling


async def _request(model_id: str, messages: list[dict], temperature: float) -> ChatRequest:
    provider, name = split_model_id(model_id)
    if not _enabled(provider):
        raise ProviderError(f"{_connection(provider).name}: отключено в настройках сервера.")
    s = get_settings()
    return ChatRequest(
        _connection(provider, name),
        [Message(**m) for m in messages],
        key=_key(provider),
        params=Params(temperature=temperature),
        info=await _info(provider, name),
        consent=True,  # the user picked this model from the list, where services on the internet are marked
        limits=Limits(parallel=None if provider == OPENROUTER else s.ai_local_parallel or None),
        code=True,
        headers={"http-referer": s.openrouter_site_url, "x-title": s.app_name} if provider == OPENROUTER else {},
    )


def _notice(data: dict) -> str | None:
    match data["kind"]:
        case "context-shortened":
            return "Часть старых сообщений или файлов не поместилась в контекст модели. История чата сохранена целиком."
        case "secrets-removed":
            return f"Перед отправкой скрыты значения, похожие на ключи и пароли: {sum(data['found'].values())}."
        case "fallback":
            return "Выбранная модель не ответила, отвечает запасная модель."
        case "retry":
            return "Сервер модели ответил не сразу, запрос отправлен повторно."
    return None


async def stream_chat(model_id: str, messages: list[dict], temperature: float = 0.2) -> AsyncIterator[Event | str]:
    """Pieces of the answer, notes for the user as `str`, and `done` with the figures."""
    provider, name = split_model_id(model_id)
    request = await _request(model_id, messages, temperature)
    if backup := get_settings().backup_model:
        # ai_core refuses a backup that is farther from the user's computer than the chosen model.
        request.backup = await _request(backup, messages, temperature)
    try:
        async with aclosing(_gateway.stream(request)) as events:
            async for event in events:
                if event.kind != "notice":
                    yield event
                elif text := _notice(event.data):
                    yield text
    except AiError as exc:
        raise ProviderError(_explain(exc, provider, name)) from exc


def figures(event: Event) -> dict:
    """The numbers of an answer that are worth showing and keeping."""
    stats = asdict(event.stats)
    names = ("ttft_ms", "total_ms", "queued_ms", "input_tokens", "output_tokens", "tokens_counted", "tokens_per_second", "server_tokens_per_second", "context_window", "context_used", "finish")
    return {k: stats[k] for k in names if stats[k] is not None}
