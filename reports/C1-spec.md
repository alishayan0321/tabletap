# C1 — Spec Checker report (TableTap v5)

Reviewed by: **C1 Spec Checker** (independent; did not write the product code).
Scope: Part A §1–§24, Part B.3/B.6, Part C C1 card; every delivered file in `tabletap/` plus the lead's `tests/e2e-smoke.mjs`.
Method: read-only. `node --check` on all six modules; `JSON.parse` on both JSON files; a throwaway ES-module harness in `%TEMP%` for pure functions; two headless-Chromium probes against `tests/serve.mjs` (Local Mode, instrumented `AudioContext.createOscillator`) — **captured at the snapshot below**. No product file was edited by me; I only created `reports/C1-spec.md`.

## Snapshot reviewed (files changed during the review — read this first)

`counter.html`, `counter.js`, `customer.js` and `styles.css` were rewritten at **2026-12-17 21:58:31**, after my first full read (≈21:30). All runtime evidence below is against the 21:58 snapshot; line numbers are from it.

| File | Bytes | Last write | SHA-256 (first 12) |
|---|---|---|---|
| index.html | 12733 | 20:53:38 | EDEBFA3F950F |
| counter.html | 13767 | 21:58:31 | 74E7271A1C96 |
| config.js | 1361 | 19:38:30 | 9090FA5C5E2D |
| menu-data.js | 7289 | 19:38:30 | 2C097E5834D6 |
| utils.js | 22479 | 19:47:00 | A0FB84F1F1CD |
| sync.js | 105086 | 20:23:00 | 91B89A6C2582 |
| customer.js | 65341 | 21:58:31 | B2719AB8370C |
| counter.js | 70491 | 21:58:31 | 9C476CAD52D7 |
| styles.css | 61965 | 21:58:31 | 1AF268A8AF06 |
| database.rules.json | 12116 | 20:28:30 | F2CA5590EE1D |
| vercel.json | 310 | 19:59:51 | 05B012166C05 |
| contract.md | 77506 | 19:19:29 | 94CF1A584472 |
| tests/e2e-smoke.mjs | 12634 | — | (lead's smoke) |

## Verdict (38 requirement rows)

**Met 22 · Partly met 13 · Missing 0 · Not audited by C1 3.** No *critical* finding. **Four major findings** → **G3 is BLOCKED** (B.3: "C1 and C2 report no open critical or major finding").

---

## Findings (B.6 format)

```
F-101 | major | owner: B3 | found by: C1
Where: customer.js, handleSeatingEndedWhileOpen() (lines 578-590) + refreshSessionFromSnapshot() (556-575)
Problem: When staff clear the table while the customer's review sheet is open, the Closed view appears
  *behind* a still-open modal review dialog whose Confirm button stays enabled. Pressing Confirm does
  nothing at all: handleSeatingEndedWhileOpen sets state.pending = null (line 582) and handleConfirmSend
  returns at its guard `if (!pending || pending.frozen) return;`. No error, no close, no explanation.
Reproduce: 1) customer ?table=7, add an item, Begin Order (review sheet open, not sent).
  2) counter opens Clear Table for t7 and confirms (no unfinished orders).
  3) customer DOM: #view-closed visible=true, #review-sheet.open=true, #btn-confirm-send.disabled=false.
  4) click #btn-confirm-send -> review still open, #review-error empty, no order created.
  Observed: {"closed":true,"reviewOpen":true,"confirmDisabled":false}. Same risk for #item-sheet.
Expected / actual: sheet closes (or is disabled with an honest message) when the seating ends; actual: a
  live-looking Confirm over the Closed view that silently no-ops.
Spec: Section 16 (closed view), Section 21 ("every failed state has a clear message and a next action"),
  Section 13 (clear during ordering).
Status: open
```

```
F-102 | major | owner: B3 | found by: C1
Where: customer.js lines 134-156 (getUiHint / setUiHint / clearUiHint)
Problem: The customer page reads and writes storage directly:
  `window.sessionStorage.getItem("tabletap:ui:lastSeating")` (line 137),
  `window.sessionStorage.setItem(...)` (line 148), `removeItem(...)` (line 154).
  Section 7 says only sync.js reads or writes localStorage, BroadcastChannel, storage events, Firebase
  Database or Firebase Auth; Section 7.1 repeats "sync.js: persistence". The key is also absent from
  contract Section 8.1's exact storage-key list.
Reproduce: `grep -n sessionStorage customer.js` -> 4 hits; behaviour appears in T12 (a refresh after a
  clear must not silently re-reserve, which this hint implements).
Expected / actual: persistence goes through sync.js (or stays in memory); actual: a page module owns
  browser storage.
Spec: Section 7 architecture rule, Section 7.1, Section 8.1/8.3.
Status: open
```

```
F-103 | major | owner: B5 (sizing; B3/B4 own the classes) | found by: C1
Where: styles.css lines 545, 728, 935, 1064, 1170, 1265, 1308, 1545 (component overrides under the 44px base)
Problem: Several real controls render below the required 44x44 px. Measured with getBoundingClientRect in
  Chrome (390x844 and 1280x900, 21:58 snapshot):
    #btn-call-staff 84x38 | #btn-order-more 114x38 | #item-sheet-close-x 39x39 | #item-qty-inc 43x43
    review-line stepper 39x39 | counter top-bar (sound 101x42, NFC 97x42, log out 83x42)
    table-card buttons 40 tall | Acknowledge 114x36 | NFC Copy 61x39
Reproduce: load ?table=4 and counter.html, measure the selectors above.
Expected / actual: >=44x44 (Section 21 and contract Section 9.4); actual 36-43 px on these controls.
Spec: Section 21, Section 16 (tap targets), contract 9.4.
Status: open
```

```
F-104 | major (unverified risk) | owner: B2 + B6 | found by: C1
Where: sync.js submitOrderCloud (one `api.update(api.ref(cloud.db), paths)` writing "orders/<key>" and
  "tables/<id>/lastActivityAt" together) and finishClearTableCloud (orders/* + tables/<id>);
  database.rules.json lines 3-4 `".read": false, ".write": false` at the root, with grants only at
  /tables/$tableId, /orders/$orderKey and child paths.
Problem: A multi-location update sent at the database root is only safe if Firebase evaluates rules per
  written path. If it evaluates them at the deepest common ancestor (the root), root `.write:false`
  denies every cloud order, every status change and every clear. I could not execute rules offline.
Reproduce (needs a Firebase project or the emulator): run T16 (offline during Confirm -> reconnect ->
  retry) against database.rules.json and read the denial path; if the denial names `/`, this is the cause.
Expected / actual: cloud writes allowed (Section 8.4, 12.6, 13.5); actual: unverified.
Spec: Section 8.4, Section 12 step 6, Section 13 step 5, Section 15.
Status: open (blocking for G4; not a defect proven offline)
Cross-check: reports/T2-rules.md also reports "Executed in a Rules Playground / emulator: 0 — NOT RUN"
and hand-traces per-path grants; it does not test multi-location ancestor semantics, so this risk stays open.
```

```
F-105 | minor | owner: B2 | found by: C1
Where: sync.js waiterCooldownSeconds() message, observed through requestWaiterLocal
Problem: The cooldown message has no unit: "Please wait 29 before calling staff again."
Reproduce: call a waiter, click another waiter button within 30 s (observed exactly that string).
Expected / actual: "Please wait 29 seconds ..."; actual: "wait 29".
Spec: Section 16 (waiter cooldown, honest message).
Status: open
```

```
F-106 | minor | owner: B5 (with B3) | found by: C1
Where: styles.css:640 `.menu-toolbar` (measured position: static); pills live inside it
Problem: Section 16 asks for "sticky category pills (All + 4)". The header is sticky; the pill row and
  search scroll away with the menu.
Reproduce: scroll the customer menu; #category-pills leaves the viewport.
Spec: Section 16 Menu.
Status: open
```

```
F-107 | minor | owner: B3 | found by: C1
Where: customer.js openReviewSheet() frozen branch (sets `setReviewError("Not confirmed yet")` unconditionally)
Problem: In the confirmed-absent state the locked note says "The earlier attempt was not saved. Retry sends
  the same order again ...", while #review-error simultaneously says "Not confirmed yet" - contradictory
  in one dialog.
Reproduce: inject a frozen pending for a key with no stored order, reload (observed both strings at once).
Spec: Section 12 steps 9-10.
Status: open
```

```
F-108 | minor | owner: B3 | found by: C1
Where: customer.js renderHeaderStatus() lines 627-643
Problem: The customer page re-implements derived status inline (clearing/free/pending/preparing/ready)
  instead of calling utils.deriveTableStatus, so the two can drift (Section 10.2 says derived status is
  computed by deriveTableStatus and never written).
Spec: Section 10.2, Section 7.1.
Status: open
```

```
F-109 | minor | owner: B4 | found by: C1
Where: counter.js configureLoginView(); counter.html login hint
Problem: With COUNTER_PIN === "" the local hint is "No PIN is set for Local Mode; press Enter Counter."
  and the password field is hidden, while frozen contract 9.3 specifies the "PIN is only a convenience,
  not real security..." sentence. Part A 17 only says "optional PIN", so this is a contract deviation,
  not a spec one.
Spec: contract 9.3 (Section 17 is silent).
Status: open (accepted-by-lead optional)
```

```
F-110 | minor | owner: B3 | found by: C1
Where: customer.js refreshSessionExpiryUI()
Problem: On an expired seating the four waiter buttons stay enabled (clicking shows the timeout message).
  Honest, but the menu's write buttons are disabled while these are not - inconsistent affordance.
Spec: Section 16 (expired seating), Section 21.
Status: open
```

---

## Requirement-by-requirement table (Part A in order)

| § | Requirement | Verdict | Evidence |
|---|---|---|---|
| 1 | Role/objective: working demo, shared data, real actions, no fake success | met | Local Mode two-page flow observed end-to-end; all write paths return real results; no simulated-success strings |
| 2.1 | Nine-step journey | met | Reserve → menu → order → statuses → clear → Closed observed (probes + lead e2e) |
| 2.2 | Example timeline totals (Flat White Large ×2 = 1140) | met | `unitPrice()/calculateTotals()` harness: 570×2 = 1140; UI `Rs. 1,140` both sides |
| 2.3 | sessionId vs seatingId never confused | met | cart/pending keys `…:<sessionId>:<seatingId>` (sync.js 2220-2227); tracker/table filters require both (utils.js getSeatingOrders) |
| 3 | Glossary terms used in code | met | `orderKey`, `orderId`, `seatingId`, clearing, stale, expired all appear as named |
| 4 | Priority order (demo, integrity, teachability, a11y, visuals, extras) | met | plain functions, comments, no clever abstractions; accessibility exceptions in F-103 |
| 5 | Four phases with per-phase full files + checklist + "next" | partly | delivered as one build; per-phase deliverables/checklists are not in the repo (phase-state.md only) |
| 5.1 | Definition of done per phase | partly | Phase-1/2/3 equivalents pass in Local Mode; Phase-4 full matrix not run (see §20.3) |
| 5.2 | Say when a requirement cannot be met | partly | honest limitations exist in README; no per-requirement downgrade note in delivery |
| 5.3 | 3-6 line module header comment | met | all six modules have one (e.g. customer.js 1-9, counter.js 1-6, sync.js 1-7) |
| 6 | Vanilla ES modules, no frameworks/bundlers, no eval/new Function, Vercel static, no images, fonts allowed, integer money, plain functions, semantic buttons, textContent only, no alert/confirm, no payments | met | `node --check` OK ×6; grep finds `innerHTML/eval/new Function/alert(/confirm(` only inside comments; 0 `<div role=button>`; 0 untyped buttons; fonts linked; `Math.round` tax |
| 6.1 | file:// guard near top of each page, hidden over HTTP | met | file://: warning visible (`hidden:false`, display flex) both pages; HTTP: `#file-warning` hidden (probe B0) |
| 7 | File list present | met | all 13 files incl. README |
| 7.1 | Responsibilities / sync-only storage | partly | utils is pure; sync owns storage - **except** customer.js sessionStorage (F-102) |
| 8.1 | Public sync API + result envelope/codes | met | every listed export exists (sync.js 1907-2287); extras only getOrder/clearCart/resetLocalData/verifyStaff/getSyncMode (D4) |
| 8.2 | Internal state names | met | mode, identity, listeners sets, lastSnapshot, pendingOrderAttempts, lastTouchByTable (sync.js 67-101) |
| 8.3 | Local Mode: one JSON doc, locks, BroadcastChannel+storage fallback, corrupt handling, ?as, both pages say local-only | met (corrupt path code-only) | `tabletap:v1:db`, `navigator.locks` + promise-chain fallback, `postDbChanged`, `?as=` identity; both pages show the note. Corrupt state not exercised |
| 8.4 | Cloud: one pinned CDN version, dynamic import in sync only, anonymous customer + named counter app, .info/connected, serverTimeOffset, transactions, 8 s timeout, no fallback | partly | code matches (11.10.0, `tabletap-counter` app, withWriteTimeout 8000); **NOT RUN live**; F-104 risk |
| 9 | Data model shapes, t1..t12, copy name/price, server timestamps, getServerNow | met | reserve/submit records match §9; `t`+n keys; order lines copy name/basePrice/unitPrice; cloud uses serverTimestamp, local getServerNow |
| 10.1 | Stored status free→reserved→clearing→free | met | begin/finish clear + reserve; no other status writes |
| 10.2 | deriveTableStatus precedence (clearing, free, pending, preparing, ready, reserved) | met | harness: pending wins over preparing/ready; other seating ignored; UI agrees (F-108 duplication is cosmetic) |
| 10.3 | Order transitions + staff-only + clear exception | met | ALLOWED_NEXT_STATUS (sync.js 43-49); setOrderStatus refuses non-staff; clear cancels/serves unfinished |
| 11 | Identity/persistence/expiry: resume only on matching seating; adopt when local data gone; discard+Closed; no silent re-reserve; in-use; expired locked; one table per customer | partly | resume/adopt/Closed/expired all verified; one-table rule observed ("You already hold Table 6. Please see staff to move tables."); **sessionStorage** deviation F-102 |
| 12 | Exactly-once submission (orderKey at sheet open, Sending…, orderId first, frozen payload, verify on timeout, retry same key, resume after refresh, lock while ambiguous) | met | frozen payload persisted; double-click probe → 1 order (counter 1001, 1 key); frozen reload → Review & Retry / confirmed-absent unlock (R0/R1); ambiguous-locked variant not exercised |
| 13 | Clearing: dialog, default cancel, begin clearing, re-read orders, finish in one update, "Clearing: Resume" | met | dialog lists TT-1003 pending, cancel checked by default, two-stage writes, card label "Resume Clearing" |
| 14 | Money: unitPrice, line, subtotal, Math.round tax, qty 1..20, counter verify + flag, revenue served today | met | harness: 12.5% on 1001 → 125; verifyOrderTotals recomputes; ticket/table use verified total; revenue KPI Rs. 1,140 after serve |
| 15 | Security: deny by default, every row of the §15 table, query rule + index, non-existent key read, expiry, shape validation | partly | root `.read/.write` false; `/orders` query rule + indexOn (lines 65-67); own-key read; per-node validates; **NOT RUN** (no emulator); F-104 |
| 16 | Customer page: entry/picker, sticky header, sticky pills, menu+search+cards, item sheet, bottom bar exact texts, review sheet, tracker, ready banner, + Order More, waiter set/cooldown, Closed | partly | picker 4 bad values; header all six items; pills+search+cards+empty message; note 100 + counter; defaults first option; merge/split lines; exact button texts; steps/banner/cancelled card; waiter types; Closed exact. Gaps: F-101, F-103, F-106 |
| 17 | Counter page: login, top bar, alerts, KPIs, 12 cards, kitchen board, history, CSV, NFC | partly | all sections verified (osc 0 on first load, +2 per order, +2 per waiter call, 0 on ack; timers amber 6:01 / red; tabs at 390px; CSV filename/quoting; NFC 12 URLs from origin). Gap: F-103 sizes |
| 18 | Design system values (bg, panel, blur, border, accent, status colours, tabular nums, tokens) | met | :root matches §18 exactly (`#07080b`, `rgba(22,24,31,0.72)`, `blur(18px) saturate(140%)`, `rgba(255,255,255,0.08)`, `#f5a623`/`#e8891c`, `#0b0d11`, status map, font-variant-numeric) |
| 19 | CONFIG exact defaults, 18 menu items exact, vercel.json exact | met | config.js 7-29 exact; menu-data 9-196 exact vs §19 table (names/prices/tags/groups); vercel.json exact JSON |
| 20.1 | Phase checklists (step/action/expected) | partly | tests/e2e-smoke.mjs exists; no per-phase checklist document in that form |
| 20.2 | Edge cases | partly | bad table, double tap, refresh, second customer, clear during ordering, late counter, expired, XSS note handled; unverified: offline cloud, phone lock/reopen, keyboard covering buttons |
| 20.3 | T01-T24 | partly | 11 PASS, 4 partial, 9 NOT RUN (detailed below) |
| 21 | A11y: 44px targets, focus-visible, reduced motion, dialog trap/Escape/return, live regions, honest states, keyboard | partly | trap/Escape/return verified (item sheet Escape → focus back to its title button; NFC Escape → #btn-nfc); `:focus-visible`; `prefers-reduced-motion`; 7 aria-live regions. Fails: 44px (F-103); keyboard-overlay untested |
| 22 | README + viva guide | not audited | README.md exists (340 lines, starts "TableTap — README, setup, demo script and viva guide"); C1 did not audit its 15 viva answers |
| 23 | Known limitations stated honestly | not audited | README-only; not repeated in the UI |
| 24 | Section-24 restatement before code | not audited | `gate0-plan.md` is the G0 artefact; outside C1's file list |

---

## Named-item spot checks (lead's checklist), measured

- Bottom bar empty: **"Select at least 1 item to begin"** with `disabled` + `aria-disabled="true"`; with one line: **"Begin Order • Rs. 1,140"** (exact).
- Remove last review line: sheet closes (`open=false`) and the bar returns to the locked text (E5).
- Merge identical lines: 2× Large/"=1+1" re-added merges to 3 items, Rs. 1,710; a different note creates a 4th item, Rs. 2,280 (D6/D7).
- Note counter: `4/100` while typing "=1+1"; `maxlength=100` enforced; kitchen note `4/200`, `maxlength=200`.
- Tracker: `TT-1001`, steps `Received[c]>Preparing>Ready>Served`; ready banner "Your order is ready! Please collect it from the counter."; Cancelled card has no stepper list, text "Cancelled — this order will not be prepared."
- Waiter: Water/Bill/Napkins-Cutlery/Need Help; success "Staff notified: Water."; cooldown "Please wait 29 before calling staff again." (F-105).
- Picker: 99 / abc / -1 / 4.5 → picker with 12 cards and Free/Occupied badges (t4 Occupied while held).
- In use: "Table 7 is currently in use" + "Ask staff to clear it." + "Pick Another Table" → picker, t7 Occupied.
- Expired: banner and button both read "This session has timed out, please ask staff"; 0/19 menu action buttons enabled; waiter buttons still enabled but answer with the timeout text; t6 stays `reserved` (not auto-freed).
- Header: brand, Table 4, Reserved, 0:00 timer, "Local (this browser only)", Sound Off, Call Staff; `position: sticky`.
- Alerts: 0 oscillator starts on first counter load with existing orders; +2 for each new order; +2 for a new waiter call; 0 on Acknowledge; no chime for initial data.
- CSV: file `tabletap-history.csv`, header exact, every cell quoted, CRLF, `'=1+1` kitchen note, `TT-1001` filtered export = 2 lines (header + row).
- NFC: 12 rows `http://127.0.0.1:<port>/?table=N`, readonly, Copy works ("Copied Table 1 URL"), tips string exact.
- XSS: note `<img src=x onerror=alert(1)>` shown literally in review, tracker and counter ticket; 0 `<img>` injected; 0 JS dialogs.
- Double click Confirm: 1 order (counter 1001, one key) — T05 passes in Local Mode.
- Cloud/rules: **not executed anywhere.**

## Tests: what the lead's e2e actually proves (vs NOT RUN)

`tests/e2e-smoke.mjs` (30 checks, Local Mode, Chrome, 390×844 + 1280×900):

| Test | Status from lead's e2e | Note |
|---|---|---|
| T01, T03, T04, T06, T08, T09, T10, T11, T12, T24 | PASS | verified independently here too |
| T15 | PASS (weak) | it only waits 600 ms; it cannot prove silence. My instrumented probe did (0 oscillators on first load) |
| T05 | NOT COVERED by lead script | its "tracked once" check never double-taps; my probe did (1 order) |
| T02 | PARTIAL | script checks re-lock after success; removal-last-item path covered by my probe |
| T07, T13, T14, T20, T23 | NOT RUN by lead | T13/T14/T20/T23 pass in my probes; T07 (new-tab resume) still NOT RUN |
| T16, T17, T18, T19, T22 | NOT RUN | need a Firebase project/emulator, a rules playground, or a real NFC tag |
| T21 | PARTIAL | keyboard/focus/reduced-motion CSS observed; no full keyboard-only + reduced-motion run |

## G3 summary and limits

- **G3: BLOCKED** by F-101, F-102, F-103 (and F-104 as an unverified major risk that must be proven at G4). No critical findings.
- Producing Met/Partly counts: **22 / 13 / 0 missing / 3 not audited**.
- Not checked: Cloud Mode end-to-end, rules execution, real NFC, README content, `.git` history, `tests/` correctness beyond the smoke file, 1.5s+ long-run races.
- The 21:58 rewrite replaced four files mid-review; if any file is edited again, re-run the measured checks (target sizes, F-101 reproduction) against the new hashes.
