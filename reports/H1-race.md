# H1 — Race Hunter report (TableTap v5, Local Mode)

Agent: H1 (Race Hunter) · Phase: 2 · Status: **LIVING DOC — run section is filled after `node tests/h1-race.test.mjs`**
Scope owned: `tests/h1-race.test.mjs`, `tests/h1-harness.mjs`, `reports/H1-race.md`. No product file was edited by H1.

## 1. Tested revision and environment

| Item | Value |
|---|---|
| Project | `C:\Users\alish\Downloads\New folder\tabletap` |
| Git HEAD at first run | recorded in §6 (see "Tested HEAD") |
| Mode | Local Mode only (`config.js` FIREBASE values are `REPLACE_ME`) |
| Browser | cached Playwright (`…\_npx\0b9ff77863cb6e9f\node_modules\playwright`) + `chromium.launch({headless:true, channel:'chrome'})` |
| Server | `tests/serve.mjs` `startServer(0)` |
| Command | `node tests/h1-race.test.mjs` |
| Console capture | every page has `pageerror` + `console.error` collectors; asserted clean where the attack requires it |

## 2. Attack list and status (filled by the run)

Legend: **PASS** = asserted and observed; **FINDING** = expected safety property did not hold or a behaviour contradicts the contract/spec; **N/A locally** = not simulatable in Local Mode / needs Firebase.

| # | Attack | What is asserted | Status (initial) |
|---|---|---|---|
| 1 | Double-tap / triple-tap Confirm (same tab) | `btn.click();btn.click();btn.click()` in one task → 1 DB order, 1 tracker card, 1 counter ticket, button disabled after first click; `submitOrder` returns the same Promise for the same `orderKey` while in flight; pending frozen once; pending cleared; cart cleared | PENDING |
| 2 | Two tabs, same customer, same table | Tab B resumes (view-session, same seatingId, not "in use"); cart added in A is restored in B on reload; A submits → B tracker updates live without reload; no console errors | PENDING |
| 3 | Two identities, same free table, simultaneous | `Promise.all` goto `/?table=8` and `/?table=8&as=guest2` in ONE context → exactly one view-session, one view-in-use "Table 8 is currently in use"; DB has one owner; after staff clears, the in-use tab recovers | PENDING |
| 4 | Two staff screens on the same ticket | both "Start Preparing" → DB `preparing`; both "Mark Ready" → `ready`; both "Mark Served" → `served`, single numeric `servedAt`, 1 history row, loser gets BAD_TRANSITION message, buttons disabled during writes, no console errors | PENDING |
| 5a | Clear during draft review | t9 reserved + review open → staff clears → Confirm refused SEATING_CLOSED, orders unchanged, table free, customer shows Closed | PENDING |
| 5b | Clear while on tracker | order pending + tracker open → staff clears (cancel) → customer view-closed, tracker empty, no ghost active UI, DB order cancelled + table free | PENDING |
| 5c | Clear begins, customer orders before finish | beginClear via API → customer Confirm refused SEATING_CLOSED, 0 orders; finish → free; customer Closed | PENDING |
| 6 | Repeated listeners / chimes / DOM duplication | AudioContext oscillators counted: initial load silent, 3 new orders = 3 chimes (2 tones each), waiter call = +1, status moves = +0; exactly 12 `.table-card`; no duplicate ticket keys; customer tracker cards = seating orders | PENDING |
| 7a | Stale second tab after A confirmed | B still shows cart after A's success; B pressing Begin Order creates a NEW orderKey → second order. Recorded behaviour; severity judged below | PENDING |
| 7b | Same frozen pending, both tabs Retry | both tabs reload on the same frozen pending → both review sheets locked → both click Retry concurrently → 1 DB order, both success, both trackers show the same single TT id | PENDING |
| 7c | API-level cross-tab same orderKey | two pages in same context call `submitOrder` concurrently with same key, different pre-allocated `orderId` → both success, one stored order, returned `orderId` = stored one; note `meta.orderCounter` (numbering gap) | PENDING |
| 8 | Waiter double-click + cooldown + wrong identity | UI double click → 1 request; API `Promise.all` twice → one success + one COOLDOWN; after release UI click shows "Please wait…"; a second identity on the table only sees in-use | PENDING |
| 9 | 10 concurrent `allocateOrderNumber()` | TT-1001..TT-1010, unique, `meta.orderCounter` 1010 | PENDING |
| 10 | Two concurrent distinct `submitOrder` from one page | both stored, distinct orderIds/keys, both pending | PENDING |

## 3. What is NOT simulatable locally

- **True two phones in Local Mode.** Local Mode keeps the database in `localStorage['tabletap:v1:db']`, which is per browser context/profile. Two separate browser contexts are two separate databases, so a "device A vs device B" reservation race cannot be exercised against one store. To stay honest, attack 3 emulates two customers on one shared store: two tabs in the SAME context, one default identity and one `?as=guest2` identity (different `tabletap:v1:sessionId[:as]` keys, same DB).
- **Cloud Mode race behaviour.** Not run: no Firebase project/config in this checkout (`REPLACE_ME`). Cloud `runTransaction`s, rules `.write: !data.exists()` and real multi-device latency are therefore **NOT RUN (traced)** for H1; H2/H3 own the rules/network angles. Server clock skew is N/A locally.

## 4. Findings

Filled from actual runs in §6/§7. Format follows the swarm spec B.6.

## 5. How to reproduce

```
cd "C:\Users\alish\Downloads\New folder\tabletap"
node tests/h1-race.test.mjs
```

Every attack uses fresh browser context(s), a shared static server on port 0, and closes pages/contexts/browser in `finally`. Exit code 0 only if every assertion passed.

## 6. Actual run output

_(to be replaced by the real console output tail after the first full run)_

## 7. Evidence notes and code pointers

_(to be filled)_
