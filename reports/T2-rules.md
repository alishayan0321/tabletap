# T2 — Rules Playground case matrix (TableTap v5)

**Author:** T2 Rules Tester (independent of the rules author — B6 wrote `database.rules.json`; I did not).
**Scope:** this file only. No product file was edited, nothing installed, non-subagent.
**Files read:** `database.rules.json` (168 lines), `sync.js` (2287 lines, all Cloud functions), `contract.md` §7/§10, `contract_notes_architect.md` N2–N8, spec §8.4/§9/§10.3/§13/§15/§20.3 (T17–T19), `config.js`, `menu-data.js`, `utils.js` (`verifyOrderTotals`), `counter.js` ticket rendering, `README.md` §6/§6a, `phase-state.md`.
**Date:** 2026-12-17. Case rows are machine-counted (61 rows, 20 ALLOW / 41 DENY).

---

## 0. Verdict first

| Item | Result |
|---|---|
| Cases written | **61** — 20 expected **ALLOW**, 41 expected **DENY** |
| Executed in a Rules Playground / emulator | **0 — NOT RUN.** No Firebase project, no emulator, no Firebase CLI/JDK in this environment, and no download was permitted. Every "Expected" cell is a hand trace of the rule text, not a recorded evaluator result. |
| JSON validity | **PASS (executed).** `node JSON.parse` on `database.rules.json`: OK. 168 lines, 65 constraint expressions (`.read`/`.write`/`.validate`), 0 comments, 0 trailing commas, no BOM. |
| Rules syntax | **1 MEDIUM risk, 6 LOW, 3 INFO** — see §5. No construct used that is absent from the RTDB Rules language. |
| Sync Cloud write ↔ rule branch | **No confirmed ALLOW→DENY mismatch.** 12/12 Cloud write paths trace to a granting branch under the documented `newData` semantics. **One path is semantics-dependent: staff `acknowledgeWaiter`** (F-T2-01, §7) — it is allowed only if ancestor rules are evaluated with merged `newData`; if not, it is denied and the feature breaks. |
| T19 | Not a rules deny: rules block order edits by customers **and** staff (§4.6), but a forged total at **create** is allowed by design. Counter flagging path was executed as a pure function (§7, J01). |

---

## 1. Method and evidence limits

1. I traced every rule expression against the concrete JSON in §4 by hand, following RTDB rule semantics: `.read`/`.write` grant from any node on the path (root `false` does not veto a descendant grant); `.validate` never grants, only rejects; `data` = value before the write, `newData` = value after the write at that node, `root` = whole tree before the write, `now` = server time in ms.
2. I did **not** execute anything in a rules evaluator. There is no Firebase emulator, no `firebase` CLI, and I was told not to download anything without the human's yes.
3. The only executed checks in this report are: `node JSON.parse` (§5.1) and `verifyOrderTotals()` on an honest and a tampered order (§7, J01). Both are quoted with their output.
4. Where a case depends on an unresolved semantic question I mark it **`ALLOW (semantics-dependent)`** instead of picking a side — see F-T2-01.

---

## 2. §15 actor table → coverage map

| §15 row | Covered by |
|---|---|
| Signed out → nothing | A01, A02, A03, I07 |
| Customer → read tables | B01–B08 (reads), C01–C08, D01–D07 |
| Customer → reserve a free table as themselves | B01 (allow), B02–B07 (denied variants) |
| Customer → touch own reserved table | C01 (allow), C02/C03/C04 (denied variants) |
| Customer → call the waiter on own reserved table | C05 (allow), C06/C07/C08 (denied variants) |
| Customer → increase counter by exactly 1 | I04, I05 (allow), I06 (deny) |
| Customer → create a `pending` order for own live seating | E01, E02 (allow), E03–E11 (denied variants) |
| Customer → read own orders | D01, D03, D04 (allow), D02/D05/D06 (deny) |
| Customer MUST NOT: clear any table / change status / edit / delete | B08, F01, F02, F03 (T17) |
| Customer MUST NOT: read others' orders | D02, D05, D06 (T18) |
| Customer MUST NOT: write `/staff` | I01 |
| Staff → read everything | D07, I02 |
| Staff → change order status along allowed transitions | G01–G03 (allow), G04, G05 (deny) |
| Staff → clear tables | H01, H02 (allow), H03 (deny) |
| Staff → acknowledge waiter calls | H04 (**semantics-dependent**) |
| Staff MUST NOT: write `/staff` from the app | I01 (same rule for staff) |
| §15 "Rules check shape and ownership, not prices" | J01, J02, §7 |

---

## 3. Sample environment used by every case

`now` is the playground's server time. **Regenerate the integers immediately before pasting** — every timestamp rule rejects values outside `now ± 60000`:

```bash
node -e "const n=Date.now();console.log(JSON.stringify({n,reserved:n-6000,activity:n-4000,stale:n-10801000,old:n-300000}))"
```

```text
uid_A        customer A (anonymous auth)
uid_B        customer B (anonymous auth)
uid_S        staff account, /staff/uid_S = true
uid_N        authenticated account, NOT present under /staff
```

Existing data seeded for the cases (all integers are ms):

```json
{
  "tables": {
    "t4": {"status":"reserved","sessionId":"uid_A","seatingId":"seat_1","reservedAt":1789999994000,"lastActivityAt":1789999996000},
    "t5": {"status":"reserved","sessionId":"uid_B","seatingId":"seat_9","reservedAt":1789999991000,"lastActivityAt":1789999991000},
    "t6": {"status":"clearing","sessionId":"uid_B","seatingId":"seat_9","reservedAt":1789999991000,"lastActivityAt":1789999991000}
  },
  "orders": {
    "ok_abc": { "orderKey":"ok_abc","orderId":"TT-1001","tableId":"t4","sessionId":"uid_A","seatingId":"seat_1",
                "status":"pending",
                "items":{"0":{"itemId":"flat-white","name":"Flat White","basePrice":450,"unitPrice":570,"qty":2,
                             "modifiers":{"0":{"group":"size","choice":"Large","priceDelta":120},
                                          "1":{"group":"milk","choice":"Regular","priceDelta":0}},"note":""}},
                "subtotal":1140,"taxAmount":0,"total":1140,"kitchenNote":"",
                "createdAt":1789999997000,"updatedAt":1789999997000 },
    "ok_xyz": { "orderKey":"ok_xyz","orderId":"TT-1002","tableId":"t5","sessionId":"uid_B","seatingId":"seat_9",
                "status":"pending","items":{"0":{"itemId":"americano","name":"Americano","basePrice":320,"unitPrice":320,
                "qty":1,"note":""}},"subtotal":320,"taxAmount":0,"total":320,"kitchenNote":"",
                "createdAt":1789999998000,"updatedAt":1789999998000 }
  },
  "meta": {"orderCounter": 1001},
  "staff": {"uid_S": true}
}
```

Notes for the playground: writing `"items":[{…}]` as an array is fine — RTDB stores it as an object with numeric keys, which is exactly what the rules see (`items/$item` = `"0"`). `modifiers` may be absent altogether; that is case E02.

---

## 4. Case matrix (61 cases)

Column **Rule** quotes the responsible expression and its line in `database.rules.json`. **Playground** is my predicted evaluator result. **Status** is the execution status — `NOT RUN` for all 61.

### 4.1 Signed out (3 cases, 0 allow / 3 deny)

| ID | Actor | Op | Path | Data | Expected | Rule (line) | Playground | Status |
|---|---|---|---|---|---|---|---|---|
| A01 | signed out | read | `/tables/t4` | — | DENY | L22 `tables .read: "auth != null"` (root L3 `false`) | DENY | NOT RUN |
| A02 | signed out | write | `/tables/t7` | `{"status":"reserved","sessionId":"uid_A","seatingId":"seat_3","reservedAt":NOW,"lastActivityAt":NOW}` | DENY | L25 opens with `auth != null && $tableId.matches(...)`; root L4 `".write": false` | DENY | NOT RUN |
| A03 | signed out | read | `/orders/ok_abc` | existing | DENY | L69 `auth != null && (…)`; root L3 | DENY | NOT RUN |

### 4.2 Customer — tables and reservation (8 cases, 1 allow / 7 deny)

| ID | Actor | Op | Path | Data | Expected | Rule (line) | Playground | Status |
|---|---|---|---|---|---|---|---|---|
| B01 | uid_A | write | `/tables/t7` | `{"status":"reserved","sessionId":"uid_A","seatingId":"seat_3","reservedAt":NOW-1000,"lastActivityAt":NOW-1000}` | **ALLOW** | L25 customer branch: `(!data.exists() \|\| data.child('status').val() === 'free') && … && newData.child('status').val() === 'reserved' && newData.child('sessionId').val() === auth.uid && … && !newData.child('waiter').exists()`; children validated L28–L42 | ALLOW | NOT RUN |
| B02 | uid_A | write | `/tables/t5` | same shape, `sessionId:"uid_A"` | DENY | L25: t5 exists with `status: "reserved"` → `(!data.exists() \|\| … === 'free')` false; staff branch false | DENY | NOT RUN |
| B03 | uid_A | write | `/tables/t7` | record with `"sessionId":"uid_B"` | DENY | L25 `newData.child('sessionId').val() === auth.uid` | DENY | NOT RUN |
| B04 | uid_A | write | `/tables/t7` | record + `"waiter":{"type":"water","requestedAt":NOW-1000}` | DENY | L25 `&& !newData.child('waiter').exists()` | DENY | NOT RUN |
| B05 | uid_A | write | `/tables/t7` | record + `"note":"hello"` | DENY | L59 `"$other": { ".validate": false }` | DENY | NOT RUN |
| B06 | uid_A | write | `/tables/t7` | record with `"reservedAt":NOW-300000` | DENY | L25 `newData.child('reservedAt').val() >= now - 60000 && … <= now + 60000`; also L37 | DENY | NOT RUN |
| B07 | uid_A | write | `/tables/t13` | full record | DENY | L25 `$tableId.matches(/^t([1-9]\|1[0-2])$/)` | DENY | NOT RUN |
| B08 | uid_A | write | `/tables/t4` (T17) | `{"status":"free"}` | DENY | L25 customer branch requires `newData.child('status').val() === 'reserved'`; staff branch false. (Merged-`newData` reading fails on the same conjunct.) | DENY | NOT RUN |

### 4.3 Customer — activity touch, expiry, waiter (8 cases, 2 allow / 6 deny)

| ID | Actor | Op | Path | Data | Expected | Rule (line) | Playground | Status |
|---|---|---|---|---|---|---|---|---|
| C01 | uid_A | update | `/tables/t4/lastActivityAt` | `NOW-500` | **ALLOW** | L40 `status === 'reserved' && sessionId === auth.uid && seatingId isString … && now - lastActivityAt <= 10800000 && newData.isNumber() && newData.val() % 1 === 0 && >= now-60000 && <= now+60000`; L41 validate | ALLOW | NOT RUN |
| C02 | uid_A | update | `/tables/t5/lastActivityAt` | `NOW-500` | DENY | L40 `root.child('tables').child($tableId).child('sessionId').val() === auth.uid` (t5 is uid_B) | DENY | NOT RUN |
| C03 | uid_A | update | `/tables/t4/lastActivityAt` with `t4.lastActivityAt = NOW-10801000` | `NOW-500` | DENY | L40 `now - root…child('lastActivityAt').val() <= 10800000` | DENY | NOT RUN |
| C04 | uid_A | update | `/tables/t4/lastActivityAt` | `NOW-120000` | DENY | L40 `newData.val() >= now - 60000` | DENY | NOT RUN |
| C05 | uid_A | write | `/tables/t4/waiter` | `{"type":"water","requestedAt":NOW-500}` | **ALLOW** | L44 + L45 `hasChildren(['type','requestedAt'])` + L47 type enum + L50 requestedAt window | ALLOW | NOT RUN |
| C06 | uid_A | write | `/tables/t4/waiter` with existing `requestedAt = NOW-10000` | `{"type":"bill","requestedAt":NOW-400}` | DENY | L44 `(!data.child('requestedAt').exists() \|\| now - data.child('requestedAt').val() >= 30000)` | DENY | NOT RUN |
| C07 | uid_A | write | `/tables/t4/waiter` | `{"type":"coffee","requestedAt":NOW-500}` | DENY | L44 enum + L47 `newData.val() === 'water' \|\| 'bill' \|\| 'napkins' \|\| 'help'` | DENY | NOT RUN |
| C08 | uid_A | update | `/tables/t4/waiter/acknowledgedAt` | `NOW-100` | DENY | L44 `&& !newData.child('acknowledgedAt').exists()`; `acknowledgedAt` (L53) has no `.write` of its own | DENY | NOT RUN |

### 4.4 Order reads and queries — T18 (7 cases, 4 allow / 3 deny)

| ID | Actor | Op | Path | Data | Expected | Rule (line) | Playground | Status |
|---|---|---|---|---|---|---|---|---|
| D01 | uid_A | read | `/orders/ok_abc` | own order | **ALLOW** | L69 `data.child('sessionId').val() === auth.uid` | ALLOW | NOT RUN |
| D02 | uid_A | read | `/orders/ok_xyz` | B's order (T18) | DENY | L69: not staff, `sessionId !== uid_A`, `data.exists()` so `!data.exists()` false | DENY | NOT RUN |
| D03 | uid_A | read | `/orders/ok_nope` | absent (exactly-once probe) | **ALLOW** | L69 `\|\| !data.exists()` | ALLOW | NOT RUN |
| D04 | uid_A | read **query** | `/orders` `orderByChild=sessionId`,`equalTo=uid_A` | — | **ALLOW** | L65 `query.orderByChild === 'sessionId' && query.equalTo === auth.uid`; index L67 | ALLOW (must be simulated as a query) | NOT RUN |
| D05 | uid_A | read **query** | `/orders` `equalTo=uid_B` | — | DENY | L65 `query.equalTo === auth.uid` false | DENY | NOT RUN |
| D06 | uid_A | read | `/orders` **(no query)** | — | DENY | L65: `query.*` are null for a plain read, staff branch false | DENY | NOT RUN |
| D07 | uid_S | read | `/orders` (plain) then `/orders/ok_abc` | — | **ALLOW** | L65 first disjunct `root.child('staff').child(auth.uid).val() === true`; L69 staff branch | ALLOW | NOT RUN |

### 4.5 Order create — the 13-key create rule (11 cases, 2 allow / 9 deny)

Common create payload `W` = the 13 keys `orderKey, orderId, tableId, sessionId, seatingId, status, items, subtotal, taxAmount, total, kitchenNote, createdAt, updatedAt` written at `/orders/ok_new`, with `ok_abc`-style content for `t4`/`uid_A`.

| ID | Actor | Op | Path | Data | Expected | Rule (line) | Playground | Status |
|---|---|---|---|---|---|---|---|---|
| E01 | uid_A | write | `/orders/ok_new` | `W` (valid) | **ALLOW** | L70 `!data.exists() && newData.hasChildren([…13…]) && !servedAt && !cancelledAt && orderKey === $orderKey && sessionId === auth.uid && status === 'pending' && table reserved/own/seat matching && now - lastActivityAt <= 10800000`; children L71–L161 | ALLOW | NOT RUN |
| E02 | uid_A | write | `/orders/ok_new` | `W` with an item that has **no `modifiers` key** | **ALLOW** | L93 `hasChildren(['itemId','name','basePrice','unitPrice','qty','note'])` does not list `modifiers`; L110 only applies when the key exists (N8) | ALLOW | NOT RUN |
| E03 | uid_A | write | `/orders/ok_new` | `W` with `"status":"preparing"` | DENY | L70 `newData.child('status').val() === 'pending'`; L88 validate | DENY | NOT RUN |
| E04 | uid_A | write | `/orders/ok_new` | `W` with `"tableId":"t5"` | DENY | L70 `root.child('tables').child(newData.child('tableId').val()).child('sessionId').val() === auth.uid` (t5 is uid_B) | DENY | NOT RUN |
| E05 | uid_A | write | `/orders/ok_new` | `W` with `"tableId":"t6"` (clearing) | DENY | L70 `root…child('status').val() === 'reserved'` | DENY | NOT RUN |
| E06 | uid_A | write | `/orders/ok_new` | `W` + `"paid":true` | DENY | L162 `"$other": { ".validate": false }` | DENY | NOT RUN |
| E07 | uid_A | write | `/orders/ok_new` | `W` with `"qty":"2"` on the line | DENY | L107 `newData.isNumber() && …` | DENY | NOT RUN |
| E08 | uid_A | write | `/orders/ok_new` | `W` with `"total":1140.5` | DENY | L142 `newData.val() % 1 === 0` (fails for .5) | DENY | NOT RUN |
| E09 | uid_A | write | `/orders/ok_new` | `W` + `"servedAt":NOW` | DENY | L70 `!newData.child('servedAt').exists()` (also L155 is staff-only) | DENY | NOT RUN |
| E10 | uid_A | write | `/orders/ok_new` | `W` with `"orderKey":"ok_other"` | DENY | L70 `newData.child('orderKey').val() === $orderKey`; L72 | DENY | NOT RUN |
| E11 | uid_A | write | `/orders/ok_new` | `W`, but `t4.lastActivityAt = NOW-10801000` | DENY | L70 `now - root…child('lastActivityAt').val() <= 10800000` | DENY | NOT RUN |

### 4.6 Order mutation — customer and staff must both be refused (5 cases, 0 allow / 5 deny)

| ID | Actor | Op | Path | Data | Expected | Rule (line) | Playground | Status |
|---|---|---|---|---|---|---|---|---|
| F01 | uid_A | update | `/orders/ok_abc/status` (T17) | `"preparing"` | DENY | L87 `auth != null && root.child('staff').child(auth.uid).val() === true && …`; L70 `!data.exists()` false | DENY | NOT RUN |
| F02 | uid_A | update | `/orders/ok_abc/total` (T19) | `1` | DENY | No `.write` exists on `total`; the only grant above it, L70, requires `!data.exists()` | DENY | NOT RUN |
| F03 | uid_A | delete | `/orders/ok_abc` | — | DENY | L70 `&& !data.exists()` | DENY | NOT RUN |
| F04 | uid_S | update | `/orders/ok_abc/total` and `/orders/ok_abc/items/0/qty` | `1` | DENY | `.write` exists only on `status` (L87), `updatedAt` (L151), `servedAt` (L155), `cancelledAt` (L159). Nothing on `total`/`items`. | DENY | NOT RUN |
| F05 | uid_S | delete | `/orders/ok_abc` | — | DENY | L70 requires `!data.exists()`; no staff delete branch anywhere under `$orderKey` | DENY | NOT RUN |

### 4.7 Staff transitions (6 cases, 4 allow / 2 deny)

| ID | Actor | Op | Path | Data | Expected | Rule (line) | Playground | Status |
|---|---|---|---|---|---|---|---|---|
| G01 | uid_S | update | `/orders/ok_abc/status` + `/updatedAt` | `"preparing"`, `NOW` | **ALLOW** | L87 `(data.val() === 'pending' && (newData.val() === 'preparing' \|\| …))`; L151 staff `updatedAt` | ALLOW | NOT RUN |
| G02 | uid_S | update | same, from `preparing` | `"ready"`, `NOW` | **ALLOW** | L87 `data.val() === 'preparing' && newData.val() === 'ready'` | ALLOW | NOT RUN |
| G03 | uid_S | update | `status`+`updatedAt`+`servedAt`, from `ready` | `"served"`, `NOW`, `NOW` | **ALLOW** | L87 `data.val() === 'ready' && newData.val() === 'served'`; L155 `servedAt` staff | ALLOW | NOT RUN |
| G04 | uid_S | update | `status`, order already `served` | `"ready"` | DENY | L87 has no branch whose `data.val()` is `'served'` (backwards move) | DENY | NOT RUN |
| G05 | uid_S | update | `status`, order `pending` | `"ready"` | DENY | L87 pending allows only `preparing`, `cancelled`, `served` | DENY | NOT RUN |
| G06 | uid_S | update | `status` + `cancelledAt`, order `pending` (Clear Table) | `"cancelled"`, `NOW` | **ALLOW** | L87 `data.val() === 'pending' && (… newData.val() === 'cancelled' …)`; L159 `cancelledAt` staff | ALLOW | NOT RUN |

> Note G05 vs G06: the rules allow `pending → served` as well (the §13 Clear Table exception). `setOrderStatus` refuses it client-side because `ALLOWED_NEXT_STATUS` (`sync.js:43–49`) lists only `preparing`/`cancelled` for `pending`. `finishClearTableCloud` writes `status` directly, so the wipe-as-served path works. This is a **deliberate divergence in the safe direction**, not a mismatch — but a staff "Mark as served" button that calls `setOrderStatus` on a pending ticket will return `BAD_TRANSITION`.

### 4.8 Staff — clear table and acknowledge waiter (4 cases, 3 allow / 1 deny)

| ID | Actor | Op | Path | Data | Expected | Rule (line) | Playground | Status |
|---|---|---|---|---|---|---|---|---|
| H01 | uid_S | update | `/tables/t4/status` | `"clearing"` | **ALLOW** | L25 staff branch `root.child('staff').child(auth.uid).val() === true && newData.exists() && newData.hasChildren(['status'])`; L28 allows `clearing` | ALLOW | NOT RUN |
| H02 | uid_S | update | `/tables/t4` | `{"status":"free"}` | **ALLOW** | L25 staff branch; L26 `newData.child('status').val() === 'free' \|\| …`; children deleted → their `.validate` not evaluated | ALLOW | NOT RUN |
| H03 | uid_S | delete | `/tables/t4` | — | DENY | L25 staff branch `newData.exists()` false; customer branch requires `status === 'reserved'` | DENY | NOT RUN |
| H04 | uid_S | update | `/tables/t4/waiter/acknowledgedAt` | `NOW` | **ALLOW (semantics-dependent)** | `waiter/.write` L44 explicitly forbids it (`!newData.child('acknowledgedAt').exists()`), so the grant must come from **L25** (staff). That is true only if `newData` at `$tableId` is the merged post-write node (containing `status`). Under a written-subtree reading it becomes DENY → F-T2-01. | ALLOW if merged; DENY if not — **this is the decisive case** | NOT RUN |

### 4.9 `/staff` and `/meta/orderCounter` (7 cases, 3 allow / 4 deny)

| ID | Actor | Op | Path | Data | Expected | Rule (line) | Playground | Status |
|---|---|---|---|---|---|---|---|---|
| I01 | uid_A (and uid_S) | write | `/staff/uid_A` | `true` | DENY | L6 `"staff": { ".write": false`; L9 `".write": false` at `$uid` | DENY | NOT RUN |
| I02 | uid_A | read | `/staff/uid_A` | — | **ALLOW** | L8 `auth != null && auth.uid === $uid` | ALLOW | NOT RUN |
| I03 | uid_A | read | `/staff/uid_S` | — | DENY | L8 `auth.uid === $uid` false; `/staff` has no `.read` | DENY | NOT RUN |
| I04 | uid_A | write | `/meta/orderCounter` | `1001`, counter absent | **ALLOW** | L17 `(data.exists() ? … : newData.val() === 1001)`; L18 `>= 1001` | ALLOW | NOT RUN |
| I05 | uid_A | write | `/meta/orderCounter` | `1002`, data `1001` | **ALLOW** | L17 `data.isNumber() && newData.val() === data.val() + 1` | ALLOW | NOT RUN |
| I06 | uid_A | write | `/meta/orderCounter` | `1004`, data `1002` | DENY | L17 `+ 1` only | DENY | NOT RUN |
| I07 | uid_A | write | `/meta/orderCounter` | `1002.5`, data `1002` | DENY | L17/L18 `newData.val() % 1 === 0` | DENY | NOT RUN |

### 4.10 T19 — integrity (2 cases, 1 allow / 1 deny)

| ID | Actor | Op | Path | Data | Expected | Rule (line) | Playground | Status |
|---|---|---|---|---|---|---|---|---|
| J01 | uid_A | write | `/orders/ok_forged` | honest items, `"total":1500`, `"subtotal":1140` | **ALLOW** — rules never recompute prices | L141–L143 check only `isNumber`, `% 1 === 0`, `>= 0` | ALLOW (+ counter flag, §7) | NOT RUN |
| J02 | uid_A or uid_S | update | `/orders/ok_abc/total` (console/Admin SDK) | `9999` | DENY for a **client**; **advisory only** for the console (Admin SDK bypasses rules) | as F02/F04 | DENY (client); console write not governed by rules | NOT RUN |

---

## 5. JSON and syntax audit

### 5.1 JSON validity — executed

```
> node -e "JSON.parse(fs.readFileSync('database.rules.json','utf8'))"
JSON.parse OK; bytes=12116
top keys: staff,meta,tables,orders
lines: 168
```

Structure walk (0 surprises): `staff{.$write,$uid{.read,.write,.validate}}`; `meta{.read,.write,orderCounter{.write,.validate}}`; `tables{.read,.write,$tableId{.write,.validate,status,sessionId,seatingId,reservedAt,lastActivityAt{.write,.validate},waiter{.write,.validate,type,requestedAt,acknowledgedAt,$other},$other}}`; `orders{.read,.write,.indexOn,$orderKey{.read,.write,13 field rules,status{.write,.validate},items{…$item{…,modifiers{…$modifier{…}},$other}},updatedAt{.write,.validate},servedAt{…},cancelledAt{…},$other}}`. 65 constraint expressions total. Only `.indexOn` is not a rule.

### 5.2 Constructs used — all are in the RTDB Rules language

| Construct | Count | Verdict |
|---|---|---|
| `auth != null`, `auth.uid` | 28 `root.` + auth everywhere | valid |
| `now` (ms) | 30 | valid; never used in a `.read` |
| `data` / `newData` / `newData.val()` | 122 `child(` calls | valid |
| `.isNumber()` / `.isString()` / `.isBoolean()` | 25 / 25 / 1 | valid |
| `% 1 === 0` integer check | 18 | valid arithmetic + strict equality |
| `.length`, `> 0`, `<= 128/64/120/100/200/32/20/16` | 26 length checks | valid on strings |
| `.matches(/…/)` regex literal | 9 | valid RTDB string method; regex literals use `/…/` |
| `hasChildren([...])` | 11 | valid |
| `.exists()` | 10 | valid (`data`, `newData`, child snapshots) |
| `root.child(...).child(...)` | 28 | valid, chained with string args |
| `query.orderByChild` / `query.equalTo` | 2 | valid inside a query-authorized `.read` |
| `$tableId`, `$orderKey`, `$uid`, `$item`, `$modifier`, `$other` | — | valid wildcards; `$other` is the documented unknown-key guard |
| ternary `? :` | 1 (L17) | valid |
| `.parent()` | **0** | not used (nothing to flag) |

Integer-check ordering is safe everywhere: every `%` is preceded by `.isNumber()` in the same `&&` chain (verified at L17, L18, L25, L37, L40, L41, L50, L53, L101, L104, L107, L120, L136, L139, L142, L148, L152, L156, L160). If rules do not short-circuit, a non-number would make the expression error, which still denies — so this is not a security hole either way.

### 5.3 Risks flagged

| ID | Risk | Level | Why / what to do |
|---|---|---|---|
| S-01 | Ancestor `.validate` (`tables/$tableId` L26, `waiter` L45) and ancestor `.write` (`tables/$tableId` L25) evaluated for a **child-path** write | **MEDIUM** | `newData` is documented as "the data as it would exist after the write" (merged), under which H01/H04/H02 all pass. If an evaluator uses only the written subtree, **H04 (acknowledge) fails** (`hasChildren(['status'])` false; `waiter` validate `hasChildren(['type','requestedAt'])` false). Nothing else in the file depends on it: H01 and H02 carry `status` in the written subtree. Run H04 first. |
| S-02 | `query.orderByChild`/`query.equalTo` in L65 | LOW | Valid, but a plain read of `/orders` evaluates `query.*` as null and denies — by design. Testers must use the playground's **query** mode, otherwise D04 looks like a false failure. |
| S-03 | `.matches(/…/)` availability in the console editor | LOW | In the RTDB rules reference, but if the editor's linter is older it can complain. **A successful Publish is the proof** — a syntax error blocks publishing. |
| S-04 | `.matches(/^TT-[0-9][0-9][0-9][0-9]+$/)` (L75) | LOW | Quantifier placement is unusual but correct: 3 fixed digits + `[0-9]+` = 4+ digits, so `TT-1001` passes and `TT-999` fails. `.length <= 20` is the separate cap. |
| S-05 | `$other: {".validate": false}` at five levels (L55, L59, L122, L130, L162) | LOW | Correct idiom, but it only rejects keys that are **written**. A staff child-only update cannot inject an unknown key because writing `orders/{k}/newKey` hits `$other` at `$orderKey` — verified by walk. |
| S-06 | `newData.val() % 1 === 0` when the value is a server timestamp | LOW | `serverTimestamp()` resolves server-side to integer ms before validation, so `% 1 === 0` and `now ± 60000` both hold. Applies to every timestamp sync writes outside transactions. |
| S-07 | `.indexOn` placement | INFO | `orders/.indexOn: ["sessionId"]` (L67) is at the queried node — correct. Without it the customer query still runs but Firebase logs an index warning. |
| S-08 | No `.validate` at `orders/$orderKey` node level | INFO | Shape is enforced by the create-only `.write` (L70) plus the 13 child validators plus `$other`. Sufficient, but it means any single child validator that is too strict blocks the whole create — see §6 for the payload match. |
| S-09 | `meta/orderCounter` with corrupt (non-number) data | INFO | L17 requires `data.isNumber()` when data exists, so a corrupted counter can never be repaired by a client (stuck). Only the console can fix it. |

### 5.4 Constants — match

- **Expiry:** rules use `10800000` ms (L40, L44, L70) = 3 h. `config.js:21` `SEATING_IDLE_HOURS: 3` and its comment both say 10,800,000 ms — **match**.
- **Waiter cooldown:** rules `30000` ms (L44) = 30 s. `config.js:23` `WAITER_CALL_COOLDOWN_SECONDS: 30` — **match**; `waiterCooldownSeconds()` in `sync.js:1160` uses the same 30 s.
- **Timestamp tolerance:** rules accept `now ± 60000` (60 s). Sync writes fall into two classes, both inside the window: `serverTimestamp()` (resolve server-side to `now`) and plain integers from `getServerNow()` (`Date.now() + serverTimeOffset`). **One residual risk:** on a device whose clock is wrong by more than 60 s, before `.info/serverTimeOffset` has arrived (`serverTimeOffset` defaults to `0`), the reserve transaction's integers can fall outside the window → the rule denies. `reserveTableCloud` maps that to `UNKNOWN`/`"You do not have permission to reserve the table."` (`sync.js:1291`, `1323`) — rules-correct but a misleading message. Low.

---

## 6. Cloud write ↔ rule cross-check (`sync.js`)

Every write `sync.js` performs in Cloud Mode, traced to the branch that must grant it. **All 12 trace to a grant** under merged-`newData` semantics; #7 is the one exception case.

| # | sync.js | Write | Paths | Granting rule | Verdict |
|---|---|---|---|---|---|
| 1 | `reserveTableCloud` L1306–1316 | `runTransaction` returns the whole node: `{status:'reserved', sessionId, seatingId, reservedAt, lastActivityAt}` with **plain integers** from `getServerNow()` | `tables/{t}` | L25 customer branch (all 5 keys present, no waiter) | ALLOW |
| 2 | `touchTableCloud` L1381–1383 | `update` with `serverTimestamp()` | `tables/{t}/lastActivityAt` | L40 + L41 | ALLOW |
| 3 | `submitOrderCloud` L1430–1449 | one multi-path update: 13-key record + `serverTimestamp()` | `orders/{key}`, `tables/{t}/lastActivityAt` | L70 (+L71–L161) and L40 | ALLOW |
| 4 | `allocateOrderNumberCloud` L1508–1511 | transaction `base + 1`, `base = 1000` on null/non-number | `meta/orderCounter` | L17 (`=== 1001` first, then `+1`) | ALLOW |
| 5 | `setOrderStatusCloud` L1543–1546 | `status`, `updatedAt`, `servedAt`/`cancelledAt` | `orders/{k}/…` | L87 + L151 + L155/L159 | ALLOW (for transitions L87 permits) |
| 6 | `requestWaiterCloud` L1602–1604 | `{type, requestedAt: serverTimestamp(), acknowledgedAt: null}` → null dropped by RTDB | `tables/{t}/waiter` | L44 (`!acknowledgedAt.exists()` holds) + L45 | ALLOW |
| 7 | `acknowledgeWaiterCloud` L1639–1641 | `serverTimestamp()` | `tables/{t}/waiter/acknowledgedAt` | Must come from **L25** (staff); L44 explicitly denies it | **ALLOW\* — semantics-dependent (F-T2-01)** |
| 8 | `beginClearTableCloud` L1689–1691 | `"clearing"` | `tables/{t}/status` | L25 staff branch (written subtree already has `status`) + L28 | ALLOW |
| 9 | `finishClearTableCloud` L1754–1767 | per-order `status`+`updatedAt`+`servedAt`/`cancelledAt`, then whole-node `{status:'free'}` | `orders/{k}/…`, `tables/{t}` | L87/L151/L155/L159; L25 staff + L26 first disjunct | ALLOW |
| 10 | `loginStaff` L2124 | read `staff/{uid}` | `staff/{uid}` | L8 (own node) | ALLOW |
| 11 | `attachCloudDataListeners` L1107, L1122 | read `tables`; read `orders` (staff) or the `sessionId` query (customer) | `tables`, `orders` | L22; L65 | ALLOW |
| 12 | `getOrder`/`cloudReadOrder` | read `orders/{key}` (own or absent) | `orders/{k}` | L69 | ALLOW |

Payload-vs-validator detail for #3 (the one most likely to break): `kitchenNote` is always a trimmed string, default `""` (`validateOrderPayload` L1817–1822, L1873) → `hasChildren(['kitchenNote'])` passes; each line always carries `note` (`""` default, L1834–1839) → the six-key `hasChildren` at L93 passes; `modifiers` is always an array, empty allowed, so an empty one is dropped and L110 is skipped (E02); `orderId` is `TT-` + a **minimum** of four digits (L1516) → matches L75; `qty` is `Number.isInteger` 1–20 (L1833) → matches L107; money is `Number.isInteger` ≥ 0 (L1814–1816) → matches L136/L139/L142; no `servedAt`/`cancelledAt` in the record (L1430–1444) → matches L70.

---

## 7. Findings (B.6 format)

**F-T2-01 — Staff `acknowledgeWaiter` may be denied by the rules (HIGH if confirmed, UNVERIFIED)**
- *Where:* `database.rules.json` L44 (`waiter/.write`) with L45 (`.validate`) vs `sync.js:1639–1641` (`tables/{t}/waiter/acknowledgedAt`).
- *What:* the only rule that can grant this write is the staff `.write` at `tables/$tableId` (L25). L44's own predicate explicitly requires `!newData.child('acknowledgedAt').exists()`, which is false for this write, and `acknowledgedAt` has no `.write` of its own. Whether L25 applies depends on `newData` at an ancestor being the merged post-write node.
- *Impact:* if it evaluates as a written subtree, Cloud Mode staff can never acknowledge a waiter call — the UI shows "Not allowed" and the alert stays on the counter (and the customer keeps seeing "help is coming"). H04 is the one test that decides it.
- *Fix (one line, if it fails):* add `"acknowledgedAt": { ".write": "auth != null && root.child('staff').child(auth.uid).val() === true" }` beside L53, or relax L44 to allow a staff-only acknowledgement. Either keeps C08 (customer self-ack) denied.
- *Severity:* high (feature-breaking in Cloud Mode), scope: one function, zero effect on Local Mode.

**F-T2-02 — Misleading error on a wrong device clock (LOW)**
- *Where:* `sync.js:1291`, `1323` map `PERMISSION_DENIED` to "You do not have permission to reserve the table."
- *What:* a rule denial caused by `reservedAt`/`lastActivityAt` outside `now ± 60000` (a phone clock off by >60 s before `.info/serverTimeOffset` arrives) is indistinguishable from an ownership denial. Rules are correct; the message is not.

**F-T2-03 — `pending → served` exists in the rules but not in `setOrderStatus` (INFO, by design)**
- *Where:* L87 vs `sync.js:43–49`.
- *What:* Clear Table's "Mark as served" must go through `finishClearTable`, not `setOrderStatus`, or it returns `BAD_TRANSITION` for a pending ticket. Already true in the code; call it out so the counter UI never wires the per-ticket button to `served` on a pending order.

**T19 — the rules answer vs the counter answer (both correct, different layers)**
- A **client** editing `orders/{k}/total` → **DENY** (F02/F04/J02): no `.write` exists on `total`/`items`/`subtotal` at any level for any non-admin identity. Staff are equally blocked — the rules only open `status`, `updatedAt`, `servedAt`, `cancelledAt`.
- A **create with a forged total** → **ALLOW** (J01): L141–L143 only check `isNumber`, integer, `>= 0`. This is §15's "rules check shape, not prices".
- An **Admin SDK / console edit** → rules are not consulted at all. Rules cannot answer T19; the counter does.
- Counter behaviour (code): `verifyOrderTotals()` (`utils.js:369–418`) recomputes each line from `menu-data.js` and returns `ok:false` when the stored integers differ; the ticket renders the **verified** total plus `"Price mismatch — stored Rs. X, verified Rs. Y. Using verified total."` (`counter.js:665`, `722–737`), and the CSV has a `Price Check` column (`counter.js:68`).
- **Executed now** (pure function, Node 26, not an emulator — this is the only executed check in this report):

```
honest.ok= true  verified= {"subtotal":1140,"taxAmount":0,"total":1140} issues= []
tampered.ok= false stored= {"subtotal":1140,"taxAmount":0,"total":1500} verified= {"subtotal":1140,"taxAmount":0,"total":1140} issues= []
```

  So the recompute-and-flag path is real and works on the exact `ok_abc` sample. What is **not** verified: that a live counter page shows the flag after a real database edit (needs a Firebase project; and Local Mode cannot produce a tampered record because no UI writes totals).

---

## 8. How to actually run these 61 cases (Ali)

Nothing here is downloaded; steps 1–2 are console-only.

1. **Project + database.** Console → create a project → Build → Realtime Database → Create (locked mode). Enable Authentication → Anonymous **and** Email/Password; add one staff user and put `/staff/{uid}: true` into the database by hand (clients can never write it — I01).
2. **Publish the rules.** Realtime Database → Rules tab → replace the editor with `database.rules.json` → **Publish**. *A successful publish is itself the syntax proof for §5* — a bad expression blocks publishing.
3. **Seed §3** by hand in the Data tab (a `t4`, `t5`, `t6`, `ok_abc`, `ok_xyz`, `meta/orderCounter: 1001`, `staff/uid_S: true`).
4. **Open the Rules Playground** (Rules tab, right-hand simulator). For each case set: path, Read or Write, the JSON from §4, the auth toggle + UID, then Run. Compare with the *Playground* column.
   - The playground signs in as **any UID you type** — the UID does not have to exist in Auth, so `uid_A`/`uid_S` work as-is.
   - It cannot set `now`, so every timestamp must be within 60 s of the real clock. Re-run the snippet in §3 right before pasting.
   - Query cases (D04/D05) must be simulated **as a query** (`orderByChild = sessionId`, `equalTo = uid_A`), or they will deny and look like a bug (S-02).
5. **Run H04 twice** — once as-is, and once after adding the one-line `.write` from F-T2-01. Whichever publishes and behaves correctly tells you which semantics your project uses; that resolves S-01 for the whole file.
6. **Emulator alternative (needs your yes to download).** `firebase-tools` (Node) + a JDK are not installed here and I did not fetch them. With them: `firebase emulators:start --only database`, paste the rules, and drive the same cases from the Emulator UI's Rules tab (it keeps state, so `data.exists()` cases are reproducible without hand-seeding).
7. **Real-app confirmation (cheapest end-to-end proof).** Fill `CONFIG.FIREBASE` `"REPLACE_ME"` and open the customer page in Cloud Mode with the browser console visible: a denied write shows `PERMISSION_DENIED` and the app returns the mapped code (`NOT_ALLOWED`/`SEATING_CLOSED`) — that is a live check of C01/C05/E01/G01/H01/H02/H04, the seven writes the app actually performs.

---

## 9. What is not verified (say it plainly)

- No case in §4 was executed. There is **no** emulator/playground output in this report; the "Playground" column is my prediction.
- The ancestor-`newData` semantics (S-01/F-T2-01) are unresolved here and decide H04.
- Cloud Mode itself was never run against a live project (matches `README.md` §6 and `phase-state.md`); my §6 cross-check is a static trace, not a run.
- T19's counter flag was verified only as a pure function on sample data — not through the counter page DOM, and not after a real database edit.
- Local Mode's `tests/e2e-smoke.mjs` (the lead's 37-passed smoke) does not exercise any of this: Local Mode has no rules.

---

## 10. Machine-readable companion

`tests/t2-rules-cases.json` holds the same 61 rows, generated **from this file's tables** so it cannot drift from the report: `id`, `section`, `actor`, `method`, `path`, `dataSample`, `expected`, `expectedNote`, `rule`, `playground`, `assertable`, `status`. `status` is `"NOT RUN"` everywhere; `assertable` is `false` for the one semantics-dependent row (H04) and for J02, so an automated runner does not hard-fail on a case this report cannot settle. `tests/` is excluded from the delivered product file list (contract §11); no product file was touched.
