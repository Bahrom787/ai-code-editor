"""Runs only against a live runner: TEST_SANDBOX_URL=http://localhost:8100 pytest tests/test_sandbox_real.py"""

import os

import pytest

from tests.conftest import parse_sse

pytestmark = pytest.mark.skipif(not os.environ.get("TEST_SANDBOX_URL"), reason="needs a running sandbox runner")


async def test_real_run(client):
    pid = (await client.post("/api/projects", json={"name": "Run", "template": "python"})).json()["id"]
    r = await client.post(f"/api/projects/{pid}/run", json={"command": "python main.py && python tests/test_utils.py"})
    events = parse_sse(r.text)
    out = "".join(d["data"] for e, d in events if e == "output")
    assert "Привет, мир!" in out and "ok" in out
    assert events[-1][0] == "exit" and events[-1][1]["code"] == 0


async def test_real_isolation(client):
    pid = (await client.post("/api/projects", json={"name": "Iso", "template": "empty"})).json()["id"]
    cmd = "python -c \"import urllib.request;urllib.request.urlopen('http://example.com',timeout=3)\""
    events = parse_sse((await client.post(f"/api/projects/{pid}/run", json={"command": cmd})).text)
    assert events[-1][1]["code"] != 0
    events = parse_sse((await client.post(f"/api/projects/{pid}/run", json={"command": "sleep 10", "timeout": 2})).text)
    assert events[-1][1]["timed_out"] is True
