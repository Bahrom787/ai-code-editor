import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------- auth ----------
class RegisterIn(BaseModel):
    email: EmailStr
    password: str = Field(min_length=8, max_length=128)
    name: str = Field(default="", max_length=120)


class LoginIn(BaseModel):
    email: EmailStr
    password: str


class UserOut(ORM):
    id: uuid.UUID
    email: str
    name: str
    settings: dict
    created_at: datetime


class UserSettingsIn(BaseModel):
    theme: Literal["light", "dark", "system"] | None = None
    default_model: str | None = None
    font_size: int | None = Field(default=None, ge=10, le=28)
    autosave: bool | None = None
    name: str | None = Field(default=None, max_length=120)


# ---------- projects ----------
Runtime = Literal["python", "node", "bash"]


class ProjectCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    description: str = Field(default="", max_length=2000)
    runtime: Runtime = "python"
    template: Literal["empty", "python", "node", "web"] = "python"


class ProjectUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=2000)
    runtime: Runtime | None = None


class ProjectOut(ORM):
    id: uuid.UUID
    name: str
    description: str
    runtime: str
    github_repo: str | None
    github_branch: str | None
    created_at: datetime
    updated_at: datetime
    file_count: int = 0


# ---------- files ----------
class FileMeta(ORM):
    id: uuid.UUID
    path: str
    is_dir: bool
    version: int
    size: int = 0
    updated_at: datetime


class FileOut(FileMeta):
    content: str


class FileCreate(BaseModel):
    path: str = Field(min_length=1, max_length=1024)
    is_dir: bool = False
    content: str = ""


class FileUpdate(BaseModel):
    content: str
    base_version: int | None = None  # optimistic concurrency; None = overwrite


class FileMove(BaseModel):
    new_path: str = Field(min_length=1, max_length=1024)


class SearchHit(BaseModel):
    path: str
    line: int
    text: str


# ---------- AI ----------
class ModelInfo(BaseModel):
    id: str
    provider: Literal["openrouter", "ollama", "lmstudio", "magnitude"]
    name: str
    available: bool
    context_length: int | None = None
    loaded: bool | None = None  # None: the server does not say
    local: bool = False


class ModelsOut(BaseModel):
    models: list[ModelInfo]
    default: str | None
    providers: dict[str, dict]


class ChatSessionOut(ORM):
    id: uuid.UUID
    title: str
    created_at: datetime
    updated_at: datetime


class ChatMessageOut(ORM):
    id: uuid.UUID
    role: str
    content: str
    model: str | None
    meta: dict
    created_at: datetime


AIMode = Literal["chat", "explain", "refactor", "fix", "generate", "tests"]


class Diagnostic(BaseModel):
    path: str
    line: int
    message: str
    severity: str = "error"


class ChatIn(BaseModel):
    session_id: uuid.UUID | None = None
    message: str = Field(min_length=1, max_length=50_000)
    model: str
    mode: AIMode = "chat"
    active_path: str | None = None
    selection: str | None = Field(default=None, max_length=50_000)
    context_paths: list[str] = Field(default_factory=list, max_length=50)
    diagnostics: list[Diagnostic] = Field(default_factory=list, max_length=200)
    terminal_output: str | None = Field(default=None, max_length=20_000)
    temperature: float = Field(default=0.2, ge=0, le=2)


# ---------- sandbox ----------
class RunIn(BaseModel):
    command: str = Field(min_length=1, max_length=2000)
    runtime: Runtime | None = None
    timeout: int = Field(default=30, ge=1, le=120)
    stdin: str = Field(default="", max_length=100_000)


# ---------- github ----------
class GitHubTokenIn(BaseModel):
    token: str = Field(min_length=10, max_length=400)


class GitHubStatus(BaseModel):
    connected: bool
    login: str | None = None
    oauth_available: bool = False


class GitHubImportIn(BaseModel):
    repo: str = Field(pattern=r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
    branch: str | None = None
    name: str | None = None


class GitHubPushIn(BaseModel):
    repo: str = Field(pattern=r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$|^[A-Za-z0-9_.-]+$")
    branch: str = Field(default="main", min_length=1, max_length=200)
    message: str = Field(default="Update from AI Code Editor", min_length=1, max_length=500)
    create: bool = False
    private: bool = True
