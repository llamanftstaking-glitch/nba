"use client";

import { useQuery } from "@tanstack/react-query";
import { ListOrdered } from "lucide-react";
import { LiveNav } from "@/components/live/live-nav";
import { SidePill } from "@/components/pick-tile";
import { ProbabilityDisplay } from "@/components/prob";
import { SubjectMark } from "@/components/subject-mark";
import { Val } from "@/components/ui/na";
import { PageHeader } from "@/components/ui/panel";
import { EmptyState, QueryView } from "@/components/ui/states";
import { cn } from "@/lib/cn";
import { DLink, useSelectedDate } from "@/lib/date";
import { fmtClockET, fmtLine, fmtNum, propMarketName, titleCase } from "@/lib/format";
import { live, type TopPickLive } from "@/lib/live";

const OBS: Record<string, string> = {
  not_started: "Not started",
  in_progress: "In progress",
  final_awaiting_settlement: "Final, awaiting settlement",
};

/** Where the observed value sits against the line, in plain words. Descriptive only: never "hit" or "miss". */
function distance(p: TopPickLive): string | null {
  if (p.current === null || p.line === null || p.difference_to_line === null) return null;
  const d = Math.abs(p.difference_to_line);
  if (d === 0) return "on the line";
  return `${fmtNum(d, 1)} ${p.difference_to_line > 0 ? "above" : "below"} the line`;
}

/** Observed value against the line as a neutral bar: ink fill, a tick at the line. No outcome colours. */
function LineBar({ p }: { p: TopPickLive }) {
  if (p.current === null || p.line === null || p.line <= 0 || !p.market.startsWith("player_")) return null;
  const max = Math.max(p.line * 1.6, p.current, 1);
  const pct = (v: number) => `${Math.min(100, (v / max) * 100)}%`;
  return (
    <div className="relative mt-1.5 h-1.5 w-full max-w-[16rem] rounded-full bg-raised" aria-hidden data-testid="line-bar">
      <div className="absolute inset-y-0 left-0 rounded-full bg-ink" style={{ width: pct(p.current) }} />
      <div className="absolute -top-1 h-3.5 w-0.5 bg-muted" style={{ left: pct(p.line) }} />
    </div>
  );
}

function Row({ p }: { p: TopPickLive }) {
  const stat = propMarketName(p.market);
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 border-b border-line py-3 md:grid-cols-[auto_minmax(0,1.4fr)_minmax(0,1fr)_auto] md:items-center md:gap-x-6" data-testid="live-top-pick">
      <SubjectMark s={p} size={44} />
      <div className="min-w-0">
        <div className="h-sub break-words text-ink">{p.subject_type === "player" ? p.subject_name : p.label}</div>
        <div className="text-sm text-muted">
          {p.subject_type === "player" ? stat : p.market === "total" ? "Game total" : titleCase(p.market)} · rank {p.rank_in_game} in game ·{" "}
          <ProbabilityDisplay prob={p.prob} low={p.prob_low} high={p.prob_high} className="text-sm" />
        </div>
      </div>
      <div className="col-span-2 min-w-0 md:col-span-1">
        <div className="num flex items-baseline gap-2 text-ink">
          <span className="score text-[1.6rem] leading-none" data-testid="live-current">
            <Val v={p.current} />
          </span>
          <span className="text-sm text-muted">
            {p.market.startsWith("player_") ? `of ${fmtLine(p.line) ?? "—"}` : p.current_basis ?? ""}
            {p.minutes !== null && p.market.startsWith("player_") ? ` · ${fmtNum(p.minutes, 0)} min` : ""}
          </span>
        </div>
        <LineBar p={p} />
        <div className="mt-1 text-sm text-soft">{distance(p) ?? (p.observation === "not_started" ? "Not observed yet" : "No value published")}</div>
      </div>
      <div className="col-span-2 flex items-center justify-between gap-4 md:col-span-1 md:flex-col md:items-end">
        <SidePill side={p.side} line={p.line} price={p.price_american} market={p.market} size="sm" />
        <div className="text-right text-xs text-muted">
          {p.settlement ? (
            <span className="font-semibold text-ink" data-testid="live-settled">Settled: {titleCase(p.settlement.result)}</span>
          ) : (
            <span>{OBS[p.observation] ?? titleCase(p.observation)}</span>
          )}
          <span className="num block">
            {p.stale ? (
              <span className="font-semibold text-warn">Delayed, last update {fmtClockET(p.observed_at) ?? "not available"}</span>
            ) : p.observed_at ? (
              `${p.period_label}${p.clock ? ` ${p.clock}` : ""} · observed ${fmtClockET(p.observed_at)}`
            ) : (
              ""
            )}
          </span>
        </div>
      </div>
    </li>
  );
}

export default function TopPicksLivePage() {
  const date = useSelectedDate();
  const q = useQuery({ queryKey: ["live", "top-picks", date ?? "today"], queryFn: () => live.topPicks(date), refetchInterval: 20_000 });
  return (
    <div className="space-y-9">
      <PageHeader
        title="Top picks live"
        sub="Today's top picks beside what the live box score shows so far. A pick's result appears only after the final box score is checked by the settlement job."
      />
      <LiveNav />
      <QueryView query={q} rows={6}>
        {(d) => {
          const games = [...new Set(d.items.map((i) => i.game_id))];
          const res = Object.entries(d.settled_results);
          return d.items.length === 0 ? (
            <EmptyState title="No top picks for this date." icon={ListOrdered}>
              Top picks appear here once a research edition with qualified picks is published.
            </EmptyState>
          ) : (
            <>
              <p className="num text-sm text-soft" data-testid="live-top-picks-tally">
                {d.total} picks · {d.tally.not_started} not started · {d.tally.in_progress} in progress · {d.tally.final_awaiting_settlement} final, awaiting settlement · {d.tally.settled} settled
                {res.length > 0 && <span className="text-ink"> ({res.map(([k, v]) => `${v} ${k}`).join(", ")})</span>}
              </p>
              {games.map((gid) => {
                const rows = d.items.filter((i) => i.game_id === gid);
                const first = rows[0];
                if (!first) return null;
                return (
                  <section key={gid} aria-label={first.game_label ?? "Game"}>
                    <div className="flex flex-wrap items-baseline justify-between gap-2 border-b-2 border-ink pb-1.5">
                      <h2 className="h-sub">
                        {first.game_id ? (
                          <DLink href={`/games/${encodeURIComponent(first.game_id)}?tab=live`} className="tap-y hover:underline">
                            {first.game_label ?? "Game"}
                          </DLink>
                        ) : (
                          first.game_label
                        )}
                      </h2>
                      <span className={cn("text-sm", first.observation === "in_progress" ? "font-semibold text-ink" : "text-muted")}>
                        {first.status_label}
                        {first.period_label ? ` · ${first.period_label}` : ""}
                        {first.clock ? ` ${first.clock}` : ""}
                      </span>
                    </div>
                    <ul>
                      {rows.map((p) => (
                        <Row key={p.selection_id} p={p} />
                      ))}
                    </ul>
                  </section>
                );
              })}
              <ul className="space-y-0.5 text-xs text-muted" data-testid="live-top-picks-notes">
                {d.notes.map((n, i) => (
                  <li key={i}>· {n}</li>
                ))}
              </ul>
            </>
          );
        }}
      </QueryView>
    </div>
  );
}
