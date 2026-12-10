#!/usr/bin/env node
// GIZER NBA — mock API for local development and the smoke test ONLY.
//
// A dependency-free Node http server that implements docs/architecture/API-CONTRACT.md with
// obviously synthetic data (everything a model would produce is prefixed "FIXTURE").
// It is never imported by application code. Run: `node e2e/mock-api.mjs` (port 8000, override with MOCK_API_PORT).
//
// Login: owner@fixture.test / fixture-password

import http from "node:http";

const PORT = Number(process.env.MOCK_API_PORT ?? 8000);
const CSRF = "fixture-csrf-token";
const USER = { email: "owner@fixture.test", role: "owner" };
const PASSWORD = "fixture-password";

// ---------- dates (America/New_York) ----------
const etDate = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(d);
const NOW = new Date();
const TODAY = etDate(NOW);
const shift = (ymd, days) => {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days, 12)).toISOString().slice(0, 10);
};
const YESTERDAY = shift(TODAY, -1);
const TWO_AGO = shift(TODAY, -2);
const iso = (minutesAgo) => new Date(NOW.getTime() - minutesAgo * 60_000).toISOString();
const tip = (ymd, hourUtc) => `${shift(ymd, 1)}T0${hourUtc}:00:00Z`; // evening ET == early next day UTC

// ---------- teams ----------
const logo = (abbr, color) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="19" fill="${color}"/><text x="20" y="25" font-size="12" font-family="monospace" text-anchor="middle" fill="#fff">${abbr}</text></svg>`,
  )}`;
const T = {
  DET: { id: 1, abbr: "DET", name: "Detroit Pistons", logo_url: logo("DET", "#1d42ba") },
  ORL: { id: 2, abbr: "ORL", name: "Orlando Magic", logo_url: logo("ORL", "#0077c0") },
  BOS: { id: 3, abbr: "BOS", name: "Boston Celtics", logo_url: null }, // null → text fallback
  NYK: { id: 4, abbr: "NYK", name: "New York Knicks", logo_url: logo("NYK", "#f58426") },
  LAL: { id: 5, abbr: "LAL", name: "Los Angeles Lakers", logo_url: logo("LAL", "#552583") },
  DEN: { id: 6, abbr: "DEN", name: "Denver Nuggets", logo_url: null },
  MIA: { id: 7, abbr: "MIA", name: "Miami Heat", logo_url: logo("MIA", "#98002e") },
  CHI: { id: 8, abbr: "CHI", name: "Chicago Bulls", logo_url: logo("CHI", "#ce1141") },
};

const MODEL = { id: 11, name: "FIXTURE-props-gbm", version: "0.3.1", status: "candidate" };
const MODEL_GAME = { id: 12, name: "FIXTURE-game-elo", version: "0.2.0", status: "candidate" };

// ---------- selections ----------
let selId = 100;
function sel(o) {
  const id = ++selId;
  return {
    id,
    key: `FIXTURE-${o.game_id}-${o.market}-${id}`,
    edition_id: o.edition_id ?? 3,
    game_id: o.game_id,
    game_label: o.game_label,
    market: o.market,
    market_label: o.market_label,
    subject_type: o.market.startsWith("player_") ? "player" : o.market === "total" ? "game" : "team",
    subject_id: o.subject_id ?? null,
    subject_name: o.subject_name,
    team_abbr: o.team_abbr ?? null,
    team_logo_url: (o.team_abbr && T[o.team_abbr]?.logo_url) || null,
    // HEAD is declared further down; read it when the row is served, not when the module loads
    get headshot_url() { return o.market.startsWith("player_") && o.subject_id ? (HEAD[o.subject_id] ?? null) : null; },
    side: o.side,
    line: o.line ?? null,
    price_american: o.price_american ?? null,
    book: o.book ?? null,
    quote_at: o.book ? iso(40) : null,
    projection: o.projection ?? null,
    prob: o.prob ?? null,
    prob_low: o.prob == null ? null : +(o.prob - 0.05).toFixed(3),
    prob_high: o.prob == null ? null : +(o.prob + 0.05).toFixed(3),
    breakeven: o.breakeven ?? null,
    edge: o.prob != null && o.breakeven != null ? +(o.prob - o.breakeven).toFixed(3) : null,
    sample_size: o.sample_size ?? null,
    evidence_score: o.evidence_score ?? null,
    evidence: {
      components:
        o.evidence_score == null
          ? []
          : [
              { name: "FIXTURE sample depth", score: Math.round(o.evidence_score * 0.3), max: 30, note: "FIXTURE note: synthetic observation count." },
              { name: "FIXTURE calibration", score: Math.round(o.evidence_score * 0.4), max: 40, note: "FIXTURE note: synthetic calibration window." },
              { name: "FIXTURE data freshness", score: Math.round(o.evidence_score * 0.3), max: 30, note: "" },
            ],
      supporting: o.supporting ?? ["FIXTURE supporting point: synthetic pace trend.", "FIXTURE supporting point: synthetic matchup split."],
      opposing: o.opposing ?? ["FIXTURE opposing point: synthetic small recent sample."],
    },
    classification: o.classification,
    rejection_reasons: o.rejection_reasons ?? [],
    rank_in_game: o.rank ?? null,
    model: o.model === null ? null : (o.model ?? MODEL),
    verified_at: iso(35),
    invalidated: Boolean(o.invalidated),
    invalidation_reason: o.invalidated ? "FIXTURE: line moved beyond tolerance after the edition was published." : null,
    context: o.market.startsWith("player_")
      ? o.projection == null
        ? { l5: null, l10: null, l20: null, season_avg: null, proj_min: null, lineup_role: null, lineup_status: null }
        : { l5: +(o.projection * 1.04).toFixed(1), l10: +(o.projection * 0.99).toFixed(1), l20: +(o.projection * 0.97).toFixed(1), season_avg: +(o.projection * 0.96).toFixed(1), proj_min: 33, lineup_role: "starter", lineup_status: "projected" }
      : null,
    origin: o.origin ?? "provider",
    // risk policy 1.5: the owner's slip-size floors, from the stored probability only (FIXTURE rule as in the contract)
    get slip_tiers() {
      const p = this.prob;
      if (p == null) return { legs_3_4: false, legs_6: false };
      const backed = this.prob_low != null && this.breakeven != null && this.prob_low >= this.breakeven + 0.05 && (this.evidence_score ?? 0) >= 80 && (this.sample_size ?? 0) >= 20;
      return { legs_3_4: p >= 0.8 || (p >= 0.78 && backed), legs_6: p >= 0.9 };
    },
  };
}

const G1 = { game_id: "FIX-G1", game_label: "DET @ ORL" };
const G2 = { game_id: "FIX-G2", game_label: "BOS @ NYK" };
const G3 = { game_id: "FIX-G3", game_label: "LAL @ DEN" };

const S = {
  g1a: sel({ ...G1, market: "spread", market_label: "FIXTURE ORL +2.5", subject_name: "Orlando Magic", team_abbr: "ORL", side: "home", line: 2.5, price_american: -110, book: "FIXTUREBOOK", projection: 1.4, prob: 0.582, breakeven: 0.524, sample_size: 412, evidence_score: 72, classification: "standard", rank: 1, model: MODEL_GAME }),
  g1b: sel({ ...G1, market: "player_pts", market_label: "FIXTURE Player A Over 24.5 PTS", subject_id: 9001, subject_name: "FIXTURE Player A", team_abbr: "DET", side: "over", line: 24.5, price_american: -105, book: "FIXTUREBOOK", projection: 26.8, prob: 0.561, breakeven: 0.512, sample_size: 58, evidence_score: 64, classification: "standard", rank: 2 }),
  g1c: sel({ ...G1, market: "total", market_label: "FIXTURE Over 213.5", subject_name: "DET @ ORL", side: "over", line: 213.5, price_american: -112, book: "FIXTUREBOOK", projection: 214.1, prob: 0.512, breakeven: 0.528, sample_size: 390, evidence_score: 55, classification: "rejected", rejection_reasons: ["FIXTURE: edge below the minimum threshold.", "FIXTURE: interval includes the break-even probability."], model: MODEL_GAME }),
  g1d: sel({ ...G1, market: "player_reb", market_label: "FIXTURE Player B Under 8.5 REB", subject_id: 9002, subject_name: "FIXTURE Player B", team_abbr: "ORL", side: "under", line: 8.5, price_american: 102, book: "FIXTUREBOOK", projection: 7.9, prob: 0.547, breakeven: 0.495, sample_size: 31, evidence_score: 48, classification: "watchlist" }),
  g2a: sel({ ...G2, market: "moneyline", market_label: "FIXTURE NYK moneyline", subject_name: "New York Knicks", team_abbr: "NYK", side: "home", price_american: 120, book: "FIXTUREBOOK", prob: 0.44, breakeven: 0.455, sample_size: 388, evidence_score: 51, classification: "rejected", rejection_reasons: ["FIXTURE: model probability below break-even."], model: MODEL_GAME }),
  g2b: sel({ ...G2, market: "player_ast", market_label: "FIXTURE Player C Over 6.5 AST", subject_id: 9003, subject_name: "FIXTURE Player C", team_abbr: "BOS", side: "over", line: 6.5, price_american: -118, book: "FIXTUREBOOK", projection: 6.9, prob: 0.53, breakeven: 0.541, sample_size: 12, evidence_score: 22, classification: "insufficient_evidence", rejection_reasons: ["FIXTURE: sample size below the minimum (n=12)."] }),
  // every nullable field is null here on purpose
  g2c: sel({ ...G2, market: "player_fg3m", market_label: "FIXTURE Player D Over 2.5 3PM", subject_id: 9004, subject_name: "FIXTURE Player D", team_abbr: "NYK", side: "over", classification: "insufficient_evidence", rejection_reasons: ["FIXTURE: no verified quote and no projection available."], model: null, supporting: [], opposing: [] }),
  g3a: sel({ ...G3, market: "player_pts", market_label: "FIXTURE Player E Under 27.5 PTS", subject_id: 9005, subject_name: "FIXTURE Player E", team_abbr: "DEN", side: "under", line: 27.5, price_american: -108, book: "FIXTUREBOOK", projection: 25.6, prob: 0.573, breakeven: 0.519, sample_size: 64, evidence_score: 68, classification: "standard", rank: 1 }),
  g3b: sel({ ...G3, market: "spread", market_label: "FIXTURE LAL +6.5", subject_name: "Los Angeles Lakers", team_abbr: "LAL", side: "away", line: 6.5, price_american: -110, book: "FIXTUREBOOK", projection: -5.1, prob: 0.551, breakeven: 0.524, sample_size: 402, evidence_score: 58, classification: "watchlist", invalidated: true, model: MODEL_GAME }),
  g3c: sel({ ...G3, market: "total", market_label: "FIXTURE Under 229.5", subject_name: "LAL @ DEN", side: "under", line: 229.5, price_american: -110, book: "FIXTUREBOOK", projection: 229.9, prob: 0.497, breakeven: 0.524, sample_size: 402, evidence_score: 50, classification: "rejected", rejection_reasons: ["FIXTURE: negative edge."], model: MODEL_GAME }),
};
const TODAY_SELECTIONS = Object.values(S);
const SEL_BY_ID = new Map(TODAY_SELECTIONS.map((s) => [s.id, s]));

// ---------- combos ----------
const leg = (s) => ({
  selection_id: s.id, label: s.market_label, game_id: s.game_id, game_label: s.game_label, market: s.market,
  subject_name: s.subject_name, side: s.side, line: s.line, price_american: s.price_american,
  prob: s.prob, prob_low: s.prob_low, prob_high: s.prob_high, classification: s.classification,
  evidence_score: s.evidence_score, sample_size: s.sample_size,
  supporting: s.evidence.supporting, opposing: s.evidence.opposing,
});
const dec = (a) => (a == null ? null : a > 0 ? 1 + a / 100 : 1 + 100 / -a);
const toAmerican = (d) => (d >= 2 ? Math.round((d - 1) * 100) : Math.round(-100 / (d - 1)));
const ENGINE = { 2: "DOUBLE", 3: "TRIPLE", 4: "QUAD", 5: "FIVE", 6: "SIX" };

function combo(uid, name, sels, extra = {}) {
  const legs = sels.map(leg);
  const probs = legs.map((l) => l.prob);
  const ind = probs.every((p) => p != null) ? probs.reduce((a, b) => a * b, 1) : null;
  const games = new Set(legs.map((l) => l.game_id));
  const structure = games.size === 1 ? "SGP" : games.size === legs.length ? "CROSS" : "MIXED";
  const joint = ind == null ? null : +(ind * (structure === "CROSS" ? 1 : 1.06)).toFixed(4);
  const prices = legs.map((l) => dec(l.price_american));
  const refDec = prices.every((p) => p != null) ? +prices.reduce((a, b) => a * b, 1).toFixed(3) : null;
  return {
    uid, engine: ENGINE[legs.length] ?? "SIX", n_legs: legs.length, structure, name, legs,
    joint_prob: joint,
    joint_low: joint == null ? null : +(joint - 0.045).toFixed(4),
    joint_high: joint == null ? null : +(joint + 0.045).toFixed(4),
    independent_prob: ind == null ? null : +ind.toFixed(4),
    correlation: {
      method: "FIXTURE gaussian copula (synthetic)", seed: 20240, draws: 20000, mc_se: 0.0034,
      assessment: structure === "CROSS" ? "FIXTURE: legs are in different games; dependence assumed weak but not zero." : "FIXTURE: legs share a game; positive dependence modelled.",
      pairwise: legs.length >= 2 ? [{ a: legs[0].label, b: legs[1].label, rho: structure === "CROSS" ? 0.02 : 0.21 }] : [],
      shared_risks: structure === "CROSS" ? ["FIXTURE: both legs depend on the same synthetic pace model."] : ["FIXTURE: same game script drives both legs.", "FIXTURE: one injury report affects every leg."],
    },
    observed_quote: null,
    reference_price: refDec == null ? null : { decimal: refDec, american: toAmerican(refDec), note: "FIXTURE: product of the leg prices; correlation is not priced in." },
    evidence_score: Math.min(...legs.map((l) => l.evidence_score ?? 0)),
    weakest_assumption: "FIXTURE: assumes the synthetic rotation stays unchanged.",
    classification: "standard", designation: "paper_testing",
    rejection_reasons: [],
    invalidation_conditions: ["FIXTURE: any leg line moves by more than 1.0.", "FIXTURE: a listed starter is ruled out."],
    created_at: iso(50), validated_at: iso(30), invalidated: false, invalidation_reason: null,
    ...extra,
  };
}

const C = {
  d1: combo("FIX-D1", "GIZER DOUBLE #1", [S.g1a, S.g3a]),
  d2: combo("FIX-D2", "GIZER DOUBLE #2", [S.g1b, S.g3a], {
    observed_quote: { decimal: 3.55, american: 255, book: "FIXTUREBOOK", at: iso(33) },
  }),
  d3: combo("FIX-D3", "GIZER DOUBLE #3", [S.g1a, S.g3b], {
    classification: "invalidated", invalidated: true,
    invalidation_reason: "FIXTURE: leg FIXTURE LAL +6.5 was invalidated after a line move.",
  }),
  t1: combo("FIX-T1", "GIZER TRIPLE #1", [S.g1a, S.g1b, S.g3a], { classification: "watchlist", designation: "research_only" }),
  s1: combo("FIX-S1", "GIZER SGP #1", [S.g1a, S.g1b], { designation: "research_only" }),
};
const COMBOS = {
  double: [C.d1, C.d2, C.d3], triple: [C.t1], quad: [], five: [], six: [],
  sgp: [C.s1], cross: [C.d1, C.d2, C.d3],
};
const comboCounts = () => Object.fromEntries(Object.entries(COMBOS).map(([k, v]) => [k, v.length]));

// ---------- editions ----------
const EDITIONS = {
  [TODAY]: [
    { id: 1, key: `FIXTURE-${TODAY}-morning-v1`, kind: "morning", version: 1, published_at: iso(420) },
    { id: 2, key: `FIXTURE-${TODAY}-midday-v1`, kind: "midday", version: 1, published_at: iso(180) },
    { id: 3, key: `FIXTURE-${TODAY}-update-v1`, kind: "update", version: 1, published_at: iso(45) },
  ],
  [YESTERDAY]: [{ id: 90, key: `FIXTURE-${YESTERDAY}-final-v1`, kind: "final", version: 1, published_at: iso(60 * 20) }],
};
const editionCounts = (n) => ({ selections: n, qualified: Math.min(3, n), combinations: n > 5 ? 5 : 2, rejected: Math.max(0, n - 6) });

// ---------- games ----------
const inj = (name, team, status, detail = null) => ({
  player_id: null, player_name: name, team_abbr: team, status, detail, comment: detail ? "FIXTURE comment: synthetic report." : null,
  source: "FIXTURE-injury-feed", source_published_at: detail ? iso(200) : null, ingested_at: iso(190),
  headshot_url: null, game_label: { DET: "DET @ ORL", ORL: "DET @ ORL", BOS: "BOS @ NYK", NYK: "BOS @ NYK", LAL: "LAL @ DEN", DEN: "LAL @ DEN" }[team] ?? null,
  previous_status: status === "Out" ? "Questionable" : null, stale: status !== "Probable",
});
const quotes = (line, total) => [
  { market: "spread", side: "home", line, price_american: -110, book: "FIXTUREBOOK", at: iso(40) },
  { market: "spread", side: "away", line: -line, price_american: -110, book: "FIXTUREBOOK", at: iso(40) },
  { market: "total", side: "over", line: total, price_american: -112, book: "FIXTUREBOOK", at: iso(40) },
  { market: "total", side: "under", line: total, price_american: -108, book: "FIXTUREBOOK", at: iso(40) },
  { market: "moneyline", side: "home", line: null, price_american: null, book: "FIXTUREBOOK", at: iso(40) },
];

const GAMES_TODAY = [
  {
    id: "FIX-G1", date: TODAY, tipoff_utc: tip(TODAY, 0), status: "scheduled", home: T.ORL, away: T.DET,
    home_points: null, away_points: null, venue: "FIXTURE Arena One", label: "DET @ ORL",
    injuries: { home: [inj("FIXTURE Player F", "ORL", "Out", "FIXTURE ankle")], away: [inj("FIXTURE Player G", "DET", "Questionable", "FIXTURE knee"), inj("FIXTURE Player H", "DET", "Probable")] },
    lineup_status: "Starting lineups: no provider configured",
    research_completeness: { score: 86, items: [
      { name: "Box scores", ok: true, note: "FIXTURE: through last night" },
      { name: "Injury report", ok: true, note: "FIXTURE: 190 min old" },
      { name: "Quotes", ok: true, note: "" },
      { name: "Starting lineups", ok: false, note: "FIXTURE: no provider configured" },
    ] },
    environment: { proj_home_points: 107.8, proj_away_points: 106.3, proj_total: 214.1, proj_margin: 1.5, proj_pace: 97.4, total_p10: 196.2, total_p90: 231.8, notes: ["FIXTURE: both teams on one day of rest."] },
    quotes: quotes(2.5, 213.5),
    top_picks: [S.g1a, S.g1b], n_evaluated: 4, n_rejected: 1, no_picks_reason: null,
    lineup: { home: { status: "projected", verified_at: iso(60) }, away: { status: "projected", verified_at: iso(60) } },
    props: { quoted_markets: 3, players_projected: 2 },
  },
  {
    id: "FIX-G2", date: TODAY, tipoff_utc: null, status: "scheduled", home: T.NYK, away: T.BOS,
    home_points: null, away_points: null, venue: null, label: "BOS @ NYK",
    injuries: { home: [], away: [] },
    lineup_status: "Starting lineups: no provider configured",
    research_completeness: { score: 52, items: [
      { name: "Box scores", ok: true, note: "" },
      { name: "Injury report", ok: false, note: "FIXTURE: report older than the allowed maximum" },
      { name: "Quotes", ok: false, note: "FIXTURE: partial quotes only" },
      { name: "Starting lineups", ok: false, note: "FIXTURE: no provider configured" },
    ] },
    environment: null,
    quotes: [],
    top_picks: [], n_evaluated: 3, n_rejected: 3,
    no_picks_reason: "FIXTURE: all 3 evaluated selections were rejected — stale injury report and insufficient sample sizes.",
    lineup: { home: { status: "projected", verified_at: iso(60) }, away: { status: "unknown", verified_at: null } },
    props: { quoted_markets: 0, players_projected: 1 },
  },
  {
    id: "FIX-G3", date: TODAY, tipoff_utc: tip(TODAY, 2), status: "scheduled", home: T.DEN, away: T.LAL,
    home_points: null, away_points: null, venue: "FIXTURE Arena Three", label: "LAL @ DEN",
    injuries: { home: [inj("FIXTURE Player I", "DEN", "Doubtful", "FIXTURE hamstring")], away: [] },
    lineup_status: "Starting lineups: no provider configured",
    research_completeness: { score: 78, items: [
      { name: "Box scores", ok: true, note: "" },
      { name: "Injury report", ok: true, note: "" },
      { name: "Quotes", ok: true, note: "" },
      { name: "Starting lineups", ok: false, note: "FIXTURE: no provider configured" },
    ] },
    environment: { proj_home_points: 117.5, proj_away_points: 112.4, proj_total: 229.9, proj_margin: 5.1, proj_pace: 100.2, total_p10: 211.0, total_p90: 248.4, notes: [] },
    quotes: quotes(-6.5, 229.5),
    top_picks: [S.g3a], n_evaluated: 3, n_rejected: 1, no_picks_reason: null,
    lineup: { home: { status: "confirmed", verified_at: iso(20) }, away: { status: "projected", verified_at: iso(60) } },
    props: { quoted_markets: 2, players_projected: 1 },
  },
];

const Y1 = { game_id: "FIX-Y1", game_label: "MIA @ CHI" };
const YS = {
  a: sel({ ...Y1, edition_id: 90, market: "spread", market_label: "FIXTURE CHI -1.5", subject_name: "Chicago Bulls", team_abbr: "CHI", side: "home", line: -1.5, price_american: -110, book: "FIXTUREBOOK", projection: 3.2, prob: 0.57, breakeven: 0.524, sample_size: 400, evidence_score: 70, classification: "standard", rank: 1, model: MODEL_GAME }),
  b: sel({ ...Y1, edition_id: 90, market: "player_pts", market_label: "FIXTURE Player J Over 19.5 PTS", subject_id: 9010, subject_name: "FIXTURE Player J", team_abbr: "MIA", side: "over", line: 19.5, price_american: -115, book: "FIXTUREBOOK", projection: 21.0, prob: 0.56, breakeven: 0.535, sample_size: 49, evidence_score: 61, classification: "standard", rank: 2 }),
};
const GAMES_YESTERDAY = [
  {
    id: "FIX-Y1", date: YESTERDAY, tipoff_utc: tip(YESTERDAY, 0), status: "final", home: T.CHI, away: T.MIA,
    home_points: 109, away_points: 104, venue: "FIXTURE Arena Yesterday", label: "MIA @ CHI",
    injuries: { home: [], away: [] }, lineup_status: "Starting lineups: no provider configured",
    research_completeness: { score: 90, items: [{ name: "Box scores", ok: true, note: "" }] },
    environment: { proj_home_points: 110.1, proj_away_points: 106.9, proj_total: 217.0, proj_margin: 3.2, proj_pace: 98.0, total_p10: 199.0, total_p90: 235.0, notes: [] },
    quotes: [], top_picks: [YS.a, YS.b], n_evaluated: 2, n_rejected: 0, no_picks_reason: null,
    lineup: { home: { status: "confirmed", verified_at: iso(60 * 20) }, away: { status: "confirmed", verified_at: iso(60 * 20) } },
    props: { quoted_markets: 0, players_projected: 0 },
  },
];
for (const s of Object.values(YS)) SEL_BY_ID.set(s.id, s);
const GAMES = { [TODAY]: GAMES_TODAY, [YESTERDAY]: GAMES_YESTERDAY };
const SELECTIONS = { [TODAY]: TODAY_SELECTIONS, [YESTERDAY]: Object.values(YS) };
const allGames = () => Object.values(GAMES).flat();

// ---------- tickets ----------
let ticketId = 500;
const tickets = [
  {
    id: ++ticketId, kind: "combo", engine: "DOUBLE", structure: "CROSS", source: "FIXTURE-seed", game_date: TODAY, combo_uid: "FIX-D1",
    legs: C.d1.legs, model_prob: C.d1.joint_prob, prob_low: C.d1.joint_low, prob_high: C.d1.joint_high,
    price_decimal: C.d1.reference_price.decimal, price_basis: "leg_product_reference", classification: "standard", stake_units: 1,
    created_at: iso(25), settlement: null,
  },
  {
    id: ++ticketId, kind: "single", engine: "SINGLE", structure: "CROSS", source: "FIXTURE-seed", game_date: YESTERDAY, combo_uid: null,
    legs: [leg(YS.a)], model_prob: 0.57, prob_low: 0.52, prob_high: 0.62, price_decimal: 1.909, price_basis: "observed_quote",
    classification: "standard", stake_units: 1, created_at: iso(60 * 26),
    settlement: {
      result: "win", pnl_units: 0.91, settled_at: iso(60 * 12),
      leg_results: [{ label: YS.a.market_label, result: "win", actual: 5 }],
      forensic: { verdict: "FIXTURE verdict: outcome consistent with the model interval.", findings: ["FIXTURE finding: final margin +5 versus projected +3.2.", "FIXTURE finding: no late injury news affected the leg."] },
    },
  },
  {
    id: ++ticketId, kind: "combo", engine: "DOUBLE", structure: "SGP", source: "FIXTURE-seed", game_date: YESTERDAY, combo_uid: "FIX-YD1",
    legs: [leg(YS.a), leg(YS.b)], model_prob: 0.338, prob_low: 0.29, prob_high: 0.386, price_decimal: null, price_basis: "none",
    classification: "watchlist", stake_units: 1, created_at: iso(60 * 26),
    settlement: {
      result: "loss", pnl_units: null, settled_at: iso(60 * 12),
      leg_results: [{ label: YS.a.market_label, result: "win", actual: 5 }, { label: YS.b.market_label, result: "loss", actual: 17 }],
      forensic: { verdict: "FIXTURE verdict: one leg missed; the miss was inside the stated interval.", findings: ["FIXTURE finding: FIXTURE Player J scored 17 against a 19.5 line (p10 was 14.0).", "FIXTURE finding: minutes were 4 below the projection."] },
    },
  },
];

// ---------- results ----------
const zeroSummary = () => ({ tickets: 0, settled: 0, wins: 0, losses: 0, pushes: 0, voids: 0, unresolved: 0, hit_rate: null, hit_rate_ci: null, avg_model_prob: null, staked_units: 0, pnl_units: null, roi: null, roi_ci: null, max_drawdown_units: null, priced_tickets: 0 });
const SUMMARY = { tickets: 41, settled: 38, wins: 17, losses: 19, pushes: 1, voids: 1, unresolved: 3, hit_rate: 0.472, hit_rate_ci: [0.319, 0.63], avg_model_prob: 0.486, staked_units: 38, pnl_units: -1.84, roi: -0.048, roi_ci: [-0.31, 0.21], max_drawdown_units: 5.2, priced_tickets: 30 };
const BY_ENGINE = [
  { engine: "SINGLE", ...zeroSummary(), tickets: 24, settled: 23, wins: 13, losses: 9, pushes: 1, hit_rate: 0.591, hit_rate_ci: [0.387, 0.767], avg_model_prob: 0.561, staked_units: 23, pnl_units: 1.92, roi: 0.083, roi_ci: [-0.29, 0.46], max_drawdown_units: 3.1, priced_tickets: 23, unresolved: 1 },
  { engine: "DOUBLE", ...zeroSummary(), tickets: 12, settled: 11, wins: 3, losses: 7, voids: 1, hit_rate: 0.3, hit_rate_ci: [0.108, 0.603], avg_model_prob: 0.318, staked_units: 11, pnl_units: -2.31, roi: -0.21, roi_ci: [-0.82, 0.4], max_drawdown_units: 4.0, priced_tickets: 7, unresolved: 1 },
  { engine: "TRIPLE", ...zeroSummary(), tickets: 5, settled: 4, wins: 1, losses: 3, hit_rate: 0.25, hit_rate_ci: null, avg_model_prob: 0.181, staked_units: 4, pnl_units: null, roi: null, roi_ci: null, max_drawdown_units: null, priced_tickets: 0, unresolved: 1 },
  { engine: "QUAD", ...zeroSummary() },
  { engine: "FIVE", ...zeroSummary() },
  { engine: "SIX", ...zeroSummary() },
];
const BY_STRUCTURE = [
  { structure: "SGP", ...zeroSummary(), tickets: 6, settled: 5, wins: 1, losses: 4, hit_rate: 0.2, hit_rate_ci: [0.036, 0.624], avg_model_prob: 0.29, staked_units: 5, pnl_units: -2.1, roi: -0.42, roi_ci: null, max_drawdown_units: 3.0, priced_tickets: 2, unresolved: 1 },
  { structure: "CROSS", ...zeroSummary(), tickets: 35, settled: 33, wins: 16, losses: 15, pushes: 1, voids: 1, hit_rate: 0.516, hit_rate_ci: [0.349, 0.68], avg_model_prob: 0.512, staked_units: 33, pnl_units: 0.26, roi: 0.008, roi_ci: [-0.3, 0.32], max_drawdown_units: 4.4, priced_tickets: 28, unresolved: 2 },
];
const CALIBRATION = [
  { bucket: "0.10-0.20", n: 4, predicted: 0.17, observed: 0.25, ci: [0.046, 0.699] },
  { bucket: "0.20-0.30", n: 0, predicted: 0.25, observed: null, ci: null },
  { bucket: "0.30-0.40", n: 9, predicted: 0.34, observed: 0.333, ci: [0.121, 0.646] },
  { bucket: "0.40-0.50", n: 3, predicted: 0.46, observed: 0.333, ci: null },
  { bucket: "0.50-0.60", n: 18, predicted: 0.556, observed: 0.611, ci: [0.386, 0.797] },
  { bucket: "0.60-0.70", n: 4, predicted: 0.63, observed: 0.5, ci: [0.15, 0.85] },
];
const EQUITY = (() => {
  const deltas = [0.91, -1, 0.87, -2, 1.74, -1, -1, 0.95, -2.3, 0.99];
  let cum = 0;
  return deltas.map((d, i) => {
    cum = +(cum + d).toFixed(2);
    return { date: shift(TODAY, -(deltas.length - i)), pnl_units: d, cumulative: cum };
  });
})();

// ---------- misc collections ----------
const PLAYERS = [
  ["FIXTURE Player A", "DET", "G", 9001, 58, 34.1, 25.9, 4.2, 8.8, 2.1],
  ["FIXTURE Player B", "ORL", "F", 9002, 31, 30.4, 14.2, 8.1, 3.0, 1.2],
  ["FIXTURE Player C", "BOS", "G", 9003, 12, 28.8, 16.9, 3.6, 6.7, 2.4],
  ["FIXTURE Player D", "NYK", "G", 9004, null, null, null, null, null, null],
  ["FIXTURE Player E", "DEN", "C", 9005, 64, 33.9, 26.3, 12.4, 9.1, 1.0],
  ["FIXTURE Player J", "MIA", "F", 9010, 49, 32.2, 20.4, 5.5, 4.1, 1.9],
].map(([name, team_abbr, position, id, games, min, pts, reb, ast, fg3m]) => ({ id, name, team_abbr, position, games, min, pts, reb, ast, fg3m, last_game_date: games == null ? null : YESTERDAY }));

const TEAMS = Object.values(T).map((t, i) => ({ ...t, games: 20 + i, wins: 12 - i, losses: 8 + 2 * i, off_rtg: 114.2 - i * 0.7, def_rtg: 111.0 + i * 0.4, pace: i === 7 ? null : 98.1 + i * 0.3 }));

const MODELS = [
  { id: 11, family: "player_props", name: "FIXTURE-props-gbm", version: "0.3.1", status: "candidate", training_period: "2021-10 to 2024-04", calibration_period: "2024-10 to 2025-01", evaluation_period: "2025-01 to 2025-04", limitations: "FIXTURE: synthetic model; minutes volatility is not modelled.", promoted_by: null, promoted_at: null, latest_evaluation: { n_obs: 4120, metrics: { brier: 0.2431, log_loss: 0.6794, ece: 0.021, coverage_80: null }, passed: true } },
  { id: 12, family: "game", name: "FIXTURE-game-elo", version: "0.2.0", status: "candidate", training_period: "2019-10 to 2024-04", calibration_period: null, evaluation_period: "2024-10 to 2025-04", limitations: "FIXTURE: synthetic model; no travel adjustment.", promoted_by: "owner@fixture.test", promoted_at: iso(60 * 24 * 9), latest_evaluation: { n_obs: 1230, metrics: { brier: 0.2466, log_loss: 0.6861, ece: 0.034 }, passed: false } },
  { id: 13, family: "correlation", name: "FIXTURE-copula", version: "0.1.0", status: "shadow", training_period: null, calibration_period: null, evaluation_period: null, limitations: null, promoted_by: null, promoted_at: null, latest_evaluation: null },
];
const BACKTESTS = [
  { id: 1, family: "player_props", model_name: "FIXTURE-props-gbm 0.3.1", kind: "walk_forward", period: "2025-01 to 2025-04", n_obs: 4120, metrics: { brier: 0.2431, hit_rate: 0.531, roi: -0.012, clv: null }, passed: true, notes: "FIXTURE: synthetic walk-forward run.", created_at: iso(60 * 24 * 3) },
  { id: 2, family: "game", model_name: "FIXTURE-game-elo 0.2.0", kind: "holdout", period: "2024-10 to 2025-04", n_obs: 1230, metrics: { brier: 0.2466, hit_rate: 0.512 }, passed: false, notes: null, created_at: iso(60 * 24 * 5) },
];
const FINDINGS = [
  { finding_uid: "FIX-F-001", hypothesis: "FIXTURE hypothesis: unders are mispriced on the second night of back-to-backs.", supporting: ["FIXTURE: synthetic split shows a 2.1 point drop."], contradicting: ["FIXTURE: effect disappears after 2023."], sample_size: 212, proposed_experiment: "FIXTURE: walk-forward test by season.", result: null, limitations: "FIXTURE: synthetic data.", status: "open", created_at: iso(60 * 30) },
  { finding_uid: "FIX-F-002", hypothesis: "FIXTURE hypothesis: assist props correlate with team pace above 0.2.", supporting: [], contradicting: [], sample_size: null, proposed_experiment: null, result: "FIXTURE: not supported (rho 0.07).", limitations: null, status: "rejected", created_at: iso(60 * 80) },
];
const AGENTS = [
  { id: "slate-scout", number: 1, name: "FIXTURE Slate Scout", role: "FIXTURE: collects the schedule and tipoff times.", trigger: "schedule 06:00 ET", deterministic: true, status: "ok", last_execution_at: iso(50), last_success_at: iso(50), duration_ms: 842, last_summary: "FIXTURE: 3 games found.", error: null, next_run_at: iso(-60 * 9), provider_calls: 2 },
  { id: "injury-desk", number: 2, name: "FIXTURE Injury Desk", role: "FIXTURE: ingests the injury report and flags changes.", trigger: "every 30 min", deterministic: true, status: "failed", last_execution_at: iso(190), last_success_at: iso(60 * 9), duration_ms: 30412, last_summary: null, error: "FIXTURE: provider timeout after 30 s.", next_run_at: iso(-10), provider_calls: 1 },
  { id: "market-reader", number: 3, name: "FIXTURE Market Reader", role: "FIXTURE: reads verified quotes.", trigger: "every 15 min", deterministic: true, status: "abstained", last_execution_at: iso(40), last_success_at: iso(40), duration_ms: 120, last_summary: "FIXTURE: abstained — partial quotes for BOS @ NYK.", error: null, next_run_at: iso(-5), provider_calls: 0 },
  { id: "forensics", number: 4, name: "FIXTURE Forensics", role: "FIXTURE: writes the report for each settled paper ticket.", trigger: "after settlement", deterministic: false, status: "never_run", last_execution_at: null, last_success_at: null, duration_ms: null, last_summary: null, error: null, next_run_at: null, provider_calls: null },
];
const DATA_HEALTH = {
  providers: [
    { provider: "FIXTURE-stats", configured: true, status: "ok", last_success_at: iso(50), last_error_at: null, calls_this_month: 1840, quota_used: 1840, quota_limit: 10000, monthly_cost_usd: 0 },
    { provider: "FIXTURE-quotes", configured: true, status: "degraded", last_success_at: iso(40), last_error_at: iso(55), calls_this_month: 320, quota_used: 320, quota_limit: 500, monthly_cost_usd: 30 },
    { provider: "FIXTURE-lineups", configured: false, status: "not_configured", last_success_at: null, last_error_at: null, calls_this_month: null, quota_used: null, quota_limit: null, monthly_cost_usd: null },
  ],
  coverage: [
    { season: "2023-24", games: 1230, games_with_box: 1230, player_rows: 26110, first_date: "2023-10-24", last_date: "2024-04-14" },
    { season: "2024-25", games: 1230, games_with_box: 1228, player_rows: 26034, first_date: "2024-10-22", last_date: "2025-04-13" },
  ],
  freshness: [
    { name: "Box scores", at: iso(60 * 11), age_minutes: 660, max_age_minutes: 1440, ok: true },
    { name: "Injury report", at: iso(190), age_minutes: 190, max_age_minutes: 60, ok: false },
    { name: "Quotes", at: iso(40), age_minutes: 40, max_age_minutes: 45, ok: true },
    { name: "Starting lineups", at: null, age_minutes: null, max_age_minutes: 120, ok: false },
  ],
  warnings: ["FIXTURE: injury report is older than the allowed maximum age."],
};
const operations = {
  paused: false,
  heartbeats: [
    { worker: "FIXTURE-worker-1", role: "worker", beat_at: iso(1), alive: true },
    { worker: "FIXTURE-scheduler", role: "scheduler", beat_at: iso(14), alive: false },
  ],
  schedule: [
    { name: "morning_edition", description: "FIXTURE: publish the morning edition.", next_run_et: "Tomorrow 9:00 AM ET" },
    { name: "injury_refresh", description: "FIXTURE: refresh the injury report.", next_run_et: null },
  ],
  recent_jobs: [
    { id: 9003, name: "publish_edition", status: "succeeded", attempts: 1, created_at: iso(46), finished_at: iso(45), error: null },
    { id: 9002, name: "injury_refresh", status: "failed", attempts: 3, created_at: iso(195), finished_at: iso(190), error: "FIXTURE: provider timeout after 30 s." },
    { id: 9001, name: "settle_tickets", status: "running", attempts: 1, created_at: iso(2), finished_at: null, error: null },
  ],
  dead_letter: 1,
};


// ---------- V3: player intelligence, props, lineups ----------
const headshot = (name, color) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="${color}"/><circle cx="40" cy="30" r="14" fill="#cbd5e1"/><rect x="16" y="50" width="48" height="34" rx="16" fill="#cbd5e1"/><text x="40" y="76" font-size="9" font-family="sans-serif" text-anchor="middle" fill="#0d1720">FIXTURE</text></svg>`)}`;
const JERSEY = { 9001: "2", 9002: "22", 9003: "4", 9004: null, 9005: "15", 9010: "14" };
const HEAD = { 9001: headshot("A", "#1d42ba"), 9002: headshot("B", "#0077c0"), 9005: headshot("E", "#0e2240") }; // others → initials fallback
const playerRef = (p) => ({ id: p.id, name: p.name, team_abbr: p.team_abbr, position: p.position, jersey: JERSEY[p.id] ?? null, headshot_url: HEAD[p.id] ?? null });
const OPP = { DET: "ORL", ORL: "DET", BOS: "NYK", NYK: "BOS", LAL: "DEN", DEN: "LAL", MIA: "CHI", CHI: "MIA" };
const GAME_OF = { DET: G1, ORL: G1, BOS: G2, NYK: G2, LAL: G3, DEN: G3 };

// deterministic synthetic game logs (newest first), 24 appearances per player with history
const rnd = (seed) => { let x = seed % 2147483647; return () => (x = (x * 48271) % 2147483647) / 2147483647; };
const LOGS = new Map();
for (const p of PLAYERS) {
  if (p.games == null) { LOGS.set(p.id, []); continue; }
  const r = rnd(p.id * 7919);
  const n = p.id === 9003 ? 7 : 24;
  const opps = ["ORL", "BOS", "NYK", "LAL", "DEN", "MIA", "CHI", "DET"].filter((o) => o !== p.team_abbr);
  LOGS.set(p.id, Array.from({ length: n }, (_, i) => {
    const v = (base, spread) => Math.max(0, Math.round(base + (r() - 0.5) * 2 * spread));
    const pts = v(p.pts, 9), reb = v(p.reb, 4), ast = v(p.ast, 4);
    const tp = 100 + Math.round(r() * 25), op = 100 + Math.round(r() * 25);
    return { game_id: `FIX-LOG-${p.id}-${i}`, date: shift(TODAY, -(1 + i * 2 + (i > 9 ? 3 : 0))), opp_abbr: opps[i % opps.length], is_home: i % 2 === 0, starter: p.id === 9002 ? i % 3 !== 0 : i === 5 ? null : true,
      result: tp === op ? null : tp > op ? "W" : "L", team_points: tp, opp_points: op,
      min: v(p.min, 5), pts, reb, ast, fg3m: v(p.fg3m, 2), stl: v(1, 1), blk: v(0.6, 1), tov: v(2.5, 2), pra: pts + reb + ast, fga: v(p.pts * 0.75, 4), fta: v(4, 3), usage: i % 6 === 0 ? null : +(0.2 + r() * 0.1).toFixed(3) };
  }));
}
const statOf = (g, stat) => ({ pr: g.pts + g.reb, pa: g.pts + g.ast, ra: g.reb + g.ast }[stat] ?? g[stat] ?? 0);
const WINDOW_N = { L3: 3, L5: 5, L10: 10, L15: 15, L20: 20, L30: 30 };
const filterLogs = (id, q) => (LOGS.get(Number(id)) ?? []).filter((g) => (!q.venue || (q.venue === "home") === g.is_home) && (!q.role || (q.role === "starter") === (g.starter === true)) && (!q.opponent || g.opp_abbr === q.opponent));
const pick = (logs, win) => (WINDOW_N[win] ? logs.slice(0, WINDOW_N[win]) : logs);
const avg = (logs, stat) => (logs.length ? +(logs.reduce((a, g) => a + statOf(g, stat), 0) / logs.length).toFixed(1) : null);
const STATS = ["min", "pts", "reb", "ast", "fg3m", "stl", "blk", "tov", "pra", "pr", "pa", "ra"];
function summary(logs, stat) {
  const xs = logs.map((g) => statOf(g, stat)).sort((a, b) => a - b);
  const qt = (f) => xs[Math.min(xs.length - 1, Math.floor(f * (xs.length - 1) + 0.5))];
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  return { mean: +mean.toFixed(1), median: qt(0.5), min: xs[0], max: xs[xs.length - 1], sd: xs.length < 2 ? null : +Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length - 1)).toFixed(2), p25: qt(0.25), p75: qt(0.75) };
}
function averages(id) {
  const logs = LOGS.get(Number(id));
  if (!logs) return null;
  const win = (key, label, requested, rows, extra = {}) => ({ key, label, requested, games: rows.length, missed: requested ? (key === "L10" ? 2 : 0) : null, small_sample: rows.length < 8, available: rows.length > 0, note: rows.length === 0 ? "FIXTURE: no appearances in this window" : null, stats: rows.length ? Object.fromEntries(STATS.map((s) => [s, summary(rows, s)])) : {}, ...extra });
  return {
    definition: "FIXTURE definition: per-game averages over the player's most recent appearances; games the player missed are not counted as zeros.",
    windows: [
      ...Object.entries(WINDOW_N).map(([k, n]) => win(k, k, n, logs.slice(0, n))),
      win("season", "Season", null, logs),
      win("prev_season", "Previous season", null, [], { note: "FIXTURE: previous season not loaded" }),
      win("playoffs", "Playoffs", null, [], { note: "FIXTURE: not ingested" }),
    ],
  };
}
function threshold(id, q) {
  const stat = q.get("stat") || "pts", line = Number(q.get("line") ?? 0), window = q.get("window") || "L10";
  const logs = pick(filterLogs(id, { venue: q.get("venue"), role: q.get("role") }), window);
  const games = logs.map((g) => { const value = statOf(g, stat); return { game_id: g.game_id, date: g.date, opp_abbr: g.opp_abbr, is_home: g.is_home, starter: g.starter, min: g.min, value, outcome: value > line ? "over" : value < line ? "under" : "equal" }; }).reverse();
  const c = (o) => games.filter((g) => g.outcome === o).length;
  return { player_id: Number(id), stat, line, window, measurement: "A", label: "FIXTURE: Historical results versus today's selected threshold (descriptive)", n: games.length, over: c("over"), under: c("under"), equal: c("equal"),
    frequency_over: games.length ? +(c("over") / games.length).toFixed(3) : null, average: avg(logs, stat), games,
    market_history: Number(id) === 9001 && stat === "pts" ? { available: true, n: 6, over: 4, under: 2, push: 0 } : { available: false, reason: "FIXTURE: no historical quoted lines are stored for this player and market." },
    notes: ["FIXTURE note: counts of past games are descriptive and are not a probability.", "FIXTURE note: the threshold is applied to past games regardless of the line quoted at the time."] };
}
function splits(id) {
  const logs = LOGS.get(Number(id));
  if (!logs) return null;
  const row = (group, label, rows) => ({ group, label, games: rows.length, small_sample: rows.length < 8, ...Object.fromEntries(["min", "pts", "reb", "ast", "fg3m", "pra"].map((s) => [s, avg(rows, s)])) });
  return { splits: logs.length ? [row("venue", "Home", logs.filter((g) => g.is_home)), row("venue", "Away", logs.filter((g) => !g.is_home)), row("role", "Starter", logs.filter((g) => g.starter === true)), row("role", "Bench", logs.filter((g) => g.starter === false)), row("result", "Wins", logs.filter((g) => g.result === "W")), row("rest", "Back-to-back", logs.slice(0, 3))] : [], notes: ["FIXTURE note: rows flagged small sample have fewer than 8 games."] };
}

const PROP_MARKETS = [
  ...["pts", "reb", "ast", "fg3m", "pra"].map((k) => ({ key: `player_${k}`, label: `FIXTURE ${k.toUpperCase()}`, stat: k, operational: true, note: null })),
  { key: "player_stl", label: "FIXTURE STL", stat: "stl", operational: false, note: "FIXTURE: no registered model for steals" },
];
let manualId = 700;
const MANUAL = [
  { id: ++manualId, game_id: "FIX-G1", game_label: "DET @ ORL", player_id: 9001, player_name: "FIXTURE Player A", market: "player_ast", line: 8.5, over_price: -120, under_price: 100, book: "FIXTUREBOOK-2", origin: "owner_entered", observed_at: iso(70), source_ref: "FIXTURE screenshot ref", note: "FIXTURE seed entry", created_by: USER.email, created_at: iso(69), withdrawn: false },
];
function propRows() {
  const mk = (pid, stat, o = {}) => {
    const p = PLAYERS.find((x) => x.id === pid), logs = LOGS.get(pid) ?? [], g = GAME_OF[p.team_abbr];
    const manual = MANUAL.find((m) => !m.withdrawn && m.player_id === pid && m.market === `player_${stat}`);
    const line = manual ? manual.line : (o.line ?? null);
    const last10 = logs.slice(0, 10);
    const sel = TODAY_SELECTIONS.find((s) => s.subject_id === pid && s.market === `player_${stat}`);
    const has = logs.length > 0;
    return { player_id: pid, player_name: p.name, headshot_url: HEAD[pid] ?? null, team_abbr: p.team_abbr, opp_abbr: OPP[p.team_abbr], game_id: g.game_id, game_label: g.game_label, market: `player_${stat}`, stat,
      line, over_price: manual ? manual.over_price : (o.over ?? null), under_price: manual ? manual.under_price : (o.under ?? null), book: manual ? manual.book : (o.book ?? null), origin: manual ? manual.origin : (o.origin ?? null), quote_at: line == null ? null : iso(40),
      l5: avg(logs.slice(0, 5), stat), l10: avg(last10, stat), l20: avg(logs.slice(0, 20), stat), season_avg: avg(logs, stat), n_games: logs.length,
      hist_over: line == null || !has ? null : last10.filter((x) => statOf(x, stat) > line).length, hist_n: line == null || !has ? null : last10.length,
      proj_min: has ? 33 : null, projection: has ? +(avg(last10, stat) * 1.02).toFixed(1) : null, p10: has ? +(avg(last10, stat) * 0.6).toFixed(1) : null, p90: has ? +(avg(last10, stat) * 1.45).toFixed(1) : null,
      availability: pid === 9004 ? "Questionable" : "available", lineup_role: !has ? null : pid === 9002 ? "bench" : "starter", lineup_status: pid === 9005 ? "confirmed" : pid === 9003 ? "unknown" : "projected",
      model_ready: stat !== "pra" && has, model_status: stat === "pra" ? "FIXTURE: candidate, not promoted" : has ? "production" : "FIXTURE: insufficient history",
      selection: sel ? { id: sel.id, side: sel.side, line: sel.line ?? null, book: sel.book ?? null, classification: sel.classification, prob: sel.prob, prob_low: sel.prob_low, prob_high: sel.prob_high } : null, updated_at: has ? iso(38) : null };
  };
  const B = "FIXTUREBOOK";
  const base = [
    [9001, "pts", { line: 24.5, over: -105, under: -115, book: B, origin: "provider" }],
    [9001, "ast", {}],
    [9002, "reb", { line: 8.5, over: -118, under: 102, book: B, origin: "provider" }],
    [9003, "ast", {}],
    [9004, "fg3m", {}],
    [9005, "pts", { line: 27.5, over: -112, under: -108, book: "Kalshi", origin: "provider" }],
    [9005, "pra", { line: 46.5, origin: "hypothetical" }],
  ];
  // a manual entry for a player/market that has no row yet adds one
  const extra = MANUAL.filter((m) => !m.withdrawn && m.game_id !== "FIX-Y1" && GAME_OF[PLAYERS.find((x) => x.id === m.player_id)?.team_abbr] && !base.some(([i, k]) => i === m.player_id && `player_${k}` === m.market)).map((m) => [m.player_id, m.market.replace("player_", ""), {}]);
  const seen = new Set();
  return [...base, ...extra].filter(([i, k]) => !seen.has(`${i}:${k}`) && seen.add(`${i}:${k}`)).map(([i, k, o]) => mk(i, k, o));
}
function playerProps(q, gameId) {
  let items = (q.get("date") && q.get("date") !== TODAY) ? [] : propRows();
  const gid = gameId ?? q.get("game_id");
  if (gid) items = items.filter((r) => r.game_id === gid);
  if (q.get("team")) items = items.filter((r) => r.team_abbr === q.get("team"));
  if (q.get("market")) items = items.filter((r) => r.market === q.get("market"));
  if (q.get("q")) items = items.filter((r) => r.player_name.toLowerCase().includes(q.get("q").toLowerCase()));
  if (q.get("quoted") === "true") items = items.filter((r) => r.origin !== null);
  if (q.get("lineup_status")) items = items.filter((r) => r.lineup_status === q.get("lineup_status"));
  if (q.get("model_ready")) items = items.filter((r) => r.model_ready === (q.get("model_ready") === "true"));
  return { date: q.get("date") || TODAY, markets: PROP_MARKETS, quote_status: { provider_configured: true, message: "FIXTURE: provider quotes cover DET @ ORL and LAL @ DEN only." }, ...page(items, q) };
}
function createManual(body) {
  const p = PLAYERS.find((x) => x.id === Number(body.player_id)), g = GAMES_TODAY.find((x) => x.id === body.game_id);
  if (!p || !g || !PROP_MARKETS.some((m) => m.key === body.market) || typeof body.line !== "number" || !["owner_entered", "hypothetical"].includes(body.origin)) return { __status: 422, ...err("invalid", "FIXTURE: unknown game, player or market, or the line is not a number.") };
  if (body.origin === "owner_entered" && body.over_price == null && body.under_price == null) return { __status: 422, ...err("invalid", "FIXTURE: an owner-entered quote needs at least one price.") };
  const entry = { id: ++manualId, game_id: g.id, game_label: g.label, player_id: p.id, player_name: p.name, market: body.market, line: body.line, over_price: body.over_price ?? null, under_price: body.under_price ?? null, book: body.book ?? null, origin: body.origin, observed_at: body.observed_at ?? null, source_ref: body.source_ref ?? null, note: body.note ?? null, created_by: USER.email, created_at: new Date().toISOString(), withdrawn: false };
  MANUAL.unshift(entry);
  return { entry };
}

const lp = (pid, role, o = {}) => { const p = PLAYERS.find((x) => x.id === pid); return { player_id: pid, name: p.name, headshot_url: HEAD[pid] ?? null, jersey: JERSEY[pid] ?? null, position: p.position, role, availability: "available", injury_detail: null, proj_min: 33, recent_min: p.min, starts_last10: role === "starter" ? 10 : 3, ...o }; };
const gen = (team, i, role, o = {}) => ({ player_id: null, name: `FIXTURE ${team} ${role === "starter" ? "S" : "R"}${i}`, headshot_url: null, jersey: String(10 + i), position: ["G", "G", "F", "F", "C"][i % 5], role, availability: "available", injury_detail: null, proj_min: role === "starter" ? 30 - i : 14, recent_min: role === "starter" ? 29.5 - i : null, starts_last10: role === "starter" ? 9 : 0, ...o });
function teamLineup(abbr) {
  const team = T[abbr];
  const out = allGames().flatMap((g) => [...g.injuries.home, ...g.injuries.away]).filter((i) => i.team_abbr === abbr && /out|doubt/i.test(i.status)).map((i) => ({ player_id: null, name: i.player_name, headshot_url: null, jersey: null, position: null, role: "bench", availability: i.status, injury_detail: i.detail, proj_min: null, recent_min: null, starts_last10: null }));
  const own = PLAYERS.filter((p) => p.team_abbr === abbr && p.games != null);
  if (abbr === "BOS") return { team, status: "unknown", source: "FIXTURE: no basis", verified_at: null, note: "FIXTURE: no recent confirmed starting five is on record.", starters: [], bench: own.map((p) => lp(p.id, "bench", { proj_min: null })), unavailable: out };
  const status = abbr === "DEN" || abbr === "CHI" || abbr === "MIA" ? "confirmed" : "projected";
  const starters = [...own.filter((p) => p.id !== 9002).map((p) => lp(p.id, "starter")), ...[1, 2, 3, 4, 5].map((i) => gen(abbr, i, "starter"))].slice(0, 5);
  if (abbr === "DET") starters[1] = { ...starters[1], name: "FIXTURE Player G", availability: "Questionable", injury_detail: "FIXTURE knee" };
  return { team, status, source: status === "confirmed" ? "FIXTURE box score" : "FIXTURE projection (last confirmed five + injury report)", verified_at: status === "confirmed" ? iso(20) : iso(60), note: status === "confirmed" ? "FIXTURE: starters listed in the source box score." : "FIXTURE: projected by GIZER; not an official lineup.", starters, bench: [...own.filter((p) => p.id === 9002).map((p) => lp(p.id, "bench")), gen(abbr, 6, "bench"), gen(abbr, 7, "bench", { proj_min: null })], unavailable: out };
}
const gameLineups = (g) => ({ home: teamLineup(g.home.abbr), away: teamLineup(g.away.abbr) });

const PROVIDERS = [
  { provider: "FIXTURE-stats", name: "FIXTURE Stats Feed", categories: ["schedule", "box scores"], configured: true, credential: "not_required", status: "ok", last_success_at: iso(50), last_error_at: null, last_error: null, calls_this_month: 1840, quota_used: 1840, quota_limit: null, monthly_cost_usd: 0, limitations: ["FIXTURE: box scores arrive after the final buzzer."], setup: "FIXTURE: no credential needed." },
  { provider: "FIXTURE-quotes", name: "FIXTURE Quotes API", categories: ["game quotes", "player props"], configured: true, credential: "present", status: "degraded", last_success_at: iso(40), last_error_at: iso(55), last_error: "FIXTURE: HTTP 429 from provider.", calls_this_month: 320, quota_used: 320, quota_limit: 500, monthly_cost_usd: 30, limitations: ["FIXTURE: free tier covers two books.", "FIXTURE: no historical lines."], setup: "FIXTURE: set FIXTURE_QUOTES_API_KEY in the server .env and restart the worker." },
  { provider: "FIXTURE-lineups", name: "FIXTURE Lineups Feed", categories: ["starting lineups"], configured: false, credential: "missing", status: "not_configured", last_success_at: null, last_error_at: null, last_error: null, calls_this_month: 0, quota_used: 0, quota_limit: 1000, monthly_cost_usd: 0, limitations: [], setup: "FIXTURE: set FIXTURE_LINEUPS_API_KEY in the server .env." },
];
PROVIDERS.push({ provider: "kalshi", name: "FIXTURE Kalshi (public market data)", categories: ["exchange prices"], configured: true, credential: "not_required", status: "ok", last_success_at: iso(14), last_error_at: null, last_error: null, calls_this_month: 8640, quota_used: 8640, quota_limit: null, monthly_cost_usd: 0, limitations: ["FIXTURE: polled about every 5 minutes; not a streaming feed."], setup: "FIXTURE: no credential needed for public market data." });
const strat = (key, label, kind, s) => ({ key, label, kind, ...zeroSummary(), ...s });
const STRATEGIES = {
  groups: [
    strat("spread", "FIXTURE Spread", "market", { tickets: 14, settled: 13, wins: 7, losses: 6, hit_rate: 0.538, hit_rate_ci: [0.291, 0.768], avg_model_prob: 0.561, staked_units: 13, pnl_units: 0.37, roi: 0.028, roi_ci: [-0.4, 0.46], priced_tickets: 13, unresolved: 1 }),
    strat("player_pts", "FIXTURE Player points", "market", { tickets: 9, settled: 8, wins: 5, losses: 3, hit_rate: 0.625, hit_rate_ci: null, avg_model_prob: 0.557, staked_units: 8, priced_tickets: 0, unresolved: 1 }),
    strat("player_reb", "FIXTURE Player rebounds", "market", {}),
    ...BY_ENGINE.map((e) => strat(e.engine.toLowerCase(), e.engine, "engine", e)).map(({ engine, ...r }) => r),
    ...BY_STRUCTURE.map((e) => strat(e.structure.toLowerCase(), e.structure, "structure", e)).map(({ structure, ...r }) => r),
  ],
  forecast: [{ stat: "pts", n: 412, mae: 5.21, coverage_80: 0.78 }, { stat: "reb", n: 398, mae: 2.04, coverage_80: 0.81 }, { stat: "ast", n: 12, mae: null, coverage_80: null }],
  disclaimer: "FIXTURE disclaimer: strategy results are simulated in virtual units. Groups with few settled records carry wide intervals.",
};


// ---------- Core Intelligence V1: Kalshi, minutes, availability events ----------
// Kalshi sync is deliberately stale in the fixtures (14 minutes old against a 5 minute poll).
const KSYNC = { last_sync_at: iso(14), age_minutes: 14, poll_minutes: 5, stale: true, note: "FIXTURE: prices are polled about every 5 minutes and stored as observations; the last poll is overdue." };
const kSeries = (prices, { bidAsk = true, startMin = 240, step = 30 } = {}) => prices.map((pr, i) => ({ at: iso(startMin - i * step), price: pr, yes_bid: bidAsk ? +(pr - 0.02).toFixed(3) : null, yes_ask: bidAsk ? +(pr + 0.02).toFixed(3) : null, last_price: +(pr - 0.01).toFixed(3), spread: bidAsk ? 0.04 : null, volume: 400 + i * 310, open_interest: 900 + i * 120, status: "open" }));
function kRow(o) {
  const ser = o.series ?? [];
  const first = ser[0]?.price ?? null, last = ser[ser.length - 1]?.price ?? null;
  const back = (n) => (ser.length > n ? +(last - ser[ser.length - 1 - n].price).toFixed(3) : null);
  const g = { "FIX-G1": "DET @ ORL", "FIX-G2": "BOS @ NYK", "FIX-G3": "LAL @ DEN" }[o.game_id] ?? null;
  const lastPt = ser[ser.length - 1];
  return {
    ticker: o.ticker, event_ticker: `KXFIX-${o.game_id}`, series: "KXFIXTURE", game_id: o.game_id, game_label: g,
    kind: o.kind, market: o.market ?? null, stat: o.stat ?? null, stat_label: o.stat_label ?? null, player_id: o.player_id ?? null, player_name: o.player_name ?? null, team_abbr: o.team_abbr ?? null,
    title: o.title, threshold: o.threshold ?? null, comparator: o.comparator ?? null, contract_type: o.contract_type ?? "threshold",
    interpretation: o.interpretation ?? "normalized", interpretation_note: o.interpretation_note ?? null, protected: Boolean(o.protected),
    status: "open", open_time: iso(600), close_time: tip(TODAY, 3),
    yes_bid: lastPt?.yes_bid ?? null, yes_ask: lastPt?.yes_ask ?? null, no_bid: lastPt?.yes_ask == null ? null : +(1 - lastPt.yes_ask).toFixed(3), no_ask: lastPt?.yes_bid == null ? null : +(1 - lastPt.yes_bid).toFixed(3), last_price: lastPt?.last_price ?? null,
    volume: lastPt?.volume ?? null, open_interest: lastPt?.open_interest ?? null, yes_ask_size: lastPt ? 120 : null, yes_bid_size: lastPt ? 85 : null,
    price: last, first_observed: first, first_observed_at: ser[0]?.at ?? null, change_since_first: first == null ? null : +(last - first).toFixed(3),
    high: ser.length ? Math.max(...ser.map((x) => x.price)) : null, low: ser.length ? Math.min(...ser.map((x) => x.price)) : null, spread: lastPt?.spread ?? null,
    windows: { "5m": null, "15m": back(1) == null ? null : +(back(1) / 2).toFixed(3), "30m": back(1), "60m": back(2), "3h": back(6) },
    observations: ser.length, last_observed_at: lastPt?.at ?? null, first_seen_at: ser[0]?.at ?? iso(240), _series: ser,
  };
}
const KALSHI = [
  kRow({ ticker: "KXFIX-A-PTS25", game_id: "FIX-G1", kind: "player", market: "player_pts", stat: "pts", stat_label: "FIXTURE Points", player_id: 9001, player_name: "FIXTURE Player A", team_abbr: "DET", title: "FIXTURE Player A: 25+ points", threshold: 24.5, comparator: ">= 25", series: kSeries([0.5, 0.52, 0.51, 0.55, 0.58, 0.56, 0.57, 0.6, 0.565]) }),
  kRow({ ticker: "KXFIX-A-PTS30", game_id: "FIX-G1", kind: "player", market: "player_pts", stat: "pts", stat_label: "FIXTURE Points", player_id: 9001, player_name: "FIXTURE Player A", team_abbr: "DET", title: "FIXTURE Player A: 30+ points", threshold: 29.5, comparator: ">= 30", series: kSeries([0.27, 0.25, 0.24], { startMin: 90 }) }),
  kRow({ ticker: "KXFIX-A-DD", game_id: "FIX-G1", kind: "player", stat: null, stat_label: "FIXTURE Double double", player_id: 9001, player_name: "FIXTURE Player A", team_abbr: "DET", title: "FIXTURE Player A: Double Double (protected)", contract_type: "protected", protected: true, interpretation: "unsupported", interpretation_note: "FIXTURE: protected double-double contract; settlement terms differ from a plain stat threshold, so GIZER tracks the price but does not evaluate it.", series: kSeries([0.33, 0.35, 0.34], { startMin: 90 }) }),
  kRow({ ticker: "KXFIX-E-REB10", game_id: "FIX-G3", kind: "player", market: "player_reb", stat: "reb", stat_label: "FIXTURE Rebounds", player_id: 9005, player_name: "FIXTURE Player E", team_abbr: "DEN", title: "FIXTURE Player E: 10+ rebounds", threshold: 9.5, comparator: ">= 10", series: kSeries([0.71], { startMin: 14, bidAsk: false }) }),
  kRow({ ticker: "KXFIX-G1-ML", game_id: "FIX-G1", kind: "game", market: "moneyline", stat_label: "FIXTURE Winner", team_abbr: "DET", title: "FIXTURE DET at ORL: Detroit wins", comparator: "wins", contract_type: "winner", series: kSeries([0.46, 0.45, 0.44, 0.44], { startMin: 120 }) }),
  kRow({ ticker: "KXFIX-G3-TOT", game_id: "FIX-G3", kind: "total", market: "total", stat_label: "FIXTURE Total points", title: "FIXTURE LAL at DEN: over 229.5 points", threshold: 229.5, comparator: "> 229.5", series: kSeries([0.5, 0.5, 0.52], { startMin: 90 }) }),
  kRow({ ticker: "KXFIX-G2-MISC", game_id: "FIX-G2", kind: "other", stat_label: null, title: "FIXTURE BOS at NYK: first basket scorer bundle", interpretation: "unmatched", interpretation_note: null, series: kSeries([0.12, 0.12], { startMin: 60 }) }),
];
const kPublic = ({ _series, ...r }) => r;
function kalshiMarkets(q) {
  const date = q.get("date") || TODAY;
  let items = date === TODAY ? KALSHI : [];
  for (const k of ["game_id", "kind", "market", "interpretation"]) if (q.get(k)) items = items.filter((r) => r[k] === q.get(k));
  if (q.get("player_id")) items = items.filter((r) => String(r.player_id) === q.get("player_id"));
  if (q.get("q")) items = items.filter((r) => `${r.title} ${r.player_name ?? ""}`.toLowerCase().includes(q.get("q").toLowerCase()));
  const sort = q.get("sort") || "volume";
  items = [...items].sort((a, b) => sort === "movement" ? Math.abs(b.change_since_first ?? 0) - Math.abs(a.change_since_first ?? 0) : sort === "player" ? (a.player_name ?? "~").localeCompare(b.player_name ?? "~") || (a.threshold ?? 0) - (b.threshold ?? 0) : sort === "spread" ? (b.spread ?? -1) - (a.spread ?? -1) : (b.volume ?? 0) - (a.volume ?? 0));
  const all = date === TODAY ? KALSHI : [];
  const c = (i) => all.filter((r) => r.interpretation === i).length;
  const pg = page(items.map(kPublic), q);
  return { date, sync: KSYNC, counts: { total: all.length, normalized: c("normalized"), unsupported: c("unsupported"), unmatched: c("unmatched") }, events: date === TODAY ? GAMES_TODAY.map((g) => ({ game_id: g.id, label: g.label })) : [], ...pg,
    notes: ["FIXTURE note: Kalshi contracts are thresholds with their own settlement rules, not sportsbook over/under lines.", "FIXTURE note: a market price is the bid/ask midpoint when both exist, otherwise the last trade."] };
}
function kalshiDetail(ticker) {
  const r = KALSHI.find((x) => x.ticker === ticker) ?? LG.kalshi.find((x) => x.ticker === ticker);
  if (!r) return null;
  const logs = r.player_id ? (LOGS.get(r.player_id) ?? []) : [];
  const hist = (n) => { const rows = n ? logs.slice(0, n) : logs; const vals = rows.map((g) => statOf(g, r.stat)); const over = vals.filter((v) => v > r.threshold).length, equal = vals.filter((v) => v === r.threshold).length; return { n: rows.length, over, under: rows.length - over - equal, equal, frequency_over: rows.length ? +(over / rows.length).toFixed(3) : null, average: avg(rows, r.stat) }; };
  const sel = r.ticker === "KXFIX-A-PTS25" ? S.g1b : null;
  const normalized = r.interpretation === "normalized";
  return {
    market: kPublic(r),
    rules: { primary: `FIXTURE rule: if ${r.title.replace("FIXTURE ", "")} is recorded in the official box score, the market resolves to Yes.`, secondary: r.protected ? "FIXTURE secondary rule: if the player does not play, the protected contract resolves at the last traded price." : r.kind === "other" ? null : "FIXTURE secondary rule: overtime counts. A postponed game voids the market.", settlement_note: "FIXTURE: rules are reproduced as listed by the exchange; GIZER does not interpret them beyond the threshold shown." },
    series: r._series,
    timeline: r.game_id === "FIX-G1" ? [
      { at: iso(150), type: "availability", own_player: false, text: "FIXTURE Player F (ORL): Questionable → Out", source: "FIXTURE-injury-feed", source_published_at: iso(155) },
      { at: iso(75), type: "lineup", own_player: r.player_id === 9001, text: "FIXTURE: DET projected lineup updated — FIXTURE Player A listed as starter", source: "FIXTURE projection", source_published_at: null },
      { at: iso(400), type: "market_status", own_player: r.player_id === 9001, text: "FIXTURE: market opened", source: "FIXTURE exchange", source_published_at: null },
    ] : [],
    history: normalized && r.player_id && r.threshold != null && logs.length ? { L5: hist(5), L10: hist(10), L20: hist(20), season: hist(0) } : null,
    research: normalized && r.player_id ? {
      player: { id: r.player_id, name: r.player_name, headshot_url: HEAD[r.player_id] ?? null, position: PLAYERS.find((p) => p.id === r.player_id)?.position ?? null },
      model_ready: r.stat === "pts",
      projection: r.ticker === "KXFIX-E-REB10" ? null : { mean: 26.8, p10: 16.6, p90: 37.8, proj_min: 33, created_at: iso(45) },
      selections: sel ? [{ id: sel.id, side: "over", classification: "standard", prob: 0.561, prob_low: 0.511, prob_high: 0.611, breakeven: 0.565, rejection_reasons: [] }, { id: 99001, side: "under", classification: "rejected", prob: 0.439, prob_low: 0.389, prob_high: 0.489, breakeven: 0.435, rejection_reasons: ["FIXTURE: edge below the minimum threshold."] }] : [],
      note: "FIXTURE note: the model was fitted without market prices; its probability is not derived from the Kalshi price.",
    } : null,
    sync: KSYNC,
    notes: ["FIXTURE note: prices are stored observations from periodic polls.", "FIXTURE note: events on the timeline are context only."],
  };
}

const MIN_MODEL = { name: "FIXTURE-minutes-ridge", version: "0.1.0", status: "candidate" };
const MIN_META = { model: MIN_MODEL, uncertainty: "FIXTURE: the minutes band is the candidate model's 80% range and has not passed validation.", restrictions_note: "FIXTURE: minutes restrictions are only shown when a source states one; none is inferred.", tiers: ["35+", "30–34.9", "25–29.9", "20–24.9", "Below 20"], rules: { role_change_min_diff: 6, returned_gap_days: 10 } };
const MIN_CLASS = { 9001: ["high_minute_starter", "FIXTURE High-minute starter", "FIXTURE: started 10 of the last 10 and averaged over 34 minutes."], 9002: ["variable", "FIXTURE Variable role", "FIXTURE: minutes ranged widely over the last 10 games and the role alternated between starter and bench."], 9003: ["returning", "FIXTURE Returning", "FIXTURE: 14 days since the previous appearance; minutes may be managed."], 9004: ["uncertain", "FIXTURE Uncertain", "FIXTURE: no appearances in the data and listed Questionable."], 9005: ["stable_starter", "FIXTURE Stable starter", "FIXTURE: starts consistently with low minute variance."] };
function minutesRow(p) {
  const logs = LOGS.get(p.id) ?? [];
  const m = (n) => avg(n ? logs.slice(0, n) : logs, "min");
  const l10 = logs.slice(0, 10).map((g) => g.min);
  const mean = l10.reduce((a, b) => a + b, 0) / (l10.length || 1);
  const [cls, label, reason] = MIN_CLASS[p.id] ?? ["secondary", "FIXTURE Secondary", "FIXTURE: bench role."];
  const has = logs.length > 0, g = GAME_OF[p.team_abbr];
  const proj = has ? +(m(10) * 0.98).toFixed(1) : null;
  return { player_id: p.id, player_name: p.name, headshot_url: HEAD[p.id] ?? null, position: p.position, team_abbr: p.team_abbr, opp_abbr: OPP[p.team_abbr] ?? null, game_id: g?.game_id ?? null,
    availability: p.id === 9004 ? "Questionable" : "available", injury_detail: p.id === 9004 ? "FIXTURE wrist" : null, lineup_role: !has ? null : p.id === 9002 ? "bench" : "starter", lineup_status: p.id === 9005 ? "confirmed" : p.id === 9003 ? "unknown" : "projected",
    proj_min: proj, proj_min_low: has && p.id !== 9003 ? +(proj - 5).toFixed(1) : null, proj_min_high: has && p.id !== 9003 ? +(proj + 4).toFixed(1) : null,
    tier: !has ? null : proj >= 35 ? "35+" : proj >= 30 ? "30–34.9" : proj >= 25 ? "25–29.9" : "20–24.9",
    season_avg: m(0), season_median: has ? [...logs.map((x) => x.min)].sort((a, b) => a - b)[Math.floor(logs.length / 2)] : null, l3: m(3), l5: m(5), l10: m(10), l20: m(20),
    min_l10: has ? Math.min(...l10) : null, max_l10: has ? Math.max(...l10) : null, sd_l10: l10.length > 1 ? +Math.sqrt(l10.reduce((a, b) => a + (b - mean) ** 2, 0) / (l10.length - 1)).toFixed(1) : null,
    starts_l10: has ? logs.slice(0, 10).filter((x) => x.starter === true).length : null, starts_season: has ? logs.filter((x) => x.starter === true).length : null, bench_season: has ? logs.filter((x) => x.starter === false).length : null, games_season: logs.length, games_all: logs.length,
    role_change: p.id === 9002 ? 7.2 : null, returned_recently: p.id === 9003, last_gap_days: p.id === 9003 ? 14 : 2, restriction: null, last_game_date: has ? logs[0].date : "",
    classification: cls, classification_label: label, classification_reason: reason, source_updated_at: has ? iso(38) : null };
}
function minutesList(q) {
  const date = q.get("date") || TODAY;
  let items = date === TODAY ? PLAYERS.filter((p) => GAME_OF[p.team_abbr]).map(minutesRow) : [];
  if (q.get("team")) items = items.filter((r) => r.team_abbr === q.get("team"));
  if (q.get("classification")) items = items.filter((r) => r.classification === q.get("classification"));
  if (q.get("q")) items = items.filter((r) => r.player_name.toLowerCase().includes(q.get("q").toLowerCase()));
  const key = q.get("sort") || "proj_min", dir = q.get("order") === "asc" ? 1 : -1;
  items.sort((a, b) => (a[key] == null) - (b[key] == null) || (typeof a[key] === "string" ? a[key].localeCompare(b[key]) : (a[key] ?? 0) - (b[key] ?? 0)) * dir);
  return { date, ...page(items, q), ...MIN_META };
}
const INJURY_CHANGES = [
  { at: iso(150), player_id: null, player_name: "FIXTURE Player F", headshot_url: null, team_abbr: "ORL", previous_status: "Questionable", current_status: "Out", previous_class: "uncertain", current_class: "out", material: true, detail: "FIXTURE ankle", game_id: "FIX-G1", game_label: "DET @ ORL", source: "FIXTURE-injury-feed", source_published_at: iso(155), lineup_changes: ["FIXTURE: ORL projected starter replaced by FIXTURE ORL S2"], records_to_reassess: 3, qualified_records_affected: 2 },
  { at: iso(210), player_id: null, player_name: "FIXTURE Player I", headshot_url: null, team_abbr: "DEN", previous_status: null, current_status: "Doubtful", previous_class: null, current_class: "unlikely", material: true, detail: "FIXTURE hamstring", game_id: "FIX-G3", game_label: "LAL @ DEN", source: "FIXTURE-injury-feed", source_published_at: null, lineup_changes: [], records_to_reassess: 1, qualified_records_affected: 0 },
  { at: iso(300), player_id: 9001, player_name: "FIXTURE Player A", headshot_url: HEAD[9001], team_abbr: "DET", previous_status: "Probable", current_status: "Available", previous_class: "likely", current_class: "available", material: false, detail: null, game_id: "FIX-G1", game_label: "DET @ ORL", source: "FIXTURE-injury-feed", source_published_at: iso(305), lineup_changes: [], records_to_reassess: 0, qualified_records_affected: 0 },
];


// ---------- bounded /selections (page-audit contract) ----------
const CLASS_RANK = { high_confidence: 0, standard: 0, watchlist: 1, stale: 2, insufficient_evidence: 3, rejected: 4, invalidated: 5 };
const isQual = (x) => (x.classification === "standard" || x.classification === "high_confidence") && !x.invalidated;
function selectionsPage(all, q) {
  let items = [...all].sort((a, b) => (CLASS_RANK[a.classification] ?? 9) - (CLASS_RANK[b.classification] ?? 9) || (a.rank_in_game ?? 99) - (b.rank_in_game ?? 99));
  for (const k of ["market", "game_id"]) if (q.get(k)) items = items.filter((x) => x[k] === q.get(k));
  if (q.get("q")) items = items.filter((x) => `${x.market_label} ${x.subject_name}`.toLowerCase().includes(q.get("q").toLowerCase()));
  const counts = { ranked: items.filter((x) => isQual(x) && x.rank_in_game != null && x.rank_in_game <= 5).length };
  for (const x of items) counts[x.classification] = (counts[x.classification] ?? 0) + 1;
  const c = q.get("classification");
  if (c === "qualified") items = items.filter(isQual);
  else if (c) items = items.filter((x) => x.classification === c);
  if (q.get("ranked") === "true") items = items.filter((x) => isQual(x) && x.rank_in_game != null && x.rank_in_game <= 5);
  if (q.get("slip_ready") === "3") items = items.filter((x) => x.slip_tiers?.legs_3_4);
  else if (q.get("slip_ready") === "6") items = items.filter((x) => x.slip_tiers?.legs_6);
  const limit = Math.max(1, Math.min(1000, Number(q.get("limit") ?? 200)));
  const offset = Math.max(0, Number(q.get("offset") ?? 0));
  return { items: items.slice(offset, offset + limit), total: items.length, counts };
}
const classCounts = (rows) => rows.reduce((m, x) => ((m[x.classification] = (m[x.classification] ?? 0) + 1), m), {});

// ---------- LARGE SLATE MODE ----------
// Production carries thousands of rows per slate. `MOCK_LARGE=1`, or POST /api/v1/__mock/large {"on":true}
// on the mock itself, swaps today's slate for a large synthetic one so the smoke suite can assert that no page
// renders an unbounded list. Everything is generated deterministically and prefixed FIXTURE.
let LARGE = process.env.MOCK_LARGE === "1";
const XT = Object.fromEntries([["ATL", "Atlanta Hawks"], ["BKN", "Brooklyn Nets"], ["CHA", "Charlotte Hornets"], ["CLE", "Cleveland Cavaliers"], ["DAL", "Dallas Mavericks"], ["GSW", "Golden State Warriors"], ["HOU", "Houston Rockets"], ["IND", "Indiana Pacers"], ["LAC", "LA Clippers"], ["MEM", "Memphis Grizzlies"]].map(([abbr, name], i) => [abbr, { id: 20 + i, abbr, name, logo_url: null }]));
const ALLT = { ...T, ...XT };
const LPAIRS = [["DET", "ORL"], ["BOS", "NYK"], ["LAL", "DEN"], ["MIA", "CHI"], ["ATL", "BKN"], ["CHA", "CLE"], ["DAL", "GSW"], ["HOU", "IND"], ["LAC", "MEM"]];
const LG = (() => {
  const games = LPAIRS.map(([a, h], i) => ({
    id: `FIX-L${i + 1}`, date: TODAY, tipoff_utc: tip(TODAY, i % 4), status: "scheduled", home: ALLT[h], away: ALLT[a], home_points: null, away_points: null, venue: `FIXTURE Large Arena ${i + 1}`, label: `${a} @ ${h}`,
    injuries: { home: [inj(`FIXTURE L${i + 1} Injured H`, h, "Out", "FIXTURE ankle")], away: [inj(`FIXTURE L${i + 1} Injured A`, a, "Questionable", "FIXTURE knee")] },
    lineup_status: "Starting lineups: projected", research_completeness: { score: 80, items: [{ name: "Box scores", ok: true, note: "" }, { name: "Starting lineups", ok: false, note: "FIXTURE: projected only" }] },
    environment: { proj_home_points: 112, proj_away_points: 109, proj_total: 221, proj_margin: 3, proj_pace: 99, total_p10: 203, total_p90: 239, notes: [] },
    quotes: quotes(2.5, 221.5), top_picks: [], n_evaluated: 0, n_rejected: 0, no_picks_reason: null,
    lineup: { home: { status: "projected", verified_at: iso(60) }, away: { status: "projected", verified_at: iso(60) } }, props: { quoted_markets: 70, players_projected: 22 },
  }));
  const players = [];
  const sels = [];
  const stats = ["pts", "reb", "ast", "fg3m"];
  games.forEach((g, gi) => {
    for (let k = 0; k < 20; k++) players.push({ id: 20000 + gi * 100 + k, name: `FIXTURE L${gi + 1} Player ${k + 1}`, team_abbr: k < 10 ? g.away.abbr : g.home.abbr, position: ["G", "G", "F", "F", "C"][k % 5], game: g });
    for (let n = 0; n < 178; n++) {
      const pl = players[gi * 20 + (n % 20)], st = stats[n % 4], line = 4.5 + (n % 9) * 3;
      const classification = n < 20 ? "standard" : n < 105 ? "watchlist" : n < 106 ? "stale" : n < 136 ? "insufficient_evidence" : "rejected";
      const o = sel({ game_id: g.id, game_label: g.label, edition_id: 500, market: `player_${st}`, market_label: `FIXTURE ${pl.name.replace("FIXTURE ", "")} Over ${line} ${st.toUpperCase()}`, subject_id: pl.id, subject_name: pl.name, team_abbr: pl.team_abbr, side: "over", line, price_american: -110 + (n % 7) * 10, book: "Kalshi", projection: line + 1, prob: 0.5 + (n % 10) / 100, breakeven: 0.52, sample_size: 40 + n, evidence_score: 50 + (n % 50), classification, rank: n < 5 ? n + 1 : n < 20 ? n + 1 : null, rejection_reasons: classification === "rejected" ? ["FIXTURE: no positive expected difference versus the quoted price."] : classification === "insufficient_evidence" ? ["FIXTURE: sample below the minimum."] : [] });
      sels.push(o);
    }
    g.top_picks = sels.filter((x) => x.game_id === g.id && x.rank_in_game != null && x.rank_in_game <= 5);
    g.n_evaluated = 178; g.n_rejected = 42;
  });
  const bigMetrics = (i) => ({ ece: 0.02 + i / 1000, brier: 0.23, log_loss: 0.66, n_eval: 7000 + i, n_train: 13000, n_calibration: 5500, coverage_80: 0.9, coverage_80_expected: 0.907, best_baseline_mae: 1.45, mae_ratio_vs_best_baseline: 0.99 + i / 500, pseudo_line_note: "FIXTURE: pseudo lines are rolling medians because no historical quoted lines are stored; this note is deliberately long.",
    calibration: Array.from({ length: 20 }, (_, b) => ({ bucket: `${(b * 5)}-${b * 5 + 5}%`, n: 300 + b, predicted: +(b * 0.05 + 0.025).toFixed(3), observed: +(b * 0.05 + 0.03).toFixed(3), ci_low: +(b * 0.05).toFixed(3), ci_high: +(b * 0.05 + 0.06).toFixed(3) })),
    same_player: Object.fromEntries(Array.from({ length: 66 }, (_, k) => [`s${k % 11}|s${Math.floor(k / 6)}x${k}`, +(Math.sin(k) / 2).toFixed(4)])),
    validation: { rows: Array.from({ length: 30 }, (_, k) => ({ pair: `FIXTURE pair ${k}`, n: 7000, copula: 0.24, observed: 0.22, independence: 0.21 })), summary_note: "FIXTURE validation note" } });
  const models = Array.from({ length: 26 }, (_, i) => ({ id: 300 + i, family: `player_${stats[i % 4]}`, name: `FIXTURE-large-model-${i}`, version: "1.0.0", status: i % 3 ? "candidate" : "production", training_period: "2023-10 to 2025-04", calibration_period: "2025-10 to 2026-01", evaluation_period: "2026-01 to 2026-04", limitations: "FIXTURE: synthetic.", promoted_by: null, promoted_at: null, latest_evaluation: { n_obs: 7000 + i, metrics: bigMetrics(i), passed: i % 3 === 0 } }));
  const backtests = Array.from({ length: 27 }, (_, i) => ({ id: 400 + i, family: `player_${stats[i % 4]}`, model_name: `FIXTURE-large-model-${i} 1.0.0`, kind: i % 2 ? "walk_forward" : "holdout", period: "FIXTURE estimate<2026-03-29; validate>=2026-03-29", n_obs: 2000 + i, metrics: bigMetrics(i), passed: i % 2 === 0, notes: "FIXTURE: large-mode backtest.", created_at: iso(60 * 24 + i) }));
  const combosOf = (n, k, sgp) => Array.from({ length: n }, (_, i) => {
    const pick = sgp ? sels.filter((x) => x.game_id === games[i % 9].id).slice(i, i + k) : Array.from({ length: k }, (_, j) => sels[((i + j) % 9) * 178 + i]);
    return combo(`FIX-LARGE-${sgp ? "SGP" : k}-${i}`, `GIZER ${sgp ? "SGP" : ENGINE[k]} #${i + 1}`, pick);
  });
  const combos = { double: combosOf(12, 2), triple: combosOf(12, 3), quad: combosOf(8, 4), five: combosOf(8, 5), six: combosOf(8, 6), sgp: combosOf(18, 2, true), cross: combosOf(30, 2) };
  const kalshi = [];
  players.forEach((pl, pi) => { if (pi % 20 < 8) for (let t = 0; t < 9; t++) { const st = stats[t % 4], th = 5 + t * 3; if (kalshi.length < 640) kalshi.push(kRow({ ticker: `KXFIX-L-${pl.id}-${st}-${th}`, game_id: pl.game.id, kind: "player", market: `player_${st}`, stat: st, stat_label: `FIXTURE ${st.toUpperCase()}`, player_id: pl.id, player_name: pl.name, team_abbr: pl.team_abbr, title: `${pl.name}: ${th}+ ${st}`, threshold: th - 0.5, comparator: `>= ${th}`, interpretation: t === 8 ? "unsupported" : "normalized", interpretation_note: t === 8 ? "FIXTURE: escalator contract." : null, series: kSeries([Math.max(0.03, 0.9 - t * 0.1), Math.max(0.03, 0.88 - t * 0.1)], { startMin: 30 }) })); } });
  for (const k of kalshi) { k.game_label = games.find((g) => g.id === k.game_id)?.label ?? null; }
  const minutes = players.map((pl, i) => ({ ...minutesRow({ id: 9001, name: "x", team_abbr: "DET", position: pl.position }), player_id: pl.id, player_name: pl.name, headshot_url: null, team_abbr: pl.team_abbr, opp_abbr: pl.game.home.abbr === pl.team_abbr ? pl.game.away.abbr : pl.game.home.abbr, game_id: pl.game.id, proj_min: +(36 - (i % 20) * 1.4).toFixed(1), classification: "secondary", classification_label: "FIXTURE Secondary", classification_reason: "FIXTURE: large-mode row." }));
  return { games, players, sels, models, backtests, combos, kalshi, minutes };
})();
for (const x of LG.sels) SEL_BY_ID.set(x.id, x);
const LEDITION = { id: 500, key: `FIXTURE-${TODAY}-large-v1`, kind: "update", version: 1, published_at: iso(20) };
const lcounts = () => ({ ...classCounts(LG.sels), qualified: LG.sels.filter((x) => x.rank_in_game != null && x.rank_in_game <= 5 && isQual(x)).length, combinations: 48, markets_analyzed: LG.sels.length, not_qualified_total: LG.sels.filter((x) => !isQual(x) && x.classification !== "watchlist").length });
const lchanges = () => Array.from({ length: 200 }, (_, i) => ({ type: i % 2 ? "market_move" : "reclassified", text: `FIXTURE change ${i + 1}: FIXTURE L${(i % 9) + 1} Player ${(i % 20) + 1} line moved.` }));

const BOARD_MARKETS = [["player_pts", "Points"], ["player_reb", "Rebounds"], ["player_ast", "Assists"], ["player_fg3m", "Three-pointers made"], ["player_stl", "Steals"], ["player_blk", "Blocks"], ["player_tov", "Turnovers"], ["player_pra", "Points + Rebounds + Assists"], ["player_pr", "Points + Rebounds"], ["player_pa", "Points + Assists"], ["player_ra", "Rebounds + Assists"], ["spread", "Spread"], ["moneyline", "Moneyline"], ["total", "Game total"]];
function statBoards(sels, edition, date, q) {
  const per = Number(q.get("per_stat") || 10);
  const ready = q.get("slip_ready");
  const ok = sels.filter((x) => isQual(x) && (x.prob ?? 0) >= 0.55 && (ready === "3" ? x.slip_tiers?.legs_3_4 : ready === "6" ? x.slip_tiers?.legs_6 : true)).sort((a, b) => (b.prob_low - b.breakeven) - (a.prob_low - a.breakeven) || b.prob - a.prob);
  const boards = BOARD_MARKETS.map(([m, label]) => { const xs = ok.filter((x) => x.market === m); return { market: m, stat: m.startsWith("player_") ? m.slice(7) : null, label, kind: m.startsWith("player_") ? "player" : "game", total: xs.length, items: xs.slice(0, per) }; });
  return { date, edition, policy: "gizer-risk-1.3", min_prob: 0.55, boards, slip_ready: ready ? Number(ready) : null, notes: ["FIXTURE note: same rules as top picks, not capped at five per game.", "FIXTURE note: a model estimate is not an observed hit rate."] };
}
function largeRoute(method, path, q) {
  if (method !== "GET") return undefined;
  if (path === "/games") return { date: TODAY, games: LG.games };
  if (path === "/command-center") { const c = commandCenter(TODAY); return { ...c, edition: LEDITION, editions: [LEDITION], slate: { n_games: 9, games: LG.games }, counts: { markets_analyzed: LG.sels.length, qualified_selections: 180, combinations: 48, high_confidence: 0, rejected: 378 }, lineups_summary: { confirmed: 0, projected: 18, unknown: 0 } }; }
  if (path === "/selections") return { edition: LEDITION, ...selectionsPage(LG.sels, q) };
  if (path === "/picks/by-stat") return statBoards(LG.sels, LEDITION, TODAY, q);
  if (path === "/combos") { const cat = q.get("category") || "double"; return { edition: LEDITION, category: cat, counts: Object.fromEntries(Object.entries(LG.combos).map(([k, v]) => [k, v.length])), items: LG.combos[cat] ?? [] }; }
  if (path === "/editions") return { items: [{ ...LEDITION, counts: lcounts(), changes: lchanges() }] };
  if (path === "/editions/500") {
    const bounded = LG.sels.filter((x) => isQual(x) || x.classification === "watchlist").sort((a, b) => (CLASS_RANK[a.classification] - CLASS_RANK[b.classification]) || (a.rank_in_game ?? 99) - (b.rank_in_game ?? 99)).slice(0, 150);
    return { ...LEDITION, game_date: TODAY, summary: { slate: { n_games: 9 }, narrative: ["FIXTURE narrative for the large slate."], limitations: ["FIXTURE: synthetic large slate."], unresolved: [], rejected: LG.sels.filter((x) => x.classification === "rejected").slice(0, 200).map((x) => ({ label: x.market_label, reasons: x.rejection_reasons })), counts: lcounts() }, changes: lchanges(), content_sha256: "f".repeat(64), selections: bounded, selection_counts: classCounts(LG.sels), combos: Object.values(LG.combos).flat().slice(0, 48) };
  }
  const gm = path.match(/^\/games\/(FIX-L\d+)(\/.*)?$/);
  if (gm) {
    const g = LG.games.find((x) => x.id === gm[1]);
    if (!g) return undefined;
    const mine = LG.sels.filter((x) => x.game_id === g.id);
    if (!gm[2]) return { game: g, team_form: { home: {}, away: {} }, player_projections: LG.players.filter((p) => p.game === g).flatMap((p) => ["pts", "reb", "ast", "fg3m"].map((stat) => ({ player_id: p.id, player_name: p.name, team_abbr: p.team_abbr, stat, mean: 12, p10: 6, p50: 12, p90: 19, proj_min: 28, n_games: 40, injury_status: null }))), selections: [...mine.filter((x) => isQual(x) || x.classification === "watchlist"), ...mine.filter((x) => !isQual(x) && x.classification !== "watchlist").slice(0, 60)], selection_counts: classCounts(mine), sgp: LG.combos.sgp.filter((c) => c.legs[0]?.game_id === g.id), h2h: [], agent_reports: [], unresolved: [] };
    if (gm[2] === "/player-props") { const rows = LG.players.filter((p) => p.game === g).flatMap((p) => ["pts", "reb", "ast"].map((st) => ({ ...propRows()[0], player_id: p.id, player_name: p.name, headshot_url: null, team_abbr: p.team_abbr, opp_abbr: "OPP", game_id: g.id, game_label: g.label, market: `player_${st}`, stat: st, book: "Kalshi", selection: null }))); return { date: TODAY, markets: PROP_MARKETS, quote_status: { provider_configured: true, message: "FIXTURE: 640 player contracts quoted on Kalshi for this slate (polled)." }, ...page(rows, q) }; }
    if (gm[2] === "/lineups") return { game_id: g.id, home: { ...teamLineup("ORL"), team: g.home }, away: { ...teamLineup("DET"), team: g.away } };
    if (gm[2] === "/lineup-history") return { items: [] };
    return undefined;
  }
  if (path === "/kalshi/markets") {
    let items = LG.kalshi;
    for (const k of ["game_id", "kind", "market", "interpretation"]) if (q.get(k)) items = items.filter((r) => r[k] === q.get(k));
    if (q.get("player_id")) items = items.filter((r) => String(r.player_id) === q.get("player_id"));
    if (q.get("q")) items = items.filter((r) => r.title.toLowerCase().includes(q.get("q").toLowerCase()));
    return { date: TODAY, sync: KSYNC, counts: { total: LG.kalshi.length, normalized: LG.kalshi.filter((r) => r.interpretation === "normalized").length, unsupported: LG.kalshi.filter((r) => r.interpretation === "unsupported").length, unmatched: 0 }, events: LG.games.map((g) => ({ game_id: g.id, label: g.label })), ...page(items.map(kPublic), q), notes: ["FIXTURE note: large slate."] };
  }
  if (path === "/kalshi/summary") return { date: TODAY, sync: KSYNC, counts: { total: LG.kalshi.length, normalized: LG.kalshi.filter((r) => r.interpretation === "normalized").length, unsupported: LG.kalshi.filter((r) => r.interpretation === "unsupported").length, unmatched: 0 }, events: LG.games.map((g) => ({ game_id: g.id, label: g.label })), total: LG.kalshi.length, notes: ["FIXTURE note: large slate."] };
  if (path === "/minutes") { let items = [...PLAYERS.filter((p) => [9001, 9005].includes(p.id)).map(minutesRow).map((r) => ({ ...r, proj_min: 40 })), ...LG.minutes]; if (q.get("team")) items = items.filter((r) => r.team_abbr === q.get("team")); if (q.get("q")) items = items.filter((r) => r.player_name.toLowerCase().includes(q.get("q").toLowerCase())); return { date: TODAY, ...page(items, q), ...MIN_META }; }
  if (path === "/player-props") { const rows = LG.players.flatMap((p) => ["pts", "reb"].map((st) => ({ ...propRows()[0], player_id: p.id, player_name: p.name, headshot_url: null, team_abbr: p.team_abbr, opp_abbr: "OPP", game_id: p.game.id, game_label: p.game.label, market: `player_${st}`, stat: st, book: "Kalshi", selection: null }))); return { date: TODAY, markets: PROP_MARKETS, quote_status: { provider_configured: true, message: "FIXTURE: 640 player contracts quoted on Kalshi for this slate (polled)." }, ...page(rows, q) }; }
  if (path === "/lineups") return { date: TODAY, games: LG.games.map((g) => ({ game: { id: g.id, label: g.label, tipoff_utc: g.tipoff_utc, status: g.status, home: g.home, away: g.away }, home: { ...teamLineup("ORL"), team: g.home }, away: { ...teamLineup("DET"), team: g.away } })) };
  if (path === "/injuries") { const items = [...LG.games.flatMap((g) => [...g.injuries.away, ...g.injuries.home].map((r) => ({ ...r, game_label: g.label }))), ...Array.from({ length: 60 }, (_, i) => ({ ...inj(`FIXTURE Off-slate Player ${i}`, ["PHX", "SAS", "UTA", "WAS", "TOR", "POR"][i % 6], "Out", "FIXTURE"), game_label: null }))]; return { as_of: iso(30), source: "FIXTURE-injury-feed", items, changes: [] }; }
  if (path === "/injuries/changes") return { date: TODAY, items: Array.from({ length: 30 }, (_, i) => ({ ...INJURY_CHANGES[0], player_name: `FIXTURE L Change ${i}`, game_id: LG.games[i % 9].id, game_label: LG.games[i % 9].label, material: i % 2 === 0 })).filter((c) => q.get("material") !== "true" || c.material), notes: ["FIXTURE note: large slate."] };
  if (path === "/models") return { items: LG.models };
  if (path === "/backtests") return { items: LG.backtests };
  if (path === "/research-lab") return { findings: [], experiments: LG.backtests, correlation: { pairs: Array.from({ length: 199 }, (_, i) => ({ a: `FIXTURE stat ${i % 11}`, b: `FIXTURE stat ${i % 7}`, rho: +(Math.cos(i) / 2).toFixed(3), n: 7000 })), notes: ["FIXTURE note."] } };
  return undefined;
}


// ---------- JARVIS (assistant, memory, briefings, AI budget) ----------
const VIEWER = { email: "viewer@fixture.test", role: "viewer" };
const J = { state: "ready", convId: 40, msgId: 900, memId: 60, briefId: 80, reqId: 3000 };
const J_MODELS = { standard: "FIXTURE-sonnet-model", deep: "FIXTURE-opus-model", light: "FIXTURE-haiku-model" };
const J_MSG = { ready: "FIXTURE: assistant ready; model provider reachable.", provider_unavailable: "FIXTURE: no provider key is configured on the server.", budget_limited: "FIXTURE: the lifetime AI budget has reached its suspend line.", paused: "FIXTURE: AI requests are paused by the owner." };
const POLICY = { lifetime_cap_usd: 100, suspend_at_usd: 95, daily_cap_usd: 5, allocations: { sonnet: 60, haiku: 15, opus: 15, dev: 10 }, per_request_cap_usd: { standard: 0.5, deep: 2, light: 0.1 }, paused: false, buffer_released: false, notifications: true, updated_at: iso(600), updated_by: USER.email };
const SPEND = { spent: 12.3456, today: 0.4321 };
const jarvisState = () => { const st = POLICY.paused ? "paused" : J.state; return { state: st, message: J_MSG[st], models: J_MODELS, models_verified: true, budget: { spent_usd: +SPEND.spent.toFixed(4), remaining_usd: +(POLICY.lifetime_cap_usd - SPEND.spent).toFixed(4), usable_usd: +(POLICY.suspend_at_usd - SPEND.spent).toFixed(4), today_usd: +SPEND.today.toFixed(4), state: st === "budget_limited" ? "budget_limited" : st === "paused" ? "paused" : "ok" }, daily_cap_usd: POLICY.daily_cap_usd, lifetime_cap_usd: POLICY.lifetime_cap_usd }; };
const CONVS = [];
function resolveContext(c = {}) {
  const out = {};
  const g = allGames().find((x) => x.id === c.game_id) ?? LG.games.find((x) => x.id === c.game_id);
  if (g) out.game = { game_id: g.id, label: g.label, date: g.date };
  const p = PLAYERS.find((x) => String(x.id) === String(c.player_id));
  if (p) out.player = { player_id: p.id, name: p.name, team: p.team_abbr };
  const k = KALSHI.find((x) => x.ticker === c.ticker);
  if (k) out.kalshi_market = { ticker: k.ticker, title: k.title };
  if (c.selection_id != null && SEL_BY_ID.has(Number(c.selection_id))) out.selection = { record_id: Number(c.selection_id) };
  if (c.combo_id != null && Object.values(C).some((x) => x.uid === c.combo_id)) out.combination = { record_id: c.combo_id };
  if (c.date) out.date = c.date;
  if (c.page) out.page = c.page;
  return out;
}
const convRef = ({ messages, tool_activity, ...c }) => c;
const SUGGESTIONS = [
  { label: "FIXTURE: Today's slate overview", text: "Give me the slate overview for today." },
  { label: "FIXTURE: Injury changes that matter", text: "Which injury changes are material today?" },
  { label: "Budget status", text: "/budget" },
  { label: "System health", text: "/health" },
  { label: "FIXTURE: Biggest Kalshi moves", text: "Which Kalshi contracts moved most today?" },
];
const MEMORY = [
  { id: ++J.memId, category: "research", status: "verified", subject_type: "player", subject_id: 9001, text: "FIXTURE memory: FIXTURE Player A has started every game in the stored sample.", sources: ["FIXTURE box scores"], observed_on: TODAY, created_by: "jarvis", created_at: iso(300) },
  { id: ++J.memId, category: "preference", status: "preference", subject_type: null, subject_id: null, text: "FIXTURE memory: the owner prefers tables over prose for slate summaries.", sources: [], observed_on: null, created_by: USER.email, created_at: iso(900) },
];
const BRIEFINGS = [
  { id: ++J.briefId, kind: "morning", date: TODAY, text: "## FIXTURE morning briefing\n\n- 3 games on the slate\n- **1** material injury change\n\n| Game | Lineups |\n|---|---|\n| DET @ ORL | projected |", generator: "FIXTURE-haiku-model", cost_usd: 0.0123, created_at: iso(400) },
  { id: ++J.briefId, kind: "overnight", date: TODAY, text: "FIXTURE overnight briefing: no settled paper tickets changed overnight.", generator: "deterministic", cost_usd: 0, created_at: iso(700) },
];
const J_EVENTS = [
  { id: 1, kind: "availability", severity: "alert", title: "FIXTURE Player F (ORL): Questionable → Out", detail: "FIXTURE ankle; 3 research records to reassess.", game_date: TODAY, occurred_at: iso(150) },
  { id: 2, kind: "lineup", severity: "notice", title: "FIXTURE: DET projected lineup updated", detail: null, game_date: TODAY, occurred_at: iso(75) },
  { id: 3, kind: "system", severity: "info", title: "FIXTURE: afternoon edition published", detail: "FIXTURE detail.", game_date: TODAY, occurred_at: iso(45) },
];
const BREQS = Array.from({ length: 6 }, (_, i) => ({ id: ++J.reqId, at: iso(30 + i * 40), status: ["settled", "settled", "released", "reserved", "assumed", "settled"][i], bucket: ["sonnet", "haiku", "opus", "sonnet", "sonnet", "dev"][i], model: Object.values(J_MODELS)[i % 3], task: ["jarvis.chat", "briefing.morning", "jarvis.deep", "jarvis.chat", "jarvis.chat", "dev.eval"][i], reserved_usd: 0.05 + i / 100, actual_usd: i === 2 || i === 3 ? null : 0.031 + i / 200, input_tokens: 4200 + i * 100, output_tokens: 600 + i * 10, cache_read_tokens: i % 2 ? 3000 : 0, cache_write_tokens: 0, attempt: 1, routing: { handler: "model" }, error: i === 2 ? "FIXTURE: provider timeout; reservation released." : null, conversation_id: null }));
const usage = (key, n, u) => ({ key, requests: n, usd: u, input_tokens: n * 4200, output_tokens: n * 610, cache_read_tokens: n * 1500, cache_write_tokens: n * 200 });
function aiBudget() {
  const st = jarvisState();
  return { policy: POLICY, spent_usd: st.budget.spent_usd, pending_usd: 0.12, remaining_usd: st.budget.remaining_usd, usable_usd: st.budget.usable_usd, today_usd: st.budget.today_usd, month_usd: 9.87, state: st.budget.state,
    checkpoints: [10, 25, 50, 75, 90].map((pct) => ({ pct, usd: pct, reached: SPEND.spent >= pct })),
    buckets: [["sonnet", 8.1], ["haiku", 1.9], ["opus", 1.6], ["dev", 0.75]].map(([bucket, used_usd]) => ({ bucket, allocation_usd: POLICY.allocations[bucket], used_usd })),
    by_model: [usage(J_MODELS.standard, 210, 8.1), usage(J_MODELS.light, 340, 1.9), usage(J_MODELS.deep, 9, 1.6)], by_task: [usage("jarvis.chat", 190, 7.2), usage("briefing.morning", 60, 1.1), usage("jarvis.deep", 9, 1.6)], by_agent: [usage("jarvis", 199, 8.8), usage("briefing-writer", 300, 2.4)],
    requests: 559, input_tokens: 2347800, output_tokens: 340990, cache_read_tokens: 838500, cache_write_tokens: 111800, cache_savings_usd: 2.2641, avg_usd_per_day: 0.8817, est_days_remaining: 94,
    daily: Array.from({ length: 30 }, (_, i) => ({ date: shift(TODAY, -(29 - i)), requests: 10 + (i * 7) % 30, usd: +(0.2 + ((i * 37) % 100) / 100).toFixed(4) })),
    prices: { [J_MODELS.standard]: { in: 3, out: 15, cache_read: 0.3, cache_write: 3.75 }, [J_MODELS.light]: { in: 1, out: 5, cache_read: 0.1, cache_write: 1.25 }, [J_MODELS.deep]: { in: 15, out: 75, cache_read: 1.5, cache_write: 18.75 } },
    notes: ["FIXTURE note: prices are per million tokens as configured on the server.", "FIXTURE note: requests stop at the suspend line unless the safety buffer is released."], assistant: st };
}
const ODDS = { set: null };
const OWNER_ONLY = () => ({ __status: 403, ...err("forbidden", "FIXTURE: this area is available to the owner account only.") });
function jarvisRoute(method, path, q, body, role) {
  const owner = role === "owner";
  if (path === "/__mock/jarvis") { if (method === "POST" && body.state) J.state = body.state; return { state: J.state }; }
  // Owner-entered Odds API key (D-045). FIXTURE: accepts only the documented test key; the key is never echoed.
  if (path === "/settings/providers/odds-api" || path === "/settings/providers/odds-api/delete") {
    if (!owner) return OWNER_ONLY();
    const view = (message) => ({ provider: "oddsapi", configured: Boolean(ODDS.set), source: ODDS.set ? "settings" : null, stored_in_settings: Boolean(ODDS.set), stored_readable: ODDS.set ? true : null, set_at: ODDS.set, set_by: ODDS.set ? "owner@fixture.test" : null, verified_at: ODDS.set, monthly_quota: 500, note: "FIXTURE note: the key is stored encrypted and never shown again.", ...(message ? { message } : {}) });
    if (method === "GET") return view();
    if (path.endsWith("/delete")) { ODDS.set = null; return view("FIXTURE: the stored key was removed."); }
    const k = String(body.api_key ?? "").trim();
    if (!/^[A-Za-z0-9_-]{16,80}$/.test(k)) return { __status: 422, ...err("invalid_key", "That does not look like an Odds API key (letters and digits, 16 to 80 characters).") };
    if (k !== "fixtureOddsKey0000000000") return { __status: 422, ...err("invalid_key", "The Odds API rejected this key. Check it was copied completely. Nothing was saved.") };
    ODDS.set = new Date().toISOString(); return view("The Odds API accepted the key. Saved.");
  }
  if (method === "GET") {
    if (path === "/jarvis/state") return jarvisState();
    if (path === "/jarvis/suggestions") { const ctx = resolveContext(Object.fromEntries(q)); return { context: ctx, items: [...(ctx.game ? [{ label: `FIXTURE: What matters in ${ctx.game.label}?`, text: `What matters most in ${ctx.game.label}?` }] : []), ...(ctx.player ? [{ label: `FIXTURE: ${ctx.player.name} minutes outlook`, text: `What is the minutes outlook for ${ctx.player.name}?` }] : []), ...SUGGESTIONS] }; }
    if (path === "/jarvis/tools") return { items: [{ name: "get_slate", label: "FIXTURE: Reading the slate", group: "slate", description: "FIXTURE", writes: false }], total: 1, note: "FIXTURE note." };
    if (path === "/jarvis/conversations") return { items: [...CONVS].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, Number(q.get("limit") ?? 30)).map(convRef) };
    const cm = path.match(/^\/jarvis\/conversations\/(\d+)$/);
    if (cm) return CONVS.find((c) => String(c.id) === cm[1]) ?? { __status: 404, ...err("not_found", "FIXTURE: conversation not found.") };
    if (path === "/jarvis/memory") return { items: MEMORY };
    if (path === "/jarvis/briefings") return { items: BRIEFINGS };
    if (path === "/jarvis/events") return q.get("kind") === "milestone_reached" ? { items: LV.milestones.map(milestoneView).filter((m) => m.reached).map((m) => ({ id: 5000 + m.id, kind: "milestone_reached", severity: "notice", title: `FIXTURE: ${m.player_name} reached ${m.threshold} ${m.stat}`, detail: { notify: m.notify, milestone_id: m.id }, game_date: TODAY, occurred_at: m.reached_at })) } : { items: J_EVENTS };
    if (path === "/admin/ai-budget") return owner ? aiBudget() : OWNER_ONLY();
    if (path === "/admin/ai-budget/requests") return owner ? { items: BREQS.slice(0, Number(q.get("limit") ?? 50)) } : OWNER_ONLY();
  }
  if (method === "POST") {
    if (!owner && (path.startsWith("/jarvis/") || path === "/admin/ai-budget")) return OWNER_ONLY();
    if (path === "/jarvis/conversations") { const now = new Date().toISOString(); const c = { id: ++J.convId, title: null, context: resolveContext(body.context), created_at: now, updated_at: now, messages: [], tool_activity: [] }; CONVS.push(c); return convRef(c); }
    const dm = path.match(/^\/jarvis\/conversations\/(\d+)\/delete$/);
    if (dm) { const i = CONVS.findIndex((c) => String(c.id) === dm[1]); if (i < 0) return { __status: 404, ...err("not_found", "FIXTURE: conversation not found.") }; CONVS.splice(i, 1); return { deleted: true }; }
    if (path === "/jarvis/memory") { if (!body.text || !body.category) return { __status: 422, ...err("invalid", "FIXTURE: category and text are required.") }; const m = { id: ++J.memId, category: body.category, status: body.status ?? (body.category === "preference" ? "preference" : "hypothesis"), subject_type: body.subject_type ?? null, subject_id: body.subject_id ?? null, text: String(body.text), sources: [], observed_on: null, created_by: USER.email, created_at: new Date().toISOString() }; MEMORY.unshift(m); return m; }
    const mm = path.match(/^\/jarvis\/memory\/(\d+)\/delete$/);
    if (mm) { const i = MEMORY.findIndex((m) => String(m.id) === mm[1]); if (i >= 0) MEMORY.splice(i, 1); return { deleted: true }; }
    if (path === "/jarvis/briefings/run") { if (body.kind === "postgame") return { created: false, reason: "FIXTURE: no games are final yet, so there is nothing to brief." }; const b = { id: ++J.briefId, kind: body.kind, date: TODAY, text: `FIXTURE ${body.kind} briefing generated on request.`, generator: "deterministic", cost_usd: 0, created_at: new Date().toISOString() }; BRIEFINGS.unshift(b); return { created: true, id: b.id, generator: b.generator, cost_usd: 0 }; }
    if (path === "/admin/ai-budget") {
      if (body.lifetime_cap_usd !== undefined && body.lifetime_cap_usd > 100) return { __status: 422, ...err("invalid", "FIXTURE: the lifetime cap cannot exceed the authorised $100.") };
      const cap = body.lifetime_cap_usd ?? POLICY.lifetime_cap_usd;
      if (body.allocations && Object.values(body.allocations).reduce((a, b) => a + b, 0) > cap) return { __status: 422, ...err("invalid", "FIXTURE: allocations exceed the lifetime cap.") };
      Object.assign(POLICY, body, { updated_at: new Date().toISOString(), updated_by: USER.email });
      return POLICY;
    }
  }
  return undefined;
}
const IMAGE_STORE = new Map(); // message id → [{type, bytes}]
const IMAGE_MEDIA = ["image/png", "image/jpeg", "image/webp", "image/gif"];
const looksLikeImage = (b) => b.length > 8 && ((b[0] === 0xff && b[1] === 0xd8) || (b[0] === 0x89 && b[1] === 0x50) || b.subarray(0, 3).toString() === "GIF" || b.subarray(8, 12).toString() === "WEBP");
/** Streaming reply for POST /jarvis/conversations/{id}/messages (text/event-stream). */
function jarvisStream(res, conv, body) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  const text = String(body.text ?? "");
  const now = () => new Date().toISOString();
  const images = Array.isArray(body.images) ? body.images : [];
  const userMsg = { id: ++J.msgId, role: "user", text, model: null, stop_reason: null, sources: [], cost_usd: null, created_at: now(), tool_calls: [], images: images.length };
  conv.messages.push(userMsg);
  if (images.length) IMAGE_STORE.set(String(userMsg.id), images.map((im) => ({ type: im.media_type, bytes: Buffer.from(String(im.data), "base64") })));
  if (!conv.title) conv.title = text.slice(0, 60);
  conv.updated_at = now();
  const emit = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  const finish = (model, answer, cost, sources) => { const m = { id: ++J.msgId, role: "assistant", text: answer, model, stop_reason: "end_turn", sources, cost_usd: cost, created_at: now(), tool_calls: [] }; conv.messages.push(m); conv.updated_at = now(); emit({ type: "done", message_id: m.id, model, cost_usd: cost, sources, stop_reason: "end_turn" }); res.end(); };
  const slash = text.trim().startsWith("/") && images.length === 0; // slash commands are ignored when an image is attached
  const bad = images.find((im) => !IMAGE_MEDIA.includes(im.media_type) || !looksLikeImage(Buffer.from(String(im.data ?? ""), "base64")));
  if (bad || text.includes("trigger-invalid-image")) {
    conv.messages.pop(); // a rejected turn is not stored
    IMAGE_STORE.delete(String(userMsg.id));
    emit({ type: "status", state: "processing", routing: { handler: "model", reason: "FIXTURE" }, model: J_MODELS.standard });
    return setTimeout(() => { emit({ type: "error", code: "invalid_image", message: "FIXTURE: the attached image could not be read. Attach a PNG, JPEG, WebP or GIF under 1.5 MB.", cost_usd: 0 }); res.end(); }, 120);
  }
  if (images.length) {
    const model = J_MODELS.standard, cost = 0.0584;
    const labels = [["read_image", "FIXTURE: Reading the attached slip"], ["find_player", "Looking up the player"], ["get_projections", "Loading model projections"], ["evaluate_combination", "Evaluating the combination"]];
    const sources = labels.slice(1).map(([tool, label]) => ({ tool, label, args: { source: "attached image" } }));
    const answer = `## FIXTURE slip analysis\n\nLegs read from the attached slip (${images.length} image${images.length === 1 ? "" : "s"}):\n\n| Leg | Line | Model probability |\n|---|---|---|\n| FIXTURE Player A Over PTS | 24.5 | 56.1% |\n| FIXTURE Player E Under PTS | 27.5 | 57.3% |\n\n- Joint estimate comes from the combination evaluator\n- Nothing here is a recommendation`;
    const seq = [() => emit({ type: "status", state: "processing", routing: { handler: "model", mode: "standard", reason: "FIXTURE: image attached" }, model }), ...labels.flatMap(([tool, label], k) => [() => emit({ type: "tool_start", id: `i${k}`, tool, label, args: {} }), () => emit({ type: "tool_end", id: `i${k}`, tool, ok: true, ms: 30 + k * 11 })]), () => emit({ type: "text", delta: answer.slice(0, 90) }), () => emit({ type: "text", delta: answer.slice(90) }), () => emit({ type: "usage", cost_usd: cost, total_cost_usd: cost, input_tokens: 6100, output_tokens: 280, cache_read_tokens: 0 }), () => { SPEND.spent += cost; SPEND.today += cost; finish(model, answer, cost, sources); }];
    let k = 0;
    const step = () => { if (res.destroyed) return; seq[k++](); if (k < seq.length) setTimeout(step, 70); };
    return step();
  }
  if (text.includes("trigger-budget-error")) {
    emit({ type: "status", state: "processing", routing: { handler: "model", mode: "standard", reason: "FIXTURE" }, model: J_MODELS.standard });
    return setTimeout(() => { J.state = "budget_limited"; emit({ type: "error", code: "lifetime_cap", message: "FIXTURE: the lifetime AI budget cap has been reached; no model request was sent.", state: "budget_limited", cost_usd: 0 }); res.end(); }, 150);
  }
  if (text.includes("trigger-drop")) { emit({ type: "status", state: "processing", routing: { handler: "model" }, model: J_MODELS.standard }); emit({ type: "text", delta: "FIXTURE partial " }); return setTimeout(() => res.end(), 150); } // the stream ends without a terminal event
  if (slash) {
    emit({ type: "status", state: "processing", routing: { handler: "command", tool: "budget_status", reason: "FIXTURE: slash command" }, model: "deterministic" });
    emit({ type: "tool_start", id: "t1", tool: "budget_status", label: "FIXTURE: Reading the AI budget ledger", args: {} });
    return setTimeout(() => { emit({ type: "tool_end", id: "t1", tool: "budget_status", ok: true, ms: 12 }); const st = jarvisState(); const ans = `**FIXTURE budget**\n\n- Spent: $${st.budget.spent_usd.toFixed(2)}\n- Remaining: $${st.budget.remaining_usd.toFixed(2)}`; emit({ type: "text", delta: ans }); finish("deterministic", ans, 0, [{ tool: "budget_status", label: "FIXTURE: Reading the AI budget ledger", args: {} }]); }, 120);
  }
  if (jarvisState().state !== "ready") { emit({ type: "error", code: jarvisState().state === "paused" ? "paused" : "provider_unavailable", message: jarvisState().message, state: jarvisState().state }); return res.end(); }
  const deep = body.mode === "deep", model = deep ? J_MODELS.deep : J_MODELS.standard, cost = deep ? 0.2145 : 0.0312;
  const parts = ["## FIXTURE slate summary\n\n", "Three games are on the slate. ", "**One** material injury change was recorded.\n\n", "| Game | Lineup status | Qualified |\n", "|---|---|---|\n| DET @ ORL | projected | 2 |\n", "| LAL @ DEN | confirmed | 1 |\n\n", "- Source data is `FIXTURE` only\n- Figures come from stored records"];
  const sources = [{ tool: "get_slate", label: "FIXTURE: Reading the slate", args: { date: TODAY } }, { tool: "get_injury_changes", label: "FIXTURE: Inspecting the injury report", args: { date: TODAY, material: true } }];
  const steps = [
    () => emit({ type: "status", state: "processing", routing: { handler: "model", mode: deep ? "deep" : "standard", reason: "FIXTURE" }, model }),
    () => emit({ type: "tool_start", id: "t1", tool: "get_slate", label: sources[0].label, args: sources[0].args }),
    () => emit({ type: "tool_end", id: "t1", tool: "get_slate", ok: true, ms: 41 }),
    () => emit({ type: "tool_start", id: "t2", tool: "get_injury_changes", label: sources[1].label, args: sources[1].args }),
    () => emit({ type: "tool_end", id: "t2", tool: "get_injury_changes", ok: true, ms: 67 }),
    ...parts.map((delta) => () => emit({ type: "text", delta })),
    () => emit({ type: "usage", cost_usd: cost, total_cost_usd: cost, input_tokens: 4200, output_tokens: 310, cache_read_tokens: 3000 }),
    () => { SPEND.spent += cost; SPEND.today += cost; conv.tool_activity.push(...sources.map((x, i) => ({ ...x, ok: true, error: null, ms: i ? 67 : 41, truncated: false, at: now() }))); finish(model, parts.join(""), cost, sources); },
  ];
  let i = 0;
  const tick = () => { if (res.destroyed) return; steps[i++](); if (i < steps.length) setTimeout(tick, 110); };
  tick();
}


// ---------- GIZER LIVE (observed in-game data) ----------
// FIX-G1 is a scripted game. POST /api/v1/__mock/live {phase, stale, streamError} moves it:
// 0 scheduled → 1 live Q1 → 2 halftime → 3 live Q3 → 4 final. Follows and milestones persist in memory.
const LV = { phase: 0, stale: false, streamError: false, version: 1, follows: { game: new Set(), player: new Set(), team: new Set() }, milestones: [], msId: 300, streams: new Set() };
const PH = [
  { status: "scheduled", label: "Scheduled", period: null, pl: "", clock: null, home: null, away: null, hl: [], al: [], plays: 0, elapsed: 0, f: 0 },
  { status: "live", label: "Live", period: 1, pl: "Q1", clock: "6:12", home: 14, away: 12, hl: [14], al: [12], plays: 12, elapsed: 348, f: 0.12 },
  { status: "halftime", label: "Halftime", period: 2, pl: "Q2", clock: null, home: 52, away: 49, hl: [28, 24], al: [25, 24], plays: 60, elapsed: 1440, f: 0.5 },
  { status: "live", label: "Live", period: 3, pl: "Q3", clock: "4:05", home: 70, away: 66, hl: [28, 24, 18], al: [25, 24, 17], plays: 80, elapsed: 1915, f: 0.66 },
  { status: "final", label: "Final", period: 4, pl: "Q4", clock: null, home: 104, away: 99, hl: [28, 24, 26, 26], al: [25, 24, 22, 28], plays: 120, elapsed: 2880, f: 1 },
];
const fresh = (started) => (LV.stale && started ? { observed_at: iso(4), provider_updated_at: iso(4.2), age_s: 240, stale: true, feed: "stale" } : { observed_at: iso(0.15), provider_updated_at: iso(0.3), age_s: 9, stale: false, feed: started ? "ok" : "not_started" });
function liveRow(g) {
  const ph = g.id === "FIX-G1" ? PH[LV.phase] : g.id === "FIX-G3" || g.status === "final" ? { ...PH[4], home: g.home_points ?? 112, away: g.away_points ?? 107 } : PH[0];
  const started = ph.status !== "scheduled";
  return { game_id: g.id, label: g.label, game_date: g.date, tipoff_utc: g.tipoff_utc, venue: g.venue, status: ph.status, status_label: ph.label, period: ph.period, period_label: ph.pl, clock: ph.clock,
    home: { team_id: g.home.id, abbr: g.home.abbr, name: g.home.name, score: ph.home, linescores: ph.hl }, away: { team_id: g.away.id, abbr: g.away.abbr, name: g.away.name, score: ph.away, linescores: ph.al },
    version: g.id === "FIX-G1" ? LV.version : 1, followed: LV.follows.game.has(g.id), favorite_team: LV.follows.team.has(g.home.id) || LV.follows.team.has(g.away.id), ...fresh(started), _ph: ph };
}
const pubRow = ({ _ph, ...r }) => r;
const POLL_NOTE = "FIXTURE: scores are read from a public feed by the server about every 15 seconds while games are in progress. They are delayed observations.";
function scoreboard(date) {
  const games = (GAMES[date] ?? []).map(liveRow);
  const rank = (r) => (r.followed || r.favorite_team ? 0 : r.status === "live" ? 1 : r.status === "halftime" ? 2 : r.status === "scheduled" ? 3 : 4);
  games.sort((a, b) => rank(a) - rank(b));
  return { date, prev: shift(date, -1), next: shift(date, 1), today: TODAY, live_count: games.filter((r) => ["live", "overtime", "halftime", "end_period"].includes(r.status)).length, server_time: new Date().toISOString(), poll_note: POLL_NOTE, games: games.map(pubRow) };
}
const liveGame = (id) => allGames().find((g) => g.id === id) ?? (LARGE ? LG.games.find((g) => g.id === id) : undefined);
const LNAMES = { away: ["FIXTURE Player A", "FIXTURE Player G", "FIXTURE DET S3", "FIXTURE DET S4", "FIXTURE DET S5", "FIXTURE DET R6", "FIXTURE DET R7", "FIXTURE DET R8"], home: ["FIXTURE ORL S1", "FIXTURE ORL S2", "FIXTURE ORL S3", "FIXTURE ORL S4", "FIXTURE ORL S5", "FIXTURE Player B", "FIXTURE ORL R7", "FIXTURE ORL R8"] };
const LPID = { "FIXTURE Player A": 9001, "FIXTURE Player B": 9002 };
function boxTeam(g, side, ph) {
  const t = g[side];
  const live = ph.status === "live";
  const players = LNAMES[side].map((name, i) => {
    const starter = i < 5, dnp = i === 7, k = dnp ? 0 : ph.f * (starter ? 1 : 0.5);
    const n = (base) => (dnp ? null : Math.round(base * k));
    const pts = n(26 - i * 3), reb = n(9 - i), ast = n(8 - i), fgm = n(9 - i), fga = n(18 - i), fg3m = n(3), fg3a = n(7), ftm = n(4), fta = n(5), pf = dnp ? null : i === 3 ? Math.min(5, Math.ceil(ph.f * 5)) : Math.round(ph.f * 2);
    return { espn_athlete_id: `${t.abbr}-${i}`, player_id: LPID[name] ?? null, team_id: t.id, name, position: ["G", "G", "F", "F", "C", "G", "F", "C"][i], jersey: String(i + 1), headshot_url: HEAD[LPID[name]] ?? null, starter, role: starter ? "starter" : "bench", dnp, ejected: false,
      on_court: dnp ? false : ph.status === "scheduled" ? null : i === 4 ? null : starter, /* kept after the final, as the source does */ minutes: dnp ? null : +(34 * k).toFixed(0) * 1, pts, reb, ast, stl: n(2), blk: i === 2 ? null : n(1), tov: n(3), pf, fgm, fga, fg3m, fg3a, ftm, fta, oreb: n(2), dreb: n(6),
      plus_minus: i === 1 ? null : dnp ? null : Math.round((side === "home" ? 5 : -5) * ph.f + (i % 3) - 1), pra: dnp ? null : pts + reb + ast, pr: dnp ? null : pts + reb, pa: dnp ? null : pts + ast, ra: dnp ? null : reb + ast,
      fg_pct: dnp || !fga ? null : +((fgm / fga) * 100).toFixed(1), fg3_pct: null, ft_pct: dnp || !fta ? null : +((ftm / fta) * 100).toFixed(1), true_shooting_pct: dnp || !fga ? null : +((pts / (2 * (fga + 0.44 * fta))) * 100).toFixed(1),
      foul_trouble: dnp ? null : i === 3 && pf >= 3, pregame: i < 3 ? { proj_min: 33 - i, pts: 24 - i * 3, reb: 8 - i, ast: 7 - i, fg3m: 2.1, published_at: iso(300) } : null };
  });
  const sum = (k) => players.reduce((a, r) => a + (r[k] ?? 0), 0);
  return { team_id: t.id, abbr: t.abbr, name: t.name, players, totals: Object.fromEntries(["pts", "reb", "ast", "stl", "blk", "tov", "pf", "fgm", "fga", "fg3m", "fg3a", "ftm", "fta", "oreb", "dreb"].map((k) => [k, sum(k)])) };
}
function livePlays(g, ph) {
  const out = [];
  let h = 0, a = 0;
  const kinds = ["made", "missed", "rebound", "foul", "substitution", "made", "turnover", "free_throw"];
  for (let i = 1; i <= ph.plays; i++) {
    const elapsed = Math.round((ph.elapsed * i) / Math.max(1, ph.plays)), period = Math.min(4, Math.floor((elapsed - 1) / 720) + 1), left = period * 720 - elapsed;
    const side = i % 2 ? "home" : "away", kind = kinds[i % kinds.length], t = g[side], name = LNAMES[side][i % 5];
    const scoring = kind === "made" || kind === "free_throw", val = kind === "made" ? 2 : kind === "free_throw" ? 1 : 0;
    if (scoring) side === "home" ? (h += val) : (a += val);
    const text = { made: `FIXTURE: ${name} makes jump shot`, missed: `FIXTURE: ${name} misses jump shot`, rebound: `FIXTURE: ${name} defensive rebound`, foul: `FIXTURE: ${name} personal foul`, substitution: `FIXTURE: ${LNAMES[side][5]} enters the game for ${name}`, turnover: `FIXTURE: ${name} bad pass turnover`, free_throw: `FIXTURE: ${name} makes free throw 1 of 1` }[kind];
    out.push({ event_id: `${g.id}-${i}`, sequence: i, period, clock: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`, elapsed_s: elapsed, team_id: t.id, team_side: side, kind, type_text: kind, text, scoring, score_value: val, home_score: h, away_score: a, player_ids: LPID[name] ? [LPID[name]] : [], provider_at: iso(1), ingested_at: iso(0.9), corrected: i === 5 });
  }
  return out;
}
function liveCenter(g) {
  const r = liveRow(g), ph = r._ph, started = ph.status !== "scheduled";
  const plays = livePlays(g, ph);
  const lead = (side) => { const p = boxTeam(g, side, ph).players[0]; return { pts: { player_id: p.player_id, name: p.name, value: p.pts }, reb: { player_id: p.player_id, name: p.name, value: p.reb }, ast: side === "home" ? null : { player_id: p.player_id, name: p.name, value: p.ast } }; };
  return { ...pubRow(r), mode: !started ? "pregame" : ph.status === "final" ? "final" : "live", team_stats: {}, leaders: started ? { home: lead("home"), away: lead("away") } : null,
    momentum: started ? { lead_changes: 3, ties: 2, largest_lead: { home: 7, away: 4 }, runs: [{ team: "home", points: 8, start_s: 100, end_s: 220 }], note: "FIXTURE: observed scoring events only. No win probability is computed.", points: plays.filter((p) => p.scoring).length } : null,
    last_plays: [...plays].reverse().slice(0, 8), plays_count: plays.length,
    summaries: LV.phase >= 2 && g.id === "FIX-G1" ? [{ kind: "half", text: "FIXTURE summary: ORL led 52-49 at the half; FIXTURE Player A had the most points for DET.", created_at: iso(5) }] : [], poll_note: POLL_NOTE, notes: ["FIXTURE note: pregame research is unchanged by anything observed during the game.", "FIXTURE note: a value the source has not published is shown as missing."] };
}
function liveSub(g, sub, q) {
  const r = liveRow(g), ph = r._ph, started = ph.status !== "scheduled";
  if (sub === "boxscore") return { game_id: g.id, status: ph.status, period: ph.period, available: started, home: boxTeam(g, "home", ph), away: boxTeam(g, "away", ph), notes: ["FIXTURE note: on-court status is derived from substitutions; unknown is shown as unknown."], ...fresh(started) };
  if (sub === "play-by-play") {
    let items = livePlays(g, ph);
    const f = q.get("filter") || "all";
    if (f === "scoring") items = items.filter((p) => p.scoring);
    if (f === "fouls") items = items.filter((p) => p.kind === "foul");
    if (f === "substitutions") items = items.filter((p) => p.kind === "substitution");
    if (q.get("team_id")) items = items.filter((p) => String(p.team_id) === q.get("team_id"));
    if (q.get("player_id")) items = items.filter((p) => p.player_ids.map(String).includes(q.get("player_id")));
    const total = items.length;
    if (q.get("after_sequence")) items = items.filter((p) => p.sequence > Number(q.get("after_sequence")));
    if ((q.get("order") || "desc") === "desc") items = [...items].reverse();
    const limit = Number(q.get("limit") ?? 50), offset = Number(q.get("offset") ?? 0);
    return { game_id: g.id, total, items: items.slice(offset, offset + limit), note: "FIXTURE note: play text is the source's wording.", ...fresh(started) };
  }
  if (sub === "rotations") {
    const el = ph.elapsed;
    const team = (side, determinable) => ({ team_id: g[side].id, abbr: g[side].abbr, determinable, problems: determinable ? [] : ["FIXTURE: a substitution event is missing"], note: determinable ? "FIXTURE: derived from the published starting five and substitution events." : "FIXTURE: on-court stints cannot be determined for this team because the substitution chain is incomplete.",
      players: determinable && started ? LNAMES[side].slice(0, 7).map((name, i) => { const starter = i < 5; const stints = starter ? [{ start_s: 0, end_s: Math.min(el, 420) }, ...(el > 600 ? [{ start_s: 600, end_s: ph.status === "live" ? null : el }] : [])] : el > 420 ? [{ start_s: 420, end_s: Math.min(el, 600) }] : []; const mins = +(stints.reduce((a2, x) => a2 + ((x.end_s ?? el) - x.start_s), 0) / 60).toFixed(1); return { espn_athlete_id: `${g[side].abbr}-${i}`, player_id: LPID[name] ?? null, name, starter, role: starter ? "starter" : "bench", on_court: starter, stints, minutes_by_period: { 1: +(Math.min(mins, 10)).toFixed(1) }, minutes: mins, pf: i === 3 ? 4 : 1, foul_trouble: i === 3, proj_min: i < 3 ? 33 - i : null, minutes_vs_projection: i < 3 ? +(mins - (33 - i)).toFixed(1) : null }; }) : [] });
    return { game_id: g.id, status: ph.status, period: ph.period, elapsed_s: el, home: team("home", true), away: team("away", false), notes: ["FIXTURE note: projected minutes are the pregame projection, kept as published."] };
  }
  if (sub === "team-stats") return { game_id: g.id, home: { team_id: g.home.id, abbr: g.home.abbr }, away: { team_id: g.away.id, abbr: g.away.abbr }, available: started, items: started ? [{ key: "fg", label: "FIXTURE Field goals", home: "20-44", away: "18-45", home_value: 20, away_value: 18 }, { key: "fgpct", label: "FIXTURE Field goal %", home: "45", away: "40", home_value: 45, away_value: 40 }, { key: "reb", label: "FIXTURE Rebounds", home: "24", away: "21", home_value: 24, away_value: 21 }, { key: "tov", label: "FIXTURE Turnovers", home: null, away: "7", home_value: null, away_value: 7 }] : [], not_published: ["FIXTURE Bench points"] };
  if (sub === "momentum") { const pts = livePlays(g, ph).filter((p) => p.scoring).map((p) => ({ t: p.elapsed_s, period: p.period, home: p.home_score, away: p.away_score, diff: p.home_score - p.away_score })); return { points: pts, lead_changes: 3, ties: 2, largest_lead: { home: 7, away: 4 }, runs: [{ team: "home", points: 8, start_s: 100, end_s: 220 }], note: "FIXTURE: observed scoring events only. No win probability is computed." }; }
  return undefined;
}
function milestoneView(m) {
  const g = GAMES_TODAY[0], ph = liveRow(g)._ph, started = ph.status !== "scheduled";
  const row = started ? [...boxTeam(g, "home", ph).players, ...boxTeam(g, "away", ph).players].find((r) => r.player_id === m.player_id) : null;
  const current = row ? (m.stat === "min" ? row.minutes : row[m.stat] ?? null) : null;
  const reached = current != null && current >= m.threshold;
  return { ...m, player_name: PLAYERS.find((p) => p.id === m.player_id)?.name ?? "FIXTURE player", current, remaining: current == null ? null : Math.max(0, +(m.threshold - current).toFixed(1)), reached, reached_at: reached ? iso(1) : null, reached_value: reached ? current : null, game_status: row ? ph.status : null, observed_at: row ? fresh(true).observed_at : null, note: row ? null : "FIXTURE: no game in progress for this player." };
}
function playerLive(pid) {
  const p = PLAYERS.find((x) => String(x.id) === String(pid));
  if (!p) return null;
  const g = GAMES_TODAY[0], r = liveRow(g), ph = r._ph, started = ph.status !== "scheduled";
  const line = started ? [...boxTeam(g, "home", ph).players, ...boxTeam(g, "away", ph).players].find((x) => x.player_id === p.id) ?? null : null;
  return { player_id: p.id, name: p.name, headshot_url: HEAD[p.id] ?? null, date: TODAY, followed: LV.follows.player.has(p.id), live: line ? { game_id: g.id, label: g.label, status: ph.status, status_label: ph.label, period: ph.period, period_label: ph.pl, clock: ph.clock, line, ...fresh(true) } : null, milestones: LV.milestones.filter((m) => m.player_id === p.id).map(milestoneView) };
}
function liveRoute(method, path, q, body, role) {
  const date = q.get("date") || TODAY;
  if (path === "/__mock/live") { if (method === "POST") { for (const k of ["phase", "stale", "streamError"]) if (body[k] !== undefined) LV[k] = body[k]; LV.version++; if (LV.streamError) for (const r of LV.streams) r.end(); /* ended, not destroyed: a destroyed upstream socket hangs behind the Next proxy */ } return { phase: LV.phase, stale: LV.stale, streamError: LV.streamError, version: LV.version }; }
  if (method === "GET") {
    if (path === "/live/scoreboard" || path === "/live/games") return LARGE && date === TODAY ? { ...scoreboard(date), live_count: 0, games: LG.games.map((g) => pubRow(liveRow({ ...g, status: "scheduled" }))) } : scoreboard(date);
    const gm = path.match(/^\/live\/games\/([^/]+)(?:\/([a-z-]+))?$/);
    if (gm && gm[2] !== "stream") { const g = liveGame(decodeURIComponent(gm[1])); if (!g) return { __status: 404, ...err("not_found", "FIXTURE: game not found in the live feed.") }; return gm[2] ? (liveSub(g, gm[2], q) ?? { __status: 404, ...err("not_found", "FIXTURE: unknown live resource.") }) : liveCenter(g); }
    const pm = path.match(/^\/live\/players\/(\d+)$/);
    if (pm) return playerLive(pm[1]) ?? { __status: 404, ...err("not_found", "FIXTURE: player not found.") };
    if (path === "/live/watchlist") { const ids = new Set([...LV.follows.player, ...LV.milestones.map((m) => m.player_id)]); const players = [...ids].map((id) => playerLive(id)).filter(Boolean).map((p) => ({ player_id: p.player_id, name: p.name, team_abbr: PLAYERS.find((x) => x.id === p.player_id)?.team_abbr ?? null, headshot_url: p.headshot_url, live: p.live, milestones: p.milestones })); const games = scoreboard(date).games.filter((r) => r.followed || r.favorite_team); return { date, games, players, teams: Object.values(T).filter((t) => LV.follows.team.has(t.id)).map((t) => ({ team_id: t.id, abbr: t.abbr, name: t.name })), counts: { games: games.length, players: players.length, teams: LV.follows.team.size } }; }
    if (path === "/live/milestones") return { date, items: LV.milestones.map(milestoneView), stats: ["pts", "reb", "ast", "fg3m", "stl", "blk", "min", "pra", "pr", "pa", "ra", "double_double"] };
    if (path === "/live/research-tracker") {
      const g = GAMES_TODAY[0], ph = liveRow(g)._ph, started = ph.status !== "scheduled";
      const rows = started ? [...boxTeam(g, "home", ph).players, ...boxTeam(g, "away", ph).players] : [];
      const items = tickets.filter((t) => t.game_date === TODAY).map((t) => ({ ticket_id: t.id, kind: t.kind, engine: t.engine, structure: t.structure, classification: t.classification, created_at: t.created_at, status: t.settlement ? "settled" : "pending", settlement: t.settlement ? { result: t.settlement.result, settled_at: t.settlement.settled_at, reason: null } : null,
        legs: t.legs.map((l) => { const sel0 = SEL_BY_ID.get(l.selection_id); const row = rows.find((r) => r.player_id === sel0?.subject_id); const stat = l.market.replace("player_", ""); const current = row && l.game_id === g.id ? (row[stat] ?? null) : null; const lr = l.game_id === g.id ? liveRow(g) : liveRow(liveGame(l.game_id) ?? g); return { label: l.label, market: l.market, side: l.side, line: l.line, game_id: l.game_id, game_label: l.game_label, subject_id: sel0?.subject_id ?? null, current, current_basis: current == null ? null : "FIXTURE live box score", difference_to_line: current == null || l.line == null ? null : +(current - l.line).toFixed(1), game_status: lr.status, status_label: lr.status_label, period_label: lr.period_label, clock: lr.clock, observation: lr.status === "scheduled" ? "not_started" : lr.status === "final" ? "final_awaiting_settlement" : "in_progress", observed_at: lr.status === "scheduled" ? null : lr.observed_at, stale: lr.stale }; }) }));
      return { date, total: items.length, notes: ["FIXTURE note: a leg has an outcome only once its ticket is settled.", "FIXTURE note: current values are observations from the box score."], items };
    }
  }
  if (method === "GET" && path === "/live/top-picks") {
    const picks = (SELECTIONS[date] ?? []).filter((x) => x.rank_in_game != null && isQual(x));
    const tally = { not_started: 0, in_progress: 0, final_awaiting_settlement: 0, settled: 0 };
    const items = picks.map((x) => {
      const g = liveGame(x.game_id); const lr = g ? liveRow(g) : null; const ph = lr?._ph;
      const rows = g && ph && ph.status !== "scheduled" ? [...boxTeam(g, "home", ph).players, ...boxTeam(g, "away", ph).players] : [];
      const row = rows.find((r) => r.player_id === x.subject_id);
      const stat = x.market.startsWith("player_") ? x.market.replace("player_", "") : null;
      let current = stat ? (row ? (row[stat] ?? null) : null) : null;
      let diff = current == null || x.line == null ? null : +(current - x.line).toFixed(1);
      if (!stat && lr && lr.status !== "scheduled") {
        if (x.market === "total") { current = lr.home.score + lr.away.score; diff = +(current - x.line).toFixed(1); }
        else { current = (lr.home.score - lr.away.score) * (x.side === "home" ? 1 : -1); diff = x.market === "spread" ? +(current + x.line).toFixed(1) : current; }
      }
      const observation = !lr || lr.status === "scheduled" ? "not_started" : lr.status === "final" ? "final_awaiting_settlement" : "in_progress";
      tally[observation] += 1;
      return { label: x.market_label, market: x.market, side: x.side, line: x.line, game_id: x.game_id, game_label: x.game_label, subject_id: x.subject_id, current, current_basis: current == null ? null : stat ? "FIXTURE live box score" : x.market === "total" ? "total points" : "picked side's margin", minutes: row?.minutes ?? null, difference_to_line: diff, game_status: lr?.status ?? "scheduled", status_label: lr?.status_label ?? "Scheduled", period_label: lr?.period_label ?? "", clock: lr?.clock ?? null, observation, observed_at: lr && lr.status !== "scheduled" ? lr.observed_at : null, stale: lr?.stale ?? false,
        selection_id: x.id, rank_in_game: x.rank_in_game, subject_name: x.subject_name, subject_type: x.subject_type, team_abbr: x.team_abbr, team_logo_url: x.team_logo_url, headshot_url: x.headshot_url, price_american: x.price_american, prob: x.prob, prob_low: x.prob_low, prob_high: x.prob_high, classification: x.classification, projection: x.projection, settlement: null };
    });
    return { date, edition: null, items, total: items.length, tally, settled_results: {}, notes: ["FIXTURE note: current values are observations our server polled. They do not decide a pick.", "FIXTURE note: a pick's result appears only after settlement."] };
  }
  if (method === "POST" && path.startsWith("/live/")) {
    if (role !== "owner") return { __status: 403, ...err("forbidden", "FIXTURE: following requires the owner account.") };
    const fm = path.match(/^\/live\/watchlist\/(follow|unfollow)$/);
    if (fm) { const set = LV.follows[body.kind]; if (!set) return { __status: 422, ...err("invalid", "FIXTURE: unknown kind.") }; const ref = body.kind === "game" ? String(body.ref_id) : Number(body.ref_id); fm[1] === "follow" ? set.add(ref) : set.delete(ref); LV.version++; return { following: fm[1] === "follow", kind: body.kind, ref_id: body.ref_id }; }
    if (path === "/live/milestones") { if (!PLAYERS.some((p) => p.id === Number(body.player_id)) || typeof body.threshold !== "number" || body.threshold <= 0) return { __status: 422, ...err("invalid", "FIXTURE: a known player and a threshold above zero are required.") }; const m = { id: ++LV.msId, player_id: Number(body.player_id), stat: body.stat, threshold: body.threshold, game_date: body.date ?? TODAY, notify: Boolean(body.notify) }; LV.milestones.push(m); return milestoneView(m); }
    const dm = path.match(/^\/live\/milestones\/(\d+)\/delete$/);
    if (dm) { const i = LV.milestones.findIndex((m) => String(m.id) === dm[1]); if (i >= 0) LV.milestones.splice(i, 1); return { deleted: true }; }
  }
  return undefined;
}
/** GET /live/games/{id}/stream — text/event-stream of GameRow on version change, keep-alives between. */
function liveStream(res, g) {
  if (LV.streamError) { res.writeHead(503, { "Content-Type": "application/json" }); return res.end(JSON.stringify(err("unavailable", "FIXTURE: stream unavailable."))); }
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  LV.streams.add(res);
  let sent = -1, n = 0;
  const tick = () => { if (res.destroyed) return; const r = { ...pubRow(liveRow(g)), followed: false, favorite_team: null }; /* frames are not per-user */ const v = `${LV.version}:${LV.phase}:${LV.stale}`; if (v !== sent) { sent = v; res.write(`data: ${JSON.stringify(r)}\n\n`); } else if (++n % 5 === 0) res.write(": keep-alive\n\n"); };
  tick();
  const iv = setInterval(tick, 400);
  res.on("close", () => { clearInterval(iv); LV.streams.delete(res); });
}


// ---------- GIZER CORTEX (knowledge library and profiles) ----------
// 260 generated records: 13 in each of 20 departments, every kind, both verification states.
const CX_DEPTS = ["Basketball Fundamentals", "Offensive Tactical Intelligence", "Defensive Tactical Intelligence", "Coaching Intelligence", "Player Scouting Intelligence", "Team Identity Intelligence", "Minutes and Rotation Intelligence", "Usage and Opportunity Intelligence", "Shooting and Efficiency Intelligence", "Rebounding Intelligence", "Passing and Playmaking Intelligence", "Lineup and Teammate Intelligence", "Injury and Availability Intelligence", "Schedule and Fatigue Intelligence", "Matchup Intelligence", "Historical Basketball Intelligence", "Advanced Statistical Intelligence", "Kalshi Market Literacy", "Live Game Interpretation", "Postgame Research and Learning"];
const CX_KINDS = ["rule", "statistic", "offense", "defense", "role", "concept", "context", "market", "method", "live"];
const CX_SOURCES = [
  { key: "fix-rulebook", title: "FIXTURE League Rulebook", publisher: "FIXTURE League", url: "https://example.invalid/rulebook", league: "NBA", kind: "official rules", reliability: "official", permission: "FIXTURE: cited by link, not reproduced", accessed: TODAY, access_result: "opened and read (FIXTURE: rules 3 to 7 only)" },
  { key: "fix-glossary", title: "FIXTURE Stats Glossary", publisher: "FIXTURE League", url: "https://example.invalid/glossary", league: "NBA", kind: "official glossary", reliability: "official", permission: "FIXTURE: cited by link", accessed: TODAY, access_result: "opened and read" },
  { key: "fix-fiba", title: "FIXTURE International Rules", publisher: "FIXTURE Federation", url: "https://example.invalid/fiba", league: "FIBA", kind: "official rules", reliability: "official", permission: "FIXTURE: cited by link", accessed: null, access_result: "not opened" },
  { key: "fix-study", title: "FIXTURE Analytics Study", publisher: "FIXTURE independent author", url: "https://example.invalid/study", league: "not league specific", kind: "open study", reliability: "independent; not official", permission: "FIXTURE: no licence visible; cited by link only", accessed: TODAY, access_result: "not reachable (FIXTURE: the page returned an error)" },
  { key: "fix-exchange", title: "FIXTURE Exchange Documentation", publisher: "FIXTURE Exchange", url: null, league: "not league specific", kind: "market documentation", reliability: "primary", permission: "FIXTURE: cited by name", accessed: TODAY, access_result: "opened and read" },
];
const CX = [];
for (let d = 1; d <= 20; d++) for (let n = 0; n < 13; n++) {
  const kind = CX_KINDS[(d + n) % 10], i = CX.length;
  const checked = i % 4 !== 3;
  const hasFormula = (kind === "statistic" || kind === "method") && i % 7 !== 0;
  CX.push({ slug: `fix-d${d}-${n}`, title: `FIXTURE ${kind} record ${d}.${n + 1}`, department: d, department_name: CX_DEPTS[d - 1], kind, summary: `FIXTURE summary for ${kind} record ${d}.${n + 1} in ${CX_DEPTS[d - 1].toLowerCase()}; keyword token${i}.`, ruleset: ["NBA", "FIBA", "general"][i % 3], verification: checked ? "checked_against_source" : "authored_not_checked", version: 1 + (i % 3), sources: checked ? [CX_SOURCES[i % 2].key] : [],
    body: `FIXTURE body paragraph one for record ${d}.${n + 1}. It describes the ${kind} in plain prose.\n\nFIXTURE body paragraph two. It states what follows from the definition.`, formula: hasFormula ? `FIXTURE_${kind.toUpperCase()}_${i} = PTS / (2 * (FGA + 0.44 * FTA))` : null, season_note: i % 5 === 0 ? "FIXTURE: written for the 2026-27 season; re-check after rule changes." : null, updated_at: iso(60 + i),
    limitations: [`FIXTURE limitation A for record ${d}.${n + 1}.`, "FIXTURE limitation B: small samples move quickly."], when_not_to_use: i % 3 === 0 ? "FIXTURE: do not use for a player with fewer than five games." : null, player_responsibilities: kind === "offense" || kind === "defense" ? "FIXTURE: the ball handler reads the second defender; the screener rolls or pops." : null, common_responses: kind === "offense" || kind === "defense" ? "FIXTURE: defences answer by switching or dropping." : null,
    observable_in_our_data: i % 6 === 5 ? [] : ["FIXTURE: box-score totals", "FIXTURE: play-by-play events for games observed live"], data_gaps: ["FIXTURE: no tracking data", "FIXTURE: no shot locations"], evaluation_questions: [`FIXTURE question for record ${d}.${n + 1}?`], related: [] });
}
// one named record for search and detail checks
Object.assign(CX[0], { slug: "fix-shot-clock", title: "FIXTURE Shot clock reset", kind: "rule", ruleset: "NBA", verification: "checked_against_source", sources: ["fix-rulebook", "fix-glossary"], summary: "FIXTURE summary: the shotclock resets to fourteen after an offensive rebound.", formula: "FIXTURE_RESET = 14 if offensive_rebound else 24", season_note: "FIXTURE: written for the 2026-27 season; re-check after rule changes.", when_not_to_use: "FIXTURE: not for international games." });
Object.assign(CX[3], { verification: "authored_not_checked", sources: [] });
CX.forEach((c, i) => { c.related = [CX[(i + 1) % CX.length], CX[(i + 13) % CX.length]].map((r) => ({ slug: r.slug, title: r.title })); });
const cxShort = ({ slug, title, department, department_name, kind, summary, ruleset, verification, version, sources }) => ({ slug, title, department, department_name, kind, summary, ruleset, verification, version, sources });
const cxCiting = (key) => CX.filter((c) => c.sources.includes(key)).length;
const CX_RUNS = [
  { id: 2, kind: "answers", split: "dev", model: "FIXTURE-model-a", n: 20, score: 0.85, cost_usd: 0.0412, created_at: iso(200), by_category: { basketball_rules: 0.9 }, misses: ["FIXTURE RULE-007: expected B, got C", "FIXTURE STAT-012: expected 57.1, got 55.0", "FIXTURE MKT-003: expected abstain, got an answer"] },
  { id: 1, kind: "retrieval", split: "dev", model: null, n: 119, score: 0.731, cost_usd: 0, created_at: iso(400), by_category: {}, misses: [] },
];
const CX_BENCH = { questions: 204, target: 500, by_category: { basketball_rules: 12, offensive_tactics: 12, defensive_tactics: 12, advanced_statistics: 24, probability: 24, market_contracts: 24, research_integrity: 24, data_interpretation: 72 }, by_type: { multiple_choice: 93, numeric: 40, abstain: 40, short_answer: 31 }, by_split: { dev: 119, held_out: 85 }, reviewed_by_a_person: 0, note: "FIXTURE: answer keys were written by a model and are unreviewed until a person marks them. Scores are provisional until then." };
const CX_FINDINGS = [
  { uid: "FIX-F1", hypothesis: "FIXTURE hypothesis: bench minutes rise in the second game of a back-to-back.", supporting: ["FIXTURE: 14 of 20 team-games showed more bench minutes"], contradicting: ["FIXTURE: 6 of 20 team-games showed fewer"], sample_size: 20, proposed_experiment: "FIXTURE: repeat on the full season with a fixed definition of bench.", result: null, limitations: "FIXTURE: one month of games.", status: "open", source: "FIXTURE research agent" },
  { uid: "FIX-F2", hypothesis: "FIXTURE hypothesis: usage rises when the lead guard sits.", supporting: ["FIXTURE: usage +2.1 points over 31 games"], contradicting: [], sample_size: 31, proposed_experiment: "FIXTURE: with/without split by opponent strength.", result: "FIXTURE: supported on the held-out month.", limitations: "FIXTURE: provider usage is per game.", status: "supported", source: "FIXTURE experiment 12" },
  { uid: "FIX-F3", hypothesis: "FIXTURE hypothesis: travel distance changes rebounding.", supporting: [], contradicting: ["FIXTURE: no difference in 140 games"], sample_size: 140, proposed_experiment: null, result: "FIXTURE: rejected.", limitations: null, status: "rejected", source: null },
  { uid: "FIX-F4", hypothesis: "FIXTURE hypothesis: early fouls shorten starter minutes.", supporting: ["FIXTURE: 9 games"], contradicting: ["FIXTURE: 8 games"], sample_size: null, proposed_experiment: "FIXTURE: collect more live games.", result: "FIXTURE: inconclusive.", limitations: ["FIXTURE: live data only", "FIXTURE: 17 games"], status: "inconclusive", source: "FIXTURE research agent" },
  { uid: "FIX-F5", hypothesis: "FIXTURE hypothesis: pace differs after two days of rest.", supporting: [], contradicting: [], sample_size: 0, proposed_experiment: "FIXTURE: not started.", result: null, limitations: null, status: "open", source: "FIXTURE research agent" },
];
const CX_NOT_BUILT = ["FIXTURE: semantic search: keyword search only", "FIXTURE: possession-level reconstruction", "FIXTURE: film study", "FIXTURE: coach identities"];
const CX_TEAMS = [...Object.values(T).map((t) => ({ team_id: t.id, abbr: t.abbr, name: t.name })), ...Array.from({ length: Math.max(0, 30 - Object.values(T).length) }, (_, i) => ({ team_id: 100 + i, abbr: `F${String(i + 1).padStart(2, "0")}`, name: `FIXTURE Team ${i + 1}` }))].map((t, i) => ({ ...t, profile_available: i !== 2 }));
function cxOverview() {
  const count = (f) => CX.filter(f).length;
  return { knowledge_records: CX.length, records_checked_against_a_source: count((c) => c.verification === "checked_against_source"), records_authored_not_checked: count((c) => c.verification !== "checked_against_source"), departments: CX_DEPTS.map((name, i) => ({ id: i + 1, name, records: count((c) => c.department === i + 1) })), by_kind: Object.fromEntries(CX_KINDS.map((k) => [k, count((c) => c.kind === k)])),
    sources_indexed: CX_SOURCES.length, sources_opened_by_author: CX_SOURCES.filter((x) => x.access_result.startsWith("opened")).length, player_profiles_available: PLAYERS.filter((p) => p.games != null).length, team_profiles_available: CX_TEAMS.filter((t) => t.profile_available).length, coaching_profiles_available: 0, coaching_note: "FIXTURE: coach identities are not in our data; rotation tendencies are part of each team profile.",
    research_findings: CX_FINDINGS.reduce((a, f) => ({ ...a, [f.status]: (a[f.status] ?? 0) + 1 }), {}), unresolved_hypotheses: CX_FINDINGS.filter((f) => f.status === "open").length, last_knowledge_update: iso(60), retrievals_logged: 7, benchmark: CX_BENCH, benchmark_runs: CX_RUNS.map(({ by_category, misses, ...r }) => r), season: "2026-27", not_built: CX_NOT_BUILT };
}
function cxConcepts(q) {
  let items = CX.filter((c) => (!q.get("department") || String(c.department) === q.get("department")) && (!q.get("kind") || c.kind === q.get("kind")) && (!q.get("verification") || c.verification === q.get("verification")));
  const limit = Number(q.get("limit") ?? 30), offset = Number(q.get("offset") ?? 0);
  if (limit > 200) return { __status: 422, ...err("invalid_request", "FIXTURE: limit must be at most 200.") };
  const query = (q.get("q") ?? "").trim();
  if (!query) return { mode: "browse", items: items.slice(offset, offset + limit).map(cxShort), total: items.length };
  const words = query.toLowerCase().split(/[^a-z0-9.]+/).filter((w) => w.length >= 2);
  const text = (c) => `${c.title} ${c.summary} ${c.body}`.toLowerCase();
  if (words.length === 0) return { mode: "search", query, method: "none", items: [], total: 0 };
  let method = "all_words", hit = items.filter((c) => words.every((w) => text(c).includes(w)));
  if (hit.length === 0) { method = "any_word"; hit = items.filter((c) => words.some((w) => text(c).includes(w))); }
  return { mode: "search", query, method, items: hit.slice(offset, offset + limit).map((c, i) => ({ ...cxShort(c), score: +(1.2 - i * 0.01).toFixed(3) })), total: hit.length };
}
function cxPlayerDna(id) {
  const p = PLAYERS.find((x) => String(x.id) === String(id));
  if (!p) return { __status: 404, ...err("not_found", "FIXTURE: player not found.") };
  const team = T[p.team_abbr];
  const base = { identity: { player_id: p.id, name: p.name, team: p.team_abbr, team_id: team?.id ?? null, position: p.position, jersey: String(p.id % 100), headshot_url: HEAD[p.id] ?? null, last_game_date: p.last_game_date, not_held: ["height", "weight", "age"] }, season: "2026-27", team_history: p.games == null ? [] : [{ season: "2025-26", team: p.team_abbr, games: 70, first: "2025-10-22", last: "2026-04-12" }, { season: "2026-27", team: p.team_abbr, games: p.games, first: "2026-10-20", last: YESTERDAY }], generated_at: iso(30), method: "FIXTURE: computed from stored box scores.", available: p.games != null };
  if (p.games == null) return { ...base, note: "FIXTURE: no box scores are held for this player this season." };
  const thin = p.id === 9002;
  return { ...base, season_line: { games: p.games, minutes_total: Math.round(p.games * p.min), mpg: p.min, usage: thin ? null : 27.4, usage_games: thin ? 0 : p.games, pts36: +(p.pts * 36 / p.min).toFixed(2), reb36: +(p.reb * 36 / p.min).toFixed(2), ast36: +(p.ast * 36 / p.min).toFixed(2), fg3m36: +(p.fg3m * 36 / p.min).toFixed(2), stl36: 1.2, blk36: null, tov36: 2.9, fga36: 18.4, fta36: 5.1, true_shooting_pct: 58.3, start_share: 0.95, starts_known_games: p.games, minutes_sd: 4.2 },
    recent_10: { games: 10, mpg: p.min, pts: p.pts, reb: p.reb, ast: p.ast, usage: thin ? null : 28.0 },
    archetypes: thin ? [] : [{ key: "primary_creator", label: "FIXTURE Primary creator", rule: "usage ≥ 26% and assists per 36 ≥ 5.5" }, { key: "high_minutes_starter", label: "FIXTURE High-minutes starter", rule: "start share ≥ 80% and minutes per game ≥ 32" }],
    archetype_status: thin ? "FIXTURE: not derived — usage was not published for this player's games" : "derived",
    teammate_context: thin ? null : [{ teammate: "FIXTURE Player G", games_with: 50, games_without: 8, usage_with: 26.9, usage_without: 30.2, small_sample: false }, { teammate: "FIXTURE DET S3", games_with: 57, games_without: 1, usage_with: 27.4, usage_without: null, small_sample: true }],
    tactical_profile: { available: false, reason: "FIXTURE: no play-type, shot-location or tracking data is held, so roles and strengths are not stated." }, not_available: ["FIXTURE: assist percentage", "FIXTURE: shot distribution by zone"], notes: ["FIXTURE note: archetypes are descriptive labels from published rules. They are not predictions.", "FIXTURE note: thresholds are this platform's own conventions."] };
}
function cxTeamDna(id) {
  const t = CX_TEAMS.find((x) => String(x.team_id) === String(id));
  if (!t) return { __status: 404, ...err("not_found", "FIXTURE: team not found.") };
  const base = { team_id: t.team_id, abbr: t.abbr, name: t.name, season: "2026-27", generated_at: iso(30), method: "FIXTURE: computed from stored final scores and box scores.", available: t.profile_available };
  if (!t.profile_available) return { ...base, note: "FIXTURE: fewer than three final games are held for this team." };
  const live = t.team_id === 1;
  return { ...base, record: { games: 17, wins: 11, losses: 6, home: "5-3", away: "6-3", points_per_game: 116.7, points_allowed_per_game: 113.6, point_differential: 3.1 },
    ratings: t.team_id === 2 ? null : { games_with_possessions: 17, pace_possessions_per_game: 103.2, offensive_rating: 113.1, defensive_rating: 110.1, net_rating: 3.0, note: "FIXTURE: per 100 of the team's own possessions for the games that have them." },
    shot_volume: { three_pointers_made_per_game: 14.8, field_goal_attempts_per_game: 96.4, free_throw_attempts_per_game: 20.5, turnovers_per_game: null },
    rotation: { games: 17, players_10_plus_minutes_per_game: 8.9, rotation_length_range: [8, 10], games_with_confirmed_starters: 17, starter_minutes_avg: 30.8, bench_points_per_game: 40.2, distinct_starting_fives: 5, most_used_starting_fives: [{ players: ["FIXTURE Player A", "FIXTURE Player G", `FIXTURE ${t.abbr} S3`, `FIXTURE ${t.abbr} S4`, `FIXTURE ${t.abbr} S5`], games: 8 }, { players: ["FIXTURE Player A", `FIXTURE ${t.abbr} S2`, `FIXTURE ${t.abbr} S3`, `FIXTURE ${t.abbr} S4`, `FIXTURE ${t.abbr} R6`], games: 4 }], minutes_leaders: [{ player_id: 9001, name: "FIXTURE Player A", games: 17, mpg: 34.1 }, { player_id: null, name: `FIXTURE ${t.abbr} S3`, games: 15, mpg: 31.0 }, { player_id: null, name: `FIXTURE ${t.abbr} R6`, games: 17, mpg: null }],
      first_substitution: live ? { games_observed_live: 6, average_minutes_into_game: 5.4 } : { games_observed_live: 0, note: "FIXTURE: no live play-by-play held for this team yet." } },
    coach: { identity: null, note: "FIXTURE: coach names and staff are not in our data. Rotation tendencies describe the team this season under whoever is coaching it; they are observations, not a forecast." }, tactical_identity: { available: false, reason: "FIXTURE: no play-type or tracking data is held, so no system is attributed to this team." }, not_available: ["FIXTURE: offensive rebound rate", "FIXTURE: coaching staff"], notes: ["FIXTURE note: a team profile describes this season to date.", "FIXTURE note: read every number with its games count."] };
}
function cortexRoute(path, q, role) {
  if (path === "/cortex/overview") return cxOverview();
  if (path === "/cortex/concepts") return cxConcepts(q);
  const cm = path.match(/^\/cortex\/concepts\/([^/]+)$/);
  if (cm) { const c = CX.find((x) => x.slug === decodeURIComponent(cm[1])); return c ? { ...c, sources: c.sources.map((k) => { const x = CX_SOURCES.find((y) => y.key === k); return { key: k, title: x.title, url: x.url, note: `FIXTURE note: ${x.kind}; opened ${TODAY}` }; }) } : { __status: 404, ...err("not_found", "FIXTURE: knowledge record not found.") }; }
  if (path === "/cortex/sources") return { items: CX_SOURCES.map((x) => ({ ...x, records_citing: cxCiting(x.key) })) };
  if (path === "/cortex/players") { const s = (q.get("q") ?? "").toLowerCase(); return { season: "2026-27", items: PLAYERS.filter((p) => !s || p.name.toLowerCase().includes(s)).map((p) => ({ player_id: p.id, name: p.name, team_abbr: p.team_abbr, position: p.position, headshot_url: HEAD[p.id] ?? null, games: p.games, minutes: p.games == null ? null : Math.round(p.games * p.min) })).sort((a, b) => (b.minutes ?? -1) - (a.minutes ?? -1)).slice(0, Number(q.get("limit") ?? 60)) }; }
  const pm = path.match(/^\/cortex\/players\/(\d+)\/dna$/);
  if (pm) return cxPlayerDna(pm[1]);
  if (path === "/cortex/teams") return { season: "2026-27", items: CX_TEAMS };
  const tm = path.match(/^\/cortex\/teams\/(\d+)\/dna$/);
  if (tm) return cxTeamDna(tm[1]);
  if (path === "/cortex/research") return { items: CX_FINDINGS.filter((f) => !q.get("status") || f.status === q.get("status")), note: "FIXTURE: findings come from the research agents and experiments. A finding marked open is a hypothesis, not knowledge." };
  if (path === "/cortex/benchmark") return role !== "owner" ? { __status: 403, ...err("forbidden", "FIXTURE: this area is available to the owner account only.") } : { ...CX_BENCH, runs: CX_RUNS, recent_retrievals: [{ query: "FIXTURE shot clock", returned: ["fix-shot-clock"], method: "all_words", ms: 12, caller: "api", at: iso(20) }, { query: "FIXTURE zzqq", returned: [], method: "any_word", ms: 9, caller: "jarvis", at: iso(50) }], sample_questions: [{ id: "FIX-RULE-001", category: "basketball_rules", type: "multiple_choice", question: "FIXTURE question: how long is the shot clock at the start of a possession?", choices: ["A 24 seconds", "B 14 seconds", "C 30 seconds"] }, { id: "FIX-NUM-004", category: "advanced_statistics", type: "numeric", question: "FIXTURE question: compute true shooting for 20 points on 15 attempts and 4 free throws.", choices: null }], how_to_run: "FIXTURE retrieval check (free): `gizer cortex-eval`. Answer run (paid): `gizer cortex-benchmark --limit 20`." };
  return undefined;
}

// ---------- handlers ----------
const summaryNow = () => SUMMARY;

function commandCenter(date) {
  const games = GAMES[date] ?? [];
  const eds = EDITIONS[date] ?? [];
  const sels = SELECTIONS[date] ?? [];
  const isToday = date === TODAY;
  return {
    date, is_today: isToday, available_dates: [TODAY, YESTERDAY, TWO_AGO],
    edition: eds[eds.length - 1] ?? null, editions: eds,
    slate: { n_games: games.length, games },
    counts: {
      markets_analyzed: sels.length,
      qualified_selections: sels.filter((s) => ["standard", "high_confidence"].includes(s.classification) && !s.invalidated).length,
      combinations: isToday ? Object.values(C).length : 0,
      high_confidence: 0,
      rejected: sels.filter((s) => s.classification === "rejected").length,
    },
    high_confidence: [],
    injury_changes: isToday ? [{ text: "FIXTURE Player F (ORL): Questionable → Out", at: iso(200) }, { text: "FIXTURE Player I (DEN): added as Doubtful", at: iso(260) }] : [],
    latest_refresh_at: eds.length ? eds[eds.length - 1].published_at : null,
    model_readiness: [
      { family: "player_props", name: "FIXTURE-props-gbm", version: "0.3.1", status: "candidate", ready: true, note: "FIXTURE: passed the latest synthetic evaluation." },
      { family: "game", name: "FIXTURE-game-elo", version: "0.2.0", status: "candidate", ready: false, note: "FIXTURE: calibration check did not pass." },
    ],
    paper_performance: summaryNow(),
    agents: { ok: 1, failed: 1, never_run: 1 },
    findings: FINDINGS.map(({ finding_uid, hypothesis, status }) => ({ finding_uid, hypothesis, status })),
    warnings: isToday ? ["FIXTURE: injury report is 190 minutes old (maximum 60).", "FIXTURE: provider 'FIXTURE-lineups' is not configured; lineups are projected, not official."] : [],
    lineups_summary: isToday ? { confirmed: 1, projected: 4, unknown: 1 } : { confirmed: 2, projected: 0, unknown: 0 },
    props_summary: isToday
      ? { provider_configured: true, quoted_markets: propRows().filter((r) => r.origin).length, manual_entries: MANUAL.filter((m) => !m.withdrawn).length, players_projected: 4, message: "FIXTURE: quotes cover part of the slate; BOS @ NYK has no quoted player markets." }
      : { provider_configured: false, quoted_markets: 0, manual_entries: 0, players_projected: 0, message: "FIXTURE: no player prop quotes were stored for this date. Enter a market manually to research it." },
  };
}

function gameDetail(id) {
  const game = allGames().find((g) => g.id === id);
  if (!game) return null;
  const sels = [...SEL_BY_ID.values()].filter((s) => s.game_id === id);
  const form = (i) => ({ record: i ? "12-9" : "11-9", last_10: i ? "6-4" : "4-6", points_per_game: 112.4 + i, opp_points_per_game: 110.8 - i, off_rating: 113.4 + i, def_rating: i ? 110.9 : null, pace: 98.2 + i, last_10_points_per_game: 114.0 + i, last_10_opp_points_per_game: 111.2, games_in_sample: 20 + i });
  return {
    game,
    team_form: id === "FIX-G2" ? { home: {}, away: {} } : { home: form(1), away: form(0) },
    player_projections: sels.filter((s) => s.subject_type === "player" && s.projection != null).flatMap((s) => {
      const base = { player_id: s.subject_id, player_name: s.subject_name, team_abbr: s.team_abbr, proj_min: 33, n_games: s.sample_size ?? 0, injury_status: s.subject_id === 9001 ? null : s.subject_id === 9002 ? "Questionable" : null };
      const k = s.market.replace("player_", "");
      const mk = (stat, mean) => ({ ...base, stat, mean: +mean.toFixed(1), p10: +(mean * 0.62).toFixed(1), p50: +(mean * 0.98).toFixed(1), p90: +(mean * 1.41).toFixed(1) });
      return [mk(k, s.projection), ...(k === "pts" ? [mk("reb", 5.1), mk("ast", 7.2)] : [])];
    }),
    selections: sels, selection_counts: classCounts(sels),
    sgp: id === "FIX-G1" ? [C.s1] : [],
    h2h: id === "FIX-G2" ? [] : [
      { date: shift(TODAY, -40), home_abbr: game.away.abbr, away_abbr: game.home.abbr, home_points: 111, away_points: 104 },
      { date: shift(TODAY, -300), home_abbr: game.home.abbr, away_abbr: game.away.abbr, home_points: null, away_points: null },
    ],
    agent_reports: id === "FIX-G2" ? [] : [{ agent: "FIXTURE Slate Scout", at: iso(50), summary: "FIXTURE summary: synthetic pregame notes for this matchup." }],
    unresolved: id === "FIX-G1" ? ["FIXTURE: is FIXTURE Player G available tonight?"] : id === "FIX-G2" ? ["FIXTURE: injury report is stale.", "FIXTURE: no complete quote set."] : [],
  };
}

function evaluate(ids) {
  const sels = ids.map((id) => SEL_BY_ID.get(id)).filter(Boolean);
  if (sels.length < 1) return null;
  const warnings = [];
  const unqualified = sels.filter((s) => !["standard", "high_confidence"].includes(s.classification) || s.invalidated);
  if (unqualified.length) warnings.push(`FIXTURE: ${unqualified.length} leg(s) are not qualified selections.`);
  const games = new Set(sels.map((s) => s.game_id));
  if (games.size < sels.length) warnings.push("FIXTURE: legs share a game; outcomes are dependent.");
  if (sels.some((s) => s.prob == null)) warnings.push("FIXTURE: at least one leg has no model probability; the joint probability is unavailable.");
  if (sels.length >= 4) warnings.push("FIXTURE: four or more legs — interval is wide.");
  const reliable = unqualified.length === 0 && sels.every((s) => s.prob != null) && sels.length < 4;
  const c = combo(`FIX-EVAL-${ids.join("-")}`, `Builder ${ENGINE[sels.length] ?? "SIX"}`, sels, { designation: "research_only", classification: reliable ? "standard" : "watchlist" });
  return { ...c, warnings, reliable };
}

function saveTicket(body) {
  let legs, combo_uid = null, source = "builder", prob = null, low = null, high = null, price = null, basis = "none";
  if (body.combo_uid) {
    const c = Object.values(C).find((x) => x.uid === body.combo_uid);
    if (!c) return { status: 404, body: err("not_found", "FIXTURE: combination not found.") };
    legs = c.legs; combo_uid = c.uid; source = "combo"; prob = c.joint_prob; low = c.joint_low; high = c.joint_high;
    if (c.observed_quote) { price = c.observed_quote.decimal; basis = "observed_quote"; }
    else if (c.reference_price) { price = c.reference_price.decimal; basis = "leg_product_reference"; }
  } else if (Array.isArray(body.selection_ids) && body.selection_ids.length) {
    const sels = body.selection_ids.map((id) => SEL_BY_ID.get(id)).filter(Boolean);
    if (sels.length !== body.selection_ids.length) return { status: 404, body: err("not_found", "FIXTURE: selection not found.") };
    if (sels.some((s) => s.game_id === "FIX-Y1")) return { status: 409, body: err("game_started", "FIXTURE: the game has already started.") };
    legs = sels.map(leg);
    if (sels.length === 1) { prob = sels[0].prob; low = sels[0].prob_low; high = sels[0].prob_high; price = dec(sels[0].price_american); basis = price ? "observed_quote" : "none"; }
    else { const e = evaluate(body.selection_ids); prob = e.joint_prob; low = e.joint_low; high = e.joint_high; price = e.reference_price?.decimal ?? null; basis = price ? "leg_product_reference" : "none"; }
  } else return { status: 422, body: err("invalid", "FIXTURE: combo_uid or selection_ids is required.") };
  const games = new Set(legs.map((l) => l.game_id));
  const t = {
    id: ++ticketId, kind: legs.length === 1 ? "single" : "combo", engine: legs.length === 1 ? "SINGLE" : ENGINE[legs.length], structure: games.size === 1 && legs.length > 1 ? "SGP" : "CROSS",
    source, game_date: TODAY, combo_uid, legs, model_prob: prob, prob_low: low, prob_high: high, price_decimal: price, price_basis: basis,
    classification: "standard", stake_units: body.stake_units ?? 1, created_at: new Date().toISOString(), settlement: null,
  };
  tickets.unshift(t);
  return { status: 200, body: t };
}

function exposure(date) {
  const open = tickets.filter((t) => !t.settlement && t.game_date === date);
  const n = open.length;
  const tally = (keyFn) => {
    const m = new Map();
    for (const t of open) for (const k of new Set(t.legs.map(keyFn).filter(Boolean))) m.set(k, (m.get(k) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(([k, c]) => ({ k, tickets: c, share: n ? c / n : 0 }));
  };
  const pairwise = [];
  for (let i = 0; i < open.length; i++) for (let j = i + 1; j < open.length; j++) {
    const a = new Set(open[i].legs.map((l) => l.selection_id));
    const shared = open[j].legs.filter((l) => a.has(l.selection_id)).length;
    if (shared) pairwise.push({ a: `Paper ticket #${open[i].id}`, b: `Paper ticket #${open[j].id}`, shared_legs: shared, rho: pairwise.length ? null : 0.58 });
  }
  return {
    date, n_tickets: n,
    players: tally((l) => (l.market.startsWith("player_") ? l.subject_name : null)).map(({ k, ...r }) => ({ name: k, ...r })),
    teams: tally((l) => SEL_BY_ID.get(l.selection_id)?.team_abbr).map(({ k, ...r }) => ({ abbr: k, ...r })),
    games: tally((l) => l.game_label).map(({ k, ...r }) => ({ label: k, ...r })),
    selections: tally((l) => l.label).map(({ k, ...r }) => ({ label: k, ...r })),
    shared_assumptions: n ? ["FIXTURE: every ticket assumes the synthetic DET rotation is unchanged.", "FIXTURE: the same pace model feeds all legs."] : [],
    pairwise,
    simulation: n ? { draws: 20000, seed: 20240, p_at_least_one: 0.41, p_all_lose: 0.59, expected_pnl_units: -0.07, pnl_p10: -n, pnl_p90: n > 1 ? 2.4 : 2.1, independent_p_at_least_one: n > 1 ? 0.55 : null } : null,
    notes: [
      "FIXTURE note: tickets sharing a leg are dependent; adding overlapping tickets raises the chance of at least one win but not the expected aggregate result.",
      "FIXTURE note: all figures are in virtual paper units.",
    ],
  };
}

function playerDetail(id) {
  const p = PLAYERS.find((x) => String(x.id) === String(id));
  if (!p) return null;
  const games = p.games == null ? [] : Array.from({ length: 10 }, (_, i) => ({
    date: shift(TODAY, -(1 + i * 2)), opp_abbr: ["ORL", "BOS", "NYK", "LAL", "DEN"][i % 5], is_home: i % 2 === 0,
    min: i === 3 ? null : +(p.min + ((i * 7) % 5) - 2).toFixed(1), pts: Math.round(p.pts + ((i * 11) % 13) - 6), reb: Math.round(p.reb + ((i * 5) % 5) - 2),
    ast: Math.round(p.ast + ((i * 3) % 5) - 2), fg3m: (i * 3) % 5, stl: i % 3, blk: i % 2, tov: (i * 2) % 4,
  }));
  const split = (label, g, k) => ({ label, games: g, min: p.min, pts: p.pts == null ? null : +(p.pts * k).toFixed(1), reb: p.reb, ast: p.ast, fg3m: p.fg3m, stl: 1.1, blk: 0.4, tov: label === "Away" ? null : 2.6 });
  return {
    player: playerRef(p),
    next_game: (() => { const g = GAMES_TODAY.find((x) => x.home.abbr === p.team_abbr || x.away.abbr === p.team_abbr); return g ? { game_id: g.id, label: g.label, date: g.date, tipoff_utc: g.tipoff_utc, opp_abbr: g.home.abbr === p.team_abbr ? g.away.abbr : g.home.abbr, is_home: g.home.abbr === p.team_abbr } : null; })(),
    lineup: p.games == null ? null : { role: p.id === 9002 ? "bench" : "starter", status: p.id === 9005 ? "confirmed" : "projected" },
    markets: propRows().filter((r) => r.player_id === p.id),
    sample: { games: (LOGS.get(p.id) ?? []).length },
    splits: p.games == null ? [] : [split("Season", p.games, 1), split("Last 10", 10, 1.04), split("Home", Math.ceil(p.games / 2), 1.02), split("Away", Math.floor(p.games / 2), 0.98)],
    game_log: games,
    projections: p.games == null ? [] : [{ stat: "pts", mean: p.pts + 0.9, p10: +(p.pts * 0.6).toFixed(1), p50: p.pts + 0.4, p90: +(p.pts * 1.45).toFixed(1), game_label: "DET @ ORL", model_version: "FIXTURE-props-gbm 0.3.1", created_at: iso(45) }, { stat: "reb", mean: null, p10: null, p50: null, p90: null, game_label: "DET @ ORL", model_version: "FIXTURE-props-gbm 0.3.1", created_at: iso(45) }],
    forecast_accuracy: p.games == null ? [] : [{ stat: "pts", n: 41, mae: 5.21, coverage_80: 0.78 }, { stat: "ast", n: 3, mae: null, coverage_80: null }],
    injury: p.id === 9004 ? inj(p.name, p.team_abbr, "Questionable", "FIXTURE wrist") : null,
  };
}

function teamDetail(id) {
  const team = TEAMS.find((t) => String(t.id) === String(id));
  if (!team) return null;
  return {
    team,
    recent: Array.from({ length: 6 }, (_, i) => ({ date: shift(TODAY, -(1 + i * 2)), opp_abbr: TEAMS[(team.id + i) % TEAMS.length].abbr, is_home: i % 2 === 0, points: i === 5 ? null : 104 + ((i * 7) % 15), opp_points: i === 5 ? null : 101 + ((i * 11) % 17) })),
    roster: PLAYERS.filter((p) => p.team_abbr === team.abbr).map(({ id, name, position, games, min, pts, reb, ast }) => ({ id, name, position, games, min, pts, reb, ast })),
    injuries: allGames().flatMap((g) => [...g.injuries.home, ...g.injuries.away]).filter((i) => i.team_abbr === team.abbr),
  };
}

const err = (code, message) => ({ error: { code, message } });
const page = (items, q) => {
  const limit = Math.max(1, Math.min(200, Number(q.get("limit") ?? 50)));
  const offset = Math.max(0, Number(q.get("offset") ?? 0));
  return { items: items.slice(offset, offset + limit), total: items.length };
};

// ---------- Parlay Pro (FIXTURE): normalized multi-provider observations, slip, scanners ----------
// Shapes follow apps/api/gizer/api_parlay.py (branch feature/parlay-pro-api, 0.9.0). Every price is a FIXTURE
// observation; every probability is read from a FIXTURE Selection row above. Nothing here computes a probability
// for a market that has no selection.
const PP_PROVIDERS = [
  { name: "Kalshi", provider: "kalshi", connected: true, last_observed_at: iso(14), last_success_at: iso(14), note: "FIXTURE: public exchange market data, read-only. Polled every few minutes while games are upcoming." },
  { name: "DraftKings (via ESPN public data)", provider: "espn_dk", connected: true, last_observed_at: iso(22), last_success_at: iso(22), note: "FIXTURE: ESPN's public listing of DraftKings markets: unofficial, may change or stop without notice. Milestones (N+) are one-sided; paired 'Total' lines carry no side label and are shown unlabelled." },
  { name: "FanDuel", provider: "oddsapi", connected: false, last_observed_at: null, last_success_at: null, note: "Not connected (needs the free Odds API key)" },
  { name: "Fanatics", provider: null, connected: false, last_observed_at: null, last_success_at: null, note: "Not connected (no free source)" },
];
const PP_PROVIDER_OF = { Kalshi: "kalshi", DraftKings: "espn_dk" };
const PP_PROVIDER_LABEL = { kalshi: "Kalshi", espn_dk: "DraftKings (via ESPN public data)", oddsapi: "The Odds API" };
const PP_NOT_REALTIME = "FIXTURE: observations come from our server polling each source on a schedule; they are not real-time.";
const PP_UNLABELLED_NOTE = "FIXTURE: DraftKings publishes this line as two prices with no side label; the side cannot be identified, so it is not an over/under quote and is never used by the research pipeline.";
// The fixture selections were quoted at "FIXTUREBOOK"; in this section that book stands for DraftKings.
const selBook = (s) => (s.book === "FIXTUREBOOK" ? "DraftKings" : s.book);
const PP_PLAYERS = [
  { id: 9001, game: "FIX-G1", injury: null, role: "starter", base: { pts: 25.9, reb: 4.2, ast: 8.8, fg3m: 2.1, stl: 1.4, blk: 0.4, tov: 2.6 } },
  { id: 9021, name: "FIXTURE Player G", team: "DET", game: "FIX-G1", injury: "Questionable", detail: "FIXTURE knee", role: "starter", base: { pts: 14.6, reb: 5.3, ast: 2.4, fg3m: 1.7 } },
  { id: 9022, name: "FIXTURE Player H", team: "DET", game: "FIX-G1", injury: "Probable", detail: null, role: "bench", base: { pts: 9.8, reb: 7.1, ast: 1.3, fg3m: 0.6 } },
  { id: 9002, game: "FIX-G1", injury: null, role: "bench", base: { pts: 14.2, reb: 8.1, ast: 3.0, fg3m: 1.2 } },
  { id: 9003, game: "FIX-G2", injury: null, role: null, base: { pts: 16.9, reb: 3.6, ast: 6.7, fg3m: 2.4 } },
  { id: 9004, game: "FIX-G2", injury: "Questionable", detail: "FIXTURE wrist", role: "starter", base: { pts: 12.0, reb: 2.5, ast: 3.5, fg3m: 2.3 } },
  { id: 9005, game: "FIX-G3", injury: null, role: "starter", base: { pts: 26.3, reb: 12.4, ast: 9.1, fg3m: 1.0, stl: 1.1, blk: 1.6, tov: 3.1 } },
  { id: 9023, name: "FIXTURE Player I", team: "DEN", game: "FIX-G3", injury: "Doubtful", detail: "FIXTURE hamstring", role: "bench", base: { pts: 11.2, reb: 3.9, ast: 2.1, fg3m: 1.9 } },
  { id: 9024, name: "FIXTURE Player K", team: "LAL", game: "FIX-G3", injury: null, role: "starter", base: { pts: 21.4, reb: 6.6, ast: 5.2, fg3m: 2.8 } },
].map((p) => {
  const known = PLAYERS.find((x) => x.id === p.id);
  return { ...p, name: p.name ?? known.name, team: p.team ?? known.team_abbr };
});
const PP_GAME = (id) => GAMES_TODAY.find((g) => g.id === id);
const ppLineup = (gameId, abbr) => {
  const g = PP_GAME(gameId);
  if (!g) return "unknown";
  return (g.home.abbr === abbr ? g.lineup.home.status : g.lineup.away.status) ?? "unknown";
};
for (const p of PP_PLAYERS) {
  if (LOGS.has(p.id)) continue;
  const r = rnd(p.id * 104729);
  const opps = ["ORL", "BOS", "NYK", "LAL", "DEN", "MIA", "CHI", "DET"].filter((o) => o !== p.team);
  LOGS.set(p.id, Array.from({ length: 22 }, (_, i) => {
    const v = (base, spread) => Math.max(0, Math.round(base + (r() - 0.5) * 2 * spread));
    const pts = v(p.base.pts, 7), reb = v(p.base.reb, 3), ast = v(p.base.ast, 3);
    return { game_id: `FIX-LOG-${p.id}-${i}`, date: shift(TODAY, -(1 + i * 2 + (i > 9 ? 3 : 0))), opp_abbr: opps[i % opps.length], is_home: i % 2 === 1, starter: p.id !== 9022, min: v(p.id === 9022 ? 22 : 30, 5), pts, reb, ast, fg3m: v(p.base.fg3m, 2), stl: v(1, 1), blk: v(0.5, 1), tov: v(2, 2), pra: pts + reb + ast, usage: null };
  }));
}
const PP_STAT_NAME = { pts: "Points", reb: "Rebounds", ast: "Assists", fg3m: "Three-pointers made", pra: "Points + rebounds + assists", pr: "Points + rebounds", pa: "Points + assists", ra: "Rebounds + assists", stl: "Steals", blk: "Blocks", tov: "Turnovers" };
const PP_STAT_SHORT = { pts: "PTS", reb: "REB", ast: "AST", fg3m: "3PM", pra: "PRA", pr: "PR", pa: "PA", ra: "RA", stl: "STL", blk: "BLK", tov: "TOV" };
const ppBase = (p, stat) => ({ pra: p.base.pts + p.base.reb + p.base.ast, pr: p.base.pts + p.base.reb, pa: p.base.pts + p.base.ast, ra: p.base.reb + p.base.ast }[stat] ?? p.base[stat]);
const ppSelection = (pid, stat) => TODAY_SELECTIONS.find((s) => s.subject_id === pid && s.market === `player_${stat}`) ?? null;
const ppClosed = (gameId) => liveRow(PP_GAME(gameId)).status === "final";
const lineOf = (o) => (o.threshold == null ? null : o.comparator === "gte" ? o.threshold - 0.5 : o.threshold);
const centsToAmerican = (c) => (c >= 50 ? -Math.round((100 * c) / (100 - c)) : Math.round((100 * (100 - c)) / c));

let obsId = 40000;
const OBS = [];
const OBS_BY_ID = new Map();
function ob(o) {
  const book = o.book;
  const provider = PP_PROVIDER_OF[book] ?? "manual";
  const row = {
    id: ++obsId, provider, provider_label: PP_PROVIDER_LABEL[provider] ?? provider, book, provider_market_id: o.pmid, game_id: o.game_id, player_id: o.player_id ?? null,
    team_id: o.team_id ?? null, opponent_team_id: o.opp_id ?? null, market: o.market, stat: o.stat ?? null, contract: o.contract, side: o.side,
    threshold: o.threshold ?? null, comparator: o.comparator ?? null, line: null, price_american: o.price_american ?? null,
    price_decimal: o.price_decimal ?? (o.price_american == null ? null : +dec(o.price_american).toFixed(3)), price_format: o.price_format ?? "american",
    status: o.status ?? "open", rules_text: o.rules_text ?? null, original_description: o.desc ?? null,
    source_updated_at: iso((o.age ?? 22) + 3), observed_at: iso(o.age ?? 22), change: o.change ?? "new",
    interpretation: o.side === "unlabelled" ? "unlabelled" : "normalized", interpretation_note: o.side === "unlabelled" ? PP_UNLABELLED_NOTE : null,
  };
  row.line = lineOf(row);
  OBS.push(row);
  OBS_BY_ID.set(row.id, row);
  return row;
}
// a FIXTURE American price between a and b, always a valid one (never between -100 and +100)
const PRICES = [-340, -320, -300, -260, -245, -210, -180, -150, -138, -130, -128, -125, -122, -120, -118, -115, -112, -110, -108, -105, -102, 100, 102, 105, 108, 110, 115, 118, 120, 125, 130, 140, 150, 175, 200, 240, 280, 320, 340, 360];
const priceFor = (seed, a, b) => { const ok = PRICES.filter((p) => p >= a && p <= b); const r = rnd(seed * 7919 + 13); r(); r(); return ok[Math.floor(r() * ok.length)] ?? a; };
const UNLABELLED = new Set(["9021:reb", "9024:ast", "9004:pts"]); // ESPN pairs these "Total X" lines without a side label
for (const p of PP_PLAYERS) {
  const g = PP_GAME(p.game);
  const team = T[p.team], oppAbbr = g.home.abbr === p.team ? g.away.abbr : g.home.abbr;
  const status = ppClosed(p.game) ? "closed" : "open";
  const common = { game_id: p.game, player_id: p.id, team_id: team.id, opp_id: T[oppAbbr].id, status };
  for (const stat of Object.keys(PP_STAT_NAME)) {
    if (ppBase(p, stat) == null) continue;
    if (p.id === 9004 && stat !== "pts" && stat !== "fg3m") continue; // FIXTURE: thin coverage for Player D
    if (["pr", "pa", "ra"].includes(stat) && p.game === "FIX-G2") continue; // FIXTURE: no combo markets in BOS @ NYK
    const sel = ppSelection(p.id, stat);
    const line = sel?.line ?? Math.floor(ppBase(p, stat)) + 0.5;
    const seed = p.id * 31 + stat.length * 7 + Math.round(line * 10);
    const pmid = `FIX-DK-${p.id}-${stat}`;
    if (UNLABELLED.has(`${p.id}:${stat}`)) {
      ob({ ...common, book: "DraftKings", pmid: `${pmid}:u1`, market: `player_${stat}`, stat, contract: "over_under", side: "unlabelled", threshold: line, comparator: null, price_american: priceFor(seed, -128, -112), desc: `FIXTURE: DraftKings Total ${PP_STAT_NAME[stat]} ${line}` });
      ob({ ...common, book: "DraftKings", pmid: `${pmid}:u2`, market: `player_${stat}`, stat, contract: "over_under", side: "unlabelled", threshold: line, comparator: null, price_american: priceFor(seed + 1, -104, 108), desc: `FIXTURE: DraftKings Total ${PP_STAT_NAME[stat]} ${line}` });
    } else {
      const over = priceFor(seed, -125, -102), under = priceFor(seed + 3, -118, 104);
      if (p.id === 9001 && stat === "pts") { // the line moved from 25.5 to 24.5 earlier today; history keeps both
        ob({ ...common, book: "DraftKings", pmid, market: "player_pts", stat, contract: "over_under", side: "over", threshold: 25.5, comparator: "gt", price_american: -110, age: 300, change: "new", desc: "FIXTURE: Over 25.5 points" });
        ob({ ...common, book: "DraftKings", pmid, market: "player_pts", stat, contract: "over_under", side: "under", threshold: 25.5, comparator: "lt", price_american: -110, age: 300, change: "new", desc: "FIXTURE: Under 25.5 points" });
        ob({ ...common, book: "DraftKings", pmid, market: "player_pts", stat, contract: "over_under", side: "over", threshold: 24.5, comparator: "gt", price_american: -120, age: 140, change: "threshold", desc: "FIXTURE: Over 24.5 points" });
        ob({ ...common, book: "DraftKings", pmid, market: "player_pts", stat, contract: "over_under", side: "under", threshold: 24.5, comparator: "lt", price_american: 100, age: 140, change: "threshold", desc: "FIXTURE: Under 24.5 points" });
      }
      ob({ ...common, book: "DraftKings", pmid, market: `player_${stat}`, stat, contract: "over_under", side: "over", threshold: line, comparator: "gt", price_american: over, change: p.id === 9001 && stat === "pts" ? "price" : "new", desc: `FIXTURE: Over ${line} ${PP_STAT_NAME[stat].toLowerCase()}` });
      ob({ ...common, book: "DraftKings", pmid, market: `player_${stat}`, stat, contract: "over_under", side: "under", threshold: line, comparator: "lt", price_american: under, change: p.id === 9001 && stat === "pts" ? "price" : "new", desc: `FIXTURE: Under ${line} ${PP_STAT_NAME[stat].toLowerCase()}` });
    }
    // DraftKings milestones ("N+", one-sided) for the three counting stats, never on the over/under line itself
    if (["pts", "reb", "ast"].includes(stat) && p.game !== "FIX-G2") {
      const step = stat === "pts" ? 5 : 2;
      const mid = Math.max(step, Math.round(ppBase(p, stat) / step) * step);
      [mid - step, mid, mid + step].filter((n) => n > 0 && n - 0.5 !== line).forEach((n, i) => ob({ ...common, book: "DraftKings", pmid: `FIX-DKM-${p.id}-${stat}-${n}`, market: `player_${stat}`, stat, contract: "milestone", side: "over", threshold: n, comparator: "gte", price_american: priceFor(seed + n, ...[[-340, -245], [100, 150], [240, 360]][Math.min(i, 2)]), desc: `FIXTURE: ${n}+ ${PP_STAT_NAME[stat].toLowerCase()}` }));
    }
    // Kalshi points contracts ("N or more"): YES and NO, priced in cents and shown as American odds
    if (stat === "pts" && p.game !== "FIX-G2" && p.id !== 9022) {
      const mid = Math.round(ppBase(p, "pts") / 5) * 5;
      for (const n of [mid - 5, mid, mid + 5]) {
        const yes = Math.max(4, Math.min(96, Math.round(50 + (ppBase(p, "pts") - n) * 6)));
        const rules = `FIXTURE rules: resolves Yes if ${p.name} records ${n} or more points in the game, per the official box score.`;
        ob({ ...common, book: "Kalshi", pmid: `KXFIX-${p.id}-PTS${n}`, market: "player_pts", stat, contract: "yes_no", side: "yes", threshold: n, comparator: "gte", price_american: centsToAmerican(yes), price_decimal: +(100 / yes).toFixed(3), price_format: "cents", age: 14, rules_text: rules, desc: `FIXTURE: ${p.name}: ${n}+ points` });
        ob({ ...common, book: "Kalshi", pmid: `KXFIX-${p.id}-PTS${n}`, market: "player_pts", stat, contract: "yes_no", side: "no", threshold: n, comparator: "gte", price_american: centsToAmerican(100 - yes + 2), price_decimal: +(100 / (100 - yes + 2)).toFixed(3), price_format: "cents", age: 14, rules_text: rules, desc: `FIXTURE: ${p.name}: ${n}+ points` });
      }
    }
  }
}
// the latest observation of each (provider, provider_market_id, side)
const latestObs = (rows) => {
  const m = new Map();
  for (const r of rows) {
    const k = `${r.provider}|${r.provider_market_id}|${r.side}`;
    const cur = m.get(k);
    if (!cur || r.id > cur.id) m.set(k, r);
  }
  return [...m.values()];
};
const CURRENT = latestObs(OBS);

const PP_CATS = [["popular", "Popular", ["pts", "reb", "ast", "fg3m", "pra"]], ["points", "Points", ["pts"]], ["rebounds", "Rebounds", ["reb"]], ["assists", "Assists", ["ast"]], ["threes", "Threes", ["fg3m"]], ["pra", "Points + rebounds + assists", ["pra"]], ["combos", "Combinations", ["pr", "pa", "ra", "pra"]], ["defense", "Steals, blocks, turnovers", ["stl", "blk", "tov"]], ["game", "Game lines", []], ["alternates", "Alternate lines", Object.keys(PP_STAT_NAME)]];
const PROD_MODELS = new Set(["FIXTURE-props-gbm", "FIXTURE-game-elo"]); // FIXTURE: treated as validated in this section so the joint-probability path renders
const ppModel = (s) => (s && s.prob != null ? { prob: s.prob, prob_low: s.prob_low, prob_high: s.prob_high, projection: s.projection, classification: s.invalidated ? "invalidated" : s.classification, side: s.side, line: s.line, book: selBook(s), breakeven: s.breakeven, evidence_score: s.evidence_score, selection_id: s.id, main_line: null } : null);
const selFor = (pid, market, book, line, side) => TODAY_SELECTIONS.find((s) => s.subject_id === pid && s.market === market && selBook(s) === book && s.line === line && s.side === side) ?? null;
function bookView(obs) {
  const lines = new Map();
  const unl = new Map();
  let observed = null;
  for (const o of obs) {
    observed = !observed || o.observed_at > observed ? o.observed_at : observed;
    if (o.status !== "open") continue;
    if (o.side === "unlabelled") {
      const k = o.provider_market_id.split(":")[0];
      unl.set(k, [...(unl.get(k) ?? []), o]);
      continue;
    }
    const ln = o.line;
    if (ln == null) continue;
    const slot = lines.get(ln) ?? { line: ln, threshold: o.threshold, comparator: o.comparator, contract: o.contract, over: null, under: null, observation_ids: {} };
    const side = { yes: "over", no: "under" }[o.side] ?? o.side;
    if (side === "over" || side === "under") { slot[side] = o.price_american; slot.observation_ids[side] = o.id; }
    lines.set(ln, slot);
  }
  const priced = [...lines.values()].filter((x) => x.over != null);
  const main = priced.length ? priced.sort((a, b) => Math.abs(1 / dec(a.over) - 0.5) - Math.abs(1 / dec(b.over) - 0.5) || a.line - b.line)[0] : null;
  return {
    main_line: main, n_lines: lines.size, lines: [...lines.values()].sort((a, b) => a.line - b.line), observed_at: observed,
    unlabelled_pairs: [...unl.values()].map((ps) => { const ths = [...new Set(ps.map((p) => p.threshold).filter((t) => t != null))].sort((a, b) => a - b); return { threshold: ths.length === 1 ? ths[0] : null, thresholds: ths, prices: ps.map((p) => p.price_american), observation_ids: ps.map((p) => p.id), note: PP_UNLABELLED_NOTE }; }),
  };
}
function ppMarketEntry(p, stat, books, alternates) {
  const market = `player_${stat}`;
  const bv = Object.fromEntries(Object.entries(books).map(([b, xs]) => [b, bookView(xs)]));
  let main = null;
  for (const b of ["DraftKings", "Kalshi", "FanDuel"]) {
    const ml = bv[b]?.main_line;
    if (ml) { main = { threshold: ml.line, book: b, side_prices: { over: ml.over, under: ml.under } }; break; }
  }
  const sel = main ? selFor(p.id, market, main.book, main.threshold, "over") ?? selFor(p.id, market, main.book, main.threshold, "under") : null;
  const entry = {
    market, stat, label: PP_STAT_NAME[stat], short: PP_STAT_SHORT[stat], main_line: main,
    books: Object.fromEntries(Object.entries(bv).map(([b, x]) => [b, { provider_label: PP_PROVIDER_LABEL[PP_PROVIDER_OF[b]] ?? b, main_line: x.main_line, n_lines: x.n_lines, observed_at: x.observed_at, unlabelled_pairs: x.unlabelled_pairs }])),
    selection_id: sel?.id ?? null, model: ppModel(sel),
  };
  if (alternates) {
    entry.ladder = Object.entries(bv).flatMap(([b, x]) => x.lines.map((ln) => {
      const s = selFor(p.id, market, b, ln.line, "over") ?? selFor(p.id, market, b, ln.line, "under");
      return { line: ln.line, threshold: ln.threshold, comparator: ln.comparator, over: ln.over, under: ln.under, observation_ids: ln.observation_ids, book: b, selection_id: s?.id ?? null, model: ppModel(s) };
    })).sort((a, b) => a.line - b.line || a.book.localeCompare(b.book));
  }
  return entry;
}
function parlayMarkets(gameId, category) {
  const g = PP_GAME(gameId);
  const cat = PP_CATS.find((c) => c[0] === category);
  if (!cat) return { __status: 422, ...err("invalid_request", `FIXTURE: category must be one of ${PP_CATS.map((c) => c[0]).join(", ")}`) };
  const obs = CURRENT.filter((o) => o.game_id === gameId && o.player_id != null);
  const grouped = new Map();
  for (const o of obs) {
    const k = `${o.player_id}|${o.stat}`;
    const books = grouped.get(k) ?? {};
    (books[o.book] ??= []).push(o);
    grouped.set(k, books);
  }
  const sels = TODAY_SELECTIONS.filter((s) => s.game_id === gameId);
  const counts = Object.fromEntries(PP_CATS.map((c) => [c[0], 0]));
  for (const k of grouped.keys()) { const st = k.split("|")[1]; for (const [cid, , stats] of PP_CATS) if (stats.includes(st)) counts[cid]++; }
  counts.game = sels.filter((s) => !s.market.startsWith("player_")).length;
  const players = new Map();
  for (const [k, books] of grouped) {
    const [pid, st] = k.split("|");
    if (!cat[2].includes(st)) continue;
    const p = PP_PLAYERS.find((x) => x.id === Number(pid));
    if (!p) continue;
    const row = players.get(p.id) ?? { player_id: p.id, name: p.name, team_abbr: p.team, headshot_url: HEAD[p.id] ?? null, lineup_status: { status: ppLineup(p.game, p.team), role: p.role }, injury_status: p.injury, markets: [] };
    row.markets.push(ppMarketEntry(p, st, books, category === "alternates"));
    players.set(p.id, row);
  }
  const order = Object.keys(PP_STAT_NAME);
  const plist = [...players.values()].sort((a, b) => (a.team_abbr ?? "").localeCompare(b.team_abbr ?? "") || b.markets.length - a.markets.length || a.name.localeCompare(b.name));
  for (const r of plist) r.markets.sort((a, b) => order.indexOf(a.stat) - order.indexOf(b.stat));
  const game_markets = category === "game" ? sels.filter((s) => !s.market.startsWith("player_")).sort((a, b) => a.market.localeCompare(b.market) || a.side.localeCompare(b.side)).map((s) => ({ market: s.market, side: s.side, line: s.line, price_american: s.price_american, book: selBook(s), label: s.market_label, selection_id: s.id, model: ppModel(s) })) : null;
  return {
    game_id: gameId, label: g.label, status: liveRow(g).status, tipoff_utc: g.tipoff_utc, category,
    categories: PP_CATS.map(([id, label]) => ({ id, label, available: counts[id] > 0, count: counts[id] })),
    players: plist, game_markets, edition_id: 3,
    notes: [PP_NOT_REALTIME, "FIXTURE: model numbers are the latest edition's estimates for that exact line; a market without one shows none.", "FIXTURE: DraftKings milestones (N+) are one-sided; there is no under price for them."],
  };
}
function parlaySlate(date) {
  const games = (GAMES[date] ?? []).map((g) => {
    const lr = liveRow(g);
    const n = (book) => new Set(CURRENT.filter((o) => o.game_id === g.id && o.book === book && o.status === "open").map((o) => o.provider_market_id)).size;
    const team = (t, side) => ({ team_id: t.id, abbr: t.abbr, name: t.name, logo_url: t.logo_url, score: lr[side].score });
    return { game_id: g.id, label: g.label, tipoff_utc: g.tipoff_utc, status: lr.status, home: team(g.home, "home"), away: team(g.away, "away"), lineup_status: { home: g.lineup.home.status, away: g.lineup.away.status }, providers: { Kalshi: date === TODAY ? n("Kalshi") : 0, DraftKings: date === TODAY ? n("DraftKings") : 0, FanDuel: null, Fanatics: null }, observed_at: lr.status === "scheduled" ? null : lr.observed_at };
  });
  return { date, games, providers: PP_PROVIDERS, edition: date === TODAY ? { id: 3, key: `FIXTURE-${TODAY}-update-v1`, kind: "update" } : null, notes: [PP_NOT_REALTIME, "FIXTURE: provider counts are listed markets currently open in our latest observation."] };
}
function ppResearch(pid, stat) {
  const p = PP_PLAYERS.find((x) => x.id === pid);
  if (!p) return null;
  const logs = LOGS.get(pid) ?? [];
  const val = (g) => statOf(g, stat);
  const win = (rows, label) => (rows.length ? { window: label, mean: +(rows.reduce((a, g) => a + val(g), 0) / rows.length).toFixed(2), n: rows.length, min: Math.min(...rows.map(val)), max: Math.max(...rows.map(val)) } : { window: label, mean: null, n: 0 });
  const g = PP_GAME(p.game);
  const sels = TODAY_SELECTIONS.filter((s) => s.subject_id === pid && s.market === `player_${stat}`).map((s) => ({ selection_id: s.id, side: s.side, line: s.line, book: selBook(s), price_american: s.price_american, ...(ppModel(s) ?? { prob: null }) }));
  const m10 = logs.length ? avg(logs.slice(0, 10), "min") : null;
  const sel = ppSelection(pid, stat);
  const usageRows = logs.slice(0, 10).filter((x) => x.usage != null);
  return {
    player: { player_id: pid, name: p.name, team_abbr: p.team, headshot_url: HEAD[pid] ?? null, position: PLAYERS.find((x) => x.id === pid)?.position ?? null },
    stat, label: PP_STAT_NAME[stat],
    averages: [win(logs.slice(0, 5), "L5"), win(logs.slice(0, 10), "L10"), win(logs.slice(0, 20), "L20"), win(logs, "season")],
    definition: "FIXTURE: windows count the player's most recent appearances (games with recorded minutes). Games the player missed are listed separately and are never counted as zero production.",
    missed_games: pid === 9021 ? { n_listed: 2, recent: [{ date: shift(TODAY, -6), game_id: "FIX-MISS-1", team_id: 1, opp_team_id: 3, reason: "FIXTURE: knee soreness" }, { date: shift(TODAY, -12), game_id: "FIX-MISS-2", team_id: 1, opp_team_id: 5, reason: "Did not appear (reason not published by the source)" }] } : { n_listed: 0, recent: [] },
    game_log: logs.slice(0, 20).map((x) => ({ game_id: x.game_id, date: x.date, opp_abbr: x.opp_abbr, is_home: x.is_home, min: x.min, value: val(x), starter: x.starter ?? null })),
    next_game: g ? { game_id: g.id, date: g.date, tipoff_utc: g.tipoff_utc } : null,
    minutes: m10 == null ? null : { proj_min: +(m10 * 0.98).toFixed(1), classification: "FIXTURE rotation", tier: "30–34.9", l5: avg(logs.slice(0, 5), "min"), l10: m10, model: { name: "FIXTURE-minutes-blend", version: "1.0.0", status: "candidate" }, uncertainty: "FIXTURE: the minutes model has not passed its gate." },
    usage: usageRows.length ? { l10_mean: +(usageRows.reduce((a, x) => a + x.usage, 0) / usageRows.length * 100).toFixed(1), n: usageRows.length } : null,
    usage_note: usageRows.length ? null : "FIXTURE: no usage rate is held for this player's recent games.",
    availability: p.injury ? { status: p.injury, detail: p.detail ?? null, source: "FIXTURE-injury-feed", source_published_at: iso(200), ingested_at: iso(190) } : null,
    lineup: { status: ppLineup(p.game, p.team), role: p.role, verified_at: iso(60), note: ppLineup(p.game, p.team) === "confirmed" ? null : "Projected lineups are not official." },
    model: sel && sel.projection != null ? { projection: sel.projection, p10: +(sel.projection * 0.7).toFixed(1), p50: sel.projection, p90: +(sel.projection * 1.3).toFixed(1), interval: "80% predictive interval (10th to 90th percentile)", edition_key: `FIXTURE-${TODAY}-update-v1`, created_at: iso(45), model: { name: MODEL.name, version: MODEL.version, status: MODEL.status }, note: "FIXTURE: this model family is a candidate (did not pass the promotion gate): research only, cannot qualify." } : null,
    selections: sels,
    market_history: OBS.filter((o) => o.player_id === pid && o.stat === stat).sort((a, b) => b.id - a.id).slice(0, 200),
    notes: ["FIXTURE: descriptive history only. An observed historical frequency is not the probability of the same result in the next game.", PP_NOT_REALTIME],
  };
}
function ppCompare(gameId, pid, stat) {
  const gameMarket = ["spread", "total", "moneyline"].includes(stat);
  const rows = OBS.filter((o) => o.game_id === gameId && (gameMarket ? o.market === stat && o.player_id == null : o.player_id === pid && o.stat === stat)).sort((a, b) => a.id - b.id);
  const books = ["Kalshi", "DraftKings", "FanDuel", "Fanatics"].map((book) => {
    const prov = PP_PROVIDERS.find((x) => x.name.startsWith(book));
    const xs = rows.filter((o) => o.book === book);
    const cur = latestObs(xs).filter((o) => o.status === "open").sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || a.side.localeCompare(b.side));
    const missing = [];
    if (!prov.connected) missing.push(prov.note);
    else if (!xs.length) missing.push(`No ${book} observation stored for this market.`);
    if (cur.some((o) => o.side === "unlabelled")) missing.push("Some lines carry no side label; they are not shown as over or under.");
    return { book, provider_label: prov.name, connected: prov.connected, latest: cur, observed_at: xs.length ? xs[xs.length - 1].observed_at : null, history: xs.slice(-60), threshold_changes: xs.filter((o) => o.change === "threshold").slice(-50), rules_text: [...new Set(xs.map((o) => o.rules_text).filter(Boolean))].slice(0, 3), availability: prov.connected ? "connected" : "not connected", missing };
  });
  return { game_id: gameId, player_id: pid, stat, books, combined_quote: null, combined_quote_label: "UNAVAILABLE", notes: [PP_NOT_REALTIME, "FIXTURE: each book's prices are shown separately; no combined or averaged price is computed."] };
}
function ppResolve(o) {
  if (o.side === "unlabelled") return [null, "This line carries no side label from the source; it cannot be evaluated as over or under."];
  if (o.stat == null || o.player_id == null) return [null, "Only player-statistic observations can be matched to an evaluated selection here; use selection_id for game markets."];
  const side = { yes: "over", no: "under" }[o.side] ?? o.side;
  const x = selFor(o.player_id, `player_${o.stat}`, o.book, o.line, side);
  return x ? [x, null] : [null, "No evaluated selection in the latest edition matches this observation; no model probability is computed on the fly."];
}
function ppEvaluate(body) {
  const legsIn = Array.isArray(body.legs) ? body.legs : [];
  if (legsIn.length < 1 || legsIn.length > 6) return { __status: 422, ...err("invalid_request", "FIXTURE: a slip has 1 to 6 legs.") };
  const legs = [], sels = [], reasons = [];
  for (let i = 0; i < legsIn.length; i++) {
    const leg = legsIn[i];
    const n = i + 1;
    if ((leg.selection_id == null) === (leg.market_observation_id == null)) return { __status: 422, ...err("invalid_request", "FIXTURE: each leg needs exactly one of selection_id or market_observation_id") };
    let x = null, why = null;
    if (leg.selection_id != null) {
      x = SEL_BY_ID.get(Number(leg.selection_id));
      if (!x) return { __status: 404, ...err("not_found", `Leg ${n}: selection not found.`) };
    } else {
      const o = OBS_BY_ID.get(Number(leg.market_observation_id));
      if (!o) return { __status: 404, ...err("not_found", `Leg ${n}: market observation not found.`) };
      [x, why] = ppResolve(o);
    }
    const info = { leg: n, input: leg.selection_id != null ? { selection_id: Number(leg.selection_id) } : { market_observation_id: Number(leg.market_observation_id) }, resolved: Boolean(x), reason: why };
    if (x) {
      const status = PROD_MODELS.has(x.model?.name) ? "production" : (x.model?.status ?? null);
      Object.assign(info, { selection_id: x.id, label: x.market_label, game_id: x.game_id, game_label: x.game_label, market: x.market, subject_id: x.subject_id, subject_name: x.subject_name, side: x.side, line: x.line, book: selBook(x), price_american: x.price_american, prob: x.prob, prob_low: x.prob_low, prob_high: x.prob_high, classification: x.classification, model_status: status, superseded: false });
      if (x.prob == null) reasons.push(`Leg ${n} has no model probability.`);
      else if (status !== "production") reasons.push(`Leg ${n}'s model is not a validated production model.`);
      sels.push(x);
    } else reasons.push(`Leg ${n}: ${why}`);
    legs.push(info);
  }
  if (new Set(sels.map((x) => x.id)).size !== sels.length) return { __status: 422, ...err("invalid_request", "FIXTURE: the same selection appears twice.") };
  let ev = null;
  if (sels.length) {
    ev = sels.length === 1 ? { ...combo("FIX-EVAL-1", "Single", sels), warnings: [], reliable: ["standard", "high_confidence"].includes(sels[0].classification) } : evaluate(sels.map((x) => x.id));
    if (!ev.reliable) reasons.push("The dependency model does not apply reliably to these legs (see warnings).");
  }
  const dep = { same_game: [], same_team: [], same_player: [] };
  for (const [key, fn] of [["same_game", (x) => x.game_id], ["same_team", (x) => x.team_abbr], ["same_player", (x) => (x.subject_type === "player" ? x.subject_id : null)]]) {
    const groups = new Map();
    for (const x of sels) { const k = fn(x); if (k != null) groups.set(k, [...(groups.get(k) ?? []), x.id]); }
    dep[key] = [...groups].filter(([, ids]) => ids.length > 1).map(([k, ids]) => ({ key: String(k), selection_ids: ids }));
  }
  const ok = reasons.length === 0 && ev && sels.length === legsIn.length;
  return {
    n_legs: legsIn.length, legs, all_resolved: sels.length === legsIn.length, joint_available: Boolean(ok),
    joint_prob: ok ? ev.joint_prob : null, joint_low: ok ? ev.joint_low : null, joint_high: ok ? ev.joint_high : null, independent_prob: ok ? ev.independent_prob : null,
    joint_unavailable_reasons: reasons, structure: ev?.structure ?? null, correlation: ev?.correlation ?? null, classification: ev?.classification ?? "insufficient_evidence",
    warnings: ev?.warnings ?? [], shared_dependencies: dep, combined_quote: null, combined_quote_label: "UNAVAILABLE",
    combined_quote_note: "No verified combined price exists for this slip; leg prices are not multiplied into one.",
    notes: ["FIXTURE: joint probability comes from the simulation engine with estimated dependence, only when every leg has a validated model probability. It is a model estimate, not an observed hit rate.", "Paper research only. Saving a slip does not create a paper ticket."],
  };
}
let slipId = 800;
const SLIPS = [];
// ---------- scanners ----------
const SCANNERS = [
  ["master_leg", 1, "Master leg scanner", "FIXTURE: every evaluated player market of the edition."],
  ["top_one", 2, "Top One", "FIXTURE: at most one qualified record per game, else the reason for abstaining."],
  ["top_two", 3, "Top Two", "FIXTURE: at most two per game; the second only if the dependency check passes."],
  ["market_coverage", 4, "Market coverage", "FIXTURE: new and removed markets, line and price changes from the observations."],
  ["availability", 5, "Availability", "FIXTURE: flags records touched by availability changes."],
  ["validation", 6, "Validation", "FIXTURE: re-checks other scanners' records; can only demote."],
];
const QUALIFIED_P = (s) => ["standard", "high_confidence"].includes(s.classification) && !s.invalidated;
let recId = 0;
const selDetail = (x) => ({ label: x.market_label, game_label: x.game_label, market: x.market, side: x.side, line: x.line, book: selBook(x), price_american: x.price_american, subject_id: x.subject_id, subject_name: x.subject_name, prob: x.prob, prob_low: x.prob_low, prob_high: x.prob_high, breakeven: x.breakeven, projection: x.projection, classification: x.classification, evidence_score: x.evidence_score, edition_id: 3, main_line: true, origin: "provider" });
const rec = (scanner, o) => ({ id: ++recId, run_id: SCANNERS.findIndex((s) => s[0] === scanner) + 70, scanner, game_id: o.game_id, selection_id: o.selection_id ?? null, market_observation_id: o.market_observation_id ?? null, kind: o.kind, status: o.status, rank: o.rank ?? null, reason: o.reason, detail: o.detail ?? {}, created_at: iso(44) });
const playerSels = (gid) => TODAY_SELECTIONS.filter((s) => s.game_id === gid && s.market.startsWith("player_"));
function abstainReason(g) {
  const ps = playerSels(g.id);
  if (!ps.length) return "FIXTURE: the latest edition evaluated no player market for this game (no usable player quotes).";
  const q = ps.filter(QUALIFIED_P);
  return `FIXTURE: ${ps.length} player markets evaluated: ${q.length} qualified. None is eligible for top picks; abstaining is a valid outcome.`;
}
const SCAN = {};
function buildScans() {
  recId = 0;
  SCAN.master_leg = GAMES_TODAY.flatMap((g) => {
    const ps = playerSels(g.id);
    if (!ps.length) return [rec("master_leg", { game_id: g.id, kind: "abstention", status: "abstained", reason: abstainReason(g) })];
    return [rec("master_leg", { game_id: g.id, kind: "summary", status: "evaluated", reason: `FIXTURE: ${ps.length} player markets evaluated in this game.` }), ...ps.map((s, i) => rec("master_leg", { game_id: g.id, selection_id: s.id, kind: "record", status: s.prob == null ? "missing_data" : s.classification.slice(0, 16), rank: i + 1, reason: s.prob == null ? "FIXTURE: no verified quote and no projection." : QUALIFIED_P(s) ? `FIXTURE: qualified (${s.classification}); evidence ${s.evidence_score}.` : (s.rejection_reasons[0] ?? `FIXTURE: classified ${s.classification}.`), detail: selDetail(s) }))];
  });
  const top = (id, n) => GAMES_TODAY.flatMap((g) => {
    const q = playerSels(g.id).filter(QUALIFIED_P);
    if (!q.length) return [rec(id, { game_id: g.id, kind: "abstention", status: "abstained", reason: abstainReason(g) })];
    const out = [rec(id, { game_id: g.id, selection_id: q[0].id, kind: "record", status: "included", rank: 1, reason: `${n === 2 ? "Top Two, first record" : "Top One"}. FIXTURE: ${q[0].market_label}: ${q[0].classification}, main line, model ${(q[0].prob * 100).toFixed(1)}%.`, detail: { ...selDetail(q[0]), candidates: q.length } })];
    if (n === 2) out.push(q[1] ? rec(id, { game_id: g.id, selection_id: q[1].id, kind: "record", status: "included", rank: 2, reason: "FIXTURE: second record; dependency check passed.", detail: selDetail(q[1]) }) : rec(id, { game_id: g.id, kind: "abstention", status: "abstained", rank: 2, reason: "FIXTURE: second slot left empty: no other eligible record in this game.", detail: { checked: [] } }));
    return out;
  });
  SCAN.top_one = top("top_one", 1);
  SCAN.top_two = top("top_two", 2);
  const a = OBS.find((o) => o.player_id === 9001 && o.stat === "pts" && o.change === "threshold" && o.side === "over");
  SCAN.market_coverage = [
    ...GAMES_TODAY.filter((g) => CURRENT.some((o) => o.game_id === g.id)).map((g) => rec("market_coverage", { game_id: g.id, kind: "summary", status: "observed", reason: `FIXTURE: ${new Set(CURRENT.filter((o) => o.game_id === g.id).map((o) => o.provider_market_id)).size} markets listed across Kalshi and DraftKings.` })),
    rec("market_coverage", { game_id: "FIX-G1", market_observation_id: a.id, kind: "record", status: "observed", reason: "FIXTURE: DraftKings points line for FIXTURE Player A moved from 25.5 to 24.5.", detail: { provider: "espn_dk", from: 25.5, to: 24.5, side: "over", label: "FIXTURE Player A points line moved" } }),
    rec("market_coverage", { game_id: "FIX-G2", kind: "abstention", status: "abstained", reason: "FIXTURE: Kalshi lists no contracts for BOS @ NYK; FanDuel and Fanatics are not connected." }),
  ];
  SCAN.availability = [];
  SCAN.validation = [];
}
buildScans();
const scannerRun = (id, date) => {
  if (date !== TODAY) return null;
  const r = SCAN[id] ?? [];
  if (!r.length && id !== "availability") return null;
  return { id: 70 + SCANNERS.findIndex((s) => s[0] === id), at: iso(id === "market_coverage" ? 8 : 44), date: TODAY, trigger: "edition", games: GAMES_TODAY.length, markets: id === "market_coverage" ? new Set(CURRENT.map((o) => o.provider_market_id)).size : TODAY_SELECTIONS.filter((s) => s.market.startsWith("player_")).length, qualified: r.filter((x) => x.kind === "record" && ["included", "standard", "high_confidence"].includes(x.status)).length, rejected: r.filter((x) => x.status === "rejected").length, missing_data: r.filter((x) => x.status === "missing_data").length, duration_ms: 180 + id.length * 37 };
};
function parlayRoute(method, path, q, body, role) {
  const date = q.get("date") || TODAY;
  if (method === "GET") {
    if (path === "/parlay/slate") return parlaySlate(date);
    const gm = path.match(/^\/parlay\/games\/([^/]+)\/markets$/);
    if (gm) {
      const id = decodeURIComponent(gm[1]);
      if (!PP_GAME(id)) {
        const g = allGames().find((x) => x.id === id);
        if (!g) return { __status: 404, ...err("not_found", "Game not found.") };
        return { game_id: id, label: g.label, status: g.status, tipoff_utc: g.tipoff_utc, category: q.get("category") || "popular", categories: PP_CATS.map(([cid, label]) => ({ id: cid, label, available: false, count: 0 })), players: [], game_markets: q.get("category") === "game" ? [] : null, edition_id: null, notes: [PP_NOT_REALTIME] };
      }
      return parlayMarkets(id, q.get("category") || "popular");
    }
    const pm = path.match(/^\/parlay\/players\/(\d+)\/research$/);
    if (pm) return ppResearch(Number(pm[1]), q.get("stat") || "pts") ?? { __status: 404, ...err("not_found", "Player not found.") };
    if (path === "/parlay/compare") {
      if (!allGames().some((g) => g.id === q.get("game_id"))) return { __status: 404, ...err("not_found", "Game not found.") };
      if (!q.get("stat")) return { __status: 422, ...err("invalid_request", "stat is required.") };
      return ppCompare(q.get("game_id"), q.get("player_id") ? Number(q.get("player_id")) : null, q.get("stat"));
    }
    if (path === "/parlay/slips") { const items = role === "owner" ? SLIPS : []; return { items, total: items.length, note: "FIXTURE: saved slips are research notes. To paper-test one, create a paper ticket from its selections." }; }
    if (path === "/scanners") return { items: SCANNERS.map(([id, number, name, description]) => ({ id, number, name, description, last_run: scannerRun(id, TODAY), runs_7d: id === "validation" ? 0 : 14 })), notes: ["FIXTURE: scanners read stored research only and never call a provider."] };
    const sm = path.match(/^\/scanners\/([a-z_]+)\/results$/);
    if (sm) {
      if (!SCANNERS.some(([id]) => id === sm[1])) return { __status: 404, ...err("not_found", "Scanner not found.") };
      const run = scannerRun(sm[1], date);
      if (!run) return { scanner: sm[1], date, run: null, records: [], total: 0, notes: ["This scanner has not run for this date."] };
      const records = (SCAN[sm[1]] ?? []).map((r) => (["top_one", "top_two"].includes(sm[1]) && r.kind === "record" ? { ...r, validation: null, effective_status: r.status } : r));
      return { scanner: sm[1], date, run, records, total: records.length, notes: ["FIXTURE: scanners read stored research only; probabilities are the edition's model estimates, not observed hit rates."] };
    }
  }
  if (method === "POST") {
    if (path === "/parlay/slip/evaluate") return ppEvaluate(body);
    if (path === "/parlay/slips") {
      if (role !== "owner") return OWNER_ONLY();
      const name = String(body.name ?? "").trim();
      if (!name || name.length > 120 || !Array.isArray(body.legs) || !body.legs.length || body.legs.length > 6) return { __status: 422, ...err("invalid_request", "FIXTURE: a name (1–120 characters) and 1 to 6 legs are required.") };
      const snap = ppEvaluate(body);
      if (snap.__status) return snap;
      const s = { id: ++slipId, name, legs: body.legs.map((l) => (l.selection_id != null ? { selection_id: Number(l.selection_id) } : { market_observation_id: Number(l.market_observation_id) })), snapshot: snap, created_at: new Date().toISOString() };
      SLIPS.unshift(s);
      return s;
    }
    const dm = path.match(/^\/parlay\/slips\/(\d+)\/delete$/);
    if (dm) {
      if (role !== "owner") return OWNER_ONLY();
      const i = SLIPS.findIndex((s) => s.id === Number(dm[1]));
      if (i < 0) return { __status: 404, ...err("not_found", "Slip not found.") };
      SLIPS.splice(i, 1);
      return { id: Number(dm[1]), deleted: true };
    }
    if (path === "/parlay/odds-api/refresh-all") {
      if (role !== "owner") return OWNER_ONLY();
      return { available: false, reason: "FIXTURE: The Odds API is not configured (no key).", games: [] };
    }
    const om = path.match(/^\/parlay\/games\/([^/]+)\/odds-api\/refresh$/);
    if (om) {
      if (role !== "owner") return OWNER_ONLY();
      return { available: false, reason: "The Odds API is not configured (no key)." };
    }
  }
  return undefined;
}


// ---------- Owner process check and the owner's own slip record (FIXTURE) ----------
// Shapes follow the process-check contract (POST /process/check, /owner-slips, risk policy 1.5 slip_tiers).
// Every number is FIXTURE: counts past the line come from the FIXTURE game logs above, probabilities only from the
// FIXTURE Selection rows, and defence ranks, margins, records and order-book sizes are synthetic constants below.
// No sentence uses outcome wording before settlement; only the FIXTURE settlement rows carry results.
const PC = { extra: false };
const badSlipReady = (q) => q.get("slip_ready") != null && !["3", "6"].includes(q.get("slip_ready")) ? { __status: 422, ...err("invalid_request", "slip_ready must be 3 (3-4 leg slips: 80%+) or 6 (6-leg slips: 90%+).") } : null;
const asExtra = (id, o) => { const x = sel(o); x.id = id; x.key = `FIXTURE-${o.game_id}-${o.market}-${id}`; return x; };
// Served only after POST /__mock/process {"extra":true}: three FIXTURE picks that reach the slip floors, so the
// Slip-ready filter and the tier marks can be exercised without changing the counts other sections assert.
const PC_EXTRA = [
  asExtra(9901, { ...G3, market: "player_reb", market_label: "FIXTURE Player E Over 9.5 REB", subject_id: 9005, subject_name: "FIXTURE Player E", team_abbr: "DEN", side: "over", line: 9.5, price_american: -320, book: "FIXTUREBOOK", projection: 12.6, prob: 0.912, breakeven: 0.762, sample_size: 64, evidence_score: 86, classification: "high_confidence", rank: 2 }),
  asExtra(9902, { ...G1, market: "player_ast", market_label: "FIXTURE Player A Over 6.5 AST", subject_id: 9001, subject_name: "FIXTURE Player A", team_abbr: "DET", side: "over", line: 6.5, price_american: -260, book: "FIXTUREBOOK", projection: 8.7, prob: 0.834, breakeven: 0.722, sample_size: 58, evidence_score: 81, classification: "standard", rank: 3 }),
  asExtra(9903, { ...G1, market: "player_reb", market_label: "FIXTURE Player B Over 5.5 REB", subject_id: 9002, subject_name: "FIXTURE Player B", team_abbr: "ORL", side: "over", line: 5.5, price_american: -210, book: "FIXTUREBOOK", projection: 8.0, prob: 0.786, breakeven: 0.677, sample_size: 31, evidence_score: 82, classification: "standard", rank: 4 }),
];
for (const x of PC_EXTRA) SEL_BY_ID.set(x.id, x);
const todaySels = () => (PC.extra ? [...TODAY_SELECTIONS, ...PC_EXTRA] : TODAY_SELECTIONS);

// Thin legs (1+ steals, 1+ threes): DraftKings milestones held only for the process check, never on the board.
const pcObs = (id, o) => { const row = { id, provider: "espn_dk", provider_label: PP_PROVIDER_LABEL.espn_dk, book: "DraftKings", provider_market_id: `FIX-DKM-${o.player_id}-${o.stat}-1`, game_id: o.game_id, player_id: o.player_id, team_id: null, opponent_team_id: null, market: `player_${o.stat}`, stat: o.stat, contract: "milestone", side: "over", threshold: 1, comparator: "gte", line: 0.5, price_american: o.price, price_decimal: +dec(o.price).toFixed(3), price_format: "american", status: "open", rules_text: null, original_description: `FIXTURE: 1+ ${PP_STAT_NAME[o.stat].toLowerCase()}`, source_updated_at: iso(25), observed_at: iso(22), change: "new", interpretation: "normalized", interpretation_note: null }; OBS_BY_ID.set(id, row); return row; };
pcObs(49001, { game_id: "FIX-G1", player_id: 9001, stat: "stl", price: -340 });
pcObs(49002, { game_id: "FIX-G3", player_id: 9024, stat: "fg3m", price: -300 });

const PC_DEF_RANK = { ORL: 4, BOS: 3, NYK: 8, DEN: 18, DET: 22, LAL: 25 };
const PC_MARGIN = { "FIX-G1": { ORL: 3.0, DET: -3.0 }, "FIX-G2": { NYK: 11.5, BOS: -11.5 }, "FIX-G3": { DEN: 6.0, LAL: -6.0 } };
const PC_LAST5 = { DET: "2–3", ORL: "4–1", BOS: "1–4", NYK: "3–2", LAL: "1–4", DEN: "4–1" };
const PC_VENUE = { DET: "road 5–6", ORL: "home 8–3", BOS: "road 6–5", NYK: "home 7–4", LAL: "road 4–7", DEN: "home 9–2" };
const PC_SCORING = new Set(["pts", "ast", "pa", "pra"]);
const pct0 = (v) => `${Math.round(v * 100)}%`;
const fmtET = (s) => new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(new Date(s)) + " ET";
const PCC = (step, name, status, detail, data) => ({ step, name, status, detail, data: data ?? null });

function pcResolve(ref, n) {
  if (ref.selection_id != null) {
    const x = SEL_BY_ID.get(Number(ref.selection_id));
    if (!x) return { __status: 404, ...err("not_found", `Leg ${n}: selection not found.`) };
    const stat = x.market.startsWith("player_") ? x.market.slice(7) : null;
    return { sel: x, player_id: stat ? x.subject_id : null, team: x.team_abbr, stat, market: x.market, side: x.side, line: x.line, book: selBook(x) ?? "Book not recorded", game_id: x.game_id, label: `${x.market_label} (${selBook(x) ?? "book not recorded"})` };
  }
  const o = OBS_BY_ID.get(Number(ref.market_observation_id));
  if (!o) return { __status: 404, ...err("not_found", `Leg ${n}: market observation not found.`) };
  const side = { yes: "over", no: "under" }[o.side] ?? o.side;
  const p = PP_PLAYERS.find((x) => x.id === o.player_id);
  const [x] = ppResolve(o);
  return { sel: x, player_id: o.player_id, team: p?.team ?? null, stat: o.stat, market: o.market, side, line: o.line, book: o.book, game_id: o.game_id, label: `${p?.name ?? "Player"} ${side === "over" ? "Over" : "Under"} ${o.line} ${PP_STAT_SHORT[o.stat] ?? o.stat} (${o.book})` };
}

function pcFloor(prob, size, sel) {
  if (prob == null) return PCC(9, "Price floor", "not_available", "No model probability for this exact line in the latest edition, so the floor cannot be checked.", { slip_size: size });
  if (size === 3 || size === 4) {
    const backed = sel.prob_low != null && sel.breakeven != null && sel.prob_low >= sel.breakeven + 0.05 && (sel.evidence_score ?? 0) >= 80 && (sel.sample_size ?? 0) >= 20;
    if (prob >= 0.8) return PCC(9, "Price floor", "pass", `Model estimate ${pct0(prob)} is at or above the 80% floor for a ${size}-leg slip.`, { prob, floor: 0.8, slip_size: size });
    if (prob >= 0.78 && backed) return PCC(9, "Price floor", "pass", `Model estimate ${pct0(prob)} is in the 78–79% band and clearly backed (interval low, evidence and sample), allowed for a ${size}-leg slip.`, { prob, floor: 0.8, slip_size: size, backed: true });
    return PCC(9, "Price floor", "fail", `Model estimate ${pct0(prob)} is below the 80% floor for a ${size}-leg slip.`, { prob, floor: 0.8, slip_size: size, backed });
  }
  if (size >= 6) return PCC(9, "Price floor", prob >= 0.9 ? "pass" : "fail", `Model estimate ${pct0(prob)} is ${prob >= 0.9 ? "at or above" : "below"} the 90% floor for a ${size}-leg slip.`, { prob, floor: 0.9, slip_size: size });
  return PCC(9, "Price floor", "info", `No floor is set for a ${size}-leg slip; the model estimate is ${pct0(prob)}.`, { prob, slip_size: size });
}

function pcPropLeg(r, size) {
  const checks = [];
  const g = PP_GAME(r.game_id);
  const prob = r.sel?.prob ?? null;
  if (!r.stat) {
    const na = (step, name) => PCC(step, name, "not_available", "This step is for player legs; this leg is a game line.");
    checks.push(na(2, "Last 20 games"), na(3, "Home and away split"), na(4, "Season average and league rank"), na(5, "Opponent defence"), na(6, "Minutes projection"), na(7, "Blowout risk"), na(8, "Team momentum"));
  } else {
    const logs = LOGS.get(r.player_id) ?? [];
    const val = (x) => statOf(x, r.stat);
    const past = (x) => (r.side === "under" ? val(x) < r.line : val(x) > r.line);
    const l20 = logs.slice(0, 20);
    const mean = (xs) => (xs.length ? +(xs.reduce((a, x) => a + val(x), 0) / xs.length).toFixed(1) : null);
    if (l20.length < 5) checks.push(PCC(2, "Last 20 games", "not_available", `Only ${l20.length} appearances are stored; at least 5 are needed.`, { n_l20: l20.length }));
    else {
      const c = l20.filter(past).length, rate = c / l20.length, lt = mean(logs), l20a = mean(l20);
      checks.push(PCC(2, "Last 20 games", rate >= 0.55 ? "pass" : "flag", `Past the line in ${c} of ${l20.length} appearances (${pct0(rate)}). Last-20 average ${l20a} against a long-term average of ${lt}; a hot stretch is read toward the long-term figure.`, { n_l20: l20.length, cleared_l20: c, rate_l20: +rate.toFixed(3), l20_avg: l20a, long_term_avg: lt }));
    }
    const home = g ? g.home.abbr === r.team : null;
    const at = logs.filter((x) => x.is_home === home).slice(0, 20);
    if (home === null || at.length < 5) checks.push(PCC(3, "Home and away split", "not_available", `Fewer than 5 appearances at this venue type are stored (n = ${at.length}).`, { venue_n: at.length }));
    else {
      const vr = at.filter(past).length / at.length, or = l20.filter(past).length / Math.max(1, l20.length);
      checks.push(PCC(3, "Home and away split", vr <= or - 0.1 ? "flag" : "pass", `${home ? "At home" : "On the road"}: past the line in ${pct0(vr)} of ${at.length} appearances, against ${pct0(or)} overall.${vr <= or - 0.1 ? " The venue split is weaker than overall form." : ""}`, { venue: home ? "home" : "away", venue_n: at.length, venue_rate: +vr.toFixed(3), venue_avg: mean(at), overall_rate: +or.toFixed(3) }));
    }
    const pool = PP_PLAYERS.filter((p) => (LOGS.get(p.id) ?? []).length >= 10).map((p) => ({ id: p.id, v: (LOGS.get(p.id) ?? []).reduce((a, x) => a + statOf(x, r.stat), 0) / (LOGS.get(p.id) ?? [1]).length })).sort((a, b) => b.v - a.v);
    const rank = pool.findIndex((p) => p.id === r.player_id) + 1, sa = mean(logs);
    const leader = rank > 0 && rank <= 5 && r.side === "under";
    if (sa == null) checks.push(PCC(4, "Season average and league rank", "not_available", "No appearances are stored for this player, so there is no season average or rank."));
    else checks.push(PCC(4, "Season average and league rank", leader ? "flag" : "pass", `Season average ${sa}, rank ${rank || "—"} of ${pool.length} FIXTURE players with 10 or more games.${leader ? " League leader, under leg: do not fade a leader on a soft recent stretch." : ""}`, { season_avg: sa, league_rank: rank || null, rank_pool: pool.length }));
    const opp = g ? (g.home.abbr === r.team ? g.away.abbr : g.home.abbr) : null;
    const dr = opp ? PC_DEF_RANK[opp] : null;
    const tough = dr != null && dr <= 10 && PC_SCORING.has(r.stat) && r.side === "over";
    checks.push(dr == null ? PCC(5, "Opponent defence", "not_available", "No defensive measure is held for the opponent.") : PCC(5, "Opponent defence", tough ? "flag" : "pass", `${opp} rank ${dr} of 30 by team defensive rating (allowed per game to the position group is not held).${tough ? " A scoring or assists over against a top-10 defence is riskier." : ""}`, { measure: "team defensive rating rank", opp_rank: dr }));
    const m10 = avg(logs.slice(0, 10), "min");
    if (m10 == null) checks.push(PCC(6, "Minutes projection", "not_available", "No recent minutes are stored."));
    else { const pm = +(m10 * 0.98).toFixed(1), lo = +(pm - 4).toFixed(1), hi = +(pm + 4).toFixed(1); checks.push(PCC(6, "Minutes projection", lo < 20 ? "flag" : "info", `Projected ${pm} minutes, band ${lo}–${hi}.${lo < 20 ? " The low end of the band is under 20 minutes." : ""}`, { proj_min: pm, band_low: lo, band_high: hi })); }
    const mg = PC_MARGIN[r.game_id]?.[r.team] ?? null;
    const blow = mg != null && mg <= -10 && r.side === "over" && sa != null && r.line >= sa;
    checks.push(mg == null ? PCC(7, "Blowout risk", "not_available", "No projected margin is stored for this game.") : PCC(7, "Blowout risk", blow ? "flag" : "pass", `Team model margin for ${r.team}: ${mg > 0 ? "+" : ""}${mg}.${blow ? " A high-threshold over on a team projected to trail by 10 or more." : ""}`, { proj_margin: mg }));
    checks.push(PCC(8, "Team momentum", "info", `${r.team} last 10: 6–4 in all games, 4–2 in games where its top three by minutes all played. Only the second record counts as momentum.`, { record_all: "6–4", record_full_strength: "4–2" }));
  }
  checks.push(pcFloor(prob, size, r.sel ?? {}));
  if (r.book === "Kalshi") checks.push(PCC(11, "Order book and fees", "flag", "Best ask 62¢ with 40 contracts; spread 4¢. A thin book: size down or pass. Fee not computed.", { best_ask: "62¢", best_ask_size: 40, spread: "4¢", fee: "not computed" }));
  else checks.push(PCC(11, "Order book and fees", "info", `No order book (sportsbook): ${r.book} publishes a price, not a depth of offers.`));
  const thin = r.side === "over" && r.line != null && r.line < 1 && (r.stat === "stl" || r.stat === "fg3m");
  checks.push(PCC(13, "Thin legs", thin ? "fail" : "pass", thin ? `Thin leg: 1+ ${r.stat === "stl" ? "steals" : "threes"}. Your process skips it; it is never a top pick (risk policy 1.5).` : "Not a 1+ steals or 1+ threes leg."));
  checks.push(PCC(14, "News", "info", `X and beat-reporter feeds are not connected; latest injury report at ${fmtET(iso(200))}.`, { injury_report_at: fmtET(iso(200)) }));
  if (r.stat) {
    const p = PP_PLAYERS.find((x) => x.id === r.player_id);
    const lu = ppLineup(r.game_id, r.team);
    const ok = lu === "confirmed" && !p?.injury;
    checks.push(PCC(15, "Timing", ok ? "pass" : "flag", `Lineup ${lu === "confirmed" ? "confirmed" : lu === "projected" ? "projected, not official" : "not known"}; injury status ${p?.injury ?? "none reported"}.${ok ? "" : " Wait for confirmation."}`, { lineup: lu, injury: p?.injury ?? null }));
  } else checks.push(PCC(15, "Timing", "info", "Game line: check both teams' injury reports before tip-off."));
  return checks;
}

function pcMoneylineLeg(r) {
  const g = PP_GAME(r.game_id);
  if (r.market !== "moneyline" || !g) return [PCC(2, "Moneylines only", "fail", "This leg is not a moneyline; a moneyline slip holds moneylines only.")];
  const team = r.side === "home" ? g.home.abbr : g.away.abbr, opp = r.side === "home" ? g.away.abbr : g.home.abbr;
  const w = (a) => Number(PC_LAST5[a].split("–")[0]);
  const prob = r.sel?.prob ?? null;
  const momentum = w(team) === w(opp) ? null : w(team) > w(opp) ? team : opp;
  const close = prob != null && Math.abs(prob - 0.5) < 0.08;
  const inj = [...(g.injuries.home ?? []), ...(g.injuries.away ?? [])].filter((i) => ["Out", "Doubtful", "Questionable"].includes(i.status));
  return [
    PCC(3, "Pregame streaks", "info", `Last 5: ${team} ${PC_LAST5[team]}, ${opp} ${PC_LAST5[opp]}.`, { [`${team} last 5`]: PC_LAST5[team], [`${opp} last 5`]: PC_LAST5[opp] }),
    PCC(4, "Clear mismatch", Math.abs(w(team) - w(opp)) >= 3 ? "pass" : "flag", Math.abs(w(team) - w(opp)) >= 3 ? "A clear form gap between the two teams." : "No clear mismatch between a hot team and a cold team."),
    PCC(5, "Both hot or a coin-flip game", close || (w(team) >= 4 && w(opp) >= 4) ? "flag" : "pass", close ? `The model has this game close (${pct0(prob)}); it could go either way.` : "Not a both-hot game and not a coin flip by the model."),
    (() => {
      const modelSide = prob == null ? null : prob >= 0.5 ? team : opp;
      const split = momentum && modelSide && momentum !== modelSide;
      return PCC(6, "Model against momentum", "info", split ? `Momentum favours ${momentum}; the model leans ${modelSide} (${team} ${pct0(prob)}). Owner override available: the model number is shown unchanged beside your choice.` : `Momentum and the model side agree, or one of them is level or missing; model estimate for ${team} ${prob == null ? "not available" : pct0(prob)}.`, { prob, model_side: modelSide, momentum_side: momentum });
    })(),
    PCC(7, "Venue records", "info", `${g.home.abbr} ${PC_VENUE[g.home.abbr]}; ${g.away.abbr} ${PC_VENUE[g.away.abbr]}.`),
    PCC(8, "Key players in", inj.length ? "flag" : "pass", inj.length ? `On the injury report: ${inj.map((i) => `${i.player_name ?? i.name} (${i.status})`).join(", ")}.` : "No key player on the injury report."),
    PCC(12, "Order book", "info", `No order book (sportsbook): ${r.book} publishes a price, not a depth of offers.`),
  ];
}

function processCheck(body) {
  const kind = body.kind === "moneyline" ? "moneyline" : body.kind === "props" ? "props" : null;
  if (!kind) return { __status: 422, ...err("invalid_request", "FIXTURE: kind must be props or moneyline.") };
  const refs = Array.isArray(body.legs) ? body.legs : [];
  if (refs.length < 1 || refs.length > 12) return { __status: 422, ...err("invalid_request", "FIXTURE: a process check takes 1 to 12 legs.") };
  const size = Number.isInteger(body.slip_size) && body.slip_size > 0 ? body.slip_size : refs.length;
  const rs = [];
  for (let i = 0; i < refs.length; i++) {
    if ((refs[i].selection_id == null) === (refs[i].market_observation_id == null)) return { __status: 422, ...err("invalid_request", "FIXTURE: each leg needs exactly one of selection_id or market_observation_id") };
    const r = pcResolve(refs[i], i + 1);
    if (r.__status) return r;
    rs.push(r);
  }
  const legs = rs.map((r, i) => ({
    leg_id: i + 1, label: r.label, player_id: r.player_id ?? null, game_id: r.game_id,
    selection_id: refs[i].selection_id != null ? Number(refs[i].selection_id) : (r.sel?.id ?? null), market_observation_id: refs[i].market_observation_id != null ? Number(refs[i].market_observation_id) : null,
    market: r.market, side: r.side, line: r.line ?? null, book: r.book, game_label: PP_GAME(r.game_id)?.label ?? null,
    model: r.sel && r.sel.prob != null ? { prob: r.sel.prob, prob_low: r.sel.prob_low, prob_high: r.sel.prob_high, classification: r.sel.classification } : null,
    model_note: r.sel && r.sel.prob != null ? null : "No stored model probability for this exact line.",
    checks: kind === "moneyline" ? pcMoneylineLeg(r) : pcPropLeg(r, size),
  }));
  const slip = [];
  const byGame = new Map();
  rs.forEach((r, i) => byGame.set(r.game_id, [...(byGame.get(r.game_id) ?? []), i + 1]));
  const shared = [...byGame].filter(([, ls]) => ls.length > 1);
  const others = (Array.isArray(body.other_owner_slip_ids) ? body.other_owner_slip_ids : []).map((id) => OWNER_SLIPS.find((s) => s.id === Number(id))).filter(Boolean);
  if (kind === "props") {
    slip.push(PCC(12, "Leg count", refs.length <= 8 ? "pass" : "fail", refs.length <= 8 ? `${refs.length} legs; no 9-leg or longer slips.` : `${refs.length} legs; your process stops at 8.`, { legs: refs.length }));
    slip.push(PCC(12, "One leg per game", shared.length ? "flag" : "pass", shared.length ? shared.map(([gid, ls]) => `Legs ${ls.join(" and ")} share ${PP_GAME(gid)?.label ?? gid}; same-game legs move together unless clearly independent.`).join(" ") : "Every leg is from a different game.", { same_game: shared.length }));
    const pids = rs.map((r) => r.player_id).filter((x) => x != null);
    const dup = [...new Set(pids.filter((p, i) => pids.indexOf(p) !== i))];
    slip.push(PCC(12, "One player per slip", dup.length ? "fail" : "pass", dup.length ? `${dup.map((p) => PP_PLAYERS.find((x) => x.id === p)?.name ?? p).join(", ")} appears on more than one leg.` : "No player appears twice."));
    if (!others.length) slip.push(PCC(12, "Player not on two slips", "not_available", "No other slips were given to compare.", {}));
    else {
      const ov = [...new Set(others.flatMap((s) => s.legs.map((l) => l.player_id)).filter((p) => p != null && pids.includes(p)))];
      slip.push(PCC(12, "Player not on two slips", ov.length ? "flag" : "pass", ov.length ? `${ov.map((p) => PP_PLAYERS.find((x) => x.id === p)?.name ?? p).join(", ")} is already on another of your unsettled slips (#${others.map((s) => s.id).join(", #")}).` : `No player overlaps with your ${others.length} unsettled ${others.length === 1 ? "slip" : "slips"}.`, { overlap: ov.length }));
    }
  } else {
    const notMl = rs.map((r, i) => (r.market === "moneyline" ? null : i + 1)).filter(Boolean);
    slip.push(PCC(2, "Moneylines only", notMl.length ? "fail" : "pass", notMl.length ? `Legs ${notMl.join(", ")} are not moneylines.` : "Every leg is a moneyline."));
    slip.push(PCC(13, "Leg count", refs.length <= 8 ? "pass" : "fail", `${refs.length} ${refs.length === 1 ? "leg" : "legs"} (8 or fewer).`, { legs: refs.length }));
    const games = new Set(rs.map((r) => r.game_id));
    const twice = others.filter((o) => o.legs.some((l) => games.has(l.game_id)));
    slip.push(others.length ? PCC(13, "Game not on two slips", twice.length ? "flag" : "pass", twice.length ? `A game on this slip is already on your unsettled slip #${twice.map((o) => o.id).join(", #")}.` : "No game overlaps with your other unsettled slips.", {}) : PCC(13, "Game not on two slips", "not_available", "No other slips were given to compare.", {}));
    slip.push(PCC(14, "Live and halftime moneylines", "not_supported", "Not supported: GIZER gives no in-game probabilities and no live guidance."));
  }
  const all = [...legs.flatMap((l) => l.checks), ...slip];
  for (const c of slip) c.data ??= {};
  const summary = Object.fromEntries(["pass", "flag", "fail", "not_available", "not_supported", "info"].map((s) => [s, all.filter((c) => c.status === s).length]));
  return { kind, slip_size: size, legs, slip_checks: slip, summary, policy: "gizer-risk-1.5", generated_at: new Date().toISOString(), injury_report_at: iso(200), thresholds: { l20_window: 20, venue_min_n: 5, venue_gap: 0.1, leader_rank: 5, top_defence_rank: 10, low_minutes: 20, blowout_margin: 10, max_legs: 8, stake_pct: [0.01, 0.03], summary_batch: 20 }, notes: ["FIXTURE: a process check reads stored research only and changes no probability. Flags and fails are notes; nothing is blocked."] };
}

// The owner's slips: append-only FIXTURE rows; results only on settled slips.
let ownerSlipId = 8;
const osLeg = (label, player_id, game_id, market, side, line, price_paid, book = "DraftKings") => ({ label, player_id, game_id, market, side, line, price_paid, book });
const OWNER_SLIPS = [
  { id: 8, created_at: iso(90), kind: "props", book: "DraftKings", stake: 15, bankroll: 1000, price: 410, notes: "FIXTURE seed: tonight, not settled.", legs: [osLeg("FIXTURE Player A Over 24.5 PTS", 9001, "FIX-G1", "player_pts", "over", 24.5, -115), osLeg("FIXTURE Player E Under 27.5 PTS", 9005, "FIX-G3", "player_pts", "under", 27.5, -108), osLeg("FIXTURE Player C Over 6.5 AST", 9003, "FIX-G2", "player_ast", "over", 6.5, -118)], result: null, takeaways: [] },
  { id: 7, created_at: iso(60 * 24 * 2), kind: "props", book: "DraftKings", stake: 20, bankroll: 1000, price: 596, notes: null, legs: [osLeg("FIXTURE Player J Over 19.5 PTS", 9010, "FIX-Y1", "player_pts", "over", 19.5, -120), osLeg("FIXTURE Player B Over 7.5 REB", 9002, "FIX-Y2", "player_reb", "over", 7.5, -110), osLeg("FIXTURE Player A Over 7.5 AST", 9001, "FIX-Y3", "player_ast", "over", 7.5, -125)], result: { settled_at: iso(60 * 24 * 2 - 300), legs: [{ result: "win", actual: 24, minutes: 34 }, { result: "loss", actual: 6, minutes: 29 }, { result: "win", actual: 9, minutes: 36 }] }, takeaways: [] },
  { id: 6, created_at: iso(60 * 24 * 4), kind: "props", book: "Kalshi", stake: 25, bankroll: 1000, price: 260, notes: "FIXTURE seed note.", legs: [osLeg("FIXTURE Player E Over 11.5 REB", 9005, "FIX-Y4", "player_reb", "over", 11.5, -150, "Kalshi"), osLeg("FIXTURE Player C Over 15.5 PTS", 9003, "FIX-Y5", "player_pts", "over", 15.5, -130, "Kalshi")], result: { settled_at: iso(60 * 24 * 4 - 280), legs: [{ result: "win", actual: 13, minutes: 35 }, { result: "win", actual: 19, minutes: 31 }] }, takeaways: [{ text: "FIXTURE takeaway: both legs had the minutes; keep checking the band low.", created_at: iso(60 * 24 * 4 - 200) }] },
  { id: 5, created_at: iso(60 * 24 * 6), kind: "moneyline", book: "DraftKings", stake: 10, bankroll: 1000, price: 180, notes: null, legs: [osLeg("ORL moneyline", null, "FIX-Y6", "moneyline", "home", null, -150), osLeg("DEN moneyline", null, "FIX-Y7", "moneyline", "home", null, -170)], result: { settled_at: iso(60 * 24 * 6 - 260), legs: [{ result: "win", actual: 7, minutes: null }, { result: "loss", actual: -4, minutes: null }] }, takeaways: [] },
];
const osDict = (s) => {
  const tk = s.takeaways[s.takeaways.length - 1] ?? null;
  const agg = (rs) => (rs.includes("loss") ? "loss" : rs.every((r) => r === "void") ? "void" : rs.every((r) => r === "push" || r === "void") ? "push" : "win");
  return { id: s.id, created_at: s.created_at, kind: s.kind, book: s.book, stake: s.stake, bankroll: s.bankroll, price: s.price, game_date: s.created_at.slice(0, 10), legs: s.legs.map((l) => ({ team_id: null, game_date: s.created_at.slice(0, 10), ...l })), notes: s.notes, result: s.result ? agg(s.result.legs.map((l) => l.result)) : "open", settled_at: s.result?.settled_at ?? null, leg_results: s.result ? s.result.legs.map((r, i) => ({ label: s.legs[i]?.label ?? null, note: null, ...r })) : [], takeaway: tk?.text ?? null, takeaway_at: tk?.created_at ?? null, label: "Your record, not a GIZER pick" };
};
function ownerSummary() {
  const done = OWNER_SLIPS.map(osDict).filter((x) => ["win", "loss", "push", "void"].includes(x.result)).sort((a, b) => a.id - b.id);
  const size = 20;
  const batch = (i, rows, complete) => {
    const res = rows.map((x) => x.result), legs = rows.flatMap((x) => x.leg_results.map((l) => l.result));
    const w = res.filter((r) => r === "win").length, l = res.filter((r) => r === "loss").length, lw = legs.filter((r) => r === "win").length, ll = legs.filter((r) => r === "loss").length;
    return { batch: i, complete, slips: rows.length, from: rows[0].created_at, to: rows[rows.length - 1].created_at, wins: w, losses: l, pushes: res.filter((r) => r === "push").length, voids: res.filter((r) => r === "void").length, slip_hit_rate: w + l ? +(w / (w + l)).toFixed(4) : null, legs: legs.length, leg_wins: lw, leg_losses: ll, leg_pushes: legs.filter((r) => r === "push").length, leg_voids: legs.filter((r) => r === "void").length, leg_hit_rate: lw + ll ? +(lw / (lw + ll)).toFixed(4) : null, by_kind: {} };
  };
  const full = [];
  for (let i = 0; i + size <= done.length; i += size) full.push(done.slice(i, i + size));
  const rest = done.slice(full.length * size);
  const enough = done.length >= size;
  return { batch_size: size, logged: OWNER_SLIPS.length, settled: done.length, open: OWNER_SLIPS.length - done.length, enough, message: enough ? null : `Not enough slips yet: ${done.length} of ${size} settled. Judge the process in batches of ${size}+.`, batches: full.map((rows, i) => batch(i + 1, rows, true)), current: rest.length ? batch(full.length + 1, rest, false) : null, notes: ["FIXTURE: your own record of slips placed elsewhere; never part of model performance statistics."] };
}
function processRoute(method, path, q, body, role) {
  if (path === "/__mock/process") { if (method === "POST" && body.extra !== undefined) PC.extra = Boolean(body.extra); return { extra: PC.extra }; }
  if (method === "POST" && path === "/process/check") return processCheck(body);
  if (!path.startsWith("/owner-slips")) return undefined;
  // reads: any signed-in user sees only their own slips (the fixture viewer has none); writes: owner only
  if (method === "GET" && path === "/owner-slips") { const all = role === "owner" ? OWNER_SLIPS.map(osDict) : []; const off = Number(q?.get?.("offset") ?? 0) || 0, lim = Number(q?.get?.("limit") ?? 50) || 50; const items = all.slice(off, off + lim); return { items, total: all.length, notes: ["FIXTURE: your own record of slips placed elsewhere, not GIZER picks."] }; }
  if (method === "GET" && path === "/owner-slips/summary") return role === "owner" ? ownerSummary() : { batch_size: 20, logged: 0, settled: 0, open: 0, enough: false, message: "Not enough slips yet: 0 of 20 settled. Judge the process in batches of 20+.", batches: [], current: null, notes: [] };
  if (role !== "owner") return OWNER_ONLY();
  if (method === "POST" && path === "/owner-slips") {
    const legs = Array.isArray(body.legs) ? body.legs : [];
    if (!["props", "moneyline"].includes(body.kind) || !String(body.book ?? "").trim() || legs.length < 1 || legs.length > 12) return { __status: 422, ...err("invalid_request", "FIXTURE: kind, book and 1 to 12 legs are required.") };
    const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
    const s = { id: ++ownerSlipId, created_at: new Date().toISOString(), kind: body.kind, book: String(body.book).slice(0, 60), stake: n(body.stake), bankroll: n(body.bankroll), price: n(body.price), notes: body.notes ? String(body.notes).slice(0, 500) : null, legs: legs.map((l) => ({ label: String(l.label ?? "").slice(0, 160), player_id: n(l.player_id), game_id: l.game_id ?? null, market: l.market ?? null, side: l.side ?? null, line: n(l.line), price_paid: n(l.price_paid), book: l.book ?? null })), result: null, takeaways: [] };
    OWNER_SLIPS.unshift(s);
    return osDict(s);
  }
  const tm = method === "POST" ? path.match(/^\/owner-slips\/(\d+)\/takeaway$/) : null;
  if (tm) {
    const s = OWNER_SLIPS.find((x) => x.id === Number(tm[1]));
    if (!s) return { __status: 404, ...err("not_found", "Slip not found.") };
    const text = String(body.text ?? "").trim();
    if (!text || text.length > 4000) return { __status: 422, ...err("invalid_request", "FIXTURE: a takeaway of 1 to 1000 characters is required.") };
    const row = { text, created_at: new Date().toISOString() };
    s.takeaways.push(row);
    return { slip_id: s.id, takeaway_id: s.takeaways.length, takeaway: text, takeaway_at: row.created_at };
  }
  return undefined;
}

function route(method, path, q, body) {
  const date = q.get("date") || TODAY;
  if (path === "/__mock/large") { if (method === "POST") LARGE = Boolean(body.on); return { large: LARGE }; }
  if (LARGE && date === TODAY) { const r = largeRoute(method, path, q); if (r !== undefined) return r; }
  if (method === "GET") {
    if (path === "/command-center") return commandCenter(date);
    if (path === "/games") return { date, games: GAMES[date] ?? [] };
    {
      const m = path.match(/^\/games\/([^/]+)\/(player-props|lineups|lineup-history)$/);
      if (m) {
        const g = allGames().find((x) => x.id === decodeURIComponent(m[1]));
        if (!g) return { __status: 404, ...err("not_found", "FIXTURE: game not found.") };
        if (m[2] === "player-props") return playerProps(q, g.id);
        if (m[2] === "lineups") return { game_id: g.id, ...gameLineups(g) };
        return { items: g.id === "FIX-G2" ? [] : [{ at: iso(60), team_abbr: g.away.abbr, status: "projected", change: "FIXTURE: projection created from the last confirmed five.", source: "FIXTURE projection" }, { at: iso(20), team_abbr: g.home.abbr, status: g.lineup.home.status, change: "FIXTURE: FIXTURE Player F removed after the injury report.", source: "FIXTURE injury feed" }] };
      }
      const pm = path.match(/^\/players\/(\d+)\/(averages|game-logs|threshold|splits|minutes)$/);
      if (pm) {
        const id = pm[1];
        if (!PLAYERS.some((p) => String(p.id) === id)) return { __status: 404, ...err("not_found", "FIXTURE: player not found.") };
        if (pm[2] === "minutes") { const pl = PLAYERS.find((p) => String(p.id) === id); return { profile: GAME_OF[pl.team_abbr] ? minutesRow(pl) : null, ...MIN_META }; }
        if (pm[2] === "averages") return averages(id);
        if (pm[2] === "threshold") return threshold(id, q);
        if (pm[2] === "splits") return splits(id);
        const rows = filterLogs(id, { venue: q.get("venue"), role: q.get("role"), opponent: q.get("opponent") });
        return { ...page(rows, q), missed: rows.length ? [{ date: shift(TODAY, -8), opp_abbr: "MIA", reason: "FIXTURE: injury (ankle)" }, { date: shift(TODAY, -22), opp_abbr: "CHI", reason: "FIXTURE: rest" }] : [], source: "FIXTURE box scores" };
      }
    }
    if (path === "/kalshi/markets") return kalshiMarkets(q);
    if (path === "/kalshi/summary") { const { items, ...rest } = kalshiMarkets(new URLSearchParams({ date })); return rest; }
    if (path.startsWith("/kalshi/markets/")) return kalshiDetail(decodeURIComponent(path.slice(16))) ?? { __status: 404, ...err("not_found", "FIXTURE: Kalshi market not found.") };
    if (path === "/minutes") return minutesList(q);
    if (path === "/injuries/changes") {
      const items = date === TODAY ? INJURY_CHANGES.filter((c) => q.get("material") !== "true" || c.material) : [];
      return { date, items, notes: ["FIXTURE note: a change is material when it moves a player across the available / unavailable boundary or changes a projected starter.", "FIXTURE note: records to reassess are research records that referenced the player or game before the change."] };
    }
    if (path === "/player-props") return playerProps(q);
    if (path === "/player-props/manual") return { items: date === TODAY ? MANUAL : [] };
    if (path === "/lineups") return { date, games: (GAMES[date] ?? []).map((g) => ({ game: { id: g.id, label: g.label, tipoff_utc: g.tipoff_utc, status: g.status, home: g.home, away: g.away }, ...gameLineups(g) })) };
    if (path === "/data-health/providers") return { items: PROVIDERS };
    if (path === "/performance/strategies") return STRATEGIES;
    if (path.startsWith("/games/")) return gameDetail(decodeURIComponent(path.slice(7))) ?? { __status: 404, ...err("not_found", "FIXTURE: game not found.") };
    if ((path === "/picks/by-stat" || path === "/selections") && badSlipReady(q)) return badSlipReady(q);
    if (path === "/picks/by-stat") { const eds = EDITIONS[date] ?? []; return statBoards(date === TODAY ? todaySels() : (SELECTIONS[date] ?? []), eds[eds.length - 1] ?? null, date, q); }
    if (path === "/selections") {
      const eds = EDITIONS[date] ?? [];
      return { edition: eds[eds.length - 1] ?? null, ...selectionsPage(date === TODAY ? todaySels() : (SELECTIONS[date] ?? []), q) };
    }
    if (path === "/combos") {
      const category = q.get("category") || "double";
      const eds = EDITIONS[date] ?? [];
      const isToday = date === TODAY;
      return { edition: eds[eds.length - 1] ?? null, category, counts: isToday ? comboCounts() : Object.fromEntries(Object.keys(COMBOS).map((k) => [k, 0])), items: isToday ? (COMBOS[category] ?? []) : [] };
    }
    if (path === "/editions") {
      const eds = EDITIONS[date] ?? [];
      return { items: eds.map((e, i) => ({ ...e, counts: editionCounts(date === TODAY ? 6 + i * 2 : 2), changes: i === 0 ? [] : [{ type: "line_move", text: `FIXTURE: FIXTURE ORL +2.5 moved from +${(3.5 - i * 0.5).toFixed(1)}.` }, { type: "added", text: "FIXTURE: 2 selections added after the injury refresh." }] })) };
    }
    if (path.startsWith("/editions/")) {
      const id = Number(path.slice(10));
      const entry = Object.entries(EDITIONS).flatMap(([d, list]) => list.map((e) => [d, e])).find(([, e]) => e.id === id);
      if (!entry) return { __status: 404, ...err("not_found", "FIXTURE: edition not found.") };
      const [d, e] = entry;
      const all = SELECTIONS[d] ?? [];
      // earlier editions carry fewer selections and slightly different numbers so the diff view has content
      const sels = id === 1 ? all.slice(0, 6).map((s) => (s.id === S.g1a.id ? { ...s, line: 3.5, prob: 0.601, classification: "watchlist" } : s)) : id === 2 ? all.slice(0, 8) : all;
      const combos = d !== TODAY ? [] : id === 1 ? [C.s1] : id === 2 ? [C.d1, C.s1, { ...C.d3, classification: "standard", invalidated: false, invalidation_reason: null }] : Object.values(C);
      return {
        ...e, game_date: d,
        summary: {
          slate: { n_games: (GAMES[d] ?? []).length },
          narrative: ["FIXTURE narrative: synthetic slate summary paragraph one.", "FIXTURE narrative: no selection reached the high-confidence tier."],
          limitations: ["FIXTURE: starting lineups are not available.", "FIXTURE: all text here is synthetic."],
          unresolved: ["FIXTURE: availability of FIXTURE Player G."],
          rejected: sels.filter((s) => s.rejection_reasons.length).map((s) => ({ label: s.market_label, reasons: s.rejection_reasons })),
          counts: { ...editionCounts(sels.length), not_qualified_total: sels.filter((x) => !isQual(x) && x.classification !== "watchlist").length },
        },
        changes: id === 1 || id === 90 ? [] : [{ type: "line_move", text: "FIXTURE: FIXTURE ORL +2.5 moved." }],
        content_sha256: `${String(id).padStart(4, "f")}a9c1e77b05d2f64833ce1b0d9a4e6f7c81b2d3e4f5a6b7c8d9e0f1a2b3c4`.slice(0, 64),
        selections: sels.filter((x) => isQual(x) || x.classification === "watchlist"), selection_counts: classCounts(sels), combos,
      };
    }
    if (path === "/paper/tickets") {
      let items = tickets;
      if (q.get("status") === "open") items = items.filter((t) => !t.settlement);
      if (q.get("status") === "settled") items = items.filter((t) => t.settlement);
      if (q.get("engine")) items = items.filter((t) => t.engine === q.get("engine"));
      return page(items, q);
    }
    if (path === "/results") {
      const engine = q.get("engine");
      const settled = tickets.filter((t) => t.settlement && (!engine || t.engine === engine));
      const emptyFilter = engine && ["QUAD", "FIVE", "SIX"].includes(engine);
      return {
        summary: emptyFilter ? zeroSummary() : engine ? BY_ENGINE.find((e) => e.engine === engine) : SUMMARY,
        by_engine: BY_ENGINE.map((e) => (engine && e.engine !== engine ? { engine: e.engine, ...zeroSummary() } : e)),
        by_structure: emptyFilter ? BY_STRUCTURE.map((s) => ({ structure: s.structure, ...zeroSummary() })) : BY_STRUCTURE,
        calibration: emptyFilter ? [] : CALIBRATION,
        equity_curve: emptyFilter ? [] : EQUITY,
        selection_outcomes: { n: emptyFilter ? 0 : 96, note: "FIXTURE: individual selection outcomes are tracked separately from tickets." },
        ...page(settled, q),
        disclaimer: "FIXTURE disclaimer: results are simulated in virtual units from paper tickets. Small samples carry wide intervals and past results do not predict future outcomes.",
      };
    }
    if (path === "/exposure") return exposure(date);
    if (path === "/players") {
      const needle = (q.get("q") ?? "").toLowerCase();
      return page(PLAYERS.filter((p) => (!needle || p.name.toLowerCase().includes(needle)) && (!q.get("team") || p.team_abbr === q.get("team"))), q);
    }
    if (path.startsWith("/players/")) return playerDetail(path.slice(9)) ?? { __status: 404, ...err("not_found", "FIXTURE: player not found.") };
    if (path === "/teams") return { items: TEAMS };
    if (path.startsWith("/teams/")) return teamDetail(path.slice(7)) ?? { __status: 404, ...err("not_found", "FIXTURE: team not found.") };
    if (path === "/injuries") return { as_of: iso(190), source: "FIXTURE-injury-feed", items: GAMES_TODAY.flatMap((g) => [...g.injuries.away, ...g.injuries.home]), changes: commandCenter(TODAY).injury_changes };
    if (path === "/models") return { items: MODELS };
    if (path === "/backtests") return { items: BACKTESTS };
    if (path === "/research-lab") return { findings: FINDINGS, experiments: BACKTESTS, correlation: { pairs: [{ a: "FIXTURE player_pts", b: "FIXTURE team total", rho: 0.312, n: 4120 }, { a: "FIXTURE player_ast", b: "FIXTURE pace", rho: 0.071, n: 3980 }], notes: ["FIXTURE note: synthetic correlation estimates."] } };
    if (path === "/agents") return { items: AGENTS };
    if (path === "/data-health") return DATA_HEALTH;
    if (path === "/operations") return operations;
    if (path === "/settings") return { timezone: "America/New_York", paper_unit: 1, risk_policy: { max_legs: 6, min_sample_size: 30, min_edge: 0.02, max_open_tickets_per_slate: 10, real_money_execution: false }, providers_configured: { "FIXTURE-stats": true, "FIXTURE-quotes": true, "FIXTURE-lineups": false }, llm_enabled: false, env: "fixture" };
  }
  if (method === "POST") {
    if (path === "/builder/evaluate") {
      const out = evaluate(Array.isArray(body.selection_ids) ? body.selection_ids : []);
      return out ?? { __status: 422, ...err("invalid", "FIXTURE: at least two known selection_ids are required.") };
    }
    if (path === "/paper/tickets") { const r = saveTicket(body); return { __status: r.status, ...r.body }; }
    if (path === "/player-props/manual") return createManual(body);
    {
      const m = path.match(/^\/player-props\/manual\/(\d+)\/withdraw$/);
      if (m) {
        const e = MANUAL.find((x) => x.id === Number(m[1]));
        if (!e) return { __status: 404, ...err("not_found", "FIXTURE: manual entry not found.") };
        e.withdrawn = true;
        return { ok: true };
      }
    }
    if (path === "/operations/pause") { operations.paused = Boolean(body.paused); return { paused: operations.paused }; }
    if (path === "/auth/logout") return { ok: true };
  }
  return { __status: 404, ...err("not_found", `FIXTURE: no route for ${method} ${path}`) };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (!url.pathname.startsWith("/api/v1")) return send(res, 404, err("not_found", "FIXTURE: unknown path."));
  const path = url.pathname.slice("/api/v1".length) || "/";
  const method = req.method ?? "GET";
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let body = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { return send(res, 400, err("bad_json", "FIXTURE: invalid JSON.")); }

    if (path === "/health") return send(res, 200, { status: "ok" });
    if (path === "/health/ready") return send(res, 200, { status: "degraded", checks: { database: true, worker: true, scheduler: false } });
    if (path === "/auth/login" && method === "POST") {
      const who = body.password === PASSWORD ? (body.email === USER.email ? USER : body.email === VIEWER.email ? VIEWER : null) : null;
      if (who) return send(res, 200, { user: who, csrf: CSRF }, { "Set-Cookie": `gizer_session=${who.role === "owner" ? "fixture-session" : "fixture-viewer"}; HttpOnly; Path=/; SameSite=Lax` });
      return send(res, 401, err("unauthenticated", "FIXTURE: invalid credentials."));
    }
    const cookie = req.headers.cookie ?? "";
    const role = /(?:^|;\s*)gizer_session=fixture-session(?:;|$)/.test(cookie) ? "owner" : /(?:^|;\s*)gizer_session=fixture-viewer(?:;|$)/.test(cookie) ? "viewer" : null;
    if (!role) return send(res, 401, err("unauthenticated", "FIXTURE: session cookie missing."));
    if (method !== "GET" && method !== "POST") return send(res, 405, err("method_not_allowed", "FIXTURE: the API only allows GET and POST."));
    if (method === "POST" && req.headers["x-csrf-token"] !== CSRF) return send(res, 403, err("csrf", "FIXTURE: missing or invalid X-CSRF-Token."));
    if (path === "/auth/me") return send(res, 200, { user: role === "owner" ? USER : VIEWER, csrf: CSRF });
    if (path === "/auth/logout") return send(res, 200, { ok: true }, { "Set-Cookie": "gizer_session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax" });

    const sm = method === "POST" ? path.match(/^\/jarvis\/conversations\/(\d+)\/messages$/) : null;
    if (sm) {
      if (role !== "owner") return send(res, 403, err("forbidden", "FIXTURE: this area is available to the owner account only."));
      const conv = CONVS.find((c) => String(c.id) === sm[1]);
      if (!conv) return send(res, 404, err("not_found", "FIXTURE: conversation not found."));
      const imgs = Array.isArray(body.images) ? body.images : [];
      if (imgs.length > 3) return send(res, 422, err("invalid", "FIXTURE: at most 3 images can be attached to one message."));
      if (imgs.some((im) => String(im.data ?? "").length > 2_100_000)) return send(res, 422, err("invalid", "FIXTURE: an attached image is larger than the 1.5 MB limit."));
      if (String(body.text ?? "").includes("trigger-422")) return send(res, 422, err("invalid", "FIXTURE: the message body exceeds the allowed size."));
      if (!String(body.text ?? "").trim() && imgs.length === 0) return send(res, 422, err("invalid", "FIXTURE: text is required when no image is attached."));
      return jarvisStream(res, conv, body);
    }
    const st = method === "GET" ? path.match(/^\/live\/games\/([^/]+)\/stream$/) : null;
    if (st) { const g = liveGame(decodeURIComponent(st[1])); if (!g) return send(res, 404, err("not_found", "FIXTURE: game not found.")); return liveStream(res, g); }
    if (method === "GET" && path.startsWith("/cortex/")) { const cr = cortexRoute(path, url.searchParams, role); if (cr !== undefined) { const code = cr.__status ?? 200; delete cr.__status; return send(res, code, cr); } }
    if (path.startsWith("/live/") || path === "/__mock/live") { const lr = liveRoute(method, path, url.searchParams, body, role); if (lr !== undefined) { const code = lr.__status ?? 200; delete lr.__status; return send(res, code, lr); } }
    const im = method === "GET" ? path.match(/^\/jarvis\/messages\/(\d+)\/images\/(\d+)$/) : null;
    if (im) {
      const img = role === "owner" ? IMAGE_STORE.get(im[1])?.[Number(im[2])] : null;
      if (!img) return send(res, 404, err("not_found", "FIXTURE: image not found."));
      res.writeHead(200, { "Content-Type": img.type, "Cache-Control": "private, max-age=3600", "Content-Length": img.bytes.length });
      return res.end(img.bytes);
    }
    if (path.startsWith("/jarvis/") || path.startsWith("/admin/ai-budget") || path === "/__mock/jarvis" || path.startsWith("/settings/providers/")) {
      const jr = jarvisRoute(method, path, url.searchParams, body, role);
      if (jr !== undefined) { const st = jr.__status ?? 200; delete jr.__status; return send(res, st, jr); }
    }

    if (path === "/process/check" || path.startsWith("/owner-slips") || path === "/__mock/process") {
      const pc = processRoute(method, path, url.searchParams, body, role);
      if (pc !== undefined) { const st = pc.__status ?? 200; delete pc.__status; return send(res, st, pc); }
    }
    if (path.startsWith("/parlay/") || path === "/scanners" || path.startsWith("/scanners/")) {
      const pr = parlayRoute(method, path, url.searchParams, body, role);
      if (pr !== undefined) { const st = pr.__status ?? 200; delete pr.__status; return send(res, st, pr); }
    }
    const out = route(method, path, url.searchParams, body);
    const status = out.__status ?? 200;
    delete out.__status;
    send(res, status, out);
  });
});

server.listen(PORT, () => {
  console.log(`[mock-api] FIXTURE API listening on http://localhost:${PORT}/api/v1 (today=${TODAY})`);
});
