"""The gateway against the stand-in server, over real sockets. The stand-in has no model: these
tests check addresses, streaming, failures and limits, never the quality of an answer."""

import asyncio
import json
import subprocess
import urllib.request
from contextlib import aclosing

import pytest
from conftest import ROOT
from raw_transport import RawTransport

import ai_core as ai
from ai_core.errors import AiError
from ai_core.protocol import build_count

try:
    from ai_core.httpx_transport import HttpxTransport
except ImportError:
    HttpxTransport = None

TRANSPORTS = [pytest.param(RawTransport, id="sockets"), pytest.param(HttpxTransport, id="httpx", marks=pytest.mark.skipif(HttpxTransport is None, reason="httpx is not installed"))]


@pytest.fixture(scope="module")
def server():
    process = subprocess.Popen(["node", str(ROOT / "testkit" / "stand-in-server.mjs")], stdout=subprocess.PIPE, text=True)
    port = process.stdout.readline().split()[1]
    yield f"http://127.0.0.1:{port}"
    process.kill()
    process.wait()


@pytest.fixture(params=TRANSPORTS)
def gateway(request, server):
    urllib.request.urlopen(f"{server}/__reset").read()
    waits = []

    async def sleep(seconds):
        waits.append(seconds)

    made = ai.Gateway(request.param(), sleep=sleep)
    made.waits = waits
    return made


def log(server):
    return json.loads(urllib.request.urlopen(f"{server}/__log").read())


def ask(server, model="ok", kind="lmstudio", text="Привет", **more):
    fields = {k: more.pop(k) for k in ("first_token_seconds", "idle_seconds", "window") if k in more}
    conn = ai.Connection(kind, server, model=model, **fields)
    return ai.ChatRequest(conn, more.pop("messages", [ai.Message("user", text)]), consent=True, key=more.pop("key", "k"), **more)


def failure(gateway, request):
    with pytest.raises(AiError) as caught:
        asyncio.run(gateway.complete(request))
    return caught.value


@pytest.mark.parametrize("kind", ["lmstudio", "magnitude", "ollama", "openai-compatible", "anthropic", "gemini"])
def test_every_api_answers(gateway, server, kind):
    done = asyncio.run(gateway.complete(ask(server, kind=kind)))
    assert done.text == "Это ответ тестового сервера, не модели."
    assert done.stats.output_tokens == 6 and done.stats.tokens_counted and done.stats.ttft_ms is not None
    assert done.stats.finish in ("stop", "end_turn") and done.stats.attempts == 1


def test_server_figures_are_kept_apart(gateway, server):
    stats = asyncio.run(gateway.complete(ask(server, "slow"))).stats
    assert stats.server_tokens_per_second == 61.2 and stats.server_prompt_per_second == 900.5
    assert 5 < stats.tokens_per_second < 60 and stats.total_ms >= 200


def test_thinking_tools_json_and_whole_answers(gateway, server):
    async def scenario():
        for model in ("thinks", "reasons"):
            done = await gateway.complete(ask(server, model))
            assert done.reasoning.strip() == "Считаю в уме" and done.text.startswith("Это ответ")
        done = await gateway.complete(ask(server, "tools"))
        assert [(c.name, c.arguments) for c in done.tool_calls] == [("list_tasks", {"day": "today"})]
        assert (await gateway.complete(ask(server, "json", json_mode=True))).json() == {"ok": True}
        whole = await gateway.complete(ask(server, "whole"))
        assert whole.text.startswith("Это") and whole.stats.tokens_per_second is None  # no span to measure

    asyncio.run(scenario())


@pytest.mark.parametrize(
    ("model", "code"),
    [("nope", "model-not-found"), ("oom", "out-of-memory"), ("overflow", "context-overflow"), ("quota", "no-credits"), ("limited", "rate-limited"),
     ("empty", "empty-response"), ("mid-error", "server"), ("drop", "interrupted"), ("html", "bad-address"), ("redirect", "bad-address"), ("", "no-model")],
)
def test_failures_have_one_code_each(gateway, server, model, code):
    assert failure(gateway, ask(server, model)).code == code


def test_wrong_key_and_no_server(gateway, server):
    assert failure(gateway, ask(server, key="wrong")).code == "unauthorized"
    error = failure(gateway, ask("http://127.0.0.1:9"))
    assert error.code == "unreachable" and error.never_sent and gateway.waits == []


def test_partial_answer_is_delivered_before_the_failure(gateway, server):
    async def scenario():
        got = ""
        with pytest.raises(AiError) as caught:
            async for event in gateway.stream(ask(server, "drop")):
                got += event.text
        assert caught.value.code == "interrupted" and got == "Это ответ тестового "

    asyncio.run(scenario())


def test_timeouts(gateway, server):
    assert failure(gateway, ask(server, "silent", first_token_seconds=0.3)).code == "timeout"
    assert asyncio.run(gateway.complete(ask(server, "late", first_token_seconds=5))).text  # slow to start is not a failure
    assert failure(gateway, ask(server, "late", first_token_seconds=0.2)).code == "timeout"


def test_retries_are_few_and_wait_as_told(gateway, server):
    done = asyncio.run(gateway.complete(ask(server, "down-once")))
    assert done.stats.attempts == 2 and gateway.waits == [0.5] and done.notices[0]["kind"] == "retry"
    assert asyncio.run(gateway.complete(ask(server, "limited-once"))).stats.attempts == 2
    before = len(log(server)["log"])
    assert failure(gateway, ask(server, "down")).code == "server"
    assert len(log(server)["log"]) - before == 3  # the first try and two more
    before = len(log(server)["log"])
    assert failure(gateway, ask(server, "limited")).code == "rate-limited"  # told to wait an hour: not repeated
    assert len(log(server)["log"]) - before == 1


def test_stop_closes_the_connection_and_frees_the_queue(gateway, server):
    async def scenario():
        async with aclosing(gateway.stream(ask(server, "very-slow"))) as events:
            async for event in events:
                if event.kind == "text":
                    break
        await asyncio.sleep(0.2)
        assert all(s == {"active": 0, "waiting": 0} for s in gateway.load().values())
        return await asyncio.to_thread(log, server)

    assert asyncio.run(scenario())["active"] == 0  # the server saw the connection close


def test_cancelled_task(gateway, server):
    async def scenario():
        task = asyncio.create_task(gateway.complete(ask(server, "silent")))
        await asyncio.sleep(0.2)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert (await gateway.complete(ask(server))).text

    asyncio.run(scenario())


def test_a_local_model_gets_one_request_at_a_time(gateway, server):
    async def scenario():
        done = await asyncio.gather(*(gateway.complete(ask(server, "slow")) for _ in range(3)))
        assert max(d.stats.queued_ms for d in done) > 300

    asyncio.run(scenario())
    assert log(server)["peak"] == 1
    asyncio.run(asyncio.wait_for(both(gateway, server), 5))
    assert log(server)["peak"] == 2


async def both(gateway, server):
    info = ai.ModelInfo("slow", parallel=2)  # LM Studio says how many it takes at once
    await asyncio.gather(*(gateway.complete(ask(server, "slow", info=info)) for _ in range(2)))


def test_consent_key_and_secrets(gateway, server):
    cloud = ai.ChatRequest(ai.Connection("openrouter", model="m"), [ai.Message("user", "a")], key="k")
    assert failure(gateway, cloud).code == "consent"
    cloud.consent, cloud.key = True, None
    assert failure(gateway, cloud).code == "unauthorized"
    done = asyncio.run(gateway.complete(ask(server, text="мой ключ sk-0123456789abcdef0123456789")))
    assert done.notices == [{"kind": "secrets-removed", "found": {"token": 1}}]
    assert "0123456789abcdef" not in json.dumps(log(server)["log"][-1]["body"])


def test_own_headers_do_not_replace_the_key(gateway, server):
    asyncio.run(gateway.complete(ask(server, headers={"x-title": "Editor", "authorization": "Bearer other"})))
    sent = log(server)["log"][-1]["headers"]
    assert sent["x-title"] == "Editor" and sent["authorization"] == "Bearer k"


def test_context_is_fitted_and_said(gateway, server):
    messages = []
    for i in range(30):
        messages += [ai.Message("user", f"вопрос {i} " + "а" * 600), ai.Message("assistant", "ответ")]
    messages.append(ai.Message("user", "последний"))
    done = asyncio.run(gateway.complete(ask(server, messages=messages, window=4000)))
    note = next(n for n in done.notices if n["kind"] == "context-shortened")
    sent = log(server)["log"][-1]["body"]["messages"]
    assert note["dropped"] == len(messages) - len(sent) > 0 and sent[-1]["content"] == "последний"
    assert len(messages) == 61
    assert failure(gateway, ask(server, text="в" * 50_000, window=4000)).code == "context-overflow"


def test_backup_model(gateway, server):
    main, backup = ask("http://127.0.0.1:9"), ask(server, kind="magnitude")
    main.backup = backup
    done = asyncio.run(gateway.complete(main))
    assert done.text and done.stats.fallback_from == "lmstudio" and done.notices[0]["kind"] == "fallback"
    broken = ask(server, "drop")
    broken.backup = backup
    assert failure(gateway, broken).code == "interrupted"  # half an answer is not started again elsewhere
    away = ask("http://127.0.0.1:9")
    away.backup = ai.ChatRequest(ai.Connection("openrouter", model="m"), away.messages, key="k", consent=True)
    assert failure(gateway, away).code == "unreachable"  # not to the internet without permission


def test_user_limits(gateway, server):
    limits = ai.Limits(per_minute=1)
    assert asyncio.run(gateway.complete(ask(server, limits=limits))).text
    assert failure(gateway, ask(server, limits=limits)).code == "limit-rate"


def test_models_and_check(gateway, server):
    async def scenario():
        lm = await gateway.check(ai.Connection("lmstudio", server))
        ok = next(m for m in lm.models if m.id == "ok")
        assert lm.state == "online" and (ok.window, ok.parallel, ok.loaded, ok.tools) == (8192, 2, True, True)
        magnitude = await gateway.check(ai.Connection("magnitude", server))
        assert magnitude.models[0].context_max == 32768 and magnitude.models[0].images is False
        ollama = await gateway.models(ai.Connection("ollama", server), model="ok")
        ok = next(m for m in ollama if m.id == "ok")
        assert (ok.context_loaded, ok.context_max, ok.tools) == (4096, 40960, True)
        assert (await gateway.check(ai.Connection("lmstudio", server), "wrong")).state == "unauthorized"
        assert (await gateway.check(ai.Connection("lmstudio", "http://127.0.0.1:9"))).state == "offline"

    asyncio.run(scenario())


def test_exact_count_request():
    conn = ai.Connection("magnitude", "http://127.0.0.1:10100")
    request = build_count(conn, None, "m", [ai.Message("system", "s"), ai.Message("user", "a")])
    assert request.url == "http://127.0.0.1:10100/inference/anthropic/v1/messages/count_tokens" and request.body["system"] == "s"
    assert build_count(ai.Connection("lmstudio"), None, "m", []) is None
