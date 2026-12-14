from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..db import get_db
from ..models import File, Project
from ..schemas import FileCreate, FileMeta, FileMove, FileOut, FileUpdate, SearchHit
from ..security import get_owned_project
from ..services.files import check_size, count_files, ensure_dirs, get_file, list_files
from ..services.paths import normalize_path

router = APIRouter(prefix="/api/projects/{project_id}/files", tags=["files"])


def _meta(f: File) -> FileMeta:
    m = FileMeta.model_validate(f)
    m.size = 0 if f.is_dir else len(f.content.encode("utf-8"))
    return m


def _full(f: File) -> FileOut:
    return FileOut(**_meta(f).model_dump(), content=f.content)


def _touch(project: Project) -> None:
    project.updated_at = datetime.now(UTC)


@router.get("", response_model=list[FileMeta])
async def tree(project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    return [_meta(f) for f in await list_files(db, project.id)]


@router.get("/content", response_model=FileOut)
async def read_file(path: str = Query(...), project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    f = await get_file(db, project.id, normalize_path(path))
    if f is None or f.is_dir:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Файл не найден")
    return _full(f)


@router.post("", response_model=FileOut, status_code=201)
async def create(data: FileCreate, project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    path = normalize_path(data.path)
    if await get_file(db, project.id, path) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "Файл или папка с таким именем уже есть")
    if await count_files(db, project.id) >= get_settings().max_project_files:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Слишком много файлов в проекте")
    if not data.is_dir:
        check_size(data.content)
    await ensure_dirs(db, project.id, path)
    f = File(project_id=project.id, path=path, is_dir=data.is_dir, content="" if data.is_dir else data.content)
    db.add(f)
    _touch(project)
    await db.commit()
    await db.refresh(f)
    return _full(f)


@router.put("/content", response_model=FileMeta)
async def save(
    data: FileUpdate,
    path: str = Query(...),
    project: Project = Depends(get_owned_project),
    db: AsyncSession = Depends(get_db),
):
    path = normalize_path(path)
    check_size(data.content)
    f = await get_file(db, project.id, path)
    if f is None:
        # Saving a file that does not exist yet creates it (used by "apply AI change" for new files).
        await ensure_dirs(db, project.id, path)
        f = File(project_id=project.id, path=path, is_dir=False, content=data.content)
        db.add(f)
    else:
        if f.is_dir:
            raise HTTPException(status.HTTP_409_CONFLICT, "Это папка")
        if data.base_version is not None and data.base_version != f.version:
            raise HTTPException(
                status.HTTP_409_CONFLICT,
                detail={"message": "Файл изменён в другом месте", "version": f.version},
            )
        if f.content != data.content:
            f.content = data.content
            f.version += 1
    _touch(project)
    await db.commit()
    await db.refresh(f)
    return _meta(f)


@router.post("/move", response_model=list[FileMeta])
async def move(
    data: FileMove,
    path: str = Query(...),
    project: Project = Depends(get_owned_project),
    db: AsyncSession = Depends(get_db),
):
    src = normalize_path(path)
    dst = normalize_path(data.new_path)
    if src == dst:
        return [_meta(f) for f in await list_files(db, project.id)]
    f = await get_file(db, project.id, src)
    if f is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Не найдено")
    if dst.startswith(src + "/"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Нельзя переместить папку внутрь самой себя")
    if await get_file(db, project.id, dst) is not None:
        raise HTTPException(status.HTTP_409_CONFLICT, "По новому пути уже что-то есть")
    await ensure_dirs(db, project.id, dst)
    if f.is_dir:
        children = await db.scalars(
            select(File).where(File.project_id == project.id, File.path.startswith(src + "/", autoescape=True))
        )
        for child in children:
            child.path = dst + child.path[len(src):]
    f.path = dst
    _touch(project)
    await db.commit()
    return [_meta(x) for x in await list_files(db, project.id)]


@router.delete("", status_code=204)
async def delete(path: str = Query(...), project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    p = normalize_path(path)
    f = await get_file(db, project.id, p)
    if f is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Не найдено")
    if f.is_dir:
        children = await db.scalars(
            select(File).where(File.project_id == project.id, File.path.startswith(p + "/", autoescape=True))
        )
        for child in children:
            await db.delete(child)
    await db.delete(f)
    _touch(project)
    await db.commit()


@router.get("/search", response_model=list[SearchHit])
async def search(
    q: str = Query(..., min_length=1, max_length=200),
    case: bool = False,
    project: Project = Depends(get_owned_project),
    db: AsyncSession = Depends(get_db),
):
    cond = File.content.contains(q, autoescape=True) if case else File.content.icontains(q, autoescape=True)
    name_cond = File.path.icontains(q, autoescape=True)
    rows = await db.scalars(
        select(File).where(File.project_id == project.id, File.is_dir.is_(False), or_(cond, name_cond)).order_by(File.path)
    )
    hits: list[SearchHit] = []
    needle = q if case else q.lower()
    for f in rows:
        found = False
        for i, line in enumerate(f.content.splitlines(), start=1):
            hay = line if case else line.lower()
            if needle in hay:
                hits.append(SearchHit(path=f.path, line=i, text=line.strip()[:240]))
                found = True
                if len(hits) >= 500:
                    return hits
        if not found:
            hits.append(SearchHit(path=f.path, line=0, text=""))
    return hits
