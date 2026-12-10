"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState, type ReactNode } from "react";
import { ApiError } from "@/lib/api";

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            refetchOnWindowFocus: false,
            retry: (count, error) => {
              // Client errors (401/403/404/409...) will not fix themselves; only retry transport/5xx once.
              if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
              return count < 1;
            },
          },
          mutations: { retry: false },
        },
      }),
  );
  // An installed app is not reloaded when it is reopened: the page from last night is simply shown again, with
  // "today" still meaning yesterday. When the app comes back into view on a new Eastern date, or after ten minutes
  // away, everything on screen is read again.
  useEffect(() => {
    const etDate = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
    let seenDate = etDate();
    let hiddenAt: number | null = null;
    const onShow = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      const today = etDate();
      if (today !== seenDate || away > 10 * 60_000) {
        seenDate = today;
        void client.invalidateQueries();
      }
    };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("pageshow", onShow);
    return () => {
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("pageshow", onShow);
    };
  }, [client]);
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
