# TableTap — README, setup, demo script and viva guide

**TableTap** is a mobile-first NFC table reservation and food-ordering web prototype for a café or restaurant: a customer taps a table tag (or opens its URL), orders from a live menu, and staff move the same order through a kitchen counter page without refreshing.

It is plain HTML, CSS and vanilla JavaScript ES modules. There is no framework, bundler or build step, and no npm packages are needed to run the app.

## 1. What it does

The nine-step journey (from the v5 spec, §2.1) is what the delivered code implements:

1. A customer sits at a table and taps its NFC tag, which opens a URL such as `https://example.com/?table=4`. Without a tag they can type the URL or pick a table on screen.
2. The app validates the table number (whole number 1–12) and reads the table's stored state.
3. If the table is `free` (or missing), it is reserved for this customer and a new visit, called a **seating**, is created. If this same customer already holds a valid seating at this table, the app resumes it instead of locking them out.
4. The customer browses categories, searches the menu, opens an item sheet for size/milk/spice choices, note and quantity, and adds items to a cart that survives refresh.
5. They press **Begin Order**, review the lines, optionally add a kitchen note, and press **Confirm & Send to Kitchen**. The order is saved once even with double taps, refresh, lost connection or retries (the design for this is in `sync.js`; offline Cloud retry is not verified here).
6. The counter and the kitchen display receive the order live; the cook moves it **Pending → Preparing → Ready** on the kitchen display, and counter staff mark it **Served** when it leaves the pass.
7. The customer's page updates live and shows a visible **Ready** banner when the order is ready.
8. The customer can place more orders in the same seating with **+ Order More**.
9. When the customer leaves, staff press **Clear Table**. Unfinished orders are handled explicitly (**Cancel unfinished** by default, or **Mark as served**); the seating closes, the table becomes `free`, the customer sees **Thank You: Session Closed**, and a refresh does not silently re-reserve.

**Three pages, one data layer**

| Page | URL (local) | Who uses it |
|---|---|---|
| Customer page (`index.html` + `customer.js`) | `http://localhost:8000/?table=4` | Guest: table picker, menu, cart, review sheet, live order tracker, waiter call, session-closed view. |
| Counter page (`counter.html` + `counter.js`) | `http://localhost:8000/counter.html` | Staff: sign-in, KPIs, table cards, three-column kitchen board, history/CSV export, waiter alerts, Clear Table dialog, NFC URL helper. |
| Kitchen display (`kitchen.html` + `kitchen.js`) | `http://localhost:8000/kitchen.html` | Cook: unlock with the same staff sign-in, large live tickets in New / Preparing / Ready columns, Start Preparing / Mark Ready buttons, timers, new-order chime toggle, and a "To prepare now" list that adds up dishes across tables. No money, table clearing or history on this screen. Open it from the counter's **Kitchen display** button or directly by URL. |

**Two modes — know which one you are demoing**

- **Local Mode (the default as delivered).** Data lives in this browser's `localStorage` only. Both pages work on one device and one browser profile, and two tabs stay in sync through `BroadcastChannel` plus a Web Lock. It needs no account, no internet connection for its own logic, and no Firebase. `COUNTER_PIN` is an optional convenience for the counter page and is **not security**. `?as=guest2` gives the same browser a second customer identity for testing "Table in use". Local Mode cannot sync to another device, another browser or another browser profile.
- **Cloud Mode (implemented, not live-tested here).** When the Firebase web settings in `config.js` are filled in, `sync.js` dynamically loads the pinned Firebase 11.10.0 modular SDK and uses **Firebase Realtime Database** with the rules in `database.rules.json`. Customers sign in **anonymously** (no sign-up screen); staff sign in with **email/password** on the counter, and only accounts listed at `/staff/{uid}: true` are accepted. The counter uses a separate named Firebase app, `tabletap-counter`, so staff sign-in does not replace the customer identity when both pages are open in the same browser. Cloud Mode has never been run against a real Firebase project in this environment — see §6 and §10.

## 2. File map

Product files (the static site):

| File | Role |
|---|---|
| `index.html` | Customer page skeleton: file:// guard, picker, in-use, closed and error views, session view, item sheet, review sheet; loads `customer.js` as a module. |
| `counter.html` | Counter page shell: file:// guard, staff login view, KPIs, tables grid, kitchen board columns, history, and dialogs for orders, Clear Table, cancel and NFC URLs; loads `counter.js`. Its topbar also links to the kitchen display. |
| `kitchen.html` | Kitchen display shell: file:// guard, unlock view, error view, summary counts, prep list, three ticket columns (New, Preparing, Ready) and their narrow-screen tabs; loads `kitchen.js`. |
| `styles.css` | Shared dark "liquid glass" design system: colours, spacing, component styles, responsive layout, focus and reduced-motion rules. No app logic. |
| `config.js` | Data only: exports `CONFIG` (brand, currency, table count, timing, tax, Local counter PIN, Firebase web settings). Imports nothing. |
| `menu-data.js` | Data and lookups: 4 categories, 18 items, 3 modifier groups, `getMenuItemById`, `getModifierGroup`, `getDefaultModifiers`. Imports nothing. |
| `utils.js` | Shared helpers with no storage or network access: money formatting, table-ID parsing, text helpers, `priceLine`, `calculateTotals`, `deriveTableStatus`, expiry checks, `verifyOrderTotals`, `buildCsv` with `csvCell`, and safe DOM helpers `createEl` / `clearEl`. |
| `sync.js` | The sync layer: the only module that touches `localStorage`, Web Locks, `BroadcastChannel`, Firebase Auth and Firebase Database. Exports `initSync`, `getSyncMode`, `getCurrentIdentity`, `createOrderKey`, `allocateOrderNumber`, `reserveTable`, `touchTable`, `submitOrder`, `setOrderStatus`, `requestWaiter`, `acknowledgeWaiter`, `beginClearTable`, `finishClearTable`, `watchTables`, `watchOrders`, `watchConnection`, `loginStaff`, `logoutStaff`, `verifyStaff`, `getServerNow`, `getOrder`, `resetLocalData`, and the `saveCart` / `loadCart` / `clearCart` / `savePendingSubmission` / `loadPendingSubmission` / `clearPendingSubmission` helpers. Never touches the DOM. |
| `customer.js` | Customer behaviour: entry/resume/closed logic, menu rendering, item sheet, cart, review sheet, exactly-once submission with verify-and-retry, live tracker, Ready banner/chime toggle, waiter buttons. |
| `counter.js` | Counter behaviour: staff sign-in/logout, live KPIs and table cards, kitchen tickets with timers, verified-total flags, history and CSV export, Clear Table and cancel dialogs, waiter acknowledge, NFC URL dialog. |
| `kitchen.js` | Kitchen display behaviour: same staff sign-in/logout through `sync.js` (the counter role), live tickets with timers, Start Preparing and Mark Ready only, aggregated "To prepare now" list, optional chime for new orders. Imports `config.js`, `menu-data.js` (for default modifier options), `utils.js` and `sync.js`; never touches storage or Firebase itself. |
| `vercel.json` | Vercel static-site config: `cleanUrls: true` and two security headers on every path. |
| `database.rules.json` | Realtime Database Security Rules: deny by default, with explicit shapes and permissions for `/tables`, `/orders`, `/meta/orderCounter` and `/staff`. Also declares `.indexOn: ["sessionId"]` on `/orders`. |
| `README.md` | This guide. |

Non-product documents and tooling (not part of the app; neither page loads them):

| Path | Role |
|---|---|
| `contract.md` | Gate 1 interface contract: exports, signatures, result codes, data shapes, DOM ids and CSS vocabulary. Per the architect notes it was authored by the lead while the Architect role was stalled, so it is the frozen interface rather than an independent Architect draft. |
| `gate0-plan.md` | Orchestrator's Gate 0 plan: §24 restatement, roster, gates and initial risks. Records human `proceed` as pending. |
| `phase-state.md` | Orchestrator's gate tracker snapshot from early in the build; it is historical and does not reflect the final files or test results. This README is the current guide. |
| `contract_notes_architect.md` | Architect review notes on the lead-authored contract: spec tensions, corrections (N1–N8) and missing items (M1–M6), written before the final files existed. |
| `tests/serve.mjs` | Tiny dependency-free static file server, exported `startServer(port, root)` and CLI `node tests/serve.mjs 8000`. Tooling only. |
| `tests/e2e-smoke.mjs` | Lead's Local Mode end-to-end smoke test in headless Chrome (Playwright). Tooling only. |
| `tests/kitchen.test.mjs` | Kitchen display smoke test in headless Chrome: live tickets, status buttons, customer sync, prep totals, timers, tabs, counter link. Tooling only. |
| `reports/` | Directory for tester/hunter reports written separately; at the time of writing it contains only a stub index. Not product code. |

## 3. Running locally

All commands are run from the project folder. In PowerShell on this machine:

```powershell
cd "C:\Users\alish\Downloads\New folder\tabletap"
python -m http.server 8000
```

If `python` is not installed, use the bundled zero-dependency Node test server instead. It was the server used for the recorded smoke runs and gives a clean console:

```powershell
node tests/serve.mjs 8000
```

Then open, in the **same browser profile**:

- Customer: `http://localhost:8000/?table=4`
- Counter: `http://localhost:8000/counter.html` — under Local Mode with the shipped `COUNTER_PIN: ""` just press **Enter Counter**, no email or PIN needed.
- Kitchen display: `http://localhost:8000/kitchen.html` — on the same browser profile with `COUNTER_PIN: ""` press **Enter Kitchen**, or use the counter's **Kitchen display** button. It shares the counter's staff flag in Local Mode.
- A second customer on the same table: `http://localhost:8000/?table=4&as=guest2` — shows "Table 4 is currently in use". (Any short suffix matching `[A-Za-z0-9_-]{1,24}` acts as a separate Local guest; it is ignored in Cloud Mode.)
- Missing or invalid `?table=` (for example no query, `?table=99`, `?table=abc`, `?table=-1`, `?table=4.5`) shows the **"Which table are you at?"** picker; choosing a table navigates to `?table=N`.

**Do not double-click the HTML files.** Browsers block ES modules on `file://`. Each HTML page has a tiny non-module script that detects `location.protocol === "file:"` and reveals this banner: *"Open this page through a small web server, not by double-clicking the file."* Over HTTP/HTTPS the banner stays hidden. The banner's presence is verified by reading the files; the automated smoke run does not exercise `file://` (T23).

**Fresh state for rehearsals.** Local Mode is per browser profile. A fresh profile (or clearing this site's storage) starts with empty tables/orders and an order counter whose first number is **TT-1001**. After rehearsal orders, numbering continues (TT-1003, TT-1004, …), which is normal. If the saved Local JSON is corrupt, the customer page shows "Try again" (reset Local data) instead of a blank screen.

The app fetches Google Fonts from Google's CDN via `<link>` tags and declares system fallbacks; everything else it needs is in this folder. There is no install step and no build command.

## 4. Data flow

```text
   CUSTOMER TAB (index.html)                     COUNTER TAB (counter.html)
        │                                              │
        ▼                                              ▼
   customer.js  ── UI events, cart, ──┐       ┌── counter.js ── staff clicks
        │       pending submission      │       │        │
        └───────────────┬───────────────┘       └────────┬───────────────┘
                        ▼                                ▼
                    ┌─────────────────────────────────────────┐
                    │                sync.js                  │
                    │  only module touching localStorage,     │
                    │  Web Locks, BroadcastChannel, Firebase  │
                    └─────────────────────────────────────────┘
                                        │
          ┌─────────────────────────────┴─────────────────────────────┐
          ▼ Local Mode (default: any FIREBASE value is "REPLACE_ME")  ▼ Cloud Mode (all 5 values filled)
   localStorage key "tabletap:v1:db"                    Firebase Realtime Database (SDK 11.10.0, dynamic import)
   one JSON document: tables, orders, meta             default app: anonymous customer auth
   every change = read–modify–write inside             counter app named "tabletap-counter": email/password staff
   navigator.locks "tabletap-db" (promise-chain         /tables /orders /meta /staff protected by database.rules.json
   fallback); then BroadcastChannel "tabletap-db"      .info/connected, .info/serverTimeOffset;
   notifies other tabs (storage event as fallback)     writes wrapped in an 8 s TIMEOUT
                                │
                                ▼  watchTables / watchOrders / watchConnection deliver snapshots
                   both pages re-render from the same snapshots
```

- `customer.js` and `counter.js` call `sync.js` functions; they never write to `localStorage` or Firebase themselves. The UI asks `getSyncMode()` only to show the mode/connection badge and the right sign-in form.
- `sync.js` never touches the DOM; it emits data to watchers. It never falls back from Cloud to Local at runtime: if Cloud start-up fails, the pages show an error with "Try again".
- Identity rule: `sessionId` is *who the browser is* (Firebase `uid` in Cloud, a random persistent `s_…` string in Local); `seatingId` is *which visit to which table* (new on every fresh reservation). An order stores both.
- Honest footnote: the one storage use outside `sync.js` is a UI-only hint in `customer.js`, `sessionStorage` key `tabletap:ui:lastSeating` (the last table/seating pair, used to distinguish a stale cart from a resumed visit). It is not identity, cart, order or Firebase data, and is never the source of truth.

## 5. Deploying to Vercel (static site)

The repository is <https://github.com/alishayan0321/tabletap> (public, branch `master`). No deployment to Vercel was performed or verified while writing this README; these are the steps for Ali to do it.

1. Commit and push the product files to GitHub (from the project folder):
   ```powershell
   git push origin master
   ```
2. In the Vercel dashboard choose **Add New → Project → Import Git Repository** and pick `alishayan0321/tabletap`.
3. Framework preset: **Other**. Build command: **none** (leave empty / override off). Output directory: **`.`** (repo root). It is a pure static site. (If Vercel asks about a root directory, use `./`.)
4. Deploy. `vercel.json` in the repo root applies automatically: `cleanUrls: true` (pages served without `.html`, so the deployed counter is normally `/counter`; the `.html` form typically redirects) and these headers on `/(.*)`: `X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`. The app still deploys if you ignore `vercel.json`, but you lose clean URLs and those headers.
5. A custom domain is optional (Vercel project → Settings → Domains, plus the DNS record Vercel shows). HTTPS is provided automatically.

**How NFC URLs follow the deployment.** There is no hard-coded domain. The counter's NFC URLs panel builds each link in `counter.js` as `window.location.origin + "/?table=" + number` for tables 1–12. On `http://localhost:8000` it produces `http://localhost:8000/?table=1` … `?table=12`; on `https://tabletap.vercel.app` (or your custom domain) it produces `https://tabletap.vercel.app/?table=4` and so on. If you change domain, re-check the URLs before writing tags. Remember to configure Cloud Mode (§6) for a multi-device live demo; with Local Mode on the deployed URL, a phone and a laptop each see only their own browser's data.

## 6. Firebase Cloud Mode setup (only when Ali decides to enable it)

Cloud Mode is fully implemented in `sync.js`, `customer.js` and `counter.js`, but it has **not been verified against a live Firebase project** here. There was no Firebase project, no emulator and no Firebase CLI in this environment. `database.rules.json` was checked as valid JSON and manually traced only; the cases below are expectations from that trace, not executed tests. Follow these steps when you want real multi-device behaviour:

1. **Create a Firebase project** in the Firebase console (Google account required; free Spark plan is enough for a demo).
2. **Create a Realtime Database** (not Cloud Firestore): Build → Realtime Database → Create Database → choose a region close to you (for Karachi, for example `asia-southeast1`) → start in locked mode if offered. Wait for provisioning.
3. **Publish the rules.** In Realtime Database → Rules tab, replace the editor contents with the full contents of `database.rules.json` (it begins with `{"rules": {` and ends with closing braces) and press **Publish**. The rules are **deny-by-default**: root `.read` and `.write` are `false`, and only the specific shapes/actors described in §6b are opened. Clients can never write `/staff`, so staff membership is managed by you in the console.
4. **Enable two sign-in methods.** Authentication → Sign-in method → enable **Anonymous** and **Email/Password**. Anonymous gives each customer browser a Firebase `uid` for ownership without a sign-up screen; email/password is for staff on the counter only.
5. **Create one staff user.** Authentication → Users → Add user, enter a staff email and password. Copy that user's **UID**.
6. **Mark the user as staff in the database.** Realtime Database → Data → add `/staff/{uid}: true` (a boolean `true` under `staff`, keyed by the exact UID). Without this entry the counter login is refused with "This account is not staff." Any extra staff users need their own UID entry.
7. **Fill `CONFIG.FIREBASE` in `config.js`** with the web-app settings from Project settings → Your apps → Web app (create a web app if needed): `apiKey`, `authDomain`, `databaseURL`, `projectId`, `appId`. The `databaseURL` is shown at the top of the Realtime Database page (for example `https://<project>-default-rtdb.asia-southeast1.firebasedatabase.app`); copy the exact value. These web settings are **project identifiers, not secrets** — security comes from Auth plus the rules. Never put a service-account private key or admin credentials in front-end files. If **any** of the five values is still `"REPLACE_ME"`, both pages stay in Local Mode and Firebase code is never loaded; fill all five (and commit/push or edit locally then reload) to select Cloud Mode. To return to Local Mode, restore any one value to `"REPLACE_ME"`.
8. **Test in two different browsers or devices** (for example phone + laptop). In Cloud Mode the customer page signs in anonymously on the default app; the counter signs staff in through a named secondary app **`tabletap-counter`** (`initializeApp(CONFIG.FIREBASE, "tabletap-counter")`). Do not remove that name: one browser tab logging staff in on the default app would replace the customer's anonymous identity. If deployed on Vercel, also add the Vercel domain under Authentication → Settings → Authorized domains (typical Firebase requirement for browser sign-in; not tested here).

**Cloud Mode internals at a glance.** SDK version pinned to `11.10.0` and imported dynamically from `www.gstatic.com/firebasejs/11.10.0/` only inside `sync.js`. Connection status comes from `.info/connected`; clock correction from `.info/serverTimeOffset`. Table reservation and the order-number counter use `runTransaction` (reservation returns `undefined` to abort when the table is held; the counter returns `current + 1`, treating a null first callback as absent → 1001). New orders are written as one atomic multi-path `update()` with `serverTimestamp()` for timestamps; inside transactions plain integers from `getServerNow()` are used. Writes are wrapped in `WRITE_TIMEOUT_MS` (8000 ms) and report `TIMEOUT` ("not confirmed", not "failed"). Before creating an order the client reads the table and the order key; after any failure it checks whether the order exists before reporting a refusal. `.info` data and RTDB paths carry no application secrets.

### 6a. T17/T18 Rules Playground cases (expected results from manual trace — NOT executed)

These are the cases to enter in the Firebase console Rules Playground (Realtime Database → Rules → Simulator) once a project exists. Use a signed-in customer UID `A`, a second customer UID `B`, and a staff UID `S` listed at `/staff/S: true`. "Allow"/"deny" below is what the rule text is written to produce by hand; none of these rows is a recorded simulator result in this environment.

| # | Actor / simulated request | Expected | Why (as traced in `database.rules.json`) |
|---|---|---|---|
| 1 | Signed out: read `/tables/t4` (or anything under root) | Deny | Root `.read: false`; `/tables` read needs `auth != null`. |
| 2 | Customer A: create `/tables/t5` with a complete reserved record (status `reserved`, own `sessionId`, non-empty `seatingId`, integer `reservedAt`/`lastActivityAt` within ±60 s of `now`, no waiter) on a free/missing table | Allow | `/tables/$tableId` customer write branch accepts a new own reservation with valid `t1`–`t12` id and child `.validate` shapes. |
| 3 | Customer A: update `/orders/{orderKey}/status` to `preparing` on an existing order | Deny | `/orders/$orderKey` customer write requires `!data.exists()`; the `status` child write requires `/staff/{auth.uid} === true`. Customers can only create a new `pending` order, never change status. |
| 4 | Customer A: read `/orders/{orderOfCustomerB}` directly; or query `/orders` ordered by `sessionId` equal to B's uid | Deny | `/orders/$orderKey` read allows staff, the order's own `sessionId === auth.uid`, or a non-existent key (for the exactly-once probe). `/orders` read only permits non-staff when it is exactly the `orderByChild === "sessionId"` and `equalTo === auth.uid` query. |
| 5 | Customer A: write `/tables/t4` with `status: "free"` or `"clearing"` (trying to clear or change the table) | Deny | The only customer reservation branch requires `newData.status === "reserved"`, own `sessionId`, no waiter and a currently free/missing table; the other branch requires staff. |
| 6 | Staff S: update `/orders/{orderKey}/status` through `pending → preparing`, then `preparing → ready`, then `ready → served` (with the staff-written `updatedAt`/`servedAt` fields) | Allow | Staff branch on `status` accepts those transitions and `.validate` accepts the five status names; staff-sourced `updatedAt`, `servedAt`, `cancelledAt` have their own staff-only write rules. |

Useful extra traces for the same session: customer A updating only `lastActivityAt` on A's own live reserved table is allowed (and refused when idle > 3 h); customer A requesting a waiter call is allowed only on A's own live reserved table with no acknowledgement and 30 s since the previous `requestedAt`; any authenticated user incrementing `/meta/orderCounter` from 1001 to 1002 is allowed, jumping to 1003 is denied; writes to `/staff` are always denied. T16–T19 are otherwise **NOT RUN** here.

### 6b. What the rules protect (and what they do not)

- **Protected:** signed-out reads/writes; customer B reading or writing A's order; customers changing status, cancelling, editing/deleting an existing order, clearing/altering tables or writing `/staff`; order creation on another customer's seating, on a `clearing`/expired seating, or overwriting an existing order key; arbitrary shapes/field values grow beyond the `.validate` rules; `/meta/orderCounter` can only grow by exactly one per write (first value 1001). Staff membership itself is read-only to all clients.
- **Not protected:** menu prices. The rules check that money fields are non-negative integers; they do not recompute prices from `menu-data.js`. A modified client could send an altered total, and the counter would then detect and flag it and use its own verified total (see §10 and §9). Rules also do not stop an anonymous user from making many identities and reserving many tables or burning order numbers; there is no backend rate limiter.
- The rules repeat the idle limit as the literal `10800000` ms (3 h) and the waiter cooldown as `30000` ms (30 s). `CONFIG.SEATING_IDLE_HOURS` and `CONFIG.WAITER_CALL_COOLDOWN_SECONDS` must be kept in step with those literals if changed.

## 7. Writing the NFC tags

The tags being used are **NTAG215** stickers (ordered by Ali). At the time of writing they had **not yet arrived**, so no tag was written and the real-tag test **T22 is pending human testing**. Nothing below has been exercised on real hardware.

For each table `N` (1–12), once the site is deployed and its final domain is known:

1. Open the counter page → **NFC URLs** → read or **Copy** the URL for Table N (or **Copy All** for all 12, one per line). Each URL is `https://<deployed-domain>/?table=N`. On localhost the helper shows `http://localhost:8000/?table=N`, which is only useful on that same browser — always write tags with the deployed HTTPS URL.
2. On the phone with NFC Tools (or another NDEF writer): **Write → Add a record → URL** → paste the URL → **Write** → tap the NTAG215.
3. Label the tag with its table number and test by tapping with a phone that is NOT the demo laptop.
4. **Never lock (password-protect) tags while testing.** Locked tags cannot be rewritten if the domain or URL scheme changes. Only lock once the final URL is certain.

A real cross-device demo needs the site deployed on HTTPS, a phone with NFC and Cloud Mode configured with a live Firebase project, so the phone's anonymous customer and the laptop counter share one database. Until then, the honest fallback is typing or pasting the URL, or using the counter's **NFC URLs** panel: individual **Copy** buttons, **Copy All**, **Open Test Customer Tab** (opens Table 1's customer page in a new tab), or simply typing `http://localhost:8000/?table=4` in a customer tab.

## 8. Three-minute demo script (with Wi-Fi-failure fallback)

Rehearse with **Local Mode on one laptop**, a fresh browser profile and two tabs in that profile, mirrored to the projector. This path is covered by the lead's recorded gateway smoke (§11). You do not need to pre-add any orders or seed any data.

**Before the clock starts:** start the server (`node tests/serve.mjs 8000` or `python -m http.server 8000`), open the counter tab at `http://localhost:8000/counter.html`, click **Enter Counter** once (the shipped PIN is empty), and leave it on the counter. Open the customer tab at `http://localhost:8000/?table=4`. Optionally turn sound on in both tabs by clicking the customer's **Sound Off** and counter's **Sound: Off** buttons (sound audibility was not verified by ear; never depend on it).

| Time | Where | Exact clicks / keys | What the examiner sees |
|---|---|---|---|
| 0:00–0:25 | Customer tab | Open `http://localhost:8000/?table=4`. The session view opens for Table 4 and the cart bar reads "Select at least 1 item to begin". Tap the **Flat White** card title. In the item sheet choose **Large** (adds Rs. 120), press quantity **+** once so quantity is 2; the live price shows **Rs. 1,140** ((450 + 120) × 2). Optionally type an item note such as "Less sugar please". Press **Add to Order**. | Header "Table 4"; menu has 18 items and category pills; cart bar shows **2 items** and **Rs. 1,140**; the button becomes `Begin Order • Rs. 1,140`. |
| 0:25–0:50 | Customer tab | Press **Begin Order**. In the review sheet check the line (Large, quantity 2), subtotal Rs. 1,140, tax Rs. 0, total **Rs. 1,140**. Type the kitchen note `Bring drinks first`. Press **Confirm & Send to Kitchen**. | Review sheet closes, cart empties and locks again, and the tracker shows order **TT-1001** as Pending. Because the counter tab is already open and listening, TT-1001 appears there live in the **New** column with a verified total of **Rs. 1,140** and the KPIs update (Open Orders 1, Free Tables 11). |
| 0:50–1:15 | Counter tab | On the TT-1001 ticket press **Start Preparing**. When it moves to the Preparing column, press **Mark Ready**. When it moves to the Ready column, press **Mark Served**. | Customer tracker follows live: Preparing, then Ready with the banner "Your order is ready! Please collect it from the counter." and a Ready header badge, then Served. Counter history lists served **TT-1001**; the Ready column empties. |
| 1:15–1:45 | Customer tab | Press **+ Order More** (it scrolls to the menu). On the **Double Espresso** card press its **+** (Add) button — Rs. 320. Cart shows Rs. 320. Press `Begin Order • Rs. 320`, then in the review sheet press **Confirm & Send to Kitchen**. | Tracker now shows **both** TT-1001 (Served) and the new **TT-1002** (Pending). The counter's New column shows TT-1002 while TT-1001 stays in history. |
| 1:45–2:20 | Counter tab | On Table 4's card press **Clear Table**. The dialog "Clear Table 4" lists unfinished **TT-1002**; leave the default **Cancel unfinished** selected. Press the dialog's **Clear Table** button. (Choosing "Mark as served" is the other explicit option.) | Table 4's card becomes **Free**. History shows TT-1002 as **Cancelled**. Customer tab switches to **"Thank You: Session Closed"** with a **Start New Order** button. |
| 2:20–2:45 | Customer tab | Press **F5 / refresh**. The closed screen stays; the table does not silently reserve itself again. Then press **Start New Order**. | Still "Thank You: Session Closed" after refresh (the saved table state is `free`, not re-reserved). After the explicit click, the app reserves Table 4 for a new visit and the menu returns. |
| 2:45–3:00 | Either tab | Wrap up: open menu categories/search, or the counter's **NFC URLs** dialog to show one URL per table. | A clean run has no page or console errors (checked by the recorded smoke for the Local flow). |

Notes for the demo: a fresh Local database begins at TT-1001; if you rehearsed first and did not clear site data, numbers continue from where they stopped (say "the counter simply carries on"). On a narrow counter window only one kitchen column shows at a time — use the **New / Preparing / Ready** tabs above the board. The counter ticket shows the recomputed **verified** total, marked as verified.

**Fallback if Wi-Fi fails.** Local Mode needs no network for its own logic. On the demo laptop, start the app from local files with `node tests/serve.mjs 8000` (or `python -m http.server 8000`) and use **two tabs of one browser profile** on that laptop, mirrored/projected. Both tabs share `localStorage` and the `BroadcastChannel`, so the whole script above still works: customer in one tab, counter in the other. Use `http://localhost:8000/?table=4&as=guest2` for the two-customer "Table in use" demo in the same profile. No seeded or pre-added orders are needed. A second copy of the folder served on another device or browser profile is only an isolated sandbox: its Local Mode data is separate and will NOT sync with the first laptop. A truly phone-plus-laptop live demo requires the deployed site plus Cloud Mode. Internet loss only affects Google Fonts (falls back to system fonts), and in Cloud Mode it disables sync; Local Mode itself is unaffected. Keep the laptop charged and do not rely on opening the deployed URL offline.

## 9. Viva guide — questions and short answers

| # | Question | Short answer |
|---|---|---|
| 1 | Why two IDs (`sessionId` and `seatingId`)? | `sessionId` identifies *who the browser is*: it survives refreshes and new tabs (Firebase anonymous `uid` in Cloud, a random persistent `s_…` string in Local). `seatingId` identifies *one visit to one table* and is fresh on every reservation. The same customer gets a new seating on their next visit. Orders store both; the tracker and the bill filter by both, so an old visit's order or cart is never confused with the current one. Never use `sessionId` alone to decide an old order or cart belongs to this visit. |
| 2 | What stops duplicate orders? | The `orderKey` (opaque random `ok_…`) is created once when the review sheet opens, saved in the pending submission, and reused on every retry; the payload is frozen so retries resend identical data. `pendingOrderAttempts` (single-flight) joins parallel calls for the same key. The backend makes create idempotent: Local checks under the lock whether that order key already exists and returns the existing order; Cloud rules allow creating the key only when `!data.exists()`, and Cloud `submitOrder` returns the existing order if the key is found. On success the cart and pending are cleared, so the next order gets a new key. Double order numbers are impossible because `/meta/orderCounter` increments by one in a transaction/local lock; gaps are acceptable. |
| 3 | What is a transaction? | An atomic read–compare–write on the server: Firebase `runTransaction` runs the update function with the current value and commits only if the value has not changed meanwhile, otherwise retrying. `reserveTable` uses one on `/tables/{id}` so two customers cannot both see `free` and both reserve; `allocateOrderNumber` uses one on `/meta/orderCounter` so two orders cannot get the same TT-number. A first callback can see `null` from a stale cache: reservation treats it as missing and returns a value; when the table is held the update returns `undefined` (abort). Local Mode gets the same effect with a Web Lock around read–modify–write. |
| 4 | Why derive table status instead of storing it? | Only `free`, `reserved` and `clearing` are stored; they express ownership and lifecycle. Display status (`pending`, `preparing`, `ready`, `reserved`, `clearing`, `free`) is computed by `deriveTableStatus(table, orders)` from the tables' and orders' snapshots. That avoids a second set of status fields getting out of date or racing with orders, and one source of truth stays correct. The derived status is never written back. Most urgent order wins: any pending → pending, else any preparing → preparing, else any ready → ready, else reserved. |
| 5 | What do the rules protect? | They deny by default. A signed-in customer can read tables and only their own orders (the indexed `sessionId` query, plus a nonexistent key for the exactly-once probe), reserve a free/missing table for themselves, touch their own live seating, request a waiter under cooldown, create a new `pending` order for their own live non-expired seating, and advance the order counter by one. They cannot read another's order, rewrite an existing order, change status, clear tables, edit prices, or write `/staff`; staff are `/staff/{uid}: true` and may read all, move order status along allowed transitions, clear tables and acknowledge waiter calls. Rules validate shapes/types too. They do NOT verify menu prices and cannot prevent anonymous spam. |
| 6 | What does Local Mode not do? | It does not sync across devices, browsers or profiles — only the one browser profile on that device, via `localStorage`. It provides no security: the PIN is a convenience, `COUNTER_PIN: ""` needs no PIN at all, and anyone with access to that browser or its developer tools can read or edit the data. It has no real server clock or server transactions, only same-browser Web Locks. Clearing browser data loses the customer identity and cart. `?as=guest2` exists only in Local Mode. |
| 7 | Why not use `innerHTML`? | User-controlled strings (notes, names, IDs, database/query values) inserted through `innerHTML` are parsed as HTML, so markup like `<img src=x onerror=…>` could execute scripts (XSS). The app builds every node with `document.createElement`/`createEl`, writes text with `textContent` or text nodes, and sets attributes with `setAttribute`. There is no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval` or `new Function` in the product files. A note containing HTML therefore displays as literal text. |
| 8 | What does single-flight `pendingOrderAttempts` prevent? | It is a `Map<orderKey, Promise>` inside `sync.js`. If `submitOrder` is called again for the same `orderKey` while an attempt is in flight (double tap, rapid Retry), it returns the same promise instead of starting a second write or allocating again. Each entry is removed in `finally` when the promise settles, so a later Retry after a timeout starts afresh safely. |
| 9 | Why is `orderId` allocated separately from `orderKey`? | `orderKey` is the technical, opaque unique key and the idempotency handle; it never changes for that attempt. `orderId` (like `TT-1001`) is the human-friendly number staff and guests read aloud. It comes from a sequential counter (`/meta/orderCounter`, starting at 1001) so duplicates are impossible; gaps are fine if a number is allocated but the order never saves. The number is allocated once and persisted in the pending submission, so retries reuse the same `TT-…`. |
| 10 | What happens on `TIMEOUT`, and why verify with `getOrder` first? | Cloud writes stop waiting after `WRITE_TIMEOUT_MS` (8 s) and return `TIMEOUT`, meaning "not confirmed", not "failed" — the write may still arrive later or already have committed. The customer sees "Not confirmed yet" with **Retry**, the cart stays frozen, and the app calls `getOrder(orderKey)`: if the order exists it treats it as success and clears the cart/pending; if confirmed absent it may unlock editing; if still unknown the pending stays locked so the same key is retried. Retrying with the same key is safe because creation is idempotent. After a refresh, `resumeFrozenPending` performs the same check before showing anything else. |
| 11 | Why is the counter's verified total used? | Prices come from the client, which could be modified. `verifyOrderTotals(order)` in `utils.js` recomputes every line from `menu-data.js`: real item base price, modifier price deltas from the menu (not from the order), quantity 1–20, `Math.round` tax from CONFIG. If stored subtotal/tax/total differ or a line is unknown, the counter shows a "Price mismatch" flag and displays/bills/exports the **verified** total — for tickets, table bills, history, KPIs and CSV. It detects and corrects the display; it does not reject the tampered order. Rules do not check menu prices. |
| 12 | What is a multi-path update, and why use it to create an order and touch the table? | It is one `update()` at the database root with several path keys, applied atomically: either all paths change or none. Creating an order sends `orders/{orderKey}` (full pending record with `serverTimestamp()` fields) together with `tables/{tableId}/lastActivityAt`. That records the order and the activity in one round trip and never leaves a half state on success; rules check the live table state for the whole write. Finishing a clear uses the same idea: all unfinished-order status changes plus replacing the table with `{status:"free"}`. Local Mode does its equivalent inside one locked mutation. |
| 13 | Why `navigator.locks` in Local Mode? | `localStorage` has no transactions: two tabs doing "read JSON → change → write JSON" can interleave and one overwrites the other's table or order. `navigator.locks.request("tabletap-db", …)` serialises every mutation in the browser so each read–modify–write is one critical section. If Web Locks is unavailable, `sync.js` falls back to an in-module promise chain. After saving, it posts on the `BroadcastChannel` `tabletap-db` (with the `storage` event as fallback) so other tabs reload and re-render. This only coordinates tabs in one browser. |
| 14 | Why anonymous auth for customers and a named second app for the counter? | Anonymous auth gives each customer browser a Firebase `uid` so ownership rules can use `auth.uid` without forcing a sign-up. Firebase Auth keeps one current user per app instance: if staff signed in on the default app in another tab, they would replace the customer's anonymous user. So the counter initialises a second named app, `tabletap-counter`, with its own Auth/Database handles; its email/password login never touches the customer app. Staff then verify `/staff/{uid} === true`; non-staff accounts are signed out again. |
| 15 | What is the Clear Table exception? | Normal staff-driven order moves are Pending → Preparing → Ready → Served (a pending ticket can also be cancelled). When clearing a table with unfinished orders, staff explicitly choose **Cancel unfinished** (default) or **Mark as served**; `finishClearTable` then directly sets every pending/preparing/ready order of that seating to `cancelled` (with `cancelledAt`) or `served` (with `servedAt`), and frees the table. The rules therefore allow staff to move any unfinished order to `cancelled` or `served`, a deliberate exception to the step-by-step path. The two-stage clear first stores `clearing` (refusing new orders), then re-reads orders in Cloud and writes the finalized orders plus `{status:"free"}` atomically. |
| 16 | Why is an expired seating refused but never auto-released? | A seating whose `lastActivityAt` is older than `SEATING_IDLE_HOURS` (3 h; rules literal 10800000 ms) is expired: sync returns `SEATING_EXPIRED` and rules refuse new orders, touches and waiter calls; the customer sees the timed-out banner and menus lock. But the table stays `reserved` until staff clear it, because a single client's timer is not a safe basis to declare a guest gone — they may still be seated or another request could be in flight. Only staff decide a visit ended. Similarly a **stale reservation** (reserved > 45 min with no order in that seating) is only flagged for staff as "Stale reservation — no order yet", never auto-released. |
| 17 | Why is a waiter call not a status? | A waiter call (`water`, `bill`, `napkins`, `help`) is a separate `waiter { type, requestedAt, acknowledgedAt }` object attached to the reserved table; it only notifies staff. It must coexist with whatever kitchen stage is happening, so it cannot be a table or order status. The derived table status still reflects order progress, while the counter shows the active waiter alert and staff **Acknowledge** by writing `acknowledgedAt`. The 30 s cooldown is enforced in sync and in rules. The customer header's **Call Staff** button only scrolls to the waiter buttons; it sends nothing itself. |
| 18 | Why is only `sync.js` allowed to touch storage and Firebase? | It is a single persistence boundary. UI modules call simple functions and watchers and never learn Local vs Cloud storage mechanics; locking, validation, idempotent retries and Firebase calls live in one reviewable file, and a bug cannot accidentally bypass the lock or rules. `config.js` only supplies settings; `utils.js` does money/logic. One small letter-of-the-rule exception exists: `customer.js` stores the last table/seating UI hint in `sessionStorage` (not a database, not identity/cart/orders, never trusted for ownership). |
| 19 | How does the app stop HTML injection? | All dynamic output goes through `createEl` or `textContent`: `createEl` uses `document.createElement`, sets text via `textContent`/`createTextNode`, and attributes via `setAttribute`; it never builds markup from strings. Notes, item names, IDs and database values are therefore inert text. A search of the product files finds no HTML-sink APIs. The smoke run does not include the T14 payload, so this is verified by reading the code rather than by a recorded exploit test. |
| 20 | How is CSV injection guarded? | `csvCell` in `utils.js` always wraps a cell in double quotes and doubles inner quotes. If the text starts with `=`, `+`, `-`, `@`, tab or carriage return it prefixes a single apostrophe, so Excel/Calc treats it as literal text rather than a formula. `buildCsv` sends every cell through `csvCell`, joins cells with commas and rows with CRLF. The counter's **Export CSV** uses `buildCsv`; history exports also carry verified amounts and a price-check column. Opening the export in a spreadsheet was not part of the recorded smoke (T20 not verified there). |
| 21 | What does `?as=guest2` change in Local vs Cloud Mode? | In Local Mode the suffix is read only there: identity lookup switches from `tabletap:v1:sessionId` to `tabletap:v1:sessionId:guest2`, creating a second random `sessionId` with its own cart and pending keys in the same browser. That lets one profile act as two customers (the second gets "Table 4 is currently in use"). In Cloud Mode the suffix is ignored: `initCloud` always signs in anonymously and uses the Firebase `uid`, so a genuinely second customer is another browser profile/device. |
| 22 | Why can't a second customer take table 4? | In Local Mode, `reserveTableLocal` runs under the lock and sees `reserved` with a different `sessionId` → `TABLE_TAKEN`, and the page shows "Table 4 is currently in use". In Cloud Mode, the client reads the table, then only runs a reservation transaction if it is free/missing; a transaction that aborts on a held table is re-read and returns `TABLE_TAKEN`. Rules independently refuse a customer reservation unless the table is missing/free and `newData.sessionId === auth.uid`, so a modified client cannot take it either (assuming rules are executed on a real project). |
| 23 | Why are order money and totals integers in rupees? | The app records whole Pakistani rupees, no paisa: prices, modifier deltas and totals are integer arithmetic. Tax is `Math.round(subtotal × TAX_RATE_PERCENT / 100)`; with the shipped 0% rate tax is Rs. 0. This avoids floating-point rounding errors in money and matches how the counter verifies each stored number against its own calculation. |
| 24 | What is the difference between stored statuses and derived statuses, in one sentence? | Stored on the table are only `free`, `reserved`, `clearing` (ownership/lifecycle); order statuses are `pending`, `preparing`, `ready`, `served`, `cancelled`; what the table card shows (`Reserved`, `Pending`, `Preparing`, `Ready`, `Clearing`, `Free`) is derived per seating from those orders and never written. |

## 10. Known limitations (honest)

From the v5 spec §23, as they apply to this delivered build:

- **Anyone who knows a table URL can reserve that table from elsewhere.** A table URL (`?table=4`) is not proof that the person is sitting there. Nothing binds a reservation to the physical tag, and the URL can be guessed or shared. NFC is a convenience, not authentication.
- **A customer could send altered prices; the counter only detects it.** Rules validate types and shapes but not menu prices. The counter recomputes every total from `menu-data.js`, shows a **"Price mismatch — stored Rs. X, verified Rs. Y. Using verified total."** flag on the ticket/history, and uses the verified total for display, bills and CSV. It does not block or reject the order, and Local Mode is even easier to tamper with.
- **Anonymous users can spam reservations or order numbers; there is no rate limiting without a backend.** Anonymous sign-in makes identities cheap (and Local `?as=` identities are trivial). The only built-in frictions are the order counter growing only by +1 per write, the 30 s waiter-call cooldown, the 3 h idle expiry refusing new orders/touches/calls, and the UI rule of one held table per customer. A determined user can still reserve tables they are not at, burn order numbers (creating gaps) or make noise. There is no server-side rate limiter or physical-presence check.
- **Local Mode has no security.** It is one browser on one device, with no server enforcement. The counter PIN is a speed bump only; the shipped empty PIN lets anyone press **Enter Counter**, and anyone with developer-tools access to that profile can read or edit the saved JSON. Do not present Local Mode as protected or multi-device.
- **Clearing browser data loses the customer identity.** The Local `sessionId`, cart, pending submission and staff flag live in browser storage; Firebase anonymous identity is likewise tied to that browser's auth storage. Wiping site data leaves a new customer identity, so an earlier seating can no longer be resumed, and staff may need to clear that table manually. There is no account recovery for anonymous customers.

Additional things that are honest about **this build and this environment**:

- **Cloud Mode live behaviour is unverified.** No Firebase project was created; Cloud Mode was never started against a real database, so anonymous auth, staff email/password login, transactions, server timestamps, cross-device live sync, offline/timeout recovery (T16) and the clear race were not executed. `database.rules.json` was JSON-validated and manually traced only; it was never run in the Firebase emulator or Rules Playground, so T17/T18 are **not** claimed as passed. The SDK CDN URL is pinned (`11.10.0`) and its reachability was checked in planning, but the dynamic import path was not exercised in the recorded tests.
- **NFC hardware is untested.** NTAG215 tags were ordered and had not arrived when this was written. No tag was written; T22 is pending Ali's real-device test.
- **Sound is not verified by ear.** The Web Audio chime was checked only for no-throw behaviour and initial-load silence logic in automated runs; actual audibility depends on the device, volume, browser gesture policy and cannot be confirmed headlessly. Never make the demo depend on it.
- **The kitchen display is verified in Local Mode only.** `tests/kitchen.test.mjs` (56 checks, real headless Chrome) covers one browser profile: live tickets arriving from a customer tab, Start Preparing / Mark Ready updating the customer tracker, the aggregated prep list, timers turning amber and red, narrow-screen tabs, sign-out, and the counter's Kitchen display link. Cloud Mode is **not** run against Firebase: the page uses the counter role and requires staff email sign-in, same as the counter. On two separate devices Local Mode does not sync; the cook screen only shares live data with the counter and customers when Cloud Mode is configured. The kitchen display intentionally has no Serve or Cancel action — serving a Ready order and clearing tables remain on the counter page, and the counter's own kitchen board still works.
- **Vercel deployment was not performed here.** `vercel.json` is written and valid; the live domain, headers and clean URLs have not been observed in this environment.
- **Tests cover only part of the acceptance table.** The recorded headless run exercises the Local Mode core flow on one desktop-class browser engine (Chrome, mobile viewport emulation). It is not a pass for Cloud Mode, real NFC, real spreadsheet export opening, or full keyboard-only/reduced-motion accessibility. Tester and hunter reports are being produced separately and may add evidence; where they do, those reports (not this summary) are authoritative.

## 11. Testing instructions and status

No npm install or build is needed for the app. The automated smoke test uses Playwright loaded from a cached local install; it launches the installed Chrome channel headlessly (`channel: "chrome"`), starts its own static server on a random loopback port, and uses a fresh browser context in mobile viewport (`390×844`, touch). Run it from the project folder:

```powershell
node tests/e2e-smoke.mjs
```

The script resolves Playwright from `%LOCALAPPDATA%\npm-cache\_npx\0b9ff77863cb6e9f\node_modules\playwright` by default (present on this machine). To use a different local Playwright package path, set the environment variable:

```powershell
$env:TABLETAP_PLAYWRIGHT = "C:\path\to\playwright"
node tests/e2e-smoke.mjs
```

The script prints one `PASS`/`FAIL` line per check and ends with `SUMMARY: N passed, F failed` (exit code 1 on any failure). It contains **37 checks**. **Recorded result: the lead's Gate 4 run reported `37 passed, 0 failed`** for the Local Mode flow. This README did not re-run the test; the result is reported as recorded. The test is Local Mode only and does not touch Firebase or NFC.

To explore by hand instead, serve the folder with `python -m http.server 8000` or `node tests/serve.mjs 8000` and open the URLs in §3. `node tests/serve.mjs` has no dependencies and is what the recorded smoke runs used.

### Kitchen display smoke (`tests/kitchen.test.mjs`)

Added after the v5 build. Run it the same way; it contains **56 checks** and prints `SUMMARY: N passed, F failed`.

```powershell
node tests/kitchen.test.mjs
```

It drives real headless Chrome in Local Mode: unlocks `kitchen.html`, places two customer orders in separate tabs, checks live arrival in New, item/option/note display, the aggregated "To prepare now" list (3× Flat White across Tables 4 and 5; default options hidden), Start Preparing → customer tracker updates, Mark Ready → customer ready banner, prep list dropping Ready orders, the summary counts, the per-second timer, amber at 7 minutes and red at 11 minutes on a backdated test order, the chime toggle state, narrow-screen column tabs, serving from the counter clearing the kitchen's Ready column live, sign-out returning to unlock, and a 1920×1080 readability probe. **Result on this machine: 56 passed, 0 failed.** Not covered: Cloud Mode, sound audibility, real kitchen hardware.

Regression re-runs after this change (Local Mode, same machine): `e2e-smoke` 37/37, `t1-flow` 172/172, `h1-race` 182/182, `h2-security` 183/183, `h4-ux` 192 pass + the pre-existing dialog Tab-cycle FAIL. `h3-network` shows 156 pass / 3 not run / 5 limitations and one failing check (`scenario completed without an unexpected throw [page.click: Timeout 30000ms exceeded]`), which reproduces identically on a clean checkout of commit `98b3047` without these changes.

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


## 12. Configuration (`CONFIG` in `config.js`)

`config.js` is data only; edit values there and reload. Shipped values and what they mean:

| Setting | Shipped value | Meaning |
|---|---|---|
| `BRAND_NAME`, `BRAND_TAGLINE` | `"TableTap"`, `"Tap. Reserve. Order."` | Brand text shown in the UI. |
| `CURRENCY_SYMBOL` | `"Rs."` | Whole rupee amounts formatted as `Rs. 1,140` (no paisa). |
| `TOTAL_TABLES` | `12` | Valid tables are `t1`…`t12`; links use `?table=1`…`12`. |
| `TAX_RATE_PERCENT` | `0` | Tax = `Math.round(subtotal × rate / 100)`; at 0 the review shows Tax Rs. 0 and Total = Subtotal. |
| `WAIT_WARN_MINUTES`, `WAIT_CRITICAL_MINUTES` | `5`, `10` | Counter ticket timers turn amber/red at these wait limits. |
| `RESERVATION_STALE_MINUTES` | `45` | A reserved table with no order in that seating beyond this is flagged stale for staff; never auto-released. |
| `SEATING_IDLE_HOURS` | `3` | Idle time after which ordering is refused for a seating. **Also hard-coded in `database.rules.json` as `10800000` ms — change both together.** |
| `WAITER_CALL_COOLDOWN_SECONDS` | `30` | Minimum gap between waiter calls for a seating. **Also hard-coded in `database.rules.json` as `30000` ms — keep both in step.** |
| `WRITE_TIMEOUT_MS` | `8000` | Cloud writes/reads wrapped by the sync layer report `TIMEOUT` after this waiting time (not confirmed, not failed). |
| `COUNTER_PIN` | `""` | Local Mode convenience only. Empty string means the counter needs no PIN: the counter hides the PIN field and **Enter Counter** unlocks in one click. A non-empty value enables the local PIN field, still not real security. Ignored in Cloud Mode, which uses Firebase staff accounts. |
| `FIREBASE` | five values `"REPLACE_ME"` | `apiKey`, `authDomain`, `databaseURL`, `projectId`, `appId`. Any value still `"REPLACE_ME"` keeps Local Mode. Fill all five for Cloud Mode (see §6). Not secrets. |

The menu in `menu-data.js` has **18 items** in four categories: Espresso & Hot Coffee (5), Cold Drinks & Shakes (4), Mains & Bites (5), Desserts & Sides (4). Three modifier groups: Size (Regular +0, Large +120), Milk (Regular +0, Oat +150), Spice (Mild/Medium/Hot all +0). Example: Flat White Rs. 450 + Large Rs. 120 = Rs. 570 each × 2 = **Rs. 1,140**; Double Espresso is Rs. 320. To change the menu, edit `menu-data.js`; the counter's verified totals automatically use the new prices, but rules only validate number shapes, so still change only the data file deliberately. Orders store `createdAt`/`updatedAt` (and `servedAt`/`cancelledAt` when relevant) as numbers; Local uses `Date.now()`-based `getServerNow`, Cloud uses Firebase server timestamps for plain writes and offset-corrected integers inside transactions.

## 13. How the work was built (honest note)

TableTap v5 was built as a swarm of subagents following `TableTap_v5_Swarm.md` (Part A spec, Part B protocol). Work was tracked in `gate0-plan.md` and `phase-state.md`; the lead acted as orchestrator/integrator and also had to finish files whose builders stalled.

- **B1 Data** (builder subagent) wrote `config.js`, `menu-data.js` and `utils.js` in Wave 1.
- **B2 Sync** (builder subagent) wrote `sync.js`, and **B6 Security** (builder subagent) wrote `database.rules.json` and `vercel.json` in Wave 2.
- **B4 Counter** (builder subagent) wrote the `counter.html` shell and `counter.js`; **B3 Customer** wrote the `index.html` shell. The lead completed `customer.js` and `styles.css` (B5 Design) after those builder subagents stalled, and the lead also wrote the `tests/` smoke/server tooling. An independent Architect was not the author of the frozen `contract.md`: the architect notes record that the lead authored the contract while that role was stalled and the notes are advisory corrections, not a replacement. The lead's own builder work was not independently reviewed by a different author before this docs pass.
- **B7 Docs** (this README) was written from the delivered files by a delegated docs subagent; it edits no product code.
- Code reviews (C1/C2), testers (T1 Flow, T2 Rules), bug hunters (H1–H4), a Viva Coach and full independent verification are planned per the swarm protocol; the `reports/` directory was just being populated when this README was written. Do not read the roster as proof that every planned review ran.
- **Recorded evidence in this environment:** the lead's Local Mode headless-Chrome smoke reported **37 passed** at Gate 4. No Cloud Mode run against Firebase, no emulator rules run, no real NFC tag write/test and no audible sound check exist. The architect notes list Firebase CDN reachability and `serverTimestamp()`-in-transaction behaviour as items they could not verify; the delivered `sync.js` avoids timestamp sentinels inside transactions, but that remains a design choice, not a live-tested fact.
- **Human checkpoints:** Gate 0 `proceed`, phase `next` and final acceptance (checkpoint 3) were recorded as **PENDING HUMAN**, never self-approved. Final human acceptance is still pending Ali's real-device test.
- **Repository:** <https://github.com/alishayan0321/tabletap> — public, default branch `master`.
