# T1 — Flow Tester report (TableTap v5)

| | |
|---|---|
| Owner | T1 Flow Tester |
| Date (Asia/Karachi) | 2026-12-17, final run 22:43:16 → 22:45:08 |
| Project | `C:\Users\alish\Downloads\New folder\tabletap` |
| Test file | `tests/t1-flow.test.mjs` (new file; product files untouched) |
| Command | `node tests/t1-flow.test.mjs` |
| Result | **172/172 checks PASS, 0 FAIL, 26 flows, exit 0** |
| Mode | Local Mode (Firebase values are `REPLACE_ME`), one headless Chrome per suite, fresh context per flow |
| Environment | Node v26.13.1; Playwright from `%LOCALAPPDATA%\npm-cache\_npx\0b9ff77863cb6e9f\node_modules\playwright`; headless Chrome `159.0.8154.59` (`channel:'chrome'`); static server `tests/serve.mjs` on an ephemeral 127.0.0.1 port |
| Duration | 112 s |

## Snapshot under test

The swarm was still editing while T1 ran, so the final report is pinned to these SHA-256 prefixes
(no product file changed during the final run — verified by hashing before and after):

| File | SHA-256 (first 16) |
|---|---|
| index.html | `EDEBFA3F950F05B3` |
| counter.html | `74E7271A1C96EBFE` |
| customer.js | `E84877B58E59DA0B` |
| counter.js | `5E46DD5D91BCC0A0` |
| sync.js | `56AF765D551A3EE6` |
| utils.js | `A0FB84F1F1CD161B` |
| styles.css | `004F5C97F20C4611` |
| config.js | `9090FA5C5E2D2097` |
| menu-data.js | `2C097E5834D6F1E4` |

Note: the product was edited while T1 wrote its tests. In the final snapshot the ended-visit UI hint
is persisted by `sync.js` under `tabletap:v1:ui:<sessionId>` (localStorage) and wrapped by
`customer.js`; an earlier version of `customer.js` used a tab-local `sessionStorage` hint instead.
The final suite was re-run against the hashes above, and the persisted-hint behaviour is what
E10/E11 assert.

## Run command and tail (verbatim)

```powershell
cd "C:\Users\alish\Downloads\New folder\tabletap"
node tests/t1-flow.test.mjs
```

```text
PASS [E10] E10 after reset the tab shows Session Closed (no silent re-reserve) — Thank You: Session Closed
PASS [E10] E10 Start New Order re-reserves on a repaired database — {"status":"reserved","sessionId":"s_53d7754bf9705c2a942f8dd717408569","seatingId":"seat_8a691325844d44c6afb5ae8911a3433c","reservedAt":1797529502635,"lastActivityAt":1797529502636}
---- [E10] done in 2605 ms (5 passed, 0 failed) ----
PASS [E11] E11 the tab that saw the clear shows Session Closed
PASS [E11] E11 a brand-new tab also shows Session Closed — Thank You: Session Closed
PASS [E11] E11 the brand-new tab did not silently re-reserve — {"status":"free"}
PASS [E11] E11 Start New Order starts a fresh seating — seat_ec0092b880f249588348f764c33686b5 -> seat_453e76a707f3426f8ec065c2aeb916ad
PASS [E11] E11 fresh visit starts with an empty cart — 0 items
---- [E11] done in 2148 ms (5 passed, 0 failed) ----
PASS [E12] E12 the order moved exactly once (status preparing) — preparing
PASS [E12] E12 no duplicate ticket on either counter — A=1 B=1
PASS [E12] E12 the losing press was refused gracefully (announced, not crashed) — announced on A=true, B=false
PASS [E12] E12 no console/page errors from the double press — 0 errors
---- [E12] done in 3812 ms (4 passed, 0 failed) ----

SUMMARY: 172 checks passed, 0 failed, 26 flows, 47 pages watched
```

## Results by §20.3 ID

| ID | Status | What the test did | Observed evidence |
|---|---|---|---|
| T00 | PASS | Harness smoke: serve `index.html`, load it | Title `TableTap — Order at your table`; `#file-warning` hidden over HTTP |
| T01 | PASS | Empty cart on `?table=5` | `#btn-begin-order` disabled, label `Select at least 1 item to begin`; `0 items`; `tabletap:v1:db` → `t5.status=reserved` |
| T02 | PASS | Add Flat White → Begin Order → review stepper − → 0; then simple-item card stepper − | Begin Order enabled `Begin Order • Rs. 450`; review closed when the last line was removed; locked again at `0 items`; card stepper − removed the line and the card returned to `+ Add` |
| T03 | PASS | Tap free Table 5, compare identity, open counter | DB `t5{sessionId:"s_…", seatingId:"seat_…", reservedAt:…}` equals `tabletap:v1:sessionId`; counter card `data-stored-status=reserved`, badge `Reserved`; KPI Occupied `1` |
| T04 | PASS (lead smoke) | Covered by `tests/e2e-smoke.mjs`, which T1 executed before writing its own suite — not duplicated | Lead smoke `SUMMARY: 37 passed, 0 failed` (2026-12-17 21:54), including the Flat White Large ×2 total on phone and counter |
| T05 | PASS (support) | E01 dispatches two clicks + a dblclick on Confirm in one tick | Exactly 1 order in DB, 1 tracker card, cart `0 items` |
| T06 | PASS | Refresh with Flat White Large + note "no ice" | Same seatingId before/after; `1 item`; review line text contains `Large (+ Rs. 120)` and `Note: no ice`; cart key `tabletap:v1:cart:<sessionId>:<seatingId>` |
| T07 | PASS | Same URL in a second tab of the same context | Second tab `Table 5`, no in-use view, `1 item`, same `seatingId`; first tab still in its session |
| T08 | PASS | `?as=guest2` on an occupied table; Pick Another Table; picker; occupied card | `Table 4 is currently in use`, `Ask staff to clear it.`, `Pick Another Table`; picker 12 cards, 11 Free + Table 4 Occupied; guest2 identity differs from owner; guest3 tapping the Occupied card lands on the in-use view |
| T09 | PASS (support) | T24 drives pending → preparing → ready → served on the counter | Phone card `data-status` follows to `preparing`/`served`; `.ready-banner` text `Your order is ready! Please collect it from the counter.` |
| T10/T11/T12 | PASS (lead smoke + T1 re-check) | Lead smoke covers two orders, clear dialog and closed/Start New Order; T24/E03/E11 re-check the clear/closed side effects here | Lead smoke 37/37; T24 phone `Session Closed` after clear; E03 no order on cleared table; E11 no silent re-reserve |
| T13 | PASS | `?table=99`, `abc`, `-1`, `4.5`; then pick Table 6 | Every value: picker shown with 12 `button.picker-card`, session hidden, DB tables count 0; Table 6 card → `/?table=6` → `Table 6` |
| T14 | PASS | Item note `<img src=x onerror=alert(1)>`, kitchen note `<img src=x onerror=window.__xss=2>` | Tracker and counter `.ticket-kitchen-note` show the literal strings; `#tracker-list img` = 0, `#board-new .ticket img` = 0; no `dialog` events; `window.__xss` undefined on both pages; DB stores the literal note |
| T15 | PASS | Counter opened after an order exists, `AudioContext.createOscillator` monkeypatched in `addInitScript` | Sound `Sound: Off`, `aria-pressed=false`; `osc=0` after load + 800 ms; `osc=0` after enabling sound + 800 ms; ticket present; a genuinely new order → `osc=2` (two-tone chime). No burst for existing data |
| T16 | NOT RUN (Cloud) | Local-only slice E05: `context.setOffline(true)` then Confirm | Order succeeds offline because Local Mode needs no network (`navigator.onLine=false`, 1 order). This does **not** test Cloud retry/exactly-once — needs real Firebase |
| T17–T19 | NOT RUN | Rules Playground / emulator cases | Owned by T2 (`tests/t2-rules-cases.json`); no emulator in this environment |
| T20 | PASS | Two served orders with `=1+1`, `-2+3`, `@SUM("A1")`; `#btn-export-csv` download read from `download.path()` | Header exactly `"Order ID","Date","Table","Status","Items","Kitchen Note","Subtotal","Tax","Total","Verified Total","Price Check"`; 3 rows, every cell quoted, 11 cells/row; `"'=1+1"`; `"'@SUM(""A1"")"`; item cell keeps `-2+3`; no data cell starts with a live formula character |
| T21 | PASS | Keyboard-only in a `reducedMotion:'reduce'` context; counter keyboard | Tab reached the first `.menu-card-title`, Enter opened `#item-sheet[open]`, focus moved inside, Tab reached `#item-add-btn`, Enter added `1 item`, Escape closed and focus returned to the title; `:focus-visible` = `solid 2px`; `.ready-banner` `animationName:none` (baseline without the preference: `ready-glow 1.9s`); dialog/transition `1e-06s`; counter login focused and Enter entered the counter; Tab reached `Sound: Off` button |
| T22 | NOT RUN | Real NFC tag + laptop | No NFC hardware/tag in this environment |
| T23 | PASS | `file:///…/index.html` and `file:///…/counter.html`; then HTTP | Both file pages show `#file-warning` naming `python -m http.server 8000`; both HTTP pages keep it `hidden` |
| T24 | PASS | Full flow with console + pageerror + dialog listeners | pending→preparing→ready→served followed live; clear dialog lists 1 unfinished order; phone ends on `Thank You: Session Closed`; **0 console errors, 0 pageerrors, 0 dialogs for that flow** (the suite instrumented 47 pages in total) |

Additional edge flows (T1 extras; IDs are mine, mapped to §20.2):

| ID | Status | What the test did | Observed evidence |
|---|---|---|---|
| E01 | PASS | T05 support: two clicks + a dblclick on `#btn-confirm-send` in one tick | Exactly 1 order in DB, 1 tracker card, cart `0 items` |
| E02 | PASS | Waiter Water → immediate Bill → counter Acknowledge | `Staff notified: Water.`; second click `Please wait 30 before calling staff again.`; counter `.waiter-call` type `Water`; Acknowledge cleared it; DB kept `{type:"water", acknowledgedAt:…}` |
| E03 | PASS | Draft review open, staff clears the table | Phone shows `Session Closed`; review sheet **not** left open; 0 orders created; DB `t5 {status:"free"}` |
| E04 | PASS | Two tabs: A adds, B adds, check A before reload, reload A, confirm in A | B saw A's cart; **A still showed `1 item` before reload (not live-synced)**; after reload `2 items`; review shows 2 lines; one order holds both lines |
| E06 | PASS | Confirm racing Clear Table (`Promise.all` of both clicks) | Table free; 0 open orders; ≤1 order created; phone on `Session Closed` |
| E07 | PASS | 130-char item note, 250-char kitchen note | Fields capped at 100/200 (`value length=100/200`); stored DB lengths 100/200 |
| E08 | PASS | Customer holding Table 5 opens `?table=6` | `You already hold Table 5. Please see staff to move tables.`; Table 6 not reserved |
| E09 | PASS | Backdate `lastActivityAt`/`reservedAt` by 4 h, reload | Banner `This session has timed out, please ask staff`; Begin Order disabled; Add/steppers and waiter buttons disabled; item-sheet Add disabled; cart kept `1 item` |
| E10 | PASS | Corrupt `tabletap:v1:db` (`{this is not json`) then Reset | `#data-error` `Saved local data is unreadable`, button `Reset local data`; after reset closed view (no silent re-reserve), Start New Order wrote a valid reserved DB |
| E11 | PASS | Clear, then a brand-new tab with `?table=5` | New tab also shows `Session Closed` (ended-visit hint now persists in `tabletap:v1:ui:<sessionId>`), DB stays `free`; Start New Order creates a new seating and empty cart |
| E12 | PASS | Two counter tabs press Start Preparing on the same ticket simultaneously | Order moved exactly once (`preparing`); A=1/B=1 ticket; loser announced `Cannot move order…`; 0 console/page errors |

## Totals

- Checks: **172 passed / 0 failed**.
- Flows: 26 (T00 harness + 13 §20.3 flows + 12 edge flows; E01 supports T05).
- Pages instrumented: 47 (console errors, pageerrors, dialogs).
- Exit code: 0.

## Findings (B.6 format)

No blocking findings. Every §20.3 test that can run in Local Mode passed, including the
race, XSS, CSV-formula, chime-burst and identity cases.

| F-### | severity | owner | where | problem | reproduce | expected/actual | status |
|---|---|---|---|---|---|---|---|
| — | — | — | — | No failing checks in T1's scope on the pinned snapshot | — | — | — |

### Observations (non-blocking, not failures)

| O-### | severity | owner | where | problem | reproduce | expected/actual | status |
|---|---|---|---|---|---|---|---|
| O-01 | low | B3 (customer) / docs | `customer.js:1533-1535` `#btn-pick-another` handler → `window.location.href = "./"` | `Pick Another Table` drops the `?as=` guest suffix, while picker navigation deliberately preserves it. In Local Mode a second guest (`?as=guest2`) silently falls back to the default identity and can resume the owner's session if they then pick the owner's table. Contract line for `#btn-pick-another` allows `navigate to ./`, and `?as=` is Local-Mode-only, so this is inconsistent behaviour rather than a broken requirement — but it confuses identity demos. | Fresh context: open `/?table=4` (owner). New tab `/?table=4&as=guest2` → in-use → `Pick Another Table` → URL becomes `/?` without `as` → click Table 4 card → guest lands on the owner's `Table 4` session instead of in-use. Observed while writing T08 (fixed the test by using `?as=guest3` for the occupied-card check) | expected: guest identity survives the picker round-trip; actual: guest identity is replaced by the default identity | open (observation) |
| O-02 | info | B3 / docs | `customer.js:340` (only `watchOrders`, no cart watcher) + `sync.js:2230` (`saveCart`) | Carts are persisted per `sessionId:seatingId` but not live-synced across tabs; tab A only sees tab B's added line after a reload (E04). Resume-on-new-tab (T07) works; live cross-tab cart sync is not required by §11/§12. Worth a README/viva line. | Measured in E04: two tabs, same identity; A adds → B sees `1 item`; B adds; reading A **without reload** → `tab A shows 1 item`; reload → `2 items` | expected per spec: reload/resume consistency (passes); actual: no live cart broadcast | open (observation) |

## Not run (and why)

| Item | Reason |
|---|---|
| T16 Cloud offline → reconnect → retry | Needs a real Firebase project; Local Mode has no network path (E05 only proves local persistence while offline). |
| T17 write rules / T18 cross-customer read / T19 total tamper | Rules Playground or emulator; T2 owns these (`t2-rules-cases.json`), no emulator here. |
| T22 real NFC tag | No NFC hardware/tag available on this machine. |
| Refresh during an in-flight send | Not attempted: Local Mode writes settle in a few milliseconds, so the in-flight window is not reliably observable through Playwright's CDP round-trips. Per the brief this is labelled NOT RUN instead of being reported as a flaky pass; T16 Cloud timing would be the real test. |
| Real second device / two phones | Single browser only; T08 uses `?as=guest2` contexts as the documented Local Mode stand-in. |
| Excel opening the CSV | Excel is not installed; T20 verifies the guard bytes that make it open as text. |

## Method notes (so the numbers can be trusted)

- Each flow launches one or more **fresh browser contexts**; the Local Mode DB therefore starts empty
  per flow, and one failure cannot contaminate another. Contexts are always closed in `finally`.
- Every wait is bounded (15 s default; per-flow budget 70 s) and a thrown error/timeout is recorded as
  a FAIL check for that flow only, then the suite continues.
- `#file-warning` module-loading console noise on `file://` pages is the only intentionally ignored
  console output (T23); the inline guard still runs and is asserted.
- T15 does not infer audio: the counter page's `AudioContext` is wrapped before its own scripts run and
  `createOscillator` calls are counted (`0` for existing data, `2` for a new order).
- CSV is validated by parsing the downloaded bytes (`parseCsv` + a strict all-cells-quoted regex), not
  by trusting the on-screen announcement.
