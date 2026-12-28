"use client";

import {
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  FileCode2,
  FilePlus2,
  History,
  Loader2,
  MessageSquarePlus,
  Paperclip,
  Square,
  SquareTerminal,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import * as React from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";

import { useAuth } from "@/components/providers";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
} from "@/components/ui/menu";
import { api, ApiError, streamSSE, type ChatRequest } from "@/lib/api";
import { diffStats, parseEdits, splitSegments, type ProposedEdit } from "@/lib/edits";
import type { AIMode, AnswerStats, ChatMessage, ChatSession, ModelsResponse } from "@/lib/types";
import { basename, cn, formatRelative } from "@/lib/utils";

import { allProblems, editKey, useIde } from "./store";

const MODES: { id: AIMode; label: string; hint: string }[] = [
  { id: "chat", label: "Вопрос", hint: "Обсудить проект" },
  { id: "explain", label: "Объяснить", hint: "Разобрать код" },
  { id: "generate", label: "Написать", hint: "Сгенерировать код" },
  { id: "refactor", label: "Рефакторинг", hint: "Улучшить без изменения поведения" },
  { id: "fix", label: "Исправить", hint: "Найти и исправить ошибки" },
  { id: "tests", label: "Тесты", hint: "Написать тесты" },
];

type LiveMessage = ChatMessage & { streaming?: boolean; thinking?: boolean };

function useModels() {
  const [data, setData] = React.useState<ModelsResponse | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const load = React.useCallback(() => {
    api
      .models()
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : "Не удалось загрузить модели"));
  }, []);
  React.useEffect(load, [load]);
  return { data, error, reload: load };
}

function ModelPicker({ value, onChange, models, reload }: { value: string | null; onChange: (v: string) => void; models: ModelsResponse | null; reload: () => void }) {
  const current = models?.models.find((m) => m.id === value);
  const groups = [
    { id: "lmstudio", label: "LM Studio, на вашем компьютере" },
    { id: "magnitude", label: "Magnitude, на вашем компьютере" },
    { id: "ollama", label: "Ollama, на вашем компьютере" },
    { id: "openrouter", label: "OpenRouter, в интернете" },
  ] as const;
  return (
    <DropdownMenu onOpenChange={(o) => o && reload()}>
      <DropdownMenuTrigger asChild>
        <button className="flex max-w-56 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-muted hover:bg-panel-2 hover:text-fg" aria-label="Выбрать модель">
          <span className="truncate">{current ? current.name : models ? "Выберите модель" : "Загрузка…"}</span>
          <ChevronDown className="size-3 shrink-0" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 w-72 overflow-y-auto">
        {groups.map((g) => {
          const list = models?.models.filter((m) => m.provider === g.id) ?? [];
          const err = models?.providers[g.id]?.error;
          return (
            <React.Fragment key={g.id}>
              <DropdownMenuLabel>{g.label}</DropdownMenuLabel>
              {list.map((m) => (
                <DropdownMenuItem key={m.id} disabled={!m.available} onSelect={() => onChange(m.id)}>
                  {m.loaded !== null && (
                    <span
                      role="img"
                      aria-label={m.loaded ? "загружена" : "не загружена"}
                      title={m.loaded ? "Загружена в память" : "Загрузится при первом запросе"}
                      className={cn("size-1.5 shrink-0 rounded-full", m.loaded ? "bg-add" : "border border-border-strong")}
                    />
                  )}
                  <span className="flex-1 truncate">{m.name}</span>
                  {m.context_length && <span className="text-[10px] text-faint">{m.loaded === false && "до "}{Math.round(m.context_length / 1000)}k</span>}
                  {m.id === value && <Check />}
                </DropdownMenuItem>
              ))}
              {err && <p className="px-2 pb-1.5 text-[11px] leading-snug text-warn">{err}</p>}
              {!err && list.length === 0 && <p className="px-2 pb-1.5 text-[11px] text-faint">Сервер работает, но моделей в нём нет.</p>}
            </React.Fragment>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CodeBlock({ language, content }: { language: string; content: string }) {
  const [copied, setCopied] = React.useState(false);
  return (
    <div className="group relative my-2 overflow-hidden rounded-lg border border-border bg-panel">
      <div className="flex items-center justify-between border-b border-border px-2.5 py-1 text-[11px] text-faint">
        <span>{language || "код"}</span>
        <button
          aria-label="Копировать код"
          className="flex items-center gap-1 hover:text-fg"
          onClick={() => {
            void navigator.clipboard.writeText(content);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        >
          {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
          {copied ? "Скопировано" : "Копировать"}
        </button>
      </div>
      <pre className="max-h-80 overflow-auto p-2.5 font-mono text-[12px] leading-relaxed">
        <code>{content}</code>
      </pre>
    </div>
  );
}

function EditCard({ edit, messageId, streaming }: { edit: ProposedEdit; messageId?: string; streaming: boolean }) {
  const tree = useIde((s) => s.tree);
  const tabs = useIde((s) => s.tabs);
  const applied = useIde((s) => s.applied[editKey(messageId, edit.path)]);
  const reviewing = useIde((s) => s.review?.edit.path === edit.path && s.review?.messageId === messageId);
  const exists = tree.some((f) => f.path === edit.path && !f.is_dir);
  const tab = tabs.find((t) => t.path === edit.path);
  const stats = React.useMemo(() => (tab ? diffStats(tab.content, edit.content) : null), [tab, edit.content]);
  const ready = edit.complete && !streaming;

  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      className={cn("my-2 overflow-hidden rounded-lg border bg-panel", reviewing ? "border-accent" : "border-border")}
    >
      <div className="flex items-center gap-2 px-2.5 py-2">
        {exists ? <FileCode2 className="size-4 shrink-0 text-muted" /> : <FilePlus2 className="size-4 shrink-0 text-add" />}
        <div className="min-w-0 flex-1">
          <div className="truncate text-[13px] font-medium" title={edit.path}>
            {basename(edit.path)}
          </div>
          <div className="truncate text-[11px] text-muted">
            {exists ? edit.path : `новый файл, ${edit.path}`}
            {stats && (
              <span className="ml-1.5 font-mono">
                <span className="text-add">+{stats.added}</span> <span className="text-del">−{stats.removed}</span>
              </span>
            )}
            {!exists && <span className="ml-1.5 font-mono text-add">+{edit.content.split("\n").length - 1}</span>}
          </div>
        </div>
        {!ready ? (
          <span className="flex items-center gap-1 text-[11px] text-muted">
            <Loader2 className="size-3 animate-spin" /> пишет
          </span>
        ) : applied === "applied" ? (
          <span className="flex items-center gap-1 text-[11px] text-add">
            <Check className="size-3" /> Применено
          </span>
        ) : applied === "rejected" ? (
          <span className="text-[11px] text-muted">Отклонено</span>
        ) : (
          <Button size="sm" variant={reviewing ? "default" : "secondary"} onClick={() => void useIde.getState().startReview(edit, messageId)}>
            {reviewing ? "Открыто" : "Посмотреть"}
          </Button>
        )}
      </div>
      {applied && ready && (
        <button
          className="w-full border-t border-border px-2.5 py-1 text-left text-[11px] text-muted hover:bg-panel-2"
          onClick={() => void useIde.getState().startReview(edit, messageId)}
        >
          Открыть разницу ещё раз
        </button>
      )}
    </motion.div>
  );
}

function AssistantBody({ msg }: { msg: LiveMessage }) {
  const segments = React.useMemo(() => splitSegments(msg.content), [msg.content]);
  return (
    <div className="prose-chat text-[13px]">
      {segments.map((s, i) =>
        s.type === "md" ? (
          <ReactMarkdown key={i} remarkPlugins={[remarkGfm]}>
            {s.text}
          </ReactMarkdown>
        ) : s.path ? (
          <EditCard key={i} edit={{ path: s.path, language: s.language, content: s.content, complete: s.complete }} messageId={msg.id} streaming={!!msg.streaming} />
        ) : (
          <CodeBlock key={i} language={s.language} content={s.content} />
        ),
      )}
      {msg.streaming && !msg.content && (
        <div className="flex items-center gap-1 py-1" aria-label="Модель думает">
          {[0, 1, 2].map((i) => (
            <motion.span
              key={i}
              className="size-1.5 rounded-full bg-accent"
              animate={{ opacity: [0.3, 1, 0.3] }}
              transition={{ duration: 1, repeat: Infinity, delay: i * 0.15 }}
            />
          ))}
          {msg.thinking && <span className="pl-1 text-[11px] text-faint">рассуждает</span>}
        </div>
      )}
      {msg.meta?.notices?.map((text) => (
        <p key={text} className="mt-2 text-[11px] text-warn">
          {text}
        </p>
      ))}
      {msg.meta?.error && (
        <div className="mt-2 flex gap-2 rounded-md bg-del-soft px-2.5 py-2 text-xs text-del">
          <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
          {msg.meta.error}
        </div>
      )}
    </div>
  );
}

/** What the answer took. Shown only as far as it is known. */
function Figures({ stats }: { stats?: AnswerStats }) {
  if (!stats?.output_tokens) return null;
  const about = stats.tokens_counted ? "" : "≈ ";
  const speed = stats.server_tokens_per_second ?? stats.tokens_per_second;
  const parts = [
    `${about}${stats.output_tokens} токенов`,
    speed && `${Math.round(speed)} в секунду`,
    stats.context_used && stats.context_used >= 0.01 && `контекст занят на ${Math.round(stats.context_used * 100)} %`,
  ].filter(Boolean);
  const details = [
    stats.ttft_ms !== undefined && `Первый токен через ${(stats.ttft_ms / 1000).toFixed(1)} с`,
    stats.queued_ms ? `в очереди ${(stats.queued_ms / 1000).toFixed(1)} с` : null,
    stats.total_ms !== undefined && `всего ${(stats.total_ms / 1000).toFixed(1)} с`,
    stats.input_tokens !== undefined && `на входе ${about}${stats.input_tokens} токенов`,
  ].filter(Boolean);
  return (
    <Tooltip label={details.join(", ")}>
      <span className="mt-1 inline-block cursor-default text-[11px] text-faint">{parts.join(", ")}</span>
    </Tooltip>
  );
}

function ApplyAll({ msg }: { msg: LiveMessage }) {
  const edits = React.useMemo(() => parseEdits(msg.content).filter((e) => e.complete), [msg.content]);
  const applied = useIde((s) => s.applied);
  const pending = edits.filter((e) => !applied[editKey(msg.id, e.path)]);
  if (msg.streaming || edits.length < 2 || pending.length === 0) return null;
  return (
    <button
      className="mt-1 text-xs text-accent hover:underline"
      onClick={async () => {
        await useIde.getState().startReview(pending[0], msg.id);
      }}
    >
      Просмотреть по очереди ({pending.length})
    </button>
  );
}

export function AIPanel() {
  const project = useIde((s) => s.project);
  const active = useIde((s) => s.active);
  const selection = useIde((s) => s.selection);
  const tree = useIde((s) => s.tree);
  const markers = useIde((s) => s.markers);
  const checkProblems = useIde((s) => s.checkProblems);
  const terminalLog = useIde((s) => s.terminalLog);
  const prefill = useIde((s) => s.aiPrefill);
  const review = useIde((s) => s.review);
  const { user, setUser } = useAuth();
  const { data: models, error: modelsError, reload: reloadModels } = useModels();

  const [model, setModel] = React.useState<string | null>(null);
  const [mode, setMode] = React.useState<AIMode>("chat");
  const [input, setInput] = React.useState("");
  const [messages, setMessages] = React.useState<LiveMessage[]>([]);
  const [sessionId, setSessionId] = React.useState<string | null>(null);
  const [sessions, setSessions] = React.useState<ChatSession[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [includeActive, setIncludeActive] = React.useState(true);
  const [includeTerminal, setIncludeTerminal] = React.useState(false);
  const [extraFiles, setExtraFiles] = React.useState<string[]>([]);
  const abortRef = React.useRef<AbortController | null>(null);
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLTextAreaElement>(null);
  const stick = React.useRef(true);

  const problems = React.useMemo(() => allProblems({ markers, checkProblems }), [markers, checkProblems]);

  React.useEffect(() => {
    if (!models || model) return;
    setModel(models.default);
  }, [models, model]);

  const loadSessions = React.useCallback(() => {
    if (project) api.chats(project.id).then(setSessions).catch(() => undefined);
  }, [project]);
  React.useEffect(loadSessions, [loadSessions]);

  React.useEffect(() => {
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = React.useCallback(
    async (textArg?: string, modeArg?: AIMode) => {
      const text = (textArg ?? input).trim();
      const st = useIde.getState();
      if (!text || !st.project || busy) return;
      if (!model) {
        toast.error("Выберите модель. Если список пуст, запустите LM Studio, Magnitude или Ollama либо задайте OPENROUTER_API_KEY на сервере.");
        return;
      }
      const m = modeArg ?? mode;
      await st.saveAll();
      const terminal = includeTerminal || m === "fix" ? st.terminalLog.slice(-8000) : "";
      const body: ChatRequest = {
        session_id: sessionId,
        message: text,
        model,
        mode: m,
        active_path: includeActive ? st.active : null,
        selection: includeActive && st.selection ? st.selection : null,
        context_paths: extraFiles,
        diagnostics: allProblems(st)
          .slice(0, 100)
          .map((p) => ({ path: p.path, line: p.line, message: p.message, severity: p.severity })),
        terminal_output: terminal || null,
      };
      const now = new Date().toISOString();
      const tempId = `live-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        { id: `u-${Date.now()}`, role: "user", content: text, model: null, meta: { mode: m }, created_at: now },
        { id: tempId, role: "assistant", content: "", model, meta: {}, created_at: now, streaming: true },
      ]);
      setInput("");
      setBusy(true);
      stick.current = true;
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      let finalId = tempId;
      try {
        await streamSSE(
          `/projects/${st.project.id}/ai/chat`,
          body,
          (event, data) => {
            if (event === "session") {
              setSessionId(String(data.session_id));
              const files = (data.context_files as string[]) ?? [];
              setMessages((prev) => prev.map((x) => (x.id === tempId ? { ...x, meta: { ...x.meta, context_files: files } } : x)));
            } else if (event === "delta") {
              setMessages((prev) => prev.map((x) => (x.id === tempId ? { ...x, content: x.content + String(data.text) } : x)));
            } else if (event === "thinking") {
              setMessages((prev) => prev.map((x) => (x.id === tempId ? { ...x, thinking: true } : x)));
            } else if (event === "notice") {
              setMessages((prev) =>
                prev.map((x) => (x.id === tempId ? { ...x, meta: { ...x.meta, notices: [...(x.meta.notices ?? []), String(data.text)] } } : x)),
              );
            } else if (event === "done" || event === "error") {
              finalId = String(data.message_id ?? tempId);
              setMessages((prev) =>
                prev.map((x) =>
                  x.id === tempId
                    ? { ...x, id: finalId, streaming: false, meta: { ...x.meta, error: event === "error" ? String(data.message) : null, stats: data.stats as AnswerStats | undefined } }
                    : x,
                ),
              );
            }
          },
          ctrl.signal,
        );
      } catch (e) {
        const aborted = ctrl.signal.aborted;
        setMessages((prev) =>
          prev.map((x) =>
            x.id === tempId
              ? { ...x, streaming: false, meta: { ...x.meta, error: aborted ? "Остановлено. Сгенерированная часть сохранена." : e instanceof ApiError ? e.message : "Ошибка сети" } }
              : x,
          ),
        );
      } finally {
        setMessages((prev) => prev.map((x) => (x.id === tempId ? { ...x, streaming: false } : x)));
        abortRef.current = null;
        setBusy(false);
        loadSessions();
      }
    },
    [input, busy, model, mode, sessionId, includeActive, includeTerminal, extraFiles, loadSessions],
  );

  // Editor actions (context menu, Ctrl+L, Problems → Fix) put text here.
  React.useEffect(() => {
    if (!prefill) return;
    const m = prefill.mode as AIMode;
    setMode(m);
    setIncludeActive(true);
    if (m === "generate") {
      setInput(prefill.text);
      requestAnimationFrame(() => {
        const el = inputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
      });
    } else {
      void send(prefill.text, m);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefill?.nonce]);

  async function openSession(id: string) {
    if (!project) return;
    abortRef.current?.abort();
    setSessionId(id);
    setMessages(await api.chatMessages(project.id, id));
  }

  function newChat() {
    abortRef.current?.abort();
    setSessionId(null);
    setMessages([]);
    inputRef.current?.focus();
  }

  async function deleteSession(id: string) {
    if (!project) return;
    await api.deleteChat(project.id, id);
    if (id === sessionId) newChat();
    loadSessions();
  }

  function chooseModel(id: string) {
    setModel(id);
    api.updateMe({ default_model: id }).then(setUser).catch(() => undefined);
  }

  const noModels = models && !models.models.some((m) => m.available);
  const fileOptions = tree.filter((f) => !f.is_dir && f.path !== active && !extraFiles.includes(f.path));

  return (
    <div className="flex h-full flex-col bg-panel">
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border px-2">
        <span className="pl-1 text-xs font-medium text-muted">Ассистент</span>
        <div className="flex items-center">
          <DropdownMenu onOpenChange={(o) => o && loadSessions()}>
            <Tooltip label="История чатов">
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="История чатов">
                  <History />
                </Button>
              </DropdownMenuTrigger>
            </Tooltip>
            <DropdownMenuContent align="end" className="max-h-96 w-72 overflow-y-auto">
              <DropdownMenuLabel>Чаты проекта</DropdownMenuLabel>
              {sessions.length === 0 && <p className="px-2 py-1.5 text-xs text-faint">Пока нет сохранённых чатов</p>}
              {sessions.map((s) => (
                <DropdownMenuItem key={s.id} onSelect={() => void openSession(s.id)} className={cn(s.id === sessionId && "bg-panel-2")}>
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{s.title}</div>
                    <div className="text-[11px] text-faint">{formatRelative(s.updated_at)}</div>
                  </div>
                  <span
                    role="button"
                    tabIndex={-1}
                    aria-label="Удалить чат"
                    onClick={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      void deleteSession(s.id);
                    }}
                    className="rounded p-1 hover:bg-panel hover:text-del"
                  >
                    <Trash2 />
                  </span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={newChat}>
                <MessageSquarePlus /> Новый чат
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Tooltip label="Новый чат">
            <Button variant="ghost" size="icon-sm" aria-label="Новый чат" onClick={newChat}>
              <MessageSquarePlus />
            </Button>
          </Tooltip>
          <Tooltip label="Скрыть панель">
            <Button variant="ghost" size="icon-sm" aria-label="Скрыть ассистента" onClick={() => useIde.getState().togglePanel("ai", false)}>
              <X />
            </Button>
          </Tooltip>
        </div>
      </div>

      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
        className="min-h-0 flex-1 overflow-y-auto px-3 py-3"
      >
        {messages.length === 0 && (
          <div className="mt-6 space-y-4 text-muted">
            <p className="text-[13px] text-fg">Чем помочь с «{project?.name}»?</p>
            <p className="text-xs leading-relaxed">
              Ассистент видит дерево файлов, открытый файл, выделение и ошибки. Правки он предлагает целыми файлами: вы смотрите разницу и сами решаете, применять ли.
            </p>
            {noModels && (
              <div className="rounded-lg border border-border bg-panel-2 p-3 text-xs leading-relaxed">
                <b className="font-medium text-fg">Нет доступных моделей.</b> Запустите на этом компьютере LM Studio, Magnitude или Ollama либо
                добавьте OPENROUTER_API_KEY в .env сервера. Редактор, терминал и GitHub работают и без ассистента.
              </div>
            )}
            {modelsError && <p className="text-xs text-del">{modelsError}</p>}
            <div className="grid gap-1.5">
              {[
                ["explain", "Объясни, как устроен этот проект"],
                ["generate", "Добавь обработку ошибок в открытый файл"],
                ["tests", "Напиши тесты для открытого файла"],
              ].map(([m, text]) => (
                <button
                  key={text}
                  disabled={!model}
                  onClick={() => void send(text, m as AIMode)}
                  className="rounded-md border border-border px-2.5 py-1.5 text-left text-xs hover:border-border-strong hover:text-fg disabled:opacity-50"
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        )}
        <AnimatePresence initial={false}>
          {messages.map((msg) => (
            <motion.div key={msg.id} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }} className="mb-4">
              {msg.role === "user" ? (
                <div className="ml-6 rounded-lg bg-panel-2 px-3 py-2 text-[13px] whitespace-pre-wrap">
                  {msg.meta?.mode && msg.meta.mode !== "chat" && (
                    <span className="mb-0.5 block text-[11px] text-accent">{MODES.find((x) => x.id === msg.meta.mode)?.label}</span>
                  )}
                  {msg.content}
                </div>
              ) : (
                <div>
                  <div className="mb-1 flex items-center gap-1.5 text-[11px] text-faint">
                    <span className="size-1.5 rounded-full bg-accent" />
                    {msg.model?.split(":").slice(1).join(":") ?? "ассистент"}
                    {msg.meta?.context_files && msg.meta.context_files.length > 0 && (
                      <Tooltip label={msg.meta.context_files.join(", ")}>
                        <span className="cursor-default">, контекст: файлов {msg.meta.context_files.length}</span>
                      </Tooltip>
                    )}
                  </div>
                  <AssistantBody msg={msg} />
                  <Figures stats={msg.meta?.stats} />
                  <ApplyAll msg={msg} />
                </div>
              )}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>

      {review && (
        <div className="border-t border-border bg-accent-soft px-3 py-1.5 text-xs text-muted">
          Открыта разница для {review.edit.path}. Примените или отклоните её над редактором.
        </div>
      )}

      <div className="shrink-0 border-t border-border p-2">
        <div className="mb-1.5 flex flex-wrap gap-1">
          {MODES.map((m) => (
            <Tooltip key={m.id} label={m.hint} side="top">
              <button
                onClick={() => setMode(m.id)}
                aria-pressed={mode === m.id}
                className={cn(
                  "rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                  mode === m.id ? "border-accent bg-accent-soft text-fg" : "border-border text-muted hover:text-fg",
                )}
              >
                {m.label}
              </button>
            </Tooltip>
          ))}
        </div>
        <div className="rounded-lg border border-border bg-bg focus-within:border-accent">
          <div className="flex flex-wrap items-center gap-1 px-2 pt-1.5">
            {active && (
              <button
                onClick={() => setIncludeActive((v) => !v)}
                className={cn(
                  "flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]",
                  includeActive ? "border-border bg-panel-2 text-fg" : "border-dashed border-border text-faint line-through",
                )}
                title="Открытый файл в контексте"
              >
                <FileCode2 className="size-3" />
                {basename(active)}
                {includeActive && selection && <span className="text-accent">, выделение</span>}
              </button>
            )}
            {extraFiles.map((p) => (
              <span key={p} className="flex items-center gap-1 rounded border border-border bg-panel-2 px-1.5 py-0.5 text-[11px]">
                {basename(p)}
                <button aria-label={`Убрать ${p}`} onClick={() => setExtraFiles((x) => x.filter((y) => y !== p))}>
                  <X className="size-3 text-muted hover:text-fg" />
                </button>
              </span>
            ))}
            {problems.length > 0 && (
              <span className="rounded border border-border px-1.5 py-0.5 text-[11px] text-del" title="Ошибки редактора и проверки уходят в контекст">
                ошибок: {problems.length}
              </span>
            )}
            {terminalLog && (
              <button
                onClick={() => setIncludeTerminal((v) => !v)}
                className={cn(
                  "flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]",
                  includeTerminal || mode === "fix" ? "border-border bg-panel-2 text-fg" : "border-dashed border-border text-faint",
                )}
                title="Вывод терминала в контексте"
              >
                <SquareTerminal className="size-3" /> терминал
              </button>
            )}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button className="flex items-center gap-1 rounded px-1 py-0.5 text-[11px] text-muted hover:text-fg" aria-label="Добавить файл в контекст">
                  <Paperclip className="size-3" /> файл
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="max-h-72 w-64 overflow-y-auto">
                {fileOptions.length === 0 && <p className="px-2 py-1 text-xs text-faint">Нет других файлов</p>}
                {fileOptions.slice(0, 200).map((f) => (
                  <DropdownMenuItem key={f.path} onSelect={() => setExtraFiles((x) => [...x, f.path])}>
                    <span className="truncate">{f.path}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            rows={3}
            placeholder={MODES.find((m) => m.id === mode)?.hint + ". Enter отправляет, Shift+Enter переносит строку"}
            className="block max-h-48 w-full resize-none bg-transparent px-2.5 py-1.5 text-[13px] outline-none placeholder:text-faint"
            aria-label="Сообщение ассистенту"
          />
          <div className="flex items-center justify-between px-1.5 pb-1.5">
            <ModelPicker value={model} onChange={chooseModel} models={models} reload={reloadModels} />
            {busy ? (
              <Button size="icon" variant="secondary" aria-label="Остановить генерацию" onClick={() => abortRef.current?.abort()}>
                <Square className="size-3 fill-current" />
              </Button>
            ) : (
              <Button size="icon" aria-label="Отправить" disabled={!input.trim() || !model} onClick={() => void send()}>
                <ArrowUp />
              </Button>
            )}
          </div>
        </div>
        {user && !user.settings.autosave && <p className="mt-1 text-[10px] text-faint">Перед отправкой открытые файлы сохраняются.</p>}
      </div>
    </div>
  );
}
