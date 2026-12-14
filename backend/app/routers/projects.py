import io
import re
import uuid
import zipfile

from fastapi import APIRouter, Depends, HTTPException, UploadFile, status
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..db import get_db
from ..models import File, Project, User
from ..schemas import ProjectCreate, ProjectOut, ProjectUpdate
from ..security import get_current_user, get_owned_project
from ..services.files import list_files, upsert_file
from ..services.templates import TEMPLATES

router = APIRouter(prefix="/api/projects", tags=["projects"])


def _out(project: Project, file_count: int = 0) -> ProjectOut:
    out = ProjectOut.model_validate(project)
    out.file_count = file_count
    return out


@router.get("", response_model=list[ProjectOut])
async def list_projects(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    counts = (
        select(File.project_id, func.count().label("n"))
        .where(File.is_dir.is_(False))
        .group_by(File.project_id)
        .subquery()
    )
    rows = await db.execute(
        select(Project, func.coalesce(counts.c.n, 0))
        .outerjoin(counts, counts.c.project_id == Project.id)
        .where(Project.owner_id == user.id)
        .order_by(Project.updated_at.desc())
    )
    return [_out(p, n) for p, n in rows.all()]


@router.post("", response_model=ProjectOut, status_code=201)
async def create_project(data: ProjectCreate, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    runtime = data.runtime
    if data.template == "node":
        runtime = "node"
    project = Project(owner_id=user.id, name=data.name.strip(), description=data.description, runtime=runtime)
    db.add(project)
    await db.flush()
    files = TEMPLATES.get(data.template, {})
    for path, content in files.items():
        await upsert_file(db, project.id, path, content)
    await db.commit()
    await db.refresh(project)
    return _out(project, len(files))


@router.get("/{project_id}", response_model=ProjectOut)
async def get_project(project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    n = await db.scalar(
        select(func.count()).select_from(File).where(File.project_id == project.id, File.is_dir.is_(False))
    )
    return _out(project, n or 0)


@router.patch("/{project_id}", response_model=ProjectOut)
async def update_project(data: ProjectUpdate, project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    for key, value in data.model_dump(exclude_none=True).items():
        setattr(project, key, value.strip() if isinstance(value, str) and key == "name" else value)
    await db.commit()
    await db.refresh(project)
    return _out(project)


@router.delete("/{project_id}", status_code=204)
async def delete_project(project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    await db.delete(project)
    await db.commit()


def _slug(name: str) -> str:
    slug = re.sub(r"[^\w.-]+", "-", name, flags=re.UNICODE).strip("-")
    return slug or "project"


@router.get("/{project_id}/export")
async def export_zip(project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    files = await list_files(db, project.id)
    buf = io.BytesIO()
    root = _slug(project.name)
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(f"{root}/", "")
        for f in files:
            if f.is_dir:
                zf.writestr(f"{root}/{f.path}/", "")
            else:
                zf.writestr(f"{root}/{f.path}", f.content)
    buf.seek(0)
    filename = f"{root}.zip"
    ascii_name = filename.encode("ascii", "ignore").decode() or "project.zip"
    from urllib.parse import quote

    headers = {"Content-Disposition": f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(filename)}"}
    return StreamingResponse(buf, media_type="application/zip", headers=headers)


@router.post("/import-zip", response_model=ProjectOut, status_code=201)
async def import_zip(upload: UploadFile, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    s = get_settings()
    raw = await upload.read(s.max_import_bytes + 1)
    if len(raw) > s.max_import_bytes:
        raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Архив слишком большой")
    try:
        zf = zipfile.ZipFile(io.BytesIO(raw))
    except zipfile.BadZipFile as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Это не ZIP-архив") from exc
    names = [i for i in zf.infolist() if not i.is_dir() and "__MACOSX" not in i.filename]
    # Strip a single common top-level folder (typical for exported archives).
    prefix = ""
    tops = {n.filename.split("/", 1)[0] for n in names if "/" in n.filename}
    if len(tops) == 1 and all("/" in n.filename for n in names):
        prefix = tops.pop() + "/"
    name = (prefix.rstrip("/") or (upload.filename or "imported").rsplit(".", 1)[0])[:120] or "imported"
    project = Project(owner_id=user.id, name=name, runtime="python")
    db.add(project)
    await db.flush()
    total = 0
    imported = 0
    for info in names:
        if info.file_size > s.max_file_bytes:
            continue
        total += info.file_size
        if total > s.max_import_bytes:
            raise HTTPException(status.HTTP_413_REQUEST_ENTITY_TOO_LARGE, "Распакованный архив слишком большой")
        data = zf.read(info)
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            continue  # binary files are skipped: the editor stores text only
        if "\x00" in text:
            continue
        try:
            await upsert_file(db, project.id, info.filename[len(prefix):], text)
        except HTTPException as exc:
            if exc.status_code == status.HTTP_413_REQUEST_ENTITY_TOO_LARGE:
                raise
            continue  # unsafe or conflicting path (e.g. "../x"): skip the entry, keep the rest
        imported += 1
    if any(n.filename.endswith("package.json") for n in names):
        project.runtime = "node"
    await db.commit()
    await db.refresh(project)
    return _out(project, imported)


@router.post("/{project_id}/duplicate", response_model=ProjectOut, status_code=201)
async def duplicate(project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    copy = Project(
        id=uuid.uuid4(), owner_id=project.owner_id, name=f"{project.name} (копия)"[:120],
        description=project.description, runtime=project.runtime,
    )
    db.add(copy)
    await db.flush()
    files = await list_files(db, project.id)
    for f in files:
        db.add(File(project_id=copy.id, path=f.path, is_dir=f.is_dir, content=f.content))
    await db.commit()
    await db.refresh(copy)
    return _out(copy, sum(1 for f in files if not f.is_dir))
