"use client";

import { motion } from "motion/react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";

import { Logo } from "@/components/logo";
import { useAuth } from "@/components/providers";
import { Button } from "@/components/ui/button";
import { Input, Label } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api";

const PREVIEW: { kind: " " | "-" | "+"; text: string }[] = [
  { kind: " ", text: "def total(items):" },
  { kind: "-", text: "    s = 0" },
  { kind: "-", text: "    for i in items:" },
  { kind: "-", text: "        s = s + i['price'] * i['qty']" },
  { kind: "-", text: "    return s" },
  { kind: "+", text: "    return sum(i[\"price\"] * i[\"qty\"] for i in items)" },
];

function DiffPreview() {
  return (
    <div className="w-full max-w-md overflow-hidden rounded-xl border border-border bg-panel font-mono text-[12px] shadow-pop">
      <div className="flex items-center justify-between border-b border-border px-3 py-2 text-[11px] text-muted">
        <span>cart.py</span>
        <span>
          <span className="text-add">+1</span> <span className="text-del">−4</span>
        </span>
      </div>
      <div className="py-2">
        {PREVIEW.map((l, i) => (
          <motion.div
            key={i}
            initial={{ opacity: 0, x: l.kind === "+" ? 6 : 0 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.25 + i * 0.07, duration: 0.25 }}
            className={
              l.kind === "+" ? "bg-add-soft text-add" : l.kind === "-" ? "bg-del-soft text-del" : "text-fg"
            }
          >
            <span className="inline-block w-6 select-none text-center opacity-60">{l.kind === " " ? "" : l.kind}</span>
            <span className="whitespace-pre">{l.text}</span>
          </motion.div>
        ))}
      </div>
      <div className="flex items-center gap-2 border-t border-border px-3 py-2 font-sans text-xs text-muted">
        <span className="size-1.5 rounded-full bg-accent" />
        Ассистент предлагает правку. Вы смотрите разницу и решаете, применять ли её.
      </div>
    </div>
  );
}

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const { user, loading, setUser } = useAuth();
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [name, setName] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!loading && user) router.replace("/projects");
  }, [loading, user, router]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const u = mode === "login" ? await api.login(email, password) : await api.register(email, password, name);
      setUser(u);
      router.replace("/projects");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Сервер недоступен");
    } finally {
      setBusy(false);
    }
  }

  const isLogin = mode === "login";
  return (
    <main className="grid min-h-full lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <section className="flex flex-col justify-center px-6 py-12 sm:px-16">
        <div className="mx-auto w-full max-w-sm">
          <div className="mb-10 flex items-center gap-2 text-[15px] font-semibold">
            <Logo className="text-accent" />
            AI Code Editor
          </div>
          <h1 className="text-2xl font-semibold tracking-tight">{isLogin ? "Вход" : "Создайте аккаунт"}</h1>
          <p className="mt-1.5 text-muted">
            {isLogin ? "Ваши проекты и чаты с ассистентом ждут здесь." : "Проекты хранятся на сервере, ключи ИИ тоже."}
          </p>
          <form onSubmit={submit} className="mt-8 space-y-4">
            {!isLogin && (
              <div className="space-y-1.5">
                <Label htmlFor="name">Имя</Label>
                <Input id="name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" className="h-9" />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="email">Почта</Label>
              <Input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" className="h-9" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">Пароль</Label>
              <Input
                id="password"
                type="password"
                required
                minLength={isLogin ? undefined : 8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={isLogin ? "current-password" : "new-password"}
                className="h-9"
              />
              {!isLogin && <p className="text-xs text-faint">Не короче 8 символов.</p>}
            </div>
            {error && (
              <p role="alert" className="rounded-md bg-del-soft px-3 py-2 text-xs text-del">
                {error}
              </p>
            )}
            <Button type="submit" size="lg" className="w-full" disabled={busy}>
              {busy ? "Подождите…" : isLogin ? "Войти" : "Создать аккаунт"}
            </Button>
          </form>
          <p className="mt-6 text-muted">
            {isLogin ? "Нет аккаунта? " : "Уже есть аккаунт? "}
            <Link href={isLogin ? "/register" : "/login"} className="text-accent hover:underline">
              {isLogin ? "Зарегистрируйтесь" : "Войдите"}
            </Link>
          </p>
        </div>
      </section>
      <section className="hidden items-center justify-center border-l border-border bg-panel-2 px-12 lg:flex">
        <DiffPreview />
      </section>
    </main>
  );
}
