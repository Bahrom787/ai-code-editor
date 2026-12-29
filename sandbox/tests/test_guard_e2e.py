"""End to end against a real Docker daemon: runner -> sandbox-guard -> Docker.

Runs only when SANDBOX_E2E_IMAGE names an image that exists on the local daemon
(CI builds ./image for it):

    SANDBOX_E2E_IMAGE=ace-sandbox:latest pytest tests/test_guard_e2e.py

SANDBOX_E2E_RUNTIME=runsc runs the same tests under gVisor (it must be installed on the host).
Limits are checked twice: by what the code inside can do, and by what Docker reports outside.
"""

import asyncio
import json
import os
import sys
import threading
import time
from contextlib import contextmanager
from pathlib import Path

import pytest

IMAGE = os.environ.get("SANDBOX_E2E_IMAGE", "")
SOCKET = os.environ.get("SANDBOX_E2E_SOCKET", "/var/run/docker.sock")
RUNTIME = os.environ.get("SANDBOX_E2E_RUNTIME", "")
if os.environ.get("SANDBOX_E2E_REQUIRED") and not (IMAGE and os.path.exists(SOCKET)):
    raise RuntimeError("SANDBOX_E2E_REQUIRED is set, but there is no image or no Docker socket")
pytestmark = pytest.mark.skipif(not IMAGE or not os.path.exists(SOCKET), reason="needs SANDBOX_E2E_IMAGE and a Docker daemon")

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE / "guard"))
sys.path.insert(0, str(HERE))
LABEL = "ace-sandbox"
AUTH = {"Authorization": "Bearer " + "t" * 32}


class LiveGuard:
    def __init__(self, **policy):
        import guard

        self.policy = guard.Policy(
            image=IMAGE, label=LABEL, max_memory=512 << 20, max_pids=256, max_containers=4,
            workspace_size="32m", required_runtime=RUNTIME, **policy,
        )
        self.guard = guard.Guard(self.policy, SOCKET)
        self.loop = asyncio.new_event_loop()
        threading.Thread(target=self.loop.run_forever, daemon=True).start()
        server = self.call(guard.serve(self.guard, "127.0.0.1", 0))
        self.port = server.sockets[0].getsockname()[1]
        self.url = f"tcp://127.0.0.1:{self.port}"

    def call(self, coro):
        return asyncio.run_coroutine_threadsafe(coro, self.loop).result(60)


@pytest.fixture(scope="module")
def live():
    return LiveGuard()


@pytest.fixture(scope="module")
def host():
    """The administrator's own view of Docker, past the guard."""
    import docker

    return docker.DockerClient(base_url="unix://" + SOCKET)


@pytest.fixture(scope="module")
def runner(live):
    os.environ.update({
        "DOCKER_HOST": live.url, "SANDBOX_TOKEN": "t" * 32, "SANDBOX_IMAGE": IMAGE, "SANDBOX_RUNTIME": RUNTIME,
        "SANDBOX_MEMORY": "128m", "SANDBOX_CPUS": "0.5", "SANDBOX_PIDS": "64", "SANDBOX_MAX_OUTPUT": "65536",
        "SANDBOX_WORKSPACE_SIZE": "32m", "OPENROUTER_API_KEY": "must-not-travel",
    })
    sys.modules.pop("runner", None)
    import runner as r
    from fastapi.testclient import TestClient

    return TestClient(r.app)


def run(client, command, timeout=30, files=(), stdin=""):
    r = client.post("/run", headers=AUTH, json={"command": command, "timeout": timeout, "files": list(files), "stdin": stdin})
    assert r.status_code == 200
    events = [json.loads(line) for line in r.text.splitlines() if line]
    out = "".join(e.get("data", "") for e in events if e["type"] in ("stdout", "stderr"))
    return events[-1], out


def sandboxes(host):
    return host.containers.list(all=True, filters={"label": f"{LABEL}=1"})


def volumes(host):
    return host.volumes.list(filters={"label": f"{LABEL}=1"})


@contextmanager
def running(client, host, command, timeout=30):
    """Run in the background and give the test the live container as Docker sees it."""
    box = {}
    t = threading.Thread(target=lambda: box.update(result=run(client, command, timeout)))
    t.start()
    deadline = time.monotonic() + 20
    while not (found := [c for c in sandboxes(host) if c.status == "running"]) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert found, box
    yield found[0], box
    t.join(timeout + 30)


def test_health_and_run(runner):
    assert runner.get("/health").json()["image_present"] is True
    end, out = run(runner, "echo hello && id -u && cat src/note.txt && ls -A",
                   files=[{"path": "src/note.txt", "content": "from file"}])
    assert end["type"] == "exit" and end["code"] == 0, (end, out)
    assert "hello" in out and "65534" in out and "from file" in out and "sandbox-ready" not in out


def test_stdin(runner):
    end, out = run(runner, "read a; echo got-$a", stdin="line\n")
    assert end["code"] == 0 and "got-line" in out, (end, out)


def test_no_token_no_run(runner):
    assert runner.post("/run", json={"command": "id"}).status_code == 401


def test_isolation_from_inside(runner):
    _, out = run(runner, "touch /etc/x; echo rc=$?")
    assert "rc=1" in out, out  # read-only root
    _, out = run(runner, "grep -E 'CapEff|CapBnd|NoNewPrivs' /proc/self/status")
    assert out.count("0000000000000000") == 2, out  # no capabilities, none to regain
    _, out = run(runner, "ls /sys/class/net 2>/dev/null; cat /proc/net/dev | grep -c :")
    assert "eth" not in out, out
    _, out = run(runner, "python3 -c \"import socket; socket.create_connection(('1.1.1.1', 53), 3)\" ; echo rc=$?")
    assert "rc=1" in out, out  # no way out
    _, out = run(runner, "ls -la /var/run/docker.sock /run/docker.sock; echo rc=$?")
    assert "rc=0" not in out, out


def test_no_secrets_in_the_container(runner, host):
    """Neither the runner's token nor any key from its environment is visible to user code."""
    with running(runner, host, "env; cat /proc/1/environ | tr '\\0' '\\n'; sleep 2") as (c, box):
        c.reload()
        names = {e.split("=")[0] for e in c.attrs["Config"]["Env"]}
        seen_from_host = json.dumps(c.attrs)
    out = box["result"][1]
    for text in (out, seen_from_host):
        assert "must-not-travel" not in text and "t" * 32 not in text
    assert not {n for n in names if any(w in n for w in ("TOKEN", "SECRET", "KEY", "PASSWORD")) and n != "GPG_KEY"}, names


def test_settings_as_docker_sees_them(runner, host):
    with running(runner, host, "sleep 2") as (c, _):
        c.reload()
        hc, mounts = c.attrs["HostConfig"], c.attrs["Mounts"]
        assert hc["Privileged"] is False and hc["NetworkMode"] == "none" and hc["ReadonlyRootfs"] is True
        assert hc["CapDrop"] == ["ALL"] and not hc["CapAdd"] and hc["SecurityOpt"] == ["no-new-privileges"]
        assert hc["Memory"] == hc["MemorySwap"] == 128 << 20 and hc["NanoCpus"] == 5 * 10**8 and hc["PidsLimit"] == 64
        assert hc["LogConfig"]["Type"] == "none" and c.attrs["Config"]["User"] == "65534:65534"
        assert hc["Runtime"] == (RUNTIME or "runc")
        # The only mount is the workspace: no host path, no Docker socket.
        assert [(m["Type"], m["Destination"]) for m in mounts] == [("volume", "/workspace")]
        assert host.volumes.get(mounts[0]["Name"]).attrs["Options"]["type"] == "tmpfs"


def test_memory_limit(runner):
    end, out = run(runner, "python3 -c \"b = [bytearray(b'x' * (8 << 20)) for _ in range(40)]; print('allocated')\"")
    assert end.get("code") != 0 and "allocated" not in out, (end, out)
    if not RUNTIME:
        assert end["oom_killed"] is True or end["code"] == 137, end


def test_cpu_limit(runner, host):
    """Two busy loops on several cores still get about half of one core."""
    with running(runner, host, "(while :; do :; done) & while :; do :; done", timeout=8) as (c, _):
        time.sleep(1.5)
        a, t0 = c.stats(stream=False)["cpu_stats"], time.monotonic()
        time.sleep(3)
        b, t1 = c.stats(stream=False)["cpu_stats"], time.monotonic()
    cores = (b["cpu_usage"]["total_usage"] - a["cpu_usage"]["total_usage"]) / 1e9 / (t1 - t0)
    print(f"cores used: {cores:.2f}")
    assert 0.1 < cores < 0.7, cores
    assert b["throttling_data"]["throttled_periods"] > 0


# The loop runs in a subshell that dies when it cannot fork; the main shell stays to be measured.
FORK_LOOP = "(i=0; while [ $i -lt 300 ]; do sleep 8 & i=$((i+1)); done; echo spawned-all); exec sleep 6"


@pytest.mark.skipif(bool(RUNTIME), reason="gVisor ends the whole sandbox at the limit, see the next test")
def test_process_limit(runner, host):
    with running(runner, host, FORK_LOOP, timeout=15) as (c, box):
        time.sleep(1)
        peak = c.stats(stream=False)["pids_stats"]["current"]
    print(f"processes: {peak}")
    assert 0 < peak <= 64, peak
    end, out = box["result"]
    assert "spawned-all" not in out
    assert "can't fork" in out or "Resource temporarily unavailable" in out, (end, out)


@pytest.mark.skipif(not RUNTIME, reason="only with another runtime")
def test_process_limit_ends_the_gvisor_sandbox(runner):
    """The limit counts gVisor's own host threads, so a fork loop stops the sandbox as a whole."""
    end, out = run(runner, FORK_LOOP, timeout=15)
    print("fork loop under gVisor:", {k: v for k, v in end.items() if k not in ("stdout", "stderr")}, out[-300:])
    assert "spawned-all" not in out and end["code"] != 0, (end, out)
    end, out = run(runner, "echo still-works")
    assert "still-works" in out  # the next run is not affected


def test_disk_limit(runner):
    """The workspace has a size: many files, each under the per-file limit, cannot fill the host disk."""
    end, out = run(runner, "for i in 1 2 3 4 5 6 7 8; do head -c 8000000 /dev/zero > f$i || echo full; done; echo used=$(du -sk . | cut -f1)=")
    assert "full" in out, (end, out)
    assert 0 < int(out.split("used=")[1].split("=")[0]) <= 33 * 1024, out


def test_timeout_and_output_limit(runner):
    end, _ = run(runner, "sleep 30", timeout=2)
    assert end["timed_out"] is True
    end, _ = run(runner, "yes | head -c 1000000")
    assert end["output_truncated"] is True


def test_nothing_is_left_after_runs(runner, live, host):
    run(runner, "echo bye")
    run(runner, "sleep 30", timeout=1)
    assert not live.policy.containers and not live.policy.volumes
    assert sandboxes(host) == [] and volumes(host) == []


def _abandoned(live):
    """What a runner that crashed in the middle of a run leaves behind."""
    import docker
    import runner as r

    c = docker.DockerClient(base_url=live.url)
    v = c.volumes.create(driver="local", driver_opts=r.volume_options(), labels={LABEL: "1"})
    ct = c.containers.create(
        IMAGE, ["sleep", "600"], user="65534:65534", working_dir="/workspace", network_mode="none", mem_limit="128m",
        memswap_limit="128m", nano_cpus=int(5e8), pids_limit=64, cap_drop=["ALL"], security_opt=["no-new-privileges"],
        read_only=True, tmpfs={"/tmp": "rw,nosuid,nodev,size=16m"}, labels={LABEL: "1"},
        ulimits=[docker.types.Ulimit(name="fsize", soft=1 << 20, hard=1 << 20), docker.types.Ulimit(name="nofile", soft=64, hard=64)],
        volumes={v.name: {"bind": "/workspace", "mode": "rw"}}, log_config=docker.types.LogConfig(type="none"),
        **({"runtime": RUNTIME} if RUNTIME else {}),
    )
    ct.start()


def test_guard_removes_what_a_crashed_runner_left(runner, live, host):
    _abandoned(live)
    assert len(sandboxes(host)) == 1 and live.call(live.guard.reap()) == 0  # still young: not touched
    limit, live.policy.max_lifetime = live.policy.max_lifetime, 0
    try:
        time.sleep(0.1)
        assert live.call(live.guard.reap()) == 2
    finally:
        live.policy.max_lifetime = limit
    assert sandboxes(host) == [] and volumes(host) == [] and not live.policy.containers


def test_restarted_guard_removes_sandboxes_of_the_old_one(runner, live, host):
    _abandoned(live)
    assert live.call(LiveGuard().guard.remove_leftovers()) == 2
    assert sandboxes(host) == [] and volumes(host) == []
    live.policy.containers.clear()
    live.policy.volumes.clear()


def test_direct_attacks_through_the_guard(live, host):
    import docker
    from docker.errors import APIError

    c = docker.DockerClient(base_url=live.url, version="1.43")
    with pytest.raises(APIError, match="sandbox-guard"):
        c.containers.list()
    with pytest.raises(APIError, match="sandbox-guard"):
        c.containers.create(IMAGE, ["id"], privileged=True, user="65534:65534")
    with pytest.raises(APIError, match="sandbox-guard"):
        c.containers.create(IMAGE, ["id"], volumes={"/": {"bind": "/workspace", "mode": "rw"}})
    with pytest.raises(APIError, match="sandbox-guard"):
        c.volumes.create(driver="local", driver_opts={"type": "none", "o": "bind", "device": "/"}, labels={LABEL: "1"})
    with pytest.raises(APIError, match="sandbox-guard"):
        c.images.pull("alpine")
    with pytest.raises(APIError, match="sandbox-guard"):
        c.api.exec_create("0" * 64, ["id"])

    # A container that the guard did not create stays out of reach, even with its full id.
    other = host.containers.create(IMAGE, ["true"])
    try:
        with pytest.raises(APIError, match="sandbox-guard"):
            c.api.start(other.id)
        with pytest.raises(APIError, match="sandbox-guard"):
            c.api.remove_container(other.id, force=True)
    finally:
        other.remove(force=True)


def test_one_request_per_connection(live):
    """A second request on the same connection never reaches Docker."""
    import socket

    s = socket.create_connection(("127.0.0.1", live.port))
    s.sendall(b"GET /_ping HTTP/1.1\r\nHost: x\r\n\r\nGET /containers/json HTTP/1.1\r\nHost: x\r\n\r\n")
    data = b""
    s.settimeout(5)
    while chunk := s.recv(65536):
        data += chunk
    s.close()
    assert data.count(b"HTTP/1.1") == 1 and b"OK" in data


@pytest.mark.parametrize("end", [b"\n\n", b"\n\r\n"])
def test_request_hidden_in_a_header_never_reaches_docker(live, end):
    """Docker ends a header line at a bare LF. Before the check in _parse_head this returned the
    host's container list: a second request that the guard had seen only as a header value."""
    import socket

    s = socket.create_connection(("127.0.0.1", live.port))
    s.sendall(b"GET /_ping HTTP/1.1\r\nHost: x\r\nX: a" + end + b"GET /containers/json?all=1 HTTP/1.1\nHost: x\n\r\n\r\n")
    data = b""
    s.settimeout(5)
    while chunk := s.recv(65536):
        data += chunk
    s.close()
    assert data.startswith(b"HTTP/1.1 4") or data.count(b"HTTP/1.1 200") == 1
    assert b"[" not in data.partition(b"\r\n\r\n")[2]


@pytest.mark.skipif(RUNTIME != "runsc", reason="only under gVisor")
def test_code_runs_on_the_gvisor_kernel(runner):
    _, inside = run(runner, "dmesg 2>/dev/null | head -5; echo; cat /proc/version")
    host_version = Path("/proc/version").read_text().strip()
    print("inside:", inside, "\nhost:", host_version)
    assert host_version not in inside and "gvisor" in inside.lower(), inside
