"use client";

import { LogOut, Moon, Settings, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import * as React from "react";

import { useAuth } from "@/components/providers";
import { SettingsDialog } from "@/components/settings-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Tooltip,
} from "@/components/ui/menu";
import { api } from "@/lib/api";

export function ThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const { setUser } = useAuth();
  const next = resolvedTheme === "dark" ? "light" : "dark";
  return (
    <Tooltip label={next === "light" ? "Светлая тема" : "Тёмная тема"}>
      <button
        aria-label="Переключить тему"
        onClick={() => {
          setTheme(next);
          api.updateMe({ theme: next }).then(setUser).catch(() => undefined);
        }}
        className="grid size-7 place-items-center rounded-md text-muted hover:bg-panel-2 hover:text-fg"
      >
        {resolvedTheme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
      </button>
    </Tooltip>
  );
}

export function UserMenu() {
  const { user, logout } = useAuth();
  const [settings, setSettings] = React.useState(false);
  if (!user) return null;
  const initials = (user.name || user.email).slice(0, 1).toUpperCase();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            aria-label="Меню пользователя"
            className="grid size-7 place-items-center rounded-full bg-accent-soft text-xs font-semibold text-accent hover:ring-2 hover:ring-border-strong"
          >
            {initials}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuLabel>
            <div className="font-medium text-fg">{user.name}</div>
            <div>{user.email}</div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setSettings(true)}>
            <Settings /> Настройки
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void logout()}>
            <LogOut /> Выйти
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <SettingsDialog open={settings} onOpenChange={setSettings} />
    </>
  );
}
