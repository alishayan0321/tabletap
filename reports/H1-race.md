# H1 — Race Hunter report (TableTap v5, Local Mode)

Agent: **H1 Race Hunter** · Phase: 2 · Status: **PASS (all 182 assertions)** · Living doc
Owned files: `tests/h1-race.test.mjs`, `tests/h1-harness.mjs`, `reports/H1-race.md`. H1 changed **no product file**.

## 1. Tested revision and environment

| Item | Value |
|---|---|
| Project | `C:\Users\alish\Downloads\New folder\tabletap` |
| Git HEAD at the quoted run | `c42c3f3` ("fix: close C1 majors — storage-owned UI hint via sync.js …") |
| Product hashes printed by the test | `sync.js=56af765d551a3ee6 customer.js=643a001eed9995f8 counter.js=9c476cad52d79748 utils.js=a0fb84f1f1cd161b` |
| Mode | Local Mode (`config.js` Firebase values are `REPLACE_ME`; Firebase never loaded) |
| Browser | cached Playwright + `chromium.launch({headless:true, channel:'chrome'})` |
| Server | `tests/serve.mjs` `startServer(0)` (port 0, no dependencies) |
| Command | `node tests/h1-race.test.mjs` (exit 0 = every assertion passed) |
| Result | **182 passed · 0 failed · 0 console errors · 0 page errors** in every attack |

Revision note: the first draft pass ran while B3's C1 fixes landed (`c42c3f3` moved the last-visit hint into `sync.js` and closed sheets when a seating ends). The harness reads the hint through `sync.loadUiHint()` now, and every number below is from the post-C1 revision. The script prints the four hashes at the start of every run, so a later run can be compared honestly against this report.

## 2. Attacks, status and headline evidence

| # | Attack | Checks | Status | Evidence (real output) |
|---|---|---|---|---|
| 1 | Double-tap Begin Order, then triple-tap Confirm in the same tab | 20 | **PASS** | One draft, one order. `afterFirst={"disabled":true,"text":"Sending…"}`, `samePromise=true`, both same-key calls return `TT-1001`, 1 tracker card, 1 counter ticket, 0 pending/cart keys |
| 2 | Two tabs of one customer on table 7 | 14 | **PASS** | Tab B resumes (`view-session`, not in-use), reload restores the 2-item cart from storage, A's submit appears in B's tracker without reload, 1 order, console clean |
| 3 | Two identities on free table 8 at the same instant (same context, `?as=guest2`) | 10 | **PASS** | Exactly one `view-session` and one `view-in-use` ("Table 8 is currently in use"); DB owner = the session-view identity; the blocked identity recovers after staff clear and then owns t8 |
| 4 | Two staff screens race one ticket: Start Preparing, Mark Ready, Mark Served | 19 | **PASS** | Both clicks dispatched, one transition each time; live regions `"Order TT-1001 is now Preparing."` vs `"Cannot move order from preparing to preparing."`; final `served`, one numeric `servedAt`, one history row, no duplicate |
| 4b | Both staff screens clear the same table at once (two-stage clear) | 8 | **PASS** | Table free once; the served order is not rewritten; 1 history row; exactly one `"Table 2 cleared."` announcement; loser gets `"Table is not in clearing state …"`; both dialogs close |
| 5a | Staff clears table 9 while a draft review is open, then the customer confirms | 11 | **PASS** | Customer shown Closed; the product now closes the sheet and disables Confirm (click is a no-op); the in-memory stale payload is refused `SEATING_CLOSED` with the exact message; 0 orders; t9 free |
| 5b | Staff clears while the customer watches the tracker | 10 | **PASS** | Tracker loses the ghost card (0 cards), cart bar hidden, order `cancelled` with one `cancelledAt`, t10 free, history row once |
| 5c | Clear begun (not finished), customer tries to order | 10 | **PASS** | `beginClearTable` → clearing; submit refused `SEATING_CLOSED`; 0 orders; after finish t11 free and the Closed view does not silently re-enter a session |
| 6 | Repeated listeners, chimes, DOM duplication | 17 | **PASS** | First load silent; **3 new orders = 3 chimes (6 tones), not 9**; a status move = 0 chimes; waiter call = +1 chime; ack = 0; exactly 12 `.table-card`; 4 distinct ticket keys/ids; 4 tracker cards |
| 7a | Stale second tab after tab A's order succeeded | 9 | **PASS / F-001** | B keeps rendering its 2-item cart, tracker shows `TT-1001`; a second deliberate Confirm creates a second distinct order (`TT-1001`, `TT-1002`, different order keys) |
| 7b | Both tabs load the same frozen pending and press Retry together | 14 | **PASS** | Both Retry buttons clicked; exactly **1** order stored, both tabs end with 1 card, both return `TT-1001`, `meta.orderCounter` still 1001 (no second allocation) |
| 7c | Cross-tab API race on the same orderKey with two pre-allocated ids | 10 | **PASS** | Both resolve success with the stored `TT-1001`; only one order exists; the unused `TT-1002` never appears on an order (numbering gap only) |
| 8 | Waiter double-tap, cooldown, wrong identity | 10 | **PASS** | Buttons disabled by first tap → 1 waiter record; second tap gets `"Please wait 30 before calling staff again."`; guest2 only sees in-use; wrong-identity API call refused `SEATING_CLOSED` |
| 8b | Two truly concurrent waiter requests on a fresh table | 6 | **PASS** | Exactly one success + one `COOLDOWN`; one waiter object stored |
| 9 | 10 concurrent `allocateOrderNumber()` | 7 | **PASS** | `["TT-1001" … "TT-1010"]`, unique, `meta.orderCounter=1010`, request order preserved (Web Locks FIFO) |
| 10 | Two concurrent distinct orderKeys from one page | 7 | **PASS** | Both stored `pending`, distinct ids `TT-1001`/`TT-1002`, same seating |

16 sections, 182 assertions, two consecutive full runs with the same hashes (both 182/182).

## 3. Findings (B.6 format)

```
F-001 | minor | owner: B3 | found by: H1
Where: customer.js:1268 finishOrderSuccess() + customer.js:497 adoptSeating() (cart is loaded into memory only when a tab
       adopts a seating; a successful order clears the shared cart key and the submitting tab's state,
       but another open tab never reloads its in-memory cart)
Problem: after tab A sends an order, tab B (same identity, same seating) keeps showing the old cart
       and an enabled "Begin Order". Pressing Begin Order + Confirm in tab B creates a SECOND order
       with a new orderKey and a new orderId. The tracker in tab B does show A's order live, so the
       duplicate needs a second deliberate Confirm; no orderKey is reused and no write-once rule breaks.
Reproduce:
       1) same browser context, tab A and tab B both open /?table=5 (B resumes)
       2) add Flat White Large ×2 in A (B loaded the same cart before the order)
       3) A: Begin Order → Confirm & Send (succeeds, TT-1001; cart key removed)
       4) observe B: cart still "2 items", tracker already shows TT-1001
       5) B: Begin Order → Confirm & Send → DB now has TT-1001 and TT-1002 (both "pending")
Expected / actual: the second tab should not present an already-ordered cart as sendable (or should
       at least warn). Actual: it does, and a second explicit Confirm creates a second real order.
Spec: §12 (clear cart + pending on success; exactly-once per orderKey), §11 (second tap/tab resumes,
       no lock-out). Exactly-once is NOT violated (two different orderKeys); this is a stale-view UX
       defect, so H1 rates it minor, not critical. Suggested minimal fix: subscribe the customer page
       to the storage/channel cart change (or reload the cart when the seating's cart key disappears)
       and clear state.cart + re-render when the seating's own order list gains a new order.
Status: open
```

```
F-002 | minor | owner: B4 | found by: H1
Where: counter.js:1184 onClearConfirm() failure branch (announce(message + " The table list has been refreshed."))
       with sync.js:952 finishClearTableLocal() message "Table is not in clearing state"
Problem: when two staff screens clear the same table at once, the losing screen announces
       "Table is not in clearing state The table list has been refreshed." — two sentences run
       together and the first one has no full stop. Cosmetic only (state is correct: table free once).
Reproduce: reserve a table, open counter in two tabs, open Clear Table on both, click "Clear Table"
       in both at once; read the loser's #live-region.
Expected / actual: a single readable sentence; actual is the concatenation above.
Spec: §17 counter announcements (readable live-region text), B.6 polish.
Status: open
```

Observations that are **not** findings:

- **Order-number gaps under a same-orderKey race.** In 7c both tabs pre-allocate (`TT-1001`, `TT-1002`); the loser's number is never used, so numbering skips. This follows the contract's allocate-then-write order and is cosmetic in Local Mode.
- **Staff losing a status race** gets an honest `BAD_TRANSITION` announcement ("Cannot move order from preparing to preparing."); no duplicate write, no console error. Correct.
- **C1 fix confirmed:** after `c42c3f3` the last-visit hint lives in `sync.js` storage per identity and the customer sheets close when a seating ends; attacks 2, 5a and 7b depend on that and pass.

## 4. What is NOT simulatable locally (honest limits)

- **True two phones in Local Mode.** Local Mode keeps the whole database in `localStorage['tabletap:v1:db']`, which is per browser context/profile. Two contexts are two independent databases, so a real device-vs-device reservation race cannot be produced against one store. Attack 3 therefore emulates "two customers on one shared store": two tabs of one context, one default identity and one `?as=guest2` identity (different `tabletap:v1:sessionId[:as]` keys, same DB). This is the realistic Local Mode equivalent, and it is labelled as such in the script.
- **Cloud Mode equivalents.** No Firebase config in this checkout (`REPLACE_ME`), so cloud `runTransaction` races, rules `.write: !data.exists()`, multi-device latency, reconnect and server-clock skew under races are **NOT RUN (traced by H2/H3)**. The same attacks are written against the contract so they can be re-pointed at Cloud Mode by only changing `config.js`.
- **Cross-device NFC tap timing** (two physical taps a few ms apart) is approximated by `Promise.all` page loads; Local Mode cannot do better.

## 5. Actual run output (tail of the quoted run; one very long result array is shown as `[...]`)

```
Product hashes at run start: sync.js=56af765d551a3ee6 customer.js=643a001eed9995f8 counter.js=9c476cad52d79748 utils.js=a0fb84f1f1cd161b
TableTap H1 race hunt — Local Mode, server http://127.0.0.1:...

=== Attack 8b — two truly concurrent waiter requests on a fresh table ===
PASS A8b customer session on table 12
EVID A8b concurrent waiter results = [{"success":true},{"success":false,"code":"COOLDOWN","message":"Please wait 30 before calling staff again."}]
PASS A8b exactly one of the two concurrent calls succeeds — [{"success":true},{"success":false,"code":"COOLDOWN","message":"Please wait 30 before calling staff again."}]
PASS A8b the other call is refused COOLDOWN with a wait message — [{"success":true},{"success":false,"code":"COOLDOWN","message":"Please wait 30 before calling staff again."}]
PASS A8b only one waiter call is stored in the DB — {"type":"water","requestedAt":1797528204236,"acknowledgedAt":null}
PASS A8b: no uncaught page errors — {"pageErrors":[],"consoleErrors":[]}
PASS A8b: no console errors — {"pageErrors":[],"consoleErrors":[]}

=== Attack 9 — 10 concurrent allocateOrderNumber() calls ===
PASS A9 page is initialized
EVID A9 allocated ids = ["TT-1001","TT-1002","TT-1003","TT-1004","TT-1005","TT-1006","TT-1007","TT-1008","TT-1009","TT-1010"]
PASS A9 all ten allocations succeed — []
PASS A9 all ten numbers are unique — ["TT-1001","TT-1002","TT-1003","TT-1004","TT-1005","TT-1006","TT-1007","TT-1008","TT-1009","TT-1010"]
PASS A9 the numbers are exactly TT-1001..TT-1010 — ["TT-1001","TT-1002","TT-1003","TT-1004","TT-1005","TT-1006","TT-1007","TT-1008","TT-1009","TT-1010"]
NOTE A9 request order preserved: yes (Web Locks FIFO)
PASS A9 meta.orderCounter ends at 1010 — 1010
PASS A9: no uncaught page errors — {"pageErrors":[],"consoleErrors":[]}
PASS A9: no console errors — {"pageErrors":[],"consoleErrors":[]}

=== Attack 10 — two concurrent distinct orderKeys from one page ===
PASS A10 session on table 4
EVID A10 concurrent distinct-key results = [{"success":true,"orderId":"TT-1001","orderKey":"ok_ebf60920fb5b4eb695c061bd3a65e77d"},{"success":true,"orderId":"TT-1002","orderKey":"ok_2def60b53d2c470aacf6425b7a7352da"}]
PASS A10 both concurrent orders succeed — [...]
PASS A10 exactly two orders are stored — orders=2
PASS A10 the two orders got two distinct orderIds — ["TT-1001","TT-1002"]
PASS A10 both stored orders are pending in the one seating — [{"status":"pending","seating":true},{"status":"pending","seating":true}]
PASS A10: no uncaught page errors — {"pageErrors":[],"consoleErrors":[]}
PASS A10: no console errors — {"pageErrors":[],"consoleErrors":[]}

------------------------------------------------------------
RESULT ALL ASSERTIONS PASSED — passed=182 failed=0 total=182
------------------------------------------------------------
```

Key evidence lines from the same run (long arrays shortened with `...`; the full log is reproduced by the command in §6):

```
EVID A1 triple-tap receipt = {"before":{"disabled":false,"text":"Confirm & Send to Kitchen"},"afterFirst":{"disabled":true,"text":"Sending…"}}
EVID A1 same-orderKey submit probe = {"samePromise":true,"first":{"success":true,"orderId":"TT-1001"},"second":{"success":true,"orderId":"TT-1001"}}
EVID A3 visible views after the simultaneous entry = {"default":["view-session"],"guest2":["view-in-use"]}
EVID A4 Start Preparing race receipts = [{"clicked":true,"disabledImmediately":false,"disabledAfterRender":true,...},{"clicked":true,...,"disabledAfterRender":true,...}]
EVID A4 live regions after the preparing race = {"staffA":"Order TT-1001 is now Preparing.","staffB":"Cannot move order from preparing to preparing."}
PASS A4 servedAt is one finite number — 1797528166135
EVID A4b live regions after the dual clear = {"staffA":"Table 2 cleared. Unfinished orders were cancelled.","staffB":"Table is not in clearing state The table list has been refreshed."}
EVID A5a stale frozen-payload submit after the clear = {"success":false,"code":"SEATING_CLOSED","message":"This session has closed, please ask staff"}
PASS A6 3 new orders produced exactly 3 chimes (6 tones), not 9 chimes — tones=6 chimes=3
PASS A6 the waiter call added exactly one chime — tones=8 chimes=4
PASS A6 the table grid still has exactly 12 cards — count=12
EVID A7a Tab B cart after Tab A's successful order = 2 items
EVID A7a stored orders after the second confirm = [{"orderId":"TT-1001",...},{"orderId":"TT-1002",...}]
EVID A7b retry click receipts = [{"clicked":true,"disabledImmediately":true,"disabledAfterRender":true,"text":"Retry"}, ...]
PASS A7b the stored order keeps the one allocated id TT-1001 — TT-1001
EVID A7c concurrent same-orderKey results = {"tabA":{"success":true,"orderId":"TT-1001"},"tabB":{"success":true,"orderId":"TT-1001"}}
EVID A8b concurrent waiter results = [{"success":true},{"success":false,"code":"COOLDOWN","message":"Please wait 30 before calling staff again."}]
```

Per-attack assertion counts: A1 20, A2 14, A3 10, A4 19, A4b 8, A5a 11, A5b 10, A5c 10, A6 17, A7a 9, A7b 14, A7c 10, A8 10, A8b 6, A9 7, A10 7.

## 6. How to reproduce

```
cd "C:\Users\alish\Downloads\New folder\tabletap"
node tests/h1-race.test.mjs
```

The script is dependency-free apart from the cached Playwright install (override with `TABLETAP_PLAYWRIGHT`). It starts its own server on port 0, uses a fresh context per attack (tables 1–12 are reused across isolated contexts), closes every context and the server in `finally`, and exits non-zero if any assertion fails. Attack 3 explicitly documents the Local Mode two-phone limit inside the test output, and the report repeats it.
