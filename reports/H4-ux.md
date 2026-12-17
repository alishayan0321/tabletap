# H4 — UX Hunter report (TableTap v5)

**Agent:** H4 UX Hunter · **Phase:** 3 · **Run:** 2026-12-17, final run 22:24 (Asia/Karachi)
**Target:** `C:\Users\alish\Downloads\New folder\tabletap` — Local Mode through `tests/serve.mjs`
**Tooling:** real headless Chromium through the cached Playwright 1.57 (`channel: "chrome"`; the cached headless-shell revision for 1.57 is not installed on this machine, so system Chrome 159.0.8154.59 is used — same engine family, protocol-compatible).
**Script:** `tests/h4-ux.test.mjs` + `tests/h4-helpers.mjs` → **every number in this report is printed by that script.** Run: `node tests/h4-ux.test.mjs`.
**Screenshots:** `screenshots/h4-01…h4-06` (390×844 customer, 1280×900 and 390×844 counter).

**Snapshot measured** (files changed at 22:13 while the run was in progress, so the numbers below are the *post-edit* state):

| file | sha256 (first 16) | mtime |
|---|---|---|
| `styles.css` | `D35E2C68C603BDD9` | 22:13:37 |
| `customer.js` | `643A001EED9995F8` | 22:13:22 |
| `counter.js` | `9C476CAD52D79748` | 21:58:31 |

## Result summary

| | value |
|---|---|
| Checks executed | **193** |
| PASS | **186** |
| FAIL (rows) | **7** — four distinct findings: 1 major + 3 minor |
| Critical | 0 |
| NOT RUN | real soft keyboard (no mobile OS), screen reader, real touch/NFC hardware, `.sync-badge[data-sync="reconnecting"]` pulse (Local Mode never reconnects) |

The seven failing rows are: tap targets on the customer menu (same defect ×4 viewports), dialog Tab cycle (1), KPI label clipping at 768 (1), kitchen-ticket quantity line (1).

## Measured matrix

| Area | Viewport | Measured | Status |
|---|---|---|---|
| Customer horizontal overflow, menu | 360/390/768/1280 | `scrollWidth == innerWidth` (360/360, 390/390, 768/768, 1280/1280) | PASS |
| Customer overflow with `#item-sheet` open | 360/390/768/1280 | 360/390/768/1280 — no growth | PASS |
| Customer overflow with `#review-sheet` open | 360/390/768/1280 | 360/390/768/1280 — no growth | PASS |
| `#item-sheet` fits viewport | 360/390/768/1280 | 336×666 (y 37); 366×747.8 (y 48.1); 480×746.3 (y 76.8/138.8) — all inside | PASS |
| `#review-sheet` fits viewport | 360/390/768/1280 | 336×666 (y 37); 366×678 (y 83); 480×622.5 | PASS |
| Bottom bar vs last content | 360/390/768/1280 | barTop 665 vs lastBottom 603.6; 769 vs 708.3; 949 vs 888.3; 825 vs 764.3 | PASS |
| `.customer-shell` padding-bottom | 360/390/768/1280 | `132px` in every viewport | PASS |
| `#btn-begin-order` inside viewport | 360/390/768/1280 | 360: x66→349, y678→728; 390: x79.5→373.4; 768: 225.9→605; 1280: 481.9→861 | PASS |
| `#btn-begin-order` label not clipped | 360/390/768/1280 | `scrollWidth == clientWidth` (281/292/377/377) | PASS |
| Customer tap targets ≥44×44 | 360/390/768/1280 | **18/45 below 44** — `.menu-card-title` 297.2×24 (360), 324.8×24 (390), 406×24 (768/1280) | **FAIL** |
| Item-sheet tap targets | 360/390/768/1280 | 0/10 below 44 (close × 44×44, steppers 44×44) | PASS |
| Review-sheet tap targets | 360/390/768/1280 | 0/5 below 44 | PASS |
| Keyboard Tab order + `:focus-visible` | 390 | 6 stops, all 2 px solid accent; no body stop; no clickable non-button elements | PASS |
| Dialog Tab trap — no background control | 390 | 15 Tabs, 0 background controls focused | PASS |
| Dialog Tab trap — clean cycle | 390 | 1 stop on `BODY` between `#item-add-btn` and `#item-sheet-close-x` | **FAIL** |
| Arrow keys on modifier radio | 390 | Regular → Large, price recalculated | PASS |
| Escape closes sheet, focus returns | 390 | activeElement = `menu-card-title` "Flat White", 2 px ring | PASS |
| Tab → note → Add → cart | 390 | note reached, **8/100** typed, Add activated, cart "1 item" | PASS |
| Tab → Begin Order; Enter; Esc returns | 390 | activeElement `#btn-begin-order` ("Begin Order • Rs. 450") | PASS |
| Reduced motion: `.btn` transition | 390 | `1e-06s` = 0.001 ms (normal baseline 0.14 s) | PASS |
| Reduced motion: ready banner | 390 | `animation-name: none`, duration `0s`, iterations 1 (normal: `ready-glow` 1.9 s infinite) | PASS |
| Reduced motion: waiter call | 390 | `animation-name: none`, duration `0s` (normal: `waiter-ring` 1.5 s infinite) | PASS |
| Reduced motion: functionality intact | 390 | banner text shown, tracker card present | PASS |
| Long item note (maxlength 100) | 360/390/768/1280 | typed 130 → stored 100, counter `100/100`, `maxlength="100"` | PASS |
| Long kitchen note (maxlength 200) | 360/390/768/1280 | typed 236 → stored 200, counter `200/200` | PASS |
| Note wrapping, review line | 360/390/768/1280 | `scrollWidth == clientWidth` (136/166/264/264), inside `.review-line` | PASS |
| Note wrapping, tracker card | 360/390/768/1280 | 225/253/334/334, inside `.order-card` | PASS |
| Note wrapping, counter ticket | 390 | item note 310/310; kitchen note 307/310; both inside the 340-wide ticket | PASS |
| History row meta + lines wrap | 390 | 336/336 both, inside `.history-row` (366) | PASS |
| Kitchen ticket qty/name on one line | 390 | qty bottom **2618**, name top **2619** → stacked | **FAIL** |
| Empty tracker / search / history | 360–1280 | all visible with text; no overflow | PASS |
| Empty board columns (wide) | 1280 | New hidden (1 ticket), Preparing/Ready `.column-empty` visible with text | PASS |
| Colour-only meaning: badges | 360–1280 | `free=Free×11; pending=Pending×1` on counter; `free=Free×12; reserved=Reserved×1` on customer | PASS |
| Colour-only meaning: waiter/timer/picker | 390 | waiter `Need Help` + `Acknowledge` (114×44); timer `timer-ok` + `0:00`; picker 12 cards, `Free`/`Occupied` text | PASS |
| Contrast, customer surfaces | 390 | body 16.35; menu desc 10.91; muted 7.18; field label 10.99; hint 6.67; char count 6.67; modifier price **6.17**; tag 11.09; primary token pair **9.59** (computed sampling invalid on the gradient) | PASS |
| Contrast, counter surfaces | 390 | kpi label 6.62; kpi value 16.24; subtitle 7.18; clock 9.79; history meta 10.91; history lines 6.62; history badge 10.62; table dwell 11.07 | PASS |
| Kitchen tabs / columns | 390 | `.kitchen-tabs` `display:flex`, height 44, only `new` column visible | PASS |
| Kitchen tabs / columns | 360 | `display:flex`, height 44, only active column (`new`) | PASS |
| Kitchen tabs / columns | 1280 | `display:none`; 3 columns visible (`new,preparing,ready`) | PASS |
| `#tables-grid` columns | 360 / 768 / 1280 | 1 / 2 / 4 (336 px; 2×355; 4×295) | PASS |
| KPI cards fit | 360, 390, 1280 | 2/2/5 per row, labels inside | PASS |
| KPI cards fit | 768 | 5 per row; **"Completed Today" clipped** (card 463→598) | **FAIL** |
| Counter dialogs fit | 360/390/768/1280 | NFC 336–560 wide, orders 336–520, clear 336–520, cancel 336–480 — all inside viewport, no page overflow | PASS |
| Counter dialog tap targets | 360/390/768/1280 | 0/27 (NFC), 0/1 (orders), 0/4 (clear), 0/2 (cancel) below 44 | PASS |
| Counter keyboard: login | 390 | `#btn-login` focused on load, Enter opens `#view-counter` | PASS |
| Counter keyboard: table actions | 390 | Tab reaches `view-orders` / `clear-table` | PASS |
| Clear Table via keyboard | 390 | Enter opens `#clear-dialog`, Escape closes, focus returns to the `Clear Table` button | PASS |
| Ticket next-status via keyboard | 390 | Enter moves pending → preparing | PASS |
| Keyboard-open simulation | 360×640 | `#review-sheet` 336×576, `scrollHeight > clientHeight`; after scrolling, `#btn-confirm-send` inside 360×640 (31→329, 543→589) | PASS |
| Page / console errors | all | none (Google-Fonts CDN failures filtered as external) | PASS |
| Real soft keyboard / screen reader / real touch | — | not executable in headless Chromium | NOT RUN |

## Findings

```
F-001 | major | owner: B5 | found by: H4
Where: styles.css `.menu-card-title` (rendered by customer.js buildMenuCard as <button class="menu-card-title">)
Problem: the primary touch control that opens an item sheet is 24 px tall; §21 requires tap targets ≥44×44.
Reproduce: 1) open /?table=4 at 360×740 (fresh context) 2) measure every .menu-card-title →
  297.2×24 (360), 324.8×24 (390), 406×24 (768/1280). The probe counts 18/45 visible controls under 44 px.
Expected / actual: height ≥44 px / 24 px (WCAG 2.2 AA 2.5.8 24×24 is met; the project spec is not).
Spec: §21 (tap targets ≥44×44), §16 (menu cards)
Fix: min-height:44px + vertical padding on .menu-card-title (keep the text-only look), or make the whole card head the button.
Status: open
```

```
F-002 | minor | owner: B3 | found by: H4
Where: index.html <dialog id="item-sheet">, customer.js focus handling
Problem: Tab past the last control lands on document.body for one stop before wrapping; §21 says dialogs trap focus.
Reproduce: 390×844, keyboard only: focus .menu-card-title "Flat White" → Enter → press Tab 15×:
  input > input > item-note > item-qty-dec > item-qty-inc > item-sheet-close > item-add-btn > BODY > item-sheet-close-x …
Expected / actual: focus cycles inside the dialog / one body stop (no background control receives focus; Escape and focus return work).
Spec: §21 (dialogs trap focus, Escape closes, focus returns)
Fix: keydown handler on the dialog: Tab on last focusable → first, Shift+Tab on first → last.
Status: open
```

```
F-003 | minor | owner: B5 | found by: H4
Where: styles.css `.kpi-label` with `@media (min-width:768px) { .kpi-grid { repeat(5 …) } }`
Problem: at exactly 768×1024 the fourth KPI label is ellipsized, so "Completed Today" loses its meaning for staff.
Reproduce: 768×1024 counter, log in; measure `.kpi-label` scrollWidth vs clientWidth → card 4 (463→598) overflows.
Expected / actual: full label readable / clipped by text-overflow.
Spec: §17 (KPI strip: Free Tables, Occupied, Open Orders, Completed Today, Revenue)
Fix: allow the label to wrap (white-space: normal) or keep 3 columns until ~900 px.
Status: open
```

```
F-004 | minor | owner: B4 | found by: H4
Where: counter.js buildTicket — `.ticket-line` children `.ticket-line-qty` and `.ticket-line-name`
Problem: every kitchen ticket prints "1×" on its own line above the item name; contract.md §281 lists the
  `.ticket-line-main` wrapper (still defined in styles.css but never emitted), and the customer tracker renders inline "1× Flat White".
Reproduce: any ticket on the board (screenshots h4-04, h4-06); measured qty box bottom 2618, name box top 2619 (inline=false).
Expected / actual: "1× Flat White" on one line / quantity stacked above the name.
Spec: §17 (kitchen board ticket lines)
Fix: wrap qty+name in `.ticket-line-main` (contract structure) or make `.ticket-line` a wrapping row for the first two spans.
Status: open
```

## Visual verdict from the screenshots

- `h4-01`: menu at 390 — header, waiter grid, pills (horizontal scroll by design), card, fixed bar. No overlap or clipping.
- `h4-02`: review sheet at 390 — 100-char note wraps inside the line, 200-char kitchen note with `200/200`, totals and both actions visible. Nothing clipped.
- `h4-03`: tracker Ready at 390 — Ready badge, 4-step progress, full-width amber banner, both notes wrapped inside the card, `+ Order More`, bar clear of content.
- `h4-04` / `h4-05`: counter at 1280 — 4-column tables, 5 KPIs, 3 board columns with empty states; card actions, badges, timers aligned. Only visual defect: the "1×" line in the ticket (F-004).
- `h4-06`: counter at 390 — tabs New/Preparing/Ready with the active column only, 44 px tabs, ticket fits, no side-scroll.

## Limitations (honest)

- Real soft keyboard cannot be opened in headless Chromium; the 360×640 viewport only simulates the reduced height. **NOT RUN on a real phone.**
- Screen-reader announcement quality (aria-live wording order) was not tested with NVDA/TalkBack. **NOT RUN.**
- Real touch gestures (tap jitter, scroll momentum) and real NFC tags are outside this harness. **NOT RUN.**
- `.sync-badge[data-sync="reconnecting"]` pulsing cannot be produced in Local Mode; the generic reduced-motion rule and the explicit `.ready-banner`/`.waiter-call` overrides were measured instead.
- Contrast on gradient fills (`.btn-primary`, active pill) is reported from the declared tokens, not sampled pixels; the computed-style probe is marked `~` when a gradient is present.

## Script output — tail (verbatim)

```
=== SUMMARY ===
PASS 186  FAIL 7
FAILED: customer tap targets ≥44×44 @ 360x740 — 18/45 below 44: .menu-card-title 297.2×24 ×18
FAILED: customer tap targets ≥44×44 @ 390x844 — 18/45 below 44: .menu-card-title 324.8×24 ×18
FAILED: customer tap targets ≥44×44 @ 768x1024 — 18/45 below 44: .menu-card-title 406×24 ×18
FAILED: customer tap targets ≥44×44 @ 1280x900 — 18/45 below 44: .menu-card-title 406×24 ×18
FAILED: dialog Trap: Tab cycles without a body stop @ 390x844 — 1 body stop(s) in 15 tabs: input > input > item-note > item-qty-dec > item-qty-inc > item-sheet-close > item-add-btn > BODY > item-sheet-close-x > input > input > item-note > item-qty-dec > item-qty-inc > item-sheet-close
FAILED: KPI cards fit the viewport and labels are not clipped @ 768x1024 — 23→158 Free Tables; 170→305 Occupied; 317→451 Open Orders; 463→598 Completed Today CLIPPED; 610→745 Revenue
FAILED: ticket line keeps quantity and item name on one line @ 390x844 — {"qty":{"top":2597,"bottom":2618,"right":345},"name":{"top":2619,"bottom":2639,"left":41},"inline":false}
```

## Data integrity

H4 wrote only `tests/h4-*`, `screenshots/h4-*.png` and this report. No product file was edited by this agent.
