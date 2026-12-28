"""End to end against a real Docker daemon: runner -> sandbox-guard -> Docker.

Runs only when SANDBOX_E2E_IMAGE names an image that exists on the local daemon
(CI builds ./image for it; any image with /bin/sh and a /workspace owned by 65534 works):

    SANDBOX_E2E_IMAGE=ace-sandbox:latest pytest tests/test_guard_e2e.py
"""

import asyncio
import json
import os
import sys
import threading
from pathlib import Path

import pytest

IMAGE = os.environ.get("SANDBOX_E2E_IMAGE", "")
SOCKET = os.environ.get("SANDBOX_E2E_SOCKET", "/var/run/docker.sock")
pytestmark = pytest.mark.skipif(not IMAGE or not os.path.exists(SOCKET), reason="needs SANDBOX_E2E_IMAGE and a Docker daemon")

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE / "guard"))
sys.path.insert(0, str(HERE))
LABEL = "ace-sandbox"


@pytest.fixture(scope="module")
def guard_url():
    import guard

    policy = guard.Policy(image=IMAGE, label=LABEL, max_memory=512 << 20, max_pids=256, max_containers=4)
    loop = asyncio.new_event_loop()
    started = threading.Event()
    box = {}

    def run():
        asyncio.set_event_loop(loop)
        server = loop.run_until_complete(guard.serve(policy, SOCKET, "127.0.0.1", 0))
        box["port"] = server.sockets[0].getsockname()[1]
        box["policy"] = policy
        started.set()
        loop.run_forever()

    threading.Thread(target=run, daemon=True).start()
    started.wait(10)
    yield f"tcp://127.0.0.1:{box['port']}", box["policy"]
    loop.call_soon_threadsafe(loop.stop)


@pytest.fixture(scope="module")
def runner(guard_url):
    os.environ.update({
        "DOCKER_HOST": guard_url[0], "SANDBOX_TOKEN": "t" * 32, "SANDBOX_IMAGE": IMAGE,
        "SANDBOX_MEMORY": "128m", "SANDBOX_PIDS": "64", "SANDBOX_MAX_OUTPUT": "65536",
    })
    import runner as r
    from fastapi.testclient import TestClient

    return TestClient(r.app)


def run(client, command, timeout=20, files=()):
    r = client.post("/run", headers={"Authorization": "Bearer " + "t" * 32},
                    json={"command": command, "timeout": timeout, "files": list(files)})
    assert r.status_code == 200
    events = [json.loads(line) for line in r.text.splitlines() if line]
    out = "".join(e.get("data", "") for e in events if e["type"] in ("stdout", "stderr"))
    return events[-1], out


def test_health_and_run(runner):
    assert runner.get("/health").json()["image_present"] is True
    end, out = run(runner, "echo hello && id -u && cat note.txt", files=[{"path": "note.txt", "content": "from file"}])
    assert end["type"] == "exit" and end["code"] == 0, (end, out)
    assert "hello" in out and "65534" in out and "from file" in out


def test_no_token_no_run(runner):
    assert runner.post("/run", json={"command": "id"}).status_code == 401


def test_inside_the_sandbox(runner):
    end, out = run(runner, "touch /etc/x; echo rc=$?")
    assert "rc=1" in out, out  # read-only root
    end, out = run(runner, "cat /proc/self/status | grep CapEff")
    assert "0000000000000000" in out, out  # no capabilities
    end, out = run(runner, "ls /sys/class/net")
    assert out.split() == ["lo"], out  # no network interface but loopback
    end, out = run(runner, "sleep 30", timeout=2)
    assert end["timed_out"] is True
    end, out = run(runner, "i=0; while [ $i -lt 200 ]; do sleep 5 & i=$((i+1)); done; echo spawned")
    assert "can't fork" in out, out  # process limit (64) stops the loop


def test_output_limit(runner):
    end, out = run(runner, "yes | head -c 1000000")
    assert end["output_truncated"] is True


def test_cleanup(runner, guard_url):
    run(runner, "echo bye")
    policy = guard_url[1]
    assert not policy.containers and not policy.volumes


def test_direct_attacks_through_the_guard(guard_url):
    import docker
    from docker.errors import APIError

    c = docker.DockerClient(base_url=guard_url[0], version="1.43")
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
    host = docker.DockerClient(base_url="unix://" + SOCKET)
    other = host.containers.create(IMAGE, ["true"])
    try:
        with pytest.raises(APIError, match="sandbox-guard"):
            c.api.start(other.id)
        with pytest.raises(APIError, match="sandbox-guard"):
            c.api.remove_container(other.id, force=True)
    finally:
        other.remove(force=True)


def test_one_request_per_connection(guard_url):
    """A forbidden request pipelined after an allowed one on the same connection never reaches Docker."""
    import socket

    port = int(guard_url[0].rsplit(":", 1)[1])
    s = socket.create_connection(("127.0.0.1", port))
    s.sendall(b"GET /_ping HTTP/1.1\r\nHost: x\r\n\r\nGET /containers/json HTTP/1.1\r\nHost: x\r\n\r\n")
    data = b""
    s.settimeout(5)
    while chunk := s.recv(65536):
        data += chunk
    s.close()
    assert data.count(b"HTTP/1.1") == 1 and b"OK" in data


@pytest.mark.parametrize("end", [b"\n\n", b"\n\r\n"])
def test_request_hidden_in_a_header_never_reaches_docker(guard_url, end):
    """Docker ends a header line at a bare LF. Before the check in _parse_head this returned the
    host's container list: a second request that the guard had seen only as a header value."""
    import socket

    port = int(guard_url[0].rsplit(":", 1)[1])
    s = socket.create_connection(("127.0.0.1", port))
    s.sendall(b"GET /_ping HTTP/1.1\r\nHost: x\r\nX: a" + end + b"GET /containers/json?all=1 HTTP/1.1\nHost: x\n\r\n\r\n")
    data = b""
    s.settimeout(5)
    while chunk := s.recv(65536):
        data += chunk
    s.close()
    assert data.startswith(b"HTTP/1.1 4") or data.count(b"HTTP/1.1 200") == 1
    assert b"[" not in data.partition(b"\r\n\r\n")[2]
