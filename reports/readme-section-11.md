### Acceptance test table T01–T24 (final, after tester + hunter runs)

All rows below are **Local Mode in headless Chrome 159** (Playwright 1.57, cached; static server from `tests/serve.mjs`). Evidence lives in `reports/` (T1-flow, T2-rules, H1-race, H2-security, H3-network, H4-ux, C1-spec, C2-code) and is re-runnable with the scripts in `tests/`. **Cloud Mode, rules execution and NFC hardware are NOT claimed as passed.**

| ID | Test (short) | Status | Evidence |
|---|---|---|---|
| T01 | Empty cart → Begin Order locked | PASS | `e2e-smoke` asserts disabled + exact label "Select at least 1 item to begin". |
| T02 | Add one item, then remove it → unlocks, then locks, sheet closes | PASS | `t1-flow` / `e2e-smoke`: stepper down to 0 removes the line, review sheet closes, button locks again. |
| T03 | Tap a free table → reserved; counter shows it | PASS (Local) | `e2e-smoke`: `?table=4` reserves; counter shows Free Tables 11. A second device needs Cloud Mode (not run). |
| T04 | Flat White Large ×2 → total 1140 on phone and counter | PASS | Item sheet live price, cart bar, review total, counter ticket total all assert Rs. 1,140. |
| T05 | Double-tap Confirm → one order | PASS | `h1-race` Attack 1 (triple-tap: 1 order stored, one shared promise, button disabled instantly); `t1-flow` double-tap edge flow. |
| T06 | Refresh mid-cart → table and cart kept | PASS | `e2e-smoke` reload keeps session view, 2 items, Rs. 1,140. |
| T07 | Same URL in a new tab resumes, no lock-out | PASS | `t1-flow` and `h1-race` Attack 2: second tab resumes same seating, restores cart, receives live tracker updates. |
| T08 | Second customer (`?as=guest2`) → "Table in use" | PASS (same browser, two identities) | `e2e-smoke`: guest2 sees "Table 4 is currently in use", plus Pick Another Table / "Ask staff to clear it."; `h1-race` Attack 3 shows the loser recovers after staff clear. A second phone needs Cloud Mode (not run). |
| T09 | Move through statuses → phone follows live; alert at Ready | PASS | `e2e-smoke`: customer follows Preparing → Ready (banner + header badge) → Served live. `h1-race`/`t1-flow`: chimes measured with a fake AudioContext (3 new orders = 3 chimes = 6 tones; first load silent). Audibility by ear not tested. |
| T10 | Order twice → both tracked; status follows most urgent | PASS | `e2e-smoke`: TT-1001 then TT-1002 both tracked. Urgency ordering is covered by `utils` assertions (`deriveTableStatus`: pending > preparing > ready > reserved). |
| T11 | Clear with unfinished order → dialog, cancelled, table free | PASS | `e2e-smoke`: dialog lists TT-1002, cancel default, table free, customer Closed, history shows TT-1002 Cancelled. `h1-race` Attack 5b/5c covers clearing variant. |
| T12 | Phone after clear, then refresh → Closed, no silent re-reserve | PASS | `e2e-smoke`: reload still shows `#view-closed`, table stays `free`; Start New Order re-reserves explicitly. `t1-flow` E12 new-tab-after-clear. |
| T13 | `?table=99`, `abc`, `-1`, `4.5` → picker | PASS | `t1-flow`: each invalid URL shows `#view-picker` with 12 picker cards (Free/Occupied badges); clicking Table 6 navigates into that session. |
| T14 | Note `<img src=x onerror=alert(1)>` → plain text | PASS | `t1-flow` + `h2-security`: payloads in item note, kitchen note, search and crafted order fields render literally; no injected nodes, `window.__xss` undefined, no dialogs. |
| T15 | Open counter after orders exist → all shown, no chime burst | PASS | `t1-flow`: oscillator count 0 after late load with sound enabled, 2 on a new order. `h1-race` Attack 6: first load silent, 3 new orders = 3 chimes not 9. |
| T16 | Offline during Confirm, reconnect, retry → exactly one order | NOT RUN (Cloud) | Local offline slice measured in `t1-flow`/`h3-network` (Local Mode needs no network, BroadcastChannel sync continues). Cloud timeout → `getOrder` verify path is code-desk-checked only; needs a real Firebase project + network fault injection. |
| T17 | Customer tries to write status or clear a table (Rules Playground) | NOT RUN (rules unexecuted) | `database.rules.json` JSON-valid; `reports/T2-rules.md` lists 20 ALLOW / 41 DENY manual cases with quoted rule lines. No emulator/Playground available here — run the cases once a Firebase project exists. |
| T18 | Customer reads another's order | NOT RUN (rules unexecuted) | Manual trace: direct foreign read denied by `$orderKey/.read`; customer plain `/orders` denied; only the indexed `sessionId` query is allowed. Syntax/emulator execution pending. |
| T19 | Edit a total in the database → counter flags it | PASS (Local tamper) | `h2-security`: edited stored total/subtotal flagged "Price mismatch — stored …, verified Rs. 1,140", counter ticket/history/revenue use verified totals; unknown item flagged. Cloud rules deny all order edits (manual trace only). |
| T20 | Export CSV with `=1+1` note → opens as text | PASS (content) / spreadsheet open NOT RUN | `t1-flow`/`h2-security`: generated download has every cell quoted, quotes doubled, `=`, `+`, `-`, `@`, TAB, CR led cells prefixed `'` (e.g. `"'=1+1"`). Opening the file in Excel was not performed. |
| T21 | Keyboard only, reduced motion → usable, visible focus | PASS (measured) / partial | `h4-ux`: keyboard navigation and native dialog Escape/return work; reduced-motion disables animations (computed ~1e-06 s / `animation-name: none`); focus-visible ring and tap targets measured. Real screen reader, soft keyboard and one minor dialog Tab-cycle body stop remain not fully verified (H4 F-002 minor). |
| T22 | Real phone taps NFC tag, laptop counter receives order live | NOT RUN — waiting on real NFC tags | NTAG215 tags ordered by Ali, not yet arrived. Needs deployed HTTPS site + Cloud Mode for a second device; procedure in §7 is ready. |
| T23 | Open an HTML file directly → server instructions shown | PASS | `t1-flow`: `file://` shows `#file-warning` with the server command on both pages; hidden over HTTP. (Counter guard was fixed to sit after the banner div, C2-003.) |
| T24 | Run the whole flow with console open → no errors | PASS | `e2e-smoke`, `t1-flow` (47 pages watched), `h1-race`, `h2-security`: zero uncaught page errors and zero console errors across the scripted Local flows. |

**Cross-cutting evidence (final runs):**

| Command | Result |
|---|---|
| `node tests/e2e-smoke.mjs` | 37 passed, 0 failed |
| `node tests/t1-flow.test.mjs` | 172 checks passed, 0 failed, 26 flows |
| `node tests/h1-race.test.mjs` | 182 assertions passed, 0 failed |
| `node tests/h2-security.test.mjs` | 183 passed, 0 failed |
| `node tests/h3-network.test.mjs` | 156 PASS, 3 NOT RUN, 5 limitations; the single FAIL was H3 F-001 (inert second Confirm after refusal) which was then fixed in `customer.js`; that branch now asserts the fixed behaviour (see H3 addendum) |
| `node tests/h4-ux.test.mjs` | 192 PASS, 1 FAIL = H4 F-002 minor (native dialog Tab cycle has one BODY stop on 390×844; Escape and focus return work) |

**Fixed after independent review (traceability):** C2-001 loading note left visible during session (customer.js `showView`); C2-002 waiter elapsed read from wrong element (counter.js); C2-003 counter file-guard script ran before the banner existed (counter.html); C1 F-101 review sheet stayed open behind Closed view; C1 F-102 direct `sessionStorage` use moved into sync.js as `saveUiHint/loadUiHint/clearUiHint` (non-authoritative UI hint only); C1 F-103 sub-44px targets raised to 44px; H4 F-001 24px menu title raised to 44px; H4 F-003 KPI label wraps; H4 F-004 ticket qty+name one row; H1 F-001 stale second-tab cart cleared when the seating's order count grows; H1 F-002 glued announcement wording; H3 F-001 Confirm after a refusal now starts a fresh key; T1 O-01 "Pick Another Table" keeps the `?as=` suffix. Accepted minor/informational: H4 F-002 dialog Tab cycle, C1 F-105/106/109, H2 F-201 (duplicate human orderId only when the UI is bypassed — counter +1 is enforced, arbitrary caller-supplied `orderId` is accepted; documented as a design limitation), F-202/203/204 info.

**Final human acceptance (checkpoint 3) is pending Ali's real-device test.** Gate 0 `proceed` and per-phase `next` checkpoints were not self-approved; the human's request to run the whole build system authorised building all phases in one pass. Passing Local Mode checks is not the same as human acceptance of the demo.

