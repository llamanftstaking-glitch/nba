// Parlay Pro: client-side shapes and pure helpers. Nothing here computes a probability or a price:
// it only names, groups and formats what the API returned.

import { fmtAmerican, fmtLine, statLabel } from "@/lib/format";
import type { BookQuote, MarketObservation, ObservationSide, ParlayMarket, ParlayPlayer, ParlayProviderStatus, SlipLegRef } from "@/lib/types";

/** A leg of the research slip, kept in the browser. Everything in it was copied from an API observation. */
export type SlipLeg = {
  key: string;
  market_observation_id: number;
  /** The edition's selection of record, attached only when its side and threshold equal this quote's. */
  selection_id: number | null;
  game_id: string;
  game_label: string;
  player_id: number | null;
  player_name: string;
  team_abbr: string | null;
  market: string;
  stat: string | null;
  book: string;
  provider: string;
  contract: MarketObservation["contract"];
  side: ObservationSide;
  threshold: number | null;
  comparator: MarketObservation["comparator"];
  price_american: number | null;
  price_decimal: number | null;
  price_format: string | null;
  observed_at: string;
};

export const BOOK_ORDER = ["DraftKings", "Kalshi", "FanDuel", "Fanatics"];

export function isObservation(v: unknown): v is MarketObservation {
  return Boolean(v) && typeof v === "object" && "id" in (v as object) && "side" in (v as object);
}

/** Every observation a book quote holds, whatever shape the API used for it. */
export function quoteObservations(q: BookQuote | null | undefined): MarketObservation[] {
  if (!q) return [];
  if (Array.isArray(q)) return q.filter(isObservation);
  if (isObservation(q)) return [q];
  const out: MarketObservation[] = [];
  for (const v of Object.values(q.sides ?? {})) {
    if (Array.isArray(v)) out.push(...v.filter(isObservation));
    else if (isObservation(v)) out.push(v);
  }
  return out;
}

const SIDE_ORDER: Record<string, number> = { over: 0, yes: 0, away: 0, under: 1, home: 1, unlabelled: 2 };
export const sortSides = (a: MarketObservation, b: MarketObservation) => (SIDE_ORDER[a.side] ?? 3) - (SIDE_ORDER[b.side] ?? 3) || (a.threshold ?? 0) - (b.threshold ?? 0);

/** The book a provider status row describes ("DraftKings (via ESPN public data)" describes DraftKings). */
export function providerFor(book: string, providers: ParlayProviderStatus[] | undefined): ParlayProviderStatus | undefined {
  return providers?.find((p) => p.name === book || p.name.startsWith(`${book} `));
}
export function bookOfProvider(name: string): string {
  return BOOK_ORDER.find((b) => name === b || name.startsWith(`${b} `)) ?? name;
}

export function isCents(o: Pick<MarketObservation, "price_format" | "book">): boolean {
  return o.price_format === "cents" || o.price_format === "probability_cents" || (o.book === "Kalshi" && o.price_format !== "american");
}

/** The price as the book published it: American odds, or cents for an exchange contract. Never a probability. */
export function fmtPrice(o: Pick<MarketObservation, "price_american" | "price_decimal" | "price_format" | "book">): string | null {
  if (isCents(o)) {
    if (o.price_decimal && o.price_decimal > 1) return `${Math.round(100 / o.price_decimal)}¢`;
    return null;
  }
  if (o.price_american !== null && o.price_american !== undefined) return fmtAmerican(o.price_american);
  return null;
}

const statWord = (stat: string | null, market: string) => (stat ? statLabel(stat) : market === "total" ? "points" : "");

/** "Over 24.5", "25+", "Yes 25+", "ORL +2.5", "DET moneyline", "Side not labelled 5.5". */
export function sideText(o: Pick<MarketObservation, "side" | "threshold" | "contract" | "comparator">, teams?: { home?: string | null; away?: string | null }): string {
  const t = fmtLine(o.threshold);
  if (o.side === "unlabelled") return `Side not labelled${t ? ` ${t}` : ""}`;
  if (o.contract === "milestone") return `${t ?? "—"}+`;
  if (o.contract === "yes_no") return `Yes ${t ?? "—"}${o.comparator === "gte" ? "+" : ""}`;
  if (o.contract === "spread") {
    const team = o.side === "home" ? teams?.home : teams?.away;
    const signed = o.threshold === null ? "—" : `${o.threshold > 0 ? "+" : ""}${t}`;
    return `${team ?? (o.side === "home" ? "Home" : "Away")} ${signed}`;
  }
  if (o.contract === "moneyline") return `${(o.side === "home" ? teams?.home : teams?.away) ?? (o.side === "home" ? "Home" : "Away")} moneyline`;
  return `${o.side === "under" ? "Under" : o.side === "over" ? "Over" : o.side} ${t ?? "—"}`;
}

/** Short label inside a price button: "O", "U", "25+", "Yes 25+", "ORL +2.5". */
export function shortSide(o: MarketObservation, mainThreshold: number | null | undefined, teams?: { home?: string | null; away?: string | null }): string {
  if (o.contract === "over_under" && (o.side === "over" || o.side === "under")) {
    const s = o.side === "over" ? "O" : "U";
    return o.threshold === mainThreshold ? s : `${s} ${fmtLine(o.threshold) ?? ""}`;
  }
  if (o.contract === "moneyline") return (o.side === "home" ? teams?.home : teams?.away) ?? o.side;
  return sideText(o, teams);
}

export function legLabel(l: Pick<SlipLeg, "side" | "threshold" | "contract" | "comparator" | "stat" | "market">, teams?: { home?: string | null; away?: string | null }): string {
  const base = sideText(l, teams);
  const w = statWord(l.stat, l.market);
  return l.contract === "spread" || l.contract === "moneyline" ? base : `${base}${w ? ` ${w}` : ""}`;
}

export function teamsOf(gameLabel: string): { away: string | null; home: string | null } {
  const m = gameLabel.match(/^\s*(\S+)\s*@\s*(\S+)\s*$/);
  return m ? { away: m[1] ?? null, home: m[2] ?? null } : { away: null, home: null };
}

/** The selection of record a quote may carry: only when the model forecast is for exactly this side and line. */
export function selectionFor(m: ParlayMarket, o: MarketObservation): number | null {
  if (m.selection_id === null || !m.model) return null;
  if (o.side === "unlabelled" || o.contract === "yes_no" || o.contract === "milestone") return null;
  const side = m.model.side ?? null;
  const thr = m.model.threshold ?? m.main_line?.threshold ?? null;
  if (side === null || side !== o.side) return null;
  if (o.contract !== "moneyline" && thr !== o.threshold) return null;
  return m.selection_id;
}

export function makeLeg(p: ParlayPlayer, m: ParlayMarket, o: MarketObservation, game: { game_id: string; label: string }): SlipLeg {
  return {
    key: `obs-${o.id}`,
    market_observation_id: o.id,
    selection_id: selectionFor(m, o),
    game_id: game.game_id,
    game_label: game.label,
    player_id: p.player_id,
    player_name: p.player_id === null ? (m.label ?? p.name) : p.name,
    team_abbr: p.team_abbr,
    market: m.market,
    stat: m.stat,
    book: o.book,
    provider: o.provider,
    contract: o.contract,
    side: o.side,
    threshold: o.threshold,
    comparator: o.comparator,
    price_american: o.price_american,
    price_decimal: o.price_decimal,
    price_format: o.price_format ?? null,
    observed_at: o.observed_at,
  };
}

export const legRef = (l: SlipLeg): SlipLegRef => (l.selection_id !== null ? { selection_id: l.selection_id } : { market_observation_id: l.market_observation_id });

export function isSlipLeg(v: unknown): v is SlipLeg {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.key === "string" && typeof o.market_observation_id === "number" && typeof o.game_id === "string" && typeof o.book === "string" && typeof o.side === "string";
}

export const LINEUP_TEXT: Record<string, string> = { confirmed: "Confirmed", projected: "Projected — not official", unknown: "Lineup not known" };
export function lineupText(s: string | null | undefined): string | null {
  if (!s) return null;
  return LINEUP_TEXT[s] ?? s;
}
