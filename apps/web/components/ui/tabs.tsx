"use client";

import { useRef, type KeyboardEvent } from "react";
import { cn } from "@/lib/cn";

export type TabItem = { id: string; label: string; count?: number | null; disabled?: boolean; hint?: string };

/** Ids that tie a tab to the panel it controls when `idBase` is given. */
export const tabId = (base: string, id: string) => `${base}-tab-${id}`;
export const panelId = (base: string) => `${base}-panel`;

/**
 * Tab list on a hairline: the selected tab is ink with a 3px underline. Arrow keys, Home and End move
 * between tabs and only the selected tab is in the Tab order. `scroll` keeps it on one line and lets the
 * row scroll sideways inside itself (the page never scrolls sideways). With `idBase`, every tab names
 * the one panel it controls (`aria-controls`), and that panel is labelled by the selected tab. A
 * `disabled` tab stays visible (with `aria-disabled`) and is skipped by the arrow keys.
 */
export function Tabs({
  items,
  value,
  onChange,
  label,
  scroll = false,
  size = "md",
  idBase,
  className,
  tight = false,
}: {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  label: string;
  scroll?: boolean;
  size?: "sm" | "md";
  idBase?: string;
  className?: string;
  /** 20px between tabs instead of 24px, for long rows */
  tight?: boolean;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const enabled = items.filter((t) => !t.disabled);
    const i = enabled.findIndex((t) => t.id === value);
    const next = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? enabled.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const t = enabled[(next + enabled.length) % enabled.length];
    if (!t) return;
    onChange(t.id);
    requestAnimationFrame(() => ref.current?.querySelector<HTMLButtonElement>(`[data-tab="${CSS.escape(t.id)}"]`)?.focus());
  };
  return (
    <div ref={ref} role="tablist" aria-label={label} onKeyDown={onKey} className={cn("flex border-b border-line", tight ? "gap-x-5" : "gap-x-6", scroll ? "no-scrollbar tab-fade overflow-x-auto" : "flex-wrap", className)}>
      {items.map((t) => {
        const active = t.id === value;
        return (
          <button
            key={t.id}
            role="tab"
            type="button"
            id={idBase ? tabId(idBase, t.id) : undefined}
            aria-controls={idBase ? panelId(idBase) : undefined}
            aria-selected={active}
            aria-disabled={t.disabled || undefined}
            tabIndex={active ? 0 : -1}
            data-tab={t.id}
            onClick={() => !t.disabled && onChange(t.id)}
            className={cn(
              "relative -mb-px inline-flex min-h-[44px] shrink-0 items-center gap-1.5 whitespace-nowrap border-b-[3px] pt-[3px] transition-colors max-lg:min-w-[44px] max-lg:justify-center",
              size === "sm" ? "text-sm lg:min-h-[40px]" : "text-base",
              active ? "border-ink font-bold text-ink" : t.disabled ? "cursor-not-allowed border-transparent font-medium text-faint" : "border-transparent font-medium text-muted hover:text-ink",
            )}
          >
            <span>{t.label}</span>
            {t.hint && <span className="sr-only">{t.hint}</span>}
            {t.count !== undefined && <span className={cn("num text-xs font-normal", active ? "text-ink" : "text-faint")}>{t.count === null ? "—" : t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
