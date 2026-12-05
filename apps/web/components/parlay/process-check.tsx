"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Ban, Check, Info, Minus, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { fmtAmerican, fmtPct } from "@/lib/format";
import type { OwnerSlipLegBody, ProcessCheckItem, ProcessCheckResponse, ProcessKind, ProcessLeg, ProcessStatus } from "@/lib/types";
import { legLabel, legRef, teamsOf, type SlipLeg } from "./model";

// The owner's process check. Every status, number and sentence comes from POST /process/check, except step 16
// (amount ÷ bankroll), which is a ratio of the owner's own two entries computed here so those entries never leave
// this browser unless the owner logs the slip. A check is a note on the owner's process, never advice, and a flag
// or a fail never stops a leg from being added.

/** Bankroll, amount and slip size live in this browser only. Storage may be unavailable; they then last for the visit. */
export const PROCESS_KEY = "gizer.parlay.process.v1";
type Prefs = { size: "3" | "4" | "6" | "other" | null; other: string; bankroll: string; stake: string };
const EMPTY: Prefs = { size: null, other: "", bankroll: "", stake: "" };

function readPrefs(): Prefs {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(PROCESS_KEY) ?? "null");
    if (!v || typeof v !== "object") return EMPTY;
    const o = v as Record<string, unknown>;
    const str = (x: unknown) => (typeof x === "string" ? x.slice(0, 16) : "");
    return { size: o.size === "3" || o.size === "4" || o.size === "6" || o.size === "other" ? o.size : null, other: str(o.other), bankroll: str(o.bankroll), stake: str(o.stake) };
  } catch {
    return EMPTY;
  }
}

function usePrefs(): [Prefs, (p: Partial<Prefs>) => void] {
  const [prefs, setPrefs] = useState<Prefs>(EMPTY);
  useEffect(() => setPrefs(readPrefs()), []);
  const update = (p: Partial<Prefs>) =>
    setPrefs((cur) => {
      const next = { ...cur, ...p };
      try {
        window.localStorage.setItem(PROCESS_KEY, JSON.stringify(next));
      } catch {
        // storage unavailable; the entries last for this visit
      }
      return next;
    });
  return [prefs, update];
}

const num = (s: string): number | null => {
  const v = Number(s.replace(/[,\s$]/g, ""));
  return s.trim() !== "" && Number.isFinite(v) && v > 0 ? v : null;
};

/** Moneyline checks apply only when every leg is a moneyline; any other leg makes it a props slip. */
export const kindOf = (legs: SlipLeg[]): ProcessKind => (legs.length > 0 && legs.every((l) => l.market === "moneyline") ? "moneyline" : "props");

const STATUS: Record<ProcessStatus, { word: string; icon: typeof Check; text: string; rule: string | null }> = {
  pass: { word: "Pass", icon: Check, text: "text-ink", rule: null },
  flag: { word: "Flag", icon: AlertTriangle, text: "text-warn", rule: "border-l-warn" },
  fail: { word: "Fail", icon: X, text: "text-bad", rule: "border-l-bad" },
  not_available: { word: "Not available", icon: Minus, text: "text-muted", rule: null },
  not_supported: { word: "Not supported", icon: Ban, text: "text-muted", rule: null },
  info: { word: "Info", icon: Info, text: "text-muted", rule: null },
};
const statusOf = (s: string): ProcessStatus => (s in STATUS ? (s as ProcessStatus) : "info");

export function StatusMark({ status, className }: { status: string; className?: string }) {
  const st = STATUS[statusOf(status)];
  const Icon = st.icon;
  return (
    <span className={cn("inline-flex items-center gap-1 whitespace-nowrap text-2xs font-bold", st.text, className)} data-status={statusOf(status)}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden strokeWidth={2.5} />
      {st.word}
    </span>
  );
}

// Data keys the API uses, said in plain words. Anything else is humanised from its key.
const KEY_LABEL: Record<string, string> = {
  n: "Appearances",
  hits: "Past the line",
  hit_rate: "Share past the line",
  pushes: "On the line",
  games: "Games",
  rank: "Rank",
  of_players: "Players ranked",
  stake_pct: "Share of bankroll",
  within_rule: "Within 1–3%",
  model_prob: "Model estimate",
  n_l20: "Appearances (last 20)",
  cleared_l20: "Past the line (last 20)",
  rate_l20: "Share past the line (last 20)",
  l20_avg: "Last-20 average",
  long_term_avg: "Long-term average",
  blended: "Pulled toward long-term",
  venue: "Venue tonight",
  venue_n: "Appearances at that venue",
  venue_rate: "Share past the line at that venue",
  venue_avg: "Average at that venue",
  overall_rate: "Share past the line, all",
  season_avg: "Season average",
  league_rank: "League rank",
  rank_pool: "Players ranked",
  measure: "Measure",
  opp_rank: "Opponent rank",
  opp_value: "Opponent value",
  proj_min: "Projected minutes",
  band_low: "Band low",
  band_high: "Band high",
  proj_margin: "Projected margin",
  record_all: "Last 10, all games",
  record_full_strength: "Last 10, top three all played",
  prob: "Model estimate",
  floor: "Floor",
  slip_size: "Slip size",
  backed: "Clearly backed",
  best_ask: "Best ask",
  best_ask_size: "Contracts at best ask",
  spread: "Spread",
  fee: "Fee",
  lineup: "Lineup",
  injury: "Injury status",
  injury_report_at: "Latest injury report",
  legs: "Legs",
  same_game: "Legs sharing a game",
  overlap: "Players on other slips",
};

const humanize = (k: string) => {
  const s = k.replace(/_/g, " ").replace(/\bl(\d+)\b/gi, "L$1").replace(/\bhit rate\b/i, "share past the line").replace(/\bhits?\b/i, "past the line");
  return s.charAt(0).toUpperCase() + s.slice(1);
};
/** A printable value, null for "not available", undefined for a nested value that is not printed. */
function fmtValue(k: string, v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null;
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (typeof v === "number") {
    if (/(rate|prob|floor|share|pct)$/.test(k) && Math.abs(v) <= 1) return fmtPct(v, 0);
    return Number.isInteger(v) ? String(v) : v.toFixed(1);
  }
  if (typeof v === "string") return v;
  if (Array.isArray(v) && v.every((x) => ["string", "number"].includes(typeof x))) return v.length ? v.join(", ") : "none";
  return undefined;
}

function DataLine({ data }: { data: Record<string, unknown> | null | undefined }) {
  if (!data) return null;
  const rows = Object.entries(data)
    .map(([k, v]) => [KEY_LABEL[k] ?? humanize(k), v === null ? null : fmtValue(k, v), v] as const)
    .filter(([, s, v]) => s !== undefined || v === null);
  if (!rows.length) return null;
  return (
    <dl className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5 text-2xs text-muted" data-testid="pc-data">
      {rows.map(([label, s]) => (
        <div key={label} className="flex gap-1">
          <dt>{label}</dt>
          <dd className="num font-semibold text-ink">{s ?? <span aria-label="not available">—</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

function CheckRow({ c, local }: { c: ProcessCheckItem; local?: boolean }) {
  const st = STATUS[statusOf(c.status)];
  return (
    <li className={cn("border-b border-line py-2", st.rule && `border-l-4 pl-2.5 ${st.rule}`)} data-testid="pc-check" data-step={c.step} data-status={statusOf(c.status)}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 text-sm text-ink">
          <span className="num mr-1.5 text-2xs font-bold text-muted">{c.step}</span>
          <span className="font-semibold">{c.name}</span>
        </span>
        <StatusMark status={c.status} className="shrink-0" />
      </div>
      <p className="mt-0.5 text-sm text-soft" data-testid="pc-detail">
        {c.detail}
      </p>
      <DataLine data={c.data} />
      {local && <p className="mt-0.5 text-2xs text-muted">Worked out in this browser from your two entries; not sent to the server.</p>}
    </li>
  );
}

const countOf = (checks: ProcessCheckItem[], s: ProcessStatus) => checks.filter((c) => statusOf(c.status) === s).length;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

function LegChecks({ leg, index }: { leg: ProcessLeg; index: number }) {
  const fails = leg.checks.filter((c) => statusOf(c.status) === "fail");
  const flags = leg.checks.filter((c) => statusOf(c.status) === "flag");
  return (
    <li data-testid="pc-leg" data-leg={index + 1}>
      <details className="group border-b border-line">
        <summary className="flex min-h-[44px] cursor-pointer list-none items-start gap-2 py-2 [&::-webkit-details-marker]:hidden">
          <span className="num pt-0.5 text-2xs font-bold text-muted" aria-hidden>
            {index + 1}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-ink">
              <span className="sr-only">Leg {index + 1}: </span>
              {leg.label}
            </span>
            <span className="block text-2xs text-muted" data-testid="pc-leg-gist">
              {fails.length > 0 && <span className="block text-bad">{plural(fails.length, "fail")}: {fails.map((c) => c.name).join(", ")}</span>}
              {flags.length > 0 && <span className="block text-warn">{plural(flags.length, "flag")}: {flags.map((c) => c.name).join(", ")}</span>}
              {!fails.length && !flags.length && `No fail or flag in ${plural(leg.checks.length, "check")}`}
            </span>
          </span>
          <span className="shrink-0 pt-0.5 text-2xs font-semibold text-ink underline group-open:hidden">Show steps</span>
          <span className="hidden shrink-0 pt-0.5 text-2xs font-semibold text-ink underline group-open:inline">Hide steps</span>
        </summary>
        <ol className="pb-2 pl-1" data-testid="pc-leg-checks">
          {leg.checks.map((c, i) => (
            <CheckRow key={`${c.step}-${i}`} c={c} />
          ))}
        </ol>
      </details>
    </li>
  );
}

function Summary({ r, extra }: { r: ProcessCheckResponse; extra: ProcessCheckItem[] }) {
  const items: [string, number, string][] = [
    ["Fail", r.summary.fail ?? 0, "text-bad"],
    ["Flag", r.summary.flag ?? 0, "text-warn"],
    ["Pass", r.summary.pass ?? 0, "text-ink"],
    ["Not available", r.summary.not_available ?? 0, "text-muted"],
  ];
  const all = [...r.legs.flatMap((l) => l.checks), ...r.slip_checks];
  const nInfo = (r.summary.info ?? countOf(all, "info")) + countOf(extra, "info");
  const nUnsupported = r.summary.not_supported ?? countOf(all, "not_supported");
  return (
    <div data-testid="pc-summary">
      <dl className="grid grid-cols-4 gap-2">
        {items.map(([label, n, tone]) => (
          <div key={label} className="flex min-w-0 flex-col-reverse justify-end">
            <dt className="text-2xs text-muted">{label}</dt>
            <dd className={cn("num text-[1.5rem] font-extrabold leading-none", tone)} style={{ fontStretch: "70%" }} data-testid={`pc-count-${label.toLowerCase().replace(" ", "-")}`}>
              {n}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-1 text-2xs text-muted">
        Also {plural(nInfo, "information note")}
        {nUnsupported ? `, ${nUnsupported} not supported` : ""}. Flags and fails are notes on your process; they never stop you adding a leg.
      </p>
    </div>
  );
}

const SIZES = [
  ["3", "3 legs"],
  ["4", "4 legs"],
  ["6", "6 legs"],
  ["other", "Other"],
] as const;

function SizeSelector({ choice, other, onChoice, onOther }: { choice: Prefs["size"]; other: string; onChoice: (c: NonNullable<Prefs["size"]>) => void; onOther: (v: string) => void }) {
  return (
    <fieldset data-testid="pc-size">
      <legend className="mb-1 text-xs font-semibold text-muted">Slip size for the price floors (step 9)</legend>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex overflow-hidden rounded border border-line-strong">
          {SIZES.map(([id, label]) => (
            <label key={id} className={cn("relative inline-flex min-h-[44px] cursor-pointer items-center px-3 text-sm md:min-h-[36px] [&:not(:first-child)]:border-l [&:not(:first-child)]:border-line-strong has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-4 has-[:focus-visible]:outline-ink", choice === id ? "bg-ink font-semibold text-bg2" : "bg-bg2 text-ink hover:bg-raised")}>
              <input type="radio" name="pc-size" value={id} checked={choice === id} onChange={() => onChoice(id)} className="sr-only" data-testid={`pc-size-${id}`} />
              {label}
            </label>
          ))}
        </div>
        {choice === "other" && (
          <label className="flex items-center gap-2 text-sm text-ink">
            <span>Legs</span>
            <input type="number" inputMode="numeric" min={2} max={12} value={other} onChange={(e) => onOther(e.target.value)} className="h-11 w-20 rounded border border-line-strong bg-bg2 px-2 text-base text-ink md:h-9 md:text-sm" data-testid="pc-size-other-input" />
          </label>
        )}
      </div>
      <p className="mt-1 text-2xs text-muted">Your floors: 3–4 legs, every leg 80% or more (78–79% only when clearly backed); 6 legs, every leg 90% or more.</p>
    </fieldset>
  );
}

/** The process check panel, with the owner's "Log this slip" form under it. */
export function ProcessCheck({ legs, owner, onOpenMySlips }: { legs: SlipLeg[]; owner: boolean; onOpenMySlips?: () => void }) {
  const [prefs, setPrefs] = usePrefs();
  const kind = kindOf(legs);
  const auto = legs.length === 3 || legs.length === 4 || legs.length === 6 ? (String(legs.length) as "3" | "4" | "6") : "other";
  const choice = prefs.size ?? auto;
  const otherN = Math.round(num(prefs.other) ?? legs.length);
  const slipSize = choice === "other" ? Math.min(12, Math.max(1, otherN)) : Number(choice);
  const bankroll = num(prefs.bankroll);
  const stake = num(prefs.stake);
  const refs = useMemo(() => legs.map(legRef), [legs]);
  const tooMany = refs.length > 12;

  // a player or game already on another of the owner's slips is checked for overlap: the saved research slips
  // (other_slip_ids) and the logged owner slips that are still open (other_owner_slip_ids)
  const owned = useQuery({ queryKey: ["owner-slips"], queryFn: api.ownerSlips, enabled: owner, retry: false });
  const saved = useQuery({ queryKey: ["parlay", "slips"], queryFn: api.parlaySlips, enabled: owner, retry: false });
  const ownerIds = useMemo(() => (owned.data ?? []).filter((s) => s.result === "open" || s.result === "unresolved").map((s) => s.id).slice(0, 50), [owned.data]);
  const savedIds = useMemo(() => (saved.data ?? []).map((s) => s.id).slice(0, 50), [saved.data]);

  const body = { kind, legs: refs, slip_size: slipSize, ...(savedIds.length ? { other_slip_ids: savedIds } : {}), ...(ownerIds.length ? { other_owner_slip_ids: ownerIds } : {}) };
  const q = useQuery({ queryKey: ["process-check", body], queryFn: () => api.processCheck(body), enabled: refs.length > 0 && !tooMany, staleTime: 15_000, placeholderData: (prev) => prev, retry: false });

  const local: ProcessCheckItem[] =
    bankroll !== null && stake !== null
      ? [
          {
            step: 16,
            name: "Amount against bankroll",
            status: "info",
            detail: `${stake.toLocaleString("en-US")} is ${(Math.round((stake / bankroll) * 1000) / 10).toFixed(1)}% of ${bankroll.toLocaleString("en-US")}; your range is 1–3% per slip (${stake / bankroll >= 0.01 && stake / bankroll <= 0.03 ? "inside" : "outside"} it). Recorded only.`,
          },
        ]
      : [];
  const r = q.data;
  const slipChecks = r ? [...r.slip_checks.filter((c) => c.step !== 16), ...local] : local;

  return (
    <section aria-labelledby="pc-title" className="grid gap-3" data-testid="process-check" data-kind={kind} data-pending={q.isFetching ? "1" : "0"}>
      <div>
        <h3 id="pc-title" className="text-sm font-bold text-ink">
          Process check
        </h3>
        <p className="text-2xs text-muted" data-testid="pc-kind">
          {kind === "moneyline" ? "Checked as a moneyline slip: every leg is a moneyline." : "Checked as a player-props slip (moneyline checks apply only when every leg is a moneyline)."}
        </p>
      </div>
      <SizeSelector choice={choice} other={prefs.size === "other" ? prefs.other : String(otherN)} onChoice={(c) => setPrefs({ size: c, ...(c === "other" && !prefs.other ? { other: String(legs.length) } : {}) })} onOther={(v) => setPrefs({ other: v })} />
      <div className="grid grid-cols-2 gap-2">
        <label className="block min-w-0">
          <span className="mb-1 block text-xs font-semibold text-muted">Bankroll</span>
          <input inputMode="decimal" value={prefs.bankroll} onChange={(e) => setPrefs({ bankroll: e.target.value })} maxLength={12} className="h-11 w-full min-w-0 rounded border border-line-strong bg-bg2 px-3 text-base text-ink md:h-9 md:text-sm" data-testid="pc-bankroll" />
        </label>
        <label className="block min-w-0">
          <span className="mb-1 block text-xs font-semibold text-muted">Amount on this slip</span>
          <input inputMode="decimal" value={prefs.stake} onChange={(e) => setPrefs({ stake: e.target.value })} maxLength={12} className="h-11 w-full min-w-0 rounded border border-line-strong bg-bg2 px-3 text-base text-ink md:h-9 md:text-sm" data-testid="pc-stake" />
        </label>
        <p className="col-span-2 text-2xs text-muted">Both optional and kept in this browser only. They are sent to the server only if you log the slip.</p>
      </div>
      {tooMany ? (
        <p className="border-l-4 border-warn pl-3 text-sm text-soft">The process check takes up to 12 legs. Remove {refs.length - 12} to check this slip.</p>
      ) : q.isPending ? (
        <LoadingState label="Running the process check" />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} title="Could not run the process check" />
      ) : r ? (
        <div className="grid gap-3" aria-busy={q.isFetching || undefined}>
          <Summary r={r} extra={local} />
          <div>
            <h4 className="text-xs font-bold text-ink">Each leg</h4>
            <ol data-testid="pc-legs">
              {r.legs.map((l, i) => (
                <LegChecks key={`${l.leg_id}-${i}`} leg={l} index={i} />
              ))}
            </ol>
          </div>
          <div>
            <h4 className="text-xs font-bold text-ink">The slip as a whole</h4>
            {slipChecks.length ? (
              <ol data-testid="pc-slip-checks">
                {slipChecks.map((c, i) => (
                  <CheckRow key={`${c.step}-${i}`} c={c} local={c.step === 16 && local.includes(c)} />
                ))}
              </ol>
            ) : (
              <p className="text-sm text-soft">The server returned no slip-level check.</p>
            )}
          </div>
          {r.notes && r.notes.length > 0 && (
            <ul className="grid gap-0.5 text-2xs text-muted">
              {r.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
      {owner && <LogSlip legs={legs} kind={kind} bankroll={bankroll} stake={stake} onOpenMySlips={onOpenMySlips} />}
    </section>
  );
}

function Fld({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-xs font-semibold text-muted">{label}</span>
      {children}
      {hint && <span className="mt-0.5 block text-2xs text-muted">{hint}</span>}
    </label>
  );
}
const INPUT = "h-11 w-full min-w-0 rounded border border-line-strong bg-bg2 px-3 text-base text-ink md:h-9 md:text-sm";

/** Owner: record a slip played elsewhere as the owner's own record (step 17). It is never a GIZER pick. */
function LogSlip({ legs, kind, bankroll, stake, onOpenMySlips }: { legs: SlipLeg[]; kind: ProcessKind; bankroll: number | null; stake: number | null; onOpenMySlips?: () => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const books = [...new Set(legs.map((l) => l.book).filter((b) => b && b !== "Book not recorded"))];
  const [book, setBook] = useState("");
  const [price, setPrice] = useState("");
  const [amount, setAmount] = useState("");
  const [roll, setRoll] = useState("");
  const [notes, setNotes] = useState("");
  const [legPrices, setLegPrices] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const start = () => {
    setBook(books[0] ?? "");
    setAmount(stake !== null ? String(stake) : "");
    setRoll(bankroll !== null ? String(bankroll) : "");
    setLegPrices(Object.fromEntries(legs.map((l) => [l.key, l.price_american !== null ? String(l.price_american) : ""])));
    setProblem(null);
    log.reset();
    setOpen(true);
  };
  const americanOf = (s: string): number | null => {
    const v = Number(s.trim());
    return s.trim() !== "" && Number.isInteger(v) && Math.abs(v) >= 100 ? v : null;
  };
  const log = useMutation({
    mutationFn: () => {
      const rows: OwnerSlipLegBody[] = legs.map((l) => ({
        ...legRef(l),
        label: `${l.player_id !== null ? `${l.player_name} ` : ""}${l.side ? legLabel(l, teamsOf(l.game_label)) : (l.label ?? l.player_name)}`,
        player_id: l.player_id,
        game_id: l.game_id || null,
        market: l.market || null,
        side: ["over", "under", "home", "away"].includes(l.side) ? l.side : null,
        line: l.line,
        price_paid: americanOf(legPrices[l.key] ?? ""),
        book: l.book && l.book !== "Book not recorded" ? l.book : null,
      }));
      return api.ownerSlipLog({ kind, book: book.trim(), stake: num(amount), bankroll: num(roll), price: americanOf(price), legs: rows, notes: notes.trim() || null });
    },
    onSuccess: () => {
      setOpen(false);
      void qc.invalidateQueries({ queryKey: ["owner-slips"] });
      void qc.invalidateQueries({ queryKey: ["owner-slips-summary"] });
    },
  });
  const submit = () => {
    if (!book.trim()) return setProblem("Enter the book the slip was played at.");
    if (price.trim() && americanOf(price) === null) return setProblem("Enter the slip price in American odds, for example +600 or -120, or leave it empty.");
    setProblem(null);
    log.mutate();
  };
  return (
    <div className="grid gap-2 border-t border-line pt-3" data-testid="pc-log">
      <h4 className="text-xs font-bold text-ink">Your own record</h4>
      {!open ? (
        <>
          <div>
            <Button onClick={start} data-testid="pc-log-open">
              Log this slip
            </Button>
          </div>
          {log.isSuccess && (
            <p role="status" className="text-sm text-ink" data-testid="pc-log-ok">
              Logged as your slip #{log.data.id}. It is your record, not a GIZER pick.{" "}
              {onOpenMySlips && (
                <button type="button" className="link min-h-[44px] md:min-h-0" onClick={onOpenMySlips} data-testid="pc-log-open-myslips">
                  Open My slips
                </button>
              )}
            </p>
          )}
          <p className="text-2xs text-muted">Records a slip you played elsewhere: book, price paid and amount. GIZER places nothing.</p>
        </>
      ) : (
        <form
          className="grid gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          data-testid="pc-log-form"
        >
          <p className="text-sm font-semibold text-ink">Your record, not a GIZER pick.</p>
          <div className="grid grid-cols-2 gap-2">
            <Fld label="Book">
              <input list="pc-books" value={book} onChange={(e) => setBook(e.target.value)} maxLength={60} className={INPUT} data-testid="pc-log-book" />
              <datalist id="pc-books">
                {books.map((b) => (
                  <option key={b} value={b} />
                ))}
              </datalist>
            </Fld>
            <Fld label="Slip price paid (American)">
              <input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} maxLength={7} placeholder="+600" className={INPUT} data-testid="pc-log-price" />
            </Fld>
            <Fld label="Amount">
              <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} maxLength={12} className={INPUT} data-testid="pc-log-amount" />
            </Fld>
            <Fld label="Bankroll">
              <input inputMode="decimal" value={roll} onChange={(e) => setRoll(e.target.value)} maxLength={12} className={INPUT} data-testid="pc-log-bankroll" />
            </Fld>
          </div>
          <fieldset>
            <legend className="mb-1 text-xs font-semibold text-muted">Price paid per leg (prefilled with the observed price)</legend>
            <ul className="grid gap-1.5">
              {legs.map((l, i) => (
                <li key={l.key} className="flex items-center gap-2">
                  <label htmlFor={`pc-leg-price-${i}`} className="min-w-0 flex-1 truncate text-sm text-ink">
                    {i + 1}. {l.player_id !== null ? `${l.player_name}, ` : ""}
                    {l.side ? legLabel(l, teamsOf(l.game_label)) : (l.label ?? l.player_name)}
                  </label>
                  <input id={`pc-leg-price-${i}`} inputMode="numeric" value={legPrices[l.key] ?? ""} onChange={(e) => setLegPrices((p) => ({ ...p, [l.key]: e.target.value }))} maxLength={7} className="h-11 w-24 shrink-0 rounded border border-line-strong bg-bg2 px-2 text-base text-ink md:h-9 md:text-sm" />
                </li>
              ))}
            </ul>
          </fieldset>
          <Fld label="Notes (optional)">
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} rows={2} className="w-full min-w-0 rounded border border-line-strong bg-bg2 px-3 py-2 text-base text-ink md:text-sm" data-testid="pc-log-notes" />
          </Fld>
          {(problem || log.error) && (
            <p role="alert" className="border-l-4 border-bad pl-3 text-sm text-bad" data-testid="pc-log-error">
              {problem ?? `Not logged: ${log.error instanceof ApiError ? log.error.message : "the server did not accept it."}`}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" disabled={log.isPending} data-testid="pc-log-submit">
              {log.isPending ? "Logging…" : "Log slip"}
            </Button>
            <Button onClick={() => setOpen(false)}>Cancel</Button>
          </div>
          <p className="text-2xs text-muted">
            {legs.length} {legs.length === 1 ? "leg" : "legs"}; leg prices as observed: {legs.map((l) => fmtAmerican(l.price_american) ?? "—").join(", ")}. Logging writes one append-only row; it changes no model number.
          </p>
        </form>
      )}
    </div>
  );
}
