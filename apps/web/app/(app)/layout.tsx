import { Suspense, type ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { Brand } from "@/components/shell/brand";
import { VersionWatcher } from "@/components/version-watcher";

/**
 * What the server sends before the script runs: the top bar with the brand, at the real bar height, so the first
 * paint is the app's own frame and nothing jumps when the shell takes over (Project Pocket, performance).
 */
function ShellFallback() {
  return (
    <div className="flex min-h-screen flex-col" data-testid="shell-fallback">
      <header className="border-b border-line bg-bg2 pt-[env(safe-area-inset-top)]">
        <div className="flex h-[var(--bar-h)] items-center px-[var(--gutter)]">
          <Brand />
        </div>
      </header>
      <p role="status" className="px-[var(--gutter)] pt-4 text-sm text-muted">
        Loading…
      </p>
    </div>
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  // useSearchParams (the ?date= context) requires a Suspense boundary during prerender.
  return (
    <Suspense fallback={<ShellFallback />}>
      <VersionWatcher />
      <AppShell>{children}</AppShell>
    </Suspense>
  );
}
