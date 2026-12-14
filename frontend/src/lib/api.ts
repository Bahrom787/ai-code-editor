import type {
  AIMode,
  ChatMessage,
  ChatSession,
  FileFull,
  FileMeta,
  GitHubStatus,
  ModelsResponse,
  Project,
  Repo,
  SearchHit,
  User,
} from "./types";

export class ApiError extends Error {
  status: number;
  data: unknown;
  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

function messageFrom(data: unknown, status: number): string {
  if (data && typeof data === "object" && "detail" in data) {
    const d = (data as { detail: unknown }).detail;
    if (typeof d === "string") return d;
    if (Array.isArray(d)) {
      return d.map((e: { msg?: string; loc?: unknown[] }) => `${(e.loc ?? []).slice(1).join(".")}: ${e.msg}`).join("; ");
    }
    if (d && typeof d === "object" && "message" in d) return String((d as { message: string }).message);
  }
  return `Ошибка запроса (${status})`;
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const res = await fetch(`/api${path}`, { ...init, headers, credentials: "same-origin" });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) throw new ApiError(res.status, messageFrom(data, res.status), data);
  return data as T;
}

const json = (body: unknown) => JSON.stringify(body);
const q = (params: Record<string, string>) => `?${new URLSearchParams(params)}`;

export const api = {
  // auth
  me: () => request<User>("/auth/me"),
  login: (email: string, password: string) => request<User>("/auth/login", { method: "POST", body: json({ email, password }) }),
  register: (email: string, password: string, name: string) =>
    request<User>("/auth/register", { method: "POST", body: json({ email, password, name }) }),
  logout: () => request<void>("/auth/logout", { method: "POST" }),
  updateMe: (data: Partial<User["settings"]> & { name?: string }) => request<User>("/auth/me", { method: "PATCH", body: json(data) }),

  // projects
  projects: () => request<Project[]>("/projects"),
  project: (id: string) => request<Project>(`/projects/${id}`),
  createProject: (data: { name: string; description?: string; template: string; runtime?: string }) =>
    request<Project>("/projects", { method: "POST", body: json(data) }),
  updateProject: (id: string, data: Partial<Pick<Project, "name" | "description" | "runtime">>) =>
    request<Project>(`/projects/${id}`, { method: "PATCH", body: json(data) }),
  deleteProject: (id: string) => request<void>(`/projects/${id}`, { method: "DELETE" }),
  duplicateProject: (id: string) => request<Project>(`/projects/${id}/duplicate`, { method: "POST" }),
  importZip: (file: File) => {
    const fd = new FormData();
    fd.append("upload", file);
    return request<Project>("/projects/import-zip", { method: "POST", body: fd });
  },
  exportUrl: (id: string) => `/api/projects/${id}/export`,

  // files
  tree: (pid: string) => request<FileMeta[]>(`/projects/${pid}/files`),
  readFile: (pid: string, path: string) => request<FileFull>(`/projects/${pid}/files/content${q({ path })}`),
  createFile: (pid: string, path: string, isDir = false, content = "") =>
    request<FileFull>(`/projects/${pid}/files`, { method: "POST", body: json({ path, is_dir: isDir, content }) }),
  saveFile: (pid: string, path: string, content: string, baseVersion?: number) =>
    request<FileMeta>(`/projects/${pid}/files/content${q({ path })}`, {
      method: "PUT",
      body: json({ content, base_version: baseVersion ?? null }),
    }),
  moveFile: (pid: string, path: string, newPath: string) =>
    request<FileMeta[]>(`/projects/${pid}/files/move${q({ path })}`, { method: "POST", body: json({ new_path: newPath }) }),
  deleteFile: (pid: string, path: string) => request<void>(`/projects/${pid}/files${q({ path })}`, { method: "DELETE" }),
  search: (pid: string, query: string, caseSensitive = false) =>
    request<SearchHit[]>(`/projects/${pid}/files/search${q({ q: query, case: String(caseSensitive) })}`),

  // ai
  models: () => request<ModelsResponse>("/ai/models"),
  chats: (pid: string) => request<ChatSession[]>(`/projects/${pid}/chats`),
  chatMessages: (pid: string, sid: string) => request<ChatMessage[]>(`/projects/${pid}/chats/${sid}`),
  deleteChat: (pid: string, sid: string) => request<void>(`/projects/${pid}/chats/${sid}`, { method: "DELETE" }),

  // sandbox
  sandboxHealth: () => request<{ ok: boolean; image_present?: boolean; error?: string; limits?: Record<string, unknown> }>("/sandbox/health"),

  // github
  githubStatus: () => request<GitHubStatus>("/github/status"),
  githubToken: (token: string) => request<GitHubStatus>("/github/token", { method: "POST", body: json({ token }) }),
  githubDisconnect: () => request<void>("/github", { method: "DELETE" }),
  githubRepos: () => request<Repo[]>("/github/repos"),
  githubImport: (repo: string, branch?: string) =>
    request<Project>("/github/import", { method: "POST", body: json({ repo, branch: branch || null }) }),
  githubPush: (
    pid: string,
    data: { repo: string; branch: string; message: string; create: boolean; private: boolean },
    mode: "merge" | "mirror",
  ) =>
    request<{ commit: string; changed: boolean; url: string; repo: string; branch: string }>(
      `/projects/${pid}/github/push?mode=${mode}`,
      { method: "POST", body: json(data) },
    ),
};

export type SSEHandler = (event: string, data: Record<string, unknown>) => void;

/** POST that returns text/event-stream; calls onEvent for each event until the stream ends. */
export async function streamSSE(path: string, body: unknown, onEvent: SSEHandler, signal?: AbortSignal) {
  const res = await fetch(`/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal,
    credentials: "same-origin",
  });
  if (!res.ok || !res.body) {
    let data: unknown = null;
    try {
      data = await res.json();
    } catch {
      /* not json */
    }
    throw new ApiError(res.status, messageFrom(data, res.status), data);
  }
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let idx: number;
    while ((idx = buffer.indexOf("\n\n")) !== -1) {
      const block = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      let event = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (data) onEvent(event, JSON.parse(data));
    }
  }
}

export type ChatRequest = {
  session_id?: string | null;
  message: string;
  model: string;
  mode: AIMode;
  active_path?: string | null;
  selection?: string | null;
  context_paths?: string[];
  diagnostics?: { path: string; line: number; message: string; severity: string }[];
  terminal_output?: string | null;
};
