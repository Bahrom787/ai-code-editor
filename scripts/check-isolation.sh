#!/bin/sh
# Checks the untrusted-code profile on this host, against the running stack:
#   sh scripts/check-isolation.sh
# Run it after every update of Docker, gVisor or the host kernel. Exit code 0 = all checks passed.
set -eu
cd "$(dirname "$0")/.."
compose="docker compose -f docker-compose.yml -f docker-compose.untrusted.yml"
fail() { echo "НЕ ПРОЙДЕНО: $1" >&2; exit 1; }
ok() { echo "ok: $1"; }

docker info --format '{{json .Runtimes}}' | grep -q '"runsc"' || fail "runsc не подключён к Docker (runsc install, перезагрузка Docker)"
ok "Docker знает runtime runsc"

$compose exec -T sandbox sh -c 'test ! -e /var/run/docker.sock' || fail "у runner есть Docker-сокет"
ok "у runner нет Docker-сокета"

$compose exec -T sandbox python - <<'PY' || fail "запуск через runner"
import json, os, urllib.request
import docker

token = {"Authorization": "Bearer " + os.environ["SANDBOX_TOKEN"], "Content-Type": "application/json"}

def call(path, body=None):
    data = None if body is None else json.dumps(body).encode()
    return urllib.request.urlopen(urllib.request.Request("http://localhost:8100" + path, data=data, headers=token)).read().decode()

limits = json.loads(call("/limits"))
assert limits["profile"] == "untrusted" and limits["runtime"] == "runsc", limits
print("ok: runner работает в профиле untrusted с runsc")

events = [json.loads(line) for line in call("/run", {"command": "dmesg | head -3; cat /proc/version; echo done"}).splitlines()]
out = "".join(e.get("data", "") for e in events)
host = open("/proc/version").read().strip()
assert "gvisor" in out.lower() and host not in out and events[-1].get("code") == 0, events
print("ok: код видит ядро gVisor, а не ядро хоста")

client = docker.from_env()
try:
    client.containers.create(os.environ["SANDBOX_IMAGE"], ["id"], runtime="runc")
except docker.errors.APIError as exc:
    assert "sandbox-guard" in str(exc), exc
    print("ok: guard отклоняет контейнер без gVisor")
else:
    raise SystemExit("guard пропустил контейнер без gVisor")
PY

left=$(docker ps -aq --filter label=ace-sandbox=1 | wc -l)
[ "$left" -eq 0 ] || fail "остались контейнеры песочницы: $left"
ok "после запуска контейнеров не осталось"
echo "Все проверки пройдены."
