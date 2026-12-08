"use client";

import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Plus } from "lucide-react";
import { useState } from "react";
import { PlayerAvatar } from "@/components/player-avatar";
import { NA } from "@/components/ui/na";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { DLink } from "@/lib/date";
import { classLabel, fmtDate, fmtDateTimeET, fmtInterval, fmtLine, fmtNum, fmtPct, fmtTimeET, statLabel } from "@/lib/format";
import type { BookLine, GameMarket, ParlayMarket, ParlayModel, ParlayPlayer, ParlaySlateGame, UnlabelledPair } from "@/lib/types";
import { fmtPrice, legLabel, lineupText, makeGameLeg, makePlayerLeg, obsText, type SlipLeg } from "./model";
import { useSlip } from "./slip-store";

const STAT_WORD: Record<string, string> = { pts: "points", reb: "rebounds", ast: "assists", fg3m: "three-pointers made", pra: "points + rebounds + assists", pr: "points + rebounds", pa: "points + assists", ra: "rebounds + assists", stl: "steals", blk: "blocks", tov: "turnovers" };
type Teams = { home: string | null; away: string | null };

/** Model estimate in orange with its interval and what it is for, or a plain statement that there is none. */
export function ModelCell({ md, teams }: { md: ParlayModel | null; teams: Teams }) {
  if (!md || md.prob === null) return <span className="text-2xs text-faint" data-testid="pp-no-model">No model estimate</span>;
  const what = md.side ? legLabel({ side: md.side, line: md.line, stat: null, market: "x", label: null }, teams) : null;
  return (
    <span className="grid leading-tight" data-testid="pp-model">
      <span className="num">
        <span className="model font-bold">{fmtPct(md.prob)}</span> <span className="whitespace-nowrap text-2xs text-faint">{fmtInterval(md.prob_low, md.prob_high) ?? "[—]"}</span>
      </span>
      <span className="text-2xs text-muted">
        {what ? `Model, ${what}` : "Model estimate"}
        {md.book ? ` (${md.book})` : ""}
      </span>
    </span>
  );
}

function PriceButton({ leg, sideText, disabled, what }: { leg: SlipLeg | null; sideText: string; disabled?: boolean; what: string }) {
  const slip = useSlip();
  const on = leg ? slip.has(leg.key) : false;
  const price = leg ? fmtPrice(leg.price_american) : null;
  const off = !leg || disabled || price === null;
  return (
    <button
      type="button"
      disabled={off}
      aria-pressed={on}
      aria-label={off ? `${what}: no price observed` : on ? `Remove ${what} ${price} from the slip` : `Add ${what} ${price} to the slip`}
      onClick={() => leg && slip.toggle(leg)}
      data-testid="pp-price"
      data-obs-id={leg?.market_observation_id ?? ""}
      data-in-slip={on ? "1" : "0"}
      className={cn(
        "inline-flex min-h-[44px] min-w-[64px] items-center justify-between gap-1 rounded border px-2 text-sm transition-colors md:min-h-[34px]",
        on ? "border-ink bg-ink text-bg2" : "border-line-strong bg-bg2 text-ink hover:border-ink hover:bg-raised",
        "disabled:cursor-not-allowed disabled:border-line disabled:bg-transparent disabled:text-faint",
      )}
    >
      <span className={cn("whitespace-nowrap text-2xs font-semibold", on ? "text-bg2" : "text-muted")}>{sideText}</span>
      <span className="num whitespace-nowrap font-bold">{price ?? "—"}</span>
      {off ? null : on ? <Check className="h-3.5 w-3.5 shrink-0" aria-hidden /> : <Plus className="h-3.5 w-3.5 shrink-0 text-faint" aria-hidden />}
    </button>
  );
}

function Unlabelled({ pairs }: { pairs: UnlabelledPair[] }) {
  if (!pairs.length) return null;
  return (
    <span className="block text-2xs leading-tight text-warn" data-testid="pp-unlabelled">
      {pairs.map((p, i) => (
        <span key={i} className="block">
          {p.thresholds.length ? `${p.thresholds.map((t) => fmtLine(t)).join(", ")}: ` : ""}
          {p.prices.length} prices, side not labelled
        </span>
      ))}
      <span className="block text-faint">Not shown as over or under</span>
    </span>
  );
}

type Cell = { bl: BookLine | null; observed_at: string | null; unlabelled: UnlabelledPair[] };
type RowSpec = { key: string; m: ParlayMarket; line: number | null; cells: Record<string, Cell>; model: ParlayModel | null; title: string };

function rowsFor(m: ParlayMarket, alternates: boolean): RowSpec[] {
  if (!alternates || !m.ladder?.length) {
    const cells: Record<string, Cell> = {};
    for (const [b, s] of Object.entries(m.books)) cells[b] = { bl: s.main_line, observed_at: s.observed_at, unlabelled: s.unlabelled_pairs ?? [] };
    return [{ key: `${m.market}`, m, line: m.main_line?.threshold ?? null, cells, model: m.model, title: m.short || statLabel(m.stat) }];
  }
  const ladder = m.ladder;
  const lines = [...new Set(ladder.map((r) => r.line))].sort((a, b) => a - b);
  return lines.map((ln) => {
    const cells: Record<string, Cell> = {};
    for (const r of ladder.filter((x) => x.line === ln)) cells[r.book] = { bl: r, observed_at: m.books[r.book]?.observed_at ?? null, unlabelled: [] };
    const model = ladder.find((r) => r.line === ln && r.model && r.model.prob !== null)?.model ?? null;
    return { key: `${m.market}-${ln}`, m, line: ln, cells, model, title: m.short || statLabel(m.stat) };
  });
}

function BookCell({ p, r, book, game }: { p: ParlayPlayer; r: RowSpec; book: string; game: ParlaySlateGame }) {
  const c = r.cells[book];
  if (!c || (!c.bl && !c.unlabelled.length)) return <span className="text-2xs text-faint">Not listed</span>;
  const g = { game_id: game.game_id, label: game.label };
  const bl = c.bl;
  const showLine = bl !== null && bl.line !== r.line;
  return (
    <span className="block">
      {showLine && bl && (
        <span className="block text-2xs font-semibold text-muted" data-testid="pp-book-line">
          {book} line {fmtLine(bl.line)}
        </span>
      )}
      {bl && (
        <span className="flex flex-wrap items-center gap-1.5 md:flex-nowrap">
          {(["over", "under"] as const).map((side) => {
            const leg = makePlayerLeg(p, r.m, book, bl, side, c.observed_at, g);
            const short = side === "over" ? "O" : "U";
            return <PriceButton key={side} leg={leg} sideText={short} what={`${p.name} ${side === "over" ? "Over" : "Under"} ${fmtLine(bl.line)} ${statLabel(r.m.stat)}, ${book}`} />;
          })}
        </span>
      )}
      <Unlabelled pairs={c.unlabelled} />
    </span>
  );
}

const statusWords = (p: ParlayPlayer) => {
  const out: { text: string; tone: "warn" | "ink" | "bad" }[] = [];
  const st = p.lineup_status?.status ?? null;
  const lt = lineupText(st);
  if (lt) out.push({ text: `${lt}${p.lineup_status?.role === "bench" ? ", bench" : p.lineup_status?.role === "starter" ? ", starter" : ""}`, tone: st === "confirmed" ? "ink" : "warn" });
  if (p.injury_status) out.push({ text: p.injury_status, tone: /out|doubtful/i.test(p.injury_status) ? "bad" : "warn" });
  return out;
};

/** The rows for one category: one row per market (per line on Alternates), the player named on the first. */
export function MarketRows({ players, game, books, category }: { players: ParlayPlayer[]; game: ParlaySlateGame; books: string[]; category: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const teams = { home: game.home.abbr, away: game.away.abbr };
  const cols = `minmax(176px,1.6fr) 92px ${books.map(() => "minmax(150px,1.1fr)").join(" ")} 116px 44px`;
  // The narrowest the grid can be: its fixed and minimum tracks, the 12px gaps between them and the 8px side padding.
  // From 768px the rows are a grid; where the column is narrower than this (tablets, and the middle column of the
  // three-column layout) the grid scrolls sideways inside this region instead of being cut off by the page.
  const minWidth = 176 + 92 + books.length * 150 + 116 + 44 + (books.length + 3) * 12 + 16;
  return (
    <div data-testid="pp-rows" role="region" aria-label="Markets by book" tabIndex={0} className="relative md:overflow-x-auto md:focus-visible:outline md:focus-visible:outline-2 md:focus-visible:outline-ink">
     <div className="md:min-w-[var(--minw)]" style={{ ["--minw" as string]: `${minWidth}px` }}>
      <div className="hidden items-end gap-x-3 border-b border-rule-2 bg-raised px-2 py-1.5 text-2xs font-semibold text-muted md:grid" style={{ gridTemplateColumns: cols }} aria-hidden>
        <span>Player</span>
        <span>Line</span>
        {books.map((b) => (
          <span key={b}>{b}</span>
        ))}
        <span>Model</span>
        <span />
      </div>
      <ul>
        {players.flatMap((p) => {
          const specs = p.markets.flatMap((m) => rowsFor(m, category === "alternates"));
          return specs.map((r, i) => {
            const key = `${p.player_id}-${r.key}`;
            const isOpen = open === key;
            const regionId = `pp-research-${key.replace(/[^a-zA-Z0-9-]/g, "")}`;
            const words = statusWords(p);
            return (
              <li key={key} className={cn("border-b", i === specs.length - 1 ? "border-line" : "border-transparent")} data-testid="pp-row" data-player-id={p.player_id} data-stat={r.m.stat}>
                <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 px-2 py-2 md:items-center md:gap-y-0 md:[grid-template-columns:var(--cols)]" style={{ ["--cols" as string]: cols }}>
                  <div className="order-1 flex min-w-0 items-center gap-2.5 md:order-none">
                    {i === 0 ? <PlayerAvatar name={p.name} src={p.headshot_url} size={36} /> : <span className="hidden w-9 shrink-0 md:block" aria-hidden />}
                    <div className="min-w-0">
                      {i === 0 && <div className="truncate text-sm font-bold text-ink">{p.name}</div>}
                      {i === 0 && (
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
                  <div className="order-2 max-w-[150px] justify-self-end text-right md:hidden">
                    <ModelCell md={r.model} teams={teams} />
                  </div>
                  <div className="order-3 flex items-baseline gap-2 self-center md:order-none md:block">
                    <span className="text-2xs font-semibold leading-tight text-muted [overflow-wrap:anywhere]">{r.title}</span>
                    {r.line !== null && <span className="num block text-base font-bold text-ink md:text-sm">{fmtLine(r.line)}</span>}
                  </div>
                  {books.map((b) => (
                    <div key={b} className="order-5 col-span-2 flex items-start gap-2 md:order-none md:col-span-1 md:block">
                      <span className="w-[76px] shrink-0 pt-3 text-2xs font-semibold text-muted md:hidden">{b}</span>
                      <BookCell p={p} r={r} book={b} game={game} />
                    </div>
                  ))}
                  <div className="hidden md:block">
                    <ModelCell md={r.model} teams={teams} />
                  </div>
                  <div className="order-4 justify-self-end md:order-none md:justify-self-auto">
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
                        for {p.name} {STAT_WORD[r.m.stat] ?? r.m.stat}
                      </span>
                      <ChevronDown className={cn("h-5 w-5 transition-transform", isOpen && "rotate-180")} aria-hidden />
                    </button>
                  </div>
                </div>
                {isOpen && (
                  <div id={regionId} role="region" aria-label={`${p.name}, ${STAT_WORD[r.m.stat] ?? r.m.stat} research`} className="border-t border-line bg-bg2 px-3 pb-5 pt-3 md:px-4" data-testid="pp-research">
                    <PlayerResearch playerId={p.player_id} stat={r.m.stat} gameId={game.game_id} name={p.name} teams={teams} />
                  </div>
                )}
              </li>
            );
          });
        })}
      </ul>
     </div>
    </div>
  );
}

/** Game lines (spread, total, moneyline): the edition's selections, each added to the slip by its selection id. */
function GameLines({ items, game }: { items: GameMarket[]; game: ParlaySlateGame }) {
  const teams = { home: game.home.abbr, away: game.away.abbr };
  const markets = [...new Set(items.map((x) => x.market))];
  const name = (m: string) => ({ spread: "Spread", total: "Total points", moneyline: "Moneyline" })[m] ?? m;
  return (
    <ul data-testid="pp-game-lines">
      {markets.map((mk) => (
        <li key={mk} className="grid gap-2 border-b border-line px-2 py-2.5 md:grid-cols-[180px_1fr] md:items-center" data-testid="pp-row" data-stat={mk}>
          <div className="text-sm font-bold text-ink">{name(mk)}</div>
          <div className="grid gap-2">
            {items
              .filter((x) => x.market === mk)
              .map((x) => {
                const leg = makeGameLeg(x, { game_id: game.game_id, label: game.label }, null);
                const what = legLabel(leg, teams);
                return (
                  <div key={x.selection_id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
                    <span className="flex items-center gap-2">
                      <PriceButton leg={leg} sideText={what} what={`${game.label} ${what}, ${x.book ?? "book not recorded"}`} />
                      <span className="text-2xs text-muted">{x.book}</span>
                    </span>
                    <ModelCell md={x.model} teams={teams} />
                  </div>
                );
              })}
          </div>
        </li>
      ))}
    </ul>
  );
}

function H({ children }: { children: React.ReactNode }) {
  return <h4 className="mb-1.5 border-b border-rule-2 pb-1 text-sm font-bold text-ink">{children}</h4>;
}

const WINDOW_LABEL: Record<string, string> = { season: "Season" };
/** Usage is held either as a fraction or as a percentage; it is shown as a percentage either way. */
const fmtUsage = (v: number) => `${(v <= 1 ? v * 100 : v).toFixed(1)}%`;

/** Research for one player and statistic: descriptive history, minutes, availability, the model's forecast and every book's observations. */
function PlayerResearch({ playerId, stat, gameId, name, teams }: { playerId: number; stat: string; gameId: string; name: string; teams: Teams }) {
  const r = useQuery({ queryKey: ["parlay", "research", playerId, stat], queryFn: () => api.parlayResearch(playerId, stat) });
  const c = useQuery({ queryKey: ["parlay", "compare", gameId, playerId, stat], queryFn: () => api.parlayCompare({ game_id: gameId, player_id: playerId, stat }) });
  const S = statLabel(stat);
  if (r.isPending) return <LoadingState label={`Loading ${name}'s research`} />;
  if (r.isError) return <ErrorState error={r.error} onRetry={() => void r.refetch()} title="Could not load this player's research" />;
  const d = r.data;
  const log = d.game_log.slice(0, 20);
  const mn = d.minutes;
  const lo = mn?.band_low ?? mn?.proj_min_low ?? null;
  const hi = mn?.band_high ?? mn?.proj_min_high ?? null;
  const lineup = d.lineup?.status ?? null;
  const sels = d.selections.filter((x) => x.prob !== null);
  return (
    <div className="grid gap-x-10 gap-y-6 lg:grid-cols-2 [&>*]:min-w-0">
      <h3 className="sr-only lg:col-span-2">
        {name}: {STAT_WORD[stat] ?? stat}
      </h3>
      <div className="grid min-w-0 content-start gap-6 [&>*]:min-w-0">
        <div>
          <H>Recent averages, {S}</H>
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="pp-windows">
              <caption className="sr-only">Average {S} by window, over appearances only</caption>
              <thead>
                <tr>
                  <th scope="col" className="text-left">Window</th>
                  <th scope="col" className="text-right">Average</th>
                  <th scope="col" className="text-right">Games</th>
                  <th scope="col" className="text-right">Range</th>
                </tr>
              </thead>
              <tbody>
                {d.averages.map((w) => (
                  <tr key={w.window} className="border-b border-line">
                    <th scope="row" className="py-1.5 text-left font-semibold">{WINDOW_LABEL[w.window] ?? w.window}</th>
                    <td className="num text-right font-bold">{w.mean === null ? <NA /> : fmtNum(w.mean)}</td>
                    <td className="num text-right">{w.n}</td>
                    <td className="num text-right">{w.min !== null && w.min !== undefined && w.max !== null && w.max !== undefined ? `${w.min}–${w.max}` : <NA />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-1.5 text-2xs text-muted" data-testid="pp-definition">
            {d.definition ?? "Windows count appearances only; a game the player did not play is not counted as zero."}
          </p>
          {d.missed_games && (
            <p className="mt-1 text-sm text-soft" data-testid="pp-dnp">
              Did not play: {d.missed_games.n_listed} team {d.missed_games.n_listed === 1 ? "game" : "games"} listed
              {d.missed_games.recent[0] ? `, most recently ${fmtDate(d.missed_games.recent[0].date) ?? d.missed_games.recent[0].date} (${d.missed_games.recent[0].reason ?? "reason not published"})` : ""}.
            </p>
          )}
          {/* the polling statement is in the page footer; the word "real-time" is not used on this page, even negated */}
          {d.notes?.filter((n) => !/real[- ]?time/i.test(n)).map((n) => (
            <p key={n} className="mt-1 text-2xs text-muted">
              {n}
            </p>
          ))}
        </div>
        <div>
          <H>Game log, last {log.length}</H>
          {log.length ? (
            <div className="max-h-[280px] overflow-auto" tabIndex={0} role="region" aria-label={`${name} game log`}>
              <table className="w-full text-sm" data-testid="pp-gamelog">
                <caption className="sr-only">
                  {name}: {S} by game, most recent first
                </caption>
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
              {mn?.proj_min !== null && mn?.proj_min !== undefined ? (
                <>
                  <span className="model font-bold">{fmtNum(mn.proj_min)}</span>{" "}
                  {lo !== null && hi !== null ? (
                    <span className="text-2xs text-faint">
                      [{fmtNum(lo)}–{fmtNum(hi)}]
                    </span>
                  ) : (
                    <span className="text-2xs text-faint">band not available</span>
                  )}
                  {mn.model && <span className="block text-2xs text-muted">{`${mn.model.name} ${mn.model.version} (${mn.model.status})`}</span>}
                </>
              ) : (
                <span className="text-muted">Not available</span>
              )}
            </dd>
            <dt className="text-muted">Usage rate</dt>
            <dd className="num" data-testid="pp-usage">
              {d.usage ? `${fmtUsage(d.usage.l10_mean)}, last ${d.usage.n} games` : <span className="text-muted">Not available</span>}
            </dd>
            <dt className="text-muted">Lineup</dt>
            <dd className={lineup === "confirmed" ? "text-ink" : "text-warn"}>
              {lineupText(lineup) ?? "Not available"}
              {d.lineup?.role ? `, ${d.lineup.role}` : ""}
            </dd>
            <dt className="text-muted">Availability</dt>
            <dd>
              {d.availability?.status ? (
                <>
                  <span className={cn("font-semibold", /out|doubtful|questionable/i.test(d.availability.status) ? "text-warn" : "text-ink")}>{d.availability.status}</span>
                  {d.availability.detail && <span className="text-muted"> ({d.availability.detail})</span>}
                  <span className="block text-2xs text-muted">
                    {d.availability.source}
                    {d.availability.source_published_at ? `, published ${fmtDateTimeET(d.availability.source_published_at)}` : d.availability.ingested_at ? `, read ${fmtDateTimeET(d.availability.ingested_at)}` : ""}
                  </span>
                </>
              ) : (
                <span className="text-muted">No injury report entry</span>
              )}
            </dd>
          </dl>
        </div>
        <div>
          <H>Model forecast</H>
          {d.model || sels.length ? (
            <div className="grid gap-1.5 text-sm" data-testid="pp-research-model">
              {d.model && (
                <p>
                  Projection <span className="model num font-bold">{d.model.projection === null ? "—" : fmtNum(d.model.projection)}</span> {S}
                  {d.model.p10 !== null && d.model.p90 !== null && (
                    <span className="num text-2xs text-faint">
                      {" "}
                      [{fmtNum(d.model.p10)}–{fmtNum(d.model.p90)}]
                    </span>
                  )}
                  {d.model.interval && <span className="block text-2xs text-muted">{d.model.interval}</span>}
                  {d.model.model && <span className="block text-2xs text-muted">{`${d.model.model.name} ${d.model.model.version} (${d.model.model.status})`}</span>}
                  {d.model.note && <span className="block text-2xs text-warn">{d.model.note}</span>}
                </p>
              )}
              {sels.map((x) => (
                <p key={x.selection_id ?? `${x.book}-${x.line}-${x.side}`}>
                  <span className="model num font-bold">{fmtPct(x.prob)}</span> <span className="num text-2xs text-faint">{fmtInterval(x.prob_low, x.prob_high) ?? "[—]"}</span>{" "}
                  <span className="text-soft">
                    {legLabel({ side: x.side, line: x.line, stat, market: `player_${stat}`, label: null }, teams)}
                    {x.book ? `, ${x.book}` : ""}
                    {x.classification ? `, ${classLabel(x.classification).toLowerCase()}` : ""}
                  </span>
                </p>
              ))}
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
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <caption className="sr-only">
                    Latest open observations per book for {name}, {S}
                  </caption>
                  <thead>
                    <tr>
                      <th scope="col" className="text-left">Book</th>
                      <th scope="col" className="text-left">Latest</th>
                      <th scope="col" className="text-right">Observed</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.data.books.map((b) => {
                      const tc = b.threshold_changes[b.threshold_changes.length - 1];
                      return (
                        <tr key={b.book} className="border-b border-line align-top">
                          <th scope="row" className="py-1.5 text-left font-semibold">
                            {b.book}
                            {!b.connected && <span className="block text-2xs font-normal text-warn">Not connected</span>}
                          </th>
                          <td className="py-1.5 text-left">
                            {b.latest.length ? (
                              b.latest.slice(0, 6).map((o) => (
                                <span key={o.id} className="block whitespace-nowrap">
                                  <span className={o.side === "unlabelled" ? "text-warn" : ""}>{obsText(o)}</span> <span className="num font-bold">{fmtPrice(o.price_american) ?? "—"}</span>
                                </span>
                              ))
                            ) : (
                              <span className="text-muted">{b.connected ? "Not listed" : "—"}</span>
                            )}
                            {b.latest.length > 6 && <span className="block text-2xs text-muted">and {b.latest.length - 6} more lines</span>}
                            {tc && (
                              <span className="block text-2xs text-muted">
                                Line moved to {fmtLine(tc.threshold) ?? "—"} at {fmtTimeET(tc.observed_at) ?? "—"}
                              </span>
                            )}
                          </td>
                          <td className="num whitespace-nowrap py-1.5 text-right">{b.observed_at ? fmtTimeET(b.observed_at) : <NA />}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <ul className="grid gap-1.5 text-2xs text-muted">
                {c.data.books.flatMap((b) => [
                  ...b.rules_text.map((t) => (
                    <li key={`${b.book}-r-${t}`}>
                      <span className="font-semibold text-ink">{b.book} rules:</span> {t}
                    </li>
                  )),
                  ...b.missing.map((x) => (
                    <li key={`${b.book}-m-${x}`}>
                      <span className="font-semibold text-ink">{b.book}:</span> {x}
                    </li>
                  )),
                ])}
              </ul>
              <p className="text-2xs text-muted">
                Combined quote: <span className="font-semibold text-ink">{c.data.combined_quote_label}</span>. Prices are polled observations with their timestamps; no combined or averaged price is computed.
              </p>
            </div>
          )}
        </div>
        <div>
          <H>Observed market history</H>
          {d.market_history.length ? (
            <div className="max-h-[240px] overflow-auto" tabIndex={0} role="region" aria-label={`${name} market history`}>
              <table className="w-full text-sm" data-testid="pp-history">
                <caption className="sr-only">
                  Observations of {name} {S} markets, newest first
                </caption>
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
                  {d.market_history.slice(0, 40).map((o) => (
                    <tr key={o.id} className="border-b border-line">
                      <td className="num py-1 text-left">{fmtTimeET(o.observed_at) ?? "—"}</td>
                      <td className="text-left">{o.book}</td>
                      <td className="text-left">{obsText(o)}</td>
                      <td className="num text-right font-semibold">{fmtPrice(o.price_american) ?? <NA />}</td>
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
  const q = useQuery({ queryKey: ["parlay", "markets", game.game_id, category], queryFn: () => api.parlayMarkets(game.game_id, category), placeholderData: (prev) => (prev && prev.game_id === game.game_id && prev.category === category ? prev : undefined) });
  if (q.isPending) return <LoadingState label="Loading markets" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Could not load the markets for this game" />;
  if (category === "game") {
    const gm = q.data.game_markets ?? [];
    if (!gm.length) return <EmptyState title="No game lines evaluated for this game." />;
    return <GameLines items={gm} game={game} />;
  }
  if (!q.data.players.length) return <EmptyState title="No markets in this category for this game.">The connected books list nothing here yet. Other categories may have markets.</EmptyState>;
  if (!books.length) return <EmptyState title="No book is switched on.">Switch on at least one connected book to see its prices.</EmptyState>;
  return <MarketRows players={q.data.players} game={game} books={books} category={category} />;
}
