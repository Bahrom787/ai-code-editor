"""Sandbox runner: executes one command per fresh, resource-limited Docker container.

Only the backend talks to this service (shared bearer token, internal network).
The runner has no Docker socket: it reaches Docker through sandbox-guard (guard/guard.py),
which forwards only the calls below and only with these locked-down settings.
Each run:
  * gets a new container from SANDBOX_IMAGE and a new in-memory volume of fixed size for /workspace;
  * runs as uid 65534 with all capabilities dropped and no-new-privileges;
  * has no network, a read-only root filesystem (only /workspace and a small /tmp are writable),
    memory/CPU/PID/file-size limits, and its output is not logged on the host disk;
  * is killed on timeout or when output exceeds the limit;
  * is removed together with its volume afterwards.
Output is streamed back as NDJSON lines.
"""

import asyncio
import io
import json
import os
import secrets
import tarfile
import threading
import time
from collections.abc import AsyncIterator

import docker
from docker.errors import APIError, ImageNotFound, NotFound
from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

TOKEN = os.environ.get("SANDBOX_TOKEN", "")
if len(TOKEN) < 16 or TOKEN.startswith("change-me"):
    # No default: a guessable token would let anyone on the network run commands here.
    raise SystemExit("SANDBOX_TOKEN must be a random value of at least 16 characters (openssl rand -hex 32)")
IMAGE = os.environ.get("SANDBOX_IMAGE", "ace-sandbox:latest")
MEMORY = os.environ.get("SANDBOX_MEMORY", "256m")
CPUS = float(os.environ.get("SANDBOX_CPUS", "0.5"))
PIDS = int(os.environ.get("SANDBOX_PIDS", "128"))
MAX_OUTPUT = int(os.environ.get("SANDBOX_MAX_OUTPUT", str(512 * 1024)))
MAX_FILE_SIZE = int(os.environ.get("SANDBOX_MAX_FILE_SIZE", str(10 * 1024 * 1024)))
MAX_CONCURRENT = int(os.environ.get("SANDBOX_MAX_CONCURRENT", "4"))
RUNTIME = os.environ.get("SANDBOX_RUNTIME", "")  # e.g. "runsc" for gVisor
WORKSPACE_SIZE = os.environ.get("SANDBOX_WORKSPACE_SIZE", "128m")
# "untrusted": code written by strangers. Then the shared host kernel is not enough of a wall.
PROFILE = os.environ.get("SANDBOX_PROFILE", "trusted")
STRONG_RUNTIMES = ("runsc",)
if PROFILE not in ("trusted", "untrusted"):
    raise SystemExit("SANDBOX_PROFILE must be trusted or untrusted")
if PROFILE == "untrusted" and RUNTIME not in STRONG_RUNTIMES:
    raise SystemExit("SANDBOX_PROFILE=untrusted needs SANDBOX_RUNTIME=runsc (gVisor), see docs/UNTRUSTED_CODE_DEPLOYMENT.md")
UID = 65534
# The workspace lives in memory only while the container runs, so the container starts first,
# waits for this marker (the last file of the archive) and only then runs the command.
MARKER = ".sandbox-ready"
GATE = f'while [ ! -e "/workspace/{MARKER}" ]; do sleep 0.05; done; rm -f "/workspace/{MARKER}"; '


def volume_options() -> dict[str, str]:
    """Must match Policy.volume_options() in guard/guard.py: the guard refuses anything else."""
    size = docker.utils.parse_bytes(WORKSPACE_SIZE)
    return {
        "type": "tmpfs",
        "device": "tmpfs",
        "o": f"size={size},nr_inodes=50000,uid=65534,gid=65534,mode=0755,nosuid,nodev",
    }


app = FastAPI(title="AI Code Editor sandbox runner")
_slots = asyncio.Semaphore(MAX_CONCURRENT)
_client: docker.DockerClient | None = None


def client() -> docker.DockerClient:
    global _client
    if _client is None:
        _client = docker.from_env()
    return _client


class SandboxFile(BaseModel):
    path: str = Field(max_length=1024)
    content: str = ""
    is_dir: bool = False


class RunRequest(BaseModel):
    command: str = Field(min_length=1, max_length=2000)
    files: list[SandboxFile] = Field(default_factory=list, max_length=5000)
    timeout: int = Field(default=30, ge=1, le=300)
    stdin: str = Field(default="", max_length=100_000)


def _safe(path: str) -> str | None:
    parts = [p for p in path.replace("\\", "/").split("/") if p not in ("", ".")]
    if not parts or any(p == ".." for p in parts):
        return None
    return "/".join(parts)


def build_archive(files: list[SandboxFile], stdin: str) -> bytes:
    """Tar (extracted into /workspace) with everything owned by the sandbox user."""
    buf = io.BytesIO()
    now = time.time()
    with tarfile.open(fileobj=buf, mode="w") as tar:

        def add_dir(name: str) -> None:
            info = tarfile.TarInfo(name)
            info.type = tarfile.DIRTYPE
            info.mode = 0o755
            info.uid = info.gid = UID
            info.mtime = now
            tar.addfile(info)

        def add_file(name: str, data: bytes) -> None:
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o644
            info.uid = info.gid = UID
            info.mtime = now
            tar.addfile(info, io.BytesIO(data))

        seen: set[str] = set()
        for f in sorted(files, key=lambda x: x.path):
            rel = _safe(f.path)
            if rel is None or rel == MARKER:
                continue
            parts = rel.split("/")
            for i in range(1, len(parts) + (1 if f.is_dir else 0)):
                d = "/".join(parts[:i])
                if d not in seen:
                    seen.add(d)
                    add_dir(d)
            if not f.is_dir:
                add_file(rel, f.content.encode("utf-8"))
        if stdin:
            add_file(".stdin", stdin.encode("utf-8"))
        add_file(MARKER, b"")  # last: everything before it is in place when it appears
    return buf.getvalue()


def _run_blocking(req: RunRequest, emit, cancel: threading.Event) -> None:
    c = client()
    volume = container = None
    started = time.monotonic()
    try:
        volume = c.volumes.create(driver="local", driver_opts=volume_options(), labels={"ace-sandbox": "1"})
        script = GATE + 'exec sh -c "$1"' + (" < /workspace/.stdin" if req.stdin else "")
        command = ["sh", "-c", script, "runner", req.command]
        kwargs = dict(
            image=IMAGE,
            command=command,
            working_dir="/workspace",
            user=f"{UID}:{UID}",
            network_mode="none",
            mem_limit=MEMORY,
            memswap_limit=MEMORY,
            nano_cpus=int(CPUS * 1e9),
            pids_limit=PIDS,
            cap_drop=["ALL"],
            security_opt=["no-new-privileges"],
            read_only=True,
            tmpfs={"/tmp": "rw,nosuid,nodev,size=64m"},
            ulimits=[
                docker.types.Ulimit(name="fsize", soft=MAX_FILE_SIZE, hard=MAX_FILE_SIZE),
                docker.types.Ulimit(name="nofile", soft=256, hard=256),
            ],
            volumes={volume.name: {"bind": "/workspace", "mode": "rw"}},
            environment={"HOME": "/tmp", "TERM": "xterm-256color", "FORCE_COLOR": "1"},
            labels={"ace-sandbox": "1"},
            log_config=docker.types.LogConfig(type="none"),
            detach=True,
            stdin_open=False,
            tty=False,
        )
        if RUNTIME:
            kwargs["runtime"] = RUNTIME
        container = c.containers.create(**kwargs)
        stream = c.api.attach(container.id, stream=True, logs=False, demux=True)
        container.start()
        if not container.put_archive("/workspace", build_archive(req.files, req.stdin)):
            raise RuntimeError("could not copy the project into the sandbox")

        timed_out = threading.Event()

        def watchdog() -> None:
            deadline = started + req.timeout
            while time.monotonic() < deadline:
                if cancel.wait(0.2):
                    break
                try:
                    container.reload()
                    if container.status not in ("created", "running"):
                        return
                except NotFound:
                    return
            else:
                timed_out.set()
            try:
                container.kill()
            except (APIError, NotFound):
                pass

        threading.Thread(target=watchdog, daemon=True).start()

        total = 0
        truncated = False
        for out, err in stream:
            for kind, chunk in (("stdout", out), ("stderr", err)):
                if not chunk:
                    continue
                total += len(chunk)
                if total > MAX_OUTPUT:
                    truncated = True
                    break
                emit({"type": kind, "data": chunk.decode("utf-8", errors="replace")})
            if truncated or cancel.is_set():
                try:
                    container.kill()
                except (APIError, NotFound):
                    pass
                break

        result = container.wait(timeout=10)
        container.reload()
        oom = bool(container.attrs.get("State", {}).get("OOMKilled"))
        emit(
            {
                "type": "exit",
                "code": result.get("StatusCode"),
                "duration_ms": int((time.monotonic() - started) * 1000),
                "timed_out": timed_out.is_set(),
                "oom_killed": oom,
                "output_truncated": truncated,
                "cancelled": cancel.is_set() and not timed_out.is_set(),
            }
        )
    except ImageNotFound:
        emit({"type": "error", "message": f"Образ песочницы {IMAGE} не найден. Соберите его: docker compose build sandbox-image"})
    except Exception as exc:  # noqa: BLE001
        emit({"type": "error", "message": f"Ошибка песочницы: {type(exc).__name__}: {exc}"[:500]})
    finally:
        if container is not None:
            try:
                container.remove(force=True)
            except (APIError, NotFound):
                pass
        if volume is not None:
            try:
                volume.remove(force=True)
            except (APIError, NotFound):
                pass


def _check(authorization: str | None) -> None:
    expected = f"Bearer {TOKEN}"
    if not authorization or not secrets.compare_digest(authorization, expected):
        raise HTTPException(401, "unauthorized")


@app.get("/health")
async def health():
    try:
        await asyncio.to_thread(client().ping)
        image_ok = True
        try:
            await asyncio.to_thread(client().images.get, IMAGE)
        except ImageNotFound:
            image_ok = False
        return {"ok": True, "docker": True, "image": IMAGE, "image_present": image_ok}
    except Exception as exc:  # noqa: BLE001
        return {"ok": False, "docker": False, "error": type(exc).__name__}


@app.get("/limits")
async def limits(authorization: str | None = Header(default=None)):
    _check(authorization)
    return {"memory": MEMORY, "cpus": CPUS, "pids": PIDS, "max_output": MAX_OUTPUT, "network": "none", "runtime": RUNTIME or "runc",
            "profile": PROFILE, "workspace": WORKSPACE_SIZE}


@app.post("/run")
async def run(req: RunRequest, authorization: str | None = Header(default=None)):
    _check(authorization)

    async def lines() -> AsyncIterator[bytes]:
        if _slots.locked():
            yield (json.dumps({"type": "stderr", "data": "Песочница занята, ожидание очереди...\n"}) + "\n").encode()
        async with _slots:
            loop = asyncio.get_running_loop()
            queue: asyncio.Queue = asyncio.Queue()
            cancel = threading.Event()

            def emit(item: dict) -> None:
                loop.call_soon_threadsafe(queue.put_nowait, item)

            def target() -> None:
                try:
                    _run_blocking(req, emit, cancel)
                finally:
                    loop.call_soon_threadsafe(queue.put_nowait, None)

            thread = threading.Thread(target=target, daemon=True)
            thread.start()
            try:
                while True:
                    item = await queue.get()
                    if item is None:
                        break
                    yield (json.dumps(item, ensure_ascii=False) + "\n").encode()
            finally:
                cancel.set()  # client went away -> kill the container
                # The slot is free only when the container is gone: the guard counts containers too.
                await asyncio.shield(asyncio.to_thread(thread.join, 30))

    return StreamingResponse(lines(), media_type="application/x-ndjson")
