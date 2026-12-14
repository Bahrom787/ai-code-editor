"use client";

import { CaseSensitive } from "lucide-react";
import * as React from "react";

import { Input } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/menu";
import { api } from "@/lib/api";
import type { SearchHit } from "@/lib/types";
import { cn } from "@/lib/utils";

import { useIde } from "./store";

export function SearchPanel() {
  const project = useIde((s) => s.project);
  const [q, setQ] = React.useState("");
  const [caseSensitive, setCase] = React.useState(false);
  const [hits, setHits] = React.useState<SearchHit[] | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!project || !q.trim()) return;
    const t = setTimeout(async () => {
      setBusy(true);
      try {
        await useIde.getState().saveAll();
        setHits(await api.search(project.id, q, caseSensitive));
      } finally {
        setBusy(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [q, caseSensitive, project]);

  const grouped = React.useMemo(() => {
    const m = new Map<string, SearchHit[]>();
    for (const h of (q.trim() ? hits : null) ?? []) m.set(h.path, [...(m.get(h.path) ?? []), h]);
    return [...m.entries()];
  }, [hits, q]);

  async function open(h: SearchHit) {
    await useIde.getState().openFile(h.path);
    if (h.line) window.dispatchEvent(new CustomEvent("ide:reveal", { detail: { path: h.path, line: h.line } }));
  }

  return (
    <div className="flex h-full flex-col">
      <div className="space-y-2 p-2">
        <div className="relative">
          <Input autoFocus placeholder="Поиск по проекту" value={q} onChange={(e) => setQ(e.target.value)} className="pr-8" />
          <Tooltip label="Учитывать регистр">
            <button
              aria-pressed={caseSensitive}
              aria-label="Учитывать регистр"
              onClick={() => setCase((v) => !v)}
              className={cn("absolute right-1 top-1 rounded p-1", caseSensitive ? "bg-accent-soft text-accent" : "text-faint hover:text-fg")}
            >
              <CaseSensitive className="size-4" />
            </button>
          </Tooltip>
        </div>
        {hits && q.trim() && (
          <p className="text-xs text-muted">
            {busy ? "Поиск…" : hits.length ? `Совпадений: ${hits.filter((h) => h.line).length}, файлов: ${grouped.length}` : "Ничего не найдено"}
          </p>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {grouped.map(([path, list]) => (
          <div key={path}>
            <button onClick={() => open(list[0])} className="w-full truncate px-3 py-1 text-left text-xs font-medium hover:bg-panel-2">
              {path}
            </button>
            {list
              .filter((h) => h.line)
              .map((h) => (
                <button
                  key={`${h.path}:${h.line}`}
                  onClick={() => open(h)}
                  className="flex w-full gap-2 px-3 py-0.5 pl-5 text-left font-mono text-[11.5px] text-muted hover:bg-panel-2 hover:text-fg"
                >
                  <span className="w-7 shrink-0 text-right text-faint">{h.line}</span>
                  <span className="truncate">{h.text}</span>
                </button>
              ))}
          </div>
        ))}
      </div>
    </div>
  );
}
