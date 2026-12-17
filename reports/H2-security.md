# H2 Security Hunter report - TableTap v5

- **Project:** `C:\Users\alish\Downloads\New folder\tabletap` (Local Mode as shipped; Cloud Mode present but not runnable here)
- **Owner of this report:** H2 Security Hunter (findings only; no product file was edited)
- **Artifacts:** `tests/h2-security.test.mjs`, `screenshots/h2-*.png`, this report
- **Run:** `node tests/h2-security.test.mjs` -> **`SUMMARY: 183 passed, 0 failed`**, `pageErrors: none`
- **Environment:** Node.js v26.13.1 on Windows, cached Playwright (`%LOCALAPPDATA%\npm-cache\_npx\0b9ff77863cb6e9f\node_modules\playwright`), headless Chrome via `channel: "chrome"`, `tests/serve.mjs` static server on 127.0.0.1. No downloads, no installs, no Firebase project/emulator, no product changes.
- **Verdict:** No critical or major security defect found, and no Local-Mode-only bug. HTML/JS injection is prevented everywhere tested, CSV formula injection is prevented, and the counter's money verification behaves as specified. One minor design limitation (F-201) and three informational notes are recorded; Local Mode's no-security behaviour and the unexecuted Cloud cases are listed separately. The rules review found no policy hole beyond limits the spec already acknowledges (prices, rate limiting, duplicate human order numbers).

---

## 1. Scope and method

The prompt card asks for an anonymous user with browser developer tools. Local Mode stores the whole database in `localStorage["tabletap:v1:db"]`, so "developer tools" means (a) typing payloads through the real UI, (b) editing that JSON document, and (c) importing the page's own ES modules (`/sync.js`, `/utils.js`) and calling their functions. All three were exercised in a real headless browser.

| Group | What was run | Mode |
|---|---|---|
| A. XSS / injection | item note `<img src=x onerror="window.__xss=1">`, kitchen note `<script>window.__xss=2</script>`, `"><svg onload=window.__xss=3>` (as a display string), `' OR '1'='1`, menu-search and history-search payloads; crafted `localStorage` order with HTML in `orderId`, item `name`, item `note`, `kitchenNote` | RUN in headless Chrome |
| B. CSV injection (T20) | order with kitchen note `=1+1` and item note `@SUM(1,1)`; real `#btn-export-csv` download; `utils.buildCsv` / `csvCell` for `=`, `+`, `-`, `@`, TAB, CR, quotes, numbers, null | RUN (download parsed) |
| C. Forged status / cleared table | devtools edit of `orders[key].status` -> `served`; `tables.t4 = {status:"free"}`; counter reload | RUN (Local Mode) |
| D. Forged prices / totals | `subtotal/taxAmount/total = 1` on a real order; isolated `verifyOrderTotals` cases (line prices, modifier delta, unknown item, invalid qty); unknown item in a crafted order | RUN + in-page module calls |
| E. Table / order access | second identity `?as=guest2` on an occupied table; cart/pending key namespacing; counter NFC URLs, clipboard fallback, `#btn-open-test-customer` `noopener` | RUN |
| F. Rules | full static review of `database.rules.json`; Cloud write paths in `sync.js` | STATIC ONLY (no emulator) |
| G. Storage / identity / secrets | session-id entropy/format, cookies, repository secret scan, HTML-sink scan, config placeholders | RUN/STATIC |

Cloud Mode (Firebase Realtime Database + Auth) is **not run**: there is no project, no credentials and no emulator in this environment. Every Cloud statement below is read from `database.rules.json` and `sync.js`, and is labelled `STATIC - NOT RUN`.

---

## 2. What was proven (executed)

### 2.1 Injection - every payload stays literal text

A real order was created through the UI (Flat White Large x2, item note `<img src=x onerror="window.__xss=1">`, kitchen note `<script>window.__xss=2</script>`) and rendered on the customer tracker, the counter kitchen ticket and then the history list.

- `window.__xss` stayed `undefined` on both pages after every render (customer, counter, reloads).
- `document.querySelectorAll("[onerror],[onload]")` = `0`; no `<img src=x>`, no injected `<script>/<img>/<svg>` inside `#tracker-list`, `#board-new`, `#history-list` or `#menu-list`.
- Tracker text: `TT-1001 … Kitchen note: <script>window.__xss=2</script> … Note: <img src=x onerror="window.__xss=1">` (literal).
- Counter ticket text: `TT-1001 Table 4 … Note: <img src=x onerror="window.__xss=1"> Kitchen note: <script>window.__xss=2</script> Rs. 1,140` (literal).
- Menu search and history search use the payload only as a filter string; both pages keep `window.__xss` undefined and the empty state text is correct.
- A crafted database record with HTML in `orderId`, item `name`, item `note` and `kitchenNote` (the "tampered client" case) rendered as literal text; `data-order-id` kept the raw string without attribute breakout; no element executed. `' OR '1'='1` was displayed as text (there is no SQL layer to reach).

Source corroboration: `customer.js`, `counter.js`, `utils.js` contain **zero** `.innerHTML`, `insertAdjacentHTML`, `outerHTML`, `document.write`, `eval(` or `new Function`; rendering goes through `createEl()` / `textContent` (counts: customer 21 textContent / 63 createEl, counter 66 / 55, utils 3 / 1).

### 2.2 CSV formula injection (T20) - safe

Exported `tabletap-history.csv` from the served orders (`#btn-export-csv` triggered a real Blob download; announcement: `Exported 2 orders to tabletap-history.csv.`).

Parsed rows:

```text
"TT-1001","17 Dec, 22:17","Table 4","Served","2× Flat White (Large, Regular) — <img src=x onerror=""window.__xss=1"">","<script>window.__xss=2</script>","1","0","1","1140","MISMATCH"
"TT-1002","17 Dec, 22:17","Table 4","Served","1× Double Espresso — @SUM(1,1)","'=1+1","320","0","320","320","OK"
```

- Every line is fully quoted; embedded quotes are doubled; rows are CRLF-terminated, final CRLF present.
- The kitchen note `=1+1` (cell-leading formula trigger) is exported as `"'=1+1"` (apostrophe + quoted text).
- No cell in the file starts with `=`, `+`, `-`, `@`, TAB or CR.
- In-page `utils.buildCsv` / `csvCell` results: `=1+1 -> "'=1+1"`, `+cmd|' /C calc'!A0 -> "'+cmd|' /C calc'!A0"`, `-2+3 -> "'-2+3"`, `@SUM(A1:A2) -> "'@SUM(A1:A2)"`, `\tTAB -> "'\tTAB"`, `\rCR -> "'\rCR"`, `He said "hi" -> "He said ""hi"""`, `1140 -> "1140"`, `null/undefined -> ""`; a cell starting with a space (` =1+1`) is not prefixed, which is correct because spreadsheets do not treat it as a formula.
- There is no eval of CSV content anywhere; export builds a `text/csv` Blob and downloads it.

### 2.3 Forged prices and totals - counter verifies

Editing `orders[key].subtotal/taxAmount/total` to `1` and reloading the counter produced:

- `.ticket-flag` visible: `Price mismatch - stored Rs. 1, verified Rs. 1,140. Using verified total.` (actual text uses an em dash).
- `.ticket-total` = `Rs. 1,140` (verified), not stored `1`.
- History row: `TT-1001 … Rs. 1,140 · Price mismatch - stored Rs. 1, using verified total …`; the matching CSV row's Price Check cell is `MISMATCH`.
- KPI revenue after serving both orders = `Rs. 1,460` = verified 1,140 + verified 320, never the stored `1`; while TT-1001 was still pending revenue was `Rs. 0`.
- Customer tracker shows the stored total `Rs. 1` (it has no verifier); the counter is the verifier per spec Section 14. Recorded as an observation, not a counter defect.

`utils.verifyOrderTotals` isolated results (real in-page calls):

| Case | Verified | Issues | `ok` |
|---|---|---|---|
| honest Flat White Large x2 | 1,140 | none | true |
| line `unitPrice=1, basePrice=1`, Large delta forged to 0 | 1,140 (menu) | none (line fields are display-only) | true |
| `milk` choice Oat with `priceDelta: 0` | 1,440 = (450+120+150)x2 | none | false (stored 1,140) |
| extra line `ghost-item` | 1,140 (ghost contributes 0) | `unknown item: ghost-item` | false |
| only a ghost item | 0 | `unknown item: ghost-item` | false |
| `qty` 0 / 21 / 2.5 | 0 | `invalid quantity` | false |
| modifier group/choice `size/Mega` with delta -500 | 1,140 | `unknown modifier: size/Mega` | false |

So a forged ticket is always flagged, the verified total is what the counter shows, revenue uses verified totals, and unknown items contribute zero.

### 2.4 Table / order access between identities

- `?table=4&as=guest2` on an occupied table shows `Table 4 is currently in use`; no session view, no tracker, cart `0 items`.
- The cart is stored as `tabletap:v1:cart:{sessionId}:{seatingId}` (observed `tabletap:v1:cart:s_8665…:seat_0e2b…`). guest2 has a different random `s_` + 32-hex identity and **no** cart key of its own, so it cannot resume guest1's cart through the app.
- The guest2 UI never receives guest1's order data (no tracker cards, no order keys).
- Honest caveat: same-origin `localStorage` is physically shared in Local Mode, so a guest2 page script (devtools) could read guest1's cart key. This is the documented "Local Mode is one browser and has no security" limitation (spec Section 23), not an app leak.

### 2.5 Counter helpers

- NFC panel lists 12 origin-based URLs (`http://127.0.0.1:<port>/?table=1..12`), read-only inputs, no credentials/`as=` parameters.
- Single copy and Copy All worked in headless Chrome (`Copied Table 4 URL`, `Copied all table URLs`).
- Forcing `navigator.clipboard` to be unavailable exercised the fallback: `Could not copy automatically - select the link and copy it.` and the Table 4 URL was selected (`selectionStart=0`, `selectionEnd=length=31`).
- `#btn-open-test-customer` opened `/?table=1` with `window.opener === null` (`noopener`). Playwright's own `page.opener()` still reports the target's opener id, so the assertion uses the page's `window.opener`, which is the security-relevant value.

---

## 3. Findings

Format follows spec B.6. `owner` uses the B.2 roster (B2 Sync, B3 Customer, B4 Counter, B6 Security/rules+headers).

| ID | Severity | Owner | Topic | Classification | Status |
|---|---|---|---|---|---|
| F-201 | minor | B6 + B2 | Duplicate human `orderId` when the UI is bypassed | design limitation (Cloud-relevant) | accepted |
| F-202 | info | B4 | Ticket shows customer-supplied item name | by design (spec Section 9) | accepted |
| F-203 | info | B6 | Any signed-in user can probe an order key's existence | spec-sanctioned (Section 15) | accepted |
| F-204 | info | B2 | Client-supplied prices/totals accepted; counter detects | spec-acknowledged (Sections 15, 23) | accepted |

### F-201 | minor | owner: B6 (rules), with B2 (client) | found by: H2

**Where:** `database.rules.json` (`orders/$orderKey/orderId`), `sync.js` `validateOrderPayload` + `submitOrderLocal`, `customer.js` allocation.
**Problem:** the "no duplicate `orderId`" invariant (spec Section 3) is enforced only by the UI allocating from `/meta/orderCounter`. The client accepts any caller-supplied `orderId` matching `TT-\d{4,}` (needed for retries), and the rules validate only the string shape. A client that bypasses the UI can therefore create a second order with an existing human number.
**Reproduce:** 1) create TT-1001 through the UI; 2) in the customer page devtools run `const s = await import("/sync.js"); await s.submitOrder({orderKey:"ok_h2dup…", orderId:"TT-1001", tableId:"t4", sessionId:<own>, seatingId:<own>, items:[…], subtotal:320, taxAmount:0, total:320, kitchenNote:""})`; 3) reload the counter.
**Expected / actual:** no two orders share `TT-1001` (Section 3). Actual: `success:true`; DB showed two keys with `orderId:"TT-1001"` (one `served`, one `pending`); the counter displayed a pending `TT-1001` ticket while the history listed a served `TT-1001`; `/meta/orderCounter` stayed `1002` (the duplicate never went through the counter).
**Spec:** Section 3 glossary (`orderId` - "Gaps are fine, duplicates are not"); Section 15 does not list uniqueness as a rules check, and Security Rules cannot query for uniqueness.
**Status:** accepted (rules-only design). Impact is staff/history confusion, not data loss: `orderKey` stays unique, totals are verified, and this is only reachable by a modified client. Suggested documentation under README 6b, and an optional counter-side duplicate `orderId` flag.

### F-202 | info | owner: B4 | found by: H2

**Where:** `counter.js` `buildTicket` / `describeOrderLines`.
**Problem:** the ticket shows the order's stored `items[].name` (spec Section 9 deliberately copies names into orders so old orders survive menu changes). A modified client can price a real `itemId` but display a different `name`; the money is still verified from `itemId`.
**Reproduce:** crafted order with `itemId:"flat-white"`, `name:"<img src=x onerror=…>"` (or any misleading text) and matching totals; counter renders the stored name literally and verifies the menu price.
**Expected / actual:** no execution (confirmed), but display integrity trusts the client. Section 9 says names are copied by design; Section 15 says rules check shape/ownership, not menu content.
**Spec:** Section 9 (item names copied), Section 14 (counter verifies money only).
**Status:** accepted by design; optional hardening is to render the menu name from `itemId` next to the stored name on tickets/history.

### F-203 | info | owner: B6 | found by: H2

**Where:** `database.rules.json` `orders/$orderKey/.read` (`… || !data.exists()`).
**Problem:** any signed-in user can probe whether an arbitrary order key exists by trying to read it. This is needed so the exactly-once check can read a not-yet-written key.
**Reproduce:** authenticated read of `/orders/<random>` returns null instead of permission-denied; a non-random existing key returns data only if it belongs to the caller.
**Expected / actual:** spec Section 15 explicitly permits reading a non-existent order key; keys are random 128-bit values generated with `crypto.getRandomValues`/`randomUUID`, so enumeration is not practical.
**Spec:** Section 15 (exactly-once probe), Section 11 (identity).
**Status:** accepted (spec-sanctioned).

### F-204 | info | owner: B2 | found by: H2

**Where:** `sync.js` `validateOrderPayload` / `submitOrder`, `database.rules.json` money fields.
**Problem:** the order payload's `subtotal`, `taxAmount`, `total`, `basePrice` and `unitPrice` are accepted from the caller (only `Number.isInteger` and `>= 0` are enforced). Rules also only range-check money. A modified client can submit an under-priced order.
**Reproduce:** UI-level tamper of stored totals (Section 2.3) and direct `submitOrder` calls; the counter flags the ticket, shows `stored` vs `verified`, and uses the verified total; revenue uses verified totals.
**Expected / actual:** no price is trusted by the counter (Section 14); the order itself may be created cheap in the database (Section 15 "Rules check shape and ownership, not menu prices. That is why the counter verifies totals"; Section 23 known limitation "A customer could send altered prices; the counter only detects it").
**Spec:** Sections 14, 15, 23.
**Status:** accepted (spec-acknowledged limitation). The counter behaviour matches the spec; the customer tracker shows the stored total (observation only).

---

## 4. Local Mode known limitations (not bugs - spec Section 23)

These were demonstrated, not scored as defects. Local Mode is one browser profile and has no security by design.

1. **Status / table tampering is accepted by the counter.** Editing `orders[key].status` to `served` with a `servedAt` made the order appear in history and in revenue (`Rs. 320`) with no staff action. Setting `tables.t4 = {status:"free"}` made the counter show Table 4 `Free` (`12 free`) while a pending ticket for TT-1001 was still on the board (`1 open`). The counter verifies money but trusts stored status/table state; there is no server to ask.
2. **Staff is a localStorage flag.** `tabletap:v1:staff = "true"` is written by `loginStaff` on the counter and read by `setupLocalIdentity`. After unlocking the counter in the browser, a customer tab in the same profile reports `getCurrentIdentity().isStaff === true` (observed). `COUNTER_PIN` is empty in `config.js`, and the code comments say it is not security.
3. **No rate limiting.** A script can create identities (`?as=…`), reserve tables and burn order numbers; there is no backend limiter (spec Section 23).
4. **Anyone with a table URL can reserve that table** from elsewhere (spec Section 23).
5. **Clearing browser data loses the customer identity** (spec Section 23).
6. **Prices are client-supplied** and only the counter detects them (F-204 / Section 23).
7. **Same-origin storage sharing:** a guest2 page script could read guest1's `tabletap:v1:cart:*`/`tabletap:v1:pending:*` keys with devtools; the UI never does.

None of these is a Cloud Mode claim; Cloud Mode is protected by rules and Firebase Auth (static review below).

---

## 5. Rules review - `database.rules.json` (STATIC, NOT RUN)

169 lines, valid JSON. Deny-by-default at the root; only `/staff`, `/meta`, `/tables` and `/orders` are declared.

| Actor / request | Rule (quoted) | Expected | Status |
|---|---|---|---|
| Signed out: read/write anything | root `".read": false`, `".write": false` | Deny | static |
| Read `/staff/{uid}` (own) | `staff.$uid..read: "auth != null && auth.uid === $uid"`; `staff.$uid..write: false` | Own role only; membership never client-writable | static |
| Write `/staff` | `staff..write: false`, `staff.$uid..write: false` | Deny (staff managed in console) | static |
| Read `/meta` | `meta..read: "auth != null"`; `meta..write: false` | Signed-in read only | static |
| Increment order counter | `meta.orderCounter..write: "auth != null && … (data.exists() ? … newData.val() === data.val() + 1 : newData.val() === 1001)"`; validate integer `>= 1001` | Only +1 per write; first value 1001 | static |
| Read `/tables` | `tables..read: "auth != null"` | Signed-in only (needed for the picker) | static |
| Customer reserves a free table | `tables.$tableId..write` customer branch: `(!data.exists() \|\| data.child('status').val() === 'free') && newData.child('status').val() === 'reserved' && newData.child('sessionId').val() === auth.uid && … timestamps within ±60 s && !newData.child('waiter').exists()` | Reserve only, as self, sane timestamps | static |
| Customer clears / frees / re-reserves someone else's table | staff branch needs `root.child('staff').child(auth.uid).val() === true`; customer branch requires `status === 'reserved'` and own `sessionId` | Deny | static |
| Customer touches own live table | `tables.$tableId.lastActivityAt..write`: own `sessionId`, stored `status === 'reserved'`, `now - lastActivityAt <= 10800000`, integer within ±60 s | Touch only; no refresh after expiry (3 h) | static |
| Customer calls waiter | `tables.$tableId.waiter..write`: own reserved live table, type in `water/bill/napkins/help`, `requestedAt` within ±60 s, `!newData.child('acknowledgedAt').exists()`, `(!data.child('requestedAt').exists() \|\| now - data.child('requestedAt').val() >= 30000)` | 30 s cooldown enforced in rules | static |
| Customer acknowledges own waiter | same rule requires `!newData.child('acknowledgedAt').exists()`; customer table branch rejects a table that already has `waiter` | Deny | static |
| Staff acknowledges a waiter | staff branch on `tables.$tableId` grants descendants; client writes `tables/{id}/waiter/acknowledgedAt` | Allow (trusted staff; `acknowledgedAt` integer within ±60 s) | static trace, unexecuted |
| Read `/orders` | `orders..read: "auth != null && (root.child('staff')…=== true \|\| (query.orderByChild === 'sessionId' && query.equalTo === auth.uid))"`; `.indexOn: ["sessionId"]` | Staff all; customer only own query (T18) | static |
| Read one order | `orders.$orderKey..read: staff \|\| data.child('sessionId').val() === auth.uid \|\| !data.exists()` | Own or non-existent only | static |
| Update/delete an existing order | `orders..write: false`; `orders.$orderKey..write` starts with `auth != null && !data.exists()` | No overwrite, no edit, no delete | static |
| Create a pending order | `orders.$orderKey..write`: new key only, required fields, `orderKey` matches `$orderKey` and safe (`__proto__`/`constructor`/`prototype` rejected), `sessionId === auth.uid`, `status === 'pending'`, `tableId` t1..t12, table currently `reserved` with same `sessionId`/`seatingId`, `lastActivityAt` within 3 h, no `servedAt`/`cancelledAt` | Create only for own live seating | static |
| Change order status | `orders.$orderKey.status..write`: `root.child('staff').child(auth.uid).val() === true && ((pending -> preparing\|cancelled\|served) \|\| (preparing -> ready\|cancelled\|served) \|\| (ready -> served\|cancelled))`; validate five status strings | Staff only, allowed transitions (T17) | static |
| Staff timestamps | `updatedAt/servedAt/cancelledAt..write`: staff true and order `status` is a string; validate integer within ±60 s | Staff only | static |
| Order shape | items require `itemId,name,basePrice,unitPrice,qty,note`; `qty` integer 1..20; `note` length <= 100; `name` <= 120; `itemId` <= 64; `subtotal/taxAmount/total` integer >= 0; `kitchenNote` <= 200; `$other` validate false at order, line, modifier, table and waiter | No unexpected fields; bounded notes | static |
| `orderId` shape | `orders.$orderKey.orderId..validate`: `matches(/^TT-[0-9][0-9][0-9][0-9]+$/)` and length <= 20 | Shape only; no counter tie, no uniqueness (F-201) | static |

**Policy holes noted:** none beyond the acknowledged ones. Uniqueness of `orderId` cannot be expressed in rules (F-201). Prices are not menu-checked by design (Section 15, F-204). No rule grants client writes to `/staff`. Customer reads are limited to their own query/own keys. Expiry (`10800000` ms) and the waiter cooldown (`30000` ms) are duplicated literals; `config.js` comments say they must be kept in step.

---

## 6. Cloud Mode - static evidence only (NOT RUN)

No Firebase project, credentials or emulator existed, so T17/T18 and all rules-simulator rows remain **unexecuted**. The following are read from source and are not behaviour claims:

- **Identity:** Cloud customers sign in anonymously (`authModule.signInAnonymously(cloud.auth)`), then `identity = { sessionId: user.uid, isStaff: false }`. `?as=` is read only by `setupLocalIdentity()` (Local init); `initCloud()` never calls it, so `?as=guest2` is ignored in Cloud Mode as required.
- **Customer listener:** `ordersTarget = api.query(api.ref(db, "orders"), api.orderByChild("sessionId"), api.equalTo(identity.sessionId))`, matching the rule's query check. Staff listen to the whole `/orders` node.
- **Order number:** `runTransaction(ref(db, "meta/orderCounter"))` returns `base + 1` (1000 -> 1001), matching the +1 rule.
- **Order write:** one multi-path `update()` writing `orders/{orderKey}` plus `tables/{tableId}/lastActivityAt` (server timestamp), exactly the shape the create rule requires.
- **Status / clear:** `setOrderStatusCloud` is staff-gated client-side and writes `status` + `updatedAt` (+ `servedAt`/`cancelledAt`); `finishClearTableCloud` writes `tables/{tableId} = {status:"free"}` in the same staff multi-path update. Both match the staff-only rules.
- **Waiter ack:** `acknowledgeWaiterCloud` writes `tables/{tableId}/waiter/acknowledgedAt`. Static trace: the staff branch on `/tables/$tableId` grants descendant writes, so staff acknowledgement is expected to be allowed; a customer is blocked by the waiter rule (no existing `acknowledgedAt`, own session) and the table branch (no waiter already present). **Not simulator-verified.**
- **Not run:** signed-out reads; customer status/clear/delete attempts (T17); customer reading another's order (T18); Cloud create-order on someone else's seating; Cloud waiter cooldown rejection; Cloud staff acknowledge; Cloud clear-table; any real two-device flow. These must be executed in the Rules Playground or against a real project per README 6a (the rows there are also unexecuted expectations).

Candidate "Cloud untested" risks worth a simulator case first: duplicate `orderId` via caller-supplied values (F-201 - rules allow it), staff waiter acknowledgement (the only path whose permission depends on cascading write grants), and clearing a table whose seating was just replaced.

---

## 7. Storage, identity and repository hygiene

- Local identity: `s_` + 32 lowercase hex from `crypto.getRandomValues` (observed `s_8665a9595a45c40f067d10bb693538b8`); guest2 gets a different one. Not a secret; Local Mode has no security.
- Keys observed: `tabletap:v1:db`, `tabletap:v1:sessionId`, `tabletap:v1:sessionId:guest2`, `tabletap:v1:ui:<sessionId>`, `tabletap:v1:staff`, `tabletap:v1:cart:<sessionId>:<seatingId>`; no cookies were set (`context.cookies()` = `[]`).
- `config.js`: `COUNTER_PIN: ""`; all five `FIREBASE` values are `"REPLACE_ME"` (Local Mode as shipped), so no Firebase SDK is loaded.
- Secret scan over all product JS + HTML + JSON: no `AIza…` keys, no `sk-…`, no private-key blocks, no `firebaseio.com/…` hard-coded project URLs, no `service_account`. Firebase web config is documented as identifiers, not secrets.
- `vercel.json` sets `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin` on every path. No CSP is set; with no HTML-injection sink found, this is hardening only, not a finding (and `vercel.json`/headers are B6-owned, not changed here).

---

## 8. Test map and evidence

`node tests/h2-security.test.mjs` runs 20 steps and 183 assertions (0 failed, 0 page errors). Each step is independent (errors are recorded without aborting the rest) and leaves the database clean (forged duplicate/HTML orders are removed; table 4 restored to the original seating).

Acceptance-test mapping: **T14** (note payload plain text) - pass; **T19** (edit a total, counter flags) - pass; **T20** (CSV with `=1+1` opens as text) - pass; **T17/T18** (rules playground) - **NOT RUN** (no Firebase project/emulator; statically reviewed instead).

| Step | Proof | Result |
|---|---|---|
| S0 | table 4 reserved with opaque identity; badge `Local (this browser only)` | pass |
| S1 | item note payload stored as data, cart total Rs. 1,140 | pass |
| S2 | guest2 in-use, own identity, no cart key, no order access | pass (+ documented localStorage caveat) |
| S3 | tracker renders both payloads literally; `window.__xss` undefined; no nodes | pass |
| S4 | counter ticket renders payloads literally; hidden flag on honest order | pass |
| S5 | menu search filters only | pass |
| S6 | stored total 1 -> flag + verified Rs. 1,140; customer tracker shows stored Rs. 1 | pass |
| S7 | `verifyOrderTotals` line/modifier/unknown-item/quantity cases | pass |
| S8 | plain customer refused `setOrderStatus`, `beginClearTable`, `finishClearTable`, `acknowledgeWaiter` (`NOT_ALLOWED`) | pass |
| S9 | second order with `=1+1` / `@SUM(1,1)`; counter 1002 | pass |
| S10 | forged status served (history + revenue 320); forged table free (12 free / 1 open) | pass |
| S11 | staff serve tampered TT-1001 -> history verified, revenue 1,460 | pass |
| S12 | real CSV download, quoting/prefix checks, no formula-leading cells | pass |
| S12b | duplicate `orderId` reproduced and cleaned up (F-201) | pass |
| S13 | `buildCsv`/`csvCell` edge cases in-page | pass |
| S14 | crafted HTML record rendered literally, no execution | pass |
| S15 | NFC URLs, copy + forced clipboard fallback, `noopener` popup | pass |
| S16 | storage/identity/secrets/config/sinks | pass |
| S17 | rules static review + waiter/staff traces | pass |
| S18 | Cloud paths static evidence | pass |

**Screenshots** (`screenshots/`): `h2-counter-literal-payloads.png` (payloads as text on a ticket), `h2-counter-price-mismatch.png` (flag after total tamper), `h2-counter-forged-table-free.png` (Table 4 free while a pending ticket exists), `h2-counter-history-exported.png`, `h2-counter-forged-record-literal.png` (crafted order id/name/note), `h2-counter-duplicate-orderid.png` (duplicate TT-1001), `h2-nfc-dialog.png` (12 origin URLs + fallback message).

---

## 9. Recommendations (none block the demo)

1. **README 6b:** add the acknowledged gaps to the "Not protected" list - duplicate human `orderId` via a bypassing client (F-201), item-name display spoofing (F-202), and the Local Mode status/table trust (already in Section 23 but worth a one-liner). This keeps the viva answer honest.
2. **Optional counter hardening:** flag duplicate `orderId` among visible orders (cheap, client-side), and show the menu name from `itemId` beside the stored name on tickets. Neither is required by the spec.
3. **Cloud validation first:** when a Firebase project exists, run the three unexecuted cases that matter: customer status/clear attempt (T17), customer reading another's order (T18), staff waiter acknowledge (cascade-dependent), plus duplicate `orderId` creation (F-201).
4. **CSP (optional):** `vercel.json` could add a `Content-Security-Policy` limited to self-hosted modules; no injection sink exists today, so this is defence in depth, not a fix.

---

## 10. Honest limitations of this report

- Cloud Mode was **not executed** against Firebase; rules statements are hand-traced only. Firebase Rules semantics for cascading write grants were applied to the staff-ack path and are marked as a static trace, not an observed allow.
- XSS checks cover the shipped Local Mode pages and the payloads listed; they do not prove absence for arbitrary future code or for a compromised CDN (none is loaded in Local Mode). With real Firebase config, `sync.js` dynamically imports the pinned SDK from `www.gstatic.com`; that third-party script was never loaded here.
- No fuzzing of the parser/normalizer (`parseStoredDb`, `normalizeOrderRecord`) beyond the crafted records shown; corrupt-data handling was not re-audited (T1/H3 territory).
- The test drives the app through Playwright; a real attacker with devtools has more freedom (timing, concurrent writes) than any scripted check.
