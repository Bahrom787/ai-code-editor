import base64
import json

import httpx
import pytest

from app.routers import sandbox as sandbox_router
from app.services import ai_providers
from app.services import github as gh_service
from tests.conftest import parse_sse


class Recorder:
    """httpx mock transport that records requests and delegates to a handler."""

    def __init__(self, handler):
        self.handler = handler
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.handler(request)


@pytest.fixture
def ai_mock():
    state = {"mode": "ok"}

    def handler(request: httpx.Request) -> httpx.Response:
        url = str(request.url)
        if ":11434/" in url:  # Ollama, through its OpenAI-style API
            if url.endswith("/v1/models"):
                return httpx.Response(200, json={"data": [{"id": "qwen2.5-coder:7b"}]})
            if url.endswith("/v1/chat/completions"):
                lines = ['data: {"choices":[{"delta":{"content":"ol"}}]}', 'data: {"choices":[{"delta":{"content":"lama"},"finish_reason":"stop"}]}', "data: [DONE]"]
                return httpx.Response(200, text="\n\n".join(lines) + "\n\n", headers={"content-type": "text/event-stream"})
            return httpx.Response(404)
        if ":1234/" in url:  # LM Studio with one loaded model and one that is not
            if url.endswith("/v1/models") and "/api/" not in url:
                return httpx.Response(200, json={"data": [{"id": "qwen/qwen3-30b"}, {"id": "embed"}]})
            if url.endswith("/api/v1/models"):
                return httpx.Response(200, json={"models": [
                    {"type": "llm", "key": "qwen/qwen3-30b", "display_name": "Qwen3 30B", "max_context_length": 262144,
                     "loaded_instances": [{"id": "qwen/qwen3-30b", "config": {"context_length": state.get("window", 8192), "parallel": 2}}]},
                    {"type": "embedding", "key": "embed", "loaded_instances": [], "max_context_length": 2048},
                ]})
            if url.endswith("/chat/completions"):
                if state["mode"] == "overflow":
                    return httpx.Response(400, json={"error": "The prompt is longer than the context length"})
                lines = ['data: {"choices":[{"delta":{"reasoning_content":"думаю"}}]}', 'data: {"choices":[{"delta":{"content":"локально"},"finish_reason":"stop"}]}',
                         f'data: {{"choices":[],"usage":{{"prompt_tokens":{len(request.content.decode()) // 3},"completion_tokens":7}}}}', "data: [DONE]"]
                return httpx.Response(200, text="\n\n".join(lines) + "\n\n", headers={"content-type": "text/event-stream"})
        if ":10100/" in url:
            raise httpx.ConnectError("connection refused")  # Magnitude is not running
        if url.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "test/model-a", "context_length": 128000}]})
        if url.endswith("/chat/completions"):
            if state["mode"] == "401":
                return httpx.Response(401, json={"error": {"message": "No auth credentials found"}})
            chunks = [": OPENROUTER PROCESSING", 'data: {"choices":[{"delta":{"content":"Привет"}}]}', 'data: {"choices":[{"delta":{"content":", мир"}}]}', "data: [DONE]"]
            return httpx.Response(200, text="\n\n".join(chunks) + "\n\n", headers={"content-type": "text/event-stream"})
        return httpx.Response(404)

    rec = Recorder(handler)
    ai_providers.set_transport(httpx.MockTransport(rec))
    yield rec, state
    ai_providers.set_transport(None)


async def _project(client, template="python"):
    return (await client.post("/api/projects", json={"name": "P", "template": template})).json()["id"]


async def test_models_list(client, ai_mock):
    r = await client.get("/api/ai/models")
    assert r.status_code == 200
    data = r.json()
    ids = [m["id"] for m in data["models"]]
    assert "openrouter:test/model-a" in ids and "ollama:qwen2.5-coder:7b" in ids
    assert data["default"] == "openrouter:test/model-a"
    a = next(m for m in data["models"] if m["id"] == "openrouter:test/model-a")
    assert a["context_length"] == 128000
    assert data["providers"]["openrouter"]["configured"] is True


async def test_chat_streams_and_persists(client, ai_mock):
    rec, _ = ai_mock
    pid = await _project(client)
    r = await client.post(
        f"/api/projects/{pid}/ai/chat",
        json={
            "message": "Объясни main.py",
            "model": "openrouter:test/model-a",
            "mode": "explain",
            "active_path": "main.py",
            "selection": "def main()",
            "diagnostics": [{"path": "main.py", "line": 3, "message": "unused"}],
            "terminal_output": "Traceback: boom",
        },
    )
    assert r.status_code == 200
    events = parse_sse(r.text)
    kinds = [e for e, _ in events]
    assert kinds[0] == "session" and kinds[-1] == "done"
    text = "".join(d["text"] for e, d in events if e == "delta")
    assert text == "Привет, мир"
    assert "main.py" in events[0][1]["context_files"]
    sent = json.loads(rec.requests[-1].content)
    assert sent["model"] == "test/model-a" and sent["stream"] is True
    assert rec.requests[-1].headers["authorization"] == "Bearer sk-test"
    joined = json.dumps(sent["messages"], ensure_ascii=False)
    assert "path=main.py" in joined and "Traceback: boom" in joined and "unused" in joined

    session_id = events[0][1]["session_id"]
    chats = (await client.get(f"/api/projects/{pid}/chats")).json()
    assert chats[0]["id"] == session_id
    msgs = (await client.get(f"/api/projects/{pid}/chats/{session_id}")).json()
    assert [m["role"] for m in msgs] == ["user", "assistant"]
    assert msgs[1]["content"] == "Привет, мир"

    # continue conversation: history is sent
    r2 = await client.post(f"/api/projects/{pid}/ai/chat", json={"message": "ещё", "model": "openrouter:test/model-a", "session_id": session_id})
    assert parse_sse(r2.text)[-1][0] == "done"
    sent2 = json.loads(rec.requests[-1].content)
    assert any(m["content"] == "Привет, мир" for m in sent2["messages"])
    assert (await client.delete(f"/api/projects/{pid}/chats/{session_id}")).status_code == 204


async def test_chat_provider_error(client, ai_mock):
    _, state = ai_mock
    state["mode"] = "401"
    pid = await _project(client)
    r = await client.post(f"/api/projects/{pid}/ai/chat", json={"message": "hi", "model": "openrouter:test/model-a"})
    events = parse_sse(r.text)
    assert events[-1][0] == "error"
    assert "OPENROUTER_API_KEY" in events[-1][1]["message"]


async def test_chat_ollama(client, ai_mock):
    pid = await _project(client)
    r = await client.post(f"/api/projects/{pid}/ai/chat", json={"message": "hi", "model": "ollama:qwen2.5-coder:7b"})
    events = parse_sse(r.text)
    assert "".join(d["text"] for e, d in events if e == "delta") == "ollama"


async def test_local_servers_are_listed_with_what_they_say(client, ai_mock):
    data = (await client.get("/api/ai/models")).json()
    qwen = next(m for m in data["models"] if m["id"] == "lmstudio:qwen/qwen3-30b")
    assert (qwen["name"], qwen["context_length"], qwen["loaded"], qwen["local"]) == ("Qwen3 30B", 8192, True, True)
    assert not any("embed" in m["id"] for m in data["models"])  # it cannot chat
    assert data["providers"]["lmstudio"] == {"configured": True, "error": None}
    assert "Запустите Magnitude" in data["providers"]["magnitude"]["error"]


async def test_chat_lmstudio_gives_figures(client, ai_mock):
    rec, _ = ai_mock
    pid = await _project(client)
    r = await client.post(f"/api/projects/{pid}/ai/chat", json={"message": "hi", "model": "lmstudio:qwen/qwen3-30b"})
    events = parse_sse(r.text)
    assert "".join(d["text"] for e, d in events if e == "delta") == "локально"
    assert [e for e, _ in events].count("thinking") == 1
    stats = events[-1][1]["stats"]
    assert stats["output_tokens"] == 7 and stats["tokens_counted"] is True and stats["context_window"] == 8192
    assert "authorization" not in rec.requests[-1].headers  # the OpenRouter key goes to OpenRouter only
    saved = (await client.get(f"/api/projects/{pid}/chats/{events[0][1]['session_id']}")).json()
    assert saved[-1]["meta"]["stats"]["output_tokens"] == 7


async def test_a_small_context_gets_less_of_the_project_and_the_history_stays(client, ai_mock):
    rec, _ = ai_mock
    pid = await _project(client)
    await client.post(f"/api/projects/{pid}/files", json={"path": "big.py", "is_dir": False, "content": "x = 1  # comment\n" * 6000})
    session = None
    for text in ("первый", "второй"):
        body = {"message": text + " вопрос " * 900, "model": "lmstudio:qwen/qwen3-30b", "active_path": "big.py", "session_id": session}
        events = parse_sse((await client.post(f"/api/projects/{pid}/ai/chat", json=body)).text)
        assert events[-1][0] == "done", events[-1]
        session = events[0][1]["session_id"]
    sent = json.loads(rec.requests[-1].content)["messages"]
    assert sum(len(m["content"]) for m in sent) < 24_000 and "path=big.py" in sent[1]["content"]
    saved = (await client.get(f"/api/projects/{pid}/chats/{session}")).json()
    assert len(saved) == 4 and len(saved[0]["content"]) > 6000


async def test_failures_are_explained(client, ai_mock):
    _, state = ai_mock
    pid = await _project(client)

    async def error_of(model):
        r = await client.post(f"/api/projects/{pid}/ai/chat", json={"message": "hi", "model": model})
        return parse_sse(r.text)[-1][1]["message"]

    assert "Magnitude не отвечает" in await error_of("magnitude:any")
    state["mode"] = "overflow"
    assert "контекст" in await error_of("lmstudio:qwen/qwen3-30b")


async def test_backup_model_never_goes_farther_away(client, ai_mock, monkeypatch):
    from app.config import get_settings

    rec, state = ai_mock
    pid = await _project(client)

    async def ask(model):
        rec.requests.clear()
        r = await client.post(f"/api/projects/{pid}/ai/chat", json={"message": "hi", "model": model})
        return parse_sse(r.text), {q.url.host for q in rec.requests if q.url.path.endswith("/chat/completions")}

    monkeypatch.setattr(get_settings(), "backup_model", "ollama:qwen2.5-coder:7b")
    events, _ = await ask("magnitude:any")
    assert events[-1][0] == "done" and any(e == "notice" and "запасная" in d["text"] for e, d in events)
    monkeypatch.setattr(get_settings(), "backup_model", "openrouter:test/model-a")
    events, hosts = await ask("magnitude:any")
    assert events[-1][0] == "error" and "openrouter.ai" not in hosts


async def test_chat_bad_model(client):
    pid = await _project(client)
    r = await client.post(f"/api/projects/{pid}/ai/chat", json={"message": "hi", "model": "nope"})
    assert r.status_code == 400


async def test_sandbox_run_streams(client):
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["auth"] = request.headers.get("authorization")
        seen["body"] = json.loads(request.content)
        lines = [
            {"type": "stdout", "data": "Привет, мир!\n"},
            {"type": "stderr", "data": "warn\n"},
            {"type": "exit", "code": 0, "duration_ms": 120, "timed_out": False, "oom_killed": False},
        ]
        return httpx.Response(200, text="\n".join(json.dumps(x) for x in lines) + "\n")

    sandbox_router._transport = httpx.MockTransport(handler)
    try:
        pid = await _project(client)
        r = await client.post(f"/api/projects/{pid}/run", json={"command": "python main.py"})
        events = parse_sse(r.text)
        assert [e for e, _ in events] == ["start", "output", "output", "exit"]
        assert events[1][1] == {"stream": "stdout", "data": "Привет, мир!\n"}
        assert events[-1][1]["code"] == 0
        assert seen["auth"] == "Bearer change-me-sandbox-token"
        assert any(f["path"] == "main.py" for f in seen["body"]["files"])
    finally:
        sandbox_router._transport = None


async def test_secret_files_do_not_reach_the_sandbox(client):
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = request.content.decode()
        return httpx.Response(200, text=json.dumps({"type": "exit", "code": 0}) + "\n")

    sandbox_router._transport = httpx.MockTransport(handler)
    try:
        pid = await _project(client)
        for path in (".env", "deploy/key.pem", ".env.example"):
            r = await client.post(f"/api/projects/{pid}/files", json={"path": path, "content": f"value-of {path}"})
            assert r.status_code < 300, r.text
        events = parse_sse((await client.post(f"/api/projects/{pid}/run", json={"command": "ls"})).text)
        assert "value-of .env\"" not in seen["body"] and "value-of deploy" not in seen["body"]
        assert "value-of .env.example" in seen["body"]
        assert ".env" in events[1][1]["data"] and "deploy/key.pem" in events[1][1]["data"]
    finally:
        sandbox_router._transport = None


async def test_open_app_runs_code_only_with_strong_isolation(client, monkeypatch):
    """Reachable from outside + ordinary Docker = no code execution."""
    runner = {"profile": "trusted"}
    ran = []

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/limits":
            return httpx.Response(200, json=runner)
        ran.append(1)
        return httpx.Response(200, text=json.dumps({"type": "exit", "code": 0}) + "\n")

    sandbox_router._transport = httpx.MockTransport(handler)
    monkeypatch.setattr(sandbox_router.get_settings(), "app_bind", "0.0.0.0")
    try:
        pid = await _project(client)
        url = f"/api/projects/{pid}/run"
        r = await client.post(url, json={"command": "ls"})
        assert r.status_code == 503 and "gVisor" in r.text and not ran
        runner["profile"] = "untrusted"
        assert (await client.post(url, json={"command": "ls"})).status_code == 200 and ran
    finally:
        sandbox_router._transport = None


async def test_sandbox_unreachable(client):
    def handler(request):
        raise httpx.ConnectError("nope")

    sandbox_router._transport = httpx.MockTransport(handler)
    try:
        pid = await _project(client)
        r = await client.post(f"/api/projects/{pid}/run", json={"command": "ls"})
        events = parse_sse(r.text)
        assert events[-1][0] == "error"
    finally:
        sandbox_router._transport = None


@pytest.fixture
def gh_mock():
    state = {"trees": [], "commits": [], "refs": []}
    blob = base64.b64encode(b"print('from github')\n").decode()

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        m = request.method
        if path == "/user":
            return httpx.Response(200, json={"login": "octo"}, headers={"x-oauth-scopes": "repo"})
        if path == "/user/repos" and m == "GET":
            return httpx.Response(200, json=[{"full_name": "octo/demo", "private": False, "default_branch": "main"}])
        if path == "/user/repos" and m == "POST":
            body = json.loads(request.content)
            return httpx.Response(201, json={"full_name": f"octo/{body['name']}"})
        if path in ("/repos/octo/demo", "/repos/octo/newrepo"):
            return httpx.Response(200, json={"name": path.split("/")[-1], "default_branch": "main", "description": "d"})
        if path.endswith("/commits/main"):
            return httpx.Response(200, json={"commit": {"tree": {"sha": "t1"}}})
        if path.endswith("/git/trees/t1"):
            return httpx.Response(200, json={"tree": [
                {"path": "src", "type": "tree"},
                {"path": "src/app.py", "type": "blob", "sha": "b1", "size": 20},
                {"path": "logo.png", "type": "blob", "sha": "b2", "size": 10},
            ]})
        if path.endswith("/git/blobs/b1"):
            return httpx.Response(200, json={"content": blob})
        if path.endswith("/git/blobs/b2"):
            return httpx.Response(200, json={"content": base64.b64encode(b"\x89PNG\x00\x01").decode()})
        if path.endswith("/git/ref/heads/main"):
            return httpx.Response(200, json={"object": {"sha": "c0"}})
        if "/git/ref/heads/" in path:
            return httpx.Response(404, json={"message": "Not Found"})
        if path.endswith("/git/commits/c0"):
            return httpx.Response(200, json={"tree": {"sha": "t0"}})
        if path.endswith("/git/trees") and m == "POST":
            state["trees"].append(json.loads(request.content))
            return httpx.Response(201, json={"sha": "t2"})
        if path.endswith("/git/commits") and m == "POST":
            state["commits"].append(json.loads(request.content))
            return httpx.Response(201, json={"sha": "c1"})
        if "/git/refs" in path:
            state["refs"].append((m, path, json.loads(request.content)))
            return httpx.Response(201 if m == "POST" else 200, json={})
        return httpx.Response(404, json={"message": f"unmocked {m} {path}"})

    gh_service._transport = httpx.MockTransport(handler)
    yield state
    gh_service._transport = None


async def test_github_flow(client, gh_mock):
    st = (await client.get("/api/github/status")).json()
    assert st["connected"] is False
    r = await client.post("/api/github/token", json={"token": "ghp_testtoken123"})
    assert r.status_code == 200 and r.json()["login"] == "octo"
    repos = (await client.get("/api/github/repos")).json()
    assert repos[0]["full_name"] == "octo/demo"

    imp = await client.post("/api/github/import", json={"repo": "octo/demo"})
    assert imp.status_code == 201, imp.text
    pid = imp.json()["id"]
    assert imp.json()["github_repo"] == "octo/demo"
    tree = {f["path"] for f in (await client.get(f"/api/projects/{pid}/files")).json()}
    assert tree == {"src", "src/app.py"}  # png skipped as binary
    assert "Пропущено" in imp.json()["description"]

    push = await client.post(f"/api/projects/{pid}/github/push", json={"repo": "octo/demo", "branch": "main", "message": "Edit"})
    assert push.status_code == 200, push.text
    assert push.json()["commit"] == "c1" and push.json()["changed"] is True
    assert gh_mock["trees"][-1]["base_tree"] == "t0"
    assert gh_mock["commits"][-1] == {"message": "Edit", "tree": "t2", "parents": ["c0"]}
    assert gh_mock["refs"][-1][0] == "PATCH"

    # new branch, mirror mode
    push2 = await client.post(f"/api/projects/{pid}/github/push?mode=mirror", json={"repo": "octo/demo", "branch": "feature"})
    assert push2.status_code == 200
    assert "base_tree" not in gh_mock["trees"][-1]
    assert gh_mock["refs"][-1][0] == "POST" and gh_mock["refs"][-1][2]["ref"] == "refs/heads/feature"

    # token stored encrypted
    from sqlalchemy import select

    from app.db import SessionLocal
    from app.models import GitHubAccount

    async with SessionLocal() as s:
        acc = await s.scalar(select(GitHubAccount))
        assert "ghp_testtoken123" not in acc.token_encrypted

    assert (await client.delete("/api/github")).status_code == 204
    assert (await client.get("/api/github/status")).json()["connected"] is False
