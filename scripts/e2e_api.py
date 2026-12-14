"""End-to-end check through the Next.js proxy (same path the browser uses).

Usage: E2E_BASE=http://localhost:3000/api python scripts/e2e_api.py  (needs httpx; the stack must be running)
"""
import io, json, sys, zipfile, httpx

import os
B = os.environ.get("E2E_BASE", "http://localhost:3000/api")
c = httpx.Client(base_url=B, timeout=120)
email = f"e2e{__import__('time').time_ns()}@example.com"
r = c.post("/auth/register", json={"email": email, "password": "correct-horse-1", "name": "E2E"}); assert r.status_code == 201, r.text
assert "ace_session" in c.cookies, "cookie not forwarded by proxy"
print("register ok, cookie set via proxy")
p = c.post("/projects", json={"name": "Демо", "template": "python"}).json()
pid = p["id"]; tree = c.get(f"/projects/{pid}/files").json()
print("project", p["runtime"], "files:", [f["path"] for f in tree])
f = c.get(f"/projects/{pid}/files/content", params={"path": "main.py"}).json()
new = f["content"] + "\nprint('изменено через прокси')\n"
s = c.put(f"/projects/{pid}/files/content", params={"path": "main.py"}, json={"content": new, "base_version": f["version"]}); assert s.status_code == 200, s.text
stale = c.put(f"/projects/{pid}/files/content", params={"path": "main.py"}, json={"content": "x", "base_version": f["version"]}); assert stale.status_code == 409
print("save ok, stale save -> 409")

def sse(path, body):
    out = []
    with c.stream("POST", path, json=body) as resp:
        assert resp.status_code == 200, resp.read()
        ev = None
        for line in resp.iter_lines():
            if line.startswith("event:"): ev = line[6:].strip()
            elif line.startswith("data:"): out.append((ev, json.loads(line[5:])))
    return out

ev = sse(f"/projects/{pid}/run", {"command": "python main.py && python -m pytest -q", "timeout": 60})
text = "".join(d.get("data", "") for e, d in ev if e == "output")
print("run events:", [e for e, _ in ev][:3], "...", ev[-1])
print(text.strip()[-300:])
assert ev[-1][0] == "exit" and ev[-1][1]["code"] == 0
ev = sse(f"/projects/{pid}/run", {"command": "curl -s https://example.com || python -c \"import urllib.request;urllib.request.urlopen('http://1.1.1.1',timeout=3)\"", "timeout": 20})
print("network attempt exit:", ev[-1])
m = c.get("/ai/models").json()
print("models:", len(m["models"]), "providers:", m["providers"])
ev = sse(f"/projects/{pid}/ai/chat", {"message": "привет", "model": "openrouter:anthropic/claude-sonnet-4.5", "mode": "chat"})
print("ai chat without key:", ev[-1])
hits = c.get(f"/projects/{pid}/files/search", params={"q": "изменено"}).json(); assert hits, hits
z = c.get(f"/projects/{pid}/export"); assert z.status_code == 200
names = zipfile.ZipFile(io.BytesIO(z.content)).namelist(); print("zip:", names)
imp = c.post("/projects/import-zip", files={"upload": ("demo.zip", z.content, "application/zip")}); assert imp.status_code == 201, imp.text
print("zip re-import ok:", imp.json()["name"], imp.json()["file_count"])
gh = c.get("/github/status").json(); print("github status:", gh)
assert c.get("/sandbox/health").json()["ok"]
other = httpx.Client(base_url=B); other.post("/auth/register", json={"email": "x"+email, "password": "correct-horse-1", "name": "X"})
assert other.get(f"/projects/{pid}").status_code == 404; print("other user cannot read project: 404")
print("ALL OK")
