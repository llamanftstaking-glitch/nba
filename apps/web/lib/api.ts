import type {
  InjuryChangesResponse,
  KalshiMarketDetail,
  KalshiMarketsResponse,
  KalshiSummaryResponse,
  MinutesResponse,
  PlayerMinutesResponse,
  AveragesResponse,
  GameLineups,
  GameLogsResponse,
  LineupHistory,
  LineupsResponse,
  ManualEntry,
  ManualEntryBody,
  PlayerPropsResponse,
  ProviderInfo,
  SplitsResponse,
  StrategiesResponse,
  Threshold,
  AgentItem,
  AuthResponse,
  BacktestItem,
  BuilderEvaluation,
  CombosResponse,
  CommandCenter,
  DataHealth,
  EditionDetail,
  EditionListItem,
  Exposure,
  GameCard,
  GameDetail,
  InjuriesResponse,
  ModelItem,
  Operations,
  PlayerDetail,
  PlayerListItem,
  ReadyResponse,
  ResearchLab,
  ResultsResponse,
  SelectionsResponse,
  StatBoardsResponse,
  SettingsResponse,
  OddsKeyStatus,
  TeamDetail,
  TeamListItem,
  Ticket,
  OddsApiRefresh,
  OddsApiRefreshAll,
  ParlayCompare,
  ParlayMarketsResponse,
  ParlayPlayerResearch,
  ParlaySlate,
  SavedSlip,
  ScannerItem,
  ScannerResults,
  SlipEvaluation,
  SlipLegRef,
  OwnerSlip,
  OwnerSlipBody,
  OwnerSlipSummary,
  ProcessCheckBody,
  ProcessCheckResponse,
} from "./types";

const BASE = "/api/v1";

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

// The CSRF token lives in memory only. It is re-fetched from /auth/me after a page load.
let csrfToken: string | null = null;
export function setCsrf(token: string | null): void {
  csrfToken = token;
}

type Params = Record<string, string | number | boolean | null | undefined>;

function qs(params?: Params): string {
  if (!params) return "";
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

function redirectToLogin(): void {
  if (typeof window === "undefined") return;
  if (window.location.pathname.startsWith("/login")) return;
  const next = window.location.pathname + window.location.search;
  window.location.assign(`/login?next=${encodeURIComponent(next)}`);
}

async function parseError(res: Response): Promise<ApiError> {
  let code = "http_error";
  let message = `Request failed (${res.status})`;
  try {
    const body: unknown = await res.json();
    if (body && typeof body === "object" && "error" in body) {
      const err = (body as { error?: { code?: unknown; message?: unknown } }).error;
      if (err && typeof err.code === "string") code = err.code;
      if (err && typeof err.message === "string") message = err.message;
    }
  } catch {
    // non-JSON error body; keep the generic message
  }
  return new ApiError(res.status, code, message);
}

type RequestOptions = { redirectOn401?: boolean; signal?: AbortSignal };

async function request<T>(method: "GET" | "POST", path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (method === "POST") {
    headers["Content-Type"] = "application/json";
    if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
  }
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      credentials: "include",
      headers,
      body: method === "POST" ? JSON.stringify(body ?? {}) : undefined,
      cache: "no-store",
      signal: opts.signal,
    });
  } catch (e) {
    // A cancelled request (the owner pressed Retry, or left the page) is not a network failure.
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new ApiError(0, "network_error", "The API could not be reached.");
  }
  if (res.status === 401 && opts.redirectOn401 !== false) {
    redirectToLogin();
    throw await parseError(res);
  }
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

function get<T>(path: string, params?: Params, signal?: AbortSignal): Promise<T> {
  return request<T>("GET", `${path}${qs(params)}`, undefined, { signal });
}

async function post<T>(path: string, body?: unknown): Promise<T> {
  // After a hard reload the token is gone from memory; restore it before the first mutation.
  if (!csrfToken) {
    const me = await request<AuthResponse>("GET", "/auth/me");
    csrfToken = me.csrf;
  }
  return request<T>("POST", path, body);
}

/** Restores the CSRF token after a hard reload and returns it (used by mutations and the JARVIS stream). */
export async function ensureCsrf(): Promise<string> {
  if (!csrfToken) {
    const me = await request<AuthResponse>("GET", "/auth/me");
    csrfToken = me.csrf;
  }
  return csrfToken;
}

export const http = { get, post };
export const API_BASE = BASE;

export type ResultsFilters = {
  date_from?: string;
  date_to?: string;
  season?: string;
  engine?: string;
  market?: string;
  classification?: string;
  model_version_id?: string;
  team?: string;
  player_id?: string;
  limit?: number;
  offset?: number;
};

export type TicketFilters = {
  status?: "open" | "settled";
  engine?: string;
  date_from?: string;
  date_to?: string;
  limit?: number;
  offset?: number;
};

export type GameLogFilters = { season?: string; venue?: string; role?: string; opponent?: string; limit?: number; offset?: number };
export type ThresholdParams = { stat: string; line: number; window: string; venue?: string; role?: string };
export type PropFilters = { date?: string; game_id?: string; team?: string; market?: string; q?: string; quoted?: boolean; lineup_status?: string; model_ready?: boolean; limit?: number; offset?: number };

export type KalshiFilters = { date?: string; game_id?: string; kind?: string; market?: string; interpretation?: string; q?: string; player_id?: number | string; sort?: string; limit?: number; offset?: number };
export type MinutesFilters = { date?: string; team?: string; q?: string; classification?: string; sort?: string; order?: "asc" | "desc"; limit?: number; offset?: number };

export type SaveTicketBody = { combo_uid?: string; selection_ids?: number[]; stake_units?: number };

export const api = {
  // The route answers 503 with the same body when a worker or the scheduler is down: that is an answer, not an error.
  ready: async (): Promise<ReadyResponse> => {
    const res = await fetch(`${BASE}/health/ready`, { credentials: "include", headers: { Accept: "application/json" }, cache: "no-store" });
    if (!res.ok && res.status !== 503) throw new ApiError(res.status, "http_error", "Service readiness could not be read.");
    return (await res.json()) as ReadyResponse;
  },

  login: async (email: string, password: string): Promise<AuthResponse> => {
    const res = await request<AuthResponse>("POST", "/auth/login", { email, password }, { redirectOn401: false });
    csrfToken = res.csrf;
    return res;
  },
  logout: async (): Promise<{ ok: boolean }> => {
    const res = await post<{ ok: boolean }>("/auth/logout");
    csrfToken = null;
    return res;
  },
  me: async (): Promise<AuthResponse> => {
    const res = await get<AuthResponse>("/auth/me");
    csrfToken = res.csrf;
    return res;
  },

  commandCenter: (date?: string) => get<CommandCenter>("/command-center", { date }),
  games: (date?: string) => get<{ date: string; games: GameCard[] }>("/games", { date }),
  game: (id: string) => get<GameDetail>(`/games/${encodeURIComponent(id)}`),
  selections: (p: { date?: string; classification?: string; market?: string; game_id?: string; ranked?: boolean; q?: string; limit?: number; offset?: number; slip_ready?: 3 | 6 }) =>
    get<SelectionsResponse>("/selections", p),
  picksByStat: (p: { date?: string; per_stat?: number; slip_ready?: 3 | 6 }) => get<StatBoardsResponse>("/picks/by-stat", p),
  combos: (p: { date?: string; category: string }) => get<CombosResponse>("/combos", p),
  editions: (date?: string) => get<{ items: EditionListItem[] }>("/editions", { date }),
  edition: (id: number) => get<EditionDetail>(`/editions/${id}`),
  builderEvaluate: (selection_ids: number[]) => post<BuilderEvaluation>("/builder/evaluate", { selection_ids }),
  tickets: (p: TicketFilters) => get<{ items: Ticket[]; total: number }>("/paper/tickets", p),
  saveTicket: (body: SaveTicketBody) => post<Ticket>("/paper/tickets", body),
  results: (p: ResultsFilters) => get<ResultsResponse>("/results", p),
  exposure: (date?: string) => get<Exposure>("/exposure", { date }),
  players: (p: { q?: string; team?: string; limit?: number; offset?: number }) =>
    get<{ items: PlayerListItem[]; total: number }>("/players", p),
  player: (id: string) => get<PlayerDetail>(`/players/${encodeURIComponent(id)}`),
  teams: () => get<{ items: TeamListItem[] }>("/teams"),
  team: (id: string) => get<TeamDetail>(`/teams/${encodeURIComponent(id)}`),
  injuries: () => get<InjuriesResponse>("/injuries"),
  models: () => get<{ items: ModelItem[] }>("/models"),
  backtests: () => get<{ items: BacktestItem[] }>("/backtests"),
  researchLab: () => get<ResearchLab>("/research-lab"),
  agents: () => get<{ items: AgentItem[] }>("/agents"),
  dataHealth: () => get<DataHealth>("/data-health"),
  operations: () => get<Operations>("/operations"),
  setPaused: (paused: boolean) => post<{ paused: boolean }>("/operations/pause", { paused }),
  settings: () => get<SettingsResponse>("/settings"),
  oddsKeyStatus: () => get<OddsKeyStatus>("/settings/providers/odds-api"),
  oddsKeySave: (api_key: string) => post<OddsKeyStatus>("/settings/providers/odds-api", { api_key }),
  oddsKeyDelete: () => post<OddsKeyStatus>("/settings/providers/odds-api/delete"),

  // V3 — player intelligence, props, lineups
  playerAverages: (id: string | number) => get<AveragesResponse>(`/players/${id}/averages`),
  playerGameLogs: (id: string | number, p: GameLogFilters) => get<GameLogsResponse>(`/players/${id}/game-logs`, p),
  playerThreshold: (id: string | number, p: ThresholdParams) => get<Threshold>(`/players/${id}/threshold`, p),
  playerSplits: (id: string | number) => get<SplitsResponse>(`/players/${id}/splits`),
  playerProps: (p: PropFilters) => get<PlayerPropsResponse>("/player-props", p),
  gamePlayerProps: (gameId: string) => get<PlayerPropsResponse>(`/games/${encodeURIComponent(gameId)}/player-props`),
  manualEntries: (date?: string) => get<{ items: ManualEntry[] }>("/player-props/manual", { date }),
  createManualEntry: (body: ManualEntryBody) => post<{ entry: ManualEntry }>("/player-props/manual", body),
  withdrawManualEntry: (id: number) => post<{ ok: boolean }>(`/player-props/manual/${id}/withdraw`),
  lineups: (date?: string) => get<LineupsResponse>("/lineups", { date }),
  gameLineups: (gameId: string) => get<GameLineups>(`/games/${encodeURIComponent(gameId)}/lineups`),
  lineupHistory: (gameId: string) => get<LineupHistory>(`/games/${encodeURIComponent(gameId)}/lineup-history`),
  providers: () => get<{ items: ProviderInfo[] }>("/data-health/providers"),
  strategies: () => get<StrategiesResponse>("/performance/strategies"),

  // Core Intelligence V1
  kalshiMarkets: (p: KalshiFilters, signal?: AbortSignal) => get<KalshiMarketsResponse>("/kalshi/markets", p, signal),
  kalshiSummary: (date?: string) => get<KalshiSummaryResponse>("/kalshi/summary", { date }),
  kalshiMarket: (ticker: string) => get<KalshiMarketDetail>(`/kalshi/markets/${encodeURIComponent(ticker)}`),
  minutes: (p: MinutesFilters) => get<MinutesResponse>("/minutes", p),
  playerMinutes: (id: string | number) => get<PlayerMinutesResponse>(`/players/${id}/minutes`),
  injuryChanges: (p: { date?: string; material?: boolean; limit?: number }) => get<InjuryChangesResponse>("/injuries/changes", p),

  // Parlay Pro: multi-provider observations, the research slip and the scanners
  parlaySlate: (date?: string) => get<ParlaySlate>("/parlay/slate", { date }),
  parlayMarkets: (gameId: string, category: string) => get<ParlayMarketsResponse>(`/parlay/games/${encodeURIComponent(gameId)}/markets`, { category }),
  parlayResearch: (playerId: number, stat?: string | null) => get<ParlayPlayerResearch>(`/parlay/players/${playerId}/research`, { stat }),
  parlayCompare: (p: { game_id: string; stat: string; player_id?: number | null }) => get<ParlayCompare>("/parlay/compare", p),
  parlayEvaluate: (legs: SlipLegRef[]) => post<SlipEvaluation>("/parlay/slip/evaluate", { legs }),
  parlaySlips: async (): Promise<SavedSlip[]> => {
    // 200 is both the most the API returns and the most that can be saved, so this is the whole list.
    const r = await get<SavedSlip[] | { items: SavedSlip[] }>("/parlay/slips", { limit: 200 });
    return Array.isArray(r) ? r : (r.items ?? []);
  },
  parlaySaveSlip: (body: { name: string; legs: SlipLegRef[] }) => post<SavedSlip>("/parlay/slips", body),
  parlayDeleteSlip: (id: number) => post<{ id: number; deleted: boolean }>(`/parlay/slips/${id}/delete`),
  /** Owner only: one on-demand FanDuel fetch for one game through The Odds API (free tier, credit-capped). */
  parlayOddsApiRefresh: (gameId: string) => post<OddsApiRefresh>(`/parlay/games/${encodeURIComponent(gameId)}/odds-api/refresh`),
  /** Owner only: FanDuel for every game of the date not yet started. The API refuses before spending when credits do not cover all of them. */
  parlayOddsApiRefreshAll: (date?: string) => post<OddsApiRefreshAll>("/parlay/odds-api/refresh-all", { date: date ?? null }),
  scanners: async (): Promise<ScannerItem[]> => {
    const r = await get<ScannerItem[] | { items: ScannerItem[] }>("/scanners");
    return Array.isArray(r) ? r : (r.items ?? []);
  },
  scannerResults: (id: string, date?: string) => get<ScannerResults>(`/scanners/${encodeURIComponent(id)}/results`, { date }),

  // Owner process check (read-only on the server; POST only because it takes a body) and the owner's own slip record
  processCheck: (body: ProcessCheckBody) => post<ProcessCheckResponse>("/process/check", body),
  ownerSlips: async (): Promise<OwnerSlip[]> => {
    const r = await get<OwnerSlip[] | { items: OwnerSlip[] }>("/owner-slips", { limit: 200 });
    return Array.isArray(r) ? r : (r.items ?? []);
  },
  /** The newest `count` logged slips and how many exist in all (read in pages of at most 200). */
  ownerSlipsPage: async (count: number): Promise<{ items: OwnerSlip[]; total: number }> => {
    const items: OwnerSlip[] = [];
    let total = 0;
    while (items.length < count) {
      const r = await get<{ items: OwnerSlip[]; total?: number }>("/owner-slips", { limit: Math.min(200, count - items.length), offset: items.length });
      const page = r.items ?? [];
      total = r.total ?? items.length + page.length;
      items.push(...page);
      if (page.length === 0 || items.length >= total) break;
    }
    return { items, total };
  },
  ownerSlipLog: (body: OwnerSlipBody) => post<OwnerSlip>("/owner-slips", body),
  ownerSlipTakeaway: (id: number, takeaway: string) => post<{ slip_id: number; takeaway: string; takeaway_at: string }>(`/owner-slips/${id}/takeaway`, { text: takeaway }),
  ownerSlipSummary: () => get<OwnerSlipSummary>("/owner-slips/summary"),
};
