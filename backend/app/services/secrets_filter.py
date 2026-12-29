"""Keeps secrets out of what is sent to an AI provider.

Two layers:
  * files whose name says they hold secrets (.env, private keys, credential stores) are never
    sent, not even when the user opens or picks them: the model sees only that they exist;
  * in every other text that goes to the model (files, selection, terminal output, the
    message), values that look like keys or tokens are replaced with a marker.

Pattern matching cannot find every secret, so the README asks users not to keep real keys
in projects. This filter is the safety net, not a guarantee.
"""

import fnmatch
import re
from pathlib import PurePosixPath

HIDDEN = "[скрыто: похоже на секрет]"

_SENSITIVE_NAMES = (
    ".env", ".env.*", "*.env", ".envrc",
    "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore", "*.kdbx",
    "id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*",
    ".npmrc", ".pypirc", ".netrc", ".git-credentials", ".dockercfg",
    "credentials", "credentials.json", "credentials.*.json", "service-account*.json",
    "secrets.*", "secret.*", "*.secret", "*.secrets",
)
_SAFE_TEMPLATES = (".env.example", ".env.sample", ".env.template", ".env.dist", "example.env")

_TOKEN_PATTERNS = [
    re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----.*?-----END [A-Z0-9 ]*PRIVATE KEY-----", re.S),
    re.compile(r"\bsk-(?:proj-|ant-|or-v1-)?[A-Za-z0-9_\-]{20,}"),  # OpenAI, Anthropic, OpenRouter
    re.compile(r"\bgh[pousr]_[A-Za-z0-9]{30,}\b"),  # GitHub tokens
    re.compile(r"\bgithub_pat_[A-Za-z0-9_]{40,}\b"),
    re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b"),  # AWS access key id
    re.compile(r"\bxox[abpors]-[A-Za-z0-9-]{10,}\b"),  # Slack
    re.compile(r"\bAIza[0-9A-Za-z_\-]{35}\b"),  # Google API key
    re.compile(r"\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b"),  # Stripe
    re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b"),  # JWT
    re.compile(r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{20,}"),  # Authorization headers of any service
    re.compile(r"(?i)\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp)://[^\s:/@]+:[^\s@/]+@"),
]
# Secret-looking names with a literal value. Only literals: `token = get_token()` stays as is,
# so code the model reads is not mangled.
_NAME = r"[\w.-]*(?:secret|password|passwd|token|api[_-]?key|access[_-]?key|private[_-]?key)[\w.-]*"
_QUOTED = re.compile(r"""(?i)(\b""" + _NAME + r"""["']?\s*[:=]\s*)(["'])([^"'\s]{8,})\2""")
_ENV_LINE = re.compile(  # KEY=value lines of .env-style files: upper-case names only
    r"""(?m)^(\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|PASSWORD|PASSWD|TOKEN|API_KEY|ACCESS_KEY|PRIVATE_KEY)[A-Z0-9_]*\s*=\s*)"""
    r"""([^\s"'#()]{8,})\s*$"""
)


def is_sensitive_path(path: str) -> bool:
    name = PurePosixPath(path).name.lower()
    if name in _SAFE_TEMPLATES:
        return False
    return any(fnmatch.fnmatchcase(name, pattern) for pattern in _SENSITIVE_NAMES)


def redact(text: str) -> str:
    if not text:
        return text
    for pattern in _TOKEN_PATTERNS:
        text = pattern.sub(HIDDEN, text)
    text = _QUOTED.sub(lambda m: m.group(1) + m.group(2) + _hide(m.group(3)) + m.group(2), text)
    return _ENV_LINE.sub(lambda m: m.group(1) + _hide(m.group(2)), text)


def _hide(value: str) -> str:
    return value if HIDDEN in value else HIDDEN
