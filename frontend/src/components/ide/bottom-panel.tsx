"use client";

import { FitAddon } from "@xterm/addon-fit";
import { Terminal as XTerm } from "@xterm/xterm";
import { AlertTriangle, CircleX, Eraser, ListChecks, Loader2, Sparkles, Square, X } from "lucide-react";
import { useTheme } from "next-themes";
import * as React from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/input";
import { Tooltip } from "@/components/ui/menu";
import { ApiError, streamSSE } from "@/lib/api";
import { cn } from "@/lib/utils";

import { allProblems, useIde, type Problem } from "./store";

const THEMES = {
  dark: { background: "#1a1b20", foreground: "#d8dae0", cursor: "#8b9cff", selectionBackground: "#3a4370", black: "#1a1b20", brightBlack: "#5f636e", red: "#f07a72", green: "#5cc98a", yellow: "#e3b35c", blue: "#8b9cff", magenta: "#c49cff", cyan: "#6fc6d8", white: "#d8dae0" },
  light: { background: "#ffffff", foreground: "#1c1f26", cursor: "#4b5bd7", selectionBackground: "#d6dbff", black: "#1c1f26", brightBlack: "#8a8f9c", red: "#c4362f", green: "#1f8a4c", yellow: "#a86a00", blue: "#4b5bd7", magenta: "#7a3fc4", cyan: "#137a8a", white: "#5b606c" },
};

const PROMPT = "\x1b[38;2;139;156;255m❯\x1b[0m ";

/** Runs one command through the backend and streams its output. Resolves with the exit code. */
async function runInSandbox(
  projectId: string,
  command: string,
  timeout: number,
  onOut: (text: string, stream: "stdout" | "stderr") => void,
  signal: AbortSignal,
) {
  let exit: Record<string, unknown> | null = null;
  let error: string | null = null;
  await streamSSE(
    `/projects/${projectId}/run`,
    { command, timeout },
    (event, data) => {
      if (event === "output") onOut(String(data.data), data.stream as "stdout" | "stderr");
      if (event === "exit") exit = data;
      if (event === "error") error = String(data.message);
    },
    signal,
  );
  return { exit: exit as Record<string, unknown> | null, error: error as string | null };
}

function TerminalView({ visible }: { visible: boolean }) {
  const host = React.useRef<HTMLDivElement>(null);
  const term = React.useRef<XTerm | null>(null);
  const fit = React.useRef<FitAddon | null>(null);
  const line = React.useRef("");
  const history = React.useRef<string[]>([]);
  const histIdx = React.useRef(-1);
  const abort = React.useRef<AbortController | null>(null);
  const [running, setRunning] = React.useState(false);
  const [timeout, setTimeoutSec] = React.useState(30);
  const timeoutRef = React.useRef(timeout);
  React.useEffect(() => {
    timeoutRef.current = timeout;
  }, [timeout]);
  const { resolvedTheme } = useTheme();
  const pendingRun = useIde((s) => s.pendingRun);

  const exec = React.useCallback(async (command: string) => {
    const t = term.current;
    const st = useIde.getState();
    if (!t || !st.project) return;
    if (abort.current) {
      toast.message("Дождитесь окончания команды или остановите её");
      return;
    }
    await st.saveAll();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setRunning(true);
    st.appendTerminal(`$ ${command}\n`);
    try {
      const { exit, error } = await runInSandbox(
        st.project.id,
        command,
        timeoutRef.current,
        (text, stream) => {
          const out = text.replace(/\r?\n/g, "\r\n");
          t.write(stream === "stderr" ? `\x1b[38;2;240;122;114m${out}\x1b[0m` : out);
          useIde.getState().appendTerminal(text);
        },
        ctrl.signal,
      );
      if (error) {
        t.write(`\r\n\x1b[31m${error}\x1b[0m\r\n`);
      } else if (exit) {
        const code = exit.code as number;
        const notes = [
          exit.timed_out ? `превышено время ${timeoutRef.current} с` : "",
          exit.oom_killed ? "не хватило памяти" : "",
          exit.output_truncated ? "вывод обрезан" : "",
        ].filter(Boolean);
        const color = code === 0 ? "90" : "33";
        t.write(`\r\n\x1b[${color}m[код ${code}, ${exit.duration_ms} мс${notes.length ? ", " + notes.join(", ") : ""}]\x1b[0m\r\n`);
        useIde.getState().appendTerminal(`\n[exit ${code}${notes.length ? ", " + notes.join(", ") : ""}]\n`);
      }
    } catch (e) {
      if (ctrl.signal.aborted) t.write("\r\n\x1b[33m^C остановлено\x1b[0m\r\n");
      else t.write(`\r\n\x1b[31m${e instanceof ApiError ? e.message : "Ошибка запуска"}\x1b[0m\r\n`);
    } finally {
      abort.current = null;
      setRunning(false);
      t.write(PROMPT);
    }
  }, []);

  React.useEffect(() => {
    if (!host.current) return;
    const t = new XTerm({
      fontFamily: "'JetBrains Mono Variable', ui-monospace, monospace",
      fontSize: 12.5,
      lineHeight: 1.35,
      cursorBlink: true,
      convertEol: false,
      scrollback: 5000,
      allowTransparency: true,
      theme: THEMES.dark,
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current);
    term.current = t;
    fit.current = f;
    try {
      f.fit();
    } catch {
      /* hidden */
    }
    t.writeln("\x1b[90mКаждая команда выполняется в отдельном изолированном контейнере с файлами проекта:");
    t.writeln("без сети, с лимитами CPU, памяти и времени. Есть python, node, npm и pytest.\x1b[0m");
    t.write(PROMPT);

    const redraw = () => {
      t.write("\x1b[2K\r" + PROMPT + line.current);
    };
    const disposable = t.onData((data) => {
      if (abort.current) {
        if (data === "\x03") abort.current.abort();
        return;
      }
      if (data === "\r") {
        const cmd = line.current.trim();
        t.write("\r\n");
        line.current = "";
        histIdx.current = -1;
        if (!cmd) {
          t.write(PROMPT);
          return;
        }
        if (cmd === "clear") {
          t.clear();
          t.write(PROMPT);
          return;
        }
        history.current = [cmd, ...history.current.filter((h) => h !== cmd)].slice(0, 100);
        void exec(cmd);
      } else if (data === "\x7f") {
        if (line.current.length) {
          line.current = line.current.slice(0, -1);
          t.write("\b \b");
        }
      } else if (data === "\x03") {
        line.current = "";
        t.write("^C\r\n" + PROMPT);
      } else if (data === "\x0c") {
        t.clear();
      } else if (data === "\x1b[A" || data === "\x1b[B") {
        const h = history.current;
        if (!h.length) return;
        histIdx.current = data === "\x1b[A" ? Math.min(histIdx.current + 1, h.length - 1) : Math.max(histIdx.current - 1, -1);
        line.current = histIdx.current === -1 ? "" : h[histIdx.current];
        redraw();
      } else if (data.startsWith("\x1b")) {
        // ignore other escape sequences (arrows left/right, etc.)
      } else {
        const clean = data.replace(/[\r\n]+/g, " ");
        line.current += clean;
        t.write(clean);
      }
    });
    const ro = new ResizeObserver(() => {
      try {
        f.fit();
      } catch {
        /* not visible */
      }
    });
    ro.observe(host.current);
    return () => {
      disposable.dispose();
      ro.disconnect();
      t.dispose();
      term.current = null;
    };
  }, [exec]);

  React.useEffect(() => {
    if (term.current) term.current.options.theme = resolvedTheme === "light" ? THEMES.light : THEMES.dark;
  }, [resolvedTheme]);

  React.useEffect(() => {
    if (visible) {
      requestAnimationFrame(() => {
        try {
          fit.current?.fit();
        } catch {
          /* ignore */
        }
      });
    }
  }, [visible]);

  React.useEffect(() => {
    if (!pendingRun || !term.current) return;
    term.current.write(pendingRun.command + "\r\n");
    history.current = [pendingRun.command, ...history.current.filter((h) => h !== pendingRun.command)];
    void exec(pendingRun.command);
  }, [pendingRun, exec]);

  return (
    <div className={cn("relative h-full", !visible && "hidden")}>
      <div className="absolute right-2 top-1 z-10 flex items-center gap-1">
        <NativeSelect
          aria-label="Лимит времени"
          className="h-6 text-xs"
          value={timeout}
          onChange={(e) => setTimeoutSec(Number(e.target.value))}
        >
          {[10, 30, 60, 120].map((s) => (
            <option key={s} value={s}>
              до {s} с
            </option>
          ))}
        </NativeSelect>
        {running && (
          <Tooltip label="Остановить (Ctrl+C)">
            <Button variant="ghost" size="icon-sm" aria-label="Остановить" onClick={() => abort.current?.abort()}>
              <Square className="fill-current text-del" />
            </Button>
          </Tooltip>
        )}
        <Tooltip label="Очистить">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Очистить терминал"
            onClick={() => {
              term.current?.clear();
              useIde.setState({ terminalLog: "" });
            }}
          >
            <Eraser />
          </Button>
        </Tooltip>
      </div>
      <div ref={host} className="h-full px-3 pt-1" onClick={() => term.current?.focus()} />
    </div>
  );
}

// Syntax check of every .py/.js file inside the sandbox; prints one PROBLEM line per error.
const CHECK_SCRIPT = `
import os, subprocess, ast
for r, d, fs in os.walk('.'):
    d[:] = [x for x in d if x not in ('node_modules', '.git', '__pycache__', '.venv')]
    for f in fs:
        p = os.path.join(r, f)[2:]
        if f.endswith('.py'):
            try:
                ast.parse(open(p, encoding='utf-8').read(), p)
            except SyntaxError as e:
                print('PROBLEM\\t%s\\t%s\\t%s' % (p, e.lineno or 1, e.msg))
        elif f.endswith(('.js', '.mjs', '.cjs')):
            o = subprocess.run(['node', '--check', p], capture_output=True, text=True)
            if o.returncode:
                lines = o.stderr.splitlines()
                line = lines[0].rsplit(':', 1)[-1] if lines else '1'
                msg = next((l for l in lines if 'Error' in l), 'Syntax error')
                print('PROBLEM\\t%s\\t%s\\t%s' % (p, line if line.isdigit() else 1, msg))
print('CHECK_DONE')
`;

function ProblemsView({ visible }: { visible: boolean }) {
  const markers = useIde((s) => s.markers);
  const checkProblems = useIde((s) => s.checkProblems);
  const problems = React.useMemo(() => allProblems({ markers, checkProblems }), [markers, checkProblems]);
  const [checking, setChecking] = React.useState(false);

  async function check() {
    const st = useIde.getState();
    if (!st.project) return;
    setChecking(true);
    await st.saveAll();
    let out = "";
    try {
      const b64 = btoa(unescape(encodeURIComponent(CHECK_SCRIPT)));
      const { error } = await runInSandbox(
        st.project.id,
        `python -c "import base64;exec(base64.b64decode('${b64}').decode())"`,
        60,
        (t) => (out += t),
        new AbortController().signal,
      );
      if (error) throw new Error(error);
      if (!out.includes("CHECK_DONE")) throw new Error(out.slice(-300) || "Проверка не завершилась");
      const found: Problem[] = out
        .split("\n")
        .filter((l) => l.startsWith("PROBLEM\t"))
        .map((l) => {
          const [, path, line, message] = l.split("\t");
          return { path, line: Number(line) || 1, message, severity: "error", source: "проверка" };
        });
      st.setCheckProblems(found);
      toast[found.length ? "warning" : "success"](found.length ? `Найдено ошибок: ${found.length}` : "Синтаксических ошибок не найдено");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Проверка не удалась");
    } finally {
      setChecking(false);
    }
  }

  function fix() {
    const list = problems.slice(0, 30).map((p) => `${p.path}:${p.line} ${p.message}`).join("\n");
    useIde.getState().askAI(`Исправь эти ошибки:\n${list}`, "fix");
  }

  return (
    <div className={cn("flex h-full flex-col", !visible && "hidden")}>
      <div className="flex shrink-0 items-center gap-2 px-3 py-1.5">
        <Button size="sm" variant="secondary" onClick={check} disabled={checking}>
          {checking ? <Loader2 className="animate-spin" /> : <ListChecks />} Проверить проект
        </Button>
        <Button size="sm" variant="secondary" onClick={fix} disabled={!problems.length}>
          <Sparkles /> Исправить с ИИ
        </Button>
        {checkProblems.length > 0 && (
          <Button size="sm" variant="ghost" onClick={() => useIde.getState().setCheckProblems([])}>
            <X /> Сбросить результаты проверки
          </Button>
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto pb-3">
        {problems.length === 0 && (
          <p className="px-3 py-2 text-xs text-muted">
            Проблем нет. Редактор показывает синтаксические ошибки JS и TS сразу, а «Проверить проект» проверяет Python и JS в песочнице.
          </p>
        )}
        {problems.map((p, i) => (
          <button
            key={i}
            onClick={async () => {
              await useIde.getState().openFile(p.path);
              window.dispatchEvent(new CustomEvent("ide:reveal", { detail: { path: p.path, line: p.line } }));
            }}
            className="flex w-full items-start gap-2 px-3 py-1 text-left text-[12.5px] hover:bg-panel-2"
          >
            {p.severity === "error" ? <CircleX className="mt-0.5 size-3.5 shrink-0 text-del" /> : <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warn" />}
            <span className="min-w-0 flex-1">{p.message}</span>
            <span className="shrink-0 font-mono text-[11px] text-faint">
              {p.path}:{p.line}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

export function BottomPanel() {
  const tab = useIde((s) => s.bottomTab);
  const markers = useIde((s) => s.markers);
  const checkProblems = useIde((s) => s.checkProblems);
  const count = React.useMemo(() => allProblems({ markers, checkProblems }).length, [markers, checkProblems]);
  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="flex h-8 shrink-0 items-center justify-between border-b border-border px-2">
        <div className="flex gap-1" role="tablist">
          {(
            [
              ["terminal", "Терминал"],
              ["problems", "Проблемы"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              onClick={() => useIde.setState({ bottomTab: id })}
              className={cn(
                "flex items-center gap-1.5 rounded px-2 py-0.5 text-xs",
                tab === id ? "bg-panel-2 text-fg" : "text-muted hover:text-fg",
              )}
            >
              {label}
              {id === "problems" && count > 0 && <span className="rounded-full bg-del-soft px-1.5 text-[10px] text-del">{count}</span>}
            </button>
          ))}
        </div>
        <Tooltip label="Скрыть панель">
          <Button variant="ghost" size="icon-sm" aria-label="Скрыть панель" onClick={() => useIde.getState().togglePanel("bottom", false)}>
            <X />
          </Button>
        </Tooltip>
      </div>
      <div className="min-h-0 flex-1">
        <TerminalView visible={tab === "terminal"} />
        <ProblemsView visible={tab === "problems"} />
      </div>
    </div>
  );
}
