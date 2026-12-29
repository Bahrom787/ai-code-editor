"""Builds the prompt: project tree, relevant files, diagnostics and terminal output."""

from ..config import get_settings
from ..models import File, Project
from ..schemas import ChatIn
from .paths import language_for
from .secrets_filter import HIDDEN, is_sensitive_path, redact

EDIT_FORMAT = f"""
Когда предлагаешь изменить или создать файл, ОБЯЗАТЕЛЬНО выдавай ПОЛНОЕ новое содержимое файла
в отдельном блоке кода, у которого в строке открытия указан путь:

```python path=src/example.py
... полное содержимое файла ...
```

Правила:
- путь относительный от корня проекта, как в дереве файлов;
- один блок = один файл, всегда целиком (без «...» и без пропусков), иначе изменения нельзя применить;
- если в содержимом есть ``` — открывай и закрывай блок четырьмя обратными кавычками ````;
- обычные примеры кода без path= пользователь применить не сможет — используй их только для иллюстраций;
- перед блоками кратко объясни, что и почему меняешь;
- метка «{HIDDEN}» значит, что значение скрыто от тебя; не выдавай целиком файлы с такой меткой,
  иначе секрет в файле будет затёрт, а опиши нужное изменение словами.
""".strip()

MODE_INSTRUCTIONS = {
    "chat": "Отвечай на вопрос пользователя по проекту. Если нужно менять код — используй формат правок.",
    "explain": "Объясни выбранный код или файл: что он делает, как устроен, на что обратить внимание. Код не меняй, если не просят.",
    "refactor": "Проведи рефакторинг: улучши читаемость, структуру и надёжность без изменения поведения. Верни правки в формате правок.",
    "fix": (
        "Найди и исправь ошибки. Используй диагностику редактора и вывод терминала, если они есть. "
        "Назови причину каждой ошибки и верни исправленные файлы в формате правок."
    ),
    "generate": "Сгенерируй код по описанию пользователя. Новые и изменённые файлы верни в формате правок.",
    "tests": "Напиши тесты для выбранного кода. Верни файлы тестов в формате правок.",
}


def _fence(content: str) -> str:
    return "````" if "```" in content else "```"


def build_messages(
    project: Project, files: list[File], data: ChatIn, history: list[dict], max_chars: int | None = None
) -> tuple[list[dict], list[str]]:
    """Returns chat messages for the model and the list of file paths included as context.
    `max_chars` is the room for project files; a model with a small context gets less."""
    budget = max_chars or get_settings().ai_max_context_chars
    by_path = {f.path: f for f in files if not f.is_dir}

    tree_lines = [("📁 " if f.is_dir else "") + f.path for f in files][:800]
    tree = "\n".join(tree_lines) or "(пусто)"

    # Priority: active file, explicit context files, then small remaining files while budget allows.
    ordered: list[str] = []
    for p in [data.active_path, *data.context_paths]:
        if p and p in by_path and p not in ordered:
            ordered.append(p)
    rest = sorted((p for p in by_path if p not in ordered), key=lambda p: len(by_path[p].content))
    included: list[str] = []
    blocks: list[str] = []
    hidden: list[str] = []
    used = len(tree)
    for i, p in enumerate(ordered + rest):
        if is_sensitive_path(p):
            # .env, keys, credential stores: never sent, even when opened or picked by the user.
            hidden.append(p)
            continue
        content = redact(by_path[p].content)
        explicit = i < len(ordered)
        if not explicit and (len(content) > 20_000 or used > budget * 0.6):
            continue
        if used + len(content) > budget:
            if explicit:
                content = content[: max(0, budget - used)] + "\n... (файл обрезан)"
            else:
                continue
        fence = _fence(content)
        blocks.append(f"{fence}{language_for(p)} path={p}\n{content}\n{fence}")
        included.append(p)
        used += len(content) + len(p) + 20

    system = "\n\n".join(
        [
            "Ты — ИИ-ассистент программиста внутри веб-редактора кода (как Cursor). "
            "Отвечай на языке пользователя, по делу, с примерами кода.",
            f"Проект: «{project.name}». Среда выполнения по умолчанию: {project.runtime}."
            + (f"\nОписание: {redact(project.description)}" if project.description else ""),
            "Задача: " + MODE_INSTRUCTIONS[data.mode],
            EDIT_FORMAT,
            "Дерево файлов проекта:\n" + tree,
        ]
    )

    context_parts = []
    if hidden:
        context_parts.append(
            "Эти файлы могут содержать секреты, их содержимое не передаётся: " + ", ".join(hidden[:50])
        )
    if blocks:
        context_parts.append("Содержимое файлов проекта (актуальная версия):\n\n" + "\n\n".join(blocks))
    if data.active_path:
        context_parts.append(f"Сейчас открыт файл: {data.active_path}")
    if data.selection:
        context_parts.append(
            f"Выделенный фрагмент в {data.active_path or 'редакторе'}:\n```\n{redact(data.selection)}\n```"
        )
    if data.diagnostics:
        diag = "\n".join(f"- {d.path}:{d.line} [{d.severity}] {redact(d.message)}" for d in data.diagnostics[:100])
        context_parts.append("Диагностика редактора:\n" + diag)
    if data.terminal_output:
        context_parts.append("Последний вывод терминала:\n```\n" + redact(data.terminal_output)[-8000:] + "\n```")

    messages: list[dict] = [{"role": "system", "content": system}]
    if context_parts:
        messages.append({"role": "user", "content": "Контекст проекта:\n\n" + "\n\n".join(context_parts), "pinned": True, "shrinkable": True})
        messages.append({"role": "assistant", "content": "Контекст получил. Чем помочь?", "pinned": True})
    # Recent history (without previous context dumps), trimmed to keep within budget.
    hist_budget = 30_000
    trimmed: list[dict] = []
    for m in reversed(history[-20:]):
        hist_budget -= len(m["content"])
        if hist_budget < 0:
            break
        trimmed.insert(0, {**m, "content": redact(m["content"])})
    messages.extend(trimmed)
    messages.append({"role": "user", "content": redact(data.message)})
    return messages, included
