import logging

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from .config import get_settings
from .db import engine
from .routers import ai, auth, files, github, projects, sandbox

logging.basicConfig(level=logging.INFO)
settings = get_settings()

app = FastAPI(title=settings.app_name, version="1.0.0", docs_url="/api/docs", openapi_url="/api/openapi.json")
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

for r in (auth.router, projects.router, files.router, ai.router, sandbox.router, github.router):
    app.include_router(r)


@app.get("/api/health")
async def health():
    async with engine.connect() as conn:
        await conn.execute(text("select 1"))
    return {"ok": True}
