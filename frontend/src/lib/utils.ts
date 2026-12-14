import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function basename(path: string) {
  return path.split("/").pop() ?? path;
}

export function dirname(path: string) {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

export function languageFor(path: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  const map: Record<string, string> = {
    py: "python", js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "javascript",
    ts: "typescript", tsx: "typescript", json: "json", md: "markdown", html: "html", htm: "html",
    css: "css", scss: "scss", sh: "shell", bash: "shell", yml: "yaml", yaml: "yaml", sql: "sql",
    go: "go", rs: "rust", java: "java", c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp",
    php: "php", rb: "ruby", kt: "kotlin", swift: "swift", xml: "xml", toml: "ini", ini: "ini",
    dockerfile: "dockerfile",
  };
  if (basename(path).toLowerCase() === "dockerfile") return "dockerfile";
  return map[ext] ?? "plaintext";
}

/** Command that runs a file in the sandbox, or null when the file type isn't runnable. */
export function runCommandFor(path: string): string | null {
  const ext = path.split(".").pop()?.toLowerCase();
  const q = `'${path.replace(/'/g, `'\\''`)}'`;
  if (ext === "py") return `python ${q}`;
  if (ext === "js" || ext === "mjs" || ext === "cjs") return `node ${q}`;
  if (ext === "sh") return `sh ${q}`;
  return null;
}

export function formatRelative(iso: string) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return "только что";
  if (diff < 3600) return `${Math.floor(diff / 60)} мин назад`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} ч назад`;
  return new Date(iso).toLocaleDateString("ru-RU", { day: "numeric", month: "short", year: "numeric" });
}
