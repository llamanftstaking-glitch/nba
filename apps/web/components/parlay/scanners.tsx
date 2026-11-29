"use client";

import { useQuery } from "@tanstack/react-query";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { fmtDateTimeET, fmtDuration, fmtInterval, fmtPct } from "@/lib/format";
import type { ScannerRecord, ScannerRun } from "@/lib/types";

const STATUS: Record<string, { text: string; tone: string }> = {
  included: { text: "Included", tone: "text-ink" },
  qualified: { text: "Qualified", tone: "text-ink" },
  standard: { text: "Qualified", tone: "text-ink" },
  high_confidence: { text: "Qualified", tone: "text-ink" },
  watchlist: { text: "Watchlist", tone: "text-warn" },
  rejected: { text: "Rejected", tone: "text-bad" },
  insufficient_evid: { text: "Insufficient evidence", tone: "text-warn" },
  insufficient_evidence: { text: "Insufficient evidence", tone: "text-warn" },
  invalidated: { text: "Invalidated", tone: "text-bad" },
  demoted: { text: "Demoted", tone: "text-bad" },
  confirmed: { text: "Confirmed", tone: "text-ink" },
  abstained: { text: "Abstained", tone: "text-warn" },
  missing_data: { text: "Missing data", tone: "text-warn" },
  observed: { text: "Observed", tone: "text-ink" },
  evaluated: { text: "Evaluated", tone: "text-muted" },
};

function Figure({ label, value, testId }: { label: string; value: number | string | null; testId?: string }) {
  return (
    <div className="min-w-[88px]" data-testid={testId}>
      <div className="text-2xs text-muted">{label}</div>
      <div className="score text-[1.75rem] text-ink">{value === null ? "—" : value}</div>
    </div>
  );
}

function RunSummary({ run }: { run: ScannerRun | null }) {
  if (!run) return <p className="text-sm text-ink" data-testid="scanner-never">This scanner has not run for this date.</p>;
  return (
    <div data-testid="scanner-summary">
      <div className="flex flex-wrap gap-x-7 gap-y-3">
        <Figure label="Games analysed" value={run.games} testId="scanner-games" />
        <Figure label="Markets evaluated" value={run.markets} testId="scanner-markets" />
        <Figure label="Qualified records" value={run.qualified} testId="scanner-qualified" />
        <Figure label="Rejected" value={run.rejected} testId="scanner-rejected" />
        <Figure label="Missing data" value={run.missing_data} testId="scanner-missing" />
      </div>
      <p className="mt-2 text-sm text-muted" data-testid="scanner-run-at">
        Latest run {fmtDateTimeET(run.at) ?? "time not recorded"}
        {run.duration_ms !== null ? `, took ${fmtDuration(run.duration_ms)}` : ""}
        {run.trigger ? `, after ${run.trigger.replace(/_/g, " ")}` : ""}. Scanners read stored data only.
      </p>
    </div>
  );
}

const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** One scanner's run and its records, grouped by game; a game the scanner abstained on says why. */
export function ScannerView({ scannerId, title, date, gameLabels, onOpenGame }: { scannerId: string; title: string; date?: string; gameLabels: Record<string, string>; onOpenGame: (id: string) => void }) {
  const list = useQuery({ queryKey: ["scanners"], queryFn: api.scanners });
  const res = useQuery({ queryKey: ["scanner", scannerId, date ?? "today"], queryFn: () => api.scannerResults(scannerId, date) });
  const meta = list.data?.find((s) => s.id === scannerId);
  const labelOf = (gid: string | null, rs: ScannerRecord[]) => (gid === null ? "Whole slate" : (gameLabels[gid] ?? rs.map((r) => str(r.detail?.game_label)).find(Boolean) ?? gid));
  return (
    <section aria-labelledby="scanner-title" className="grid gap-5" data-testid="scanner-view" data-scanner={scannerId}>
      <div className="border-b-2 border-ink pb-1.5">
        <h2 id="scanner-title" className="h-section">
          {title}
        </h2>
        {meta && (
          <p className="text-sm text-muted">
            {meta.description} {meta.runs_7d} {meta.runs_7d === 1 ? "run" : "runs"} in the last 7 days.
          </p>
        )}
      </div>
      {res.isPending ? (
        <LoadingState label="Loading scanner results" />
      ) : res.isError ? (
        <ErrorState error={res.error} onRetry={() => void res.refetch()} title="Could not load this scanner" />
      ) : (
        <>
          <RunSummary run={res.data.run} />
          {res.data.records.length === 0 ? (
            <EmptyState title="No records for this date.">Zero results is a valid outcome of a scan: nothing met the scanner&apos;s rules, or nothing was stored to scan.</EmptyState>
          ) : (
            <div className="grid gap-6" data-testid="scanner-games-list">
              {[...new Set(res.data.records.map((r) => r.game_id))].map((gid) => {
                const rs = res.data.records.filter((r) => r.game_id === gid);
                return (
                  <div key={gid ?? "slate"} data-testid="scanner-game">
                    <div className="flex items-baseline justify-between gap-3 border-b border-rule-2 pb-1">
                      <h3 className="h-sub">{labelOf(gid, rs)}</h3>
                      {gid && gameLabels[gid] && (
                        <button type="button" className="link min-h-[44px] text-sm md:min-h-0" onClick={() => onOpenGame(gid)}>
                          Open game markets
                        </button>
                      )}
                    </div>
                    <ul>
                      {rs.map((r) => {
                        const statusKey = r.effective_status ?? r.status;
                        const st = STATUS[statusKey] ?? { text: statusKey.replace(/_/g, " "), tone: "text-muted" };
                        const abst = r.kind === "abstention";
                        const d = r.detail ?? {};
                        const prob = num(d.prob);
                        const label = str(d.label) ?? str(d.subject_name);
                        return (
                          <li key={String(r.id)} className={cn("grid gap-x-4 gap-y-0.5 border-b border-line py-2 md:grid-cols-[1fr_auto]", abst && "border-l-4 border-l-warn pl-3")} data-testid={abst ? "scanner-abstention" : r.kind === "summary" ? "scanner-summary-row" : "scanner-record"}>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-baseline gap-x-3">
                                <span className={cn("text-sm font-semibold", st.tone)}>{st.text}</span>
                                {r.rank !== null && r.kind === "record" && <span className="num text-2xs text-muted">Rank {r.rank}</span>}
                                {!abst && label && <span className="text-sm font-semibold text-ink">{label}</span>}
                              </div>
                              {r.reason && <p className={cn("text-sm", r.kind === "summary" ? "text-muted" : "text-soft")}>{r.reason}</p>}
                              {r.validation?.status === "demoted" && <p className="text-sm text-bad">Validation demoted this record: {r.validation.reason ?? "reason not given"}</p>}
                            </div>
                            <div className="md:text-right">
                              {prob !== null ? (
                                <span className="num">
                                  <span className="model font-bold">{fmtPct(prob)}</span> <span className="text-2xs text-faint">{fmtInterval(num(d.prob_low), num(d.prob_high)) ?? "[—]"}</span>
                                </span>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                );
              })}
            </div>
          )}
          {res.data.notes?.map((n) => (
            <p key={n} className="text-2xs text-muted">
              {n}
            </p>
          ))}
        </>
      )}
    </section>
  );
}
