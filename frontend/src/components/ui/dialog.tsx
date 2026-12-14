"use client";

import { X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import * as React from "react";

import { cn } from "@/lib/utils";

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

export function DialogContent({
  className,
  children,
  title,
  description,
  ...props
}: React.ComponentProps<typeof D.Content> & { title: string; description?: string }) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px] data-[state=open]:animate-in data-[state=open]:fade-in" />
      <D.Content
        className={cn(
          "fixed left-1/2 top-[14vh] z-50 w-[min(92vw,480px)] -translate-x-1/2 rounded-xl border border-border bg-elevated p-5 shadow-pop focus:outline-none",
          className,
        )}
        {...props}
      >
        <div className="mb-4 pr-6">
          <D.Title className="text-[15px] font-semibold">{title}</D.Title>
          {description ? <D.Description className="mt-1 text-xs text-muted">{description}</D.Description> : <D.Description className="sr-only">{title}</D.Description>}
        </div>
        {children}
        <D.Close className="absolute right-3 top-3 rounded p-1 text-muted hover:bg-panel-2 hover:text-fg" aria-label="Закрыть">
          <X className="size-4" />
        </D.Close>
      </D.Content>
    </D.Portal>
  );
}
