"use client";

import { useEffect, useState } from "react";

/**
 * Installable app (Project Pocket, D-047): registers the service worker and tells the owner when the phone has no
 * connection. The worker stores only the app's own versioned files and an offline page (public/sw.js); it never
 * stores an API response. While offline, whatever is on screen was loaded earlier, so it is labelled as not current.
 */
export function Pwa() {
  const [offline, setOffline] = useState(false);
  const [since, setSince] = useState<string | null>(null);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    // Registered after load so it never competes with the first paint. A failed registration changes nothing else.
    const register = () => void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
    if (document.readyState === "complete") register();
    else {
      window.addEventListener("load", register, { once: true });
      return () => window.removeEventListener("load", register);
    }
  }, []);

  useEffect(() => {
    const stamp = () => new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/New_York" }).format(new Date());
    const on = () => {
      setOffline(false);
      setSince(null);
    };
    const off = () => {
      setOffline(true);
      setSince(stamp());
    };
    if (!navigator.onLine) off();
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);

  if (!offline) return null;
  return (
    <div role="status" className="sticky top-0 z-[60] border-b-2 border-warn bg-bg2 px-[var(--gutter)] py-2 pt-[max(0.5rem,env(safe-area-inset-top))] text-sm text-soft" data-testid="offline-banner">
      <span className="slot mr-2 text-warn">Offline</span>
      No connection since {since ?? "just now"} ET. Scores, prices and research on this screen were loaded earlier and are not current.
    </div>
  );
}
