# TableTap — Gate 0 plan (Orchestrator)

Mode: **Swarm mode** — this session can launch real subagents and can execute code (Node 26, PowerShell, Playwright 1.57 cached, Chrome/Edge installed). No human is in the loop mid-turn: everything that the protocol reserves for the human (`proceed`, `next`, final acceptance) is recorded as **PENDING HUMAN**, never self-approved.

Source of truth: `C:\Users\alish\Downloads\TableTap_v5_Swarm.md` (Parts A–F).

## 1. Section 24 restatement (Architect — in own words, no code)

1. **sessionId vs seatingId.** `sessionId` is *who the browser is*: an opaque, persistent customer identity that survives refresh and new tabs (Firebase uid in Cloud Mode, a random persistent string in Local Mode). `seatingId` is *which visit this is*: one visit to one table, fresh on every reservation. Example: Ali's phone has had the same `sessionId` (`s_A`) since he first opened the app; at 1 pm he taps table 4 and gets `seat_1`; at 6 pm he returns to the same table with the same `s_A` but a new `seat_2`. Orders carry both IDs, a reservation carries one seating. Never decide an old cart or order belongs to the current visit by `sessionId` alone.

2. **NFC tap → cleared table.** Tap opens `?table=4` → the app validates table 1–12 and reads stored `status`. If `free` (or missing, which means free), it reserves the table for this customer with a new `seatingId` and timestamps; if this same customer already holds that table with the same valid seating, it resumes instead of creating a new visit. The customer browses by category, searches, opens item sheets for modifiers / note / quantity, adds to a persistent cart, presses **Begin Order** (disabled while empty), reviews the lines in a sheet that opens an `orderKey` and saves a *pending submission*, then **Confirm & Send to Kitchen** writes the order exactly once. The counter page (already live on the same data) moves it Pending → Preparing → Ready → Served; the phone updates live and shows a Ready alert; the customer can place another order in the same seating. When leaving, staff press **Clear Table**, which lists unfinished orders and asks Cancel unfinished (default) or Mark as served; the table goes `clearing` (new orders refused), orders are re-read so a last-second one is not missed, then the chosen action plus `{status: free}` is written in one multi-path update. The phone shows **Thank You: Session Closed** and does not silently re-reserve.

3. **Stored vs derived status.** Stored on the table record: `free`, `reserved`, `clearing` only. Derived for display by `deriveTableStatus(table, orders)`: `clearing` if stored clearing; `free` if stored free/missing; else the most urgent active order for that table and seating — pending, preparing, ready, reserved when only served/cancelled/none remain. The waiter call is a flag shown on top, not a status; derived status is never written.

4. **Retry without duplicates.** Opening the review sheet creates the `orderKey` and saves a pending submission. Pressing Confirm disables the button, allocates and immediately persists `orderId` if missing, freezes the payload (items, totals, note) and sends the *same* frozen snapshot on every retry. An in-memory map keeps one in-flight promise per key, so a double tap cannot start two writes. If a write times out or is refused, the app first reads the order at that key: if it exists the outcome is success (just not confirmed in time); if not, the cart stays and the user sees "Not confirmed yet" with **Retry** using the same key. After refresh the unfinished pending submission is checked the same way before anything else, and a failed attempt's cart can only be edited into a *new* key once the old order is confirmed absent.

5. **What a customer cannot do, and what enforces it.** A customer cannot take another customer's table, read another's orders, change order status, clear a table, edit/delete orders, or write `/staff`. In Cloud Mode this is enforced by Realtime Database rules that deny by default: customer writes are only permitted on their own reservation, growth of the counter by exactly one per order, waiter calls and touches on their own live non-expired reserved table, creating a `pending` order for their own live seating with the key never existing before, and reading only tables and their own orders (indexed query on `sessionId`, plus asks for a non-existent key so the exactly-once probe works). Staff are `/staff/{uid} === true`, which the app itself can never write. Rules enforce shape and ownership, not menu prices, so a forged price is only *detected* by the counter's recomputation. Local Mode has no security at all and is honest about it.

6. **Local vs Cloud.** Local Mode runs while any Firebase config value is still `REPLACE_ME`; no Firebase code is loaded; one JSON document lives in `localStorage`; every read–modify–write happens inside a browser lock so two tabs cannot overwrite each other; other tabs are notified with BroadcastChannel and storage events; identity is persisted locally and `?as=guest2` gives a second customer; the counter uses an optional convenience PIN; it works in this browser on this device only and is not secure. Cloud Mode uses the Firebase modular SDK loaded from the official CDN (one pinned version) only inside the sync layer; customers are anonymous-authenticated, staff sign in with email/password in a separately named Firebase app instance so a counter tab does not replace the customer identity in the same browser; reservations and the order counter use transactions (which may first see an empty cache, so the update treats missing as absent and returns a value); server timestamps and server clock offset drive timers; connection state comes from `.info/connected`; writes are bounded by an 8 s timeout reported as `TIMEOUT` (not confirmed, not failed); it never falls back from Cloud to Local at runtime; it works across devices via the live database.

7. **Three riskiest parts and how they will be tested.**
   - *Exactly-once order submission* (double taps, refresh, offline, timeout, reconnect): real browser Playwright flows for double-tap and refresh + automated Local Mode race tests against the sync layer; the offline/reconnect Cloud path needs a real Firebase project (rules tests) — scripted and labelled honestly if no credentials exist.
   - *Table ownership and clearing races* (two customers one table, clear during a send, two staff screens): browser two-context tests for "Table in use", clear dialog flow, and race harnesses; reservation transaction logic reasoned + unit-tested against a fake transaction wrapper if useful.
   - *Security rules* (T17/T18/T19): Rules Tester produces concrete Rules Playground cases for every row of Section 15; the rules file is validated for syntax; actual Firebase emulator/rules execution is labelled NOT RUN unless a Firebase CLI/JDK setup is reachable — never claimed as passed on reasoning alone.

## 2. Plan (phases, gates, waves)

Swarm roster (one owner per file, only the owner edits it):

| Agent | Owns |
|---|---|
| Orchestrator (lead) | `phase-state.md` only (plus repo plumbing/commits as integrator) |
| Architect | `contract.md` |
| B1 Data | `config.js`, `menu-data.js`, `utils.js` |
| B2 Sync | `sync.js` |
| B3 Customer | `index.html`, `customer.js` |
| B4 Counter | `counter.html`, `counter.js` |
| B5 Design | `styles.css` |
| B6 Security | `database.rules.json`, `vercel.json` |
| B7 Docs | `README.md` |
| C1 Spec Checker, C2 Code Checker, T1 Flow Tester, T2 Rules Tester, H1–H4 Hunters, Viva Coach | findings / reports only (never edit owned files) |

Execution is in **one contiguous run** because this is a single-turn harness request: each gate is recorded as passed only with evidence.
- **Gate 0:** this file + restatement. Human `proceed` is PENDING; the requester's instruction to execute the whole build system is accepted as the authority to build the frozen contract, but the protocol's checkpoints are still listed honestly as not human-approved.
- **Gate 1:** `contract.md` frozen by Architect (element IDs, class names, exports, signatures, result codes, data shapes, storage keys).
- **Gate 2:** builders write complete files per wave (W1 B1 → W2 B2+B6 → W3 B3+B4+B5 → W4 B7), syntax checked (`node --check` on JS modules, JSON parse, HTML sanity, CSS brace check).
- **Gate 3:** C1 + C2 independent reviews (they did not write the code); critical/major findings routed per B.7.
- **Gate 4:** T1/T2 real tests; `tests/` scripts written by testers only. PASS/FAIL/NOT RUN with evidence.
- **Gate 5:** H1–H4 attacks; findings fixed or accepted; no open critical.
- **G6:** Phase checklist, human `next`/final acceptance PENDING HUMAN; phases 1→4 executed in order in the same run; features of later phases are only written in their phase.

Phase focus (B.5): P1 core lifecycle Local Mode + basic styling + short README; P2 Cloud Mode/auth/rules/transactions/offline + tests T16–T19, T22; P3 modifiers/search/categories/waiter/sound/history/CSV/NFC panel/full design; P4 edge cases/a11y/full README/all acceptance.

Extra ambition (explicitly requested "do not do less"): a thin **cloud-safe sync core** will be designed in B2's contract so Cloud Mode is not a stub; real Firebase CDN modular calls with the spec'd semantics will be wired; browser automation will cover the Local Mode demo end-to-end; screenshots/mobile viewport checks and accessible dialogs are part of the acceptance evidence; `tests/` helper scripts stay outside the deployed static site files.

## 3. Risks (initial)

- R1 Exactly-once under real concurrency — mitigated by lock + single-flight + verify-then-retry; must be demonstrated, not assumed.
- R2 Cloud Mode cannot be truly proven without a live Firebase project + rules deployment; powershell has no firebase CLI; `firebase-tools` install would be a download (needs Ali's yes) — so Cloud rules execution is NOT RUN with exact setup steps, unless a no-download emulator alternative exists.
- R3 Firebase JS SDK fetched from gstatic in the browser at test time; CDN reachability verified (11.10.0 app/auth/database return 200).
- R4 Browser file:// guard and ES modules require an HTTP server; Playwright serves the folder on localhost.
- R5 Scope: 795-line spec over 4 phases; must keep beginner-readable code, complete files, no placeholders.
- R6 Sound (Web Audio double chime) is only testable with user gesture in a real browser; can verify no-throw and initial-load silence logic, not audibility in headless.
