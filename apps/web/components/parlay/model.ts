// Parlay Pro: client-side shapes and pure helpers. Nothing here computes a probability or a price:
// it only names, groups and formats what the API returned.

import { fmtAmerican, fmtLine, statLabel } from "@/lib/format";
import type { BookLine, GameMarket, MarketObservation, ParlayMarket, ParlayModel, ParlayPlayer, ParlayProviderStatus, SlipLegRef } from "@/lib/types";

/** A leg of the research slip, kept in this browser. Everything in it was copied from an API response. */
export type SlipLeg = {
  key: string;
  /** a player-stat quote is sent as its observation (the API matches it to a selection); a game line as its selection */
  market_observation_id: number | null;
  /** the edition's selection for exactly this book, line and side, when the API listed one (shown, not trusted) */
  selection_id: number | null;
  game_id: string;
  game_label: string;
  player_id: number | null;
  player_name: string;
  team_abbr: string | null;
  market: string;
  stat: string | null;
  book: string;
  side: string;
  line: number | null;
  price_american: number | null;
  /** when the book's prices were observed; null for a leg loaded from a saved slip */
  observed_at: string | null;
  /** a label the API gave the leg (saved slips, game lines) */
  label?: string | null;
};

export const BOOK_ORDER = ["DraftKings", "Kalshi", "FanDuel", "Fanatics"];

/** The book a provider status row describes ("DraftKings (via ESPN public data)" describes DraftKings). */
export function bookOfProvider(name: string): string {
  return BOOK_ORDER.find((b) => name === b || name.startsWith(`${b} `)) ?? name;
}
export function providerFor(book: string, providers: ParlayProviderStatus[] | undefined): ParlayProviderStatus | undefined {
  return providers?.find((p) => bookOfProvider(p.name) === book);
}

export const fmtPrice = (v: number | null | undefined): string | null => fmtAmerican(v);

const sideWord = (side: string) => ({ over: "Over", under: "Under", yes: "Yes", no: "No", home: "Home", away: "Away" })[side] ?? side;

/** "Over 24.5 PTS", "ORL +2.5", "DET moneyline", "Over 213.5". */
export function legLabel(l: Pick<SlipLeg, "side" | "line" | "stat" | "market" | "label">, teams?: { home?: string | null; away?: string | null }): string {
  if (l.market === "spread" || l.market === "moneyline") {
    const team = (l.side === "home" ? teams?.home : l.side === "away" ? teams?.away : null) ?? sideWord(l.side);
    if (l.market === "moneyline") return `${team} moneyline`;
    return `${team} ${l.line === null ? "—" : `${l.line > 0 ? "+" : ""}${fmtLine(l.line)}`}`;
  }
  const t = fmtLine(l.line) ?? "—";
  const stat = l.stat ? ` ${statLabel(l.stat)}` : l.market === "total" ? " points" : "";
  return `${sideWord(l.side)} ${t}${stat}`;
}

/** Short side text for an observation in a history table: "Over 24.5", "Yes 25+", "Side not labelled 5.5". */
export function obsText(o: Pick<MarketObservation, "side" | "threshold" | "comparator" | "contract" | "line">): string {
  const t = fmtLine(o.threshold);
  if (o.side === "unlabelled") return `Side not labelled${t ? ` ${t}` : ""}`;
  if (o.contract === "milestone") return `${t ?? "—"}+`;
  if (o.side === "yes" || o.side === "no") return `${sideWord(o.side)} ${t ?? "—"}${o.comparator === "gte" ? "+" : ""}`;
  return `${sideWord(o.side)} ${fmtLine(o.line ?? o.threshold) ?? "—"}`;
}

export function teamsOf(gameLabel: string): { away: string | null; home: string | null } {
  const m = gameLabel.match(/^\s*(\S+)\s*@\s*(\S+)\s*$/);
  return m ? { away: m[1] ?? null, home: m[2] ?? null } : { away: null, home: null };
}

/** The model forecast that is for exactly this book, line and side (the API's own matching, shown only). */
export function modelFor(m: ParlayMarket, book: string, line: number, side: "over" | "under"): ParlayModel | null {
  const md = m.model;
  if (md && md.book === book && md.line === line && md.side === side) return md;
  const row = m.ladder?.find((r) => r.book === book && r.line === line && r.model?.side === side);
  return row?.model ?? null;
}

export function makePlayerLeg(p: ParlayPlayer, m: ParlayMarket, book: string, bl: BookLine, side: "over" | "under", observedAt: string | null, game: { game_id: string; label: string }): SlipLeg | null {
  const id = bl.observation_ids[side];
  if (id === undefined) return null;
  return {
    key: `obs-${id}`,
    market_observation_id: id,
    selection_id: modelFor(m, book, bl.line, side)?.selection_id ?? null,
    game_id: game.game_id,
    game_label: game.label,
    player_id: p.player_id,
    player_name: p.name,
    team_abbr: p.team_abbr,
    market: m.market,
    stat: m.stat,
    book,
    side,
    line: bl.line,
    price_american: bl[side],
    observed_at: observedAt,
  };
}

export function makeGameLeg(g: GameMarket, game: { game_id: string; label: string }, observedAt: string | null): SlipLeg {
  return {
    key: `sel-${g.selection_id}`,
    market_observation_id: null,
    selection_id: g.selection_id,
    game_id: game.game_id,
    game_label: game.label,
    player_id: null,
    player_name: game.label,
    team_abbr: null,
    market: g.market,
    stat: null,
    book: g.book ?? "Book not recorded",
    side: g.side,
    line: g.line,
    price_american: g.price_american,
    observed_at: observedAt,
    label: g.label,
  };
}

export const legRef = (l: SlipLeg): SlipLegRef => (l.market_observation_id !== null ? { market_observation_id: l.market_observation_id } : { selection_id: l.selection_id as number });

export function isSlipLeg(v: unknown): v is SlipLeg {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  const hasRef = typeof o.market_observation_id === "number" || typeof o.selection_id === "number";
  return typeof o.key === "string" && hasRef && typeof o.game_id === "string" && typeof o.book === "string" && typeof o.side === "string";
}

export const LINEUP_TEXT: Record<string, string> = { confirmed: "Confirmed", projected: "Projected — not official", unknown: "Lineup not known" };
export function lineupText(s: string | null | undefined): string | null {
  if (!s) return null;
  return LINEUP_TEXT[s] ?? s;
}
