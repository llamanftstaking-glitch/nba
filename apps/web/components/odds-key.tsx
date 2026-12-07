"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { fmtDateTimeET } from "@/lib/format";

/**
 * Owner enters the free Odds API key once (D-045). The key is sent to the server, checked with a no-cost request,
 * stored encrypted, and never shown again: this panel only ever displays whether a key is configured.
 */
export function OddsKeyPanel() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["odds-key"], queryFn: api.oddsKeyStatus, retry: false });
  const [value, setValue] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = useMutation({
    mutationFn: (k: string) => api.oddsKeySave(k),
    onSuccess: (d) => {
      setValue("");
      setMsg({ ok: true, text: d.message ?? "Saved." });
      qc.setQueryData(["odds-key"], d);
      void qc.invalidateQueries({ queryKey: ["settings"] });
    },
    onError: (e: unknown) => {
      setValue("");
      setMsg({ ok: false, text: e instanceof Error ? e.message : "The key was not saved." });
    },
  });
  const del = useMutation({
    mutationFn: () => api.oddsKeyDelete(),
    onSuccess: (d) => {
      setMsg({ ok: true, text: d.message ?? "Removed." });
      qc.setQueryData(["odds-key"], d);
      void qc.invalidateQueries({ queryKey: ["settings"] });
    },
  });
  if (q.isError) {
    return <p className="text-sm text-muted">Only the owner account can view or change provider keys.</p>;
  }
  const s = q.data;
  return (
    <div className="space-y-4" data-testid="odds-key">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <div className="text-base font-semibold text-ink">The Odds API (FanDuel and other US books)</div>
          <p className="text-sm text-muted">Free plan, {s?.monthly_quota ?? 500} credits a month. Prices are fetched only when you tap “Fetch FanDuel prices” in the Parlay Builder; it can never exceed the free credits.</p>
        </div>
        <span className={s?.configured ? "text-sm font-semibold text-ink" : "text-sm font-semibold text-warn"} data-testid="odds-key-state">
          {!s ? "Checking…" : s.configured ? (s.source === "environment" ? "Connected (server environment)" : "Connected") : "Not connected"}
        </span>
      </div>
      {s?.configured && s.source === "settings" && (
        <p className="text-sm text-soft" data-testid="odds-key-meta">
          Saved {fmtDateTimeET(s.set_at) ?? ""}{s.set_by ? ` by ${s.set_by}` : ""}. The key is stored encrypted and is never shown again.
        </p>
      )}
      {s?.source !== "environment" && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            setMsg(null);
            if (value.trim()) save.mutate(value.trim());
          }}
        >
          <label className="min-w-0 flex-1 basis-64">
            <span className="mb-1 block text-sm font-medium text-ink">{s?.configured ? "Replace the key" : "Paste your key"}</span>
            <input
              type="password"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              inputMode="text"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              className="h-11 w-full rounded border border-line-strong bg-bg2 px-3 text-base text-ink"
              aria-describedby="odds-key-help"
              data-testid="odds-key-input"
            />
          </label>
          <Button type="submit" disabled={!value.trim() || save.isPending} data-testid="odds-key-save">
            {save.isPending ? "Checking…" : "Save key"}
          </Button>
          {s?.configured && (
            <Button type="button" onClick={() => del.mutate()} disabled={del.isPending} data-testid="odds-key-delete">
              Remove
            </Button>
          )}
        </form>
      )}
      <p id="odds-key-help" className="text-xs text-muted">
        The key is checked with a no-cost request before it is saved. It goes only to this server and The Odds API, is stored encrypted, and is never displayed, logged or given to JARVIS.
      </p>
      {msg && (
        <p role="status" className={msg.ok ? "text-sm font-semibold text-ink" : "text-sm font-semibold text-bad"} data-testid="odds-key-msg">
          {msg.text}
        </p>
      )}
    </div>
  );
}
