"use client";

import { SlidersHorizontal, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "./button";
import { Sheet } from "./sheet";

const QUERY = "(min-width: 1024px)";
/**
 * True from 1024px, where the desktop layout has room for a row of filters. Read synchronously on the first render
 * (these pages render in the browser only, under the shell's Suspense boundary), so a phone never paints the desktop
 * row first and then swaps it: that swap was a measurable layout shift.
 */
export function useDesktop(): boolean {
  const [desktop, setDesktop] = useState(() => (typeof window === "undefined" ? true : window.matchMedia(QUERY).matches));
  useEffect(() => {
    const mq = window.matchMedia(QUERY);
    const on = () => setDesktop(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return desktop;
}

export type ActiveFilter = { key: string; label: string; onRemove: () => void };

/**
 * Filters on a phone (Project Pocket): one "Filters" button with a count, the filters themselves in a bottom
 * sheet with Reset and Apply, and each active filter as a removable label under the button. From 1024px the
 * children are rendered in place, unchanged. The controls keep filtering as they change; Apply closes the sheet.
 * A page keeps its search field (and at most one switch) outside this component so they stay on the page.
 */
export function FilterSheet({ children, active, onReset, className }: { children: ReactNode; active: ActiveFilter[]; onReset: () => void; className?: string }) {
  const desktop = useDesktop();
  const [open, setOpen] = useState(false);
  if (desktop) return <>{children}</>;
  return (
    <div className={className} data-testid="filter-bar">
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => setOpen(true)} aria-haspopup="dialog" aria-expanded={open} data-testid="filter-open">
          <SlidersHorizontal className="h-4 w-4" aria-hidden />
          Filters
          {active.length > 0 && (
            <span className="num font-bold" data-testid="filter-count">
              {active.length}
            </span>
          )}
        </Button>
        {active.map((f) => (
          <button key={f.key} type="button" onClick={f.onRemove} aria-label={`Remove filter: ${f.label}`} className="inline-flex min-h-[44px] max-w-full items-center gap-1.5 rounded border border-line-strong bg-bg2 pl-3 pr-2 text-sm font-semibold text-ink" data-testid="filter-chip">
            <span className="truncate">{f.label}</span>
            <X className="h-4 w-4 shrink-0" aria-hidden />
          </button>
        ))}
      </div>
      <Sheet open={open} onClose={() => setOpen(false)} title="Filters" testId="filter-sheet">
        <div className="grid grid-cols-2 gap-3">{children}</div>
        <div className="sticky bottom-0 -mx-4 -mb-4 mt-5 flex gap-3 border-t border-line bg-bg2 px-4 py-3">
          <Button onClick={onReset} disabled={active.length === 0} data-testid="filter-reset">
            Reset
          </Button>
          <Button variant="primary" className="flex-1" onClick={() => setOpen(false)} data-testid="filter-apply">
            Apply
          </Button>
        </div>
      </Sheet>
    </div>
  );
}
