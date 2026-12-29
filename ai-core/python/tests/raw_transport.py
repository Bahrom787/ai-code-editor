"""A tiny HTTP/1.1 client on asyncio, so the gateway can be tested over real sockets without
installing anything. Plain http to this computer only; applications use httpx_transport."""

import asyncio
import codecs
import json
from urllib.parse import urlsplit

from ai_core.errors import AiError


class RawResponse:
    def __init__(self, reader, writer, status, headers):
        self.reader, self.writer, self.status, self.headers = reader, writer, status, headers
        self.closed = False

    async def chunks(self):
        decode = codecs.getincrementaldecoder("utf-8")()
        if self.headers.get("transfer-encoding") == "chunked":
            while True:
                line = await self.reader.readline()
                size = int(line.strip() or b"0", 16)
                if not line or size == 0:
                    return
                try:
                    data = await self.reader.readexactly(size + 2)
                except asyncio.IncompleteReadError:
                    return
                yield decode.decode(data[:-2])
        elif "content-length" in self.headers:
            yield (await self.reader.readexactly(int(self.headers["content-length"]))).decode()

    async def close(self):
        self.closed = True
        self.writer.close()


class RawTransport:
    def __init__(self):
        self.opened: list[RawResponse] = []

    async def open(self, request, connect_seconds):
        url = urlsplit(request.url)
        try:
            async with asyncio.timeout(connect_seconds):
                reader, writer = await asyncio.open_connection(url.hostname, url.port)
        except OSError as exc:
            raise AiError("unreachable", never_sent=True) from exc
        body = json.dumps(request.body).encode() if request.body is not None else b""
        path = url.path + (f"?{url.query}" if url.query else "")
        head = [f"{request.method} {path} HTTP/1.1", f"host: {url.netloc}", f"content-length: {len(body)}", "connection: close"]
        writer.write("\r\n".join(head + [f"{k}: {v}" for k, v in request.headers.items()]).encode() + b"\r\n\r\n" + body)
        try:
            await writer.drain()
            first = (await reader.readline()).split()
            if len(first) < 2:
                raise AiError("server", "the connection closed")
            status = int(first[1])
            headers = {}
            while (line := (await reader.readline()).decode().strip()):
                name, _, value = line.partition(":")
                headers[name.lower()] = value.strip()
        except BaseException:
            writer.close()
            raise
        self.opened.append(RawResponse(reader, writer, status, headers))
        return self.opened[-1]
