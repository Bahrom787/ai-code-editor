import json
import logging
from collections import defaultdict

import httpx
from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..db import SessionLocal, get_db
from ..models import Project, Run, User
from ..schemas import RunIn
from ..security import get_current_user, get_owned_project
from ..services.files import list_files
from ..services.secrets_filter import is_sensitive_path

log = logging.getLogger(__name__)
router = APIRouter(tags=["sandbox"])

MAX_RUNS_PER_USER = 2
_active: dict[str, int] = defaultdict(int)

# Injected in tests.
_transport: httpx.AsyncBaseTransport | None = None


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


ISOLATION_REQUIRED = (
    "Приложение доступно не только с этого компьютера, а песочница работает без усиленной изоляции, "
    "поэтому запуск кода выключен. Включите профиль gVisor: docs/UNTRUSTED_CODE_DEPLOYMENT.md"
)


async def _require_isolation() -> None:
    """Ask the runner, not the settings: only it knows how containers are really started."""
    s = get_settings()
    if not s.needs_strong_isolation:
        return
    profile = None
    try:
        async with httpx.AsyncClient(timeout=5, transport=_transport) as client:
            r = await client.get(f"{s.sandbox_url}/limits", headers={"Authorization": f"Bearer {s.sandbox_token}"})
            if r.status_code == 200:
                profile = r.json().get("profile")
    except (httpx.HTTPError, ValueError):
        pass
    if profile != "untrusted":
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, ISOLATION_REQUIRED)


@router.get("/api/sandbox/health")
async def sandbox_health(user: User = Depends(get_current_user)):
    s = get_settings()
    try:
        async with httpx.AsyncClient(timeout=5, transport=_transport) as client:
            r = await client.get(f"{s.sandbox_url}/health")
            health = r.json()
            limits = {}
            if health.get("ok"):
                lr = await client.get(f"{s.sandbox_url}/limits", headers={"Authorization": f"Bearer {s.sandbox_token}"})
                if lr.status_code == 200:
                    limits = lr.json()
            return {**health, "limits": limits}
    except (httpx.HTTPError, ValueError):
        return {"ok": False, "error": "Сервис песочницы недоступен"}


@router.post("/api/projects/{project_id}/run")
async def run(
    data: RunIn,
    project: Project = Depends(get_owned_project),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    key = str(user.id)
    if _active[key] >= MAX_RUNS_PER_USER:
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Уже выполняются две команды, дождитесь их завершения")
    await _require_isolation()
    s = get_settings()
    files = await list_files(db, project.id)
    payload = {
        "command": data.command,
        "timeout": data.timeout,
        "stdin": data.stdin,
        "files": [
            {"path": f.path, "content": f.content, "is_dir": f.is_dir}
            for f in files
            if f.is_dir or not is_sensitive_path(f.path)
        ],
    }
    # .env, private keys and the like stay in the database: code in the sandbox has no network,
    # so real keys are of no use there and could only leak into its output.
    withheld = [f.path for f in files if not f.is_dir and is_sensitive_path(f.path)]
    run_row = Run(project_id=project.id, user_id=user.id, command=data.command, runtime=data.runtime or project.runtime)
    db.add(run_row)
    await db.commit()
    run_id = run_row.id

    async def events():
        _active[key] += 1
        exit_info: dict | None = None
        error: str | None = None
        try:
            yield _sse("start", {"run_id": str(run_id)})
            if withheld:
                names = ", ".join(withheld[:10]) + (" и другие" if len(withheld) > 10 else "")
                yield _sse("output", {"stream": "stderr", "data": f"Файлы с секретами в песочницу не передаются: {names}\n"})
            async with httpx.AsyncClient(timeout=httpx.Timeout(data.timeout + 30, connect=5), transport=_transport) as client:
                async with client.stream(
                    "POST",
                    f"{s.sandbox_url}/run",
                    json=payload,
                    headers={"Authorization": f"Bearer {s.sandbox_token}"},
                ) as r:
                    if r.status_code != 200:
                        error = f"Песочница ответила кодом {r.status_code}"
                    else:
                        async for line in r.aiter_lines():
                            if not line.strip():
                                continue
                            item = json.loads(line)
                            kind = item.get("type")
                            if kind in ("stdout", "stderr"):
                                yield _sse("output", {"stream": kind, "data": item.get("data", "")})
                            elif kind == "exit":
                                exit_info = item
                            elif kind == "error":
                                error = item.get("message") or "Ошибка песочницы"
        except httpx.ConnectError:
            error = "Сервис песочницы недоступен. Запущен ли контейнер sandbox?"
        except (httpx.HTTPError, ValueError) as exc:
            error = f"Ошибка связи с песочницей: {type(exc).__name__}"
        finally:
            _active[key] -= 1
            async with SessionLocal() as s2:
                row = await s2.get(Run, run_id)
                if row is not None:
                    if exit_info:
                        row.exit_code = exit_info.get("code")
                        row.duration_ms = exit_info.get("duration_ms")
                        row.status = "timeout" if exit_info.get("timed_out") else "finished"
                    else:
                        row.status = "error" if error else "cancelled"
                    await s2.commit()
        if error:
            yield _sse("error", {"message": error})
        elif exit_info:
            yield _sse("exit", exit_info)

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
