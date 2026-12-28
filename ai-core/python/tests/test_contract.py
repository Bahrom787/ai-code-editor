"""The shared cases of the contract. The TypeScript version runs the same files."""

import json

import pytest
from conftest import ROOT

import ai_core as ai
from ai_core.errors import AiError
from ai_core.protocol import StreamReader, apply_details, apply_show, build_chat, parse_json_answer, parse_models


def cases(name):
    return json.loads((ROOT / "contract" / "cases" / f"{name}.json").read_text(encoding="utf-8"))


def named(name):
    return [pytest.param(c, id=c["name"]) for c in cases(name)]


def messages(items):
    return [ai.Message(**{**m, "tool_calls": [ai.ToolCall(**c) for c in m.get("tool_calls", [])]}) for m in items]


@pytest.mark.parametrize("case", named("errors"))
def test_errors(case):
    error = ai.classify_http(case["status"], case["body"], case.get("headers"))
    assert error.code == case["code"]
    if "retry_after" in case:
        assert error.retry_after == case["retry_after"]


@pytest.mark.parametrize("size", [1, 7, 10_000])
@pytest.mark.parametrize("case", named("streams"))
def test_streams(case, size):
    reader, events, error = StreamReader(case["dialect"]), [], None
    try:
        for i in range(0, len(case["input"]), size):
            events += reader.feed(case["input"][i:i + size])
        events += reader.end()
    except AiError as exc:
        error = exc.code
        events += getattr(exc, "events", [])
    joined = {kind: "".join(e.text for e in events if e.kind == kind) for kind in ("text", "reasoning")}
    data = {e.kind: e.data for e in events if e.kind in ("usage", "timings", "finish")}
    assert error == case.get("error")
    assert joined["text"] == case["text"]
    assert joined["reasoning"] == case.get("reasoning", "")
    if error is None:
        assert data["finish"]["reason"] == case["finish"]
        assert data.get("usage", {}) == case.get("usage", {})
        assert data.get("timings", {}) == case.get("timings", {})
        calls = [{k: v for k, v in vars(c).items() if v is not None} for e in events for c in e.tool_calls]
        assert calls == case.get("tools", [])


@pytest.mark.parametrize("case", named("requests"))
def test_requests(case):
    conn = ai.Connection(**case["connection"])
    info = ai.ModelInfo("m", **case["info"]) if "info" in case else None

    def build():
        return build_chat(
            conn, case.get("key"), messages(case["messages"]), params=ai.Params(**case.get("params", {})), info=info,
            tools=[ai.ToolSpec(**t) for t in case.get("tools", [])], schema=case.get("schema"),
            json_mode=case.get("json_mode", False), stream=case.get("stream", True),
        )

    if "error" in case:
        with pytest.raises(AiError) as caught:
            build()
        assert caught.value.code == case["error"]
        return
    request = build()
    assert request.url == case["url"]
    assert request.headers == case["headers"]
    assert request.body == case["body"]


@pytest.mark.parametrize("case", named("models"))
def test_models(case):
    conn = ai.Connection(**case["connection"])
    models = parse_models(conn, case["list"])
    for path, data in case.get("details", {}).items():
        models = apply_details(conn, models, path, data)
    for model_id, data in case.get("show", {}).items():
        models = [apply_show(m, data) if m.id == model_id else m for m in models]
    got = [{k: v for k, v in vars(m).items() if v is not None} for m in models]
    assert got == case["models"]


def test_addresses():
    data = cases("addresses")
    for kind, raw, expected in data["base"]:
        assert ai.Connection(kind, raw).base_url == expected
    for kind, raw in data["refused"]:
        with pytest.raises(AiError):
            ai.Connection(kind, raw)
    for url, expected in data["network"]:
        assert ai.network_of_url(url) == expected, url


def test_secrets():
    data = cases("secrets")
    for case in data["cases"]:
        text, found = ai.redact(case["in"], code=case.get("code", False), known_only=case.get("known_only", False))
        assert (text.replace("[скрыто: похоже на секрет]", "[X]"), found) == (case["out"], case["found"]), case["in"]
    assert all(ai.is_secret_file(p) for p in data["files"]["secret"])
    assert not any(ai.is_secret_file(p) for p in data["files"]["open"])


def test_routing_words():
    for text, category in cases("routing")["classify"]:
        assert ai.classify(text)[0] == category, text


def test_messages_in_three_languages():
    for code in ai.errors.CODES:
        for language in ("ru", "en", "uz"):
            text = ai.message(code, language, name="LM Studio", model="qwen")
            assert text and "{" not in text


def test_answer_as_json():
    assert parse_json_answer('```json\n{"a": 1}\n```') == {"a": 1}
    assert parse_json_answer('Вот: {"a": {"b": 2}} готово') == {"a": {"b": 2}}
    for bad in ("нет", "[1]", '{"a": '):
        with pytest.raises(AiError):
            parse_json_answer(bad)
