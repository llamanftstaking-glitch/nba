"use client";

import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { PickTile } from "@/components/pick-tile";
import { ProbScaleKey } from "@/components/prob";
import { SLIP_READY_EMPTY, slipReadyParam, type SlipReady } from "@/components/slip-ready";
import { EmptyState, QueryView } from "@/components/ui/states";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { fmtPct } from "@/lib/format";

/**
 * Top picks one prop type at a time (points, rebounds, threes, steals…), so a parlay can be built from the best line
 * in each stat. Same eligibility and order as the top-picks list; not capped at five per game.
 */
export function StatBoards({ date, slipReady = "" }: { date: string | undefined; slipReady?: SlipReady }) {
  const q = useQuery({ queryKey: ["picks-by-stat", date ?? "today", slipReady], queryFn: () => api.picksByStat({ date, per_stat: 15, slip_ready: slipReadyParam(slipReady) }), placeholderData: (prev) => prev });
  const [market, setMarket] = useState<string | null>(null);
  const boards = q.data?.boards ?? [];
  const firstWithPicks = boards.find((b) => b.total > 0)?.market ?? boards[0]?.market ?? null;
  useEffect(() => {
    if (market === null && firstWithPicks) setMarket(firstWithPicks);
  }, [market, firstWithPicks]);
  // a filter can empty the chosen stat; move to the first stat that still has picks
  const chosenTotal = boards.find((b) => b.market === market)?.total ?? 0;
  useEffect(() => {
    if (market !== null && chosenTotal === 0 && firstWithPicks) setMarket(firstWithPicks);
  }, [market, chosenTotal, firstWithPicks]);
  const board = boards.find((b) => b.market === market) ?? null;
  return (
    <QueryView query={q} rows={6}>
      {(d) =>
        !d.edition ? (
          <EmptyState title="No research edition has been published for this date.">Picks by stat appear after the first edition of the day.</EmptyState>
        ) : (
          <div className="space-y-5" data-testid="stat-boards">
            <div role="tablist" aria-label="Stat" className="flex flex-wrap gap-2">
              {d.boards.map((b) => (
                <button
                  key={b.market}
                  type="button"
                  role="tab"
                  aria-selected={b.market === market}
                  onClick={() => setMarket(b.market)}
                  disabled={b.total === 0}
                  className={cn(
                    "inline-flex min-h-[40px] items-center gap-2 rounded px-3 text-sm",
                    b.market === market ? "bg-ink font-semibold text-bg2" : "bg-raised text-ink hover:bg-line disabled:cursor-not-allowed disabled:text-faint disabled:hover:bg-raised",
                  )}
                  data-testid="stat-chip"
                  data-market={b.market}
                >
                  {b.label}
                  <span className={cn("num text-xs", b.market === market ? "text-bg2/80" : "text-muted")}>{b.total}</span>
                </button>
              ))}
            </div>
            {board === null || board.items.length === 0 ? (
              slipReady && !boards.some((b) => b.total > 0) ? (
                <EmptyState title={SLIP_READY_EMPTY[slipReady]}>Most slates have none. Zero is a valid outcome; choose All to see every top pick.</EmptyState>
              ) : (
                <EmptyState title={`No ${board?.label.toLowerCase() ?? "stat"} pick qualifies on this slate.`}>
                  A pick needs a qualified main line with a model estimate of at least {fmtPct(d.min_prob, 0)}. Zero is a valid outcome.
                </EmptyState>
              )
            ) : (
              <section aria-label={board.label}>
                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b-2 border-ink pb-1.5">
                  <h2 className="h-sub">{board.label}</h2>
                  <span className="num text-sm text-muted">
                    {board.items.length} shown · {board.total} qualifying
                  </span>
                </div>
                <ul data-testid="stat-board-list">
                  {board.items.map((s) => (
                    <PickTile key={s.id} s={s} />
                  ))}
                </ul>
                <ProbScaleKey className="mt-5" />
              </section>
            )}
            <ul className="space-y-0.5 text-xs text-muted">
              {d.notes.map((n, i) => (
                <li key={i}>· {n}</li>
              ))}
            </ul>
          </div>
        )
      }
    </QueryView>
  );
}
