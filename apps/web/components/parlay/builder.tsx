"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronLeft, ChevronUp, X } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { JarvisLauncher } from "@/components/jarvis/panel";
import { DateSelector } from "@/components/shell/date-selector";
import { DisclaimerText } from "@/components/shell/disclaimer";
import { NA } from "@/components/ui/na";
import { useReturnFocus } from "@/components/ui/sheet";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { panelId, tabId, Tabs } from "@/components/ui/tabs";
import { api, ApiError } from "@/lib/api";
import { useMe } from "@/lib/queries";
import { Button } from "@/components/ui/button";
import { DLink, useSelectedDate } from "@/lib/date";
import { fmtDate, fmtLine, fmtTimeET, statLabel } from "@/lib/format";
import type { ParlayCategory, ParlaySlateGame } from "@/lib/types";
import { BookFilters, GameHeader, GameList, GameStrip } from "./games";
import { MarketsView } from "./markets";
import { MySlipsView } from "./owner-slips";
import { BOOK_ORDER, bookOfProvider, fmtPrice, legLabel, teamsOf } from "./model";
import { ScannerView } from "./scanners";
import { SlipPanel } from "./slip";
import { SlipProvider, useSlip } from "./slip-store";

const VIEWS = [
  { id: "markets", label: "Game markets" },
  { id: "master_leg", label: "All player research" },
  { id: "top_one", label: "Top one per game" },
  { id: "top_two", label: "Top two per game" },
  { id: "compare", label: "Market comparison" },
  { id: "my_slips", label: "My slips" },
] as const;
type ViewId = (typeof VIEWS)[number]["id"];
const SCANNER_OF: Partial<Record<ViewId, string>> = { master_leg: "master_leg", top_one: "top_one", top_two: "top_two" };

// Short tab labels for the API's category ids; the API's own label is kept for screen readers when it differs.
const SHORT: Record<string, string> = { popular: "Popular", points: "Points", rebounds: "Rebounds", assists: "Assists", threes: "Threes", pra: "PRA", combos: "Combos", defense: "Defense", game: "Game", alternates: "Alternates" };
const DEFAULT_CATS: ParlayCategory[] = Object.entries(SHORT).map(([id, label]) => ({ id, label, available: true, count: 0 }));

const BOOKS_KEY = "gizer.parlay.books.v1";
function readBooks(): string[] | null {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(BOOKS_KEY) ?? "null");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : null;
  } catch {
    return null;
  }
}

function useDesktop(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1280px)");
    const set = () => setOn(mq.matches);
    set();
    mq.addEventListener("change", set);
    return () => mq.removeEventListener("change", set);
  }, []);
  return on;
}

// Several parameters can change in one event (choosing a game from a scanner view sets ?game= and clears ?view=).
// The address bar is not updated until the router has finished, so each setter in that event starts from the same
// pending copy instead of re-reading the old address and dropping the other's change.
let pendingParams: URLSearchParams | null = null;

/** URL state: ?game=, ?view=, ?cat= (and ?date=, owned by the date selector). */
function useParam(name: string): [string | null, (v: string | null) => void] {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const value = sp.get(name);
  const set = useCallback(
    (v: string | null) => {
      if (!pendingParams) {
        pendingParams = new URLSearchParams(window.location.search);
        queueMicrotask(() => {
          pendingParams = null;
        });
      }
      const next = pendingParams;
      if (v) next.set(name, v);
      else next.delete(name);
      const s = next.toString();
      router.replace(s ? `${pathname}?${s}` : pathname, { scroll: false });
    },
    [name, router, pathname],
  );
  return [value, set];
}

function Header() {
  return (
    <header className="z-30 border-b border-line bg-bg2 pt-[env(safe-area-inset-top)]" data-testid="pp-header">
      <div className="flex h-14 items-center gap-3 px-[var(--gutter)] md:h-16 md:gap-5">
        <DLink href="/" className="inline-flex min-h-[44px] shrink-0 items-center gap-1 rounded pr-1 text-ink hover:bg-raised" data-testid="pp-back" aria-label="Back to GIZER NBA">
          <ChevronLeft className="h-5 w-5" aria-hidden />
          <span className="inline-flex items-baseline gap-1 text-[1.25rem] leading-none md:text-[1.375rem]" style={{ fontStretch: "62%" }}>
            <span className="font-black">GIZER</span>
            <span className="font-normal">NBA</span>
          </span>
        </DLink>
        <span className="hidden h-7 w-px bg-line sm:block" aria-hidden />
        <h1 className="min-w-0 truncate text-[1.25rem] font-extrabold leading-none text-ink md:text-[1.5rem]" style={{ fontStretch: "70%" }}>
          Parlay Builder
        </h1>
        <div className="hidden md:block">
          <DateSelector />
        </div>
        <div className="ml-auto flex items-center gap-3">
          <DLink href="/builder" className="link hidden min-h-[44px] items-center text-sm lg:inline-flex">
            Research Builder
          </DLink>
          <JarvisLauncher />
        </div>
      </div>
    </header>
  );
}

/** Market comparison for the selected game: every book side by side, as observed. Nothing is combined. */
function ComparisonView({ game, books, allBooks, gameLabels, onOpenGame }: { game: ParlaySlateGame; books: string[]; allBooks: { book: string; connected: boolean; note: string | null }[]; gameLabels: Record<string, string>; onOpenGame: (id: string) => void }) {
  const q = useQuery({ queryKey: ["parlay", "markets", game.game_id, "popular"], queryFn: () => api.parlayMarkets(game.game_id, "popular") });
  return (
    <div className="grid gap-8 [&>*]:min-w-0">
      <section aria-labelledby="cmp-title">
        <div className="mb-2 border-b-2 border-ink pb-1.5">
          <h2 id="cmp-title" className="h-section">
            Books side by side, {game.label}
          </h2>
          <p className="text-sm text-muted">The popular markets for this game, each book as it was last observed. No combined or averaged price.</p>
        </div>
        {q.isPending ? (
          <LoadingState label="Loading the comparison" />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : !q.data.players.length ? (
          <EmptyState title="No markets to compare for this game." />
        ) : (
          <div className="overflow-x-auto" role="region" aria-label="Book comparison table" tabIndex={0}>
            <table className="w-full min-w-[640px] text-sm" data-testid="pp-compare-table">
              <caption className="sr-only">Latest observed price per book for {game.label}</caption>
              <thead>
                <tr>
                  <th scope="col" className="text-left">Player</th>
                  <th scope="col" className="text-left">Market</th>
                  {allBooks.map((b) => (
                    <th key={b.book} scope="col" className="text-left">
                      {b.book}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {q.data.players.flatMap((p) =>
                  p.markets.map((m, i) => (
                    <tr key={`${p.player_id}-${m.market}-${i}`} className="border-b border-line align-top">
                      <th scope="row" className="py-2 text-left font-semibold">
                        {p.name}
                      </th>
                      <td className="py-2 text-left">
                        {m.short || statLabel(m.stat)} <span className="num font-bold">{m.main_line ? fmtLine(m.main_line.threshold) : ""}</span>
                      </td>
                      {allBooks.map((b) => {
                        if (!b.connected) return <td key={b.book} className="py-2 text-2xs text-warn">Not connected</td>;
                        if (!books.includes(b.book)) return <td key={b.book} className="py-2 text-2xs text-faint">Hidden by filter</td>;
                        const bs = m.books[b.book];
                        const ml = bs?.main_line ?? null;
                        const unl = bs?.unlabelled_pairs ?? [];
                        if (!bs || (!ml && !unl.length)) return <td key={b.book} className="py-2 text-2xs text-faint">Not listed</td>;
                        return (
                          <td key={b.book} className="py-2">
                            {ml && (
                              <>
                                <span className="block whitespace-nowrap">
                                  <span className="text-soft">Over {fmtLine(ml.line)}</span> <span className="num font-bold">{fmtPrice(ml.over) ?? <NA />}</span>
                                </span>
                                <span className="block whitespace-nowrap">
                                  <span className="text-soft">Under {fmtLine(ml.line)}</span> <span className="num font-bold">{fmtPrice(ml.under) ?? <NA />}</span>
                                </span>
                              </>
                            )}
                            {unl.length > 0 && <span className="block text-2xs text-warn">{unl.length} {unl.length === 1 ? "pair" : "pairs"}, side not labelled</span>}
                            {bs.n_lines > 1 && <span className="block text-2xs text-muted">{bs.n_lines} lines listed</span>}
                            <span className="num block text-2xs text-muted">observed {fmtTimeET(bs.observed_at) ?? "—"}</span>
                          </td>
                        );
                      })}
                    </tr>
                  )),
                )}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <ScannerView scannerId="market_coverage" title="Market coverage scanner" gameLabels={gameLabels} onOpenGame={onOpenGame} />
    </div>
  );
}

/** Owner only: one on-demand FanDuel fetch for this game through The Odds API. The API states why when it cannot. */
function FanDuelFetch({ game, connected }: { game: ParlaySlateGame; connected: boolean }) {
  const me = useMe();
  const qc = useQueryClient();
  const date = useSelectedDate();
  const m = useMutation({
    mutationFn: () => api.parlayOddsApiRefresh(game.game_id),
    onSuccess: (r) => {
      if (r.available) {
        void qc.invalidateQueries({ queryKey: ["parlay", "markets", game.game_id] });
        void qc.invalidateQueries({ queryKey: ["parlay", "slate"] });
      }
    },
  });
  // Every game of the slate not yet started, one request each. The API refuses before spending a credit when the
  // month's credits do not cover them all, and says so.
  const all = useMutation({
    mutationFn: () => api.parlayOddsApiRefreshAll(date),
    onSuccess: (r) => {
      if (r.available) void qc.invalidateQueries({ queryKey: ["parlay"] });
    },
  });
  if (me.data?.user.role !== "owner") return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm" data-testid="pp-fanduel">
      <Button size="sm" onClick={() => m.mutate()} disabled={m.isPending || all.isPending} data-testid="pp-fanduel-fetch">
        {m.isPending ? "Fetching…" : "Fetch FanDuel prices"}
      </Button>
      <Button size="sm" variant="outline" onClick={() => all.mutate()} disabled={all.isPending || m.isPending || !connected} title={connected ? undefined : "FanDuel is not connected"} data-testid="pp-fanduel-fetch-all">
        {all.isPending ? "Fetching all games…" : "Fetch FanDuel for all games"}
      </Button>
      {!connected && <span className="basis-full text-2xs text-muted" data-testid="pp-fanduel-all-off">All games: not available while FanDuel is not connected (enter The Odds API key in Settings).</span>}
      {all.data && (
        <p role="status" className={all.data.available ? "basis-full text-ink" : "basis-full text-warn"} data-testid="pp-fanduel-all-result">
          {all.data.available
            ? `All games: ${all.data.games_fetched ?? 0} of ${all.data.games.length} fetched, about ${all.data.credits_estimated ?? 0} credits used, ${all.data.credits_remaining ?? "an unknown number of"} left this month. ${all.data.note ?? ""}`
            : `All games not fetched: ${all.data.reason ?? "the server gave no reason."}${all.data.credits_needed !== undefined ? ` (${all.data.credits_remaining ?? 0} credits left, ${all.data.credits_needed} needed)` : ""}`}
        </p>
      )}
      {all.error && (
        <p role="alert" className="basis-full text-bad">
          All games not fetched: {all.error instanceof ApiError ? all.error.message : "the request failed."}
        </p>
      )}
      {!m.data && !m.error && <span className="text-2xs text-muted">{connected ? "One request for this game, within the free monthly credit cap." : "FanDuel is not connected; the server will say why."}</span>}
      {m.data && (
        <span role="status" className={m.data.available ? "text-ink" : "text-warn"} data-testid="pp-fanduel-result">
          {m.data.available ? `Fetched: ${m.data.observations ?? m.data.odds_rows_appended ?? 0} observations stored${m.data.credits_estimated !== undefined ? `, about ${m.data.credits_estimated} credits used` : ""}.` : `Not fetched: ${m.data.reason ?? "the server gave no reason."}`}
        </span>
      )}
      {m.error && (
        <span role="alert" className="text-bad">
          Not fetched: {m.error instanceof ApiError ? m.error.message : "the request failed."}
        </span>
      )}
    </div>
  );
}

function SlipBar({ onOpen, open }: { onOpen: () => void; open: boolean }) {
  const slip = useSlip();
  const n = slip.legs.length;
  // Three states on a phone (Project Pocket): the bar, the bar with its legs listed above it while the owner keeps
  // browsing markets (not modal), and the full review dialog.
  const [peek, setPeek] = useState(false);
  useEffect(() => {
    if (n === 0) setPeek(false);
  }, [n]);
  return (
    <div className="fixed inset-x-0 bottom-[var(--tabbar-total)] z-40 border-t-2 border-ink bg-bg2 px-[var(--gutter)] pb-2 pt-2 lg:pb-[max(0.5rem,env(safe-area-inset-bottom))] xl:hidden" data-testid="slip-bar" data-peek={peek ? "1" : "0"}>
      {peek && n > 0 && (
        <ul id="slip-peek" aria-label="Legs on the slip" className="mb-2 max-h-[38dvh] divide-y divide-line overflow-y-auto overscroll-contain" data-testid="slip-peek">
          {slip.legs.map((l) => {
            const what = legLabel(l, teamsOf(l.game_label));
            return (
              <li key={l.key} className="flex min-h-[48px] items-center gap-3 py-1">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-ink">{l.player_name}</span>
                  <span className="block truncate text-xs text-muted">
                    {what}, {l.book}
                  </span>
                </span>
                <button type="button" onClick={() => slip.remove(l.key)} aria-label={`Remove ${l.player_name} ${what}`} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded text-ink hover:bg-raised" data-testid="slip-peek-remove">
                  <X className="h-5 w-5" aria-hidden />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="flex items-stretch gap-2">
        {n > 0 && (
          <button type="button" onClick={() => setPeek((v) => !v)} aria-expanded={peek} aria-controls="slip-peek" aria-label={peek ? "Hide the legs" : "Show the legs"} className="inline-flex min-h-[48px] w-12 shrink-0 items-center justify-center rounded border-2 border-ink bg-bg2 text-ink" data-testid="slip-peek-toggle">
            {peek ? <ChevronDown className="h-5 w-5" aria-hidden /> : <ChevronUp className="h-5 w-5" aria-hidden />}
          </button>
        )}
        <button type="button" onClick={onOpen} aria-haspopup="dialog" aria-expanded={open} className="flex min-h-[48px] min-w-0 flex-1 items-center justify-between gap-3 rounded bg-ink px-4 text-bg2" data-testid="slip-bar-open">
          <span className="text-base font-bold">
            Slip · {n} {n === 1 ? "leg" : "legs"}
          </span>
          <span className="text-sm font-semibold">{n ? "Review" : "Open"}</span>
        </button>
      </div>
    </div>
  );
}

function Workspace() {
  const date = useSelectedDate();
  const desktop = useDesktop();
  const [gameParam, setGame] = useParam("game");
  const [viewParam, setView] = useParam("view");
  const [catParam, setCat] = useParam("cat");
  const view: ViewId = (VIEWS.find((v) => v.id === viewParam)?.id ?? "markets") as ViewId;
  const category = catParam ?? "popular";
  const [slipOpen, setSlipOpen] = useState(false);
  const returnFocus = useReturnFocus(slipOpen);

  const slate = useQuery({ queryKey: ["parlay", "slate", date ?? "today"], queryFn: () => api.parlaySlate(date) });
  const games = useMemo(() => slate.data?.games ?? [], [slate.data]);
  const gameLabels = useMemo(() => Object.fromEntries(games.map((g) => [g.game_id, g.label])), [games]);
  const game = games.find((g) => g.game_id === gameParam) ?? games[0] ?? null;
  const providers = useMemo(() => slate.data?.providers ?? [], [slate.data]);
  const connected = useMemo(() => providers.filter((p) => p.connected).map((p) => bookOfProvider(p.name)), [providers]);
  const [bookPref, setBookPref] = useState<string[] | null>(null);
  useEffect(() => setBookPref(readBooks()), []);
  const books = useMemo(() => BOOK_ORDER.filter((b) => connected.includes(b) && (bookPref === null || bookPref.includes(b))), [connected, bookPref]);
  const toggleBook = (b: string) => {
    const next = books.includes(b) ? books.filter((x) => x !== b) : [...books, b];
    setBookPref(next);
    try {
      window.localStorage.setItem(BOOKS_KEY, JSON.stringify(next));
    } catch {
      // storage unavailable; the filter lasts for this visit
    }
  };
  const allBooks = BOOK_ORDER.map((b) => {
    const p = providers.find((x) => bookOfProvider(x.name) === b);
    return { book: b, connected: Boolean(p?.connected), note: p?.note ?? null };
  });

  const markets = useQuery({ queryKey: ["parlay", "markets", game?.game_id, category], queryFn: () => api.parlayMarkets(game!.game_id, category), enabled: Boolean(game) && view === "markets" });
  const cats = (markets.data?.categories?.length ? markets.data.categories : DEFAULT_CATS).map((c) => ({ id: c.id, label: SHORT[c.id] ?? c.label, count: markets.data ? c.count : undefined, disabled: markets.data ? !c.available : false, hint: [SHORT[c.id] && SHORT[c.id] !== c.label ? `(${c.label})` : "", markets.data && !c.available ? "not available for this game" : ""].filter(Boolean).join(", ") || undefined }));

  const selectGame = (id: string) => {
    setGame(id);
    if (view !== "markets" && view !== "compare") setView(null);
  };

  const left = (
    <>
      <section aria-labelledby="pp-games-title" className="grid gap-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 id="pp-games-title" className="h-sub">
            Games
          </h2>
          <span className="text-sm text-muted">{slate.data ? (fmtDate(slate.data.date, { weekday: true }) ?? slate.data.date) : ""}</span>
        </div>
        {slate.isPending ? (
          <LoadingState label="Loading the slate" />
        ) : slate.isError ? (
          <ErrorState error={slate.error} onRetry={() => void slate.refetch()} title="Could not load the slate" />
        ) : games.length === 0 ? (
          <EmptyState title="No games on this date." />
        ) : (
          <GameList games={games} selected={game?.game_id ?? null} onSelect={selectGame} books={books} />
        )}
        <p className="text-2xs text-muted">Scores and statuses are polled observations. Counts are open markets per book.</p>
      </section>
      {providers.length > 0 && (
        <div className="mt-6">
          <BookFilters providers={providers} enabled={books} onToggle={toggleBook} />
        </div>
      )}
    </>
  );

  const content = view === "my_slips" ? (
    <MySlipsView />
  ) : !game ? null : view === "markets" ? (
    <div className="grid gap-4 [&>*]:min-w-0">
      <GameHeader g={game} />
      <FanDuelFetch game={game} connected={Boolean(providers.find((p) => bookOfProvider(p.name) === "FanDuel")?.connected)} />
      <Tabs items={cats} value={category} onChange={(c) => setCat(c === "popular" ? null : c)} label="Market categories" scroll size="sm" tight idBase="pp-cat" />
      <div role="tabpanel" id={panelId("pp-cat")} aria-labelledby={tabId("pp-cat", category)} data-testid="pp-cat-panel">
        {cats.find((c) => c.id === category)?.disabled ? <EmptyState title={`No ${cats.find((c) => c.id === category)?.label ?? category} markets for this game.`}>Choose another category.</EmptyState> : <MarketsView game={game} category={category} books={books} />}
      </div>
    </div>
  ) : view === "compare" ? (
    <div className="grid gap-4 [&>*]:min-w-0">
      <GameHeader g={game} />
      <ComparisonView game={game} books={books} allBooks={allBooks} gameLabels={gameLabels} onOpenGame={(id) => { setGame(id); setView(null); }} />
    </div>
  ) : (
    <ScannerView key={view} scannerId={SCANNER_OF[view] ?? "master_leg"} title={VIEWS.find((v) => v.id === view)?.label ?? ""} date={date} gameLabels={gameLabels} onOpenGame={(id) => { setGame(id); setView(null); }} />
  );

  return (
    <div className="flex min-h-dvh flex-col xl:h-dvh">
      <a href="#main" className="absolute left-4 top-[-80px] z-[100] rounded bg-ink px-4 py-3 font-semibold text-bg2 focus:top-3" data-testid="skip-link">
        Skip to content
      </a>
      <Header />
      {/* phones and tablets: date and a game strip that stay at the top */}
      <div className="sticky top-0 z-20 min-h-[109px] border-b border-line bg-bg2 md:min-h-[60px] xl:hidden" data-testid="pp-sticky">
        <div className="px-[var(--gutter)] py-0.5 md:hidden">
          <DateSelector />
        </div>
        {games.length > 0 && <GameStrip games={games} selected={game?.game_id ?? null} onSelect={selectGame} />}
      </div>
      <div className="flex-1 xl:grid xl:min-h-0 xl:grid-cols-[272px_minmax(0,1fr)_352px] 2xl:grid-cols-[304px_minmax(0,1fr)_400px]">
        <aside className="hidden overflow-y-auto border-r border-line bg-bg2 px-4 py-4 xl:block" aria-label="Games and books" data-testid="pp-left">
          {left}
        </aside>
        <main id="main" tabIndex={-1} className="min-h-[100dvh] min-w-0 px-[var(--gutter)] pb-[calc(var(--tabbar-total)+6rem)] pt-4 focus:outline-none xl:min-h-0 xl:overflow-y-auto xl:px-6 xl:pb-8" data-testid="pp-main">
          <div className="flex items-end gap-4 border-b border-line">
            <Tabs items={VIEWS.map((v) => ({ id: v.id, label: v.label }))} value={view} onChange={(v) => setView(v === "markets" ? null : v)} label="Workspace" scroll size="sm" tight idBase="pp-view" className="min-w-0 flex-1 border-b-0" />
            <DLink href="/builder" className="link mb-2.5 hidden shrink-0 text-sm md:inline-flex lg:hidden">
              Research Builder
            </DLink>
          </div>
          <div role="tabpanel" id={panelId("pp-view")} aria-labelledby={tabId("pp-view", view)} className="min-h-[100dvh] pt-4 xl:min-h-0" data-testid="pp-view-panel">
            {view === "my_slips" ? content : slate.isPending ? <LoadingState label="Loading the slate" /> : slate.isError ? <ErrorState error={slate.error} onRetry={() => void slate.refetch()} title="Could not load the slate" /> : games.length === 0 ? <EmptyState title="No games on this date.">Pick another date with the date control.</EmptyState> : content}
          </div>
          {/* phones: book filters below the rows */}
          {providers.length > 0 && (
            <details className="mt-8 border-t border-line pt-2 xl:hidden" data-testid="pp-books-mobile">
              <summary className="min-h-[44px] cursor-pointer py-2.5 text-sm font-semibold text-ink">Books and connections</summary>
              <BookFilters providers={providers} enabled={books} onToggle={toggleBook} />
            </details>
          )}
          <p className="mt-4 text-sm md:hidden">
            <DLink href="/builder" className="link">
              Open the Research Builder
            </DLink>
          </p>
          <footer className="mt-10 border-t border-line pt-4 text-sm text-faint">
            <DisclaimerText className="max-w-[70ch]" />
            <p className="mt-1">Prices are polled observations with their timestamps. Model estimates are shown in orange.</p>
          </footer>
        </main>
        {desktop && (
          <aside className="overflow-y-auto border-l border-line bg-bg2 px-5 py-4" aria-label="Research slip" data-testid="pp-right">
            <SlipPanel onOpenMySlips={() => setView("my_slips")} />
          </aside>
        )}
      </div>
      {!desktop && <SlipBar open={slipOpen} onOpen={() => setSlipOpen(true)} />}
      {!desktop && (
        <Dialog.Root open={slipOpen} onOpenChange={setSlipOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/40" />
            <Dialog.Content aria-describedby={undefined} onCloseAutoFocus={returnFocus} className="fixed inset-0 z-50 flex flex-col bg-bg2 pt-[env(safe-area-inset-top)] focus:outline-none md:left-auto md:w-[440px] md:border-l md:border-line md:shadow-sheet" data-testid="slip-dialog">
              <div className="flex items-center justify-between gap-3 border-b-2 border-ink py-1.5 pl-4 pr-1.5">
                <Dialog.Title className="h-sub">Research slip</Dialog.Title>
                <Dialog.Close aria-label="Close the slip" className="inline-flex h-11 w-11 items-center justify-center rounded text-ink hover:bg-raised" data-testid="slip-dialog-close">
                  <X className="h-5 w-5" aria-hidden />
                </Dialog.Close>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
                <SlipPanel
                  heading={false}
                  beforeJarvis={(go) => {
                    setSlipOpen(false);
                    window.setTimeout(go, 50);
                  }}
                  onOpenMySlips={() => {
                    setSlipOpen(false);
                    setView("my_slips");
                  }}
                />
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </div>
  );
}

export function ParlayBuilder() {
  return (
    <SlipProvider>
      <Workspace />
    </SlipProvider>
  );
}
