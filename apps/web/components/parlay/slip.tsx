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
import type { SavedSlip, SlipEvaluation } from "@/lib/types";
import { fmtPrice, legLabel, legRef, teamsOf, type SlipLeg } from "./model";
import { ProcessCheck } from "./process-check";
import { useSlip } from "./slip-store";

const DEP_LABEL: Record<string, string> = { same_game: "Same game", same_team: "Same team", same_player: "Same player" };

function Legs({ legs, onRemove }: { legs: SlipLeg[]; onRemove: (k: string) => void }) {
  return (
    <ol data-testid="slip-legs">
      {legs.map((l, i) => {
        const what = l.side ? legLabel(l, teamsOf(l.game_label)) : (l.label ?? "Leg details were not stored");
        return (
          <li key={l.key} className="grid grid-cols-[auto_1fr_auto] gap-x-2.5 border-b border-line py-2.5" data-testid="slip-leg" data-obs-id={l.market_observation_id ?? ""}>
            <span className="num pt-0.5 text-2xs font-bold text-faint">{i + 1}</span>
            <div className="min-w-0">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate text-sm font-bold text-ink">{l.player_name}</span>
                <span className="num shrink-0 text-sm font-bold text-ink">{fmtPrice(l.price_american) ?? "—"}</span>
              </div>
              <div className="text-sm text-soft">{what}</div>
              <div className="mt-0.5 flex flex-wrap gap-x-3 text-2xs text-muted">
                <span>{l.book}</span>
                {l.player_id !== null && <span>{l.game_label}</span>}
                <span className="num">{l.observed_at ? `observed ${fmtTimeET(l.observed_at) ?? "—"}` : l.market_observation_id === null ? "edition quote" : "observation time not kept with a saved slip"}</span>
              </div>
              <div className="text-2xs text-muted">{l.selection_id !== null ? `Model selection #${l.selection_id}` : l.market_observation_id !== null ? `Observation #${l.market_observation_id}` : ""}</div>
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
  const legOf = (sid: number) => e.legs.find((l) => l.selection_id === sid)?.leg;
  const deps = (Object.entries(e.shared_dependencies ?? {}) as [string, { key: string; selection_ids: number[] }[]][]).flatMap(([kind, gs]) => gs.map((g) => ({ kind, g })));
  const unresolved = e.legs.filter((l) => !l.resolved).length;
  return (
    <div className="grid gap-4" data-testid="slip-evaluation">
      <div>
        <div className={cn("text-sm font-semibold", e.all_resolved ? "text-ink" : "text-warn")} data-testid="slip-validity">
          {e.all_resolved ? "Every leg matched a model selection" : `${unresolved} of ${e.n_legs} legs not matched`}
        </div>
        <ul className="mt-1 grid gap-0.5 text-2xs text-muted" data-testid="slip-leg-status">
          {e.legs.map((l) => (
            <li key={l.leg}>
              Leg {l.leg}: {l.resolved ? `${l.label ?? `selection #${l.selection_id}`}${l.prob !== null && l.prob !== undefined ? "" : ", no model probability"}${l.superseded ? " (superseded by a later edition)" : ""}` : (l.reason ?? "not matched")}
              {l.resolved && l.reason ? ` ${l.reason}` : ""}
            </li>
          ))}
        </ul>
      </div>
      <div>
        <div className="text-sm font-semibold text-muted">Joint probability</div>
        {e.joint_available && e.joint_prob !== null ? (
          <div data-testid="slip-joint">
            <span className="model num text-2xl font-bold">{fmtPct(e.joint_prob)}</span> <span className="num text-2xs text-faint">{fmtInterval(e.joint_low, e.joint_high) ?? "[—]"}</span>
            <p className="text-2xs text-muted">Model estimate{e.correlation?.method ? `, ${e.correlation.method}` : ""}. Not a price and not an observed rate.</p>
          </div>
        ) : (
          <div data-testid="slip-joint-unavailable">
            <p className="text-sm text-ink">Not available.</p>
            <ul className="mt-0.5 grid gap-0.5 text-2xs text-muted">
              {(e.joint_unavailable_reasons.length ? e.joint_unavailable_reasons : ["The API returned no joint probability for these legs."]).map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
          </div>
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
        {deps.length ? (
          <ul className="mt-0.5 grid gap-1 text-sm" data-testid="slip-deps">
            {deps.map(({ kind, g }) => (
              <li key={`${kind}-${g.key}`}>
                <span className="font-semibold text-ink">{DEP_LABEL[kind] ?? kind}</span>{" "}
                <span className="text-soft">
                  legs {g.selection_ids.map((sid) => legOf(sid) ?? `#${sid}`).join(", ")}
                  {kind === "same_game" ? ` (${e.legs.find((l) => l.game_id === g.key)?.game_label ?? g.key})` : kind === "same_player" ? ` (${e.legs.find((l) => l.selection_id === g.selection_ids[0])?.subject_name ?? "same player"})` : ""}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-soft">None reported between the matched legs.</p>
        )}
      </div>
      <div data-testid="slip-combined">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-sm font-semibold text-muted">Combined quote</span>
          <span className="slot text-ink" data-testid="slip-combined-label">
            {e.combined_quote ? "Verified quote returned" : e.combined_quote_label || "UNAVAILABLE"}
          </span>
        </div>
        <p className="text-2xs text-muted">{e.combined_quote_note ?? "No verified combined price exists for this slip; leg prices are not multiplied into one."}</p>
      </div>
    </div>
  );
}

/** A saved slip holds only leg references and the API's evaluation snapshot; the legs are rebuilt from that snapshot. */
function legsFromSaved(s: SavedSlip): SlipLeg[] {
  return s.legs.map((ref, i) => {
    const ev = s.snapshot?.legs?.find((l) => l.leg === i + 1);
    const obs = "market_observation_id" in ref ? ref.market_observation_id : null;
    const sel = "selection_id" in ref ? ref.selection_id : (ev?.selection_id ?? null);
    const gl = ev?.game_label ?? ev?.game_id ?? "Game not recorded";
    return {
      key: obs !== null ? `obs-${obs}` : `sel-${sel}`,
      market_observation_id: obs,
      selection_id: sel,
      game_id: ev?.game_id ?? "",
      game_label: gl,
      player_id: null,
      player_name: ev?.subject_name ?? ev?.label ?? (obs !== null ? `Observation #${obs}` : `Selection #${sel}`),
      team_abbr: null,
      market: ev?.market ?? "",
      stat: ev?.market?.startsWith("player_") ? ev.market.slice(7) : null,
      book: ev?.book ?? "Book not recorded",
      side: ev?.side ?? "",
      line: ev?.line ?? null,
      price_american: ev?.price_american ?? null,
      observed_at: null,
      label: ev?.label ?? null,
    };
  });
}

function SavedSlips({ owner }: { owner: boolean }) {
  const slip = useSlip();
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const list = useQuery({ queryKey: ["parlay", "slips"], queryFn: api.parlaySlips, enabled: owner });
  const save = useMutation({
    mutationFn: () => api.parlaySaveSlip({ name: name.trim(), legs: slip.legs.map(legRef) }),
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
          <input value={name} onChange={(ev) => setName(ev.target.value)} maxLength={120} placeholder="e.g. Early games, points" className="h-11 min-w-0 rounded border border-line-strong bg-bg2 px-3 text-base text-ink placeholder:text-muted md:h-10 md:text-sm" data-testid="slip-name" />
        </label>
        <Button type="submit" disabled={!name.trim() || !slip.legs.length || slip.legs.length > 6 || save.isPending} data-testid="slip-save">
          {save.isPending ? "Saving…" : "Save slip"}
        </Button>
      </form>
      {save.isSuccess && (
        <p role="status" className="text-sm text-ink" data-testid="slip-save-ok">
          Saved “{save.data.name}”. A saved slip is a research note, not a paper ticket.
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
            {list.data.map((s) => (
              <li key={s.id} className="flex items-center gap-2 border-b border-line py-1.5">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold text-ink">{s.name}</span>
                  <span className="block text-2xs text-muted">
                    {s.legs.length} {s.legs.length === 1 ? "leg" : "legs"}, saved {fmtDateTimeET(s.created_at)}
                  </span>
                </span>
                <Button size="sm" variant="ghost" disabled={!s.legs.length} onClick={() => slip.replace(legsFromSaved(s), `Loaded “${s.name}”.`)} data-testid="slip-load">
                  Load
                </Button>
                <Button size="sm" variant="ghost" aria-label={`Delete saved slip ${s.name}`} onClick={() => del.mutate(s.id)} disabled={del.isPending}>
                  Delete
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** The research slip: legs, the API's check of them, and what can be done with it. Never a bet. */
export function SlipPanel({ heading = true, beforeJarvis, onOpenMySlips }: { heading?: boolean; beforeJarvis?: (open: () => void) => void; onOpenMySlips?: () => void }) {
  const slip = useSlip();
  const me = useMe();
  const jarvis = useJarvisPanel();
  const owner = me.data?.user.role === "owner";
  const refs = slip.legs.map(legRef);
  const tooMany = refs.length > 6;
  const ev = useQuery({ queryKey: ["parlay", "evaluate", refs], queryFn: () => api.parlayEvaluate(refs), enabled: refs.length > 0 && !tooMany, staleTime: 15_000, placeholderData: (prev) => prev });
  // While a changed slip is being checked, the query still holds the answer for the previous legs (kept so the panel
  // does not jump). That answer is about a different slip: nothing is saved, estimated or sent to JARVIS from it.
  const checked = ev.data && !ev.isPlaceholderData ? ev.data : undefined;
  // A paper ticket is made from the selections the API matched, only when every leg matched one.
  const selIds = checked && checked.n_legs === refs.length && checked.all_resolved ? checked.legs.map((l) => l.selection_id).filter((x): x is number => typeof x === "number") : [];
  const ledgerOk = selIds.length === refs.length && refs.length > 0;
  const askJarvis = () => {
    const first = slip.legs[0];
    const sels = checked?.legs.map((l) => l.selection_id).filter((x): x is number => typeof x === "number") ?? [];
    const lines = slip.legs.map((l, i) => `${i + 1}. ${l.player_name} ${legLabel(l, teamsOf(l.game_label))} (${l.book}; ${l.market_observation_id !== null ? `observation ${l.market_observation_id}` : `selection ${l.selection_id}`}${checked?.legs[i]?.selection_id ? `, matched selection ${checked.legs[i]?.selection_id}` : ""})`).join("\n");
    const go = () => jarvis.open({ page: "/parlay-builder", game_id: first?.game_id || undefined, player_id: first?.player_id ?? undefined, selection_id: sels[0] ?? first?.selection_id ?? undefined }, `Explain the research behind this slip and its shared dependencies. Legs:\n${lines}`);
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
            {tooMany ? (
              <p className="border-l-4 border-warn pl-3 text-sm text-soft">The API checks slips of one to six legs. Remove {refs.length - 6} to check this one.</p>
            ) : ev.isPending || ev.isPlaceholderData ? (
              <LoadingState label="Checking the slip" />
            ) : ev.isError ? (
              <ErrorState error={ev.error} onRetry={() => void ev.refetch()} title="Could not check the slip" />
            ) : (
              <Evaluation e={ev.data} />
            )}
          </div>
          <div className="border-t border-line pt-3">
            <ProcessCheck legs={slip.legs} owner={owner} onOpenMySlips={onOpenMySlips} />
          </div>
          <div className="grid gap-3 border-t border-line pt-3">
            <div>
              <SaveTicketButton body={{ selection_ids: ledgerOk ? selIds : [] }} disabled={!ledgerOk} />
              {!ledgerOk && (
                <p className="mt-1 text-2xs text-muted" data-testid="slip-ledger-note">
                  A paper ticket needs every leg to match a model selection of record{checked ? `; ${checked.legs.filter((l) => !l.resolved).length} of ${checked.n_legs} do not` : ""}.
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
