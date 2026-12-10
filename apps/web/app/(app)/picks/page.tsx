"use client";

import { Clamp } from "@/components/ui/clamp";
import { useEffect, useState } from "react";
import { ProbScaleKey } from "@/components/prob";
import { SelectionHead, SelectionRow, SelectionsByGame } from "@/components/selection-row";
import { Input, Select } from "@/components/ui/field";
import { Pagination } from "@/components/ui/pagination";
import { PageHeader, Panel } from "@/components/ui/panel";
import { EmptyState, QueryView } from "@/components/ui/states";
import { Tabs } from "@/components/ui/tabs";
import { useSelectedDate } from "@/lib/date";
import { fmtDateTimeET, titleCase } from "@/lib/format";
import { useGames, useSelections } from "@/lib/queries";
import { useDebounced } from "@/lib/use-debounced";
import { StatBoards } from "@/components/stat-boards";
import { SLIP_READY_EMPTY, SlipReadyFilter, slipReadyParam, type SlipReady } from "@/components/slip-ready";

const LIMIT = 25;
const TABS = [
  ["ranked", "Top picks", "No selection qualified for this slate. That is a valid research outcome."],
  ["by_stat", "By stat", ""],
  ["qualified", "Qualified (all)", "No selection qualified for this slate."],
  ["watchlist", "Watchlist", "Nothing is on the watchlist for this slate."],
  ["stale", "Stale", "No selection is stale. Selections become stale only when a freshness check fails."],
  ["insufficient_evidence", "Insufficient", "No selection was set aside for insufficient information."],
  ["rejected", "Rejected", "No selection was rejected."],
] as const;

export default function PicksPage() {
  const date = useSelectedDate();
  const [tab, setTab] = useState<string>("ranked");
  const [text, setText] = useState("");
  const [game, setGame] = useState("");
  const [offset, setOffset] = useState(0);
  const [slipReady, setSlipReady] = useState<SlipReady>("");
  const search = useDebounced(text.trim(), 300);
  // Another date is another slate: the page position and the chosen game belong to the old one.
  useEffect(() => {
    setOffset(0);
    setGame("");
  }, [date]);
  const games = useGames(date);
  const ranked = tab === "ranked";
  const byStat = tab === "by_stat";
  // Top picks: the API's ranked view (at most five per game). Every other tab is paged, 25 at a time.
  const q = useSelections(
    ranked || byStat
      ? { date, ranked: true, q: search || undefined, game_id: game || undefined, limit: 200, slip_ready: ranked ? slipReadyParam(slipReady) : undefined }
      : { date, classification: tab, q: search || undefined, game_id: game || undefined, limit: LIMIT, offset },
  );
  const counts = q.data?.counts;
  const count = (id: string) => (!counts || id === "by_stat" ? null : id === "qualified" ? (counts.high_confidence ?? 0) + (counts.standard ?? 0) : (counts[id] ?? 0));
  const reset = () => setOffset(0);
  const meta = TABS.find((t) => t[0] === tab) ?? TABS[0];

  return (
    <div className="space-y-6 md:space-y-9">
      <PageHeader
        title="Top Picks"
        sub="One main line per player and stat, the line the market prices closest to even. Qualified picks the model puts at 55% or higher, best value over the price first, at most five per game. Other tabs page through every evaluated line."
        right={
          // Always present at a fixed minimum height: when the edition arrives nothing below it moves.
          <p className="min-h-[2.75rem] max-w-[44ch] text-sm text-muted" data-testid="picks-edition">
            <span className="slot mr-2 text-ink">Paper research only</span>
            {q.data?.edition
              ? `${titleCase(q.data.edition.kind)} edition v${q.data.edition.version}, published ${fmtDateTimeET(q.data.edition.published_at) ?? "—"}.`
              : q.data
                ? "No edition published for this date."
                : "Reading the latest edition…"}
          </p>
        }
      />
      <Tabs label="Selection view" scroll value={tab} onChange={(v) => { setTab(v); reset(); }} items={TABS.map(([id, label]) => ({ id, label, count: count(id) }))} />
      {(ranked || byStat) && (
        <div className="grid gap-1">
          <SlipReadyFilter value={slipReady} onChange={setSlipReady} />
          <Clamp className="max-w-[70ch] text-xs text-muted">Your slip-size floors applied to the model estimate: every leg of a 3–4 leg slip at 80% or more (78–79% only when the interval, evidence and sample clearly back it), every leg of a 6 leg slip at 90% or more. A floor is not a top-pick rule and not advice.</Clamp>
        </div>
      )}
      {byStat ? (
        <StatBoards date={date} slipReady={slipReady} />
      ) : (
      <>
      <div className="grid grid-cols-2 gap-3 sm:max-w-xl">
        <label>
          <span className="sr-only">Search selections</span>
          <Input type="search" placeholder="Search player, team or market" value={text} onChange={(e) => { setText(e.target.value); reset(); }} data-testid="picks-search" />
        </label>
        <label>
          <span className="sr-only">Game</span>
          <Select value={game} onChange={(e) => { setGame(e.target.value); reset(); }}>
            <option value="">All games</option>
            {(games.data?.games ?? []).map((g) => (
              <option key={g.id} value={g.id}>{g.label}</option>
            ))}
          </Select>
        </label>
      </div>
      <Panel title={meta[1]} right={q.data ? <span className="num">{q.data.items.length} shown · {q.data.total} matching</span> : undefined}>
        <QueryView query={q} rows={6}>
          {(d) =>
            !d.edition ? (
              <EmptyState title="No research edition has been published for this date.">
                Selections appear here after the first edition of the day is published.
              </EmptyState>
            ) : d.items.length === 0 ? (
              ranked && slipReady && !search && !game ? (
                <EmptyState title={SLIP_READY_EMPTY[slipReady]}>Most slates have none. Zero is a valid outcome; choose All to see every top pick.</EmptyState>
              ) : (
                <EmptyState title={search || game ? "No selection matches these filters." : meta[2]} />
              )
            ) : ranked ? (
              <>
                <SelectionsByGame items={d.items} perGame={5} />
                <ProbScaleKey className="mt-5" />
              </>
            ) : (
              <>
                <SelectionHead />
                <ul data-testid="picks-list">
                  {d.items.map((s) => (
                    <SelectionRow key={s.id} s={s} />
                  ))}
                </ul>
                <Pagination offset={offset} limit={LIMIT} total={d.total} onChange={setOffset} />
              </>
            )
          }
        </QueryView>
      </Panel>
      </>
      )}
    </div>
  );
}
