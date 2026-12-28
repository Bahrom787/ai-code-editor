"""Secrets never reach the AI provider: .env-like files are skipped, key-looking values masked."""

from types import SimpleNamespace

from app.schemas import ChatIn
from app.services.ai_context import build_messages
from app.services.secrets_filter import HIDDEN, is_sensitive_path, redact

KEY = "sk-or-v1-" + "a1b2c3d4" * 6
GH = "ghp_" + "Z" * 36


def _file(path, content):
    return SimpleNamespace(path=path, content=content, is_dir=False)


def test_sensitive_names():
    for p in (".env", "app/.env.production", "deploy/key.pem", "id_ed25519", ".npmrc", "config/secrets.yaml"):
        assert is_sensitive_path(p), p
    for p in (".env.example", "main.py", "src/token_utils.py", "README.md"):
        assert not is_sensitive_path(p), p


def test_redact_keeps_code_readable():
    code = 'token = get_token()\nmax_tokens = 4096\npassword = form["password"]\n'
    assert redact(code) == code
    out = redact(f'OPENROUTER_API_KEY={KEY}\nclient = Client("{GH}")\n')
    assert KEY not in out and GH not in out and out.count(HIDDEN) == 2


def test_redact_unknown_bearer_token():
    assert "q7Xk" not in redact("curl -H 'Authorization: Bearer q7XkP0aa11bb22cc33dd44'")
    assert redact("Bearer tokens are sent in a header") == "Bearer tokens are sent in a header"


def test_key_cut_by_the_terminal_window_is_still_hidden():
    """Only the last 8000 characters are sent: a key across that edge must be masked first."""
    project = SimpleNamespace(name="demo", runtime="python", description=f"ключ {KEY}")
    tail = "x" * (8000 - 30)
    data = ChatIn(message="?", mode="chat", model="test/model-a", terminal_output=f"start {KEY}\n{tail}")
    messages, _ = build_messages(project, [], data, [])
    text = "\n".join(m["content"] for m in messages)
    assert KEY[-25:] not in text and KEY not in text


def test_prompt_has_no_secrets():
    project = SimpleNamespace(name="demo", runtime="python", description="")
    files = [
        _file(".env", f"OPENROUTER_API_KEY={KEY}\n"),
        _file("main.py", f'API_KEY = "{KEY}"\nprint("hi")\n'),
        _file("notes.txt", "nothing secret here"),
    ]
    data = ChatIn(message=f"почему не работает {GH}", mode="chat", model="test/model-a", active_path=".env",
                  selection=f"KEY={KEY}", terminal_output=f"Authorization: Bearer {GH}")
    messages, included = build_messages(project, files, data, [{"role": "user", "content": KEY}])
    text = "\n".join(m["content"] for m in messages)
    assert KEY not in text and GH not in text
    assert ".env" not in included and "main.py" in included and "notes.txt" in included
    assert 'print("hi")' in text and "могут содержать секреты" in text
