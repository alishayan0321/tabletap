# H3 — Network Hunter report (TableTap v5)

| | |
|---|---|
| Owner | **H3 (h3-network)** |
| Scope | Attacks on **Section 12** (order submission, exactly once) plus offline / reload-mid-send / slow network / reconnect / wrong device clock |
| Project | `C:\Users\alish\Downloads\New folder\tabletap` (delivered app, HEAD `c42c3f3`). `customer.js`/`counter.js` were edited **concurrently by other agents** during this work, so `customer.js` is cited by code snippet; every `sync.js`/`config.js` line number below was re-verified against the file after the run |
| Artifact | [`tests/h3-network.test.mjs`](../tests/h3-network.test.mjs) — `node tests/h3-network.test.mjs` (raw output kept in `tests/h3-run.log`) |
| Environment | Windows, Node v26.13.1, Chrome 159 through cached Playwright 1.57 (`%LOCALAPPDATA%\npm-cache\_npx\0b9ff77863cb6e9f\node_modules\playwright`), static server from `tests/serve.mjs` |
| Result | **PASS 157 · FAIL 1 · NOT RUN 4 · LIMITATION 5 · 1 finding (F-001, minor)** |

## 0. Verdict in one paragraph

Section 12 survives every attack I could actually run in this delivery. In Local Mode the order flow needs no
network at all: with the browser forced offline after page load, a guest still added an item, opened the review
sheet, confirmed, got **TT-1001**, lost the cart and pending, saw the tracker, and the already-loaded counter
tab updated live through `BroadcastChannel`. Five "Confirm then reload immediately" trials, a restored frozen
pending, a re-send after reconnect and a 500 ms-per-asset slow load all ended with **exactly one order and no
half state**. The one defect is small but real: after a *definite refusal* the review sheet keeps an enabled
"Confirm & Send to Kitchen" button that silently does nothing (F-001). Cloud Mode's network behaviours are
**not run** — there is no Firebase project in this build — so they are desk-checked statically only.

## 1. Mode truth (read before the tables)

`config.js:28` still has every `CONFIG.FIREBASE` value as `"REPLACE_ME"`, so `isLocalFirebaseConfig()` is true,
`initSync()` takes `mode === "local"` (`sync.js:1910-1913`) and Firebase is never imported. The delivered app is
**Local Mode**: one JSON document in `localStorage` (`tabletap:v1:db`), cross-tab notices through
`BroadcastChannel('tabletap-db')`, Web Locks around every read-modify-write. **Cloud Mode cannot be configured
or verified here** (no database, no rules deployment, no staff user), so no Cloud observation is claimed.

Status vocabulary:

| Status | Meaning |
|---|---|
| **PASS (observed)** | Executed in a real browser; the stated observation was seen this session. |
| **FAIL (observed)** | Executed; the observation contradicts the spec. Filed as a finding. |
| **PARTIAL** | Only code-traced, or the state existed but the exact branch was not exercised. Never counts as PASS. |
| **NOT RUN** | Not executed; the reason and what would be needed are given. |
| **LIMITATION (observed)** | Executed and understood, but outside what the spec promises (browser/hosting constraint or the Local Mode trust model). Not a defect against the spec. |

## 2. Attacks and statuses

| # | Attack | How | Status | Evidence |
|---|---|---|---|---|
| 1 | **Offline after load** — add, begin, confirm | `context.setOffline(true)` after entering table 4 | **PASS** | S1.09–S1.15: order written with `navigator.onLine === false`, `TT-1001`, cart + pending cleared, tracker shown |
| 2 | Offline — counter tab already open | counter loaded before the cut, order placed offline | **PASS** | S1.16–S1.17: ticket `TT-1001` arrived live over `BroadcastChannel` (no network) |
| 3 | Offline — **reload the page** | `page.reload()` while offline | **LIMITATION** | S1.18: `net::ERR_INTERNET_DISCONNECTED`; no service worker (`registrations=0`). Static site over HTTP needs the server/Vercel; the spec does not require a service worker. Not an app data failure |
| 4 | Offline → back online | `setOffline(false)`, reload | **PASS** | S1.19–S1.21: seating resumes, order still there, cart still empty |
| 5 | Reload with the **item sheet open** | configure Large ×2 + note, reload | **PASS** | S2a.01–S2a.07: sheet closed, item not added, no pending, table/seating kept, Begin Order locked |
| 6 | Reload with the **review sheet open** (before Confirm) | Begin Order (draft saved), reload | **PASS** | S2b.01–S2b.07: draft `frozen === null` discarded, cart restored (Rs. 320), sheet not reopened, no order |
| 7 | Reload **mid-cart** | 2 lines / 3 items, reload | **PASS** | S2c.01–S2c.05: 3 items and Rs. 1,460 kept, table kept |
| 8 | **Confirm then reload immediately** ×5 | click Confirm, reload in the same turn (0–40 ms variants), fresh context each | **PASS** | S2d.1–S2d.5: **all five = outcome A** — one order, tracker, cart + pending cleared, sheet closed |
| 9 | **Restored frozen pending, order absent** (§12.10) | fabricated `tabletap:v1:pending:…` via `sync.savePendingSubmission`, reload | **PASS** | S3.01–S3.18: frozen sheet restored, Confirm hidden+disabled, no steppers, kitchen note locked, locked note explains, Retry (double-tapped) creates **exactly one** order with the **same** `orderKey`/`TT-1001`; counter unchanged at 1000 |
| 10 | Restored pending where the **order already exists** | same key as an existing order, reload | **PASS** | S3.19–S3.23: cart + pending cleared, tracker shows `TT-1001`, no stuck sheet, still exactly one order |
| 11 | **Clock +4 h** on a second tab | `Date.now` override via `addInitScript`, same context/identity | **PASS** + LIMITATION | S4a.03–S4a.07: exact banner "This session has timed out, please ask staff", all 18 add buttons disabled, Begin Order disabled with the same text, no order, `lastActivityAt` **not** refreshed |
| 12 | **Clock −2 h** | skewed tab reserves (timestamps 2 h in the past) | **PASS** + LIMITATION | S4b.01–S4b.04: age 2 h, a correct tab still live, order succeeds once |
| 13 | **Clock −4 h** | skewed tab reserves (timestamps 4 h in the past) | **PASS** + LIMITATION | S4c.01–S4c.07: correct tab sees expired, ordering blocked, forced Add changes nothing, activity not refreshed |
| 14 | **Slow network** | `context.route('**/*.{js,css}')` delayed 500 ms each | **PASS** | S5.01–S5.06: 6 assets delayed, app loads (2.5 s final run; 4.7–5.4 s in earlier runs), 18 items, locked button correct, 0 page errors, order still exactly once |
| 15 | **Reconnect** (customer + counter) | offline → order 1 → online → order 2 | **PASS** | S6.01–S6.11: badge "Local (this browser only)", order 1 seen off-line, order 2 seen after reconnect, DB holds `TT-1001`+`TT-1002`, counter 1002 |
| 16 | **Refused write during Confirm** (§12.6 failure) | `Storage.setItem` throws on the order write | **FAIL → F-001** | S8.01–S8.10: failure reported ("Could not save the order on this device."), cart kept, pending dropped, no order; **but a second Confirm does nothing** (F-001). Back to menu → Begin Order → Confirm then places exactly one order (`TT-1002`) |
| 17 | **Sending state** (§12.2/§12.3) | hold the `tabletap-db` Web Lock so allocation waits | **PASS** | S9.01–S9.07: label `"Sending…"`, Confirm disabled, cart bar locked, no order yet, one draft pending; after release, exactly one order `TT-1001`, sheet closed |
| 18 | Cloud write timeout / `TIMEOUT` code | — | **NOT RUN** | Needs Firebase. Desk-checked: `withWriteTimeout`, `WRITE_TIMEOUT_MS 8000`, `failResult("TIMEOUT")` (§6) |
| 19 | Cloud reconnect badge / `.info/connected` | — | **NOT RUN** | Local Mode connection is always `"local"` |
| 20 | Cloud `serverTimeOffset` clock correction | — | **NOT RUN** | Local `getServerNow()` is `Date.now()` |
| 21 | Cloud single-flight across two tabs | — | **NOT RUN** (code: `pendingOrderAttempts`) | Two-tab join is Cloud-only in effect; Local writes serialise on the Web Lock |
| 22 | Cloud "never fall back to Local" | static check | **PASS (static)**; runtime **NOT RUN** | `mode` assigned once at `sync.js:1910` |
| 23 | `§12.8` TIMEOUT→`getOrder` and `§12.9` ambiguous locked editing | — | **NOT RUN** | Local writes cannot time out, so `confirmedAbsent` is never `false` here |

## 3. Section 12 walk-through (what was actually seen)

| Step | Requirement | Status | Evidence |
|---|---|---|---|
| 12.1 | Order key + pending saved when the review sheet opens | **PASS** | S1.08 (pending key while offline), S2b.01–02 (draft has `frozen: null`) |
| 12.2 | Confirm disabled + `Sending…` | **PASS** | S9.01–S9.02 (`label="Sending…"`, disabled, cart bar locked) |
| 12.3 | Allocate `orderId` and save it immediately | **PASS** | S9.06 (`TT-1001` after the hold), S1.10 (allocated offline) |
| 12.4 | Freeze the payload; retries resend exactly it | **PASS** | A frozen payload is what survives and is re-sent (S3.11–S3.13: same key, same `TT-1001`); draft before Confirm has `frozen: null` (S2b.02) |
| 12.5 | Seating still valid before writing | **PARTIAL** | Traced only: `sync.js` `submitOrderLocal` re-checks ownership/expiry, `submitOrderCloud` re-reads the table; no runtime seating-refusal produced here (S8's refusal is a storage failure) |
| 12.6 | Order + `lastActivityAt` in one update | **PASS** (Local) | Single document write under one lock; DB after success contains the order and refreshed activity (S1.09–S1.13). Cloud multi-path update: static only (§6) |
| 12.7 | Success clears cart + pending, shows tracker | **PASS** | S1.11–S1.15, S3.15–S3.17, S9.05–S9.07 |
| 12.8 | On TIMEOUT/refusal read `/orders/{key}` first | **PARTIAL** | Refusal observed (S8: no order written, honest message). `TIMEOUT` NOT RUN. Note: the client does not re-read for non-TIMEOUT codes; it relies on the sync layer's pre-write existence check (`submitOrderLocal`) / the failure-branch re-read in `submitOrderCloud` |
| 12.9 | Otherwise keep cart, say not confirmed, offer Retry | **PARTIAL** | Frozen+absent state observed (S3.03–S3.04): retry offered and works. Wording observed is "The earlier attempt was not saved…" from `openReviewSheet()`'s confirmed-absent branch, not the literal "Not confirmed yet"; the exact §12.9 string belongs to the unknown outcome, NOT RUN |
| 12.10 | On refresh, check the pending before anything else | **PASS** | S3.02 (sheet restored from a frozen pending after reload); S3.20 (existing order resolves it without a stuck sheet) |
| last ¶ | Edit after a failed attempt needs a confirmed-absent order | **PASS** (absent case) | Draft is dropped on reload (S2b.03); confirmed-absent lets editing resume (`isEditingLocked` false) and Retry re-sends the frozen key; ambiguous lock NOT RUN |

## 4. Cloud Mode desk-check (static evidence only — no runtime claim)

Quoted from the files as they are today (the suite re-derives these line numbers on every run):

```
config.js:22   WRITE_TIMEOUT_MS: 8000,
sync.js:1014   function withWriteTimeout(promise) {
sync.js:1015   const milliseconds = Number(CONFIG.WRITE_TIMEOUT_MS) > 0 ? Number(CONFIG.WRITE_TIMEOUT_MS) : 8000;
sync.js:1290   if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
sync.js:1093   unsubscribers.push(api.onValue(api.ref(db, ".info/connected"), function onConnected(snapshot) {
sync.js:1096   updateConnectionStatus(connected ? "live" : "reconnecting");
sync.js:1100   unsubscribers.push(api.onValue(api.ref(db, ".info/serverTimeOffset"), function onServerTimeOffset(snapshot) {
sync.js:1103   serverTimeOffset = typeof value === "number" && Number.isFinite(value) ? value : 0;
sync.js:2172   if (mode === "cloud") return Date.now() + serverTimeOffset;
sync.js:89     const pendingOrderAttempts = new Map();
sync.js:1990   if (canJoin && pendingOrderAttempts.has(orderKey)) {
sync.js:1449   await withWriteTimeout(api.update(api.ref(cloud.db), paths));
sync.js:1910   mode = isLocalFirebaseConfig() ? "local" : "cloud";
sync.js:1179   const appModule = await import(cdnBase + "firebase-app.js");
sync.js:1210   const credential = await withWriteTimeout(authModule.signInAnonymously(cloud.auth));
```

What the code shows (verified by the static checks S7, not executed against Firebase):

- **8 s write timeout, returned not thrown.** `withWriteTimeout` rejects with a tagged error after
  `CONFIG.WRITE_TIMEOUT_MS` (8000) and every Cloud mutation converts it to `failResult("TIMEOUT", …)`; late
  settlement is ignored. TIMEOUT therefore means "not confirmed", as §12 requires.
- **`TIMEOUT` then verification.** In `submitOrderCloud`, a failed/timed-out `update` is followed by a read of
  `orders/{orderKey}`; if the order is there it is returned as success, otherwise the table is re-read to
  report `SEATING_CLOSED` / `SEATING_EXPIRED` before the generic failure (§12.8).
- **Connection + clock.** `.info/connected` maps to `live`/`reconnecting`; `.info/serverTimeOffset` feeds
  `getServerNow()` in Cloud Mode only.
- **Single flight.** `submitOrder` joins the in-flight promise per `orderKey` before any write.
- **One multi-path update.** The order record and `tables/{id}/lastActivityAt` are written in the same
  `update()` call (§12.6).
- **No runtime fallback.** `mode` is assigned exactly once (S7 asserted exactly one assignment in the file);
  Cloud failures return an error view instead of Local Mode.
- **Local init cannot hang offline.** `initLocal()` performs no network access (asserted), so Local Mode's
  start-up is purely storage.

**Desk-check risk (not a run finding, because Cloud Mode cannot run here):** the three CDN imports at
`sync.js:1179-1181` are `await import(...)` calls that are **not** wrapped by `withWriteTimeout` and have no
timeout or retry of their own (only `signInAnonymously` at `sync.js:1210` is wrapped). A network that *fails*
fast is handled (the `catch` returns `CLOUD_INIT_FAILED` and the page shows "Try again"), but a **stalled**
connection would leave `initSync()` pending indefinitely with the loading view and no message — a §21 concern
("every loading/offline/failed state has a clear message and a next action"). Unverified; recommend bounding
the imports in a future Cloud pass.

## 5. Findings (B.6 format)

```
F-001 | minor | owner: B3 | found by: H3
Where: customer.js — handleConfirmSend, first guard `if (!pending || pending.frozen) return;`,
       reached after handleSubmitResult's definite-refusal block
       `clearPendingSubmission(state.identity.sessionId, state.seatingId); state.pending = null;`
       (quoted by code, not by line number: the file is being edited concurrently and numbers drift)
Problem: After a definite refusal (a refused storage write, SEATING_CLOSED, …) the review sheet
       stays open with an enabled "Confirm & Send to Kitchen" button that silently does nothing.
       handleSubmitResult already set state.pending = null, so a second Confirm returns at
       `if (!pending || pending.frozen) return;`: no message change, no order, no state change.
Reproduce: 1) open ?table=6, add Double Espresso, press Begin Order
       2) force a refused write — the test injects a Storage.setItem failure on the second db write
          (the order write; the first is the order-number allocation)
       3) read the message ("Could not save the order on this device."), press Confirm again
       4) nothing happens: message unchanged, orders 0, pending 0
       5) the only working retry is Back to menu → Begin Order → Confirm (then TT-1002, one order)
Expected / actual: expected — the visible next action retries, or the sheet says what to do next;
       actual — the primary button is inert and the app looks broken.
Spec: Section 12.9 (keep the cart, offer the retry) and Section 21 (every failed state has a clear
       message and a next action)
Status: open
```

No other defect was observed. Everything else that looked odd is either a hosting constraint or a documented
Local Mode trust limitation (§7).

## 6. NOT RUN (complete list, with what it needs)

1. **Cloud write timeout → `TIMEOUT` → `getOrder` verification** (`§12.8`). Needs a real Firebase project:
   `databaseURL`, `database.rules.json` deployed, anonymous auth enabled, plus a way to stall a write.
2. **Cloud reconnect** — `.info/connected` transitions, `reconnecting` badge, missed-write recovery. Needs the
   same project and a controllable network.
3. **Cloud `serverTimeOffset` clock correction** (`§8.4`). Needs the project; Local Mode uses `Date.now()`.
4. **Cloud single-flight across two tabs / "never fall back to Local" at runtime.** Code is present and
   desk-checked, but the behaviour cannot be observed without a backend.
5. **`§12.9` ambiguous frozen state** (frozen pending + `getOrder` unknown ⇒ editing locked). Local Mode's
   `getOrder` always resolves (exists or absent), so `confirmedAbsent` is never `false`; reaching it needs a
   Cloud timeout. Code exists at `customer.js:914-916` and `1044-1048`.
6. **Cloud slow-network behaviour** (writes, listeners, reconnect). Local Mode has no network in its own logic.

## 7. Limitations observed (not defects)

1. **Offline reload of the page itself is impossible** for a static site served over HTTP
   (`ERR_INTERNET_DISCONNECTED`); no service worker exists and the spec does not require one. The server/Vercel
   is the thing that is offline, not the app's data — the order was already safe in `localStorage`.
2. **Wrong clock, Local Mode**: timers and expiry come from the device clock (`getServerNow()` = `Date.now()`),
   so a clock 4 h ahead makes a healthy seating look timed out, and a clock 4 h behind writes timestamps a
   correct-clock tab reads as expired (guest blocked until staff clear). No accidental unlock was observed:
   the skewed tab could not order and could not refresh `lastActivityAt` (S4a.06–S4a.07, S4c.05–S4c.07).
   Cloud Mode would use `serverTimeOffset` (NOT RUN).
3. **Two tabs with different clocks disagree** about expiry — expected, same root cause.
4. **A clock 2 h behind is absorbed** by the 3 h idle limit, so nothing visible goes wrong in that direction.
5. **`§12.9` wording**: in the confirmed-absent case the sheet says "The earlier attempt was not saved…"
   instead of the literal "Not confirmed yet". It is arguably more accurate (the order was confirmed absent),
   and Retry with the same key is offered as required.

## 8. Method, isolation, honesty notes

- Every scenario uses a **fresh browser context** (fresh `localStorage`) and closes it in `finally`; the browser
  and static server are closed at the end. Scenarios cannot contaminate each other.
- No product file was edited (`git status` shows `customer.js`, `sync.js`, `counter.js`, `index.html`,
  `config.js` untouched by me). No download, install or credential was created; Playwright and Chrome were
  already cached.
- **Reload-mid-send honesty**: all 5 trials landed in outcome **A** (order written) — in Local Mode the write
  completes in the same task as the click, so the "reload landed between frozen-save and order-write" window is
  sub-millisecond and was not hit. The states that outcomes B and C represent were exercised directly instead:
  **B** = frozen pending restored + Retry → one order (S3), **C** = draft discarded, cart kept, no order (S2b).
- **Moving target**: while this suite ran, other agents were editing `customer.js`/`counter.js` (an H1 fix that
  clears a stale cart when another tab places the seating's order, plus encoding churn; files last written
  22:31:08, final run ~22:37). Those edits are **not mine** — I touched only `tests/h3-*` and this report — and
  the suite was run twice after them with identical counts (157 / 1 / 4 / 5). `sync.js` was last written 22:13:06
  and every `sync.js`/`config.js` line number quoted below was verified against it after the run. Re-run the
  suite once more if the product files move again; it is self-contained and re-derives its static quotes.
- The fabricated frozen pending in S3 is written through the product's own `sync.savePendingSubmission`, with
  the real session/seating identity read from `sync.getCurrentIdentity()`, so the storage shape is the app's,
  not the test's.
- The refused-write injection (S8) wraps `Storage.prototype.setItem` in the page only, and throws on the
  **second** db write so the order-number allocation succeeds and the *order* write is what fails.
- A trailing `git status` note: `tests/h3-scratch.mjs` (my temporary probe) had been committed by another
  agent's commit; it is deleted in this change set.

## 9. Reproduction and output tail

```powershell
cd "C:\Users\alish\Downloads\New folder\tabletap"
node tests/h3-network.test.mjs        # ~3 minutes; exit code 1 only because F-001 is asserted as a check
```

Last lines of the final run:

```text
PASS  S9.01 Confirm is disabled and says Sending… while the write is in flight (§12.2)  [label="Sending…" disabled=true]
PASS  S9.02 the cart bar is locked during the send  [Sending…]
PASS  S9.03 no order exists yet while the send is in flight  [orders=0]
PASS  S9.04 a draft pending exists during the send  [pending=1]
PASS  S9.05 the send completes after the delay with exactly one order  [orders=1]
PASS  S9.06 exactly one order number was allocated (§12.3)  [TT-1001]
PASS  S9.07 the review sheet closed and the cart is cleared

================ H3 SUMMARY ================
PASS 157 · FAIL 1 · NOT RUN 4 · LIMITATION 5

Failures:
 - S8.07 the visible next action after a refusal is actionable (see F-001) — observed: orders=0, message unchanged → inert Confirm
...
Findings:
 - F-001 | minor | owner: B3 | customer.js — handleConfirmSend, first guard `if (!pending || pending.frozen) return;`, reached after handleSubmitResult's definite-refusal block sets state.pending = null

Page errors: 0 (none unexpected)
Console errors: 0
```

(The full run is in `tests/h3-run.log`; the failure line is deliberate — it asserts the behaviour F-001
describes and fails for the same reason the guest sees a dead button.)

## 10. Files I touched

- `tests/h3-network.test.mjs` — new (this suite).
- `tests/h3-run.log` — raw output of the final run.
- `reports/H3-network.md` — this report.
- Deleted `tests/h3-scratch.mjs` (my temporary probe, committed by another agent's commit).

No product code, no tests owned by other agents, no report owned by another agent.

---

## Lead addendum (post-fix verification, 2026-12-17 late)

- H3 F-001 (inert second Confirm after a definite refusal) was FIXED in customer.js handleConfirmSend: when no pending draft exists it now creates a fresh orderKey + pending and proceeds. Re-running this script afterwards: the F-001 branch in S8 now observes a working retry (the old assertion "message unchanged -> inert Confirm" is obsolete and the branch's follow-up click times out). All other H3 checks remain green (156 PASS before the obsolete branch).
- H4 F-001 (24 px .menu-card-title tap target) FIXED in styles.css: min-height 44 px + padding, flex centred. H4 F-003 (KPI label ellipsis at 768) FIXED: labels wrap instead of ellipsis. H4 F-004 (ticket quantity on its own line) FIXED: counter.js wraps qty + name in .ticket-line-main flex row. H4 F-002 (one BODY stop in the native dialog Tab cycle) remains a documented minor (Escape and focus return work).
- H1 F-001 (stale second-tab cart after another tab's successful order) FIXED in customer.js: when the seating's order count grows and this tab is not sending, the stale cart is dropped. 	ests/h1-race.test.mjs Attack 7a was updated by the lead to assert the fixed behaviour (it previously asserted the defect). H1 F-002 (glued announcement sentences) FIXED in counter.js. Race suite after fixes: 182/182.
- Encoding incident: bulk edits made with PowerShell Get-Content/Set-Content double-encoded a few non-ASCII glyphs (bullet, em dash, multiplication sign) in customer.js, counter.js, styles.css; repaired with 	ests/fix-mojibake.mjs; suites re-run green.
