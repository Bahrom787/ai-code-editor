"use client";

import { Command } from "cmdk";
import {
  ArrowLeft,
  Download,
  FileCode2,
  Files,
  Loader2,
  PanelBottom,
  PanelLeft,
  PanelRight,
  Play,
  Search,
} from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import * as React from "react";
import { Group, Panel, Separator, usePanelRef } from "react-resizable-panels";
import { toast } from "sonner";

import { AIPanel } from "@/components/ide/ai-panel";
import { BottomPanel } from "@/components/ide/bottom-panel";
import { EditorArea } from "@/components/ide/editor-area";
import { FileTree } from "@/components/ide/file-tree";
import { SearchPanel } from "@/components/ide/search-panel";
import { useIde } from "@/components/ide/store";
import { Github, Logo } from "@/components/logo";
import { useRequireUser } from "@/components/providers";
import { GitHubConnect, useGitHubStatus } from "@/components/settings-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input, Kbd, Label } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/menu";
import { ThemeToggle, UserMenu } from "@/components/user-menu";
import { api, ApiError } from "@/lib/api";
import { cn, runCommandFor } from "@/lib/utils";

function ProjectName() {
  const project = useIde((s) => s.project);
  const [editing, setEditing] = React.useState(false);
  const [value, setValue] = React.useState("");
  if (!project) return null;
  async function commit() {
    setEditing(false);
    const name = value.trim();
    if (!project || !name || name === project.name) return;
    try {
      useIde.getState().setProject(await api.updateProject(project.id, { name }));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Не удалось переименовать проект");
    }
  }
  return editing ? (
    <input
      autoFocus
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => void commit()}
      onKeyDown={(e) => {
        if (e.key === "Enter") void commit();
        if (e.key === "Escape") setEditing(false);
      }}
      className="h-6 w-48 rounded border border-accent bg-bg px-1.5 text-[13px] outline-none"
      aria-label="Название проекта"
    />
  ) : (
    <button
      className="truncate rounded px-1.5 py-0.5 text-[13px] font-medium hover:bg-panel-2"
      onDoubleClick={() => {
        setValue(project.name);
        setEditing(true);
      }}
      onClick={() => {
        setValue(project.name);
        setEditing(true);
      }}
      title="Переименовать проект"
    >
      {project.name}
    </button>
  );
}

function GitHubPushDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { status, reload } = useGitHubStatus(open);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Отправить в GitHub" description="Файлы проекта уйдут одним коммитом в выбранную ветку.">
        {!status ? (
          <Loader2 className="mx-auto my-6 size-5 animate-spin text-muted" />
        ) : !status.connected || !status.login ? (
          <GitHubConnect onChange={reload} />
        ) : (
          <PushForm login={status.login} onClose={() => onOpenChange(false)} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PushForm({ login, onClose }: { login: string; onClose: () => void }) {
  const project = useIde((s) => s.project)!;
  const [repo, setRepo] = React.useState(
    () => project.github_repo ?? `${login}/${project.name.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "project"}`,
  );
  const [branch, setBranch] = React.useState(project.github_branch ?? "main");
  const [message, setMessage] = React.useState("Обновление из AI Code Editor");
  const [create, setCreate] = React.useState(!project.github_repo);
  const [isPrivate, setIsPrivate] = React.useState(true);
  const [mirror, setMirror] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<{ url: string; changed: boolean } | null>(null);

  async function push() {
    setBusy(true);
    try {
      await useIde.getState().saveAll();
      const r = await api.githubPush(project.id, { repo: repo.trim(), branch: branch.trim() || "main", message, create, private: isPrivate }, mirror ? "mirror" : "merge");
      setResult({ url: r.url, changed: r.changed });
      useIde.getState().setProject(await api.project(project.id));
      toast.success(r.changed ? `Отправлено в ${r.repo}` : "Изменений нет, коммит не нужен");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Не удалось отправить в GitHub");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">
        Аккаунт: <b className="font-medium text-fg">{login}</b>
      </p>
      <div className="space-y-1.5">
        <Label htmlFor="gh-repo">Репозиторий</Label>
        <Input id="gh-repo" value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="владелец/название" />
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div className="space-y-1.5">
          <Label htmlFor="gh-branch">Ветка</Label>
          <Input id="gh-branch" value={branch} onChange={(e) => setBranch(e.target.value)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="gh-msg">Сообщение коммита</Label>
          <Input id="gh-msg" value={message} onChange={(e) => setMessage(e.target.value)} />
        </div>
      </div>
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={create} onChange={(e) => setCreate(e.target.checked)} className="accent-[var(--accent)]" />
        Создать репозиторий, если его нет
      </label>
      {create && (
        <label className="ml-6 flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.target.checked)} className="accent-[var(--accent)]" />
          Приватный
        </label>
      )}
      <label className="flex items-start gap-2 text-[13px]">
        <input type="checkbox" checked={mirror} onChange={(e) => setMirror(e.target.checked)} className="mt-0.5 accent-[var(--accent)]" />
        <span>
          Точная копия проекта
          <span className="block text-xs text-muted">Файлы, которых нет в проекте, будут удалены из ветки. Без галочки файлы только добавляются и обновляются.</span>
        </span>
      </label>
      {result && (
        <p className="rounded-md bg-add-soft px-2.5 py-2 text-xs">
          {result.changed ? "Коммит создан. " : "Ветка уже совпадает с проектом. "}
          <a href={result.url} target="_blank" rel="noreferrer" className="text-accent underline">
            Открыть на GitHub
          </a>
        </p>
      )}
      <div className="flex justify-end gap-2 pt-1">
        <Button variant="ghost" onClick={onClose}>
          Закрыть
        </Button>
        <Button onClick={() => void push()} disabled={busy || !repo.includes("/")}>
          {busy && <Loader2 className="animate-spin" />}
          Отправить
        </Button>
      </div>
    </div>
  );
}

function QuickOpen({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const tree = useIde((s) => s.tree);
  const files = React.useMemo(() => tree.filter((f) => !f.is_dir), [tree]);
  return (
    <Command.Dialog
      open={open}
      onOpenChange={onOpenChange}
      label="Быстрое открытие файла"
      overlayClassName="fixed inset-0 z-50 bg-black/30"
      contentClassName="fixed left-1/2 top-[12vh] z-50 w-[min(92vw,560px)] -translate-x-1/2 overflow-hidden rounded-xl border border-border bg-elevated shadow-pop"
    >
      <Command.Input placeholder="Имя файла…" className="h-11 w-full border-b border-border bg-transparent px-4 text-sm outline-none placeholder:text-faint" />
      <Command.List className="max-h-80 overflow-y-auto p-1.5">
        <Command.Empty className="px-3 py-4 text-sm text-muted">Ничего не найдено</Command.Empty>
        {files.map((f) => (
          <Command.Item
            key={f.path}
            value={f.path}
            onSelect={() => {
              onOpenChange(false);
              void useIde.getState().openFile(f.path);
            }}
            className="flex cursor-default items-center gap-2 rounded-md px-2.5 py-1.5 text-[13px] data-[selected=true]:bg-panel-2"
          >
            <FileCode2 className="size-3.5 shrink-0 text-muted" />
            <span className="truncate">{f.path}</span>
          </Command.Item>
        ))}
      </Command.List>
    </Command.Dialog>
  );
}

function ActivityBar() {
  const view = useIde((s) => s.sidebarView);
  const sidebar = useIde((s) => s.panels.sidebar);
  const items = [
    { id: "files" as const, icon: Files, label: "Файлы" },
    { id: "search" as const, icon: Search, label: "Поиск по проекту (Ctrl+Shift+F)" },
  ];
  return (
    <nav className="flex w-11 shrink-0 flex-col items-center gap-1 border-r border-border bg-panel py-2" aria-label="Боковая панель">
      {items.map((it) => {
        const on = sidebar && view === it.id;
        return (
          <Tooltip key={it.id} label={it.label} side="right">
            <button
              aria-label={it.label}
              aria-pressed={on}
              onClick={() => {
                const st = useIde.getState();
                if (on) st.togglePanel("sidebar", false);
                else {
                  st.set({ sidebarView: it.id });
                  st.togglePanel("sidebar", true);
                }
              }}
              className={cn(
                "relative grid size-8 place-items-center rounded-md text-muted hover:text-fg",
                on && "text-fg before:absolute before:-left-1.5 before:h-5 before:w-0.5 before:rounded-full before:bg-accent",
              )}
            >
              <it.icon className="size-[18px]" />
            </button>
          </Tooltip>
        );
      })}
    </nav>
  );
}

function TopBar({ onPush, onQuickOpen }: { onPush: () => void; onQuickOpen: () => void }) {
  const project = useIde((s) => s.project);
  const active = useIde((s) => s.active);
  const panels = useIde((s) => s.panels);
  const cmd = active ? runCommandFor(active) : null;
  if (!project) return null;
  const toggles = [
    { k: "sidebar" as const, icon: PanelLeft, label: "Боковая панель (Ctrl+B)" },
    { k: "bottom" as const, icon: PanelBottom, label: "Терминал (Ctrl+`)" },
    { k: "ai" as const, icon: PanelRight, label: "Ассистент (Ctrl+I)" },
  ];
  return (
    <header className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-panel px-2">
      <Tooltip label="Все проекты">
        <Link href="/projects" className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-muted hover:bg-panel-2 hover:text-fg" aria-label="Все проекты">
          <ArrowLeft className="size-3.5" />
          <Logo className="size-4" />
        </Link>
      </Tooltip>
      <ProjectName />
      {project.github_repo && (
        <span className="hidden items-center gap-1 text-[11px] text-faint md:flex">
          <Github className="size-3" />
          {project.github_repo}
        </span>
      )}
      <button
        onClick={onQuickOpen}
        className="mx-auto hidden h-7 w-[min(36vw,380px)] items-center gap-2 rounded-md border border-border bg-bg px-2.5 text-xs text-faint hover:border-border-strong md:flex"
      >
        <Search className="size-3.5" />
        Открыть файл
        <span className="ml-auto flex gap-0.5">
          <Kbd>Ctrl</Kbd>
          <Kbd>P</Kbd>
        </span>
      </button>
      <div className="ml-auto flex items-center gap-1 md:ml-0">
        <Tooltip label={cmd ? `Запустить: ${cmd}` : "Откройте .py, .js или .sh файл"}>
          <Button size="sm" variant="secondary" disabled={!cmd} onClick={() => cmd && useIde.getState().runCommand(cmd)}>
            <Play className="fill-current" /> Запустить
          </Button>
        </Tooltip>
        <Tooltip label="Скачать ZIP">
          <Button size="icon-sm" variant="ghost" asChild>
            <a href={api.exportUrl(project.id)} aria-label="Скачать проект в ZIP" onClick={() => void useIde.getState().saveAll()}>
              <Download />
            </a>
          </Button>
        </Tooltip>
        <Tooltip label="Отправить в GitHub">
          <Button size="icon-sm" variant="ghost" aria-label="Отправить в GitHub" onClick={onPush}>
            <Github />
          </Button>
        </Tooltip>
        <span className="mx-1 h-4 w-px bg-border" />
        {toggles.map((t) => (
          <Tooltip key={t.k} label={t.label}>
            <button
              aria-label={t.label}
              aria-pressed={panels[t.k]}
              onClick={() => useIde.getState().togglePanel(t.k)}
              className={cn("grid size-7 place-items-center rounded-md hover:bg-panel-2", panels[t.k] ? "text-fg" : "text-faint")}
            >
              <t.icon className="size-4" />
            </button>
          </Tooltip>
        ))}
        <span className="mx-1 h-4 w-px bg-border" />
        <ThemeToggle />
        <UserMenu />
      </div>
    </header>
  );
}

/** Keeps a collapsible panel in sync with the store flag in both directions. */
function usePanelSync(key: "sidebar" | "bottom" | "ai") {
  const ref = usePanelRef();
  const open = useIde((s) => s.panels[key]);
  React.useEffect(() => {
    const p = ref.current;
    if (!p) return;
    if (open && p.isCollapsed()) p.expand();
    if (!open && !p.isCollapsed()) p.collapse();
  }, [open, ref]);
  const onResize = React.useCallback(
    (size: { inPixels: number }) => {
      const collapsed = size.inPixels < 1;
      const cur = useIde.getState().panels[key];
      if (collapsed === cur) useIde.getState().togglePanel(key, !collapsed);
    },
    [key],
  );
  return { ref, onResize };
}

function Workspace() {
  const view = useIde((s) => s.sidebarView);
  const sidebar = usePanelSync("sidebar");
  const bottom = usePanelSync("bottom");
  const ai = usePanelSync("ai");
  return (
    <Group orientation="horizontal" className="min-h-0 flex-1">
      <Panel id="sidebar" panelRef={sidebar.ref} onResize={sidebar.onResize} collapsible defaultSize={248} minSize={180} maxSize="40" className="bg-panel">
        {view === "files" ? <FileTree /> : <SearchPanel />}
      </Panel>
      <Separator className="w-px bg-border" />
      <Panel id="center" minSize={320}>
        <Group orientation="vertical">
          <Panel id="editor" minSize={120}>
            <EditorArea />
          </Panel>
          <Separator className="h-px bg-border" />
          <Panel id="bottom" panelRef={bottom.ref} onResize={bottom.onResize} collapsible defaultSize="30" minSize={110} className="bg-panel">
            <BottomPanel />
          </Panel>
        </Group>
      </Panel>
      <Separator className="w-px bg-border" />
      <Panel id="ai" panelRef={ai.ref} onResize={ai.onResize} collapsible defaultSize={380} minSize={300} maxSize="50">
        <AIPanel />
      </Panel>
    </Group>
  );
}

export default function IdePage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { user, loading } = useRequireUser();
  const project = useIde((s) => s.project);
  const [error, setError] = React.useState<string | null>(null);
  const [quickOpen, setQuickOpen] = React.useState(false);
  const [pushOpen, setPushOpen] = React.useState(false);
  const autosave = user?.settings.autosave ?? true;

  React.useEffect(() => {
    if (!user) return;
    let alive = true;
    Promise.all([api.project(id), api.tree(id)])
      .then(([p, tree]) => {
        if (!alive) return;
        useIde.getState().init(p, tree, autosave);
        const first = tree.find((f) => !f.is_dir && /(^|\/)(main\.py|index\.(js|html)|README\.md)$/.test(f.path)) ?? tree.find((f) => !f.is_dir);
        if (first) void useIde.getState().openFile(first.path);
      })
      .catch((e) => {
        if (e instanceof ApiError && e.status === 404) setError("Проект не найден или принадлежит другому пользователю.");
        else setError(e instanceof ApiError ? e.message : "Не удалось открыть проект");
      });
    return () => {
      alive = false;
      useIde.getState().reset();
    };
    // autosave changes are applied below without reloading the project
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, user?.id]);

  React.useEffect(() => {
    useIde.getState().set({ autosave });
  }, [autosave]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const st = useIde.getState();
      const k = e.key.toLowerCase();
      if (k === "p" && !e.shiftKey) {
        e.preventDefault();
        setQuickOpen(true);
      } else if (k === "b" && !e.shiftKey) {
        e.preventDefault();
        st.togglePanel("sidebar");
      } else if (e.key === "`" || e.code === "Backquote") {
        e.preventDefault();
        st.togglePanel("bottom");
      } else if (k === "i" && !e.shiftKey) {
        e.preventDefault();
        st.togglePanel("ai");
      } else if (k === "f" && e.shiftKey) {
        e.preventDefault();
        st.set({ sidebarView: "search" });
        st.togglePanel("sidebar", true);
      } else if (k === "s") {
        // Monaco handles Ctrl+S for the focused editor; this covers the rest of the page.
        e.preventDefault();
        void (e.shiftKey ? st.saveAll() : st.active ? st.save(st.active, true) : Promise.resolve());
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  React.useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (useIde.getState().tabs.some((t) => t.content !== t.saved)) {
        void useIde.getState().saveAll();
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  if (error) {
    return (
      <main className="grid h-dvh place-items-center bg-bg p-6">
        <div className="max-w-sm text-center">
          <p className="text-sm">{error}</p>
          <Button className="mt-4" variant="secondary" onClick={() => router.push("/projects")}>
            К списку проектов
          </Button>
        </div>
      </main>
    );
  }

  if (loading || !user || !project || project.id !== id) {
    return (
      <main className="grid h-dvh place-items-center bg-bg">
        <Loader2 className="size-5 animate-spin text-muted" aria-label="Загрузка" />
      </main>
    );
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-bg text-fg">
      <TopBar onPush={() => setPushOpen(true)} onQuickOpen={() => setQuickOpen(true)} />
      <div className="flex min-h-0 flex-1">
        <ActivityBar />
        <Workspace />
      </div>
      <QuickOpen open={quickOpen} onOpenChange={setQuickOpen} />
      <GitHubPushDialog open={pushOpen} onOpenChange={setPushOpen} />
    </div>
  );
}
