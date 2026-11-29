"use client";

import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Plus } from "lucide-react";
import { Fragment, useState } from "react";
import { PlayerAvatar } from "@/components/player-avatar";
import { NA } from "@/components/ui/na";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { classLabel, fmtDate, fmtDateTimeET, fmtInterval, fmtLine, fmtNum, fmtPct, fmtTimeET, statLabel } from "@/lib/format";
import type { MarketObservation, ParlayMarket, ParlayPlayer, ParlaySlateGame } from "@/lib/types";
import { DLink } from "@/lib/date";
import { fmtPrice, legLabel, lineupText, makeLeg, quoteObservations, shortSide, sideText, sortSides } from "./model";
import { useSlip } from "./slip-store";

const STAT_WORD: Record<string, string> = { pts: "points", reb: "rebounds", ast: "assists", fg3m: "three-pointers made", pra: "points + rebounds + assists", pr: "points + rebounds", pa: "points + assists", ra: "rebounds + assists" };

/** Model estimate in orange with its interval, or a plain statement that there is none. */
export function ModelCell({ m, teams }: { m: ParlayMarket; teams: { home: string | null; away: string | null } }) {
  const md = m.model;
  if (!md || md.prob === null) return <span className="text-2xs text-faint" data-testid="pp-no-model">No model estimate</span>;
  const iv = fmtInterval(md.prob_low, md.prob_high);
  const side = md.side ? sideText({ side: md.side, threshold: md.threshold ?? m.main_line?.threshold ?? null, contract: m.market === "spread" ? "spread" : m.market === "moneyline" ? "moneyline" : "over_under", comparator: null }, teams) : null;
  return (
    <span className="grid leading-tight" data-testid="pp-model">
      <span className="num">
        <span className="model font-bold">{fmtPct(md.prob)}</span> <span className="whitespace-nowrap text-2xs text-faint">{iv ?? "[—]"}</span>
      </span>
      <span className="text-2xs text-muted">{side ? `Model, ${side}` : "Model estimate"}</span>
    </span>
  );
}

function PriceButton({ p, m, o, game, main }: { p: ParlayPlayer; m: ParlayMarket; o: MarketObservation; game: ParlaySlateGame; main: number | null }) {
  const slip = useSlip();
  const teams = { home: game.home.abbr, away: game.away.abbr };
  const leg = makeLeg(p, m, o, game);
  const on = slip.has(leg.key);
  const price = fmtPrice(o);
  const open = o.status === "open";
  const what = `${leg.player_name} ${legLabel(leg, teams)}, ${o.book} ${price ?? "price not published"}`;
  return (
    <button
      type="button"
      disabled={!open || price === null}
      aria-pressed={on}
      aria-label={!open ? `${what}, market ${o.status}` : on ? `Remove ${what} from the slip` : `Add ${what} to the slip`}
      onClick={() => slip.toggle(leg)}
      data-testid="pp-price"
      data-obs-id={o.id}
      data-in-slip={on ? "1" : "0"}
      className={cn(
        "inline-flex min-h-[44px] min-w-[64px] items-center justify-between gap-1 rounded border px-2 text-sm transition-colors md:min-h-[34px]",
        on ? "border-ink bg-ink text-bg2" : "border-line-strong bg-bg2 text-ink hover:border-ink hover:bg-raised",
        "disabled:cursor-not-allowed disabled:border-line disabled:bg-transparent disabled:text-faint",
      )}
    >
      <span className={cn("whitespace-nowrap text-2xs font-semibold", on ? "text-bg2" : "text-muted")}>{shortSide(o, main, teams)}</span>
      <span className="num whitespace-nowrap font-bold">{open ? (price ?? "—") : "Closed"}</span>
      {on ? <Check className="h-3.5 w-3.5 shrink-0" aria-hidden /> : <Plus className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />}
    </button>
  );
}

/** One book's quotes for a market. Lines without a side label are stated, never shown as over or under. */
function BookCell({ p, m, book, game }: { p: ParlayPlayer; m: ParlayMarket; book: string; game: ParlaySlateGame }) {
  const obs = quoteObservations(m.books[book]).sort(sortSides);
  if (!obs.length) return <span className="text-2xs text-faint">Not listed</span>;
  const labelled = obs.filter((o) => o.side !== "unlabelled");
  const unlabelled = obs.filter((o) => o.side === "unlabelled");
  const main = m.main_line?.threshold ?? null;
  return (
    <span className="flex flex-wrap items-center gap-1.5 md:flex-nowrap">
      {labelled.map((o) => (
        <PriceButton key={o.id} p={p} m={m} o={o} game={game} main={main} />
      ))}
      {unlabelled.length > 0 && (
        <span className="text-2xs leading-tight text-warn" data-testid="pp-unlabelled">
          {fmtLine(unlabelled[0]?.threshold) ? `${fmtLine(unlabelled[0]?.threshold)}: ` : ""}
          {unlabelled.length} prices, side not labelled
          <span className="block text-faint">Not shown as over or under</span>
        </span>
      )}
    </span>
  );
}

function marketTitle(m: ParlayMarket): string {
  if (m.label && m.main_line === null && m.stat) return m.label;
  if (m.stat) return statLabel(m.stat);
  return m.label ?? m.market;
}

const statusWords = (p: ParlayPlayer) => {
  const out: { text: string; tone: "warn" | "ink" | "bad" }[] = [];
  const lt = lineupText(p.lineup_status);
  if (lt) out.push({ text: lt, tone: p.lineup_status === "confirmed" ? "ink" : "warn" });
  if (p.injury_status) out.push({ text: p.injury_status, tone: /out|doubtful/i.test(p.injury_status) ? "bad" : "warn" });
  return out;
};

/** The rows for one category: one row per market, the player named on the first. */
export function MarketRows({ players, game, books, category }: { players: ParlayPlayer[]; game: ParlaySlateGame; books: string[]; category: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const teams = { home: game.home.abbr, away: game.away.abbr };
  const cols = `minmax(184px,1.6fr) 60px ${books.map((b) => (b === "DraftKings" ? "minmax(168px,1.2fr)" : "minmax(116px,1fr)")).join(" ")} 116px 44px`;
  return (
    <div data-testid="pp-rows">
      <div className="hidden items-end gap-x-3 border-b border-rule-2 bg-raised px-2 py-1.5 text-2xs font-semibold text-muted md:grid" style={{ gridTemplateColumns: cols }} aria-hidden>
        <span>{category === "game" ? "Market" : "Player"}</span>
        <span>Line</span>
        {books.map((b) => (
          <span key={b}>{b}</span>
        ))}
        <span>Model</span>
        <span />
      </div>
      <ul>
        {players.map((p) =>
          p.markets.map((m, i) => {
            const key = `${p.player_id ?? p.name}-${m.market}-${m.label ?? ""}-${i}`;
            const isOpen = open === key;
            const regionId = `pp-research-${key.replace(/[^a-zA-Z0-9-]/g, "")}`;
            const canExpand = p.player_id !== null && Boolean(m.stat);
            const words = statusWords(p);
            return (
              <li key={key} className={cn("border-b", i === p.markets.length - 1 ? "border-line" : "border-transparent")} data-testid="pp-row" data-player-id={p.player_id ?? ""} data-stat={m.stat ?? ""}>
                <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 px-2 py-2 md:items-center md:gap-y-0 md:[grid-template-columns:var(--cols)]" style={{ ["--cols" as string]: cols }}>
                    {/* player */}
                    <div className="order-1 flex min-w-0 items-center gap-2.5 md:order-none">
                      {i === 0 ? (
                        p.player_id !== null ? (
                          <PlayerAvatar name={p.name} src={p.headshot_url} size={36} />
                        ) : null
                      ) : (
                        <span className="hidden w-9 shrink-0 md:block" aria-hidden />
                      )}
                      <div className="min-w-0">
                        {(i === 0 || p.player_id === null) && <div className="truncate text-sm font-bold text-ink">{p.player_id === null ? (m.label ?? p.name) : p.name}</div>}
                        {i === 0 && p.player_id !== null && (
                          <div className="flex flex-wrap items-baseline gap-x-2 text-2xs">
                            {p.team_abbr && <span className="font-semibold text-muted">{p.team_abbr}</span>}
                            {words.map((w) => (
                              <span key={w.text} className={cn("font-semibold", w.tone === "warn" ? "text-warn" : w.tone === "bad" ? "text-bad" : "text-ink")}>
                                {w.text}
                              </span>
                            ))}
                          </div>
                        )}
                        {i > 0 && <div className="text-2xs text-muted md:hidden">{p.name}</div>}
                      </div>
                    </div>
                    {/* model on phones sits at the right of the name */}
                    <div className="order-2 justify-self-end text-right md:hidden">
                      <ModelCell m={m} teams={teams} />
                    </div>
                    {/* line */}
                    <div className="order-3 flex items-baseline gap-2 self-center md:order-none md:block">
                      <span className="text-2xs font-semibold text-muted">{marketTitle(m)}</span>
                      {m.main_line && <span className="num block text-base font-bold text-ink md:text-sm">{fmtLine(m.main_line.threshold) ?? <NA />}</span>}
                    </div>
                    {/* books */}
                    {books.map((b) => (
                      <div key={b} className="order-5 col-span-2 flex items-start gap-2 md:order-none md:col-span-1 md:block">
                        <span className="w-[76px] shrink-0 pt-3 text-2xs font-semibold text-muted md:hidden">{b}</span>
                        <BookCell p={p} m={m} book={b} game={game} />
                      </div>
                    ))}
                    <div className="hidden md:block">
                      <ModelCell m={m} teams={teams} />
                    </div>
                    <div className="order-4 justify-self-end md:order-none md:justify-self-auto">
                      {canExpand && (
                        <button
                          type="button"
                          aria-expanded={isOpen}
                          aria-controls={regionId}
                          onClick={() => setOpen(isOpen ? null : key)}
                          className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded px-2 text-sm font-semibold text-ink hover:bg-raised md:h-11 md:w-11 md:px-0"
                          data-testid="pp-expand"
                        >
                          <span className="md:sr-only">{isOpen ? "Hide research" : "Research"}</span>
                          <span className="sr-only">
                            {" "}
                            for {p.name} {m.stat ? STAT_WORD[m.stat] ?? m.stat : ""}
                          </span>
                          <ChevronDown className={cn("h-5 w-5 transition-transform", isOpen && "rotate-180")} aria-hidden />
                        </button>
                      )}
                    </div>
                </div>
                {canExpand && isOpen && p.player_id !== null && m.stat && (
                  <div id={regionId} role="region" aria-label={`${p.name}, ${STAT_WORD[m.stat] ?? m.stat} research`} className="border-t border-line bg-bg2 px-3 pb-5 pt-3 md:px-4" data-testid="pp-research">
                    <PlayerResearch playerId={p.player_id} stat={m.stat} gameId={game.game_id} name={p.name} teams={teams} />
                  </div>
                )}
              </li>
            );
          }),
        )}
      </ul>
    </div>
  );
}

function H({ children }: { children: React.ReactNode }) {
  return <h4 className="mb-1.5 border-b border-rule-2 pb-1 text-sm font-bold text-ink">{children}</h4>;
}

/** Research for one player and statistic: descriptive history, minutes, availability, the model's forecast and every book's observations. */
function PlayerResearch({ playerId, stat, gameId, name, teams }: { playerId: number; stat: string; gameId: string; name: string; teams: { home: string | null; away: string | null } }) {
  const r = useQuery({ queryKey: ["parlay", "research", playerId, stat], queryFn: () => api.parlayResearch(playerId, stat) });
  const c = useQuery({ queryKey: ["parlay", "compare", gameId, playerId, stat], queryFn: () => api.parlayCompare({ game_id: gameId, player_id: playerId, stat }) });
  const S = statLabel(stat);
  if (r.isPending) return <LoadingState label={`Loading ${name}'s research`} />;
  if (r.isError) return <ErrorState error={r.error} onRetry={() => void r.refetch()} title="Could not load this player's research" />;
  const d = r.data;
  const log = d.game_log.slice(0, 20);
  return (
    <div className="grid gap-x-10 gap-y-6 lg:grid-cols-2 [&>*]:min-w-0">
      <h3 className="sr-only lg:col-span-2">
        {name}: {STAT_WORD[stat] ?? stat}
      </h3>
      <div className="grid min-w-0 content-start gap-6 [&>*]:min-w-0">
        <div>
          <H>Recent averages, {S}</H>
          {d.windows.length ? (
            <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="pp-windows">
              <caption className="sr-only">Average {S} by window, over appearances only</caption>
              <thead>
                <tr>
                  <th scope="col" className="text-left">Window</th>
                  <th scope="col" className="text-right">Average</th>
                  <th scope="col" className="text-right">Played</th>
                  <th scope="col" className="text-right">Did not play</th>
                </tr>
              </thead>
              <tbody>
                {d.windows.map((w) => (
                  <tr key={w.key} className="border-b border-line">
                    <th scope="row" className="py-1.5 text-left font-semibold">{w.label}</th>
                    <td className="num text-right font-bold">{w.average === null ? <NA /> : fmtNum(w.average)}</td>
                    <td className="num text-right">
                      {w.games}
                      {w.requested ? <span className="text-faint"> of {w.requested}</span> : null}
                    </td>
                    <td className="num text-right">{w.missed === null ? <NA /> : w.missed}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          ) : (
            <p className="text-sm text-muted">No stored appearances.</p>
          )}
          <p className="mt-1.5 text-2xs text-muted">{d.definition ?? "Averages count appearances only; a game the player did not play is not counted as zero."} Past results describe what happened; they are not a probability.</p>
        </div>
        <div>
          <H>Game log, last {log.length}</H>
          {log.length ? (
            <div className="max-h-[280px] overflow-auto" tabIndex={0} role="region" aria-label={`${name} game log`}>
              <table className="w-full text-sm" data-testid="pp-gamelog">
                <caption className="sr-only">{name}: {S} by game, most recent first</caption>
                <thead className="sticky top-0">
                  <tr>
                    <th scope="col" className="text-left">Date</th>
                    <th scope="col" className="text-left">Opp</th>
                    <th scope="col" className="text-right">Min</th>
                    <th scope="col" className="text-right">{S}</th>
                  </tr>
                </thead>
                <tbody>
                  {log.map((g, i) => (
                    <tr key={g.game_id ?? `${g.date}-${i}`} className="border-b border-line">
                      <td className="py-1 text-left">{fmtDate(g.date) ?? g.date}</td>
                      <td className="text-left">{g.opp_abbr ? `${g.is_home === false ? "@" : "vs"} ${g.opp_abbr}` : <NA />}</td>
                      <td className="num text-right">{g.min === null ? <NA /> : g.min}</td>
                      <td className="num text-right font-bold">{g.value === null ? <NA /> : g.value}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted">No stored games for this player.</p>
          )}
        </div>
      </div>

      <div className="grid min-w-0 content-start gap-6 [&>*]:min-w-0">
        <div>
          <H>Minutes, role and availability</H>
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
            <dt className="text-muted">Projected minutes</dt>
            <dd className="num">
              {d.projected_minutes && d.projected_minutes.value !== null ? (
                <>
                  <span className="model font-bold">{fmtNum(d.projected_minutes.value)}</span>{" "}
                  {d.projected_minutes.low !== null && d.projected_minutes.high !== null && (
                    <span className="text-2xs text-faint">
                      [{fmtNum(d.projected_minutes.low)}–{fmtNum(d.projected_minutes.high)}]
                    </span>
                  )}
                  {d.projected_minutes.source && <span className="block text-2xs text-muted">{d.projected_minutes.source}</span>}
                </>
              ) : (
                <span className="text-muted">Not available</span>
              )}
            </dd>
            <dt className="text-muted">Usage rate</dt>
            <dd className="num" data-testid="pp-usage">{d.usage_rate === null ? <span className="text-muted">Not available</span> : fmtPct(d.usage_rate)}</dd>
            <dt className="text-muted">Lineup</dt>
            <dd className={d.lineup_status === "confirmed" ? "text-ink" : "text-warn"}>{lineupText(d.lineup_status) ?? "Not available"}</dd>
            <dt className="text-muted">Availability</dt>
            <dd>
              {d.availability?.status ? (
                <>
                  <span className={cn("font-semibold", /out|doubtful|questionable/i.test(d.availability.status) ? "text-warn" : "text-ink")}>{d.availability.status}</span>
                  {d.availability.detail && <span className="text-muted"> ({d.availability.detail})</span>}
                  {(d.availability.source || d.availability.observed_at) && (
                    <span className="block text-2xs text-muted">
                      {d.availability.source}
                      {d.availability.observed_at ? `, ${fmtDateTimeET(d.availability.observed_at)}` : ""}
                    </span>
                  )}
                </>
              ) : (
                <span className="text-muted">Not available</span>
              )}
            </dd>
          </dl>
        </div>
        <div>
          <H>Model forecast</H>
          {d.model && d.model.prob !== null ? (
            <div className="text-sm" data-testid="pp-research-model">
              <p>
                <span className="model text-lg font-bold">{fmtPct(d.model.prob)}</span> <span className="num text-2xs text-faint">{fmtInterval(d.model.prob_low, d.model.prob_high) ?? "[—]"}</span>{" "}
                <span className="text-muted">
                  {d.model.side ? sideText({ side: d.model.side, threshold: d.model.threshold ?? null, contract: "over_under", comparator: null }) : ""} {S}
                </span>
              </p>
              <p className="mt-0.5 text-muted">
                Projection <span className="model num font-semibold">{d.model.projection === null ? "—" : fmtNum(d.model.projection)}</span> {S}
                {d.model.classification ? `, classified ${classLabel(d.model.classification).toLowerCase()}` : ""}
              </p>
              {d.model.model_name && <p className="text-2xs text-muted">{d.model.model_name}, forecast of record from the latest edition</p>}
            </div>
          ) : (
            <p className="text-sm text-muted">No model estimate for this player and statistic in the latest edition.</p>
          )}
        </div>
        <div>
          <H>Books</H>
          {c.isPending ? (
            <LoadingState label="Loading book comparison" />
          ) : c.isError ? (
            <ErrorState error={c.error} onRetry={() => void c.refetch()} title="Could not load the book comparison" />
          ) : (
            <div className="grid gap-3" data-testid="pp-compare">
              <table className="w-full text-sm">
                <caption className="sr-only">Latest observation per book for {name}, {S}</caption>
                <thead>
                  <tr>
                    <th scope="col" className="text-left">Book</th>
                    <th scope="col" className="text-left">Latest</th>
                    <th scope="col" className="text-right">Observed</th>
                  </tr>
                </thead>
                <tbody>
                  {c.data.books.map((b) => (
                    <tr key={b.book} className="border-b border-line align-top">
                      <th scope="row" className="py-1.5 text-left font-semibold">
                        {b.book}
                        {!b.connected && <span className="block text-2xs font-normal text-warn">Not connected</span>}
                      </th>
                      <td className="py-1.5 text-left">
                        {b.latest ? (
                          <>
                            <span>{sideText(b.latest, teams)}</span> <span className="num font-bold">{fmtPrice(b.latest) ?? "—"}</span>
                            {b.threshold_changes.length > 0 && (
                              <span className="block text-2xs text-muted">
                                Line moved {b.threshold_changes.map((t) => `${fmtLine(t.from) ?? "—"} to ${fmtLine(t.to) ?? "—"} at ${fmtTimeET(t.at) ?? "—"}`).join("; ")}
                              </span>
                            )}
                          </>
                        ) : (
                          <span className="text-muted">{b.connected ? "Not listed" : "—"}</span>
                        )}
                      </td>
                      <td className="num py-1.5 text-right">{b.observed_at ? fmtTimeET(b.observed_at) : <NA />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {c.data.books.some((b) => b.missing.length || b.rules_text) && (
                <ul className="grid gap-1.5 text-2xs text-muted">
                  {c.data.books.map((b) => (
                    <Fragment key={b.book}>
                      {b.rules_text && (
                        <li>
                          <span className="font-semibold text-ink">{b.book} rules:</span> {b.rules_text}
                        </li>
                      )}
                      {b.missing.map((x) => (
                        <li key={x}>
                          <span className="font-semibold text-ink">{b.book}:</span> {x}
                        </li>
                      ))}
                    </Fragment>
                  ))}
                </ul>
              )}
              <p className="text-2xs text-muted">Prices are polled observations with their timestamps. No combined price is shown.</p>
            </div>
          )}
        </div>
        <div>
          <H>Observed market history</H>
          {d.market_history.length ? (
            <div className="max-h-[240px] overflow-auto" tabIndex={0} role="region" aria-label={`${name} market history`}>
              <table className="w-full text-sm" data-testid="pp-history">
                <caption className="sr-only">Observations of {name} {S} markets, newest first</caption>
                <thead className="sticky top-0">
                  <tr>
                    <th scope="col" className="text-left">Observed</th>
                    <th scope="col" className="text-left">Book</th>
                    <th scope="col" className="text-left">Quote</th>
                    <th scope="col" className="text-right">Price</th>
                    <th scope="col" className="text-left">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {d.market_history.slice(0, 30).map((o) => (
                    <tr key={o.id} className="border-b border-line">
                      <td className="num py-1 text-left">{fmtTimeET(o.observed_at) ?? "—"}</td>
                      <td className="text-left">{o.book}</td>
                      <td className="text-left">{sideText(o, teams)}</td>
                      <td className="num text-right font-semibold">{fmtPrice(o) ?? <NA />}</td>
                      <td className="text-left text-muted">{o.change === "threshold" ? "Line moved" : o.change === "price" ? "Price moved" : o.change === "new" ? "First observed" : o.change === "status" ? "Status changed" : "Unchanged"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted">No observations stored for this player and statistic.</p>
          )}
        </div>
        <p className="text-sm">
          <DLink href={`/players/${playerId}`} className="link">
            Open {name}&apos;s player page
          </DLink>
        </p>
      </div>
    </div>
  );
}

/** Rows plus their own loading, error and empty states. */
export function MarketsView({ game, category, books }: { game: ParlaySlateGame; category: string; books: string[] }) {
  const q = useQuery({ queryKey: ["parlay", "markets", game.game_id, category], queryFn: () => api.parlayMarkets(game.game_id, category), placeholderData: (prev) => (prev && prev.game_id === game.game_id ? prev : undefined) });
  if (q.isPending) return <LoadingState label="Loading markets" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Could not load the markets for this game" />;
  if (!q.data.players.length) return <EmptyState title="No markets in this category for this game.">The connected books list nothing here yet. Other categories may have markets.</EmptyState>;
  if (!books.length) return <EmptyState title="No book is switched on.">Switch on at least one connected book to see its prices.</EmptyState>;
  return <MarketRows players={q.data.players} game={game} books={books} category={category} />;
}
