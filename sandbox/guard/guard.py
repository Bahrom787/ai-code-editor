"""sandbox-guard: the only process that can reach the Docker socket.

The runner used to mount /var/run/docker.sock itself. Whoever controls a process with that
socket controls the host as root, so a bug in the runner (or a leaked SANDBOX_TOKEN plus a
bug) would have been a full host compromise.

Now the runner talks to this guard over a private Docker network instead. The guard speaks
the Docker Engine API, but forwards only the handful of calls the runner needs, and only in
the shape the runner sends them:

  * containers are created only from SANDBOX_IMAGE, as uid 65534, without network, with
    every capability dropped, no-new-privileges, a read-only root, bounded memory/CPU/PIDs,
    no container log on the host disk, only listed environment names, and exactly one bind:
    a volume this guard created, mounted at /workspace;
  * any HostConfig key outside a short allowlist (Privileged, CapAdd, Devices, Mounts,
    PidMode, ...) is refused, so new Docker options are refused by default;
  * volumes are created only with the local driver and exactly one set of driver options: an
    in-memory filesystem with a fixed size (other options can bind host paths, and a volume
    without a size could fill the host disk);
  * start/attach/wait/kill/inspect/remove/archive work only on containers and volumes that
    this guard itself created; exec, build, pull, commit, list, events, ... are refused;
  * at most GUARD_MAX_CONTAINERS sandbox containers exist at a time;
  * whatever outlives GUARD_MAX_LIFETIME, or was left by an earlier guard or a crashed runner,
    is removed by the guard itself.

Each client connection carries exactly one request. Docker never sees the client's bytes: the
guard parses the request strictly and writes a new one from the values it checked (request
line, body length, and for JSON the checked object itself), with ``Connection: close``.

Standard library only: nothing else runs next to the socket.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import sys
import time
from dataclasses import dataclass, field
from urllib.parse import parse_qs, quote, urlsplit

log = logging.getLogger("sandbox-guard")

MAX_HEAD = 16 * 1024
SMALL_BODY = 256 * 1024
_VERSION = re.compile(r"^/v\d+\.\d+(?=/)")
_ID = re.compile(r"[0-9a-f]{64}")
_VOLUME = re.compile(r"[0-9a-f]{64}")
_SIZE = re.compile(r"(\d+)([kmg]?)", re.ASCII)
_LINE = re.compile(r"(GET|HEAD|POST|PUT|DELETE) (/[!-~]*) HTTP/1\.1")
_HEADER = re.compile(r"([A-Za-z0-9-]+):[ \t]*([\t -~]*)")
_LENGTH = re.compile(r"\d{1,12}", re.ASCII)
READ_TIMEOUT = 30  # seconds a client may take to send its request
_UNITS = {"": 1, "k": 1024, "m": 1024**2, "g": 1024**3}

UID = "65534:65534"


class Denied(Exception):
    """The request is outside the policy; the runner gets HTTP 403."""

    status = 403


class Unknown(Denied):
    """A container or volume this guard did not create: answered like Docker's 404, so the
    runner's cleanup code treats it as already gone."""

    status = 404


def _bytes(text: str) -> int:
    m = _SIZE.fullmatch(text.strip().lower())
    if not m:
        raise Denied(f"unreadable size {text!r}")
    return int(m.group(1)) * _UNITS[m.group(2)]


@dataclass
class Policy:
    image: str
    label: str
    max_memory: int = 1024**3
    max_nano_cpus: int = 2 * 10**9
    max_pids: int = 512
    max_file_size: int = 64 * 1024**2
    max_nofile: int = 1024
    max_tmpfs: int = 256 * 1024**2
    max_containers: int = 8
    max_archive: int = 64 * 1024**2
    max_lifetime: int = 420
    workspace_size: str = "128m"
    allowed_env: frozenset[str] = frozenset({"HOME", "TERM", "FORCE_COLOR"})
    required_runtime: str = ""
    fixed_cmd: list[str] | None = None
    # id -> time of creation (monotonic), so that the reaper can find what was left behind
    containers: dict[str, float] = field(default_factory=dict)
    volumes: dict[str, float] = field(default_factory=dict)

    @classmethod
    def from_env(cls, env=os.environ) -> Policy:
        image = env.get("GUARD_IMAGE", "")
        label = env.get("GUARD_LABEL", "")
        if not image or not label:
            raise SystemExit("GUARD_IMAGE and GUARD_LABEL must be set")
        fixed = env.get("GUARD_FIXED_CMD", "")
        return cls(
            image=image,
            label=label,
            max_memory=_bytes(env.get("GUARD_MAX_MEMORY", "1g")),
            max_nano_cpus=int(float(env.get("GUARD_MAX_CPUS", "2")) * 1e9),
            max_pids=int(env.get("GUARD_MAX_PIDS", "512")),
            max_file_size=_bytes(env.get("GUARD_MAX_FILE_SIZE", "64m")),
            max_tmpfs=_bytes(env.get("GUARD_MAX_TMPFS", "256m")),
            max_containers=int(env.get("GUARD_MAX_CONTAINERS", "8")),
            max_archive=_bytes(env.get("GUARD_MAX_ARCHIVE", "64m")),
            max_lifetime=int(env.get("GUARD_MAX_LIFETIME", "420")),
            workspace_size=env.get("GUARD_WORKSPACE_SIZE", "128m"),
            allowed_env=frozenset(
                n.strip() for n in env.get("GUARD_ALLOWED_ENV", "HOME,TERM,FORCE_COLOR").split(",") if n.strip()
            ),
            required_runtime=env.get("GUARD_REQUIRED_RUNTIME", "").strip(),
            fixed_cmd=json.loads(fixed) if fixed else None,
        )

    def volume_options(self) -> dict[str, str]:
        """The only driver options a workspace volume may have. In memory, so what user code
        writes counts against the container's memory limit and never reaches the host disk."""
        size = _bytes(self.workspace_size)
        return {
            "type": "tmpfs",
            "device": "tmpfs",
            "o": f"size={size},nr_inodes=50000,uid=65534,gid=65534,mode=0755,nosuid,nodev",
        }

    # ------------------------------------------------------------------ routing

    def route(self, method: str, target: str) -> tuple[str, str]:
        """Return (action, object id) for an allowed request line, or raise Denied."""
        parts = urlsplit(target)
        if "%" in parts.path or "\\" in target:
            raise Denied("encoded characters in the path")
        path = _VERSION.sub("", parts.path)
        if ".." in path or "//" in path:
            raise Denied("path traversal")
        query = parse_qs(parts.query, keep_blank_values=True)

        if path == "/_ping" and method in ("GET", "HEAD"):
            return "pass", ""
        if path == "/version" and method == "GET":
            return "pass", ""
        if path == f"/images/{self.image}/json" and method == "GET":
            return "pass", ""
        if path == "/volumes/create" and method == "POST":
            self._only(query, set())
            return "volume-create", ""
        if path == "/containers/create" and method == "POST":
            self._only(query, set())
            return "container-create", ""

        m = re.fullmatch(r"/volumes/([^/]+)", path)
        if m and method == "DELETE":
            self._only(query, {"force"})
            if m.group(1) not in self.volumes:
                raise Unknown("no such volume (not created by the guard)")
            return "volume-remove", m.group(1)

        m = re.fullmatch(r"/containers/([^/]+)(/[a-z]+)?", path)
        if not m:
            raise Denied(f"{method} {path} is not used by the sandbox")
        cid, verb = m.group(1), m.group(2) or ""
        if cid not in self.containers:
            raise Unknown("no such container (not created by the guard)")
        allowed = {
            ("GET", "/json"): set(),
            ("POST", "/start"): set(),
            ("POST", "/wait"): {"condition"},
            ("POST", "/kill"): {"signal"},
            ("POST", "/attach"): {"stream", "logs", "stdout", "stderr"},
            ("PUT", "/archive"): {"path", "noOverwriteDirNonDir"},
            ("DELETE", ""): {"force", "v", "link"},
        }
        if (method, verb) not in allowed:
            raise Denied(f"{method} /containers/{{id}}{verb} is not used by the sandbox")
        self._only(query, allowed[(method, verb)])
        if verb == "" and query.get("link", ["False"]) not in (["False"], ["false"], ["0"]):
            raise Denied("links are not used by the sandbox")
        if verb == "/archive" and query.get("path") != ["/workspace"]:
            raise Denied("files may only be copied into /workspace")
        if verb == "" and method == "DELETE":
            return "container-remove", cid
        if verb == "/attach":
            return "attach", cid
        if verb == "/archive":
            return "archive", cid
        return "pass", cid

    @staticmethod
    def _only(query: dict, keys: set[str]) -> None:
        extra = set(query) - keys
        if extra:
            raise Denied(f"query parameters not allowed: {sorted(extra)}")

    # ------------------------------------------------------------------ bodies

    def check_volume(self, body: dict) -> None:
        if not isinstance(body, dict):
            raise Denied("volume body must be an object")
        extra = set(body) - {"Name", "Driver", "DriverOpts", "Labels"}
        if extra:
            raise Denied(f"volume fields not allowed: {sorted(extra)}")
        if body.get("Name"):
            raise Denied("volume names are chosen by Docker")
        if body.get("Driver") not in (None, "", "local"):
            raise Denied("only the local volume driver")
        if body.get("DriverOpts") != self.volume_options():
            raise Denied("volume must be the in-memory workspace of the configured size")
        if body.get("Labels") != {self.label: "1"}:
            raise Denied("volume must carry exactly the sandbox label")

    def check_container(self, body: dict) -> None:
        if not isinstance(body, dict):
            raise Denied("container body must be an object")
        must_be_empty = {
            "Hostname", "Domainname", "ExposedPorts", "MacAddress", "NetworkingConfig",
            "StopSignal", "Healthcheck", "StopTimeout", "Runtime", "Entrypoint", "Shell", "OnBuild",
        }
        known = must_be_empty | {
            "User", "Tty", "OpenStdin", "StdinOnce", "AttachStdin", "AttachStdout", "AttachStderr",
            "Env", "Cmd", "Image", "Volumes", "NetworkDisabled", "WorkingDir", "Labels", "HostConfig",
        }
        extra = set(body) - known
        if extra:
            raise Denied(f"container fields not allowed: {sorted(extra)}")
        for key in must_be_empty:
            if body.get(key) not in (None, "", {}, []):
                raise Denied(f"{key} may not be set")
        if body.get("Image") != self.image:
            raise Denied("only the sandbox image")
        if body.get("User") != UID:
            raise Denied(f"containers must run as {UID}")
        for key in ("Tty", "OpenStdin", "StdinOnce", "AttachStdin"):
            if body.get(key):
                raise Denied(f"{key} must be false")
        if body.get("WorkingDir") != "/workspace":
            raise Denied("working directory must be /workspace")
        if body.get("Volumes") not in (None, {"/workspace": {}}):
            raise Denied("only /workspace may be a volume")
        if body.get("Labels") != {self.label: "1"}:
            raise Denied("container must carry exactly the sandbox label")
        env = body.get("Env") or []
        if not isinstance(env, list) or len(env) > 32 or not all(isinstance(e, str) for e in env):
            raise Denied("bad environment")
        names = {e.partition("=")[0] for e in env}
        if not names <= self.allowed_env:
            # Named, not shown: the value may be a secret that reached the runner by mistake.
            raise Denied(f"environment names not allowed: {sorted(names - self.allowed_env)}")
        cmd = body.get("Cmd")
        if not isinstance(cmd, list) or not cmd or not all(isinstance(c, str) for c in cmd):
            raise Denied("command must be a list of strings")
        if self.fixed_cmd is not None and cmd != self.fixed_cmd:
            raise Denied("this sandbox runs only its fixed command")
        self._check_host(body.get("HostConfig"))

    def _check_host(self, hc) -> None:
        if not isinstance(hc, dict):
            raise Denied("HostConfig is required")
        allowed = {
            "Memory", "MemorySwap", "ReadonlyRootfs", "NetworkMode", "CapDrop", "SecurityOpt",
            "Binds", "Ulimits", "Tmpfs", "PidsLimit", "NanoCpus", "Runtime", "LogConfig",
        }
        extra = set(hc) - allowed
        if extra:
            raise Denied(f"HostConfig fields not allowed: {sorted(extra)}")
        mem = hc.get("Memory")
        if not isinstance(mem, int) or not 0 < mem <= self.max_memory:
            raise Denied("memory limit is required and bounded")
        if hc.get("MemorySwap") != mem:
            raise Denied("swap must equal memory (no extra swap)")
        cpus = hc.get("NanoCpus")
        if not isinstance(cpus, int) or not 0 < cpus <= self.max_nano_cpus:
            raise Denied("CPU limit is required and bounded")
        pids = hc.get("PidsLimit")
        if not isinstance(pids, int) or not 0 < pids <= self.max_pids:
            raise Denied("process limit is required and bounded")
        if hc.get("ReadonlyRootfs") is not True:
            raise Denied("root filesystem must be read-only")
        if hc.get("NetworkMode") != "none":
            raise Denied("containers have no network")
        if hc.get("CapDrop") != ["ALL"]:
            raise Denied("all capabilities must be dropped")
        if hc.get("SecurityOpt") != ["no-new-privileges"]:
            raise Denied("security options must be exactly no-new-privileges")
        log_config = hc.get("LogConfig")
        if not isinstance(log_config, dict) or log_config.get("Type") != "none" or log_config.get("Config"):
            raise Denied("container output must not be logged on the host")
        if set(log_config) - {"Type", "Config"}:
            raise Denied("unknown log option")
        runtime = hc.get("Runtime") or ""
        if self.required_runtime and runtime != self.required_runtime:
            raise Denied(f"runtime must be {self.required_runtime}")
        if runtime not in ("", "runc", "runsc", self.required_runtime):
            raise Denied("unknown runtime")
        binds = hc.get("Binds")
        if not isinstance(binds, list) or len(binds) != 1 or not isinstance(binds[0], str):
            raise Denied("exactly one bind: the workspace volume")
        name, _, rest = binds[0].partition(":")
        if rest != "/workspace:rw" or name not in self.volumes:
            raise Denied("the bind must be a guard-created volume at /workspace")
        tmpfs = hc.get("Tmpfs")
        if not isinstance(tmpfs, dict) or set(tmpfs) != {"/tmp"}:
            raise Denied("tmpfs only at /tmp")
        opts = [o.strip() for o in str(tmpfs["/tmp"]).split(",") if o.strip()]
        sizes = [o for o in opts if o.startswith("size=")]
        if "nosuid" not in opts or "nodev" not in opts or len(sizes) != 1:
            raise Denied("/tmp must be nosuid,nodev with a size")
        if any(o not in ("rw", "nosuid", "nodev", "noexec") and not o.startswith("size=") for o in opts):
            raise Denied("unknown tmpfs option")
        if _bytes(sizes[0][5:]) > self.max_tmpfs:
            raise Denied("/tmp too large")
        limits = {}
        for u in hc.get("Ulimits") or []:
            if not isinstance(u, dict) or set(u) != {"Name", "Soft", "Hard"} or u.get("Name") not in ("fsize", "nofile", "nproc", "core"):
                raise Denied("unknown ulimit")
            if not isinstance(u.get("Soft"), int) or not isinstance(u.get("Hard"), int) or u["Soft"] > u["Hard"]:
                raise Denied("bad ulimit")
            limits[u["Name"]] = u["Hard"]
        if not 0 < limits.get("fsize", 0) <= self.max_file_size:
            raise Denied("file size limit is required and bounded")
        if not 0 < limits.get("nofile", 0) <= self.max_nofile:
            raise Denied("open file limit is required and bounded")

    # ------------------------------------------------------------------ state

    def created(self, action: str, status: int, body: bytes) -> None:
        if status not in (200, 201):
            return
        try:
            data = json.loads(body or b"{}")
        except ValueError:
            return
        if action == "container-create" and _ID.fullmatch(str(data.get("Id", ""))):
            self.containers[data["Id"]] = time.monotonic()
        if action == "volume-create" and _VOLUME.fullmatch(str(data.get("Name", ""))):
            self.volumes[data["Name"]] = time.monotonic()

    def removed(self, action: str, oid: str, status: int) -> None:
        if status in (200, 204, 404):
            (self.containers if action == "container-remove" else self.volumes).pop(oid, None)


# ---------------------------------------------------------------------- HTTP plumbing


def _no_duplicates(pairs: list[tuple[str, object]]) -> dict:
    """Docker (Go) matches JSON keys case-insensitively and lets the last one win, so
    {"HostConfig": {...}, "hostconfig": {...}} would be read differently by Docker than
    by this check. Refuse any object whose keys repeat, ignoring case."""
    seen: set[str] = set()
    for key, _ in pairs:
        folded = key.casefold()
        if folded in seen:
            raise Denied(f"repeated JSON key {key!r}")
        seen.add(folded)
    return dict(pairs)


def loads(body: bytes):
    return json.loads(body or b"null", object_pairs_hook=_no_duplicates)


def _parse_head(raw: bytes) -> tuple[str, str, dict[str, str]]:
    """Strict: anything that two HTTP parsers could read differently is refused."""
    lines = raw.decode("latin-1").split("\r\n")
    m = _LINE.fullmatch(lines[0])
    if not m:
        raise Denied("malformed request line")
    headers: dict[str, str] = {}
    for line in lines[1:]:
        h = _HEADER.fullmatch(line)
        if not h:
            raise Denied("malformed header")
        name = h.group(1).lower()
        if name in headers:
            raise Denied("repeated header")
        headers[name] = h.group(2).strip()
    if "transfer-encoding" in headers:
        raise Denied("chunked request bodies are not used by the sandbox")
    if not _LENGTH.fullmatch(headers.get("content-length", "0")):
        raise Denied("bad content length")
    return m.group(1), m.group(2), headers


def _build_head(method: str, target: str, length: int, content_type: str = "", attach: bool = False) -> bytes:
    """The request Docker gets: written here, never copied from the client."""
    lines = [f"{method} {target} HTTP/1.1", "Host: docker"]
    if content_type:
        lines.append(f"Content-Type: {content_type}")
    if length or method in ("POST", "PUT"):
        lines.append(f"Content-Length: {length}")
    lines += ["Connection: Upgrade", "Upgrade: tcp"] if attach else ["Connection: close"]
    return ("\r\n".join(lines) + "\r\n\r\n").encode("ascii")


def _decode_chunked(data: bytes) -> bytes:
    out, pos = bytearray(), 0
    while True:
        end = data.index(b"\r\n", pos)
        size = int(data[pos:end].split(b";")[0], 16)
        pos = end + 2
        if size == 0:
            return bytes(out)
        out += data[pos : pos + size]
        pos += size + 2


def _split_response(raw: bytes) -> tuple[int, bytes]:
    head, _, body = raw.partition(b"\r\n\r\n")
    status = int(head.split(b" ", 2)[1])
    if b"transfer-encoding: chunked" in head.lower():
        body = _decode_chunked(body)
    return status, body


def _status(raw: bytes) -> int:
    try:
        return int(raw.split(b" ", 2)[1])
    except (IndexError, ValueError):
        return 0


def _deny(reason: str, status: int = 403) -> bytes:
    body = json.dumps({"message": f"sandbox-guard: {reason}"}).encode()
    line = b"HTTP/1.1 404 Not Found\r\n" if status == 404 else b"HTTP/1.1 403 Forbidden\r\n"
    return (
        line + b"Content-Type: application/json\r\nConnection: close\r\n"
        + f"Content-Length: {len(body)}\r\n\r\n".encode()
        + body
    )


class Guard:
    def __init__(self, policy: Policy, socket_path: str):
        self.policy = policy
        self.socket_path = socket_path
        self.lock = asyncio.Lock()  # creates are counted against max_containers

    async def handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            await self._handle(reader, writer)
        except (ConnectionError, asyncio.IncompleteReadError):
            pass
        except Exception:  # never let one request take the guard down
            log.exception("guard error")
        finally:
            writer.close()

    async def _handle(self, reader, writer) -> None:
        body = b""
        content_type = ""
        try:
            async with asyncio.timeout(READ_TIMEOUT):
                raw_head = await reader.readuntil(b"\r\n\r\n")
                method, target, headers = _parse_head(raw_head[:-4])
                action, oid = self.policy.route(method, target)
                length = int(headers.get("content-length", "0"))
                if length > (self.policy.max_archive if action == "archive" else SMALL_BODY):
                    raise Denied("request body too large")
                if action != "archive" and length:
                    body = await reader.readexactly(length)
            if action in ("volume-create", "container-create"):
                parsed = loads(body)
                if action == "volume-create":
                    self.policy.check_volume(parsed)
                else:
                    self.policy.check_container(parsed)
                body, content_type = json.dumps(parsed).encode(), "application/json"
            elif action == "archive":
                content_type = "application/x-tar"
            elif body.strip() not in (b"", b"{}", b"null"):
                raise Denied("this call takes no body")
            else:
                body = b""
        except Denied as exc:
            log.warning("denied: %s", exc)
            writer.write(_deny(str(exc), exc.status))
            return
        except asyncio.LimitOverrunError:
            writer.write(_deny("request head too large"))
            return
        except TimeoutError:
            writer.write(_deny("request took too long"))
            return
        except (ValueError, KeyError, RecursionError) as exc:
            log.warning("denied: unreadable request (%s)", type(exc).__name__)
            writer.write(_deny("unreadable request"))
            return

        if action in ("container-create", "volume-create"):
            async with self.lock:
                held = self.policy.containers if action == "container-create" else self.policy.volumes
                if len(held) >= self.policy.max_containers:
                    writer.write(_deny("too many sandboxes at once"))
                    return
                raw = await self._exchange(_build_head(method, target, len(body), content_type) + body)
                self.policy.created(action, *_split_response(raw))
            writer.write(raw)
            return

        up_reader, up_writer = await asyncio.open_unix_connection(self.socket_path)
        try:
            up_writer.write(
                _build_head(method, target, length if action == "archive" else 0, content_type, action == "attach")
            )
            if action == "archive":
                # Passed through in pieces: several large projects must not fill the guard's memory.
                await self._copy_exactly(reader, up_writer, length)
            await up_writer.drain()
            first = await up_reader.read(65536)
            if action in ("container-remove", "volume-remove"):
                self.policy.removed(action, oid, _status(first))
            writer.write(first)
            await writer.drain()
            tasks = [
                asyncio.create_task(_pipe(up_reader, writer)),
                asyncio.create_task(_drain_until_eof(reader)),
            ]
            _, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
        finally:
            up_writer.close()

    @staticmethod
    async def _copy_exactly(reader, writer, length: int) -> None:
        async with asyncio.timeout(READ_TIMEOUT):
            while length:
                chunk = await reader.read(min(65536, length))
                if not chunk:
                    raise ConnectionError("client left while sending files")
                length -= len(chunk)
                writer.write(chunk)
                await writer.drain()

    # ------------------------------------------------------------------ clean-up

    async def remove_leftovers(self) -> int:
        """At start: this guard knows none of the sandboxes an earlier one created, so nobody
        could stop or remove them any more. Remove everything that carries the label."""
        flt = quote(json.dumps({"label": [f"{self.policy.label}=1"]}))
        removed = 0
        for item in await self._get(f"/containers/json?all=1&filters={flt}") or []:
            removed += await self._delete(f"/containers/{item['Id']}?force=1&v=1")
        for item in (await self._get(f"/volumes?filters={flt}") or {}).get("Volumes") or []:
            removed += await self._delete(f"/volumes/{item['Name']}?force=1")
        return removed

    async def reap(self) -> int:
        """Remove what the runner should have removed long ago (it crashed or was restarted)."""
        limit = time.monotonic() - self.policy.max_lifetime
        removed = 0
        for cid in [c for c, t in self.policy.containers.items() if t < limit]:
            if await self._delete(f"/containers/{cid}?force=1&v=1"):
                self.policy.containers.pop(cid, None)
                removed += 1
        for name in [v for v, t in self.policy.volumes.items() if t < limit]:
            if await self._delete(f"/volumes/{name}?force=1"):
                self.policy.volumes.pop(name, None)
                removed += 1
        return removed

    async def reap_forever(self, every: float) -> None:
        while True:
            await asyncio.sleep(every)
            try:
                if n := await self.reap():
                    log.warning("removed %s sandbox objects that outlived the limit", n)
            except (OSError, ValueError):
                log.exception("clean-up failed, will retry")

    async def _get(self, path: str):
        status, body = _split_response(await self._exchange(_build_head("GET", path, 0)))
        return json.loads(body) if status == 200 else None

    async def _delete(self, path: str) -> bool:
        status, _ = _split_response(await self._exchange(_build_head("DELETE", path, 0)))
        return status in (200, 204, 404)

    async def _exchange(self, request: bytes) -> bytes:
        up_reader, up_writer = await asyncio.open_unix_connection(self.socket_path)
        try:
            up_writer.write(request)
            await up_writer.drain()
            return await up_reader.read(-1)
        finally:
            up_writer.close()


async def _pipe(src: asyncio.StreamReader, dst: asyncio.StreamWriter) -> None:
    try:
        while chunk := await src.read(65536):
            dst.write(chunk)
            await dst.drain()
    except ConnectionError:
        pass


async def _drain_until_eof(src: asyncio.StreamReader) -> None:
    """A checked request is the only one on its connection: anything after it is dropped."""
    try:
        while await src.read(65536):
            pass
    except ConnectionError:
        pass


async def serve(guard: Guard, host: str, port: int) -> asyncio.base_events.Server:
    return await asyncio.start_server(guard.handle, host, port, limit=MAX_HEAD)


def main() -> None:
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(asctime)s %(name)s %(message)s")
    policy = Policy.from_env()
    guard = Guard(policy, os.environ.get("GUARD_DOCKER_SOCKET", "/var/run/docker.sock"))
    host = os.environ.get("GUARD_HOST", "0.0.0.0")
    port = int(os.environ.get("GUARD_PORT", "2375"))

    async def run() -> None:
        if n := await guard.remove_leftovers():
            log.warning("removed %s sandbox objects left by an earlier run", n)
        server = await serve(guard, host, port)
        log.info(
            "listening on %s:%s for image %s, runtime %s", host, port, policy.image, policy.required_runtime or "any"
        )
        async with server, asyncio.TaskGroup() as tasks:
            tasks.create_task(guard.reap_forever(min(30.0, policy.max_lifetime / 2)))
            await server.serve_forever()

    asyncio.run(run())


if __name__ == "__main__":
    main()
