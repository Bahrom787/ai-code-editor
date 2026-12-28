import json
import logging
import uuid
from contextlib import aclosing
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..db import SessionLocal, get_db
from ..models import ChatMessage, ChatSession, Project, User
from ..schemas import ChatIn, ChatMessageOut, ChatSessionOut, ModelsOut
from ..security import get_current_user, get_owned_project, rate_limiter
from ..services.ai_context import build_messages
from ..services.ai_providers import ProviderError, context_chars, figures, list_models, split_model_id, stream_chat
from ..services.files import list_files

log = logging.getLogger(__name__)
router = APIRouter(tags=["ai"])


@router.get("/api/ai/models", response_model=ModelsOut)
async def models(user: User = Depends(get_current_user)):
    items, providers = await list_models()
    s = get_settings()
    preferred = (user.settings or {}).get("default_model") or s.default_model
    available = [m.id for m in items if m.available]
    default = preferred if preferred in available else (available[0] if available else None)
    return ModelsOut(models=items, default=default, providers=providers)


@router.get("/api/projects/{project_id}/chats", response_model=list[ChatSessionOut])
async def list_chats(project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    rows = await db.scalars(
        select(ChatSession).where(ChatSession.project_id == project.id).order_by(ChatSession.updated_at.desc())
    )
    return list(rows)


async def _owned_session(db: AsyncSession, project: Project, session_id: uuid.UUID) -> ChatSession:
    session = await db.get(ChatSession, session_id)
    if session is None or session.project_id != project.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Чат не найден")
    return session


@router.get("/api/projects/{project_id}/chats/{session_id}", response_model=list[ChatMessageOut])
async def chat_messages(session_id: uuid.UUID, project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    await _owned_session(db, project, session_id)
    rows = await db.scalars(
        select(ChatMessage).where(ChatMessage.session_id == session_id).order_by(ChatMessage.created_at)
    )
    return list(rows)


@router.delete("/api/projects/{project_id}/chats/{session_id}", status_code=204)
async def delete_chat(session_id: uuid.UUID, project: Project = Depends(get_owned_project), db: AsyncSession = Depends(get_db)):
    session = await _owned_session(db, project, session_id)
    await db.delete(session)
    await db.commit()


def _sse(event: str, data: dict) -> str:
    return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"


@router.post("/api/projects/{project_id}/ai/chat")
async def chat(
    data: ChatIn,
    project: Project = Depends(get_owned_project),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    try:
        split_model_id(data.model)
        rate_limiter.check(f"ai:{user.id}", get_settings().ai_rate_limit_per_minute)
        room = await context_chars(data.model)
    except ProviderError as exc:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, str(exc)) from exc

    if data.session_id:
        session = await _owned_session(db, project, data.session_id)
    else:
        title = " ".join(data.message.split())[:60] or "Новый чат"
        session = ChatSession(project_id=project.id, title=title)
        db.add(session)
        await db.flush()

    history_rows = await db.scalars(
        select(ChatMessage).where(ChatMessage.session_id == session.id).order_by(ChatMessage.created_at)
    )
    history = [{"role": m.role, "content": m.content} for m in history_rows if m.content]
    files = await list_files(db, project.id)
    messages, included = build_messages(project, files, data, history, room)

    user_msg = ChatMessage(
        session_id=session.id,
        role="user",
        content=data.message,
        meta={"mode": data.mode, "active_path": data.active_path, "has_selection": bool(data.selection)},
    )
    db.add(user_msg)
    session.updated_at = datetime.now(UTC)
    await db.commit()
    session_id = session.id

    async def events():
        yield _sse("session", {"session_id": str(session_id), "context_files": included})
        parts: list[str] = []
        notices: list[str] = []
        stats: dict = {}
        thinking = False
        error: str | None = None
        try:
            async with aclosing(stream_chat(data.model, messages, data.temperature)) as answer:
                async for event in answer:
                    if isinstance(event, str):
                        notices.append(event)
                        yield _sse("notice", {"text": event})
                    elif event.kind == "text":
                        parts.append(event.text)
                        yield _sse("delta", {"text": event.text})
                    elif event.kind == "reasoning" and not thinking:
                        thinking = True
                        yield _sse("thinking", {})
                    elif event.kind == "done":
                        stats = figures(event)
        except ProviderError as exc:
            error = str(exc)
        except Exception:  # noqa: BLE001 - never leak internals to the client
            log.exception("AI stream failed")
            error = "Внутренняя ошибка при обращении к модели"
        finally:
            # Persist whatever was generated, even if the client disconnected mid-stream.
            content = "".join(parts)
            async with SessionLocal() as s2:
                msg = ChatMessage(
                    session_id=session_id,
                    role="assistant",
                    content=content,
                    model=data.model,
                    meta={"error": error, "context_files": included, "notices": notices, "stats": stats},
                )
                s2.add(msg)
                await s2.commit()
                message_id = str(msg.id)
        if error:
            yield _sse("error", {"message": error, "message_id": message_id})
        else:
            yield _sse("done", {"message_id": message_id, "stats": stats})

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )
