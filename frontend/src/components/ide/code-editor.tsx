"use client";

import Editor, { DiffEditor, type Monaco, type OnMount } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { useTheme } from "next-themes";
import * as React from "react";

import { useAuth } from "@/components/providers";

import { configureMonaco, monacoTheme } from "./monaco-setup";
import { useIde, type Problem } from "./store";

const MODEL_PREFIX = "file:///project/";

function editorOptions(fontSize: number): editor.IStandaloneEditorConstructionOptions {
  return {
    fontSize,
    fontFamily: "'JetBrains Mono Variable', ui-monospace, monospace",
    fontLigatures: true,
    lineHeight: Math.round(fontSize * 1.6),
    minimap: { enabled: true, scale: 1, renderCharacters: false },
    smoothScrolling: true,
    cursorBlinking: "smooth",
    cursorSmoothCaretAnimation: "on",
    renderLineHighlight: "all",
    scrollBeyondLastLine: false,
    padding: { top: 10 },
    bracketPairColorization: { enabled: true },
    guides: { bracketPairs: "active", indentation: true },
    stickyScroll: { enabled: true },
    automaticLayout: true,
    tabSize: 4,
    wordWrap: "off",
  };
}

function Loading() {
  return <div className="h-full w-full animate-pulse bg-panel" />;
}

export function CodeEditor() {
  const tabs = useIde((s) => s.tabs);
  const active = useIde((s) => s.active);
  const tab = tabs.find((t) => t.path === active);
  const { resolvedTheme } = useTheme();
  const { user } = useAuth();
  const fontSize = user?.settings.font_size ?? 14;
  const editorRef = React.useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = React.useRef<Monaco | null>(null);

  React.useEffect(() => {
    const onReveal = (e: Event) => {
      const { path, line } = (e as CustomEvent<{ path: string; line: number }>).detail;
      const ed = editorRef.current;
      if (!ed || path !== useIde.getState().active) {
        // the editor switches model on the next render; retry shortly
        setTimeout(() => window.dispatchEvent(new CustomEvent("ide:reveal", { detail: { path, line } })), 60);
        return;
      }
      ed.revealLineInCenter(line);
      ed.setPosition({ lineNumber: line, column: 1 });
      ed.focus();
    };
    window.addEventListener("ide:reveal", onReveal);
    return () => window.removeEventListener("ide:reveal", onReveal);
  }, []);

  const onMount: OnMount = (ed, monaco) => {
    editorRef.current = ed;
    monacoRef.current = monaco;
    const st = () => useIde.getState();

    ed.onDidChangeCursorSelection(() => {
      const sel = ed.getSelection();
      const model = ed.getModel();
      st().setSelection(sel && model && !sel.isEmpty() ? model.getValueInRange(sel) : "");
    });

    monaco.editor.onDidChangeMarkers((uris: readonly import("monaco-editor").Uri[]) => {
      for (const uri of uris) {
        const s = uri.toString();
        if (!s.startsWith(MODEL_PREFIX)) continue;
        const path = decodeURIComponent(s.slice(MODEL_PREFIX.length));
        const problems: Problem[] = monaco.editor
          .getModelMarkers({ resource: uri })
          .filter((m: import("monaco-editor").editor.IMarker) => m.severity >= monaco.MarkerSeverity.Warning)
          .map((m: import("monaco-editor").editor.IMarker) => ({
            path,
            line: m.startLineNumber,
            column: m.startColumn,
            message: m.message,
            severity: m.severity === monaco.MarkerSeverity.Error ? "error" : "warning",
            source: "editor",
          }));
        st().setMarkers(path, problems);
      }
    });

    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      const p = st().active;
      if (p) void st().save(p, st().tabs.find((t) => t.path === p)?.status === "error");
    });

    const selectionOrFile = () => {
      const sel = ed.getSelection();
      const model = ed.getModel();
      return sel && model && !sel.isEmpty() ? model.getValueInRange(sel) : "";
    };
    const actions: { id: string; label: string; mode: string; prompt: (hasSel: boolean, path: string) => string; keys?: number[] }[] = [
      {
        id: "ai.explain",
        label: "ИИ: объяснить",
        mode: "explain",
        prompt: (s, p) => (s ? "Объясни выделенный код." : `Объясни файл ${p}.`),
        keys: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyL],
      },
      { id: "ai.refactor", label: "ИИ: рефакторинг", mode: "refactor", prompt: (s, p) => (s ? `Отрефактори выделенный фрагмент в ${p}.` : `Отрефактори файл ${p}.`) },
      { id: "ai.fix", label: "ИИ: найти и исправить ошибки", mode: "fix", prompt: (s, p) => (s ? `Найди и исправь ошибки в выделенном фрагменте ${p}.` : `Найди и исправь ошибки в ${p}.`) },
      { id: "ai.tests", label: "ИИ: написать тесты", mode: "tests", prompt: (s, p) => (s ? "Напиши тесты для выделенного кода." : `Напиши тесты для ${p}.`) },
      {
        id: "ai.generate",
        label: "ИИ: сгенерировать код здесь",
        mode: "generate",
        prompt: (_s, p) => `В файле ${p}: `,
        keys: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyK],
      },
    ];
    actions.forEach((a, i) =>
      ed.addAction({
        id: a.id,
        label: a.label,
        keybindings: a.keys,
        contextMenuGroupId: "1_ai",
        contextMenuOrder: i,
        run: () => {
          const path = st().active ?? "";
          st().askAI(a.prompt(!!selectionOrFile(), path), a.mode);
        },
      }),
    );
  };

  if (!tab) return null;
  return (
    <Editor
      path={MODEL_PREFIX + tab.path}
      defaultLanguage={tab.language}
      language={tab.language}
      value={tab.content}
      theme={monacoTheme(resolvedTheme)}
      beforeMount={configureMonaco}
      onMount={onMount}
      onChange={(v) => useIde.getState().editContent(tab.path, v ?? "")}
      options={editorOptions(fontSize)}
      loading={<Loading />}
      saveViewState
    />
  );
}

export function ReviewEditor({ onReady }: { onReady: (getModified: () => string) => void }) {
  const review = useIde((s) => s.review);
  const { resolvedTheme } = useTheme();
  const { user } = useAuth();
  if (!review) return null;
  return (
    <DiffEditor
      original={review.original}
      modified={review.edit.content}
      language={review.edit.language || undefined}
      originalModelPath={`inmemory://review/original/${review.edit.path}`}
      modifiedModelPath={`inmemory://review/modified/${review.edit.path}`}
      theme={monacoTheme(resolvedTheme)}
      beforeMount={configureMonaco}
      onMount={(ed) => onReady(() => ed.getModifiedEditor().getValue())}
      loading={<Loading />}
      options={{
        ...editorOptions(user?.settings.font_size ?? 14),
        renderSideBySide: true,
        originalEditable: false,
        readOnly: false,
        minimap: { enabled: false },
        renderOverviewRuler: true,
        stickyScroll: { enabled: false },
      }}
    />
  );
}
