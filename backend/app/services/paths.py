import posixpath
import re

from fastapi import HTTPException, status

_BAD = re.compile(r"[\x00-\x1f\\]")


def normalize_path(raw: str) -> str:
    """Normalize a project-relative path and reject anything that escapes the project root."""
    path = raw.strip().replace("\\", "/")
    if not path or _BAD.search(path):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Недопустимый путь")
    if any(seg == ".." for seg in path.split("/")):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Недопустимый путь")
    path = posixpath.normpath("/" + path).lstrip("/")
    parts = path.split("/")
    if not path or path == "." or any(p in ("", ".", "..") for p in parts):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Недопустимый путь")
    if any(len(p) > 255 for p in parts):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Слишком длинное имя")
    return path


def parent_dirs(path: str) -> list[str]:
    parts = path.split("/")[:-1]
    return ["/".join(parts[: i + 1]) for i in range(len(parts))]


def language_for(path: str) -> str:
    ext = posixpath.splitext(path)[1].lower()
    return {
        ".py": "python",
        ".js": "javascript",
        ".mjs": "javascript",
        ".cjs": "javascript",
        ".jsx": "javascript",
        ".ts": "typescript",
        ".tsx": "typescript",
        ".json": "json",
        ".md": "markdown",
        ".html": "html",
        ".css": "css",
        ".sh": "shell",
        ".yml": "yaml",
        ".yaml": "yaml",
        ".sql": "sql",
        ".go": "go",
        ".rs": "rust",
        ".java": "java",
        ".toml": "toml",
    }.get(ext, "plaintext")
