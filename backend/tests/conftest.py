import os

os.environ.setdefault("DATABASE_URL", "postgresql+asyncpg://editor:editor@localhost:5433/editor_test")
os.environ["ENVIRONMENT"] = "test"
os.environ.setdefault("JWT_SECRET", "test-secret-test-secret-test-secret-123")
os.environ["OPENROUTER_API_KEY"] = "sk-test"
os.environ["OPENROUTER_MODELS"] = "test/model-a,test/model-b"
os.environ["SANDBOX_URL"] = os.environ.get("TEST_SANDBOX_URL", "http://sandbox.test")

import httpx  # noqa: E402
import pytest  # noqa: E402

from app import models  # noqa: E402,F401
from app.db import Base, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.security import rate_limiter  # noqa: E402


@pytest.fixture(autouse=True)
async def fresh_db():
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)
    rate_limiter._hits.clear()
    yield


async def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test")


@pytest.fixture
async def anon():
    async with await _client() as c:
        yield c


@pytest.fixture
async def client():
    async with await _client() as c:
        r = await c.post("/api/auth/register", json={"email": "ada@example.com", "password": "password123", "name": "Ада"})
        assert r.status_code == 201, r.text
        yield c


@pytest.fixture
async def other():
    async with await _client() as c:
        r = await c.post("/api/auth/register", json={"email": "bob@example.com", "password": "password123"})
        assert r.status_code == 201, r.text
        yield c


def parse_sse(text: str) -> list[tuple[str, dict]]:
    import json

    out = []
    for block in text.strip().split("\n\n"):
        event, data = "message", ""
        for line in block.splitlines():
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                data += line[5:].strip()
        if data:
            out.append((event, json.loads(data)))
    return out
