"""Writes requests.json: what AI Code Editor, itLearn and AI IELTS really send for one typical task.

    python ai-core/kit/record.py --itlearn <checkout> --ielts <checkout>

The prompts are built by the applications' own code, taken from the given checkouts, with made-up
input. The request is caught just before it would leave. Web framework and database are replaced by
empty stand-ins: the code that builds prompts does not use them. Needs only pydantic.
"""

import argparse
import asyncio
import json
import subprocess
import sys
from importlib.machinery import ModuleSpec
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pydantic

HERE = Path(__file__).resolve().parent
EDITOR = HERE.parents[1]
# `app.db` and `app.models` describe tables; e-mail addresses are not checked here.
STAND_INS = {"sqlalchemy", "fastapi", "httpx", "pydantic_settings", "asyncpg", "jwt", "argon2", "yaml", "bcrypt", "passlib"}
# Planted in the input of AI Code Editor: a key that must not be in what it sends. Not a real one.
FAKE_KEY = "sk-or-v1-" + "0123456789abcdef" * 4


class StandIn:
    """An empty module for every package in STAND_INS, and for `app.db` and `app.models`."""

    def find_spec(self, name, path=None, target=None):
        if name.split(".")[0] in STAND_INS or name in ("app.db", "app.models"):
            return ModuleSpec(name, self, is_package=True)
        return None

    def create_module(self, spec):
        module = MagicMock(name=spec.name)
        module.__path__, module.__spec__ = [], spec
        if spec.name == "pydantic_settings":
            module.BaseSettings = pydantic.BaseModel
            module.SettingsConfigDict = lambda **_: pydantic.ConfigDict(extra="ignore")
        return module

    def exec_module(self, module):
        pass


def use(app: Path) -> str:
    """Makes `import app` mean this application; returns its commit."""
    for name in [n for n in sys.modules if n == "app" or n.startswith("app.")]:
        del sys.modules[name]
    sys.path[:] = [p for p in sys.path if not p.endswith("backend")]
    sys.path.insert(0, str(app / "backend"))
    return subprocess.run(["git", "-C", app, "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()


class Caught(Exception):
    pass


def catch(build) -> dict:
    """Runs an application's function up to its call of the model and returns what it wanted to send."""
    from app.services import ai

    seen = {}

    async def complete_json(messages, *, feature, user_id, temperature=0.2, max_tokens=3000):
        seen.update(messages=messages, temperature=temperature, max_tokens=max_tokens, json=True)
        raise Caught

    ai.complete_json = complete_json
    try:
        asyncio.run(build())
    except Caught:
        return {**seen, "thinking_room": ai.THINKING_ROOM}
    raise SystemExit("the application did not ask the model")


def editor() -> dict:
    commit = use(EDITOR)
    from app.schemas import ChatIn
    from app.services.ai_context import build_messages

    file = lambda path, content: SimpleNamespace(path=path, content=content, is_dir=False)  # noqa: E731
    files = [
        file("main.py", "from stats import average\n\nprint(average([]))\n"),
        file("stats.py", 'def average(numbers):\n    """Average of the numbers, 0 for an empty list."""\n    return sum(numbers) / len(numbers)\n'),
        file(".env", f"OPENROUTER_API_KEY={FAKE_KEY}\n"),
    ]
    data = ChatIn(
        message="Программа падает на пустом списке. Исправь stats.py.", mode="fix", model="lmstudio:x", active_path="stats.py",
        terminal_output=f"key {FAKE_KEY}\nZeroDivisionError: division by zero",
    )
    project = SimpleNamespace(name="Проверка", runtime="python", description="")
    messages, _ = build_messages(project, files, data, [])
    assert FAKE_KEY not in json.dumps(messages)
    return {"commit": commit, "messages": messages, "temperature": data.temperature, "code": True}


def itlearn(app: Path) -> dict:
    commit = use(app)
    from app.services import tutor

    async def profile(db, user):
        return "self-assessed level: beginner; platform level 2 (150 XP); preferred language: python; mastery: just starting"

    tutor.profile = profile
    task = SimpleNamespace(
        title="Сумма чётных", difficulty="easy", statement="Напишите функцию `sum_even(numbers)`, которая возвращает сумму чётных чисел списка.",
        spec={"function": "sum_even"}, tests=[{"args": [[1, 2, 3, 4]], "expected": 6}, {"args": [[]], "expected": 0}],
    )
    code = "def sum_even(numbers):\n    total = 0\n    for n in numbers:\n        if n % 2 == 1:\n            total += n\n    return total\n"
    result = {"status": "failed", "passed": 1, "total": 2, "tests": [{"name": "1", "passed": False, "input": "[1, 2, 3, 4]", "expected": 6, "actual": 4}]}
    user = SimpleNamespace(id=None)
    return {"commit": commit, "known_only": True, **catch(lambda: tutor.analyze(None, user, task, "python", code, result, False))}


ESSAY = """Some people think that children should learn to program computers at primary school, while others believe it is too early. In my opinion, programming can be useful for young pupils if it is taught in a right way.

On the one hand, there is many reasons to wait. Small children need to learn reading, writing and mathematics first, and a school day is not endless. If the teachers adds one more subject, the pupils will have less time for sport and for playing with friends, which are very important for their health. Moreover, not every school have enough computers or teachers who know programming good.

On the other hand, simple programming teaches children to think step by step. When a pupil writes a small program that moves a robot, he must to divide the task into parts and to check his mistakes. This skill helps in mathematics and even in daily life. For example, in my school we had a club where children of nine years old made simple games, and they became more patient and confident.

In conclusion, I believe that primary schools should offer programming, but only as a game-like activity for one hour in a week. In this way children can get the advantages without to lose the time for the basic subjects."""


def ielts(app: Path) -> dict:
    commit = use(app)
    from app.services import evaluation

    task = {
        "task_type": 2, "min_words": 250,
        "prompt": "Some people think that children should learn to program computers at primary school. Others believe it is too early. Discuss both views and give your own opinion.",
    }
    return {"commit": commit, "essay": ESSAY, **catch(lambda: evaluation.evaluate_writing(task, "Essay", "academic", ESSAY, user_id=None, native_language=None))}


pydantic.EmailStr = str  # its checker is one more package
args = argparse.ArgumentParser()
args.add_argument("--itlearn", type=Path, required=True)
args.add_argument("--ielts", type=Path, required=True)
options = args.parse_args()
sys.meta_path.insert(0, StandIn())
out = {"editor": editor(), "itlearn": itlearn(options.itlearn.resolve()), "ielts": ielts(options.ielts.resolve())}
(HERE / "requests.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
print({name: (r["commit"][:7], len(json.dumps(r["messages"], ensure_ascii=False)), r["temperature"], r.get("max_tokens")) for name, r in out.items()})
