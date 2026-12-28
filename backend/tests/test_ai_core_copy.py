"""app/ai_core is a copy of ai-core/ and must not be edited here."""

import hashlib
import json
from pathlib import Path

COPY = Path(__file__).parents[1] / "app" / "ai_core"


def test_the_copy_is_unchanged():
    files = json.loads((COPY / "MANIFEST.json").read_text(encoding="utf-8"))["files"]
    for name, expected in files.items():
        text = (COPY / name).read_text(encoding="utf-8")  # reading turns CRLF into LF
        assert hashlib.sha256(text.encode()).hexdigest() == expected, f"{name} was edited in the copy: change ai-core/ and run ai-core/tools/sync.mjs"
    assert {p.relative_to(COPY).as_posix() for p in COPY.rglob("*") if p.suffix in (".py", ".json")} == {*files, "MANIFEST.json"}
