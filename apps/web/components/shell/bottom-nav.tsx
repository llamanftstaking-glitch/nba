"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQuery } from "@tanstack/react-query";
import { LogOut, Menu, X } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { DLink } from "@/lib/date";
import { MOBILE_NAV, isActive } from "@/lib/nav";
import { MORE_GROUPS, TAB_OF_HREF, pocketTab } from "@/lib/pocket-nav";
import { Button } from "@/components/ui/button";
import { LiveDot } from "@/components/live/common";
import { useReturnFocus } from "@/components/ui/sheet";
import { useScoreboard } from "@/lib/live";

export function LogoutButton({ className }: { className?: string }) {
  const m = useMutation({
    mutationFn: api.logout,
    onSettled: () => {
      window.location.assign("/login");
    },
  });
  return (
    <Button className={className} onClick={() => m.mutate()} disabled={m.isPending} data-testid="logout">
      <LogOut className="h-4 w-4" aria-hidden />
      {m.isPending ? "Signing out…" : "Log out"}
    </Button>
  );
}

/**
 * True while the on-screen keyboard is up. The visual viewport shrinks and the layout viewport does not, so the
 * difference is the keyboard. The tab bar steps aside then, and `data-kb` on <html> zeroes `--tabbar-total` so a
 * sticky composer or a slip bar sits directly on the keyboard.
 */
function useKeyboardOpen(): boolean {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const read = () => {
      // Pinch-zoom shrinks the visual viewport too; only an unzoomed page that lost height has a keyboard on it.
      const up = vv.scale <= 1.01 && window.innerHeight - vv.height > 140;
      setOpen(up);
      if (up) document.documentElement.dataset.kb = "1";
      else delete document.documentElement.dataset.kb;
    };
    read();
    vv.addEventListener("resize", read);
    vv.addEventListener("scroll", read);
    return () => {
      vv.removeEventListener("resize", read);
      vv.removeEventListener("scroll", read);
      delete document.documentElement.dataset.kb;
    };
  }, []);
  return open;
}

function GamesLiveDot() {
  const q = useScoreboard();
  return (q.data?.live_count ?? 0) > 0 ? <LiveDot className="absolute -right-2 -top-0.5" /> : null;
}

/**
 * The phone and tablet tab bar (Project Pocket, D-047): Home, Games, Builder, JARVIS and More. A tab stays lit
 * anywhere inside its section. More lists every other page in one column; no page is reachable only by URL.
 */
export function BottomNav() {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const keyboard = useKeyboardOpen();
  const me = useQuery({ queryKey: ["auth", "me"], queryFn: api.me, staleTime: 5 * 60_000 });
  const menuReturnFocus = useReturnFocus(menuOpen);
  useEffect(() => setMenuOpen(false), [pathname]);
  const current = pocketTab(pathname);
  const tab = "relative grid h-16 content-center justify-items-center gap-[3px] border-t-[3px] text-2xs";
  const on = "border-ink font-bold text-ink";
  const off = "border-transparent font-medium text-muted";

  return (
    <>
      <nav className={cn("fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-line bg-bg2 pb-[env(safe-area-inset-bottom)] lg:hidden", keyboard && "hidden")} aria-label="Primary mobile" data-testid="bottom-nav">
        {MOBILE_NAV.map((item) => {
          const active = TAB_OF_HREF[item.href] === current;
          const Icon = item.icon;
          return (
            <DLink key={item.href} href={item.href} aria-current={active ? (pathname === item.href ? "page" : "true") : undefined} data-tab={TAB_OF_HREF[item.href]} className={cn(tab, active ? on : off)}>
              <span className="relative">
                <Icon className="h-[22px] w-[22px]" aria-hidden />
                {item.href === "/games" && <GamesLiveDot />}
              </span>
              {item.label}
            </DLink>
          );
        })}
        <button type="button" onClick={() => setMenuOpen(true)} aria-haspopup="dialog" aria-expanded={menuOpen} data-tab="more" className={cn(tab, current === "more" ? on : off)} data-testid="more-button">
          <Menu className="h-[22px] w-[22px]" aria-hidden />
          More
        </button>
      </nav>

      <Dialog.Root open={menuOpen} onOpenChange={setMenuOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-ink/40" />
          <Dialog.Content aria-describedby={undefined} onCloseAutoFocus={menuReturnFocus} className="fixed inset-x-0 bottom-0 z-50 flex max-h-[92dvh] flex-col rounded-t bg-bg2 pb-[env(safe-area-inset-bottom)] shadow-overlay focus:outline-none" data-testid="more-sheet">
            <div className="flex items-center justify-between gap-3 border-b-2 border-ink py-1.5 pl-4 pr-1.5">
              <Dialog.Title className="h-sub">More</Dialog.Title>
              <Dialog.Close aria-label="Close" className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded text-ink hover:bg-raised" data-testid="sheet-close">
                <X className="h-5 w-5" aria-hidden />
              </Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-4">
              {MORE_GROUPS.map((g) => (
                <section key={g.title} data-nav-group={g.title} aria-label={g.title}>
                  <h2 className="sticky top-0 z-10 border-b border-rule-2 bg-bg2 pb-1 pt-4 text-sm font-bold text-ink">{g.title}</h2>
                  <ul>
                    {g.items.map((item) => {
                      const active = isActive(pathname, item.href);
                      const Icon = item.icon;
                      return (
                        <li key={item.href} className="border-b border-line">
                          <DLink href={item.href} onClick={() => setMenuOpen(false)} aria-current={active ? "page" : undefined} data-nav-href={item.href} className={cn("flex min-h-[48px] items-center gap-3 border-l-4 pl-2 text-base", active ? "border-ink bg-raised font-bold text-ink" : "border-transparent text-ink")}>
                            <Icon className={cn("h-[18px] w-[18px] shrink-0", active ? "text-ink" : "text-faint")} aria-hidden />
                            <span className="min-w-0 truncate">{item.label}</span>
                          </DLink>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-5">
                <span className="min-w-0 break-all text-sm text-muted">{me.data ? `${me.data.user.email}, ${me.data.user.role}` : ""}</span>
                <LogoutButton />
              </div>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
