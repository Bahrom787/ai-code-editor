import uuid

from fastapi import HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..models import File
from .paths import normalize_path, parent_dirs


async def list_files(db: AsyncSession, project_id: uuid.UUID) -> list[File]:
    rows = await db.scalars(select(File).where(File.project_id == project_id).order_by(File.path))
    return list(rows)


async def get_file(db: AsyncSession, project_id: uuid.UUID, path: str) -> File | None:
    return await db.scalar(select(File).where(File.project_id == project_id, File.path == path))


async def ensure_dirs(db: AsyncSession, project_id: uuid.UUID, path: str) -> None:
    for d in parent_dirs(path):
        existing = await get_file(db, project_id, d)
        if existing is None:
            db.add(File(project_id=project_id, path=d, is_dir=True, content=""))
        elif not existing.is_dir:
            raise HTTPException(status.HTTP_409_CONFLICT, f"«{d}» — это файл, а не папка")
    await db.flush()


async def count_files(db: AsyncSession, project_id: uuid.UUID) -> int:
    return await db.scalar(select(func.count()).select_from(File).where(File.project_id == project_id)) or 0


def check_size(content: str) -> None:
    """Validate text content: PostgreSQL text columns cannot hold NUL, and files are size-limited."""
    if "\x00" in content:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Файл содержит нулевые байты: поддерживаются только текстовые файлы")
    if len(content.encode("utf-8")) > get_settings().max_file_bytes:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Файл слишком большой")


async def upsert_file(db: AsyncSession, project_id: uuid.UUID, raw_path: str, content: str) -> File:
    """Create or overwrite a text file (used by templates, imports and AI-applied changes)."""
    path = normalize_path(raw_path)
    check_size(content)
    existing = await get_file(db, project_id, path)
    if existing is not None:
        if existing.is_dir:
            raise HTTPException(status.HTTP_409_CONFLICT, f"«{path}» — это папка")
        if existing.content != content:
            existing.content = content
            existing.version += 1
        return existing
    if await count_files(db, project_id) >= get_settings().max_project_files:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Слишком много файлов в проекте")
    await ensure_dirs(db, project_id, path)
    f = File(project_id=project_id, path=path, is_dir=False, content=content)
    db.add(f)
    await db.flush()
    return f
