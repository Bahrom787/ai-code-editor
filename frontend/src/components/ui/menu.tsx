"use client";

import { ContextMenu as CM, DropdownMenu as DM, Tooltip as TT } from "radix-ui";
import * as React from "react";

import { cn } from "@/lib/utils";

const content =
  "z-50 min-w-44 overflow-hidden rounded-lg border border-border bg-elevated p-1 text-[13px] text-fg shadow-pop";
const item =
  "relative flex cursor-default select-none items-center gap-2 rounded-md px-2 py-1.5 outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-panel-2 [&_svg]:size-3.5 [&_svg]:text-muted";

export const DropdownMenu = DM.Root;
export const DropdownMenuTrigger = DM.Trigger;
export function DropdownMenuContent({ className, sideOffset = 6, ...props }: React.ComponentProps<typeof DM.Content>) {
  return (
    <DM.Portal>
      <DM.Content sideOffset={sideOffset} className={cn(content, className)} {...props} />
    </DM.Portal>
  );
}
export function DropdownMenuItem({ className, danger, ...props }: React.ComponentProps<typeof DM.Item> & { danger?: boolean }) {
  return <DM.Item className={cn(item, danger && "text-del [&_svg]:text-del", className)} {...props} />;
}
export function DropdownMenuSeparator() {
  return <DM.Separator className="my-1 h-px bg-border" />;
}
export function DropdownMenuLabel({ className, ...props }: React.ComponentProps<typeof DM.Label>) {
  return <DM.Label className={cn("px-2 py-1 text-xs text-muted", className)} {...props} />;
}

export const ContextMenu = CM.Root;
export const ContextMenuTrigger = CM.Trigger;
export function ContextMenuContent({ className, ...props }: React.ComponentProps<typeof CM.Content>) {
  return (
    <CM.Portal>
      <CM.Content className={cn(content, className)} {...props} />
    </CM.Portal>
  );
}
export function ContextMenuItem({ className, danger, ...props }: React.ComponentProps<typeof CM.Item> & { danger?: boolean }) {
  return <CM.Item className={cn(item, danger && "text-del [&_svg]:text-del", className)} {...props} />;
}
export function ContextMenuSeparator() {
  return <CM.Separator className="my-1 h-px bg-border" />;
}

export function Tooltip({ label, children, side = "bottom" }: { label: React.ReactNode; children: React.ReactNode; side?: "top" | "bottom" | "left" | "right" }) {
  return (
    <TT.Root delayDuration={350}>
      <TT.Trigger asChild>{children}</TT.Trigger>
      <TT.Portal>
        <TT.Content side={side} sideOffset={6} className="z-50 rounded-md border border-border bg-elevated px-2 py-1 text-xs text-fg shadow-pop">
          {label}
        </TT.Content>
      </TT.Portal>
    </TT.Root>
  );
}
export const TooltipProvider = TT.Provider;
