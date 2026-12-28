"""sandbox-guard: the only process that can reach the Docker socket.

The runner used to mount /var/run/docker.sock itself. Whoever controls a process with that
socket controls the host as root, so a bug in the runner (or a leaked SANDBOX_TOKEN plus a
bug) would have been a full host compromise.

Now the runner talks to this guard over a private Docker network instead. The guard speaks
the Docker Engine API, but forwards only the handful of calls the runner needs, and only in
the shape the runner sends them:

  * containers are created only from SANDBOX_IMAGE, as uid 65534, without network, with
    every capability dropped, no-new-privileges, a read-only root, bounded memory/CPU/PIDs,
    and with exactly one bind: a volume this guard created, mounted at /workspace;
  * any HostConfig key outside a short allowlist (Privileged, CapAdd, Devices, Mounts,
    PidMode, ...) is refused, so new Docker options are refused by default;
  * volumes are created only with the local driver and no driver options (driver options
    can bind host paths);
  * start/attach/wait/kill/inspect/remove/archive work only on containers and volumes that
    this guard itself created; exec, build, pull, commit, list, events, ... are refused;
  * at most GUARD_MAX_CONTAINERS sandbox containers exist at a time.

Each client connection carries exactly one request (the guard adds ``Connection: close``),
so a second request can never ride a connection after the first one was checked. The head
is not relayed as received: the guard refuses control characters in it (Docker ends a line at
a bare LF, so a header value with one could smuggle a second request) and writes a new head
from the checked request line and a short allowlist of headers. After the request, nothing
the client sends reaches Docker.

Standard library only: nothing else runs next to the socket.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import sys
from dataclasses import dataclass, field
from urllib.parse import parse_qs, urlsplit

log = logging.getLogger("sandbox-guard")

MAX_HEAD = 16 * 1024
SMALL_BODY = 256 * 1024
_VERSION = re.compile(r"^/v\d+\.\d+(?=/)")
_ID = re.compile(r"^[0-9a-f]{64}$")
_VOLUME = re.compile(r"^[0-9a-f]{64}$")
_SIZE = re.compile(r"^(\d+)([kmg]?)$")
_METHOD = re.compile(r"^[A-Z]{1,16}$")
_TARGET = re.compile(r"^/[\x21-\x7e]*$")
_HEADER = re.compile(r"^[A-Za-z0-9-]{1,64}$")
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")
# All that docker-py sends and Docker needs. Expect, Upgrade, HTTP2-Settings, ... are dropped.
_FORWARDED = ("host", "user-agent", "accept", "content-type", "content-length")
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
    m = _SIZE.match(text.strip().lower())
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
    required_runtime: str = ""
    fixed_cmd: list[str] | None = None
    containers: set[str] = field(default_factory=set)
    volumes: set[str] = field(default_factory=set)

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
            required_runtime=env.get("GUARD_REQUIRED_RUNTIME", "").strip(),
            fixed_cmd=json.loads(fixed) if fixed else None,
        )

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
        if body.get("DriverOpts"):
            raise Denied("volume driver options can bind host paths")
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
            "Binds", "Ulimits", "Tmpfs", "PidsLimit", "NanoCpus", "Runtime",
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
            if not isinstance(u, dict) or u.get("Name") not in ("fsize", "nofile", "nproc", "core"):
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
        if action == "container-create" and _ID.match(str(data.get("Id", ""))):
            self.containers.add(data["Id"])
        if action == "volume-create" and _VOLUME.match(str(data.get("Name", ""))):
            self.volumes.add(data["Name"])

    def removed(self, action: str, oid: str, status: int) -> None:
        if status in (200, 204, 404):
            (self.containers if action == "container-remove" else self.volumes).discard(oid)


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


def _parse_head(raw: bytes) -> tuple[str, str, str, list[tuple[str, str]]]:
    """Split a request head, refusing anything Docker could read differently than this guard."""
    lines = raw.decode("latin-1").split("\r\n")
    # Docker (Go) also ends a line at a bare LF. Without this check "X: a\n\nPOST /..." is one
    # header here and a second, unchecked request there.
    if any(_CONTROL.search(line) for line in lines):
        raise Denied("control characters in the request head")
    parts = lines[0].split(" ")
    if len(parts) != 3:
        raise Denied("malformed request line")
    method, target, version = parts
    if not _METHOD.match(method) or not _TARGET.match(target) or version != "HTTP/1.1":
        raise Denied("malformed request line")
    headers = []
    for line in lines[1:]:
        name, colon, value = line.partition(":")
        if not colon or not _HEADER.match(name):
            raise Denied("malformed header")
        headers.append((name, value.strip()))
    return method, target, version, headers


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
        try:
            raw_head = await reader.readuntil(b"\r\n\r\n")
        except asyncio.LimitOverrunError:
            writer.write(_deny("request head too large"))
            return
        try:
            method, target, version, headers = _parse_head(raw_head[:-4])
            lower = {k.lower(): v for k, v in headers}
            names = [k.lower() for k, _ in headers]
            if "transfer-encoding" in lower:
                raise Denied("chunked request bodies are not used by the sandbox")
            if names.count("content-length") > 1 or names.count("host") > 1:
                raise Denied("repeated header")
            if not lower.get("content-length", "0").isdigit():
                raise Denied("bad content length")
            action, oid = self.policy.route(method, target)
            length = int(lower.get("content-length", "0") or 0)
            limit = self.policy.max_archive if action == "archive" else SMALL_BODY
            if length < 0 or length > limit:
                raise Denied("request body too large")
            body = await reader.readexactly(length) if length else b""
            if action == "volume-create":
                self.policy.check_volume(loads(body))
            elif action == "container-create":
                self.policy.check_container(loads(body))
        except Denied as exc:
            log.warning("denied: %s", exc)
            writer.write(_deny(str(exc), exc.status))
            return
        except (ValueError, KeyError) as exc:
            log.warning("denied: unreadable request (%s)", type(exc).__name__)
            writer.write(_deny("unreadable request"))
            return

        kept = [(k, v) for k, v in headers if k.lower() in _FORWARDED]
        if action == "attach":
            kept += [("Connection", "Upgrade"), ("Upgrade", "tcp")]
        else:
            kept.append(("Connection", "close"))
        out_head = f"{method} {target} {version}\r\n" + "".join(f"{k}: {v}\r\n" for k, v in kept) + "\r\n"

        if action == "container-create":
            async with self.lock:
                if len(self.policy.containers) >= self.policy.max_containers:
                    writer.write(_deny("too many sandbox containers at once"))
                    return
                raw = await self._exchange(out_head.encode() + body)
                status, resp = _split_response(raw)
                self.policy.created(action, status, resp)
            writer.write(raw)
            return
        if action == "volume-create":
            raw = await self._exchange(out_head.encode() + body)
            status, resp = _split_response(raw)
            self.policy.created(action, status, resp)
            writer.write(raw)
            return

        up_reader, up_writer = await asyncio.open_unix_connection(self.socket_path)
        try:
            up_writer.write(out_head.encode() + body)
            await up_writer.drain()
            first = await up_reader.read(65536)
            if action in ("container-remove", "volume-remove"):
                self.policy.removed(action, oid, _status(first))
            writer.write(first)
            await writer.drain()
            tasks = [asyncio.create_task(_pipe(up_reader, writer))]
            # Also for attach: the runner only reads output, so its bytes never go to Docker.
            tasks.append(asyncio.create_task(_drain_until_eof(reader)))
            _, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in pending:
                t.cancel()
        finally:
            up_writer.close()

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


async def serve(policy: Policy, socket_path: str, host: str, port: int) -> asyncio.base_events.Server:
    guard = Guard(policy, socket_path)
    return await asyncio.start_server(guard.handle, host, port, limit=MAX_HEAD)


def main() -> None:
    logging.basicConfig(level=logging.INFO, stream=sys.stderr, format="%(asctime)s %(name)s %(message)s")
    policy = Policy.from_env()
    socket_path = os.environ.get("GUARD_DOCKER_SOCKET", "/var/run/docker.sock")
    host = os.environ.get("GUARD_HOST", "0.0.0.0")
    port = int(os.environ.get("GUARD_PORT", "2375"))

    async def run() -> None:
        server = await serve(policy, socket_path, host, port)
        log.info("listening on %s:%s for image %s", host, port, policy.image)
        async with server:
            await server.serve_forever()

    asyncio.run(run())


if __name__ == "__main__":
    main()
