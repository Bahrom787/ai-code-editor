"""`Transport` over httpx, which all Python backends of the ecosystem already use."""

import ssl
from collections.abc import AsyncIterator, Callable

import httpx

from .errors import AiError
from .protocol import HttpRequest


class _Response:
    def __init__(self, client: httpx.AsyncClient | None, response: httpx.Response) -> None:
        self._client, self._response = client, response
        self.status = response.status_code
        self.headers = {k.lower(): v for k, v in response.headers.items()}

    async def chunks(self) -> AsyncIterator[str]:
        try:
            async for part in self._response.aiter_text():
                yield part
        except httpx.TimeoutException as exc:
            raise TimeoutError from exc
        except httpx.HTTPError:
            return  # a broken connection ends the stream; the reader sees that the answer is not complete

    async def close(self) -> None:
        await self._response.aclose()
        if self._client is not None:
            await self._client.aclose()


class HttpxTransport:
    """`client` makes the client for one request; it is closed afterwards. An application with rules
    about addresses (LIFEOS's guard against SSRF) passes its own client here."""

    def __init__(self, client: Callable[[], httpx.AsyncClient] | None = None, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._make = client or (lambda: httpx.AsyncClient(transport=transport, follow_redirects=False))

    async def open(self, request: HttpRequest, connect_seconds: float) -> _Response:
        client = self._make()
        try:
            message = client.build_request(
                request.method, request.url, headers=request.headers, json=request.body,
                timeout=httpx.Timeout(None, connect=connect_seconds, write=60, pool=connect_seconds),
            )
            return _Response(client, await client.send(message, stream=True, follow_redirects=False))
        except BaseException as exc:
            await client.aclose()
            if isinstance(exc, httpx.ConnectTimeout | httpx.PoolTimeout):
                raise AiError("timeout", type(exc).__name__, never_sent=True) from exc
            if isinstance(exc, httpx.ConnectError):
                tls = isinstance(exc.__cause__, ssl.SSLError) or "CERTIFICATE" in str(exc).upper() or "SSL" in str(exc).upper()
                raise AiError("tls" if tls else "unreachable", type(exc).__name__, never_sent=True) from exc
            if isinstance(exc, httpx.HTTPError):
                raise AiError("server", type(exc).__name__) from exc
            raise
