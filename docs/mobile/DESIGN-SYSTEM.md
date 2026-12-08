# GIZER NBA on a phone — Project Pocket design system

Status: IMPLEMENTED on `feature/project-pocket`, 2026-12-08 (what is done and what is open: section 7). Decision: D-047.
This file extends `docs/design/DESIGN-SYSTEM.md` (Courtside) for screens below 1024px. Tokens, type, colour and the
prohibited patterns are Courtside's and are not repeated here. Where the two files disagree about a phone, this one
wins; `CLAUDE.md` wins over both.

## 1. The idea

The desktop is a research terminal: everything visible, a sidebar of 27 entries. The phone is the same box score
and the same research desk, read one-handed on a couch during a game. So the phone answers four questions in this
order and puts everything else one tap further away:

1. What is on tonight, and what is the score?
2. What did today's research say?
3. Let me build a slip.
4. Let me ask JARVIS.

Same data, same URLs, same components where they fit. Only the shell and the arrangement change.

## 2. Shell

```
┌──────────────────────────────┐  sticky, 56px + top inset
│ GIZER NBA        search  Ask │
├──────────────────────────────┤  only on pages that read the slate date
│ ‹  Tue, Dec 8, 2026 ▾  ›     │
├──────────────────────────────┤  only on Home, Today's Games, live pages
│ Scores   Yest  Today  Tom  ⌃ │
│ DET —  │ BOS —  │ LAL 107    │
├──────────────────────────────┤
│                              │
│   page content, full width,  │
│   16px gutters               │
│                              │
├──────────────────────────────┤  fixed, 64px + bottom inset
│ Home  Games Builder JARVIS More
└──────────────────────────────┘
```

| Part | Rule | Code |
|---|---|---|
| Top bar | Sticky at every width. Phone: brand, search, Ask JARVIS (opens the panel with the page as context). No Builder button: it is a tab. | `components/shell/app-shell.tsx` |
| Date row | Shown on a phone only where the page reads `?date=` (`phoneShowsDate`). It scrolls with the page. | `lib/pocket-nav.ts` |
| Scoreboard strip | Shown on a phone only on Home, Today's Games and the live pages (`phoneShowsStrip`). Still collapsible. | `lib/pocket-nav.ts` |
| Tab bar | Exactly five: Home `/`, Games `/games`, Builder `/parlay-builder`, JARVIS `/jarvis`, More. 64px tall, 22px icons, 13px labels. Current tab: 3px ink top rule and bold label. The Games tab carries the live dot while a game is in progress. | `components/shell/bottom-nav.tsx` |
| Section ownership | A tab stays lit anywhere inside its section (`pocketTab`): Home owns Top Picks and Daily Editions; Games owns live, lineups, matchups, injuries; Builder owns both builders, parlay research, tickets and player props; everything else lights More. | `lib/pocket-nav.ts` |
| More | A bottom sheet, one column, 48px rows, sticky group headings: Research, Games, Player Intelligence, Knowledge, Market Watch, Performance, System. Every page that is not a tab is listed once, with the name it has in the sidebar. Account and Log out at the end. | `bottom-nav.tsx`, `MORE_GROUPS` |
| Keyboard | While the on-screen keyboard is up the tab bar is hidden and `<html data-kb="1">` zeroes `--tabbar-total`, so a composer or slip bar sits on the keyboard. | `useKeyboardOpen` |
| Safe areas | Top bar pads `env(safe-area-inset-top)`; tab bar pads `env(safe-area-inset-bottom)`. | |

### Layout variables

| Variable | Below 1024px | From 1024px | Keyboard up |
|---|---|---|---|
| `--tabbar-h` | 64px | 0 | 0 |
| `--tabbar-total` | 64px + bottom inset | 0 | 0 |
| `--chrome-h` | measured height of top bar + date row + strip | same | same |

Rules:
* Nothing except the tab bar is fixed at `bottom-0` below 1024px. A fixed bar (the slip bar, the Research Builder
  drawer) sits at `bottom-[var(--tabbar-total)]`.
* A full-height page (JARVIS) is `100dvh - var(--chrome-h) - var(--tabbar-total)` minus its own padding. Never
  `100vh`, and no `min-height` larger than a small phone has left (320px is the floor used).
* Page content ends with at least `--tabbar-total` + 16px of bottom padding (the footer provides it in the shell).

## 3. Touch and type

* Buttons, tabs, row actions, sheet rows, steppers: at least 44 x 44 CSS px. Inline text links inside a sentence are
  exempt. Checkboxes get a 44px label hit area even when the box is 20px.
* 8px minimum between adjacent targets.
* Body 16px, dense rows 15px, floor 13px (unchanged from Courtside). Inputs are 16px so iOS does not zoom.
* No hover-only information: anything in a `title` attribute that matters gets a visible line or a tap-to-open note.
* One-hand reach: primary actions go in the bottom third (tab bar, slip bar, sheet action row). The top bar holds
  only things used occasionally.

## 4. Patterns (the target for milestones 2 to 5)

| Need | Phone pattern | Not |
|---|---|---|
| A table of more than four columns | Compact row: identity, the one number that matters, one status; tap or chevron expands the rest in place. Or a detail screen. | Label/value stacks of every column; whole-page sideways scroll |
| A table that must stay a grid (box score, game log) | Sticky first column inside its own labelled, focusable, horizontally scrolling region, with a fade at the edge that still has content | `overflow-hidden` clipping |
| Filters | `ui/filter-sheet.tsx`: one "Filters" button with a count, opening a bottom sheet with Reset and Apply; active filters as removable labels beside it; the page keeps its search field (and at most one switch) outside the sheet | A permanent filter panel above the list |
| A long explanation | `ui/clamp.tsx`: two lines, then "Read more" (below 768px). `PageHeader` does this for every page intro | A paragraph above the first row of content |
| A row of tabs that overflows | Horizontal scroll with an edge fade and the current tab scrolled into view | A hidden scrollbar and a clipped word |
| The research slip | A bar above the tab bar; a chevron lists the legs above the bar without a dialog, so markets stay usable and a leg can be removed in place; "Review" opens the full-screen review | A full-screen dialog as the only state |
| Data that arrives after the page | Reserve its height (a `min-h` with a sentence in it) and keep the footer below the first screen, so nothing visible moves when it lands | A line that appears and pushes the list down |
| A short link or a checkbox in a list | `.tap-y` on the link (44px hit area, layout unchanged); a `label` around the checkbox (44px tall on touch) | A 20px target |
| JARVIS | Full height between top bar and tab bar; composer pinned to the bottom, on the keyboard when it is up; Enter inserts a line, the Send button sends; no forced scroll while the owner is reading up the thread | A fixed-height box inside a scrolling page |

Overlays stay on Radix Dialog (`ui/sheet.tsx`). No new sheet, gesture or animation dependency without a
`docs/DECISIONS.md` entry (D-047 adds none).

## 5. Motion

Sheet open and close, the live dot, the loading bar. Nothing decorative; all of it stops under
`prefers-reduced-motion`. Page transitions are the browser's own: predictable back navigation matters more than a
slide.

## 6. Honesty on a small screen

Shrinking the page must not drop the labels that keep the product honest. On a phone these still appear, in the
status slot: polled-observation time, "Projected, not official", "Model estimate" (orange), "Paper research only",
stale and delayed states, sample sizes beside any historical frequency. A compact row may move them into the
expanded part only when the collapsed row shows no number they qualify.

## 7. Milestones

State on 2026-12-08 (`feature/project-pocket`). Evidence for every "done" is in `TEST-REPORT.md`.

| # | Scope | Done | Open |
|---|---|---|---|
| 1 | Shell | Five tabs, sticky top bar, date and strip only where used, More in one column, keyboard and safe-area variables, builder inside the tab bar | Notifications and account in the phone top bar |
| 2 | JARVIS | Fills the screen; Return is a new line on touch and Send sends; follows an answer only at the bottom; fits 320px | History drawer review, copy control, tables in answers |
| 3 | Home and Top Picks | Two-line intros with "Read more" on every page; Home jump bar; Top Picks shows picks on the first screen | Compact slate and edition status above the hero; expandable pick rows |
| 4 | Builder | Slip bar with three states (bar, legs in place, full review); grid scrolls in its own region on tablets | Step flow, compact market rows, slip usable from other pages |
| 5 | Games | Nothing new (the sticky score header already existed) | Swipe between games; lighter default tab |
| 6 | Tables, filters, touch | Filter sheet with Reset, Apply and removable labels on Player Props; 44px hit areas for checkboxes, short links and short tabs; touch sizing up to 1023px | Filter sheet on Kalshi, Minutes, Results; compact expandable rows for wide tables |
| 7 | Installable app | Service worker (app files and offline page only), offline page, offline banner, install guide, opens on Home | Verification on a physical iPhone and Android phone |
| 8 | Performance | Charts loaded on demand, top bar in the server HTML, reserved heights; lab LCP and CLS inside target on the six pages measured | Field measurement; INP; the chart-heavy pages |

A milestone's open items ship the same way: rendered checks at 320, 390 and 430px in Chromium and WebKit, then the
owner's approval of before-and-after screenshots.
