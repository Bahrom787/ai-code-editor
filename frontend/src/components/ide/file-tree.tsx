"use client";

import {
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Pencil,
  RefreshCw,
  Sparkles,
  Trash2,
  Play,
} from "lucide-react";
import * as React from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger, Tooltip } from "@/components/ui/menu";
import { api, ApiError } from "@/lib/api";
import type { FileMeta } from "@/lib/types";
import { basename, cn, dirname, runCommandFor } from "@/lib/utils";

import { useIde } from "./store";

type Node = { name: string; path: string; isDir: boolean; children: Node[] };

function buildTree(files: FileMeta[]): Node[] {
  const root: Node = { name: "", path: "", isDir: true, children: [] };
  const byPath = new Map<string, Node>([["", root]]);
  const sorted = [...files].sort((a, b) => a.path.split("/").length - b.path.split("/").length);
  for (const f of sorted) {
    const parent = byPath.get(dirname(f.path)) ?? root;
    const node: Node = { name: basename(f.path), path: f.path, isDir: f.is_dir, children: [] };
    parent.children.push(node);
    byPath.set(f.path, node);
  }
  const sort = (n: Node) => {
    n.children.sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
    n.children.forEach(sort);
  };
  sort(root);
  return root.children;
}

const EXT_COLOR: Record<string, string> = {
  py: "text-[#5a9fd4]",
  js: "text-[#d8b542]",
  ts: "text-[#4f8fd6]",
  tsx: "text-[#4f8fd6]",
  jsx: "text-[#d8b542]",
  json: "text-[#c49a4a]",
  md: "text-muted",
  html: "text-[#e0703f]",
  css: "text-[#8f7be0]",
};

function FileIcon({ name }: { name: string }) {
  const ext = name.split(".").pop() ?? "";
  return <FileText className={cn("size-3.5 shrink-0", EXT_COLOR[ext] ?? "text-faint")} />;
}

type Pending = { kind: "file" | "dir"; parent: string } | { kind: "rename"; path: string } | null;

function InlineInput({ initial, depth, onDone, icon }: { initial: string; depth: number; onDone: (v: string | null) => void; icon: React.ReactNode }) {
  const [value, setValue] = React.useState(initial);
  const ref = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.focus();
    const dot = initial.lastIndexOf(".");
    el.setSelectionRange(0, dot > 0 ? dot : initial.length);
  }, [initial]);
  const done = React.useRef(false);
  const finish = (v: string | null) => {
    if (done.current) return;
    done.current = true;
    onDone(v);
  };
  return (
    <div className="flex h-6 items-center gap-1.5 pr-2" style={{ paddingLeft: 8 + depth * 12 + 14 }}>
      {icon}
      <input
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(value.trim() || null);
          if (e.key === "Escape") finish(null);
        }}
        onBlur={() => finish(value.trim() || null)}
        className="h-5 min-w-0 flex-1 rounded border border-accent bg-panel px-1 text-[13px] outline-none"
        aria-label="Имя"
      />
    </div>
  );
}

export function FileTree() {
  const project = useIde((s) => s.project);
  const tree = useIde((s) => s.tree);
  const expanded = useIde((s) => s.expanded);
  const active = useIde((s) => s.active);
  const tabs = useIde((s) => s.tabs);
  const { toggleDir, openFile, refreshTree, renamePaths, removePaths, askAI, runCommand } = useIde.getState();
  const [pending, setPending] = React.useState<Pending>(null);
  const [toDelete, setToDelete] = React.useState<string | null>(null);
  const [dragOver, setDragOver] = React.useState<string | null>(null);
  const nodes = React.useMemo(() => buildTree(tree), [tree]);
  const dirty = React.useMemo(() => new Set(tabs.filter((t) => t.status !== "clean").map((t) => t.path)), [tabs]);

  if (!project) return null;
  const pid = project.id;

  async function create(parent: string, name: string, isDir: boolean) {
    const path = parent ? `${parent}/${name}` : name;
    try {
      await api.createFile(pid, path, isDir);
      await refreshTree();
      if (parent) toggleDir(parent, true);
      if (!isDir) await openFile(path);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Не удалось создать");
    }
  }

  async function move(from: string, to: string) {
    if (from === to) return;
    try {
      await useIde.getState().saveAll();
      const files = await api.moveFile(pid, from, to);
      useIde.setState({ tree: files });
      renamePaths(from, to);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Не удалось переименовать");
    }
  }

  async function remove(path: string) {
    try {
      await api.deleteFile(pid, path);
      removePaths(path);
      await refreshTree();
      toast.success(`Удалено: ${path}`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Не удалось удалить");
    }
  }

  const renderNodes = (list: Node[], depth: number): React.ReactNode =>
    list.map((n) => {
      const isOpen = !!expanded[n.path];
      const isRenaming = pending?.kind === "rename" && pending.path === n.path;
      const creatingHere = pending && pending.kind !== "rename" && pending.parent === n.path;
      return (
        <React.Fragment key={n.path}>
          {isRenaming ? (
            <InlineInput
              initial={n.name}
              depth={depth}
              icon={n.isDir ? <Folder className="size-3.5 text-muted" /> : <FileIcon name={n.name} />}
              onDone={(v) => {
                setPending(null);
                if (v && v !== n.name) void move(n.path, dirname(n.path) ? `${dirname(n.path)}/${v}` : v);
              }}
            />
          ) : (
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <button
                  draggable
                  onDragStart={(e) => e.dataTransfer.setData("text/x-path", n.path)}
                  onDragOver={(e) => {
                    if (n.isDir) {
                      e.preventDefault();
                      setDragOver(n.path);
                    }
                  }}
                  onDragLeave={() => setDragOver((d) => (d === n.path ? null : d))}
                  onDrop={(e) => {
                    setDragOver(null);
                    const from = e.dataTransfer.getData("text/x-path");
                    if (n.isDir && from && from !== n.path && !n.path.startsWith(from + "/")) {
                      e.preventDefault();
                      void move(from, `${n.path}/${basename(from)}`);
                    }
                  }}
                  onClick={() => (n.isDir ? toggleDir(n.path) : void openFile(n.path))}
                  className={cn(
                    "group flex h-6 w-full items-center gap-1.5 pr-2 text-left text-[13px] hover:bg-panel-2",
                    active === n.path && "bg-accent-soft text-fg hover:bg-accent-soft",
                    dragOver === n.path && "outline outline-1 outline-accent",
                  )}
                  style={{ paddingLeft: 8 + depth * 12 }}
                  title={n.path}
                >
                  {n.isDir ? (
                    <>
                      <ChevronRight className={cn("size-3 shrink-0 text-faint transition-transform", isOpen && "rotate-90")} />
                      {isOpen ? <FolderOpen className="size-3.5 shrink-0 text-muted" /> : <Folder className="size-3.5 shrink-0 text-muted" />}
                    </>
                  ) : (
                    <>
                      <span className="w-3 shrink-0" />
                      <FileIcon name={n.name} />
                    </>
                  )}
                  <span className="truncate">{n.name}</span>
                  {dirty.has(n.path) && <span className="ml-auto size-1.5 shrink-0 rounded-full bg-fg/60" aria-label="Не сохранён" />}
                </button>
              </ContextMenuTrigger>
              <ContextMenuContent>
                {n.isDir ? (
                  <>
                    <ContextMenuItem onSelect={() => (toggleDir(n.path, true), setPending({ kind: "file", parent: n.path }))}>
                      <FilePlus2 /> Новый файл
                    </ContextMenuItem>
                    <ContextMenuItem onSelect={() => (toggleDir(n.path, true), setPending({ kind: "dir", parent: n.path }))}>
                      <FolderPlus /> Новая папка
                    </ContextMenuItem>
                  </>
                ) : (
                  <>
                    {runCommandFor(n.path) && (
                      <ContextMenuItem onSelect={() => runCommand(runCommandFor(n.path)!)}>
                        <Play /> Запустить
                      </ContextMenuItem>
                    )}
                    <ContextMenuItem
                      onSelect={async () => {
                        await openFile(n.path);
                        askAI(`Объясни, что делает файл ${n.path}`, "explain");
                      }}
                    >
                      <Sparkles /> Объяснить с ИИ
                    </ContextMenuItem>
                  </>
                )}
                <ContextMenuSeparator />
                <ContextMenuItem onSelect={() => setPending({ kind: "rename", path: n.path })}>
                  <Pencil /> Переименовать
                </ContextMenuItem>
                <ContextMenuItem danger onSelect={() => setToDelete(n.path)}>
                  <Trash2 /> Удалить
                </ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          )}
          {n.isDir && isOpen && (
            <>
              {creatingHere && (
                <InlineInput
                  initial=""
                  depth={depth + 1}
                  icon={pending.kind === "dir" ? <Folder className="size-3.5 text-muted" /> : <FileText className="size-3.5 text-faint" />}
                  onDone={(v) => {
                    const kind = pending.kind;
                    setPending(null);
                    if (v) void create(n.path, v, kind === "dir");
                  }}
                />
              )}
              {renderNodes(n.children, depth + 1)}
            </>
          )}
        </React.Fragment>
      );
    });

  const rootCreating = pending && pending.kind !== "rename" && pending.parent === "";
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between pl-3 pr-1.5">
        <span className="truncate text-xs font-medium text-muted">{project.name}</span>
        <div className="flex">
          <Tooltip label="Новый файл">
            <Button variant="ghost" size="icon-sm" aria-label="Новый файл" onClick={() => setPending({ kind: "file", parent: "" })}>
              <FilePlus2 />
            </Button>
          </Tooltip>
          <Tooltip label="Новая папка">
            <Button variant="ghost" size="icon-sm" aria-label="Новая папка" onClick={() => setPending({ kind: "dir", parent: "" })}>
              <FolderPlus />
            </Button>
          </Tooltip>
          <Tooltip label="Обновить">
            <Button variant="ghost" size="icon-sm" aria-label="Обновить дерево" onClick={() => void refreshTree()}>
              <RefreshCw />
            </Button>
          </Tooltip>
        </div>
      </div>
      <div
        className="min-h-0 flex-1 overflow-y-auto pb-6"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          const from = e.dataTransfer.getData("text/x-path");
          if (from && from.includes("/") && e.target === e.currentTarget) void move(from, basename(from));
        }}
      >
        {rootCreating && (
          <InlineInput
            initial=""
            depth={0}
            icon={pending.kind === "dir" ? <Folder className="size-3.5 text-muted" /> : <FileText className="size-3.5 text-faint" />}
            onDone={(v) => {
              const kind = pending.kind;
              setPending(null);
              if (v) void create("", v, kind === "dir");
            }}
          />
        )}
        {renderNodes(nodes, 0)}
        {tree.length === 0 && !rootCreating && (
          <div className="px-3 py-6 text-center text-xs text-muted">
            Файлов нет.
            <Button variant="link" size="sm" onClick={() => setPending({ kind: "file", parent: "" })}>
              Создать файл
            </Button>
          </div>
        )}
      </div>
      <Dialog open={!!toDelete} onOpenChange={(v) => !v && setToDelete(null)}>
        <DialogContent title={`Удалить ${toDelete}?`} description="Если это папка, удалится всё её содержимое.">
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setToDelete(null)}>
              Отмена
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                const p = toDelete!;
                setToDelete(null);
                void remove(p);
              }}
            >
              Удалить
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
