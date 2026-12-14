from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import get_settings
from ..db import get_db
from ..models import User
from ..schemas import LoginIn, RegisterIn, UserOut, UserSettingsIn
from ..security import create_token, get_current_user, hash_password, rate_limiter, verify_password

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _set_cookie(response: Response, token: str) -> None:
    s = get_settings()
    response.set_cookie(
        s.cookie_name,
        token,
        max_age=s.jwt_expire_minutes * 60,
        httponly=True,
        secure=s.cookie_secure,
        samesite="lax",
        path="/",
    )


def _client_key(request: Request, suffix: str) -> str:
    host = request.client.host if request.client else "unknown"
    return f"{suffix}:{host}"


@router.post("/register", response_model=UserOut, status_code=201)
async def register(data: RegisterIn, request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    s = get_settings()
    if not s.allow_registration:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Регистрация отключена администратором")
    rate_limiter.check(_client_key(request, "register"), 10)
    email = data.email.lower()
    exists = await db.scalar(select(func.count()).select_from(User).where(User.email == email))
    if exists:
        raise HTTPException(status.HTTP_409_CONFLICT, "Пользователь с такой почтой уже есть")
    user = User(email=email, name=data.name.strip() or email.split("@")[0], password_hash=hash_password(data.password))
    user.settings = {"theme": "dark", "autosave": True, "font_size": 14}
    db.add(user)
    await db.commit()
    await db.refresh(user)
    _set_cookie(response, create_token(user.id))
    return user


@router.post("/login", response_model=UserOut)
async def login(data: LoginIn, request: Request, response: Response, db: AsyncSession = Depends(get_db)):
    rate_limiter.check(_client_key(request, "login"), 20)
    user = await db.scalar(select(User).where(User.email == data.email.lower()))
    if user is None or not verify_password(data.password, user.password_hash):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Неверная почта или пароль")
    _set_cookie(response, create_token(user.id))
    return user


@router.post("/logout", status_code=204)
async def logout(response: Response):
    response.delete_cookie(get_settings().cookie_name, path="/")


@router.get("/me", response_model=UserOut)
async def me(user: User = Depends(get_current_user)):
    return user


@router.patch("/me", response_model=UserOut)
async def update_me(data: UserSettingsIn, user: User = Depends(get_current_user), db: AsyncSession = Depends(get_db)):
    settings = dict(user.settings or {})
    for key in ("theme", "default_model", "font_size", "autosave"):
        value = getattr(data, key)
        if value is not None:
            settings[key] = value
    user.settings = settings
    if data.name is not None:
        user.name = data.name.strip()
    await db.commit()
    await db.refresh(user)
    return user
