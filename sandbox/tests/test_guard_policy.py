"""sandbox-guard policy: what the runner sends passes, everything that widens it is refused.

The allowed body is captured from docker-py itself, called with exactly the runner's
arguments, so a docker-py upgrade that changes the body shows up here first.
"""

import asyncio
import copy
import json
import sys
from pathlib import Path

import docker
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "guard"))
import guard  # noqa: E402
from guard import Denied, Policy  # noqa: E402

IMAGE = "ace-sandbox:latest"
LABEL = "ace-sandbox"
VOL = "a" * 64
CID = "b" * 64
WORKSPACE = Policy(image=IMAGE, label=LABEL).volume_options()


class _Captured(Exception):
    pass


def _capture(call):
    c = docker.DockerClient(base_url="unix:///nonexistent.sock", version="1.43")
    seen = {}

    def grab(url, data=None, **kw):
        seen["url"], seen["data"] = url, data
        raise _Captured

    c.api._post_json = grab
    with pytest.raises(_Captured):
        call(c)
    return seen


def runner_body(**overrides):
    kwargs = dict(
        image=IMAGE, command=["sh", "-c", "echo hi"], working_dir="/workspace", user="65534:65534",
        network_mode="none", mem_limit="256m", memswap_limit="256m", nano_cpus=int(0.5e9), pids_limit=128,
        cap_drop=["ALL"], security_opt=["no-new-privileges"], read_only=True,
        tmpfs={"/tmp": "rw,nosuid,nodev,size=64m"},
        ulimits=[docker.types.Ulimit(name="fsize", soft=10 << 20, hard=10 << 20),
                 docker.types.Ulimit(name="nofile", soft=256, hard=256)],
        volumes={VOL: {"bind": "/workspace", "mode": "rw"}},
        environment={"HOME": "/tmp", "TERM": "xterm-256color", "FORCE_COLOR": "1"},
        labels={LABEL: "1"}, log_config=docker.types.LogConfig(type="none"),
        detach=True, stdin_open=False, tty=False,
    )
    kwargs.update(overrides)
    seen = _capture(lambda c: c.containers.create(**kwargs))
    assert seen["url"].endswith("/containers/create")
    return json.loads(json.dumps(seen["data"]))


@pytest.fixture
def policy():
    p = Policy(image=IMAGE, label=LABEL)
    p.volumes[VOL] = p.containers[CID] = 0.0
    return p


def test_runner_body_is_allowed(policy):
    policy.check_container(runner_body())


def test_runner_volume_is_allowed(policy):
    seen = _capture(lambda c: c.volumes.create(driver="local", driver_opts=WORKSPACE, labels={LABEL: "1"}))
    policy.check_volume(seen["data"])


@pytest.mark.parametrize(
    "overrides",
    [
        {"privileged": True},
        {"cap_add": ["SYS_ADMIN"]},
        {"cap_drop": ["NET_RAW"]},
        {"security_opt": ["no-new-privileges", "seccomp=unconfined"]},
        {"security_opt": ["apparmor=unconfined"]},
        {"network_mode": "host"},
        {"network_mode": "bridge"},
        {"pid_mode": "host"},
        {"ipc_mode": "host"},
        {"userns_mode": "host"},
        {"read_only": False},
        {"user": "0:0"},
        {"image": "alpine:latest"},
        {"devices": ["/dev/sda:/dev/sda"]},
        {"volumes": {"/": {"bind": "/host", "mode": "rw"}}},
        {"volumes": {"/var/run/docker.sock": {"bind": "/workspace", "mode": "rw"}}},
        {"volumes": {"c" * 64: {"bind": "/workspace", "mode": "rw"}}},
        {"volumes": {VOL: {"bind": "/etc", "mode": "rw"}}},
        {"mounts": [docker.types.Mount("/host", "/", type="bind")]},
        {"mem_limit": "64g", "memswap_limit": "64g"},
        {"memswap_limit": "-1"},
        {"nano_cpus": 64 * 10**9},
        {"pids_limit": 100000},
        {"pids_limit": -1},
        {"tmpfs": {"/tmp": "rw,size=64m"}},
        {"tmpfs": {"/tmp": "rw,nosuid,nodev,size=64g"}},
        {"tmpfs": {"/tmp": "rw,nosuid,nodev,size=64m", "/etc": "rw"}},
        {"ulimits": []},
        {"ulimits": [docker.types.Ulimit(name="fsize", soft=1 << 40, hard=1 << 40),
                     docker.types.Ulimit(name="nofile", soft=256, hard=256)]},
        {"sysctls": {"net.ipv4.ip_forward": "1"}},
        {"cgroup_parent": "/"},
        {"runtime": "nvidia"},
        {"labels": {LABEL: "1", "other": "x"}},
        {"labels": {}},
        {"working_dir": "/"},
        {"stdin_open": True},
        {"tty": True},
        {"entrypoint": ["/bin/sh"]},
        {"ports": {"8000/tcp": 8000}},
        {"extra_hosts": {"x": "1.2.3.4"}},
        {"volumes_from": ["other"]},
        {"oom_kill_disable": True},
        {"environment": {"HOME": "/tmp", "OPENROUTER_API_KEY": "x"}},
        {"environment": {"LD_PRELOAD": "/workspace/x.so"}},
        {"log_config": docker.types.LogConfig(type="json-file")},
        {"log_config": docker.types.LogConfig(type="syslog", config={"syslog-address": "tcp://1.2.3.4:514"})},
        {"device_requests": [docker.types.DeviceRequest(count=-1, capabilities=[["gpu"]])]},
    ],
)
def test_widening_is_refused(policy, overrides):
    with pytest.raises(Denied):
        policy.check_container(runner_body(**overrides))


def test_case_folded_duplicate_keys_are_refused(policy):
    body = runner_body()
    raw = json.dumps(body)[:-1] + ', "hostconfig": {"Privileged": true}}'
    with pytest.raises(Denied):
        policy.check_container(guard.loads(raw.encode()))
    nested = copy.deepcopy(body)
    raw = json.dumps(nested).replace('"ReadonlyRootfs": true', '"ReadonlyRootfs": true, "readonlyrootfs": false')
    with pytest.raises(Denied):
        policy.check_container(guard.loads(raw.encode()))


def test_unknown_fields_are_refused(policy):
    body = runner_body()
    body["HostConfig"]["Privileged"] = False  # even a harmless value of an unlisted key
    with pytest.raises(Denied):
        policy.check_container(body)
    body = runner_body()
    body["Platform"] = "linux"
    with pytest.raises(Denied):
        policy.check_container(body)


def test_fixed_command(policy):
    policy.fixed_cmd = ["python3", "/opt/judge/judge.py"]
    policy.check_container(runner_body(command=["python3", "/opt/judge/judge.py"]))
    with pytest.raises(Denied):
        policy.check_container(runner_body(command=["sh", "-c", "id"]))


def test_required_runtime(policy):
    policy.required_runtime = "runsc"
    policy.check_container(runner_body(runtime="runsc"))
    with pytest.raises(Denied):
        policy.check_container(runner_body())


@pytest.mark.parametrize(
    "body",
    [
        {"Name": "mine", "DriverOpts": WORKSPACE, "Labels": {LABEL: "1"}},
        {"Labels": {LABEL: "1"}},  # no size: could fill the host disk
        {"DriverOpts": WORKSPACE | {"o": WORKSPACE["o"].replace("size=134217728", "size=99999999999")}, "Labels": {LABEL: "1"}},
        {"DriverOpts": WORKSPACE | {"o": WORKSPACE["o"].replace(",nosuid", "")}, "Labels": {LABEL: "1"}},
        {"Driver": "local", "DriverOpts": {"type": "none", "o": "bind", "device": "/"}, "Labels": {LABEL: "1"}},
        {"Driver": "nfs", "DriverOpts": WORKSPACE, "Labels": {LABEL: "1"}},
        {"DriverOpts": WORKSPACE, "Labels": {}},
        {"DriverOpts": WORKSPACE, "Labels": {LABEL: "1"}, "ClusterVolumeSpec": {}},
    ],
)
def test_volume_widening_is_refused(policy, body):
    with pytest.raises(Denied):
        policy.check_volume(body)


@pytest.mark.parametrize(
    "method,target",
    [
        ("GET", "/_ping"),
        ("HEAD", "/_ping"),
        ("GET", "/v1.43/version"),
        ("GET", f"/v1.43/images/{IMAGE}/json"),
        ("POST", "/v1.43/containers/create"),
        ("POST", "/v1.43/volumes/create"),
        ("POST", f"/v1.43/containers/{CID}/start"),
        ("POST", f"/v1.43/containers/{CID}/attach?stream=1&logs=1&stdout=1&stderr=1"),
        ("POST", f"/v1.43/containers/{CID}/wait"),
        ("POST", f"/v1.43/containers/{CID}/kill"),
        ("GET", f"/v1.43/containers/{CID}/json"),
        ("PUT", f"/v1.43/containers/{CID}/archive?path=/workspace"),
        ("DELETE", f"/v1.43/containers/{CID}?v=False&link=False&force=True"),
        ("DELETE", f"/v1.43/volumes/{VOL}?force=True"),
    ],
)
def test_runner_calls_are_routed(policy, method, target):
    policy.route(method, target)


@pytest.mark.parametrize(
    "method,target",
    [
        ("GET", "/v1.43/containers/json"),
        ("GET", "/v1.43/info"),
        ("GET", "/v1.43/events"),
        ("POST", "/v1.43/build"),
        ("POST", "/v1.43/images/create?fromImage=alpine"),
        ("POST", "/v1.43/commit"),
        ("GET", "/v1.43/images/alpine:latest/json"),
        ("POST", f"/v1.43/containers/{CID}/exec"),
        ("POST", f"/v1.43/containers/{CID}/update"),
        ("POST", f"/v1.43/containers/{CID}/attach?stdin=1&stream=1"),
        ("PUT", f"/v1.43/containers/{CID}/archive?path=/etc"),
        ("PUT", f"/v1.43/containers/{CID}/archive?path=/workspace&path=/"),
        ("GET", f"/v1.43/containers/{CID}/archive?path=/workspace"),
        ("POST", f"/v1.43/containers/{'c' * 64}/start"),
        ("DELETE", f"/v1.43/containers/{'c' * 64}?force=1"),
        ("DELETE", f"/v1.43/containers/{CID}?link=True"),
        ("DELETE", f"/v1.43/volumes/{'c' * 64}"),
        ("POST", "/v1.43/containers/create?name=x"),
        ("POST", "/v1.43/containers/%2e%2e/create"),
        ("POST", f"/v1.43/containers/{CID}/../create"),
        ("POST", "/v1.43/swarm/init"),
        ("POST", "/v1.43/plugins/pull"),
        ("POST", "/session"),
        ("POST", "/grpc"),
    ],
)
def test_other_calls_are_refused(policy, method, target):
    with pytest.raises(Denied):
        policy.route(method, target)


@pytest.mark.parametrize(
    "head",
    [
        "GET /_ping HTTP/1.1\r\nHost: d\r\nX: a\n\nGET /containers/json HTTP/1.1\nHost: d",  # LF inside a header
        "GET /_ping HTTP/1.1\nX: a\r\nHost: d",  # LF inside the request line
        "GET /_ping HTTP/1.1\r\nHost: d\rX: a",
        "GET /_ping HTTP/1.1\r\nHost: d\x00",
        "GET /_ping  HTTP/1.1\r\nHost: d",
        "GET /_ping HTTP/1.0\r\nHost: d",
        "GET http://d/_ping HTTP/1.1\r\nHost: d",
        "GET /_ping HTTP/1.1\r\nHost : d",
        "GET /_ping HTTP/1.1\r\nHost: d\r\n folded: x",
        "GET /_ping HTTP/1.1\r\nno colon",
    ],
)
def test_ambiguous_heads_are_refused(head):
    """Anything that Docker's HTTP parser could split differently than the guard does."""
    with pytest.raises(Denied):
        guard._parse_head(head.encode("latin-1"))


def test_plain_head_is_read():
    head = f"POST /v1.43/containers/{CID}/start HTTP/1.1\r\nHost: d:2375\r\nContent-Length: 0\r\nAccept: */*"
    assert guard._parse_head(head.encode()) == (
        "POST", f"/v1.43/containers/{CID}/start", {"host": "d:2375", "content-length": "0", "accept": "*/*"},
    )


def test_tracking():
    p = Policy(image=IMAGE, label=LABEL)
    p.created("container-create", 201, json.dumps({"Id": CID, "Warnings": []}).encode())
    p.created("volume-create", 201, json.dumps({"Name": VOL}).encode())
    p.created("container-create", 400, json.dumps({"Id": "c" * 64}).encode())
    assert set(p.containers) == {CID} and set(p.volumes) == {VOL}
    p.removed("container-remove", CID, 204)
    p.removed("volume-remove", VOL, 404)
    assert not p.containers and not p.volumes


def test_from_env():
    p = Policy.from_env({"GUARD_IMAGE": IMAGE, "GUARD_LABEL": LABEL, "GUARD_MAX_MEMORY": "512m",
                         "GUARD_FIXED_CMD": '["python3", "/opt/judge/judge.py"]'})
    assert p.max_memory == 512 << 20 and p.fixed_cmd == ["python3", "/opt/judge/judge.py"]
    with pytest.raises(SystemExit):
        Policy.from_env({})


def test_runner_and_guard_agree_on_the_workspace(monkeypatch):
    monkeypatch.setenv("SANDBOX_TOKEN", "t" * 32)
    sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
    sys.modules.pop("runner", None)
    monkeypatch.delenv("SANDBOX_WORKSPACE_SIZE", raising=False)
    import runner

    assert runner.volume_options() == WORKSPACE


@pytest.mark.parametrize(
    "head",
    [
        "get /_ping HTTP/1.1",
        "CONNECT /_ping HTTP/1.1",
        "GET /_ping HTTP/1.1\r\nHost: a\r\nHost: b",
        "POST /containers/create HTTP/1.1\r\nTransfer-Encoding: chunked",
        "POST /containers/create HTTP/1.1\r\nContent-Length: +5",
        "POST /containers/create HTTP/1.1\r\nContent-Length: 5, 5",
        "POST /containers/create HTTP/1.1\r\nContent-Length: 5\r\nContent-Length: 6",
    ],
)
def test_other_unusual_heads_are_refused(head):
    with pytest.raises(Denied):
        guard._parse_head(head.encode("latin-1"))


class FakeDocker:
    """Records the exact bytes that reach the Docker socket."""

    def __init__(self, path):
        self.path, self.requests = str(path), []

    async def __aenter__(self):
        async def handle(reader, writer):
            head = await reader.readuntil(b"\r\n\r\n")
            length = next((int(x.split(b":")[1]) for x in head.split(b"\r\n") if x.lower().startswith(b"content-length")), 0)
            self.requests.append(head + (await reader.readexactly(length) if length else b""))
            body = b'{"Id": "%s"}' % (b"d" * 64)
            writer.write(b"HTTP/1.1 201 Created\r\nContent-Length: %d\r\n\r\n%s" % (len(body), body))
            writer.close()

        self.server = await asyncio.start_unix_server(handle, self.path)
        return self

    async def __aexit__(self, *exc):
        self.server.close()


def _through_guard(tmp_path, policy, request: bytes):
    async def go():
        async with FakeDocker(tmp_path / "d.sock") as docker_side:
            server = await guard.serve(guard.Guard(policy, docker_side.path), "127.0.0.1", 0)
            reader, writer = await asyncio.open_connection("127.0.0.1", server.sockets[0].getsockname()[1])
            writer.write(request)
            await writer.drain()
            answer = await asyncio.wait_for(reader.read(-1), 10)
            writer.close()
            server.close()
            return answer, docker_side.requests

    return asyncio.run(go())


def test_docker_gets_a_request_written_by_the_guard(tmp_path, policy):
    """Client headers do not travel on, and the body is the object that was checked."""
    body = json.dumps(runner_body(), indent=3).encode()
    head = (b"POST /v1.43/containers/create HTTP/1.1\r\nHost: x\r\nX-Registry-Auth: abc\r\n"
            b"Content-Type: text/plain\r\nContent-Length: %d\r\n\r\n" % len(body))
    answer, seen = _through_guard(tmp_path, policy, head + body)
    assert b" 201 " in answer and len(seen) == 1
    sent_head, _, sent_body = seen[0].partition(b"\r\n\r\n")
    assert sent_head.split(b"\r\n") == [
        b"POST /v1.43/containers/create HTTP/1.1", b"Host: docker", b"Content-Type: application/json",
        b"Content-Length: %d" % len(sent_body), b"Connection: close",
    ]
    assert json.loads(sent_body) == json.loads(body)
    assert "d" * 64 in policy.containers


def test_refused_requests_never_reach_docker(tmp_path, policy):
    for i, raw in enumerate((
        b"GET /_ping HTTP/1.1\r\nHost: x\r\nX-A: a\nX-B: b\r\n\r\n",
        b"POST /v1.43/containers/%s/start HTTP/1.1\r\nContent-Length: 20\r\n\r\n" % CID.encode() + b'{"Privileged": true}',
        b"GET /v1.43/containers/json HTTP/1.1\r\n\r\n",
    )):
        (tmp_path / str(i)).mkdir()
        answer, seen = _through_guard(tmp_path / str(i), policy, raw)
        assert answer.startswith((b"HTTP/1.1 403", b"HTTP/1.1 404")) and seen == [], raw


def test_untrusted_profile_needs_gvisor(monkeypatch):
    import subprocess

    def start(**env):
        return subprocess.run(
            [sys.executable, "-c", "import runner"], cwd=Path(__file__).resolve().parents[1], capture_output=True, text=True,
            env={"PATH": "/usr/bin:/bin", "SANDBOX_TOKEN": "t" * 32, **env},
        )

    refused = start(SANDBOX_PROFILE="untrusted")
    assert refused.returncode != 0 and "gVisor" in refused.stderr
    assert start(SANDBOX_PROFILE="untrusted", SANDBOX_RUNTIME="runsc").returncode == 0
    assert start().returncode == 0
