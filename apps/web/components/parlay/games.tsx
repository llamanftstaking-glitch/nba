"use client";

import { LiveDot } from "@/components/live/common";
import { TeamLogo } from "@/components/team-logo";
import { cn } from "@/lib/cn";
import { fmtTimeET } from "@/lib/format";
import { teamColor } from "@/lib/team-colors";
import type { ParlayProviderStatus, ParlaySlateGame, ParlayTeam } from "@/lib/types";
import { bookOfProvider, lineupText } from "./model";

const LIVE = new Set(["live", "overtime", "halftime", "end_period", "in_progress"]);
export const isLiveStatus = (s: string) => LIVE.has(s);

/** The status slot for a slate row: tip-off time (ET) before the game, LIVE while the provider says so, Final after. */
export function GameStatus({ g, className }: { g: ParlaySlateGame; className?: string }) {
  if (isLiveStatus(g.status)) {
    return (
      <span className={cn("slot text-model-text", className)} data-status={g.status}>
        <LiveDot />
        {g.status === "halftime" ? "Halftime" : "Live"}
      </span>
    );
  }
  if (g.status === "final") return <span className={cn("slot text-ink", className)} data-status="final">Final</span>;
  if (g.status === "scheduled") return <span className={cn("slot num text-muted", className)} data-status="scheduled">{fmtTimeET(g.tipoff_utc) ?? "Time not set"}</span>;
  return <span className={cn("slot text-warn", className)} data-status={g.status}>{g.status.replace(/_/g, " ")}</span>;
}

function TeamLine({ t, lead, started }: { t: ParlayTeam; lead: boolean; started: boolean }) {
  return (
    <span className="flex items-center gap-2">
      <TeamLogo team={t} size={22} />
      <span className={cn("team-name text-[1.0625rem] leading-none", lead ? "text-ink" : started ? "text-muted" : "text-ink")}>{t.abbr}</span>
      {t.record && <span className="num text-2xs text-faint">{t.record}</span>}
      <span className={cn("score ml-auto text-[1.25rem]", lead ? "text-ink" : "text-muted")}>{started ? (t.score ?? "—") : ""}</span>
    </span>
  );
}

const leaderOf = (g: ParlaySlateGame) => (g.home.score === null || g.away.score === null || g.home.score === g.away.score ? null : g.home.score > g.away.score ? "home" : "away");

/** Per-book counts of open markets. A book that is not connected says so instead of showing a number. */
function BookCounts({ g, books, className }: { g: ParlaySlateGame; books: string[]; className?: string }) {
  const entries = books.map((b) => [b, g.providers[b]] as const).filter(([, n]) => n !== null && n !== undefined);
  if (!entries.length) return <span className={cn("text-2xs text-faint", className)}>No connected book lists this game</span>;
  return (
    <span className={cn("flex flex-wrap gap-x-3 text-2xs text-muted", className)} data-testid="game-market-counts">
      {entries.map(([b, n]) => (
        <span key={b}>
          {b} <span className="num font-semibold text-ink">{n}</span>
        </span>
      ))}
    </span>
  );
}

/** Desktop slate: one scoreboard row per game on hairlines, the team-colour bar at its start. */
export function GameList({ games, selected, onSelect, books }: { games: ParlaySlateGame[]; selected: string | null; onSelect: (id: string) => void; books: string[] }) {
  return (
    <ul className="border-t-2 border-ink" data-testid="pp-game-list">
      {games.map((g) => {
        const on = g.game_id === selected;
        const started = g.status !== "scheduled";
        const lead = leaderOf(g);
        return (
          <li key={g.game_id} className="border-b border-line">
            <button
              type="button"
              onClick={() => onSelect(g.game_id)}
              aria-current={on ? "true" : undefined}
              data-game-id={g.game_id}
              className={cn("relative grid w-full grid-cols-[1fr_auto] gap-x-3 gap-y-1.5 py-2.5 pl-4 pr-3 text-left", on ? "bg-raised" : "hover:bg-raised/60")}
            >
              <span className="absolute inset-y-0 left-0 flex w-1 flex-col" aria-hidden>
                <span className="flex-1" style={{ background: teamColor(g.away.abbr) }} />
                <span className="flex-1" style={{ background: teamColor(g.home.abbr) }} />
              </span>
              <span className="grid gap-1">
                <TeamLine t={g.away} lead={lead === "away"} started={started} />
                <TeamLine t={g.home} lead={lead === "home"} started={started} />
              </span>
              <span className="self-start pt-0.5 text-right">
                <GameStatus g={g} />
              </span>
              <BookCounts g={g} books={books} className="col-span-2" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Phone slate: the same games as a strip that scrolls sideways inside itself. */
export function GameStrip({ games, selected, onSelect }: { games: ParlaySlateGame[]; selected: string | null; onSelect: (id: string) => void }) {
  return (
    <ul className="no-scrollbar flex snap-x gap-0 overflow-x-auto" aria-label="Games" data-testid="pp-game-strip">
      {games.map((g) => {
        const on = g.game_id === selected;
        const started = g.status !== "scheduled";
        return (
          <li key={g.game_id} className="snap-start border-r border-line last:border-r-0">
            <button
              type="button"
              onClick={() => onSelect(g.game_id)}
              aria-current={on ? "true" : undefined}
              data-game-id={g.game_id}
              className={cn("grid min-h-[60px] min-w-[132px] gap-1 border-b-[3px] px-3 py-1.5 text-left", on ? "border-ink bg-raised" : "border-transparent")}
            >
              <span className="flex items-center gap-1.5">
                <TeamLogo team={g.away} size={20} />
                <span className="team-name text-[1rem] leading-none">{g.away.abbr}</span>
                <span className="text-2xs text-faint">@</span>
                <TeamLogo team={g.home} size={20} />
                <span className="team-name text-[1rem] leading-none">{g.home.abbr}</span>
              </span>
              <span className="flex items-center gap-2">
                <GameStatus g={g} />
                {started && g.away.score !== null && g.home.score !== null && (
                  <span className="score text-[1rem]">
                    {g.away.score}–{g.home.score}
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Book filters. A book that is not connected is listed with the reason, and cannot be switched on. */
export function BookFilters({ providers, enabled, onToggle }: { providers: ParlayProviderStatus[]; enabled: string[]; onToggle: (book: string) => void }) {
  return (
    <fieldset data-testid="pp-book-filters">
      <legend className="text-sm font-bold text-ink">Books</legend>
      <ul className="mt-1">
        {providers.map((p) => {
          const book = bookOfProvider(p.name);
          const on = p.connected && enabled.includes(book);
          return (
            <li key={p.name} className="border-b border-line last:border-b-0">
              <label className={cn("flex min-h-[44px] items-start gap-2.5 py-2", p.connected ? "cursor-pointer" : "cursor-not-allowed")}>
                <input type="checkbox" className="mt-0.5 h-5 w-5 shrink-0" checked={on} disabled={!p.connected} onChange={() => onToggle(book)} data-book={book} />
                <span className="min-w-0">
                  <span className={cn("block text-sm font-semibold", p.connected ? "text-ink" : "text-muted")}>{p.name}</span>
                  <span className={cn("block text-2xs", p.connected ? "text-muted" : "text-warn")}>
                    {p.connected ? (p.last_observed_at ? `Last observed ${fmtTimeET(p.last_observed_at)}` : "Connected, nothing observed yet") : (p.note ?? "Not connected")}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

function Side({ t, lineup, align }: { t: ParlayTeam; lineup: string | null; align: "left" | "right" }) {
  const lt = lineupText(lineup);
  return (
    <div className={cn("flex min-w-0 items-center gap-2 md:gap-3", align === "right" && "flex-row-reverse text-right")}>
      <TeamLogo team={t} size={36} />
      <div className="min-w-0">
        <div className="team-name text-[1.625rem] leading-none md:text-[2rem]">{t.abbr}</div>
        <div className="hidden truncate text-xs text-muted sm:block">
          {t.name}
          {t.record ? `, ${t.record}` : ""}
        </div>
        {lt && (
          <div className={cn("text-2xs font-semibold leading-tight", lineup === "confirmed" ? "text-ink" : "text-warn")} data-testid="pp-lineup-status">
            {lt === "Confirmed" ? "Lineup confirmed" : lt}
          </div>
        )}
      </div>
    </div>
  );
}

/** The selected game: a matchup header on the 2px ink rule. */
export function GameHeader({ g }: { g: ParlaySlateGame }) {
  const started = g.status !== "scheduled";
  const lead = leaderOf(g);
  return (
    <section aria-labelledby="pp-game-title" className="border-b-2 border-ink pb-3" data-testid="pp-game-header">
      <h2 id="pp-game-title" className="sr-only">
        {g.label}
      </h2>
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
        <Side t={g.away} lineup={g.lineup_status.away} align="left" />
        <div className="grid justify-items-center gap-1 text-center">
          {started && g.away.score !== null && g.home.score !== null ? (
            <span className="score text-[2.25rem]">
              <span className={lead === "away" ? "text-ink" : "text-muted"}>{g.away.score}</span>
              <span className="px-1.5 text-faint">–</span>
              <span className={lead === "home" ? "text-ink" : "text-muted"}>{g.home.score}</span>
            </span>
          ) : (
            <span className="text-sm font-semibold text-muted">at</span>
          )}
          <GameStatus g={g} />
        </div>
        <Side t={g.home} lineup={g.lineup_status.home} align="right" />
      </div>
    </section>
  );
}
