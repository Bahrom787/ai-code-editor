"use client";

import { ThemeProvider, useTheme } from "next-themes";
import { useRouter } from "next/navigation";
import * as React from "react";
import { Toaster } from "sonner";

import { TooltipProvider } from "@/components/ui/menu";
import { api, ApiError } from "@/lib/api";
import type { User } from "@/lib/types";

type AuthState = {
  user: User | null;
  loading: boolean;
  setUser: (u: User | null) => void;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
};

const AuthContext = React.createContext<AuthState | null>(null);

export function useAuth() {
  const ctx = React.useContext(AuthContext);
  if (!ctx) throw new Error("useAuth outside provider");
  return ctx;
}

/** Redirects to /login when there is no session. */
export function useRequireUser() {
  const auth = useAuth();
  const router = useRouter();
  React.useEffect(() => {
    if (!auth.loading && !auth.user) router.replace("/login");
  }, [auth.loading, auth.user, router]);
  return auth;
}

function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = React.useState<User | null>(null);
  const [loading, setLoading] = React.useState(true);
  const { setTheme } = useTheme();

  const refresh = React.useCallback(async () => {
    try {
      const me = await api.me();
      setUser(me);
      if (me.settings.theme) setTheme(me.settings.theme);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 401)) console.error(e);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [setTheme]);

  React.useEffect(() => {
    // Loads the session once on mount; state is set after the request resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  const logout = React.useCallback(async () => {
    await api.logout().catch(() => undefined);
    setUser(null);
    window.location.href = "/login";
  }, []);

  const value = React.useMemo(() => ({ user, loading, setUser, refresh, logout }), [user, loading, refresh, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

function ThemedToaster() {
  const { resolvedTheme } = useTheme();
  return (
    <Toaster
      theme={resolvedTheme === "light" ? "light" : "dark"}
      position="bottom-right"
      toastOptions={{ style: { fontFamily: "var(--font-sans)", fontSize: 13 } }}
    />
  );
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="dark" enableSystem disableTransitionOnChange>
      <TooltipProvider>
        <AuthProvider>{children}</AuthProvider>
        <ThemedToaster />
      </TooltipProvider>
    </ThemeProvider>
  );
}
