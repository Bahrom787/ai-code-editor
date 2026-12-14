"use client";

import { Copy, Download, FileArchive, FolderGit2, MoreHorizontal, Plus, Search, Trash2 } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { toast } from "sonner";

import { Github, Logo } from "@/components/logo";
import { useRequireUser } from "@/components/providers";
import { GitHubConnect, useGitHubStatus } from "@/components/settings-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input, Label, Textarea } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/menu";
import { ThemeToggle, UserMenu } from "@/components/user-menu";
import { api, ApiError } from "@/lib/api";
import type { Project, Repo } from "@/lib/types";
import { formatRelative } from "@/lib/utils";

const TEMPLATES = [
  { id: "python", label: "Python", hint: "main.py, модуль и тест" },
  { id: "node", label: "Node.js", hint: "index.js и package.json" },
  { id: "web", label: "HTML, CSS, JS", hint: "статическая страница" },
  { id: "empty", label: "Пустой", hint: "только README" },
];

const RUNTIME_LABEL: Record<string, string> = { python: "Python", node: "Node.js", bash: "Shell" };

function NewProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const router = useRouter();
  const [name, setName] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [template, setTemplate] = React.useState("python");
  const [busy, setBusy] = React.useState(false);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const p = await api.createProject({ name, description, template });
      router.push(`/projects/${p.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Не удалось создать проект");
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Новый проект">
        <form onSubmit={create} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="pname">Название</Label>
            <Input id="pname" required autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pdesc">Описание для ассистента</Label>
            <Textarea
              id="pdesc"
              rows={2}
              placeholder="Например: бот для Telegram на aiogram"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Шаблон</Label>
            <div className="grid grid-cols-2 gap-2">
              {TEMPLATES.map((t) => (
                <button
                  type="button"
                  key={t.id}
                  onClick={() => setTemplate(t.id)}
                  className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                    template === t.id ? "border-accent bg-accent-soft" : "border-border hover:border-border-strong"
                  }`}
                >
                  <div className="font-medium">{t.label}</div>
                  <div className="text-xs text-muted">{t.hint}</div>
                </button>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Отмена
            </Button>
            <Button type="submit" disabled={busy || !name.trim()}>
              Создать проект
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GitHubImportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const router = useRouter();
  const { status, reload } = useGitHubStatus(open);
  const [repos, setRepos] = React.useState<Repo[] | null>(null);
  const [filter, setFilter] = React.useState("");
  const [manual, setManual] = React.useState("");
  const [busy, setBusy] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (open && status?.connected) {
      api.githubRepos().then(setRepos).catch((e) => toast.error(e instanceof ApiError ? e.message : "Не удалось получить репозитории"));
    }
  }, [open, status?.connected]);

  async function importRepo(full: string, branch?: string) {
    setBusy(full);
    try {
      const p = await api.githubImport(full, branch);
      toast.success(`Импортировано файлов: ${p.file_count}`);
      router.push(`/projects/${p.id}`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Импорт не удался");
      setBusy(null);
    }
  }

  const shown = (repos ?? []).filter((r) => r.full_name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Импорт из GitHub" description="Текстовые файлы репозитория станут новым проектом." className="w-[min(92vw,560px)]">
        {!status?.connected ? (
          <GitHubConnect onChange={reload} />
        ) : (
          <div className="space-y-3">
            <div className="flex gap-2">
              <Input placeholder="owner/repo" value={manual} onChange={(e) => setManual(e.target.value)} />
              <Button disabled={!/^[\w.-]+\/[\w.-]+$/.test(manual) || !!busy} onClick={() => importRepo(manual)}>
                Импортировать
              </Button>
            </div>
            <Input placeholder="Поиск по вашим репозиториям" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <div className="max-h-72 overflow-y-auto rounded-lg border border-border">
              {repos === null && <p className="p-3 text-xs text-muted">Загрузка…</p>}
              {repos && shown.length === 0 && <p className="p-3 text-xs text-muted">Ничего не найдено.</p>}
              {shown.map((r) => (
                <div key={r.full_name} className="flex items-center justify-between gap-3 border-b border-border px-3 py-2 last:border-0">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{r.full_name}</div>
                    <div className="truncate text-xs text-muted">{r.description || (r.private ? "Приватный" : "Публичный")}</div>
                  </div>
                  <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => importRepo(r.full_name, r.default_branch)}>
                    {busy === r.full_name ? "Импорт…" : "Открыть"}
                  </Button>
                </div>
              ))}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ProjectsInner() {
  const { user } = useRequireUser();
  const router = useRouter();
  const params = useSearchParams();
  const [projects, setProjects] = React.useState<Project[] | null>(null);
  const [filter, setFilter] = React.useState("");
  const [newOpen, setNewOpen] = React.useState(false);
  const [ghOpen, setGhOpen] = React.useState(false);
  const [toDelete, setToDelete] = React.useState<Project | null>(null);
  const zipInput = React.useRef<HTMLInputElement>(null);

  const load = React.useCallback(() => {
    api.projects().then(setProjects).catch(() => setProjects([]));
  }, []);

  React.useEffect(() => {
    if (user) load();
  }, [user, load]);

  React.useEffect(() => {
    const gh = params.get("github");
    if (gh === "connected") toast.success("GitHub подключён");
    if (gh === "error") toast.error("GitHub не выдал доступ");
  }, [params]);

  async function onZip(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const t = toast.loading("Импорт архива…");
    try {
      const p = await api.importZip(file);
      toast.success(`Импортировано файлов: ${p.file_count}`, { id: t });
      router.push(`/projects/${p.id}`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "Импорт не удался", { id: t });
    }
  }

  async function duplicate(p: Project) {
    try {
      await api.duplicateProject(p.id);
      toast.success("Копия создана");
      load();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Не удалось");
    }
  }

  async function confirmDelete() {
    if (!toDelete) return;
    await api.deleteProject(toDelete.id);
    toast.success(`Проект «${toDelete.name}» удалён`);
    setToDelete(null);
    load();
  }

  if (!user) return null;
  const shown = (projects ?? []).filter((p) => (p.name + p.description).toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="min-h-full">
      <header className="sticky top-0 z-10 flex h-12 items-center justify-between border-b border-border bg-bg/90 px-5 backdrop-blur">
        <div className="flex items-center gap-2 font-semibold">
          <Logo className="text-accent" /> AI Code Editor
        </div>
        <div className="flex items-center gap-1.5">
          <ThemeToggle />
          <UserMenu />
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-5 py-10">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">Проекты</h1>
            <p className="mt-1 text-muted">
              {projects === null ? "Загрузка…" : projects.length ? `Всего: ${projects.length}` : "Начните с нового проекта или импорта."}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => zipInput.current?.click()}>
              <FileArchive /> Из ZIP
            </Button>
            <Button variant="secondary" onClick={() => setGhOpen(true)}>
              <Github /> Из GitHub
            </Button>
            <Button onClick={() => setNewOpen(true)}>
              <Plus /> Новый проект
            </Button>
            <input ref={zipInput} type="file" accept=".zip,application/zip" hidden onChange={onZip} />
          </div>
        </div>

        {projects && projects.length > 3 && (
          <div className="relative mt-6">
            <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-faint" />
            <Input placeholder="Найти проект" className="pl-8" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
        )}

        <ul className="mt-6 divide-y divide-border overflow-hidden rounded-xl border border-border bg-panel">
          <AnimatePresence initial={false}>
            {shown.map((p) => (
              <motion.li
                key={p.id}
                layout
                exit={{ opacity: 0, height: 0 }}
                className="group flex items-center gap-4 px-4 py-3 hover:bg-panel-2"
              >
                <Link href={`/projects/${p.id}`} className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{p.name}</span>
                    {p.github_repo && (
                      <span className="flex items-center gap-1 rounded bg-panel-2 px-1.5 py-0.5 text-[11px] text-muted group-hover:bg-panel">
                        <FolderGit2 className="size-3" />
                        {p.github_repo}
                      </span>
                    )}
                  </div>
                  <div className="mt-0.5 truncate text-xs text-muted">
                    {RUNTIME_LABEL[p.runtime] ?? p.runtime}, файлов: {p.file_count}, изменён {formatRelative(p.updated_at)}
                    {p.description ? `. ${p.description}` : ""}
                  </div>
                </Link>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button aria-label={`Действия с проектом ${p.name}`} className="rounded p-1 text-muted hover:bg-panel hover:text-fg">
                      <MoreHorizontal className="size-4" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => duplicate(p)}>
                      <Copy /> Создать копию
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => (window.location.href = api.exportUrl(p.id))}>
                      <Download /> Скачать ZIP
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem danger onSelect={() => setToDelete(p)}>
                      <Trash2 /> Удалить
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </motion.li>
            ))}
          </AnimatePresence>
          {projects && shown.length === 0 && (
            <li className="px-4 py-10 text-center text-muted">
              {projects.length ? "Ничего не найдено." : "Проектов пока нет. Создайте первый, это займёт пару секунд."}
            </li>
          )}
        </ul>
      </main>

      <NewProjectDialog open={newOpen} onOpenChange={setNewOpen} />
      <GitHubImportDialog open={ghOpen} onOpenChange={setGhOpen} />
      <Dialog open={!!toDelete} onOpenChange={(v) => !v && setToDelete(null)}>
        <DialogContent title={`Удалить «${toDelete?.name}»?`} description="Файлы и чаты проекта удалятся с сервера. Отменить это нельзя.">
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setToDelete(null)}>
              Отмена
            </Button>
            <Button variant="danger" onClick={confirmDelete}>
              Удалить проект
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function ProjectsPage() {
  return (
    <React.Suspense>
      <ProjectsInner />
    </React.Suspense>
  );
}

