import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { JarvisPanelProvider } from "@/components/jarvis/panel";
import { VersionWatcher } from "@/components/version-watcher";

// The Parlay Builder is a full-screen workspace with its own slim header, outside the app shell.
export const metadata: Metadata = { title: "Parlay Builder" };

export default function ParlayBuilderLayout({ children }: { children: ReactNode }) {
  // useSearchParams (?date=, ?game=) requires a Suspense boundary during prerender.
  return (
    <Suspense fallback={<div className="p-4 text-sm text-muted">Loading…</div>}>
      <VersionWatcher />
      <JarvisPanelProvider>{children}</JarvisPanelProvider>
    </Suspense>
  );
}
