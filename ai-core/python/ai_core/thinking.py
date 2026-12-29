"""What local models write into the text of an answer instead of the proper fields.

Qwen, DeepSeek-R1 and others may write their thinking between <think> and </think>, and a tool call
as JSON between <tool_call> and </tool_call>, when the server does not separate them. `Unwrap` takes
both out of a stream that arrives in arbitrary pieces. Taken from LIFEOS (localtext.py).
"""

import json
import re

from .model import ToolCall

BLOCKS = {"<think>": "</think>", "<tool_call>": "</tool_call>"}


class Unwrap:
    def __init__(self) -> None:
        self._held = ""  # may be the start of a tag
        self._inside: str | None = None
        self._block = ""
        # Thinking comes first. Once real text was shown, "<think>" is just text.
        self._answering = False
        self.calls: list[ToolCall] = []
        self.thought_calls: list[ToolCall] = []  # used only when there is no other call

    def feed(self, piece: str) -> tuple[str, str]:
        """Returns (text for the reader, thinking) of the next piece."""
        self._held += piece
        shown = thought = ""
        while self._held:
            if self._inside:
                closing = BLOCKS[self._inside]
                end = self._held.find(closing)
                cut = end if end >= 0 else len(self._held) - _partial(self._held, closing)
                part, self._held = self._held[:cut], self._held[cut:]
                self._block += part
                if self._inside == "<think>":
                    thought += part
                if end < 0:
                    break
                self._held = self._held[len(closing):]
                self._close()
                continue
            tags = [tag for tag in BLOCKS if tag != "<think>" or not self._answering]
            found = min(((self._held.find(tag), tag) for tag in tags if tag in self._held), default=(-1, None))
            start, tag = found
            if tag == "<think>" and self._held[:start].strip():
                self._answering = True  # text before it: not thinking
                continue
            if tag:
                shown += self._held[:start]
                self._held = self._held[start + len(tag):]
                self._inside, self._block = tag, ""
                continue
            keep = max(_partial(self._held, tag) for tag in tags)
            shown += self._held[: len(self._held) - keep]
            self._held = self._held[len(self._held) - keep:]
            break
        if shown.strip():
            self._answering = True
        return shown, thought

    def finish(self) -> str:
        """The stream is over: an unfinished tool call is still read, a held-back piece of text is text."""
        rest, self._held = self._held, ""
        if self._inside:
            self._block += rest
            self._close()
            return ""
        return rest

    def _close(self) -> None:
        if self._inside == "<tool_call>":
            _add(self.calls, self._block)
        else:
            for inner in re.findall(r"<tool_call>(.*?)</tool_call>", self._block, re.S):
                _add(self.thought_calls, inner)
        self._inside, self._block = None, ""


def _partial(text: str, tag: str) -> int:
    """How many characters at the end of `text` are the beginning of `tag`."""
    return next((n for n in range(min(len(tag) - 1, len(text)), 0, -1) if text.endswith(tag[:n])), 0)


def parse_arguments(raw: object) -> dict:
    if isinstance(raw, dict):
        return raw
    try:
        value = json.loads(str(raw or "") or "{}")
    except ValueError:
        value = None
    return value if isinstance(value, dict) else {"_invalid_json": str(raw)[:500]}


def _add(calls: list[ToolCall], block: str) -> None:
    match = re.search(r"\{.*\}", block, re.S)
    try:
        data = json.loads(match.group(0)) if match else None
    except ValueError:
        return
    if isinstance(data, dict) and isinstance(data.get("name"), str):
        arguments = parse_arguments(data.get("arguments", data.get("parameters", {})))
        calls.append(ToolCall(f"text_call_{len(calls)}", data["name"], arguments))
