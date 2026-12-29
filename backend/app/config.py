from functools import lru_cache
from typing import Annotated
from urllib.parse import urlsplit

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    """All server configuration. Secrets live only here (server side), never in the browser."""

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "AI Code Editor"
    environment: str = "development"

    database_url: str = "postgresql+asyncpg://editor:editor@localhost:5432/editor"

    # Auth
    jwt_secret: str = Field(default="change-me-in-production-please-32+chars")
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 60 * 24 * 7
    cookie_name: str = "ace_session"
    cookie_secure: bool = False
    allow_registration: bool = True

    # Key used to encrypt third-party tokens (GitHub) at rest. Fernet key (urlsafe base64, 32 bytes).
    encryption_key: str = ""

    # CORS: only needed when the frontend is served from another origin than /api.
    cors_origins: Annotated[list[str], NoDecode] = ["http://localhost:3000"]

    # AI providers
    openrouter_api_key: str = ""
    openrouter_base_url: str = "https://openrouter.ai/api/v1"
    openrouter_models: Annotated[list[str], NoDecode] = [
        "anthropic/claude-sonnet-4.5",
        "openai/gpt-4.1",
        "google/gemini-2.5-pro",
        "deepseek/deepseek-chat-v3.1",
        "qwen/qwen3-coder",
    ]
    openrouter_site_url: str = "http://localhost:3000"
    ollama_base_url: str = "http://localhost:11434"
    ollama_enabled: bool = True
    lmstudio_base_url: str = "http://localhost:1234"
    lmstudio_enabled: bool = True
    lmstudio_api_key: str = ""  # only when authentication is on in LM Studio
    magnitude_base_url: str = "http://localhost:10100"
    magnitude_enabled: bool = True
    magnitude_api_key: str = ""  # only for Magnitude on another computer
    default_model: str = ""
    backup_model: str = ""  # answers when the chosen model cannot; never moves a local request to the internet
    ai_local_parallel: int = 0  # requests at once to a local server; 0: as many as it says, else one
    ai_max_context_chars: int = 120_000
    ai_request_timeout: float = 300.0
    ai_rate_limit_per_minute: int = 30

    # Sandbox runner
    sandbox_url: str = "http://localhost:8100"
    sandbox_token: str = "change-me-sandbox-token"
    # Address the web port is published on (docker-compose passes APP_BIND here).
    app_bind: str = "127.0.0.1"
    # The app is open to other people, but every one of them is trusted (family, own team).
    sandbox_trust_users: bool = False

    # GitHub
    github_client_id: str = ""
    github_client_secret: str = ""
    github_oauth_redirect_url: str = "http://localhost:3000/api/github/oauth/callback"
    github_api_url: str = "https://api.github.com"
    frontend_url: str = "http://localhost:3000"

    # Limits
    max_file_bytes: int = 2 * 1024 * 1024
    max_project_files: int = 2000
    max_import_bytes: int = 30 * 1024 * 1024

    @field_validator("cors_origins", "openrouter_models", mode="before")
    @classmethod
    def _split_list(cls, value):
        """Accept comma-separated strings or JSON arrays from the environment."""
        if isinstance(value, str):
            value = value.strip()
            if value.startswith("["):
                import json

                return json.loads(value)
            return [v.strip() for v in value.split(",") if v.strip()]
        return value


    @property
    def needs_strong_isolation(self) -> bool:
        """True when strangers may reach the app: it listens beyond this computer, is served over
        HTTPS, or has a public address. Then code runs only in the untrusted sandbox profile."""
        if self.sandbox_trust_users:
            return False
        local = ("localhost", "127.0.0.1", "::1")
        public_address = (urlsplit(self.frontend_url).hostname or "localhost") not in local
        return self.app_bind not in local or self.cookie_secure or public_address

    @model_validator(mode="after")
    def _refuse_weak_secrets_in_production(self):
        """In production the defaults would let anyone forge sessions or call the sandbox runner."""
        if self.environment == "production":
            if len(self.jwt_secret) < 32 or self.jwt_secret.startswith("change-me"):
                raise ValueError("JWT_SECRET must be set to a random value of at least 32 characters in production")
            if self.sandbox_token.startswith("change-me") or len(self.sandbox_token) < 16:
                raise ValueError("SANDBOX_TOKEN must be a random value of at least 16 characters in production")
            if not self.encryption_key:
                # Not refused: existing installs keep reading GitHub tokens saved with the derived key.
                import logging

                logging.getLogger("app.config").warning(
                    "ENCRYPTION_KEY is empty: GitHub tokens are encrypted with a key derived from JWT_SECRET. "
                    "Set ENCRYPTION_KEY (see .env.example) and reconnect GitHub to use a separate key."
                )
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()
