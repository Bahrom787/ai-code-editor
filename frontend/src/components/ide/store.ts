"use client";

import { toast } from "sonner";
import { create } from "zustand";

import { api, ApiError } from "@/lib/api";
import type { ProposedEdit } from "@/lib/edits";
import type { FileMeta, Project } from "@/lib/types";
import { languageFor } from "@/lib/utils";

export type SaveStatus = "clean" | "dirty" | "saving" | "error" | "conflict";

export type Tab = {
  path: string;
  content: string;
  saved: string;
  version: number;
  language: string;
  status: SaveStatus;
};

export type Problem = { path: string; line: number; column?: number; message: string; severity: "error" | "warning"; source: string };

export type Review = { edit: ProposedEdit; original: string; isNew: boolean; messageId?: string };

type State = {
  project: Project | null;
  tree: FileMeta[];
  expanded: Record<string, boolean>;
  tabs: Tab[];
  active: string | null;
  selection: string;
  markers: Record<string, Problem[]>;
  checkProblems: Problem[];
  terminalLog: string;
  review: Review | null;
  applied: Record<string, "applied" | "rejected">;
  autosave: boolean;
  bottomTab: "terminal" | "problems";
  panels: { sidebar: boolean; bottom: boolean; ai: boolean };
  sidebarView: "files" | "search";
  aiPrefill: { text: string; mode: string; nonce: number } | null;
  pendingRun: { command: string; nonce: number } | null;

  init: (project: Project, tree: FileMeta[], autosave: boolean) => void;
  reset: () => void;
  setProject: (p: Project) => void;
  refreshTree: () => Promise<void>;
  toggleDir: (path: string, open?: boolean) => void;
  openFile: (path: string) => Promise<void>;
  closeTab: (path: string) => void;
  setActive: (path: string) => void;
  editContent: (path: string, content: string) => void;
  save: (path: string, force?: boolean) => Promise<boolean>;
  saveAll: () => Promise<void>;
  reloadFromServer: (path: string) => Promise<void>;
  renamePaths: (from: string, to: string) => void;
  removePaths: (path: string) => void;
  setSelection: (s: string) => void;
  setMarkers: (path: string, problems: Problem[]) => void;
  setCheckProblems: (p: Problem[]) => void;
  appendTerminal: (text: string) => void;
  startReview: (edit: ProposedEdit, messageId?: string) => Promise<void>;
  acceptReview: (content: string) => Promise<void>;
  rejectReview: () => void;
  togglePanel: (k: keyof State["panels"], v?: boolean) => void;
  set: (patch: Partial<State>) => void;
  askAI: (text: string, mode: string) => void;
  runCommand: (command: string) => void;
};

const saveTimers = new Map<string, ReturnType<typeof setTimeout>>();

const initial = {
  project: null,
  tree: [],
  expanded: {},
  tabs: [],
  active: null,
  selection: "",
  markers: {},
  checkProblems: [],
  terminalLog: "",
  review: null,
  applied: {},
  autosave: true,
  bottomTab: "terminal" as const,
  panels: { sidebar: true, bottom: true, ai: true },
  sidebarView: "files" as const,
  aiPrefill: null,
  pendingRun: null,
};

function editKey(messageId: string | undefined, path: string) {
  return `${messageId ?? "live"}:${path}`;
}
export { editKey };

export const useIde = create<State>((set, get) => ({
  ...initial,

  init: (project, tree, autosave) => {
    const expanded: Record<string, boolean> = {};
    for (const f of tree) if (f.is_dir && !f.path.includes("/")) expanded[f.path] = false;
    set({ ...initial, project, tree, autosave, expanded });
  },
  reset: () => {
    saveTimers.forEach((t) => clearTimeout(t));
    saveTimers.clear();
    set({ ...initial });
  },
  setProject: (project) => set({ project }),
  set: (patch) => set(patch),

  refreshTree: async () => {
    const p = get().project;
    if (!p) return;
    set({ tree: await api.tree(p.id) });
  },

  toggleDir: (path, open) => set((s) => ({ expanded: { ...s.expanded, [path]: open ?? !s.expanded[path] } })),

  openFile: async (path) => {
    const s = get();
    if (!s.project) return;
    // reveal parents
    const parts = path.split("/");
    const expanded = { ...s.expanded };
    for (let i = 1; i < parts.length; i++) expanded[parts.slice(0, i).join("/")] = true;
    if (s.tabs.some((t) => t.path === path)) {
      set({ active: path, expanded });
      return;
    }
    try {
      const f = await api.readFile(s.project.id, path);
      set((st) => ({
        expanded,
        active: path,
        tabs: st.tabs.some((t) => t.path === path)
          ? st.tabs
          : [...st.tabs, { path, content: f.content, saved: f.content, version: f.version, language: languageFor(path), status: "clean" }],
      }));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Не удалось открыть файл");
    }
  },

  closeTab: (path) => {
    const s = get();
    const tab = s.tabs.find((t) => t.path === path);
    if (tab && tab.status === "dirty") void get().save(path);
    const idx = s.tabs.findIndex((t) => t.path === path);
    const tabs = s.tabs.filter((t) => t.path !== path);
    let active = s.active;
    if (active === path) active = tabs[Math.min(idx, tabs.length - 1)]?.path ?? null;
    set({ tabs, active });
  },

  setActive: (path) => set({ active: path }),

  editContent: (path, content) => {
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.path === path ? { ...t, content, status: t.status === "conflict" ? "conflict" : content === t.saved ? "clean" : "dirty" } : t,
      ),
    }));
    if (!get().autosave) return;
    clearTimeout(saveTimers.get(path));
    saveTimers.set(
      path,
      setTimeout(() => void get().save(path), 800),
    );
  },

  save: async (path, force = false) => {
    clearTimeout(saveTimers.get(path));
    const s = get();
    const tab = s.tabs.find((t) => t.path === path);
    if (!s.project || !tab) return false;
    if (tab.status === "conflict" && !force) return false;
    if (tab.content === tab.saved && !force) return true;
    const content = tab.content;
    set((st) => ({ tabs: st.tabs.map((t) => (t.path === path ? { ...t, status: "saving" } : t)) }));
    try {
      const meta = await api.saveFile(s.project.id, path, content, force ? undefined : tab.version);
      set((st) => ({
        tabs: st.tabs.map((t) =>
          t.path === path
            ? { ...t, saved: content, version: meta.version, status: t.content === content ? "clean" : "dirty" }
            : t,
        ),
        tree: st.tree.some((f) => f.path === path) ? st.tree.map((f) => (f.path === path ? meta : f)) : st.tree,
      }));
      if (get().tabs.find((t) => t.path === path)?.status === "dirty" && get().autosave) {
        saveTimers.set(path, setTimeout(() => void get().save(path), 400));
      }
      return true;
    } catch (e) {
      const conflict = e instanceof ApiError && e.status === 409;
      set((st) => ({ tabs: st.tabs.map((t) => (t.path === path ? { ...t, status: conflict ? "conflict" : "error" } : t)) }));
      if (!conflict) toast.error(`Не удалось сохранить ${path}: ${e instanceof Error ? e.message : ""}`);
      return false;
    }
  },

  saveAll: async () => {
    for (const t of get().tabs) if (t.status === "dirty" || t.status === "error") await get().save(t.path);
  },

  reloadFromServer: async (path) => {
    const p = get().project;
    if (!p) return;
    const f = await api.readFile(p.id, path);
    set((st) => ({
      tabs: st.tabs.map((t) => (t.path === path ? { ...t, content: f.content, saved: f.content, version: f.version, status: "clean" } : t)),
    }));
  },

  renamePaths: (from, to) =>
    set((s) => {
      const map = (p: string) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p);
      return {
        tabs: s.tabs.map((t) => ({ ...t, path: map(t.path), language: languageFor(map(t.path)) })),
        active: s.active ? map(s.active) : null,
      };
    }),

  removePaths: (path) =>
    set((s) => {
      const gone = (p: string) => p === path || p.startsWith(path + "/");
      const tabs = s.tabs.filter((t) => !gone(t.path));
      return { tabs, active: s.active && gone(s.active) ? (tabs[0]?.path ?? null) : s.active };
    }),

  setSelection: (selection) => set({ selection }),
  setMarkers: (path, problems) => set((s) => ({ markers: { ...s.markers, [path]: problems } })),
  setCheckProblems: (checkProblems) => set({ checkProblems }),
  appendTerminal: (text) => set((s) => ({ terminalLog: (s.terminalLog + text).slice(-20000) })),

  startReview: async (edit, messageId) => {
    const s = get();
    if (!s.project) return;
    let original = "";
    let isNew = true;
    const tab = s.tabs.find((t) => t.path === edit.path);
    if (tab) {
      original = tab.content;
      isNew = false;
    } else if (s.tree.some((f) => f.path === edit.path && !f.is_dir)) {
      original = (await api.readFile(s.project.id, edit.path)).content;
      isNew = false;
    }
    set({ review: { edit, original, isNew, messageId } });
  },

  acceptReview: async (content) => {
    const s = get();
    const r = s.review;
    if (!r || !s.project) return;
    const path = r.edit.path;
    try {
      const existing = s.tabs.find((t) => t.path === path);
      const meta = await api.saveFile(s.project.id, path, content, existing && existing.status !== "conflict" ? existing.version : undefined);
      set((st) => ({
        review: null,
        applied: { ...st.applied, [editKey(r.messageId, path)]: "applied" },
        tabs: existing
          ? st.tabs.map((t) => (t.path === path ? { ...t, content, saved: content, version: meta.version, status: "clean" } : t))
          : [...st.tabs, { path, content, saved: content, version: meta.version, language: languageFor(path), status: "clean" }],
        active: path,
      }));
      await get().refreshTree();
      toast.success(r.isNew ? `Создан ${path}` : `Изменения применены к ${path}`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Не удалось применить изменения");
    }
  },

  rejectReview: () =>
    set((s) => (s.review ? { review: null, applied: { ...s.applied, [editKey(s.review.messageId, s.review.edit.path)]: "rejected" } } : {})),

  togglePanel: (k, v) => set((s) => ({ panels: { ...s.panels, [k]: v ?? !s.panels[k] } })),
  askAI: (text, mode) => set((s) => ({ aiPrefill: { text, mode, nonce: (s.aiPrefill?.nonce ?? 0) + 1 }, panels: { ...s.panels, ai: true } })),
  runCommand: (command) =>
    set((s) => ({
      pendingRun: { command, nonce: (s.pendingRun?.nonce ?? 0) + 1 },
      panels: { ...s.panels, bottom: true },
      bottomTab: "terminal",
    })),
}));

export function allProblems(s: Pick<State, "markers" | "checkProblems">): Problem[] {
  const fromMarkers = Object.values(s.markers).flat();
  const seen = new Set(fromMarkers.map((p) => `${p.path}:${p.line}:${p.message}`));
  return [...fromMarkers, ...s.checkProblems.filter((p) => !seen.has(`${p.path}:${p.line}:${p.message}`))];
}
