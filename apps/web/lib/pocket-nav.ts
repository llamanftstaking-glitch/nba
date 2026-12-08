import { ALL_PAGES, type NavItem } from "./nav";

/**
 * Project Pocket (D-047): how the phone shell groups the existing pages. Nothing here adds, removes or renames a
 * URL; the desktop sidebar (lib/nav.ts NAV_GROUPS) is untouched. A phone has five destinations: four tabs and More.
 */
export type PocketTab = "home" | "games" | "builder" | "jarvis" | "more";

const under = (pathname: string, root: string) => pathname === root || pathname.startsWith(`${root}/`);

/** Sections that light a tab when the owner is somewhere inside them. Anything else belongs to More. */
const OWNED: [PocketTab, string[]][] = [
  ["jarvis", ["/jarvis"]],
  ["builder", ["/parlay-builder", "/builder", "/parlays", "/tickets", "/player-props"]],
  ["games", ["/games", "/live", "/lineups", "/matchups", "/injuries"]],
  ["home", ["/picks", "/research/daily"]],
];

export function pocketTab(pathname: string): PocketTab {
  if (pathname === "/") return "home";
  for (const [tab, roots] of OWNED) if (roots.some((r) => under(pathname, r))) return tab;
  return "more";
}

/** The tab a bottom-bar link stands for. */
export const TAB_OF_HREF: Record<string, PocketTab> = { "/": "home", "/games": "games", "/parlay-builder": "builder", "/jarvis": "jarvis" };

/** Phones show the slate date control only where the page reads it. */
const DATE_ROOTS = ["/games", "/picks", "/player-props", "/lineups", "/parlays", "/injuries", "/research/daily", "/minutes", "/matchups", "/kalshi-intelligence", "/builder", "/exposure", "/markets", "/simulations", "/live"];
export const phoneShowsDate = (pathname: string) => pathname === "/" || DATE_ROOTS.some((r) => under(pathname, r));

/** Phones show the scoreboard strip on Home, the slate and the live pages; a game page has its own score header. */
export const phoneShowsStrip = (pathname: string) => pathname === "/" || pathname === "/games" || under(pathname, "/live");

const page = (href: string): NavItem => {
  const hit = ALL_PAGES.find((p) => p.href === href);
  if (!hit) throw new Error(`pocket-nav: ${href} is not a navigation destination`);
  return hit;
};

/**
 * The More screen: every destination that is not itself a tab, in the order a phone user looks for it.
 * Labels and icons come from lib/nav.ts so a page has one name everywhere.
 */
export const MORE_GROUPS: { title: string; items: NavItem[] }[] = [
  { title: "Research", items: ["/picks", "/player-props", "/research/daily", "/parlays", "/parlays/same-game", "/builder", "/tickets", "/results"].map(page) },
  { title: "Games", items: ["/live", "/lineups", "/injuries", "/matchups", "/live/following", "/live/research-tracker"].map(page) },
  { title: "Player Intelligence", items: ["/players", "/minutes", "/players/compare", "/players/history", "/teams"].map(page) },
  { title: "Knowledge", items: ["/cortex"].map(page) },
  { title: "Market Watch", items: ["/kalshi-intelligence", "/markets", "/exposure"].map(page) },
  { title: "Performance", items: ["/performance", "/simulations", "/backtesting", "/research-lab", "/models"].map(page) },
  { title: "System", items: ["/agents", "/data-health", "/admin", "/admin/ai-budget", "/settings"].map(page) },
];
