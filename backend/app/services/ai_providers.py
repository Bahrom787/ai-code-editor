"""Real calls to OpenRouter and Ollama. Keys never leave the server."""

import asyncio
import json
import time
from collections.abc import AsyncIterator

import httpx

from ..config import get_settings
from ..schemas import ModelInfo

OPENROUTER = "openrouter"
OLLAMA = "ollama"


class ProviderError(Exception):
    """An error with a message that is safe to show to the user."""


def split_model_id(model_id: str) -> tuple[str, str]:
    provider, _, name = model_id.partition(":")
    if provider not in (OPENROUTER, OLLAMA) or not name:
        raise ProviderError("Неизвестная модель. Выберите модель из списка.")
    return provider, name


# Clients are created per call through this factory so tests can inject a mock transport.
_transport: httpx.AsyncBaseTransport | None = None


def set_transport(transport: httpx.AsyncBaseTransport | None) -> None:
    global _transport
    _transport = transport


def _client(timeout: float) -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=10.0), transport=_transport)


_or_cache: tuple[float, dict[str, int]] | None = None


async def _openrouter_context_lengths() -> dict[str, int]:
    """Context lengths from OpenRouter's public model list (cached for an hour, best effort)."""
    global _or_cache
    if _or_cache and time.monotonic() - _or_cache[0] < 3600:
        return _or_cache[1]
    s = get_settings()
    try:
        async with _client(8) as client:
            r = await client.get(f"{s.openrouter_base_url}/models")
            r.raise_for_status()
            data = {m["id"]: int(m.get("context_length") or 0) for m in r.json().get("data", [])}
    except (httpx.HTTPError, ValueError, KeyError):
        data = {}
    _or_cache = (time.monotonic(), data)
    return data


async def ollama_models() -> tuple[list[ModelInfo], str | None]:
    s = get_settings()
    if not s.ollama_enabled:
        return [], "Ollama отключена в настройках сервера"
    try:
        async with _client(3) as client:
            r = await client.get(f"{s.ollama_base_url}/api/tags")
            r.raise_for_status()
            models = r.json().get("models", [])
    except (httpx.HTTPError, ValueError) as exc:
        return [], f"Ollama недоступна по адресу {s.ollama_base_url} ({type(exc).__name__})"
    return [
        ModelInfo(id=f"{OLLAMA}:{m['name']}", provider=OLLAMA, name=m["name"], available=True)
        for m in models
        if "name" in m
    ], None


async def list_models() -> tuple[list[ModelInfo], dict[str, dict]]:
    s = get_settings()
    has_key = bool(s.openrouter_api_key)
    lengths = await _openrouter_context_lengths() if has_key else {}
    or_models = [
        ModelInfo(
            id=f"{OPENROUTER}:{m}",
            provider=OPENROUTER,
            name=m,
            available=has_key,
            context_length=lengths.get(m) or None,
        )
        for m in s.openrouter_models
    ]
    ol_models, ol_error = await ollama_models()
    providers = {
        OPENROUTER: {"configured": has_key, "error": None if has_key else "OPENROUTER_API_KEY не задан на сервере"},
        OLLAMA: {"configured": ol_error is None, "error": ol_error},
    }
    return or_models + ol_models, providers


def _openrouter_error(status: int, body: str) -> str:
    try:
        msg = json.loads(body).get("error", {}).get("message") or body
    except (ValueError, AttributeError):
        msg = body
    hints = {
        401: "OpenRouter отклонил ключ (401). Проверьте OPENROUTER_API_KEY.",
        402: "На балансе OpenRouter недостаточно кредитов (402).",
        429: "OpenRouter ограничил частоту запросов (429). Попробуйте позже.",
    }
    return hints.get(status, f"OpenRouter вернул ошибку {status}: {str(msg)[:300]}")


async def _stream_openrouter(model: str, messages: list[dict], temperature: float) -> AsyncIterator[str]:
    s = get_settings()
    if not s.openrouter_api_key:
        raise ProviderError("OpenRouter не настроен: задайте OPENROUTER_API_KEY в .env сервера.")
    headers = {
        "Authorization": f"Bearer {s.openrouter_api_key}",
        "HTTP-Referer": s.openrouter_site_url,
        "X-Title": s.app_name,
    }
    payload = {"model": model, "messages": messages, "stream": True, "temperature": temperature}
    async with _client(s.ai_request_timeout) as client:
        async with client.stream("POST", f"{s.openrouter_base_url}/chat/completions", json=payload, headers=headers) as r:
            if r.status_code >= 400:
                body = (await r.aread()).decode(errors="replace")
                raise ProviderError(_openrouter_error(r.status_code, body))
            async for line in r.aiter_lines():
                if not line or line.startswith(":"):
                    continue  # keep-alive comments
                if not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    return
                try:
                    chunk = json.loads(data)
                except ValueError:
                    continue
                if "error" in chunk:
                    err = chunk["error"]
                    raise ProviderError(f"Ошибка модели: {err.get('message', err) if isinstance(err, dict) else err}")
                for choice in chunk.get("choices", []):
                    delta = (choice.get("delta") or {}).get("content")
                    if delta:
                        yield delta


async def _stream_ollama(model: str, messages: list[dict], temperature: float) -> AsyncIterator[str]:
    s = get_settings()
    payload = {"model": model, "messages": messages, "stream": True, "options": {"temperature": temperature}}
    try:
        async with _client(s.ai_request_timeout) as client:
            async with client.stream("POST", f"{s.ollama_base_url}/api/chat", json=payload) as r:
                if r.status_code >= 400:
                    body = (await r.aread()).decode(errors="replace")
                    try:
                        body = json.loads(body).get("error", body)
                    except ValueError:
                        pass
                    raise ProviderError(f"Ollama вернула ошибку {r.status_code}: {str(body)[:300]}")
                async for line in r.aiter_lines():
                    if not line.strip():
                        continue
                    try:
                        chunk = json.loads(line)
                    except ValueError:
                        continue
                    if chunk.get("error"):
                        raise ProviderError(f"Ollama: {chunk['error']}")
                    text = (chunk.get("message") or {}).get("content")
                    if text:
                        yield text
                    if chunk.get("done"):
                        return
    except httpx.ConnectError as exc:
        raise ProviderError(f"Не удалось подключиться к Ollama ({s.ollama_base_url}). Она запущена?") from exc


async def stream_chat(model_id: str, messages: list[dict], temperature: float = 0.2) -> AsyncIterator[str]:
    provider, name = split_model_id(model_id)
    gen = _stream_openrouter if provider == OPENROUTER else _stream_ollama
    try:
        async for piece in gen(name, messages, temperature):
            yield piece
    except httpx.TimeoutException as exc:
        raise ProviderError("Модель слишком долго не отвечает (таймаут).") from exc
    except httpx.HTTPError as exc:
        raise ProviderError(f"Сетевая ошибка при обращении к модели: {type(exc).__name__}") from exc
    except asyncio.CancelledError:
        raise
