import secrets
from datetime import UTC, datetime, timedelta
from typing import Literal
from urllib.parse import urlencode

import httpx
import jwt
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..db import get_db
from ..models import GitHubAccount, Project, User
from ..schemas import GitHubImportIn, GitHubPushIn, GitHubStatus, GitHubTokenIn, ProjectOut
from ..security import decrypt_secret, encrypt_secret, get_current_user, get_owned_project
from ..services import github as gh_module
from ..services.files import list_files, upsert_file
from ..services.github import GitHub

router = APIRouter(tags=["github"])
STATE_COOKIE = "ace_gh_state"


async def _account(db: AsyncSession, user: User) -> GitHubAccount | None:
    from sqlalchemy import select

    return await db.scalar(select(GitHubAccount).where(GitHubAccount.user_id == user.id))


async def _token(db: AsyncSession, user: User) -> str:
    acc = await _account(db, user)
    if acc is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "GitHub не подключён")
    return decrypt_secret(acc.token_encrypted)


async def _store(db: AsyncSession, user: User, token: str) -> GitHubAccount:
    async with GitHub(token) as gh:
        info, scopes = await gh.user()
    acc = await _account(db, user)
    if acc is None:
        acc = GitHubAccount(user_id=user.id, login=info["login"], token_encrypted=encrypt_secret(token), scopes=scopes)
        db.add(acc)
    else:
        acc.login = info["login"]
        acc.token_encrypted = encrypt_secret(token)
        acc.scopes = scopes
    await db.commit()
    return acc


@router.get("/api/github/status", response_model=GitHubStatus)
async def github_status(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    s = get_settings()
    acc = await _account(db, user)
    return GitHubStatus(connected=acc is not None, login=acc.login if acc else None, oauth_available=bool(s.github_client_id and s.github_client_secret))


@router.post("/api/github/token", response_model=GitHubStatus)
async def github_token(data: GitHubTokenIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    acc = await _store(db, user, data.token.strip())
    s = get_settings()
    return GitHubStatus(connected=True, login=acc.login, oauth_available=bool(s.github_client_id))


@router.delete("/api/github", status_code=204)
async def github_disconnect(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    acc = await _account(db, user)
    if acc is not None:
        await db.delete(acc)
        await db.commit()


@router.get("/api/github/oauth/start")
async def oauth_start(user: User = Depends(get_current_user)):
    s = get_settings()
    if not (s.github_client_id and s.github_client_secret):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "OAuth-приложение GitHub не настроено на сервере")
    nonce = secrets.token_urlsafe(24)
    state = jwt.encode(
        {"sub": str(user.id), "nonce": nonce, "exp": datetime.now(UTC) + timedelta(minutes=10)},
        s.jwt_secret,
        algorithm=s.jwt_algorithm,
    )
    url = "https://github.com/login/oauth/authorize?" + urlencode(
        {"client_id": s.github_client_id, "redirect_uri": s.github_oauth_redirect_url, "scope": "repo", "state": state}
    )
    resp = RedirectResponse(url)
    resp.set_cookie(STATE_COOKIE, nonce, max_age=600, httponly=True, samesite="lax", secure=s.cookie_secure)
    return resp


@router.get("/api/github/oauth/callback")
async def oauth_callback(
    request: Request,
    code: str,
    state: str,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    s = get_settings()
    try:
        payload = jwt.decode(state, s.jwt_secret, algorithms=[s.jwt_algorithm])
    except jwt.PyJWTError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Неверный state") from exc
    if payload.get("sub") != str(user.id) or payload.get("nonce") != request.cookies.get(STATE_COOKIE):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Неверный state")
    async with httpx.AsyncClient(timeout=20, transport=gh_module._transport) as client:
        r = await client.post(
            "https://github.com/login/oauth/access_token",
            headers={"Accept": "application/json"},
            data={
                "client_id": s.github_client_id,
                "client_secret": s.github_client_secret,
                "code": code,
                "redirect_uri": s.github_oauth_redirect_url,
            },
        )
    token = r.json().get("access_token") if r.status_code == 200 else None
    if not token:
        return RedirectResponse(f"{s.frontend_url}/projects?github=error")
    await _store(db, user, token)
    resp = RedirectResponse(f"{s.frontend_url}/projects?github=connected")
    resp.delete_cookie(STATE_COOKIE)
    return resp


@router.get("/api/github/repos")
async def github_repos(user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    async with GitHub(await _token(db, user)) as gh:
        return await gh.repos()


@router.post("/api/github/import", response_model=ProjectOut, status_code=201)
async def github_import(data: GitHubImportIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    s = get_settings()
    async with GitHub(await _token(db, user)) as gh:
        repo = await gh.repo(data.repo)
        branch = data.branch or repo.get("default_branch") or "main"
        files, dirs, skipped = await gh.read_tree(
            data.repo, branch, s.max_file_bytes, s.max_import_bytes, s.max_project_files
        )
    runtime = "node" if "package.json" in files else "python"
    project = Project(
        owner_id=user.id,
        name=(data.name or repo["name"])[:120],
        description=(repo.get("description") or "")[:2000],
        runtime=runtime,
        github_repo=data.repo,
        github_branch=branch,
    )
    db.add(project)
    await db.flush()
    for path, content in sorted(files.items()):
        await upsert_file(db, project.id, path, content)
    from ..models import File
    from ..services.files import get_file

    for d in dirs:
        if await get_file(db, project.id, d) is None:
            db.add(File(project_id=project.id, path=d, is_dir=True, content=""))
    await db.commit()
    await db.refresh(project)
    out = ProjectOut.model_validate(project)
    out.file_count = len(files)
    out.description = out.description or ""
    if skipped:
        out.description = (out.description + f"\n(Пропущено бинарных или больших файлов: {skipped})").strip()
    return out


class PushOut(BaseModel):
    commit: str
    changed: bool
    url: str
    repo: str
    branch: str


@router.post("/api/projects/{project_id}/github/push", response_model=PushOut)
async def github_push(
    data: GitHubPushIn,
    mode: Literal["merge", "mirror"] = "merge",
    project: Project = Depends(get_owned_project),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    acc = await _account(db, user)
    if acc is None:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "GitHub не подключён")
    files = {f.path: f.content for f in await list_files(db, project.id) if not f.is_dir}
    if not files:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "В проекте нет файлов")
    async with GitHub(decrypt_secret(acc.token_encrypted)) as gh:
        full = data.repo if "/" in data.repo else f"{acc.login}/{data.repo}"
        if data.create:
            created = await gh.create_repo(full.split("/", 1)[1], data.private)
            full = created["full_name"]
        result = await gh.push(full, data.branch, files, data.message, mirror=(mode == "mirror"))
    project.github_repo = full
    project.github_branch = data.branch
    await db.commit()
    return PushOut(**result, repo=full, branch=data.branch)
