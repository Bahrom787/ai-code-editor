"""sandbox-guard policy: what the runner sends passes, everything that widens it is refused.

The allowed body is captured from docker-py itself, called with exactly the runner's
arguments, so a docker-py upgrade that changes the body shows up here first.
"""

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
        labels={LABEL: "1"}, detach=True, stdin_open=False, tty=False,
    )
    kwargs.update(overrides)
    seen = _capture(lambda c: c.containers.create(**kwargs))
    assert seen["url"].endswith("/containers/create")
    return json.loads(json.dumps(seen["data"]))


@pytest.fixture
def policy():
    p = Policy(image=IMAGE, label=LABEL)
    p.volumes.add(VOL)
    p.containers.add(CID)
    return p


def test_runner_body_is_allowed(policy):
    policy.check_container(runner_body())


def test_runner_volume_is_allowed(policy):
    seen = _capture(lambda c: c.volumes.create(labels={LABEL: "1"}))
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
        {"Name": "mine", "Labels": {LABEL: "1"}},
        {"Driver": "local", "DriverOpts": {"type": "none", "o": "bind", "device": "/"}, "Labels": {LABEL: "1"}},
        {"Driver": "nfs", "Labels": {LABEL: "1"}},
        {"Labels": {}},
        {"Labels": {LABEL: "1"}, "ClusterVolumeSpec": {}},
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
    method, target, version, headers = guard._parse_head(head.encode())
    assert (method, target, version) == ("POST", f"/v1.43/containers/{CID}/start", "HTTP/1.1")
    assert headers == [("Host", "d:2375"), ("Content-Length", "0"), ("Accept", "*/*")]


def test_tracking():
    p = Policy(image=IMAGE, label=LABEL)
    p.created("container-create", 201, json.dumps({"Id": CID, "Warnings": []}).encode())
    p.created("volume-create", 201, json.dumps({"Name": VOL}).encode())
    p.created("container-create", 400, json.dumps({"Id": "c" * 64}).encode())
    assert p.containers == {CID} and p.volumes == {VOL}
    p.removed("container-remove", CID, 204)
    p.removed("volume-remove", VOL, 404)
    assert not p.containers and not p.volumes


def test_from_env():
    p = Policy.from_env({"GUARD_IMAGE": IMAGE, "GUARD_LABEL": LABEL, "GUARD_MAX_MEMORY": "512m",
                         "GUARD_FIXED_CMD": '["python3", "/opt/judge/judge.py"]'})
    assert p.max_memory == 512 << 20 and p.fixed_cmd == ["python3", "/opt/judge/judge.py"]
    with pytest.raises(SystemExit):
        Policy.from_env({})
