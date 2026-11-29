"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isSlipLeg, legLabel, teamsOf, type SlipLeg } from "./model";

/** The unfinished slip lives in this browser only. Storage may be unavailable; the slip then lasts for the visit. */
export const SLIP_KEY = "gizer.parlay.slip.v1";
const MAX_LEGS = 12;

function readStored(): SlipLeg[] {
  try {
    const raw = window.localStorage.getItem(SLIP_KEY);
    if (!raw) return [];
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter(isSlipLeg).slice(0, MAX_LEGS) : [];
  } catch {
    return [];
  }
}

type SlipApi = {
  legs: SlipLeg[];
  restored: boolean;
  has: (key: string) => boolean;
  toggle: (leg: SlipLeg) => void;
  remove: (key: string) => void;
  clear: () => void;
  replace: (legs: SlipLeg[], why: string) => void;
  /** The last change, for the polite live region. */
  message: string;
};
const Ctx = createContext<SlipApi | null>(null);

export function useSlip(): SlipApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("useSlip outside SlipProvider");
  return v;
}

const describe = (l: SlipLeg) => `${l.player_name} ${legLabel(l, teamsOf(l.game_label))}, ${l.book}`;
const count = (n: number) => `${n} ${n === 1 ? "leg" : "legs"}`;

export function SlipProvider({ children }: { children: ReactNode }) {
  const [legs, setLegs] = useState<SlipLeg[]>([]);
  const [restored, setRestored] = useState(false);
  const [message, setMessage] = useState("");
  const loaded = useRef(false);

  useEffect(() => {
    const stored = readStored();
    if (stored.length) {
      setLegs(stored);
      setMessage(`Restored the unfinished slip: ${count(stored.length)}.`);
    }
    loaded.current = true;
    setRestored(true);
  }, []);

  useEffect(() => {
    if (!loaded.current) return;
    try {
      if (legs.length) window.localStorage.setItem(SLIP_KEY, JSON.stringify(legs));
      else window.localStorage.removeItem(SLIP_KEY);
    } catch {
      // storage unavailable: the slip still works for this visit
    }
  }, [legs]);

  const toggle = useCallback((leg: SlipLeg) => {
    setLegs((cur) => {
      if (cur.some((l) => l.key === leg.key)) {
        const next = cur.filter((l) => l.key !== leg.key);
        setMessage(`Removed ${describe(leg)}. Slip has ${count(next.length)}.`);
        return next;
      }
      if (cur.length >= MAX_LEGS) {
        setMessage(`Not added: a slip holds at most ${MAX_LEGS} legs.`);
        return cur;
      }
      const next = [...cur, leg];
      setMessage(`Added ${describe(leg)}. Slip has ${count(next.length)}.`);
      return next;
    });
  }, []);
  const remove = useCallback((key: string) => {
    setLegs((cur) => {
      const leg = cur.find((l) => l.key === key);
      const next = cur.filter((l) => l.key !== key);
      if (leg) setMessage(`Removed ${describe(leg)}. Slip has ${count(next.length)}.`);
      return next;
    });
  }, []);
  const clear = useCallback(() => {
    setLegs([]);
    setMessage("Slip cleared.");
  }, []);
  const replace = useCallback((next: SlipLeg[], why: string) => {
    setLegs(next.slice(0, MAX_LEGS));
    setMessage(`${why} Slip has ${count(Math.min(next.length, MAX_LEGS))}.`);
  }, []);

  const value = useMemo<SlipApi>(() => ({ legs, restored, has: (k) => legs.some((l) => l.key === k), toggle, remove, clear, replace, message }), [legs, restored, toggle, remove, clear, replace, message]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <p role="status" aria-live="polite" className="sr-only" data-testid="slip-live">
        {message}
      </p>
    </Ctx.Provider>
  );
}
