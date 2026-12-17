# C2 Code Checker report — TableTap v5

Independent review by **C2 Code Checker** (did not write any product file; no product file was edited).
Snapshot reviewed: `tabletap/` at git HEAD `c2c38fd` (working tree clean), 2026-12-17. Node v26.13.1 on Windows.

**Scope:** config.js, menu-data.js, utils.js, sync.js, customer.js, counter.js, index.html, counter.html, styles.css, vercel.json, database.rules.json — plus `TableTap_v5_Swarm.md` Part A §§5.3, 6, 7, 7.1, B.6, B.3 and `tabletap/contract.md` §§3, 6, 8, 9. README.md exists at HEAD but is outside the C2 file list and was not reviewed.

**How checked (all read-only except this report):** `node --check` on each JS file; `JSON.parse` on both JSON files; Node ESM import of config/menu/utils/sync; temp scripts in `%TEMP%` (`c2-*.cjs`) that parse imports/exports, JS→HTML id references, HTML classes vs JS-emitted classes vs CSS selectors, function-comment coverage, forbidden tokens, placeholder tokens; a Node stub that loaded the real `byId`/`setHidden`/`showView` text of customer.js with a fake `document` to confirm C2-001. **No browser, Playwright, Firebase or W3C validator was run.** Semantic/race/rules-logic checks belong to C1/T/H lanes.

---

## Verdict

| Severity | Count | IDs |
|---|---|---|
| Critical | 0 | — |
| Major | 3 | C2-001 (B3 customer.js), C2-002 (B4 counter.js), C2-003 (B4 counter.html) |
| Minor | 12 notes | §Minor notes |

**Gate G3 (B.3 "C1 and C2 report no open critical or major finding"): NOT passable yet — 3 open major findings.** Syntax, JSON, module graph, imports/exports, id wiring, XSS-safety and TODO cleanliness are otherwise clean.

---

## 1. Syntax & JSON

| File | Check | Result |
|---|---|---|
| config.js | `node --check` | exit 0, no output |
| menu-data.js | `node --check` | exit 0, no output |
| utils.js | `node --check` | exit 0, no output |
| sync.js | `node --check` | exit 0, no output |
| customer.js | `node --check` | exit 0, no output |
| counter.js | `node --check` | exit 0, no output |
| vercel.json | `JSON.parse` | OK — 310 bytes, top keys `cleanUrls`, `headers` |
| database.rules.json | `JSON.parse` | OK — 12116 bytes, top-level `rules` with keys `.read`, `.write`, `staff`, `meta`, `tables`, `orders`; root `.read=false`, `.write=false` |

Runtime import in Node (ESM): `config.js`, `menu-data.js`, `utils.js`, `sync.js` all imported successfully; only Node's `MODULE_TYPELESS_PACKAGE_JSON` warning (no `"type":"module"` in a parent package.json) — a Node-only notice, irrelevant to the browser. Exported names seen by Node match the source exports (sync: 28, utils: 31, menu-data: 6, config: 1).

Encoding: all six JS files and both HTML files are UTF-8 without BOM, no U+FFFD replacement characters; the only non-ASCII characters are intended typographic ones (`— § − … • × –`). `styles.css` contains 4 non-ASCII bytes in comments only.

---

## 2. Module graph, imports, exports

### 2.1 Import graph (parsed from the import statements, lines cited)

| File | Imports (line) | Matches contract §3? |
|---|---|---|
| config.js | none | yes (data only) |
| menu-data.js | none | yes |
| utils.js | `{ CONFIG }` from `./config.js` (line 8); `{ getMenuItemById, getModifierGroup }` from `./menu-data.js` (line 9) | yes, exactly |
| sync.js | `{ CONFIG }` from `./config.js` (line 9) | yes, **only** config |
| customer.js | `{ CONFIG }` ← ./config.js (11); `{ MENU_CATEGORIES, MENU_ITEMS, getMenuItemById, getModifierGroup }` ← ./menu-data.js (12–17); 15 names ← ./utils.js (18–34); 21 names ← ./sync.js (35–57) | yes |
| counter.js | `{ CONFIG }` ← ./config.js (8); 20 names ← ./utils.js (9–30); 13 names ← ./sync.js (31–45) | yes |
| index.html | `<script type="module" src="./customer.js">` (line 219); `<link rel="stylesheet" href="./styles.css">` (line 11) | paths exist ✓ |
| counter.html | `<script type="module" src="./counter.js">` (line 224); `<link rel="stylesheet" href="./styles.css">` (line 11) | paths exist ✓ |

No cycle: config, menu-data → (nothing); utils → config, menu-data; sync → config; customer/counter → {config, menu-data, utils, sync}. DAG.

### 2.2 Customer imports vs actual exports

| Source | Imported names | All exported? |
|---|---|---|
| config.js | CONFIG | ✓ |
| menu-data.js | MENU_CATEGORIES, MENU_ITEMS, getMenuItemById, getModifierGroup | ✓ (4/4) |
| utils.js | ORDER_STATUS_LABELS, WAITER_TYPES, formatMoney, formatElapsed, parseTableId, tableNumberFromId, sanitizeText, normalizeModifiers, lineSignature, unitPrice, calculateTotals, getSeatingOrders, isSeatingExpired, createEl, clearEl | ✓ (15/15) |
| sync.js | initSync, getSyncMode, getCurrentIdentity, createOrderKey, allocateOrderNumber, reserveTable, touchTable, submitOrder, requestWaiter, getServerNow, watchTables, watchOrders, watchConnection, getOrder, resetLocalData, saveCart, loadCart, clearCart, savePendingSubmission, loadPendingSubmission, clearPendingSubmission | ✓ (21/21) |

### 2.3 Counter imports vs actual exports

| Source | Imported names | All exported? |
|---|---|---|
| config.js | CONFIG | ✓ |
| utils.js | ORDER_STATUS_LABELS, TABLE_STATUS_LABELS, WAITER_TYPES, formatMoney, formatElapsed, formatClockTime, formatDateTime, tableNumberFromId, deriveTableStatus, getSeatingOrders, countOpenOrders, isStaleReservation, verifyOrderTotals, calculateSeatingBill, revenueForDay, completedTodayCount, buildCsv, createEl, clearEl, sanitizeText | ✓ (20/20) |
| sync.js | initSync, getSyncMode, verifyStaff, loginStaff, logoutStaff, watchTables, watchOrders, watchConnection, setOrderStatus, beginClearTable, finishClearTable, acknowledgeWaiter, getServerNow | ✓ (13/13) |

**Missing imports/exports: NONE.** Customer and counter export nothing (fine — page scripts). No `export default` anywhere; no default imports; no `export { … }` re-export lists; no namespace imports.

**Unused imports: NONE.** Every imported binding occurs at least twice (the import + ≥1 use): lowest counts e.g. customer `CONFIG:2, MENU_CATEGORIES:2, MENU_ITEMS:2, getModifierGroup:2, formatElapsed:2, parseTableId:2, tableNumberFromId:2, createOrderKey:2, allocateOrderNumber:2, reserveTable:2, requestWaiter:2, resetLocalData:2, loadCart:2, loadPendingSubmission:2`; counter `TABLE_STATUS_LABELS:2, WAITER_TYPES:2, formatClockTime:2, tableNumberFromId:2, countOpenOrders:2, calculateSeatingBill:2, revenueForDay:2, completedTodayCount:2, buildCsv:2, initSync:2, getSyncMode:2, verifyStaff:2, watchTables:2, watchOrders:2, watchConnection:2, beginClearTable:2, finishClearTable:2, acknowledgeWaiter:2`; utils `getMenuItemById:3, getModifierGroup:3`; sync `CONFIG:15`.

### 2.4 Export inventory

- **config.js** (1): `CONFIG` — values match contract §4 (prices/timings/REPLACE_ME placeholders).
- **menu-data.js** (6): `MENU_CATEGORIES`, `MENU_ITEMS` (18 items parsed), `MODIFIER_GROUPS`, `getMenuItemById`, `getModifierGroup`, `getDefaultModifiers`. Lookups are prototype-safe: `getMenuItemById` loops and compares `item.id === itemId` for strings (lines 202–208); `getModifierGroup` uses `Object.prototype.hasOwnProperty.call(MODIFIER_GROUPS, groupId)` (line 216); `getDefaultModifiers` returns `[]` for unknown items (234). Matches contract §5.
- **utils.js** (31): 3 label constants (`ORDER_STATUS_LABELS` 11, `TABLE_STATUS_LABELS` 12, `WAITER_TYPES` 13) + 28 functions (formatMoney, formatElapsed, formatClockTime, formatDateTime, parseTableId, tableNumberFromId, isValidTableId, sanitizeText, isNoteWithinLimit, normalizeModifiers, lineSignature, unitPrice, priceLine, calculateTotals, getSeatingOrders, countOpenOrders, getMostUrgentOrder, deriveTableStatus, isSeatingExpired, isStaleReservation, verifyOrderTotals, calculateSeatingBill, revenueForDay, completedTodayCount, csvCell, buildCsv, createEl, clearEl). Internal-only helpers `padTwo` (24), `ordersToArray` (236), `compareOrders` (246), `startOfLocalDay` (437) are not exported. **Matches contract §6 exactly** (names and count).
- **sync.js** (28): enumerated in §9 below — matches contract §8 including the D4 extras.
- **customer.js / counter.js** (0 exports).

### 2.5 Firebase dynamic import containment

`sync.js:1175–1181` (inside `initCloud()`):
```js
async function initCloud() {
  ...
  const cdnBase = "https://www.gstatic.com/firebasejs/" + FIREBASE_VERSION + "/";
  const appModule = await import(cdnBase + "firebase-app.js");
  const authModule = await import(cdnBase + "firebase-auth.js");
  const dbModule = await import(cdnBase + "firebase-database.js");
```
`FIREBASE_VERSION = "11.10.0"` (sync.js:16). Only these three `import(` calls exist in the whole product. `gstatic` in the HTML files is only `<link rel="preconnect" href="https://fonts.gstatic.com">` (Google Fonts), no `firebasejs` outside sync.js. No other file calls `import(`. No Node-only modules (`fs`, `path`, `process`, etc.) are imported in product code.

---

## 3. Id cross-check (JS ↔ HTML)

Method: extracted every `id="…"` from each HTML page, every literal id referenced in the paired JS (`byId(…)`, `setText(…)`, `setHidden(…)`, `showView` array, the `on("id", …)` calls in customer.js, the `cacheDom()` `ids` array plus `dom.*` camel→kebab mapping and explicit aliases in counter.js, and `#id` tokens inside `querySelector*.`) and compared. Also checked `for=`, `aria-labelledby=`, `aria-controls=`, `aria-describedby=` targets.

| Page | HTML `<id>` count | Duplicates | JS literal ids resolved | **JS→HTML ids missing** | JS selectors whose target is missing |
|---|---|---|---|---|---|
| index.html + customer.js | 85 (85 unique) | **NONE** | 68 | **NONE** | none (`.sync-badge` ×1, `.syncing-note` ×2, `#menu-list .menu-card-actions button`, `#waiter-buttons button`, `#menu-list button` — all rendered by the same JS) |
| counter.html + counter.js | 82 (82 unique) | **NONE** | 74 | **NONE** | none; `cacheDom()` ids all exist; every `dom.*` property maps to a listed id or alias (`emailInput→loginEmail`, `passwordInput→loginPassword`, `boardNew/Preparing/Ready`, `boardTabNew/Preparing/Ready`); dynamic `.ticket`, `.column-count`, `.column-empty`, `.table-card`, `.table-dwell`, `.stale-flag`, `.waiter-when`, `.nfc-url` exist where looked up (`.column-empty`: 3 in counter.html; `.waiter-when`/`.ticket-timer` created by `buildTicket`/`buildTableCard`) |
| HTML attribute id references | index 9, counter 16 | — | — | **dangling: NONE** | — |

**JS→HTML missing ids: NONE.** **Selectors in JS with no matching element: NONE** (excluding the `data-requested-at` attribute bug, which is an attribute on the wrong element — see C2-002).

### 3.1 HTML ids not referenced by the paired JS (notable ones only)

- index.html: `#picker-message` (aria-live region at index.html:44) is never written by customer.js → stays empty (contract §9.2 marks it optional). **Minor M-01.** Other unreferenced ids are static text/hook ids: `file-warning` (guard script), `customer-app`, `picker-brand`, `picker-tagline`, `picker-subtitle`, `closed-subtitle`, `customer-header`, `brand-name`, `sync-badge` (styled/updated via `.sync-badge` class query, not by id), `waiter-heading`, `menu-heading`, `tracker`, `tracker-heading`, `item-sheet-form`, `item-qty-label`, `review-title` (used by aria-labelledby). All fine.
- counter.html: `#cancel-order-error` (counter.html:202) is never referenced in counter.js (no `cancelOrderError`); cancel failures are announced through `#live-region` instead → dead id / unused aria-live. **Minor M-02.** Others unreferenced: `file-warning`, `counter-app`, `kpis`, `tables-section`, `kitchen-section`, `history-section`, `history-heading` (aria-labelledby) — containers/static only.

---

## 4. Forbidden-token grep (product JS + HTML)

Patterns searched case-insensitively over config.js, menu-data.js, utils.js, sync.js, customer.js, counter.js, index.html, counter.html (and `innerHTML|javascript:|eval\(|<script` over styles.css, vercel.json, database.rules.json → 0 hits):

| Token | Hits | Judgement |
|---|---|---|
| `innerHTML` | 2, both comments: customer.js:8 `* All user text is rendered with textContent / createEl — never innerHTML.`; customer.js:94 `// Sets an element's text safely (textContent only — never innerHTML).` | comment only — OK |
| `outerHTML`, `insertAdjacentHTML`, `insertAdjacentText` | 0 | OK |
| `document.write` / `.writeln` | 0 | OK |
| `eval(`, `new Function` | 0 | OK |
| `alert(`, `confirm(`, `prompt(` as calls | 0 | OK |
| `javascript:` URLs | 0 (only `href`s are the two Google-Fonts links, `./styles.css`) | OK |
| inline event attributes `onclick=`, `onerror=`, `onload=` / `setAttribute("on…")` | 0 | OK |
| `<script>` | index.html:19 and counter.html:13 — the small non-module file guard; module scripts at index.html:219 / counter.html:224 | OK |

`confirm` word hits are identifiers/strings, not calls: customer.js `const confirm = byId(…)` (606, 1036, 1046, 1131), ids/text `btn-confirm-send`, state `confirmedAbsent`; sync.js "Could not confirm …" messages (1338, 1458, 1471, 1557, 1649, 1699, 1777); HTML `id="btn-clear-confirm"` / `id="btn-confirm-send"` / "Confirm & Send". No native dialog call.

**Safety of text injection (judged, not just grepped):**
- `utils.js createEl` (514–538): `className`; `textContent = String(opts.text)`; `setAttribute(name, String(value))` skipping null/undefined; string children become `document.createTextNode(child)`; existing nodes appended. Never parses markup. `clearEl` (544–550) removes children. All call sites pass literal attribute names (only values are dynamic) — safe.
- customer.js renders via `createEl(...)`/`createTextNode` (1376)/`textContent`/`setText` (95–98) only; e.g. menu item name/description/tags (749–764), modifier option names (847–858), order card names, modifiers, notes, kitchen note (1333–1387) — all data-derived values go through `text:`, `dataset.status/tag`, or `textContent`. No HTML string concatenation into the DOM. `setAttribute("aria-label", …)` receives data only in static label formats.
- counter.js renders tickets/rows/tables via `createEl` with `text:` (e.g. `sanitizeText(line.name)` 699, `sanitizeText(order.kitchenNote)` 720, modifiers 707); `title: verified.issues.join("; ")` (729) puts DB-derived issue strings in an attribute, not markup — safe.
- **CSV:** `counter.js:1007–1043 onExportCsv` builds rows (including item names, kitchen note, notes/modifiers) then `const csv = buildCsv(rows)` (1029) → `utils.js buildCsv` (496–506) maps every cell through `csvCell` (484–489): wraps in `"…"`, doubles inner quotes, and prefixes `'` when a cell starts with `= + - @ \t \r`. Blob is `text/csv;charset=utf-8`, link built with `createEl("a", …)`, clicked, removed, URL revoked. Formula-injection mitigation present ✓.
- **Counter NFC panel:** `counter.js:1368–1400 openNfcDialog` creates each `input` with `createEl("input", { className:"nfc-url", attrs:{ type:"text", id, value:url, readonly:"", "aria-label": …, spellcheck:"false" } })` then `input.value = url` (1381) where `url = window.location.origin + "/?table=" + n`. No `innerHTML`; readonly text input; no user-controlled content. ✓
- customer chime / counter chime: oscillators only; no audio files; customer creates AudioContext only inside the `#btn-customer-sound` click handler (1529–1545); counter creates/resumes inside `onSoundToggle` (284–305). ✓

---

## 5. Storage / broadcast / Firebase surface (architecture rule §7 / contract §3)

| File | localStorage | BroadcastChannel | `storage` event | navigator.locks | Firebase / gstatic | Verdict |
|---|---|---|---|---|---|---|
| config.js | 0 | 0 | 0 | 0 | word in comments/keys only | OK |
| menu-data.js | 0 | 0 | 0 | 0 | 0 | OK |
| utils.js | 0 | 0 | 0 | 0 | 0 | OK — `document.` only at 516 (`createElement`), 532 (`createTextNode`) |
| sync.js | **only here** (lines 18–27 keys, 231–261 helpers, 2219–2229 cart/pending keys) | lines 30, 92, 555, 607, 614, 627–630 | lines 619–621 | lines 677–682 (`withLocalLock`, name `tabletap-db`) | 3 dynamic imports 1179–1181, `COUNTER_APP_NAME` 35, `FIREBASE_VERSION` 16 | OK |
| customer.js | 0 | 0 (comment line 7) | 0 | 0 | 0 (comment line 7; text line 302) | OK — see sessionStorage note |
| counter.js | 0 | 0 | 0 | 0 | 0 (comments/text 4, 1473, 1498) | OK — uses `navigator.clipboard` (1405) only, allowed |
| index.html / counter.html | 0 | 0 | 0 | 0 | Fonts links only | OK |

- **`sessionStorage`** appears only in customer.js:138 (`getItem`), 149 (`setItem`), 155 (`removeItem`), all inside `try/catch`, single key `"tabletap:ui:lastSeating"`, value `{tableId, seatingId}` — a non-authoritative "last seating this tab visited" UI hint so a refresh after Clear shows the Closed view (lines 135–156). It never holds identity, cart, pending submissions, orders or money. **Allowed under the lead brief** (hint only); it is a deliberate deviation from a literal reading of "ONLY sync.js touches storage" (Part A §7 names localStorage, BroadcastChannel, storage events, Firebase; sessionStorage is not named). Flagging for the record as **Minor M-03** (document in README/viva).
- `sync.js` DOM check: `document.` matches are 2 comment lines only (line 17 "…database document.", line 480 "…database document."); there is **no** DOM API use. The only window reference is `const windowObject = globalThis.window; if (windowObject && typeof windowObject.addEventListener === "function") windowObject.addEventListener("storage", handleStorageEvent);` (619–622) inside `try` — guarded storage-event registration, not DOM access. ✓ "Never touches the DOM" holds.
- Web Locks: `withLocalLock` (675–693) uses `navigatorObject.locks.request(DB_LOCK_NAME, …)` when available, otherwise an in-module promise-chain mutex (`localPromiseChain`). `DB_LOCK_NAME = "tabletap-db"`, `DB_CHANNEL_NAME = "tabletap-db"`, message `{type:"db-changed"}` per contract §8. All nine Local mutators go through `withLocalLock` (704, 746, 773, 813, 834, 864, 896, 921, 946). ✓

---

## 6. TODO / placeholder scan

Scanned all 11 product files for `TODO|FIXME|XXX|not implemented|coming soon|stub|WIP|placeholder|...`:

- **0** occurrences of TODO/FIXME/XXX/WIP/stub/not implemented/coming soon.
- `placeholder` hits are legitimate only: HTML `placeholder="…"` attributes at index.html:108 (`menu-search`), 156 (`item-note`), 191 (`review-kitchen-note`), counter.html:160 (`history-search`); CSS `input::placeholder, textarea::placeholder` (styles.css:863); sync.js:188 comment `// Returns the placeholder configuration check: any Firebase value equal to REPLACE_ME means Local Mode.` (describes the REPLACE_ME placeholder **configuration**, not unfinished code).
- `...` literal only in sync.js:162 comment `["t1", "t2", ...]`. No "…" ellipsis standing for missing code.

**Result: clean.**

---

## 7. Comment coverage

### 7.1 Module headers (Part A §5.3: 3–6 line block comment: owns / exports / never does)

| File | Header location | Block lines incl. `/**` `*/` | Content check | Verdict |
|---|---|---|---|---|
| config.js | 1–5 | 5 | data, exports CONFIG, imports nothing, no storage/network/DOM | ✓ (true) |
| menu-data.js | 1–5 | 5 | data, exports six names, no DOM/storage/network, imports nothing | ✓ |
| utils.js | 1–6 | 6 | helpers exported, never storage/network/timers/global DOM; createEl/clearEl only touch passed nodes | ✓ (true) |
| sync.js | 1–7 | 7 | only module touching localStorage/BroadcastChannel/Web Locks/Firebase; exports; local/cloud; never falls back; never DOM | ✓ true — one line over the 3–6 budget (M-04) |
| customer.js | 1–9 | 9 | owns screens/events; never touches storage directly; textContent only | ✓ true — over budget (M-04) |
| counter.js | 1–6 | 6 | owns sign-in/grid/KPIs/board/history/NFC/dialogs/chimes/timers; exports nothing; never builds HTML strings; never autoplays | ✓ true |

Sampled claims verified true: sync.js header "only module … Web Locks" (grep table §5); "never touches the DOM" (§5); customer "never touches localStorage/BroadcastChannel/Firebase" (§5); utils "createEl/clearEl only touch nodes passed in" (514–550); counter "never autoplays audio" (AudioContext created inside click handler 284–305; `playChime` only called from snapshot handlers when `state.soundEnabled`); config "never imports anything".

### 7.2 Function comments (heuristic: a comment block or `//` line immediately precedes the declaration)

| File | Standalone `function name(…)` declarations | With immediate comment | Kind | Missing |
|---|---|---|---|---|
| utils.js | 32 | 32 (100%) | 32 JSDoc | none |
| sync.js | 115 | 115 (100%) | 115 `//` | none |
| customer.js | 75 | 75 (100%) | 75 `//` | none |
| counter.js | 76 | 76 (100%) | 76 `//` | none |
| menu-data.js | 3 exported + 0 internal | 3/3 documented with JSDoc (198–201, 210–213, 222–226) | JSDoc | none |
| config.js | 0 | — | inline comments on TAX_RATE, SEATING_IDLE_HOURS, COUNTER_PIN, FIREBASE | n/a |

**Total 298/298 declared functions carry an adjacent plain-English comment.** No arrow-function consts, no class methods, no method shorthand in product code.

Sampled comments checked against code — all TRUE, e.g.:
- utils.js:42–44 `formatElapsed` "undefined/negative/NaN → 0:00" → lines 46–47.
- utils.js:218–220 `calculateTotals` rounded percentage, default `CONFIG.TAX_RATE_PERCENT` → 221–229.
- utils.js:481–482 csvCell "leading apostrophe for = + - @ tab or carriage return" → line 487 `/^[=+\-@\t\r]/`.
- sync.js:125/130 okResult/failResult shapes → `{success:true,data}` / `{success:false,code,message}`.
- sync.js:2059/2069/2080 watchers "immediately serves latest snapshot with {initial:true}" → 2063–2065, 2073–2075, 2083–2085.
- sync.js:2211 `ownsStorageSlot` foreign session ignored → 2212–2217 used in save/load/clear cart+pending (2231, 2242, 2255, 2261, 2272, 2285).
- counter.js:369–379 `timerClassFor` thresholds critical ≥ warn → matches contract §9.1 thresholds.
- customer.js:910–912 `isEditingLocked` frozen & !confirmedAbsent → matches.

**Named inline callbacks** passed to `addEventListener`/`watch*`/`map`/`forEach`/sort etc. are named for readability but not individually commented: **sync 29, customer 44, counter 28 = 101**. They sit inside commented functions (e.g. customer.js:1489–1607 `wireStaticListeners` has `on("btn-reset-data", "click", function resetOrReload() {…})`). Names are descriptive. Strict reading of §6 "every function has a comment" is fully met for declarations only → **Minor M-05** (attestation note, not a defect).

### 7.3 Style: nested ternaries / clever one-liners

- Nested ternary expressions: sync.js:1140 and 1148 — `const value = snapshot && typeof snapshot.exists === "function" ? (snapshot.exists() ? snapshot.val() : null) : null;`. Readable but technically nested; Part A §6 says "No … nested ternaries". **Minor M-06.**
- No other nested ternaries found (customer 0, counter 0, utils 0). customer.js:110 has a ternary that is a bug (C2-001), not cleverness.
- Over-long lines (>180 chars): sync.js:1473 (208), 1718 (191), customer.js:705 (203), 1047 (184), counter.js:736 (233) — long but straightforward conditions/object literals. Not flagged as defects.
- Optional chaining `?.`: 0 occurrences in all six files (so no syntax exposure there); nullish `??`: utils.js ×3, sync.js/customer/counter 0. `node --check` passes.

---

## 8. HTML & CSS checks

### 8.1 HTML (both pages)

| Check | index.html | counter.html |
|---|---|---|
| `<!DOCTYPE html>` at byte 0 | ✓ line 1 | ✓ line 1 |
| `<html lang="en">` | ✓ line 2 | ✓ line 2 |
| `<meta charset="utf-8">`, viewport, title | ✓ 4–7 | ✓ 4–7 |
| Google Fonts link + `./styles.css` stylesheet | ✓ 8–11 | ✓ 8–11 |
| Non-module file guard near top, reveals `#file-warning` only when `location.protocol === "file:"`, `hidden` by default, role=alert | ✓ div line 15 (hidden), script lines 19–24 **after** div → works when double-clicked | ✗ **C2-003** — script lines 13–18 in `<head>` runs before the div at line 22 → `getElementById` returns null |
| Tag balance (void-aware scan, comments/scripts stripped) | OK, no unclosed tags | OK |
| Duplicate ids | NONE | NONE |
| Duplicate attribute names on a tag | none | none |
| `<button>` types | 17/17 `type="button"` | 17: 16 `type="button"` + `#btn-login` `type="submit"` (intended, form submit) |
| JS-built buttons `createEl("button", { attrs:{ type:"button", …}})` | 9/9 calls carry `type:"button"` | 6/6 carry `type:"button"` |
| Clickable `div` (onclick/onkeydown/tabindex on div) | none | none (`<main id="view-counter" tabindex="-1" hidden>` is for focus, not click) |
| `<form>` | none | `#login-form` `novalidate autocomplete="off"` ✓ line 44 |
| Login inputs | — | `#login-email` type=email autocomplete=username inputmode=email; `#login-password` type=password autocomplete=current-password ✓ |
| `<dialog>` elements + heading link | `#item-sheet` → `aria-labelledby="item-sheet-title"` (h2); `#review-sheet` → `review-title` (h2) ✓ | `#orders-dialog`, `#clear-dialog`, `#cancel-order-dialog`, `#nfc-dialog` all `aria-labelledby` their h2 ✓ |
| `aria-live` regions | 7; `role="alert"` 3 (`#data-error`, `#file-warning`, `#entry-error`) | 6 (incl. `#live-region` `.sr-only`, `#login-error` role=alert + aria-live); role=alert 5 |
| Heading outline | h1 data-error, h1 picker, h1 in-use, h1 closed, h2 waiter/menu/tracker, h2 dialogs | h1 sync-error/login, h2 sections + dialog h2s, h3 columns ✓ |
| Semantic landmarks | `<main id="view-session">`, `<header>`, `<section>` | `<main id="view-counter">`, `<header>`, `<section>` |

Note: validation is regex/structure-based, not the W3C Nu validator (no network/download used).

### 8.2 CSS (styles.css, 1620 lines)

- **Brace balance:** 467 `{` vs 467 `}` → balanced.
- **Tokens:** 58 custom properties defined, 40 distinct referenced via `var(--…)`, **undefined used: NONE** (no `var(--missing)`). 18 defined but never referenced → M-07 list below.
- **`[hidden]` guard:** line 122 `[hidden] { display: none !important; }` ✓.
- **`prefers-reduced-motion`:** lines 1603–1613 — collapses animation/transition durations to 0.001ms `!important`, iteration 1, disables `.ready-banner`, `.waiter-call`, pending badge and reconnecting sync-badge animations, removes hover transforms ✓. (Minor M-08: `scrollIntoView({behavior:"smooth"})` in customer.js:1550, 1557 is unaffected by CSS `scroll-behavior`.)
- **`backdrop-filter` + fallback:** 12 `-webkit-backdrop-filter` lines each paired with an unprefixed `backdrop-filter`; `@supports not ((-webkit-backdrop-filter: blur(1px)) or (backdrop-filter: blur(1px)))` (172–180) switches `.glass-panel`, `.bottom-bar`, `.customer-header`, `.counter-topbar`, `.menu-toolbar`, `dialog` to solid `--panel-solid`; `dialog::backdrop` also paired (911–915). ✓
- **Dialog focus/styling:** `dialog, .dialog, .sheet` (895–910) scrollable modal, `dialog[open]` entry animation (916, disabled under reduced motion), backdrop dim + blur, `:focus-visible` outline `2px solid var(--accent)` (137) with mouse-focus suppression (138), radio focus-visible (1000, 1522). Dialog focus return is JS-managed in counter (`restoreDialogFocus` 200–213, `dialogOpeners` map) and native for customer dialogs. ✓
- **No external images:** 0 `url(` and 0 `@import`; gradients/shadows/blur only ✓. 5 `@keyframes`, 11 `@media` blocks (responsive at 479/480–767/768/960/1280).
- **Dead selectors by id:** 27 distinct `#id` selectors; 0 unmatched (dynamic `#nfc-url-1..12` exist when generated).
- CSS classes: 219 distinct class names appear in selectors. HTML static classes: 125 distinct. JS-emitted recognised classes: 119 distinct.

### 8.3 Dynamic class gaps (JS emits, CSS has no rule)

| Class | Emitted at | Comment |
|---|---|---|
| `order-card-status` | customer.js:1337 `createEl("span", { className: "badge badge-status order-card-status", … })` | Listed in contract §9.1/§9.2 vocabulary but **no `.order-card-status` rule** in styles.css. No visual break: text is still a `.badge.badge-status` (styled + coloured by `data-status`). **Minor M-09.** |
| `line-name` | customer.js:1374 `createEl("span", { className: "line-name" })` | Not in the vocabulary; CSS styles its children `.qty`, and `.order-card-line-mod/.order-card-line-note/.line-total`; the wrapper itself is an unstyled layout hook. Harmless. **Minor M-09.** |

Every other JS-emitted class has a matching CSS rule (checked the dynamic families too: `is-active`, `is-pressed`, `is-sending`, `is-locked`, `is-done`, `is-current`, `order-step`, `timer-ok/warn/critical`, `menu-card-main/foot`, `modifier-name/price`, `order-card-total/items/item/note/cancelled`, `.stepper-qty`, `.ticket-*`, `.nfc-label`, `.column-empty`, `.clear-order-id`, `.order-amount`, `.history-*`, `.table-dwell/.table-open-count/.table-bill`, `.waiter-type/.waiter-when`, `.review-lines-empty`, `.tracker-empty`).

### 8.4 Classes in HTML with no CSS rule (cosmetic hooks only — no defect)

`entry-error` (index.html:69), `item-sheet` (index.html:143), `review-sheet` (index.html:182), `price-label` (index.html:169,196,201,204). These are extra hook classes on elements already styled by `.section / .glass-panel / .sheet-inner / .price-row`; no layout or colour depends on them. Reporting for completeness only.

### 8.5 Dead CSS (selectors referencing classes never present in HTML or emitted by JS) — Minor M-10

| Class | styles.css lines |
|---|---|
| `.stack` | 153 |
| `.spacer` | 154 |
| `.stepper` (`.menu-card-actions .stepper`) | 706–708 (JS uses `.menu-stepper` only) |
| `.order-card-actions` (+ `.btn`) | 822–823 |
| `.order-card-meta` | 824 |
| `.dialog-title-row` (grouped with `.sheet-head, .item-sheet-header`) | 924 |
| `.table-hold` | 1261 |
| `.ticket-line-main` | 1408 |

---

## 9. sync.js internal checks

- **Exported API vs contract §8** — the 28 `export` declarations, in file order, lines 1907–2287:

| # | Export (line) | Contract §8 | Async? |
|---|---|---|---|
| 1 | `initSync(options = {})` (1907) | ✓ returns same promise; role fixed first call (1908–1910) | returns Promise via IIFE |
| 2 | `getSyncMode()` (1941) | ✓ `null` before init | sync |
| 3 | `getCurrentIdentity()` (1946) | ✓ fresh `{sessionId,isStaff}` | sync |
| 4 | `createOrderKey()` (1951) | ✓ `"ok_"+uuid-no-dashes`, fallback `randomId()` | sync |
| 5 | `allocateOrderNumber()` (1960) | ✓ | async |
| 6 | `reserveTable(tableId, sessionId, seatingId)` (1967) | ✓ | async |
| 7 | `touchTable(tableId, sessionId, seatingId)` (1977) | ✓ | async |
| 8 | `submitOrder(orderPayload)` (1987) | ✓ single-flight `pendingOrderAttempts` map, `.finally` deletes only its own tracked promise (1988–2000) | returns Promise |
| 9 | `setOrderStatus(orderKey, nextStatus)` (2004) | ✓ staff check, allowed next statuses | async |
| 10 | `requestWaiter(tableId, seatingId, type)` (2014) | ✓ | async |
| 11 | `acknowledgeWaiter(tableId, seatingId)` (2024) | ✓ | async |
| 12 | `beginClearTable(tableId, seatingId)` (2035) | ✓ | async |
| 13 | `finishClearTable(tableId, seatingId, unfinishedOrderAction)` (2046) | ✓ | async |
| 14 | `watchTables(callback)` (2060) | ✓ returns idempotent unsubscribe (`makeUnsubscribe`, 467–475) | sync |
| 15 | `watchOrders(callback)` (2070) | ✓ | sync |
| 16 | `watchConnection(callback)` (2080) | ✓ | sync |
| 17 | `loginStaff(email, password)` (2090) | ✓ local PIN / cloud counter role only (2102), named app | async |
| 18 | `logoutStaff()` (2145) | ✓ detaches staff listeners cloud, clears flag local | async |
| 19 | `verifyStaff()` (2166) | ✓ `identity.isStaff === true` | sync |
| 20 | `getServerNow()` (2171) | ✓ offset in cloud | sync |
| 21 | `getOrder(orderKey)` (2177) | ✓ `{order: normalized|null}` | async |
| 22 | `resetLocalData()` (2194) | ✓ returns `{success:true}` per D4; NOT_ALLOWED cloud | sync |
| 23 | `saveCart(sessionId, seatingId, lines)` (2230) | ✓ sync | sync |
| 24 | `loadCart(sessionId, seatingId)` (2241) | ✓ `[]` default | sync |
| 25 | `clearCart(sessionId, seatingId)` (2254) | ✓ | sync |
| 26 | `savePendingSubmission(sessionId, seatingId, pending)` (2260) | ✓ | sync |
| 27 | `loadPendingSubmission(sessionId, seatingId)` (2271) | ✓ object|null | sync |
| 28 | `clearPendingSubmission(sessionId, seatingId)` (2284) | ✓ | sync |

**Exact match** to the contract §8 list including D4 extras (`getOrder`, `resetLocalData`, `clearCart`); nothing extra exported. (`getDefaultModifiers`, `getMostUrgentOrder`, `isNoteWithinLimit`, `isValidTableId`, `priceLine`, `verifyOrderTotals` etc. live in utils/menu-data as the contract assigns them, not in sync.)

- **Imports only config** (line 9). No other module imports. No DOM APIs (§5). Only external coupling is the three `await import()` of Firebase in `initCloud()`.
- **Definition order:** constants (15–60), state (66–118), result helpers `okResult`/`failResult` (125–134), internal Local/Cloud helpers, then the public API block 1902–2287. Function declarations are hoisted; nothing calls `initSync` at module-evaluation time (customer.js invokes `init()` at 1613 after import; counter.js `init()` at 1752). `const`/`let` are all initialised before any function that reads them can run.
- **Result-code conventions:** `failResult(code, message)` → `{success:false, code, message}`; `okResult(data)` → `{success:true, data}` (125–134). Static count of `failResult("CODE"` calls: UNKNOWN 117, TABLE_TAKEN 6, SEATING_CLOSED 14, SEATING_EXPIRED 7, BAD_TRANSITION 3, COOLDOWN 2, TIMEOUT 29, NOT_ALLOWED 23 → only the 8 contract codes (§8.1 list). No raw Firebase error object is returned (`errorMessage(...)`/`isOwnTimeout`/`isPermissionError` translate). `resetLocalData` uses the contract's literal `{ success: true }`.
- **Syntax extras:** 0 optional chaining, 3 nullish coalescing in utils only; `node --check` exit 0. Two nested ternaries (M-06).
- Semantic correctness of Local/Cloud internals (locks, transactions, retries, rules) is **out of C2 scope** and was not exercised — flagged for T1/T2/H1–H3.

---

## 10. Findings (B.6 format)

```
C2-001 | major | owner: B3 | found by: C2
Where: customer.js, showView() lines 107–118 (quote: line 110); call site adoptSeating() 507–511; index.html:66
Problem: entering the session view un-hides the "Setting your table…" status note, which then stays visible for the whole customer visit.
Quoted code:
  107: function showView(viewId) {
  109:   for (const id of views) setHidden(id, id !== viewId);
  110:   setHidden("view-loading", viewId !== "view-loading" && viewId !== "view-session" ? true : false);
  111:   if (viewId !== "view-session") { setHidden("view-loading", true); … } else { setHidden("cart-bar", false); }
  adoptSeating: 507: setHidden("view-loading", true);  510: showView("view-session");
  index.html:66: <p id="view-loading" class="muted loading-note" role="status" hidden>Setting your table…</p>   (outside <main id="view-session">)
For viewId === "view-session": (viewId !== "view-loading") && (viewId !== "view-session") is true && false = false → ternary yields false → setHidden("view-loading", false) → visible. Nothing hides it afterwards (renderAll/refreshSessionExpiryUI/ticker never touch view-loading).
Reproduce (stub, executed): loaded the real byId/setHidden/showView text from customer.js into `new Function` with a fake document whose nodes were hidden; called showView("view-session") → view-picker=true, view-in-use=true, view-closed=true, view-session=false, view-loading=false (VISIBLE), cart-bar=false. Also showView("view-picker"/"view-in-use"/"view-closed") → view-loading=true. Not run in a browser; the trigger path is init → runEntryFlow → reserveFresh/adoptSeating (or same-session resume) → showView("view-session").
Expected: loading note hidden once the session is shown. Actual: "Setting your table…" (role="status") remains on screen above the customer header for every reserved/resumed table.
Spec: Part A §16; contract §9.2 (loading note is a transient status; `#view-loading` not part of the persistent session view).
Status: open
Fix hint: make showView always call setHidden("view-loading", true) (drop the ternary on line 110); keep the explicit setHidden("view-loading", false) only in init()/runEntryFlow()/retry paths while waiting.
```

```
C2-002 | major | owner: B4 | found by: C2
Where: counter.js, updateLiveTimers() line 842 (reads `data-requested-at` from the wrong element); producer buildTableCard() lines 609–617 (attribute set on `.waiter-call`, line 611)
Problem: once an active waiter call exists, the counter's waiter "waiting" timer is recomputed from a missing attribute and shows an epoch-sized elapsed time.
Quoted code:
  609:   const waiterEl = createEl("div", {
  610:     className: "waiter-call",
  611:     attrs: { "data-requested-at": waiter.requestedAt, "data-waiter-type": waiter.type, role: "group", … },
  …
  840:     const waiterWhen = card.querySelector(".waiter-when");
  841:     if (waiterWhen) {
  842:       const requestedAt = Number(card.getAttribute("data-requested-at"));
  843:       const waitText = Number.isFinite(requestedAt) ? formatElapsed(now - requestedAt) : "0:00";
  844:       if (waiterWhen.textContent !== waitText) waiterWhen.textContent = waitText;
The `.table-card` itself (attrs at 554–562: data-table-id, data-status, data-stored-status, aria-label) has no `data-requested-at`; the attribute lives on its child `.waiter-call`. getAttribute on the card → null → Number(null) = 0 → Number.isFinite(0) true → formatElapsed(getServerNow() − 0) → an epoch-scale value (~491,000 hours, i.e. "491000:00:00"-style; hours since 1970-01-01).
Reproduce (traced, not run in a browser): 1) guest sends a waiter call; 2) buildTableCard renders `.waiter-call[data-requested-at=<ms>]` with a correct `.waiter-when` (614); 3) within ≤1 s the interval onTick → updateLiveTimers → line 842 → the chip is overwritten every second with the epoch elapsed time. `formatElapsed` (utils.js:45–57) formats totalSeconds ≥ 3600 as "H:MM:SS", so the display is wrong, not "0:00".
Expected: chip shows elapsed since `waiter.requestedAt` (e.g. "0:12"). Actual: elapsed since timestamp 0.
Spec: Part A §17 (live timers update waiter elapsed every second); contract §9.3 (`.waiter-when` elapsed). This also breaks the §9.1 rule "timers include numeric time" honestly.
Status: open
Fix hint: read the attribute from the waiter element (`const waiterEl = card.querySelector(".waiter-call"); const requestedAt = waiterEl ? Number(waiterEl.getAttribute("data-requested-at")) : NaN;` and also require `requestedAt > 0`); alternatively also put `data-requested-at` on the card attrs in buildTableCard.
```

```
C2-003 | major | owner: B4 | found by: C2
Where: counter.html lines 13–18 (inline guard script inside <head>) vs line 22 (`#file-warning` div inside <body>)
Problem: the counter page's file:// guard runs before the warning element exists, so the "start a small web server" hint is never shown when counter.html is opened by double-clicking it from disk.
Quoted code:
  13:   <script>
  14:     if (location.protocol === "file:") {
  15:       var warning = document.getElementById("file-warning");
  16:       if (warning) { warning.hidden = false; }
  17:     }
  18:   </script>
  … </head><body> …
  22:   <div id="file-warning" class="file-warning" hidden role="alert">
Compare index.html: div at line 15, guard script at lines 19–24 placed after it → works.
Reproduce: traced by document order — the parser executes the <head> script before parsing <body>; getElementById returns null; the `if (warning)` branch is skipped; nothing re-runs the check on DOMContentLoaded. (Not run in a browser.) Same guard in index.html is correctly ordered.
Expected: opening counter.html via file:// reveals #file-warning with the `python -m http.server 8000` hint, exactly like index.html. Actual: it stays hidden (modules then fail to load silently).
Spec: Part A §6.1 ("Each HTML page has a small non-module script near the top that detects location.protocol === 'file:' and shows how to start a server"); contract §9.3 ("#file-warning identical pattern").
Status: open
Fix hint: move the inline script to the end of <body> (after the div) as index.html does, or run it on DOMContentLoaded.
```

No critical findings (no data loss, duplicate order, takeover, security hole or demo blocker found in C2's scope).

---

## 11. Minor notes (owner in brackets)

- **M-01 [B3]** `#picker-message` (index.html:44) never written by customer.js; optional per contract, harmless.
- **M-02 [B4]** `#cancel-order-error` (counter.html:202, `role="alert" aria-live="assertive"`) is never populated; cancel failures go only to `#live-region` (counter.js:1250–1251). Either wire it or remove.
- **M-03 [B3, record]** customer.js uses `sessionStorage` for a non-authoritative UI hint `tabletap:ui:lastSeating` (135–156) — allowed by the lead's brief; strictly it is a storage API outside sync.js. Document it as a UI hint in README/viva.
- **M-04 [B2/B3]** Module headers slightly over the 3–6 line budget: sync.js 1–7 (7 lines), customer.js 1–9 (9 lines). Content is accurate.
- **M-05 [all]** 101 named inline callbacks (customer 44, sync 29, counter 28) have descriptive names but no individual comment (see §7.2). Declared functions are 298/298 commented.
- **M-06 [B2]** sync.js:1140 and 1148 contain nested ternaries inside the Firebase snapshot helper (`… ? (snapshot.exists() ? … : null) : null`) — Part A §6 asks for no nested ternaries. Rewrite as an `if` statement.
- **M-07 [B5]** 18 CSS custom properties defined but never referenced through `var()`: `--bg-soft, --accent-2, --accent-soft, --espresso, --danger, --danger-2, --danger-text, --warn, --info, --sp-1 … --sp-8, --shadow-raised-hover`. Harmless leftovers.
- **M-08 [B3]** customer.js:1550 and 1557 use `scrollIntoView({behavior:"smooth"})`; CSS `scroll-behavior` overrides don't affect explicit options, so this bypasses `prefers-reduced-motion` (styles.css:1604). Use `matchMedia('(prefers-reduced-motion: reduce)')` to choose `"auto"`.
- **M-09 [B5/B3]** JS-emitted classes without a CSS rule: `order-card-status` (customer.js:1337; listed in contract §9.1 vocabulary), `line-name` (customer.js:1374; unstyled wrapper, children styled). No visual break observed by reading CSS; add a trivial rule or drop the hook names.
- **M-10 [B5]** Dead CSS classes (8): `.stack`, `.spacer`, `.stepper` (only as `.menu-card-actions .stepper`), `.order-card-actions`, `.order-card-meta`, `.dialog-title-row`, `.table-hold`, `.ticket-line-main`. See §8.5 for lines.
- **M-11 [B3]** Contract §9.2 says menu cards show a `.menu-stepper` reflecting the item's total qty across lines; customer.js:767–781 renders the card stepper only for items **without** modifier groups. Items with modifiers always show "+ Add" (which opens the item sheet, where quantity is chosen). Deliberate UX choice perhaps — record as a contract deviation; customers cannot decrement a modifier item from the card.
- **M-12 [B3]** Contract §9.2 gives two fixed `#btn-begin-order` labels; customer.js:949–951 adds a third state for an unresolved frozen pending ("Order not confirmed yet — Review" / "Review & Retry"). Reasonable extension not written in contract; note for C1.

---

## 12. What was not checked / limits of this review

- No browser execution, no Playwright run, no live network, no Firebase project, no RTDB rules execution. The one executed UI check is the Node stub for `showView` (C2-001); C2-002 and C2-003 are code-trace findings with quoted lines.
- Business/race semantics of sync.js (locks, runTransaction re-reads, single-flight, timeouts, cooldown, expiry, D1–D7 flows) were read only at surface level (exports, result envelopes, single-flight code shape) and left to C1/T1/T2/H1–H3.
- `database.rules.json` logic was only JSON-parsed and top-level-key inspected, not semantically reviewed (T2/H2 lane).
- HTML validation was structural (regex tag balance/duplicate attributes/id-ref), not the W3C validator.
- `README.md` and `tests/`, `contract_notes_architect.md`, `gate0-plan.md`, `phase-state.md` were not reviewed (not product code).
- No product file was modified; only this report was written (`reports/C2-code.md`). Temp helper scripts live in `%TEMP%\c2-*.cjs` only.
