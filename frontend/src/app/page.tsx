"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { useAuth } from "@/components/providers";
import { Logo } from "@/components/logo";

export default function Home() {
  const { user, loading } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (!loading) router.replace(user ? "/projects" : "/login");
  }, [user, loading, router]);
  return (
    <main className="grid h-full place-items-center">
      <Logo className="size-8 animate-pulse text-accent" />
    </main>
  );
}
