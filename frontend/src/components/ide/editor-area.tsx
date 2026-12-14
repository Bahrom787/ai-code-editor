"use client";

import { AlertTriangle, Check, ChevronRight, CircleDot, Loader2, Play, X } from "lucide-react";
import { motion } from "motion/react";
import dynamic from "next/dynamic";
import * as React from "react";

import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/menu";
import { diffStats } from "@/lib/edits";
import { basename, cn, runCommandFor } from "@/lib/utils";

import { useIde, type Tab } from "./store";

const CodeEditor = dynamic(() => import("./code-editor").then((m) => m.CodeEditor), { ssr: false });
const ReviewEditor = dynamic(() => import("./code-editor").then((m) => m.ReviewEditor), { ssr: false });

function StatusDot({ tab }: { tab: Tab }) {
  if (tab.status === "saving") return <Loader2 className="size-3 animate-spin text-muted" aria-label="Сохраняется" />;
  if (tab.status === "dirty") return <CircleDot className="size-3 text-fg/70" aria-label="Не сохранён" />;
  if (tab.status === "error" || tab.status === "conflict") return <AlertTriangle className="size-3 text-warn" aria-label="Ошибка сохранения" />;
  return null;
}

function TabBar() {
  const tabs = useIde((s) => s.tabs);
  const active = useIde((s) => s.active);
  const { setActive, closeTab } = useIde.getState();
  return (
    <div className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-border bg-panel-2" role="tablist">
      {tabs.map((t) => {
        const isActive = t.path === active;
        return (
          <div
            key={t.path}
            role="tab"
            aria-selected={isActive}
            tabIndex={0}
            onClick={() => setActive(t.path)}
            onAuxClick={(e) => e.button === 1 && closeTab(t.path)}
            onKeyDown={(e) => e.key === "Enter" && setActive(t.path)}
            title={t.path}
            className={cn(
              "group relative flex min-w-0 max-w-52 cursor-pointer items-center gap-1.5 border-r border-border pl-3 pr-1.5 text-[13px]",
              isActive ? "bg-panel text-fg" : "text-muted hover:text-fg",
            )}
          >
            {isActive && <motion.span layoutId="active-tab" className="absolute inset-x-0 top-0 h-0.5 bg-accent" transition={{ duration: 0.18 }} />}
            <span className="truncate">{basename(t.path)}</span>
            <span className="grid size-4 place-items-center">
              <span className={cn(t.status !== "clean" && "group-hover:hidden")}>
                <StatusDot tab={t} />
              </span>
              <button
                aria-label={`Закрыть ${t.path}`}
                onClick={(e) => {
                  e.stopPropagation();
                  closeTab(t.path);
                }}
                className={cn(
                  "rounded p-0.5 text-muted hover:bg-panel-2 hover:text-fg",
                  t.status === "clean" ? (isActive ? "" : "opacity-0 group-hover:opacity-100") : "hidden group-hover:block",
                )}
              >
                <X className="size-3" />
              </button>
            </span>
          </div>
        );
      })}
    </div>
  );
}

function Breadcrumbs({ tab }: { tab: Tab }) {
  const parts = tab.path.split("/");
  const cmd = runCommandFor(tab.path);
  const { save, reloadFromServer, runCommand } = useIde.getState();
  return (
    <div className="flex h-7 shrink-0 items-center justify-between gap-2 border-b border-border bg-panel px-3 text-xs text-muted">
      <div className="flex min-w-0 items-center gap-0.5">
        {parts.map((p, i) => (
          <React.Fragment key={i}>
            {i > 0 && <ChevronRight className="size-3 shrink-0 text-faint" />}
            <span className={cn("truncate", i === parts.length - 1 && "text-fg")}>{p}</span>
          </React.Fragment>
        ))}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {tab.status === "conflict" && (
          <span className="flex items-center gap-1.5 text-warn">
            Файл изменился на сервере.
            <Button size="sm" variant="ghost" className="h-5 px-1.5" onClick={() => void reloadFromServer(tab.path)}>
              Загрузить версию с сервера
            </Button>
            <Button size="sm" variant="ghost" className="h-5 px-1.5" onClick={() => void save(tab.path, true)}>
              Перезаписать моей
            </Button>
          </span>
        )}
        {tab.status === "error" && (
          <Button size="sm" variant="ghost" className="h-5 px-1.5 text-warn" onClick={() => void save(tab.path, true)}>
            Повторить сохранение
          </Button>
        )}
        {tab.status === "clean" && (
          <span className="flex items-center gap-1 text-faint">
            <Check className="size-3" /> Сохранено
          </span>
        )}
        {cmd && (
          <Tooltip label={cmd}>
            <Button size="sm" variant="ghost" className="h-5 px-1.5" onClick={() => runCommand(cmd)}>
              <Play className="size-3" /> Запустить
            </Button>
          </Tooltip>
        )}
      </div>
    </div>
  );
}

function ReviewBar({ getModified }: { getModified: React.RefObject<(() => string) | null> }) {
  const review = useIde((s) => s.review)!;
  const { acceptReview, rejectReview } = useIde.getState();
  const stats = React.useMemo(() => diffStats(review.original, review.edit.content), [review]);
  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border bg-accent-soft px-3">
      <div className="flex min-w-0 items-center gap-2 text-[13px]">
        <span className="size-1.5 shrink-0 rounded-full bg-accent" />
        <span className="truncate">
          {review.isNew ? "Новый файл" : "Изменения в"} <b className="font-medium">{review.edit.path}</b>
        </span>
        <span className="shrink-0 font-mono text-xs">
          <span className="text-add">+{stats.added}</span> <span className="text-del">−{stats.removed}</span>
        </span>
        <span className="hidden text-xs text-muted md:inline">Правую сторону можно отредактировать перед применением.</span>
      </div>
      <div className="flex shrink-0 gap-2">
        <Button size="sm" variant="ghost" onClick={rejectReview}>
          Отклонить
        </Button>
        <Button size="sm" onClick={() => void acceptReview(getModified.current?.() ?? review.edit.content)}>
          <Check /> Применить
        </Button>
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <div className="grid h-full place-items-center bg-panel">
      <div className="max-w-xs text-center text-muted">
        <Logo className="mx-auto mb-4 size-9 text-border-strong" />
        <p>Откройте файл в дереве слева или попросите ассистента написать код.</p>
        <div className="mt-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-left text-xs">
          <Kbd>Ctrl P</Kbd> <span>Быстрое открытие файла</span>
          <Kbd>Ctrl L</Kbd> <span>Спросить ИИ про код</span>
          <Kbd>Ctrl K</Kbd> <span>Сгенерировать код</span>
          <Kbd>Ctrl S</Kbd> <span>Сохранить сейчас</span>
          <Kbd>Ctrl `</Kbd> <span>Терминал</span>
        </div>
      </div>
    </div>
  );
}

export function EditorArea() {
  const tabs = useIde((s) => s.tabs);
  const active = useIde((s) => s.active);
  const review = useIde((s) => s.review);
  const tab = tabs.find((t) => t.path === active);
  const getModified = React.useRef<(() => string) | null>(null);

  return (
    <div className="flex h-full min-w-0 flex-col bg-panel">
      {tabs.length > 0 && <TabBar />}
      {review ? (
        <>
          <ReviewBar getModified={getModified} />
          <div className="min-h-0 flex-1">
            <ReviewEditor key={review.edit.path + review.messageId} onReady={(fn) => (getModified.current = fn)} />
          </div>
        </>
      ) : tab ? (
        <>
          <Breadcrumbs tab={tab} />
          <div className="min-h-0 flex-1">
            <CodeEditor />
          </div>
        </>
      ) : (
        <EmptyState />
      )}
    </div>
  );
}
