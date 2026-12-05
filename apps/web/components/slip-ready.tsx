"use client";

import { cn } from "@/lib/cn";
import type { Selection } from "@/lib/types";

// The owner's slip-size floors (risk policy 1.5): 3–4 leg slips want every leg at 80% or more (78–79% only when
// clearly backed); 6 leg slips want 90% or more. The API decides each pick's tiers (`slip_tiers`) and filters with
// `slip_ready=3|6`; this file only shows them. A tier is a fact about the model estimate, never advice.

export type SlipReady = "" | "3" | "6";
const OPTIONS: [SlipReady, string][] = [
  ["", "All"],
  ["3", "3–4 legs: 80%+"],
  ["6", "6 legs: 90%+"],
];

export const slipReadyParam = (v: SlipReady): 3 | 6 | undefined => (v === "3" ? 3 : v === "6" ? 6 : undefined);

export function SlipReadyFilter({ value, onChange }: { value: SlipReady; onChange: (v: SlipReady) => void }) {
  return (
    <fieldset data-testid="slip-ready-filter">
      <legend className="mb-1 text-xs font-semibold text-muted">Slip-ready</legend>
      <div className="flex max-w-full flex-wrap overflow-hidden rounded border border-line-strong sm:inline-flex sm:flex-nowrap">
        {OPTIONS.map(([id, label], i) => (
          <label key={id || "all"} className={cn("relative inline-flex min-h-[44px] flex-1 cursor-pointer items-center justify-center whitespace-nowrap px-3 text-sm sm:flex-none md:min-h-[36px] has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-4 has-[:focus-visible]:outline-ink", i > 0 && "border-l border-line-strong", value === id ? "bg-ink font-semibold text-bg2" : "bg-bg2 text-ink hover:bg-raised")}>
            <input type="radio" name="slip-ready" value={id} checked={value === id} onChange={() => onChange(id)} className="sr-only" data-testid={`slip-ready-${id || "all"}`} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The highest floor a pick reaches, as a short word; nothing when it reaches none (or the API sent no tiers). */
export function TierMark({ s, className }: { s: Pick<Selection, "slip_tiers" | "prob">; className?: string }) {
  const t = s.slip_tiers;
  if (!t || (!t.legs_6 && !t.legs_3_4)) return null;
  const text = t.legs_6 ? "Fits 6-leg floor (90%+)" : s.prob !== null && s.prob < 0.8 ? "Fits 3–4 leg floor (78–79%, backed)" : "Fits 3–4 leg floor (80%+)";
  return (
    <span className={cn("inline-block text-xs font-bold text-ink", className)} data-testid="tier-mark" data-tier={t.legs_6 ? "6" : "3"}>
      {text}
    </span>
  );
}

export const SLIP_READY_EMPTY: Record<Exclude<SlipReady, "">, string> = {
  "3": "No pick on this slate reaches the 3–4 leg floor (80%, or 78–79% clearly backed).",
  "6": "No pick on this slate reaches the 6-leg floor (90%).",
};
