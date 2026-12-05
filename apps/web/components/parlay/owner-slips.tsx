"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { fmtAmerican, fmtDateTimeET, fmtLine, fmtPct } from "@/lib/format";
import { useMe } from "@/lib/queries";
import type { OwnerSlip, OwnerSlipLegResult, OwnerSlipSummary } from "@/lib/types";

// "My slips": the owner's own record of slips played elsewhere (steps 17 and 18). It is never a GIZER pick and it is
// never mixed into model performance. Results appear only after the settlement job grades a slip from final box
// scores; before that a leg is "Waiting for the final box score".

const RESULT: Record<string, { word: string; tone: string }> = {
  win: { word: "Won", tone: "text-ink" },
  loss: { word: "Lost", tone: "text-bad" },
  push: { word: "Push", tone: "text-muted" },
  void: { word: "Void", tone: "text-muted" },
  unresolved: { word: "Not graded yet", tone: "text-warn" },
};

function LegResult({ r }: { r: OwnerSlipLegResult | undefined }) {
  if (!r) return <span className="text-2xs text-muted">Waiting for the final box score</span>;
  const st = RESULT[r.result] ?? { word: r.result, tone: "text-ink" };
  return (
    <span className="text-2xs" data-testid="os-leg-result" data-result={r.result}>
      <span className={cn("font-bold", st.tone)}>{st.word}</span>
      {r.actual !== null && <span className="num text-soft">, actual {fmtLine(r.actual) ?? r.actual}</span>}
      {r.minutes !== null && <span className="num text-soft">, {Math.round(r.minutes)} min</span>}
      {r.note && <span className="text-muted">, {r.note}</span>}
    </span>
  );
}

function Takeaway({ slip, owner }: { slip: OwnerSlip; owner: boolean }) {
  const qc = useQueryClient();
  const history = slip.takeaways ?? (slip.takeaway ? [{ text: slip.takeaway, created_at: slip.result?.settled_at ?? slip.created_at }] : []);
  const current = history[history.length - 1] ?? null;
  const [text, setText] = useState("");
  const save = useMutation({
    mutationFn: () => api.ownerSlipTakeaway(slip.id, text.trim()),
    onSuccess: () => {
      setText("");
      void qc.invalidateQueries({ queryKey: ["owner-slips"] });
    },
  });
  return (
    <div className="mt-2 grid gap-1.5" data-testid="os-takeaway">
      <div className="text-xs font-semibold text-muted">Takeaway</div>
      {current ? (
        <p className="text-sm text-ink" data-testid="os-takeaway-text">
          {current.text} <span className="text-2xs text-muted">({fmtDateTimeET(current.created_at) ?? "time not recorded"}{history.length > 1 ? `; ${history.length - 1} earlier kept` : ""})</span>
        </p>
      ) : (
        <p className="text-sm text-muted">None written yet.</p>
      )}
      {owner && (
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) save.mutate();
          }}
        >
          <label className="block min-w-0 flex-1">
            <span className="sr-only">Takeaway for slip #{slip.id}</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} maxLength={1000} placeholder={slip.result ? "What did this slip teach you?" : "A note now; review it after the games"} className="w-full min-w-0 rounded border border-line-strong bg-bg2 px-3 py-2 text-base text-ink placeholder:text-faint md:text-sm" data-testid="os-takeaway-input" />
          </label>
          <Button type="submit" disabled={!text.trim() || save.isPending} data-testid="os-takeaway-save">
            {save.isPending ? "Saving…" : current ? "Add takeaway" : "Save takeaway"}
          </Button>
        </form>
      )}
      {save.isSuccess && (
        <p role="status" className="text-2xs text-ink" data-testid="os-takeaway-ok">
          Takeaway saved. Earlier ones are kept.
        </p>
      )}
      {save.error && (
        <p role="alert" className="text-sm text-bad">
          Not saved: {save.error instanceof ApiError ? save.error.message : "the server did not accept it."}
        </p>
      )}
    </div>
  );
}

function SlipRow({ s, owner }: { s: OwnerSlip; owner: boolean }) {
  const settled = Boolean(s.result);
  const pct = s.stake !== null && s.bankroll ? (s.stake / s.bankroll) * 100 : null;
  return (
    <li className="border-b border-line py-3" data-testid="os-slip" data-slip-id={s.id} data-settled={settled ? "1" : "0"}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h3 className="text-base font-bold text-ink">
          Slip #{s.id}, {s.kind === "moneyline" ? "moneylines" : "player props"}, {s.legs.length} {s.legs.length === 1 ? "leg" : "legs"}
        </h3>
        <span className={cn("slot", settled ? "text-ink" : "text-warn")}>{settled ? "Settled" : "Not settled"}</span>
      </div>
      <p className="text-sm text-soft">
        {s.book ?? "Book not recorded"}, slip price <span className="num font-semibold text-ink">{fmtAmerican(s.price) ?? "not recorded"}</span>
        {s.stake !== null && (
          <>
            , amount <span className="num font-semibold text-ink">{s.stake.toLocaleString("en-US")}</span>
            {pct !== null && <span className="num"> ({pct.toFixed(1)}% of bankroll)</span>}
          </>
        )}
      </p>
      <p className="text-2xs text-muted">
        Logged {fmtDateTimeET(s.created_at) ?? "—"}
        {s.result ? `; settled ${fmtDateTimeET(s.result.settled_at) ?? "—"}` : ""}
      </p>
      <ol className="mt-2 grid gap-1" data-testid="os-legs">
        {s.legs.map((l, i) => (
          <li key={i} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
            <span className="num text-2xs font-bold text-muted">{i + 1}</span>
            <span className="min-w-0">
              <span className="block text-sm text-ink">
                {l.label}
                <span className="num text-muted">
                  {" "}
                  {l.book ?? ""} {fmtAmerican(l.price_paid) ?? ""}
                </span>
              </span>
              <LegResult r={s.result?.legs[i]} />
            </span>
          </li>
        ))}
      </ol>
      {s.notes && <p className="mt-1 text-sm text-soft">Notes: {s.notes}</p>}
      <Takeaway slip={s} owner={owner} />
    </li>
  );
}

function BatchSummary({ d }: { d: OwnerSlipSummary }) {
  return (
    <section aria-labelledby="os-batch-title" data-testid="os-summary">
      <div className="border-b-2 border-ink pb-1.5">
        <h2 id="os-batch-title" className="h-sub">
          Batches of {d.batch_size}
        </h2>
      </div>
      <p className="mt-2 text-sm text-soft">
        <span className="num font-semibold text-ink">{d.n_slips}</span> logged, <span className="num font-semibold text-ink">{d.n_settled}</span> settled. Judge the process on batches of {d.batch_size} or more, not on single slips.
      </p>
      {!d.enough || !d.batches.length ? (
        <p className="mt-1 text-base font-semibold text-ink" data-testid="os-not-enough">
          {d.message ?? `Not enough slips yet: ${d.n_settled} of ${d.batch_size} settled for the first batch.`}
        </p>
      ) : (
        <div className="mt-2 overflow-x-auto" role="region" aria-label="Batch summary table" tabIndex={0}>
          <table className="w-full min-w-[420px] text-sm" data-testid="os-batches">
            <caption className="sr-only">Your settled slips in batches of {d.batch_size}</caption>
            <thead>
              <tr>
                <th scope="col" className="text-left">Batch</th>
                <th scope="col" className="text-right">Slips</th>
                <th scope="col" className="text-right">All legs correct</th>
                <th scope="col" className="text-right">Legs</th>
                <th scope="col" className="text-right">Legs correct</th>
              </tr>
            </thead>
            <tbody>
              {d.batches.map((b) => (
                <tr key={b.batch} className="border-b border-line">
                  <th scope="row" className="py-1.5 text-left font-semibold">
                    {b.batch}
                    {b.first_slip_id !== undefined && <span className="num block text-2xs font-normal text-muted">#{b.first_slip_id}–#{b.last_slip_id}</span>}
                  </th>
                  <td className="num py-1.5 text-right">{b.n_settled}</td>
                  <td className="num py-1.5 text-right">
                    {b.slips_all_correct} <span className="text-muted">({fmtPct(b.slip_rate, 0) ?? "—"})</span>
                  </td>
                  <td className="num py-1.5 text-right">{b.n_legs}</td>
                  <td className="num py-1.5 text-right">
                    {b.legs_correct} <span className="text-muted">({fmtPct(b.leg_rate, 0) ?? "—"})</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {d.notes && d.notes.length > 0 && (
        <ul className="mt-2 grid gap-0.5 text-2xs text-muted">
          {d.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The builder's "My slips" tab. */
export function MySlipsView() {
  const me = useMe();
  const owner = me.data?.user.role === "owner";
  const list = useQuery({ queryKey: ["owner-slips"], queryFn: api.ownerSlips, retry: false });
  const sum = useQuery({ queryKey: ["owner-slips-summary", list.dataUpdatedAt], queryFn: api.ownerSlipSummary, retry: false, enabled: list.isSuccess });
  const forbidden = list.error instanceof ApiError && list.error.status === 403;
  return (
    <div className="grid gap-8 [&>*]:min-w-0" data-testid="my-slips">
      <div>
        <h2 className="h-section">My slips</h2>
        <p className="max-w-[70ch] text-sm text-muted">Your own record of slips you played elsewhere, logged from the research slip. Your record, not GIZER picks; it is never mixed into model performance. Results come from final box scores after the games.</p>
      </div>
      {forbidden ? (
        <EmptyState title="My slips is available to the owner account." />
      ) : list.isPending ? (
        <LoadingState label="Loading your slips" />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} title="Could not load your slips" />
      ) : (
        <>
          {sum.isSuccess ? <BatchSummary d={sum.data} /> : sum.isError ? <ErrorState error={sum.error} onRetry={() => void sum.refetch()} title="Could not load the batch summary" /> : <LoadingState label="Loading the batch summary" />}
          <section aria-labelledby="os-list-title">
            <div className="flex items-baseline justify-between gap-2 border-b-2 border-ink pb-1.5">
              <h2 id="os-list-title" className="h-sub">
                Logged slips
              </h2>
              <span className="num text-sm text-muted">{list.data.length}</span>
            </div>
            {list.data.length === 0 ? (
              <EmptyState title="No slip logged yet.">Build a slip, then use “Log this slip” under the process check.</EmptyState>
            ) : (
              <ul data-testid="os-list">
                {list.data.map((s) => (
                  <SlipRow key={s.id} s={s} owner={owner} />
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
