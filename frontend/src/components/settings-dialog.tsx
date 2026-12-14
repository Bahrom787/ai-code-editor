"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { Github } from "@/components/logo";
import { useTheme } from "next-themes";
import * as React from "react";
import { toast } from "sonner";

import { useAuth } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Input, Label, NativeSelect } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api";
import type { GitHubStatus, ModelsResponse } from "@/lib/types";
import { cn } from "@/lib/utils";

export function useGitHubStatus(open = true) {
  const [status, setStatus] = React.useState<GitHubStatus | null>(null);
  const reload = React.useCallback(() => {
    api.githubStatus().then(setStatus).catch(() => setStatus(null));
  }, []);
  React.useEffect(() => {
    if (open) reload();
  }, [open, reload]);
  return { status, reload };
}

export function GitHubConnect({ onChange }: { onChange?: () => void }) {
  const { status, reload } = useGitHubStatus();
  const [token, setToken] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  async function save() {
    setBusy(true);
    try {
      const s = await api.githubToken(token);
      toast.success(`GitHub подключён как ${s.login}`);
      setToken("");
      reload();
      onChange?.();
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Не удалось подключить GitHub");
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    await api.githubDisconnect();
    toast.success("GitHub отключён");
    reload();
    onChange?.();
  }

  if (!status) return <p className="text-xs text-muted">Загрузка…</p>;
  if (status.connected) {
    return (
      <div className="flex items-center justify-between rounded-lg border border-border bg-panel px-3 py-2">
        <span className="flex items-center gap-2">
          <Github className="size-4" /> Подключён как <b className="font-medium">{status.login}</b>
        </span>
        <Button variant="ghost" size="sm" onClick={disconnect}>
          Отключить
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {status.oauth_available && (
        <Button variant="secondary" className="w-full" asChild>
          {/* A full page navigation is required: this is a server redirect to GitHub, not a Next.js page. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a href="/api/github/oauth/start">
            <Github /> Войти через GitHub
          </a>
        </Button>
      )}
      <div className="space-y-1.5">
        <Label htmlFor="gh-token">Персональный токен доступа</Label>
        <div className="flex gap-2">
          <Input
            id="gh-token"
            type="password"
            placeholder="ghp_… или github_pat_…"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            autoComplete="off"
          />
          <Button onClick={save} disabled={busy || token.length < 10}>
            Подключить
          </Button>
        </div>
        <p className="text-xs text-faint">
          Нужны права на чтение и запись содержимого репозиториев. Токен хранится на сервере в зашифрованном виде и в браузер не возвращается.
        </p>
      </div>
    </div>
  );
}

const THEMES = [
  { id: "light", label: "Светлая", icon: Sun },
  { id: "dark", label: "Тёмная", icon: Moon },
  { id: "system", label: "Как в системе", icon: Monitor },
] as const;

export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (v: boolean) => void }) {
  const { user, setUser } = useAuth();
  const { theme, setTheme } = useTheme();
  const [models, setModels] = React.useState<ModelsResponse | null>(null);

  React.useEffect(() => {
    if (open) api.models().then(setModels).catch(() => setModels(null));
  }, [open]);

  async function update(patch: Parameters<typeof api.updateMe>[0]) {
    try {
      setUser(await api.updateMe(patch));
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Не удалось сохранить");
    }
  }

  if (!user) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Настройки" className="w-[min(92vw,520px)]">
        <div className="space-y-5">
          <div className="space-y-1.5">
            <Label>Тема</Label>
            <div className="grid grid-cols-3 gap-2">
              {THEMES.map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  onClick={() => {
                    setTheme(id);
                    void update({ theme: id });
                  }}
                  className={cn(
                    "flex items-center justify-center gap-2 rounded-md border px-2 py-2 text-xs transition-colors",
                    theme === id ? "border-accent bg-accent-soft text-fg" : "border-border text-muted hover:text-fg",
                  )}
                >
                  <Icon className="size-3.5" /> {label}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="font-size">Размер шрифта в редакторе</Label>
              <NativeSelect
                id="font-size"
                className="w-full"
                value={user.settings.font_size ?? 14}
                onChange={(e) => update({ font_size: Number(e.target.value) })}
              >
                {[12, 13, 14, 15, 16, 18, 20].map((s) => (
                  <option key={s} value={s}>
                    {s} px
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="autosave">Автосохранение</Label>
              <NativeSelect
                id="autosave"
                className="w-full"
                value={user.settings.autosave === false ? "off" : "on"}
                onChange={(e) => update({ autosave: e.target.value === "on" })}
              >
                <option value="on">Включено</option>
                <option value="off">Выключено (Ctrl+S)</option>
              </NativeSelect>
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="model">Модель по умолчанию</Label>
            <NativeSelect
              id="model"
              className="w-full"
              value={user.settings.default_model ?? models?.default ?? ""}
              onChange={(e) => update({ default_model: e.target.value })}
            >
              {!models && <option>Загрузка…</option>}
              {models?.models.map((m) => (
                <option key={m.id} value={m.id} disabled={!m.available}>
                  {m.provider === "ollama" ? "Ollama · " : "OpenRouter · "}
                  {m.name}
                  {m.available ? "" : " (не настроено)"}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label>GitHub</Label>
            <GitHubConnect />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
