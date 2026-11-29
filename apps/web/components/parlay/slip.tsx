"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useState } from "react";
import { JarvisMark } from "@/components/jarvis/mark";
import { useJarvisPanel } from "@/components/jarvis/panel";
import { SaveTicketButton } from "@/components/save-ticket-button";
import { Button } from "@/components/ui/button";
import { ErrorState, LoadingState } from "@/components/ui/states";
import { api, ApiError } from "@/lib/api";
import { cn } from "@/lib/cn";
import { fmtDateTimeET, fmtInterval, fmtPct, fmtTimeET } from "@/lib/format";
import { useMe } from "@/lib/queries";
import type { SlipEvaluation } from "@/lib/types";
import { fmtPrice, isSlipLeg, legLabel, legRef, teamsOf, type SlipLeg } from "./model";
import { useSlip } from "./slip-store";

const DEP_LABEL: Record<string, string> = { same_game: "Same game", same_team: "Same team", same_player: "Same player" };

function Legs({ legs, onRemove }: { legs: SlipLeg[]; onRemove: (k: string) => void }) {
  return (
    <ol data-testid="slip-legs">
      {legs.map((l, i) => {
        const teams = teamsOf(l.game_label);
        const what = legLabel(l, teams);
        return (
          <li key={l.key} className="grid grid-cols-[auto_1fr_auto] gap-x-2.5 border-b border-line py-2.5" data-testid="slip-leg" data-obs-id={l.market_observation_id}>
            <span className="num pt-0.5 text-2xs font-bold text-faint">{i + 1}</span>
            <div className="min-w-0">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-sm font-bold text-ink">{l.player_name}</span>
                <span className="num shrink-0 text-sm font-bold text-ink">{fmtPrice(l) ?? "—"}</span>
              </div>
              <div className="text-sm text-soft">{what}</div>
              <div className="mt-0.5 flex flex-wrap gap-x-3 text-2xs text-muted">
                <span>{l.book}</span>
                <span>{l.game_label}</span>
                <span className="num">observed {fmtTimeET(l.observed_at) ?? "—"}</span>
              </div>
              <div className="text-2xs text-muted">{l.selection_id !== null ? `Model selection #${l.selection_id}` : "No model selection for this quote"}</div>
            </div>
            <button type="button" onClick={() => onRemove(l.key)} aria-label={`Remove leg ${i + 1}: ${l.player_name} ${what}, ${l.book}`} className="-mr-2 -mt-1.5 inline-flex h-11 w-11 items-center justify-center rounded text-muted hover:bg-raised hover:text-ink" data-testid="slip-remove">
              <X className="h-4 w-4" aria-hidden />
            </button>
          </li>
        );
      })}
    </ol>
  );
}

function Evaluation({ e }: { e: SlipEvaluation }) {
  return (
    <div className="grid gap-4" data-testid="slip-evaluation">
      <div>
        <div className={cn("slot", e.valid ? "text-ink" : "text-bad")} data-testid="slip-validity">
          {e.valid ? "Valid for research" : "Not valid"}
        </div>
        {e.validation.length > 0 && (
          <ul className="mt-1 grid gap-1 border-l-4 border-bad pl-3 text-sm text-soft" data-testid="slip-validation">
            {e.validation.map((v) => (
              <li key={v}>{v}</li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <div className="text-sm font-semibold text-muted">Joint probability</div>
        {e.joint_prob !== null ? (
          <div data-testid="slip-joint">
            <span className="model num text-2xl font-bold">{fmtPct(e.joint_prob)}</span> <span className="num text-2xs text-faint">{fmtInterval(e.joint_low, e.joint_high) ?? "[—]"}</span>
            <p className="text-2xs text-muted">Model estimate{e.method ? `, ${e.method}` : ""}. Not a price and not an expectation of profit.</p>
          </div>
        ) : (
          <p className="text-sm text-ink" data-testid="slip-joint-unavailable">
            Not available. <span className="text-muted">{e.joint_unavailable_reason ?? "The API returned no joint probability for these legs."}</span>
          </p>
        )}
        {e.legs.some((l) => !l.eligible && l.reason) && (
          <ul className="mt-1 grid gap-0.5 text-2xs text-muted">
            {e.legs
              .filter((l) => !l.eligible && l.reason)
              .map((l) => (
                <li key={l.index}>
                  Leg {l.index + 1}: {l.reason}
                </li>
              ))}
          </ul>
        )}
      </div>
      {e.warnings.length > 0 && (
        <ul className="grid gap-1 border-l-4 border-warn pl-3 text-sm text-soft" data-testid="slip-warnings">
          {e.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
      <div>
        <div className="text-sm font-semibold text-muted">Shared dependencies</div>
        {e.shared_dependencies.length ? (
          <ul className="mt-0.5 grid gap-1 text-sm" data-testid="slip-deps">
            {e.shared_dependencies.map((d) => (
              <li key={`${d.kind}-${d.legs.join("-")}`}>
                <span className="font-semibold text-ink">{DEP_LABEL[d.kind] ?? d.kind}</span> <span className="text-soft">{d.description}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-soft">None reported between these legs.</p>
        )}
      </div>
      <div data-testid="slip-combined">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-semibold text-muted">Combined quote</span>
          {e.combined_quote ? (
            <span className="num font-bold text-ink">
              {e.combined_quote.american !== null ? (e.combined_quote.american > 0 ? `+${e.combined_quote.american}` : e.combined_quote.american) : (e.combined_quote.decimal ?? "—")} <span className="text-2xs font-normal text-muted">{e.combined_quote.book}, {fmtDateTimeET(e.combined_quote.observed_at)}</span>
            </span>
          ) : (
            <span className="slot text-ink" data-testid="slip-combined-label">{e.combined_quote_label || "UNAVAILABLE"}</span>
          )}
        </div>
        {!e.combined_quote && <p className="text-2xs text-muted">No book has published a verified price for this combination. Leg prices are not multiplied into one.</p>}
      </div>
    </div>
  );
}

function SavedSlips({ owner }: { owner: boolean }) {
  const slip = useSlip();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const list = useQuery({ queryKey: ["parlay", "slips"], queryFn: api.parlaySlips, enabled: owner });
  const save = useMutation({
    mutationFn: () => api.parlaySaveSlip({ name: name.trim(), legs: slip.legs }),
    onSuccess: () => {
      setName("");
      void qc.invalidateQueries({ queryKey: ["parlay", "slips"] });
    },
  });
  const del = useMutation({ mutationFn: (id: number) => api.parlayDeleteSlip(id), onSuccess: () => void qc.invalidateQueries({ queryKey: ["parlay", "slips"] }) });
  if (!owner) return <p className="text-sm text-muted">Saving slips is available to the owner account.</p>;
  return (
    <div className="grid gap-3" data-testid="slip-saved">
      <form
        className="flex items-end gap-2"
        onSubmit={(ev) => {
          ev.preventDefault();
          if (name.trim() && slip.legs.length) save.mutate();
        }}
      >
        <label className="grid min-w-0 flex-1 gap-1">
          <span className="text-sm font-semibold text-ink">Slip name</span>
          <input value={name} onChange={(ev) => setName(ev.target.value)} maxLength={80} placeholder="e.g. Early games, points" className="h-11 min-w-0 rounded border border-line-strong bg-bg2 px-3 text-base text-ink placeholder:text-muted md:h-10 md:text-sm" data-testid="slip-name" />
        </label>
        <Button type="submit" disabled={!name.trim() || !slip.legs.length || save.isPending} data-testid="slip-save">
          {save.isPending ? "Saving…" : "Save slip"}
        </Button>
      </form>
      {save.isSuccess && (
        <p role="status" className="text-sm text-ink" data-testid="slip-save-ok">
          Saved “{save.data.name}”.
        </p>
      )}
      {save.error && (
        <p role="alert" className="text-sm text-bad">
          Not saved: {save.error instanceof ApiError ? save.error.message : "the server did not accept it."}
        </p>
      )}
      {list.isSuccess && list.data.length > 0 && (
        <details className="border-t border-line pt-2" data-testid="slip-saved-list">
          <summary className="min-h-[44px] cursor-pointer py-2 text-sm font-semibold text-ink md:min-h-0">Saved slips ({list.data.length})</summary>
          <ul className="mt-1">
            {list.data.map((s) => {
              const legs = s.legs.filter(isSlipLeg);
              return (
                <li key={s.id} className="flex items-center gap-2 border-b border-line py-1.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold text-ink">{s.name}</span>
                    <span className="block text-2xs text-muted">
                      {s.legs.length} {s.legs.length === 1 ? "leg" : "legs"}, saved {fmtDateTimeET(s.created_at)}
                    </span>
                  </span>
                  <Button size="sm" variant="ghost" disabled={!legs.length} onClick={() => slip.replace(legs, `Loaded “${s.name}”.`)} data-testid="slip-load">
                    Load
                  </Button>
                  <Button size="sm" variant="ghost" aria-label={`Delete saved slip ${s.name}`} onClick={() => del.mutate(s.id)} disabled={del.isPending}>
                    Delete
                  </Button>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}

/** The research slip: legs, the API's check of them, and what can be done with it. Never a bet. */
export function SlipPanel({ heading = true, beforeJarvis }: { heading?: boolean; beforeJarvis?: (open: () => void) => void }) {
  const slip = useSlip();
  const me = useMe();
  const jarvis = useJarvisPanel();
  const owner = me.data?.user.role === "owner";
  const refs = slip.legs.map(legRef);
  const ev = useQuery({ queryKey: ["parlay", "evaluate", refs], queryFn: () => api.parlayEvaluate(refs), enabled: refs.length > 0, staleTime: 15_000, placeholderData: (prev) => prev });
  const selIds = slip.legs.map((l) => l.selection_id);
  const allSelections = selIds.length > 0 && selIds.every((x): x is number => x !== null);
  const askJarvis = () => {
    const first = slip.legs[0];
    const sel = slip.legs.find((l) => l.selection_id !== null)?.selection_id ?? undefined;
    const ids = slip.legs.map((l, i) => `${i + 1}. ${l.player_name} ${legLabel(l, teamsOf(l.game_label))} (${l.book}; ${l.selection_id !== null ? `selection ${l.selection_id}` : `observation ${l.market_observation_id}`})`).join("\n");
    const go = () => jarvis.open({ page: "/parlay-builder", game_id: first?.game_id, player_id: first?.player_id ?? undefined, selection_id: sel }, `Explain the research behind this slip and its shared dependencies. Legs:\n${ids}`);
    if (beforeJarvis) beforeJarvis(go);
    else go();
  };
  return (
    <section aria-labelledby={heading ? "slip-title" : undefined} aria-label={heading ? undefined : "Research slip"} className="grid gap-4" data-testid="slip-panel">
      <div className={cn("flex items-baseline justify-between gap-3 pb-1.5", heading ? "border-b-2 border-ink" : "border-b border-line")}>
        {heading && (
          <h2 id="slip-title" className="h-sub">
            Research slip
          </h2>
        )}
        <span className="flex items-baseline gap-4">
          <span className="num text-sm text-muted" data-testid="slip-count">
            {slip.legs.length} {slip.legs.length === 1 ? "leg" : "legs"}
          </span>
          {slip.legs.length > 0 && (
            <button type="button" onClick={slip.clear} className="link min-h-[44px] text-sm md:min-h-0" data-testid="slip-clear">
              Clear all
            </button>
          )}
        </span>
      </div>
      {slip.legs.length === 0 ? (
        <div data-state="empty" data-testid="slip-empty">
          <p className="text-base font-semibold text-ink">No legs yet.</p>
          <p className="mt-1 text-sm text-muted">Add a price from any row. The slip stays while you switch games and is kept in this browser until you clear it.</p>
        </div>
      ) : (
        <>
          <Legs legs={slip.legs} onRemove={slip.remove} />
          <div>
            <h3 className="mb-2 text-sm font-bold text-ink">Slip check</h3>
            {ev.isPending ? <LoadingState label="Checking the slip" /> : ev.isError ? <ErrorState error={ev.error} onRetry={() => void ev.refetch()} title="Could not check the slip" /> : <Evaluation e={ev.data} />}
          </div>
          <div className="grid gap-3 border-t border-line pt-3">
            <div>
              <SaveTicketButton body={{ selection_ids: allSelections ? (selIds as number[]) : [] }} disabled={!allSelections} />
              {!allSelections && (
                <p className="mt-1 text-2xs text-muted" data-testid="slip-ledger-note">
                  A paper ticket needs a model selection of record for every leg; {selIds.filter((x) => x === null).length} of {selIds.length} have none.
                </p>
              )}
            </div>
            <button type="button" onClick={askJarvis} aria-haspopup="dialog" className="inline-flex min-h-[44px] items-center justify-center gap-2 rounded border border-line-strong bg-bg2 px-3 text-sm font-semibold text-ink hover:border-ink md:min-h-0 md:h-9 md:justify-start" data-testid="slip-ask-jarvis">
              <JarvisMark className="h-4 w-4" />
              Ask JARVIS about this slip
            </button>
          </div>
        </>
      )}
      <div className="border-t border-line pt-3">
        <h3 className="mb-2 text-sm font-bold text-ink">Saved slips</h3>
        <SavedSlips owner={owner} />
      </div>
      <p className="text-2xs text-muted">Research and paper testing only. A slip is a list of observations to study; nothing here places or submits anything.</p>
    </section>
  );
}
