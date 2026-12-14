"""Minimal GitHub REST client: identity, repositories, import (git trees) and push (git data API)."""

import asyncio
import base64

import httpx
from fastapi import HTTPException, status

from ..config import get_settings

_transport: httpx.AsyncBaseTransport | None = None


class GitHub:
    def __init__(self, token: str):
        s = get_settings()
        self.client = httpx.AsyncClient(
            base_url=s.github_api_url,
            timeout=30,
            transport=_transport,
            headers={
                "Authorization": f"Bearer {token}",
                "Accept": "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "ai-code-editor",
            },
        )

    async def __aenter__(self) -> "GitHub":
        return self

    async def __aexit__(self, *exc) -> None:
        await self.client.aclose()

    async def request(self, method: str, url: str, ok: tuple[int, ...] = (200, 201), **kw) -> httpx.Response:
        try:
            r = await self.client.request(method, url, **kw)
        except httpx.HTTPError as exc:
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, f"GitHub недоступен: {type(exc).__name__}") from exc
        if r.status_code in ok:
            return r
        try:
            msg = r.json().get("message", "")
        except ValueError:
            msg = r.text[:200]
        if r.status_code == 401:
            raise HTTPException(status.HTTP_401_UNAUTHORIZED, "GitHub отклонил токен. Подключите GitHub заново.")
        if r.status_code == 403 and "rate limit" in msg.lower():
            raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Превышен лимит запросов GitHub")
        if r.status_code == 404:
            raise HTTPException(status.HTTP_404_NOT_FOUND, f"GitHub: не найдено или нет доступа ({url})")
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, f"GitHub {r.status_code}: {msg}")

    async def user(self) -> tuple[dict, str]:
        r = await self.request("GET", "/user")
        return r.json(), r.headers.get("x-oauth-scopes", "")

    async def repos(self) -> list[dict]:
        r = await self.request("GET", "/user/repos", params={"per_page": 100, "sort": "updated", "affiliation": "owner,collaborator,organization_member"})
        return [
            {
                "full_name": x["full_name"],
                "private": x["private"],
                "default_branch": x.get("default_branch") or "main",
                "description": x.get("description") or "",
                "updated_at": x.get("updated_at"),
                "html_url": x.get("html_url"),
            }
            for x in r.json()
        ]

    async def repo(self, full_name: str) -> dict:
        return (await self.request("GET", f"/repos/{full_name}")).json()

    async def read_tree(self, full_name: str, branch: str, max_file: int, max_total: int, max_files: int) -> tuple[dict[str, str], list[str], int]:
        """Returns (text files, directories, skipped count)."""
        ref = (await self.request("GET", f"/repos/{full_name}/commits/{branch}")).json()
        tree_sha = ref["commit"]["tree"]["sha"]
        tree = (await self.request("GET", f"/repos/{full_name}/git/trees/{tree_sha}", params={"recursive": "1"})).json()
        dirs = [e["path"] for e in tree.get("tree", []) if e["type"] == "tree"]
        blobs = [e for e in tree.get("tree", []) if e["type"] == "blob"]
        skipped = 0
        chosen = []
        total = 0
        for e in blobs:
            size = e.get("size", 0)
            if size > max_file or len(chosen) >= max_files or total + size > max_total:
                skipped += 1
                continue
            total += size
            chosen.append(e)
        sem = asyncio.Semaphore(8)
        files: dict[str, str] = {}

        async def fetch(e: dict) -> None:
            nonlocal skipped
            async with sem:
                blob = (await self.request("GET", f"/repos/{full_name}/git/blobs/{e['sha']}")).json()
            raw = base64.b64decode(blob.get("content", ""))
            if b"\x00" in raw:
                skipped += 1
                return
            try:
                files[e["path"]] = raw.decode("utf-8")
            except UnicodeDecodeError:
                skipped += 1

        await asyncio.gather(*(fetch(e) for e in chosen))
        return files, dirs, skipped

    async def create_repo(self, name: str, private: bool) -> dict:
        r = await self.request(
            "POST", "/user/repos", json={"name": name, "private": private, "auto_init": True}, ok=(201,)
        )
        return r.json()

    async def push(self, full_name: str, branch: str, files: dict[str, str], message: str, mirror: bool) -> dict:
        repo = await self.repo(full_name)
        default_branch = repo.get("default_branch") or "main"
        ref = await self.client.get(f"/repos/{full_name}/git/ref/heads/{branch}")
        new_branch = False
        if ref.status_code == 200:
            parent = ref.json()["object"]["sha"]
        else:
            base = await self.client.get(f"/repos/{full_name}/git/ref/heads/{default_branch}")
            if base.status_code != 200:
                # Empty repository: the git data API needs at least one commit, so create it via the contents API.
                await self.request(
                    "PUT",
                    f"/repos/{full_name}/contents/.gitkeep",
                    json={"message": "Initial commit", "content": "", "branch": branch},
                    ok=(200, 201),
                )
                ref2 = await self.request("GET", f"/repos/{full_name}/git/ref/heads/{branch}")
                parent = ref2.json()["object"]["sha"]
            else:
                parent = base.json()["object"]["sha"]
                new_branch = True
        parent_commit = (await self.request("GET", f"/repos/{full_name}/git/commits/{parent}")).json()
        entries = [{"path": p, "mode": "100644", "type": "blob", "content": c} for p, c in sorted(files.items())]
        body: dict = {"tree": entries}
        if not mirror:
            body["base_tree"] = parent_commit["tree"]["sha"]
        tree = (await self.request("POST", f"/repos/{full_name}/git/trees", json=body, ok=(201,))).json()
        if tree["sha"] == parent_commit["tree"]["sha"] and not new_branch:
            return {"commit": parent, "changed": False, "url": f"https://github.com/{full_name}/tree/{branch}"}
        commit = (
            await self.request(
                "POST",
                f"/repos/{full_name}/git/commits",
                json={"message": message, "tree": tree["sha"], "parents": [parent]},
                ok=(201,),
            )
        ).json()
        if new_branch:
            await self.request("POST", f"/repos/{full_name}/git/refs", json={"ref": f"refs/heads/{branch}", "sha": commit["sha"]}, ok=(201,))
        else:
            await self.request("PATCH", f"/repos/{full_name}/git/refs/heads/{branch}", json={"sha": commit["sha"], "force": False})
        return {"commit": commit["sha"], "changed": True, "url": f"https://github.com/{full_name}/commit/{commit['sha']}"}
