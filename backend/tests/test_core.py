import io
import zipfile


async def test_register_login_me_logout(anon):
    r = await anon.post("/api/auth/register", json={"email": "Kim@Example.com", "password": "password123"})
    assert r.status_code == 201
    assert r.json()["email"] == "kim@example.com"
    assert "ace_session" in r.cookies
    me = await anon.get("/api/auth/me")
    assert me.status_code == 200
    dup = await anon.post("/api/auth/register", json={"email": "kim@example.com", "password": "password123"})
    assert dup.status_code == 409
    await anon.post("/api/auth/logout")
    anon.cookies.clear()
    assert (await anon.get("/api/auth/me")).status_code == 401
    bad = await anon.post("/api/auth/login", json={"email": "kim@example.com", "password": "wrongpass1"})
    assert bad.status_code == 401
    ok = await anon.post("/api/auth/login", json={"email": "KIM@example.com", "password": "password123"})
    assert ok.status_code == 200
    assert (await anon.get("/api/auth/me")).status_code == 200


async def test_short_password_rejected(anon):
    r = await anon.post("/api/auth/register", json={"email": "a@b.co", "password": "short"})
    assert r.status_code == 422


async def test_settings_update(client):
    r = await client.patch("/api/auth/me", json={"theme": "light", "font_size": 16, "default_model": "ollama:qwen"})
    assert r.status_code == 200
    assert r.json()["settings"]["theme"] == "light"
    assert r.json()["settings"]["font_size"] == 16


async def test_project_crud_and_isolation(client, other):
    r = await client.post("/api/projects", json={"name": "Demo", "template": "python"})
    assert r.status_code == 201
    pid = r.json()["id"]
    assert r.json()["file_count"] == 4
    lst = (await client.get("/api/projects")).json()
    assert [p["name"] for p in lst] == ["Demo"]
    assert lst[0]["file_count"] == 4
    tree = (await client.get(f"/api/projects/{pid}/files")).json()
    paths = {f["path"]: f["is_dir"] for f in tree}
    assert paths["tests"] is True and paths["tests/test_utils.py"] is False
    # another user can't see it
    assert (await other.get(f"/api/projects/{pid}")).status_code == 404
    assert (await other.get(f"/api/projects/{pid}/files")).status_code == 404
    assert (await other.get("/api/projects")).json() == []
    up = await client.patch(f"/api/projects/{pid}", json={"name": "Renamed", "runtime": "node"})
    assert up.json()["name"] == "Renamed" and up.json()["runtime"] == "node"
    dup = await client.post(f"/api/projects/{pid}/duplicate")
    assert dup.status_code == 201 and dup.json()["file_count"] == 4
    assert (await client.delete(f"/api/projects/{pid}")).status_code == 204
    assert (await client.get(f"/api/projects/{pid}")).status_code == 404


async def test_files_lifecycle(client):
    pid = (await client.post("/api/projects", json={"name": "F", "template": "empty"})).json()["id"]
    base = f"/api/projects/{pid}/files"
    r = await client.post(base, json={"path": "src/app/main.py", "content": "print(1)\n"})
    assert r.status_code == 201
    assert r.json()["version"] == 1
    tree = {f["path"] for f in (await client.get(base)).json()}
    assert {"src", "src/app", "src/app/main.py"} <= tree
    assert (await client.post(base, json={"path": "src/app/main.py"})).status_code == 409
    # traversal & junk paths
    for bad in ("../etc/passwd", "a/../../b", "", "a/\x00b", "/"):
        resp = await client.post(base, json={"path": bad or " ", "content": "x"})
        assert resp.status_code in (400, 422), bad
    # read / save with optimistic concurrency
    got = await client.get(f"{base}/content", params={"path": "src/app/main.py"})
    assert got.json()["content"] == "print(1)\n"
    s1 = await client.put(f"{base}/content", params={"path": "src/app/main.py"}, json={"content": "print(2)\n", "base_version": 1})
    assert s1.status_code == 200 and s1.json()["version"] == 2
    stale = await client.put(f"{base}/content", params={"path": "src/app/main.py"}, json={"content": "x", "base_version": 1})
    assert stale.status_code == 409
    # saving a new path creates it with parents
    new = await client.put(f"{base}/content", params={"path": "docs/notes.md"}, json={"content": "# hi"})
    assert new.status_code == 200
    # rename folder moves children
    mv = await client.post(f"{base}/move", params={"path": "src"}, json={"new_path": "lib"})
    assert mv.status_code == 200
    paths = {f["path"] for f in mv.json()}
    assert "lib/app/main.py" in paths and not any(p.startswith("src") for p in paths)
    assert (await client.post(f"{base}/move", params={"path": "lib"}, json={"new_path": "lib/inner"})).status_code == 400
    # search
    hits = (await client.get(f"{base}/search", params={"q": "PRINT"})).json()
    assert hits[0]["path"] == "lib/app/main.py" and hits[0]["line"] == 1
    # delete folder recursively
    assert (await client.delete(base, params={"path": "lib"})).status_code == 204
    paths = {f["path"] for f in (await client.get(base)).json()}
    assert not any(p.startswith("lib") for p in paths)


async def test_export_and_import_zip(client):
    pid = (await client.post("/api/projects", json={"name": "Мой проект", "template": "node"})).json()["id"]
    await client.post(f"/api/projects/{pid}/files", json={"path": "empty-dir", "is_dir": True})
    r = await client.get(f"/api/projects/{pid}/export")
    assert r.status_code == 200
    assert r.headers["content-type"] == "application/zip"
    zf = zipfile.ZipFile(io.BytesIO(r.content))
    names = zf.namelist()
    assert "Мой-проект/index.js" in names and "Мой-проект/empty-dir/" in names
    assert "sum" in zf.read("Мой-проект/lib/math.js").decode()

    imp = await client.post("/api/projects/import-zip", files={"upload": ("archive.zip", r.content, "application/zip")})
    assert imp.status_code == 201, imp.text
    assert imp.json()["runtime"] == "node"
    tree = {f["path"] for f in (await client.get(f"/api/projects/{imp.json()['id']}/files")).json()}
    assert "lib/math.js" in tree and "index.js" in tree

    bad = await client.post("/api/projects/import-zip", files={"upload": ("x.zip", b"not a zip", "application/zip")})
    assert bad.status_code == 400


async def test_requires_auth(anon):
    assert (await anon.get("/api/projects")).status_code == 401
    assert (await anon.get("/api/ai/models")).status_code == 401


async def test_zip_import_skips_unsafe_paths_and_uses_folder_name(client):
    import io
    import zipfile

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("Мой проект/main.py", "print(1)\n")
        zf.writestr("Мой проект/../evil.py", "x")
        zf.writestr("Мой проект/img.bin", b"\x00\x01\x02")
    r = await client.post("/api/projects/import-zip", files={"upload": ("a.zip", buf.getvalue(), "application/zip")})
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["name"] == "Мой проект"
    tree = (await client.get(f"/api/projects/{body['id']}/files")).json()
    assert [f["path"] for f in tree] == ["main.py"]


async def test_nul_bytes_rejected_on_save(client):
    pid = (await client.post("/api/projects", json={"name": "n", "template": "empty"})).json()["id"]
    r = await client.put(f"/api/projects/{pid}/files/content", params={"path": "a.txt"}, json={"content": "a\x00b"})
    assert r.status_code == 400


def test_production_refuses_weak_sandbox_token():
    import pytest

    from app.config import Settings

    strong = "s" * 40
    Settings(environment="production", jwt_secret=strong, sandbox_token=strong, encryption_key="k")
    for weak in ("change-me-sandbox-token", "short"):
        with pytest.raises(ValueError, match="SANDBOX_TOKEN"):
            Settings(environment="production", jwt_secret=strong, sandbox_token=weak)


def test_when_strong_isolation_is_required():
    from app.config import Settings

    def need(**kw):
        return Settings(_env_file=None, **kw).needs_strong_isolation

    assert not need()
    assert need(app_bind="0.0.0.0") and need(cookie_secure=True) and need(frontend_url="https://code.example.com")
    assert not need(app_bind="0.0.0.0", sandbox_trust_users=True)
