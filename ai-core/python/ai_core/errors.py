"""One set of error codes for every provider. Applications show `message(...)` or their own words."""

import json
import re

from .data import load

_MESSAGES: dict = load("messages")
RULES: dict = load("classify")
_TEXT = [(code, re.compile(pattern, re.I)) for code, pattern in RULES["text"]]
CODES = tuple(_MESSAGES)


class AiError(Exception):
    def __init__(self, code: str, detail: str = "", *, status: int | None = None, retry_after: float | None = None,
                 never_sent: bool = False) -> None:
        super().__init__(f"{code}: {detail}" if detail else code)
        self.code = code if code in _MESSAGES else "unknown"
        self.detail = detail[:300]  # the server's own words, cut short
        self.status = status
        self.retry_after = retry_after
        self.never_sent = never_sent  # the server was not reached: nothing left this computer

    @property
    def retryable(self) -> bool:
        return bool(_MESSAGES[self.code]["retry"])


def message(error: "AiError | str", language: str = "ru", **values: str) -> str:
    entry = _MESSAGES[error if isinstance(error, str) else error.code]
    text = entry.get(language) or entry["en"]
    for key in ("name", "model"):
        text = text.replace("{%s}" % key, values.get(key) or "?")
    return text


def body_error(body: str) -> tuple[str | None, str]:
    """The machine-readable code and the text of an error body, whatever its shape."""
    text = body.strip()
    try:
        data = json.loads(text)
    except ValueError:
        return None, " ".join(re.sub(r"<[^>]+>", " ", text).split())[:300]
    return error_of(data) or (None, text[:300])


def error_of(data: object) -> tuple[str | None, str] | None:
    if isinstance(data, list) and data:
        data = data[0]  # Gemini wraps some errors in a list
    if not isinstance(data, dict):
        return None
    err = data.get("error")
    if err is None and data.get("choices") is None and (isinstance(data.get("message"), str) or isinstance(data.get("detail"), str)):
        return None, str(data.get("message") or data.get("detail"))[:300]
    if not err:
        return None
    if isinstance(err, str):
        return None, err[:300]
    if not isinstance(err, dict):
        return None, str(err)[:300]
    meta = err.get("metadata") if isinstance(err.get("metadata"), dict) else {}
    details = err.get("details") if isinstance(err.get("details"), dict) else {}
    if meta.get("limit_usd") is not None or meta.get("limit_source"):
        return "insufficient_quota", str(err.get("message") or "")[:300]
    known = next((str(c) for c in (err.get("code"), meta.get("error_type"), details.get("error_code"), err.get("type"))
                  if isinstance(c, str) and c in RULES["codes"]), None)
    return known or (str(err["code"]) if isinstance(err.get("code"), str) else None), str(err.get("message") or "")[:300]


def classify_text(text: str) -> str | None:
    text = text.replace("’", "'")
    return next((code for code, pattern in _TEXT if pattern.search(text)), None)


def retry_after_seconds(value: str | None) -> float | None:
    try:
        seconds = float(value) if value else None
    except ValueError:
        return None  # an HTTP date: treated as not given
    return seconds if seconds is not None and seconds >= 0 else None


def classify_http(status: int, body: str, headers: dict[str, str] | None = None) -> AiError:
    code, text = body_error(body)
    wait = retry_after_seconds({k.lower(): v for k, v in (headers or {}).items()}.get("retry-after"))
    if status == 401:
        found = "unauthorized"
    elif status == 402:
        found = "no-credits"
    else:
        found = (RULES["codes"].get(code or "") or classify_text(text) or RULES["status"].get(str(status))
                 or ("server" if status >= 500 else "bad-request"))
    return AiError(found, text or f"HTTP {status}", status=status, retry_after=wait)
