"""Loads the shared contract. The files are copied next to this module by tools/sync.py."""

import json
from pathlib import Path
from typing import Any

_HERE = Path(__file__).resolve().parent
_DIRS = (_HERE / "contract", _HERE.parent.parent / "contract")


def load(name: str) -> Any:
    for folder in _DIRS:
        path = folder / f"{name}.json"
        if path.is_file():
            return json.loads(path.read_text(encoding="utf-8"))
    raise FileNotFoundError(f"ai-core contract file {name}.json is missing")
