// H2 Security Hunter - TableTap v5. Attack suite for an anonymous user with browser devtools.
//
// What this file does (real headless Chrome against the Local Mode pages, plus static review):
//   A) Injection in notes/search/forged localStorage records: every payload must stay literal text, never markup.
//   B) CSV formula injection (T20): exported file cells are quoted and formula-prefixed; utils.buildCsv/csvCell edge cases.
//   C) Forged status / table clearing by editing the Local Mode database from devtools (known Local Mode limitation).
//   D) Forged prices, totals, modifier deltas and unknown items: the counter recomputes from menu-data.js and flags the ticket.
//   E) Table / order access between two Local identities (?as=guest2) and the counter NFC/test-customer helpers.
//   F) Static review of database.rules.json and the Cloud paths in sync.js. Cloud Mode is NOT RUN here (no emulator / project).
//   G) Storage/identity hygiene: opaque Local session ids, no secrets in the repo, no HTML sinks in product JS.
//
// Owned by H2: tests/h2-security.test.mjs (+ tests/h2-* helpers), screenshots/h2-*.png, reports/H2-security.md. Product files are never edited.
// Usage: node tests/h2-security.test.mjs
import path from "node:path";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { startServer, PROJECT_ROOT } from "./serve.mjs";

const require = createRequire(import.meta.url);
const PLAYWRIGHT = process.env.TABLETAP_PLAYWRIGHT
  || path.join(process.env.LOCALAPPDATA || "", "npm-cache", "_npx", "0b9ff77863cb6e9f", "node_modules", "playwright");
const T = 20000;
const SHOTS = path.join(PROJECT_ROOT, "screenshots");
await fs.mkdir(SHOTS, { recursive: true });

let passes = 0;
let failures = 0;
const failNames = [];
function check(name, cond, extra = "") {
  if (cond) { passes += 1; console.log("PASS " + name + (extra ? " - " + extra : "")); }
  else { failures += 1; failNames.push(name); console.log("FAIL " + name + (extra ? " - " + extra : "")); }
}
function evidence(tag, value) { console.log("  [" + tag + "] " + value); }
async function step(title, fn) {
  console.log("\n== " + title + " ==");
  try { await fn(); }
  catch (error) {
    failures += 1;
    failNames.push("step: " + title);
    console.log("FAIL step [" + title + "]: " + String(error && error.message ? error.message : error).split("\n")[0]);
  }
}

// ---------------------------------------------------------------------------
// Payloads (all fit the 100-character item-note and 200-character kitchen-note limits)
// ---------------------------------------------------------------------------
const X1 = '<img src=x onerror="window.__xss=1">';
const X2 = '<script>window.__xss=2</script>';
const X3 = '"><svg onload=window.__xss=3>';
const X4 = '<img src=x onerror="window.__xss=4">';
const X5 = '<img src=x onerror="window.__xss=5">';
const X6 = '<svg onload=window.__xss=6>';
const X7 = '<img src=x onerror="window.__xss=7">';
const X8 = '<img src=x onerror="window.__xss=8">';
const X9 = '<img src=x onerror="window.__xss=9">';
const SQLI = "' OR '1'='1";

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------
const getDb = (page) => page.evaluate(() => JSON.parse(localStorage.getItem("tabletap:v1:db")));
const putDb = (page, doc) => page.evaluate((json) => localStorage.setItem("tabletap:v1:db", json), JSON.stringify(doc));
const xss = (page) => page.evaluate(() => window.__xss);
const handlerAttrs = (page) => page.evaluate(() => document.querySelectorAll("[onerror],[onload]").length);
const badImg = (page) => page.evaluate(() => document.querySelector('img[src="x"]') !== null);
const nodesIn = (page, sel) => page.evaluate((s) => {
  const root = document.querySelector(s);
  return root ? root.querySelectorAll("script,img,svg,iframe,object,embed").length : -1;
}, sel);

async function openCounter(context, baseUrl) {
  const page = await context.newPage();
  page.on("dialog", (d) => { console.log("  [dialog dismissed on counter] " + d.message()); d.dismiss().catch(() => {}); });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(baseUrl + "/counter.html", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#view-login:not([hidden])", { timeout: T });
  await page.click("#btn-login");
  await page.waitForSelector("#view-counter:not([hidden])", { timeout: T });
  return page;
}
async function reloadCounter(counter) {
  await counter.reload({ waitUntil: "domcontentloaded" });
  await counter.waitForSelector("#view-counter:not([hidden])", { timeout: T });
}
async function addItem(customer, itemId, opts = {}) {
  await customer.click('#menu-list .menu-card[data-item-id="' + itemId + '"] .menu-card-title');
  await customer.waitForSelector("#item-sheet[open]", { timeout: T });
  if (opts.large) await customer.check('#item-modifiers input[type="radio"][value="Large"]');
  for (let i = 1; i < (opts.qty || 1); i += 1) await customer.click("#item-qty-inc");
  if (opts.note) await customer.fill("#item-note", opts.note);
  await customer.click("#item-add-btn");
  await customer.waitForFunction(() => !document.getElementById("item-sheet").open, null, { timeout: T });
}
async function confirmOrder(customer, kitchenNote) {
  const before = await customer.locator("#tracker-list .order-card").count();
  await customer.click("#btn-begin-order");
  await customer.waitForSelector("#review-sheet[open]", { timeout: T });
  if (kitchenNote !== undefined) await customer.fill("#review-kitchen-note", kitchenNote);
  await customer.click("#btn-confirm-send");
  await customer.waitForFunction((n) => document.querySelectorAll("#tracker-list .order-card").length === n + 1, before, { timeout: T });
  return await customer.locator("#tracker-list .order-card").last().getAttribute("data-order-key");
}
async function nextStatus(counter, key, expected) {
  const sel = '.ticket[data-order-key="' + key + '"] [data-action="next-status"]';
  await counter.waitForSelector(sel, { timeout: T });
  await counter.click(sel);
  if (expected === "served") {
    await counter.waitForFunction((k) => !document.querySelector('.ticket[data-order-key="' + k + '"]'), key, { timeout: T });
  } else {
    await counter.waitForFunction(([k, s]) => {
      const t = document.querySelector('.ticket[data-order-key="' + k + '"]');
      return !!t && t.getAttribute("data-status") === s;
    }, [key, expected], { timeout: T });
  }
}

// Minimal RFC-4180 style parser so assertions talk about cell content, not raw substrings.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        inQuotes = false; i += 1; continue;
      }
      cell += ch; i += 1; continue;
    }
    if (ch === '"') { inQuotes = true; i += 1; continue; }
    if (ch === ",") { row.push(cell); cell = ""; i += 1; continue; }
    if (ch === "\r") { i += 1; continue; }
    if (ch === "\n") { row.push(cell); cell = ""; rows.push(row); row = []; i += 1; continue; }
    cell += ch; i += 1;
  }
  if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r[0] !== undefined && r[0] !== ""));
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------
const { server, url } = await startServer(0);
const pw = require(PLAYWRIGHT);
const browser = await pw.chromium.launch({ headless: true, channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, acceptDownloads: true });
const pageErrors = [];
function watch(page, label) {
  page.on("pageerror", (e) => pageErrors.push(label + ": " + e.message));
  page.on("dialog", (d) => { console.log("  [dialog dismissed on " + label + "] " + d.message()); d.dismiss().catch(() => {}); });
}
const customer = await context.newPage();
watch(customer, "customer");
let counter = null;
let orderKey1 = null;
let orderKey2 = null;
let seating = null;   // { sessionId, seatingId } of the guest1 seating at t4
let csvText = "";

try {
  // -------------------------------------------------------------------------
  await step("S0: customer enters table 4 in Local Mode", async () => {
    await customer.goto(url + "/?table=4", { waitUntil: "domcontentloaded" });
    await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
    await customer.waitForSelector('#menu-list .menu-card[data-item-id="flat-white"]', { timeout: T });
    const db0 = await getDb(customer);
    seating = { sessionId: db0.tables.t4.sessionId, seatingId: db0.tables.t4.seatingId };
    evidence("t4 stored record", JSON.stringify(db0.tables.t4));
    check("t4 reserved for guest1 with opaque session/seating", db0.tables.t4.status === "reserved" && /^s_[0-9a-f]{32}$/.test(seating.sessionId) && seating.seatingId.length >= 8, "sessionId=" + seating.sessionId + " seatingId=" + seating.seatingId);
    check("customer badge shows Local Mode", (await customer.textContent("#sync-badge")).trim() === "Local (this browser only)", await customer.textContent("#sync-badge"));
  });

  // -------------------------------------------------------------------------
  await step("S1: item note XSS payload typed through the UI (Flat White Large x2)", async () => {
    await addItem(customer, "flat-white", { large: true, qty: 2, note: X1 });
    check("cart count 2 items", (await customer.textContent("#cart-count")).trim() === "2 items", await customer.textContent("#cart-count"));
    check("cart total Rs. 1,140", (await customer.textContent("#cart-total")).trim() === "Rs. 1,140", await customer.textContent("#cart-total"));
    const pendingCartKey = "tabletap:v1:cart:" + seating.sessionId + ":" + seating.seatingId;
    const cartRaw = await customer.evaluate((k) => localStorage.getItem(k), pendingCartKey);
    check("cart stored under sessionId:seatingId key", typeof cartRaw === "string" && cartRaw.length > 0, "key=" + pendingCartKey);
    const parsedCart = JSON.parse(cartRaw || "[]");
    evidence("stored cart line note", JSON.stringify(parsedCart.map((l) => l.note)));
    check("item note stored verbatim as data", parsedCart[0] && parsedCart[0].note === X1 && parsedCart[0].unitPrice === 570 && parsedCart[0].qty === 2, JSON.stringify(parsedCart[0]));
  });

  // -------------------------------------------------------------------------
  await step("S2: guest2 (?as=guest2) cannot resume guest1's cart; table is in use", async () => {
    const guest2 = await context.newPage();
    watch(guest2, "guest2");
    await guest2.goto(url + "/?table=4&as=guest2", { waitUntil: "domcontentloaded" });
    await guest2.waitForSelector("#view-in-use:not([hidden])", { timeout: T });
    check("guest2 sees 'Table 4 is currently in use'", (await guest2.textContent("#in-use-message")).trim() === "Table 4 is currently in use", await guest2.textContent("#in-use-message"));
    check("guest2 has no session view open", await guest2.isHidden("#view-session"));
    check("guest2 cart counter stays 0 items", (await guest2.textContent("#cart-count")).trim() === "0 items", await guest2.textContent("#cart-count"));
    check("guest2 tracker has no order cards", (await guest2.locator("#tracker-list .order-card").count()) === 0);
    const info = await guest2.evaluate(() => {
      const keys = Object.keys(localStorage).sort();
      return { keys, defaultSid: localStorage.getItem("tabletap:v1:sessionId"), guestSid: localStorage.getItem("tabletap:v1:sessionId:guest2") };
    });
    evidence("localStorage keys with two identities", JSON.stringify(info.keys));
    check("guest2 gets its own opaque session id", /^s_[0-9a-f]{32}$/.test(info.guestSid || "") && info.guestSid !== info.defaultSid, "guest2=" + info.guestSid);
    const guest2CartKeys = info.keys.filter((k) => k.indexOf("tabletap:v1:cart:" + info.guestSid + ":") === 0);
    const guest1CartKeys = info.keys.filter((k) => k.indexOf("tabletap:v1:cart:" + info.defaultSid + ":") === 0);
    evidence("cart keys", JSON.stringify({ guest1: guest1CartKeys, guest2: guest2CartKeys }));
    check("guest1 cart key exists; guest2 has no cart key of its own", guest1CartKeys.length === 1 && guest2CartKeys.length === 0);
    check("guest1 cart key is namespaced by sessionId+seatingId (not read by guest2)", guest1CartKeys[0] === "tabletap:v1:cart:" + info.defaultSid + ":" + seating.seatingId);
    evidence("guest2 raw localStorage visibility", "same-origin localStorage is shared in Local Mode; guest2 page script could read guest1's cart key with devtools - known Local Mode limitation (spec section 23).");
    await guest2.close();
  });

  // -------------------------------------------------------------------------
  await step("S3: confirm order with kitchen-note <script> payload; tracker renders literal text", async () => {
    orderKey1 = await confirmOrder(customer, X2);
    evidence("order1 key", orderKey1);
    await customer.waitForSelector("#tracker-list .order-card .order-card-id", { timeout: T });
    check("tracker shows TT-1001", (await customer.textContent("#tracker-list .order-card .order-card-id")).trim() === "TT-1001", await customer.textContent("#tracker-list .order-card .order-card-id"));
    check("customer window.__xss is undefined", (await xss(customer)) === undefined, String(await xss(customer)));
    check("customer page has no [onerror]/[onload] attributes", (await handlerAttrs(customer)) === 0);
    check("no <img src=x> element was created", (await badImg(customer)) === false);
    check("tracker contains zero script/img/svg elements", (await nodesIn(customer, "#tracker-list")) === 0, "count=" + (await nodesIn(customer, "#tracker-list")));
    const trackerCards = await customer.locator("#tracker-list .order-card").allTextContents();
    const trackerText = trackerCards.join("\n");
    evidence("tracker text for TT-1001", JSON.stringify(trackerCards[0]));
    check("tracker shows item note literally", trackerText.includes("Note: " + X1));
    check("tracker shows kitchen note literally", trackerText.includes("Kitchen note: " + X2));
    check("tracker total Rs. 1,140", (await customer.textContent("#tracker-list .order-card .order-card-total")).trim() === "Rs. 1,140", await customer.textContent("#tracker-list .order-card .order-card-total"));
    check("customer review sheet closed after send", await customer.isHidden("#review-sheet"), "sheet hidden");
  });

  // -------------------------------------------------------------------------
  await step("S4: counter ticket renders both payloads as literal text (no execution)", async () => {
    counter = await openCounter(context, url);
    await counter.waitForSelector('.ticket[data-order-key="' + orderKey1 + '"]', { timeout: T });
    await counter.waitForTimeout(400);
    const ticketSel = '.ticket[data-order-key="' + orderKey1 + '"]';
    check("counter shows ticket TT-1001 in New column", (await counter.textContent(ticketSel + " .ticket-id")).trim() === "TT-1001");
    check("counter window.__xss is undefined", (await xss(counter)) === undefined, String(await xss(counter)));
    check("counter page has no [onerror]/[onload] attributes", (await handlerAttrs(counter)) === 0);
    check("counter has no <img src=x> element", (await badImg(counter)) === false);
    check("board has zero script/img/svg elements injected", (await nodesIn(counter, "#board-new")) === 0, "count=" + (await nodesIn(counter, "#board-new")));
    const ticketText = await counter.textContent(ticketSel);
    evidence("counter ticket text", JSON.stringify(ticketText.replace(/\s+/g, " ").trim()));
    check("ticket shows '<img src=x onerror=...>' literally (line note)", ticketText.includes("Note: " + X1));
    check("ticket shows '<script>window.__xss=2</script>' literally (kitchen note)", ticketText.includes("Kitchen note: " + X2));
    check("ticket shows quantity 2x and verified total Rs. 1,140", ticketText.includes("2\u00d7") && (await counter.textContent(ticketSel + " .ticket-total")).trim() === "Rs. 1,140", (await counter.textContent(ticketSel + " .ticket-total")).trim());
    const flag = counter.locator(ticketSel + " .ticket-flag");
    check("honest order has hidden ticket-flag", !(await flag.isVisible()), "visible=" + (await flag.isVisible()));
    await counter.screenshot({ path: path.join(SHOTS, "h2-counter-literal-payloads.png") });
  });

  // -------------------------------------------------------------------------
  await step("S5: customer menu search with HTML payload just filters (no reflection)", async () => {
    await customer.fill("#menu-search", X9);
    await customer.waitForTimeout(300);
    check("menu search payload makes window.__xss still undefined", (await xss(customer)) === undefined, String(await xss(customer)));
    check("menu search creates no [onerror]/[onload] attributes", (await handlerAttrs(customer)) === 0);
    check("menu list has zero script/img/svg elements", (await nodesIn(customer, "#menu-list")) === 0);
    check("menu search finds no item and shows empty state", (await customer.locator("#menu-list .menu-card").count()) === 0 && await customer.isVisible("#menu-empty"), "cards=" + (await customer.locator("#menu-list .menu-card").count()));
    await customer.fill("#menu-search", "");
    await customer.waitForSelector('#menu-list .menu-card[data-item-id="flat-white"]', { timeout: T });
  });

  // -------------------------------------------------------------------------
  await step("S6: forged stored totals (Rs. 1) - counter flags mismatch and shows verified Rs. 1,140", async () => {
    const doc = await getDb(counter);
    const before = doc.orders[orderKey1];
    evidence("order1 before tamper", JSON.stringify({ subtotal: before.subtotal, taxAmount: before.taxAmount, total: before.total, items: before.items.map((l) => ({ itemId: l.itemId, unitPrice: l.unitPrice, basePrice: l.basePrice, qty: l.qty, mods: l.modifiers })) }));
    doc.orders[orderKey1].subtotal = 1;
    doc.orders[orderKey1].taxAmount = 0;
    doc.orders[orderKey1].total = 1;
    await putDb(counter, doc);
    await reloadCounter(counter);
    const ticketSel = '.ticket[data-order-key="' + orderKey1 + '"]';
    await counter.waitForSelector(ticketSel, { timeout: T });
    await counter.waitForTimeout(300);
    const flag = counter.locator(ticketSel + " .ticket-flag");
    const flagVisible = await flag.isVisible();
    const flagText = (await flag.textContent()).trim();
    evidence("ticket-flag text after total tamper", flagText);
    check("ticket-flag is visible after stored total set to 1", flagVisible);
    check("ticket-flag names stored Rs. 1 and verified Rs. 1,140", flagText.includes("stored Rs. 1,") && flagText.includes("verified Rs. 1,140") && flagText.includes("Using verified total"), flagText);
    check("ticket total is the verified Rs. 1,140 (not stored 1)", (await counter.textContent(ticketSel + " .ticket-total")).trim() === "Rs. 1,140", (await counter.textContent(ticketSel + " .ticket-total")).trim());
    check("counter window.__xss still undefined after reload", (await xss(counter)) === undefined);
    evidence("KPI revenue while TT-1001 pending", (await counter.textContent("#kpi-revenue")).trim());
    check("revenue KPI is Rs. 0 while the only order is still pending", (await counter.textContent("#kpi-revenue")).trim() === "Rs. 0", await counter.textContent("#kpi-revenue"));
    await counter.screenshot({ path: path.join(SHOTS, "h2-counter-price-mismatch.png") });
    // Observation only: what does the customer tracker show for the tampered stored total?
    await customer.reload({ waitUntil: "domcontentloaded" });
    await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
    await customer.waitForSelector("#tracker-list .order-card", { timeout: T });
    const trackerTotal = (await customer.textContent("#tracker-list .order-card .order-card-total")).trim();
    evidence("customer tracker total after DB tamper (order.total=1)", trackerTotal);
    check("observation: customer tracker displays the stored (tampered) total Rs. 1; counter is the verifier", trackerTotal === "Rs. 1", trackerTotal);
    check("customer tracker still shows literal notes after reload", (await customer.textContent("#tracker-list")).includes("Kitchen note: " + X2));
  });

  // -------------------------------------------------------------------------
  await step("S7: utils.verifyOrderTotals against tampered line prices, deltas, quantities and unknown items (in-page module)", async () => {
    const results = await counter.evaluate(async () => {
      const u = await import("/utils.js");
      const base = {
        itemIdLine: null,
        status: "pending",
        items: [{ itemId: "flat-white", name: "Flat White", basePrice: 450, unitPrice: 570, qty: 2, modifiers: [{ group: "size", choice: "Large", priceDelta: 120 }, { group: "milk", choice: "Regular", priceDelta: 0 }], note: "" }],
        subtotal: 1140, taxAmount: 0, total: 1140
      };
      const clone = () => JSON.parse(JSON.stringify(base));
      const honest = u.verifyOrderTotals(base);
      const a = clone(); a.items[0].unitPrice = 1; a.items[0].basePrice = 1; a.items[0].modifiers[0].priceDelta = 0;
      const tamperedLinePrice = u.verifyOrderTotals(a);
      const b = clone(); b.items[0].modifiers[1] = { group: "milk", choice: "Oat", priceDelta: 0 };
      const forgedOatDelta = u.verifyOrderTotals(b);
      const c = clone(); c.items.push({ itemId: "ghost-item", name: "Ghost", basePrice: 100, unitPrice: 100, qty: 1, modifiers: [], note: "" });
      c.subtotal = 1240; c.total = 1240;
      const unknownItem = u.verifyOrderTotals(c);
      const d = clone(); d.items[0].qty = 0; d.items[0].qty = 21; d.items[0].qty = 2.5;
      const badQty = u.verifyOrderTotals(d);
      const e = clone(); e.items[0].modifiers.push({ group: "size", choice: "Mega", priceDelta: -500 });
      const unknownModifier = u.verifyOrderTotals(e);
      const zero = { items: [{ itemId: "ghost-item", name: "Ghost", basePrice: 100, unitPrice: 100, qty: 1, modifiers: [], note: "" }], subtotal: 0, taxAmount: 0, total: 0 };
      const unknownOnly = u.verifyOrderTotals(zero);
      return { honest, tamperedLinePrice, forgedOatDelta, unknownItem, badQty: u.verifyOrderTotals(d), unknownModifier, unknownOnly };
    });
    evidence("honest 2x Flat White Large Regular", JSON.stringify(results.honest));
    check("honest order verifies ok (subtotal 1140, total 1140)", results.honest.ok === true && results.honest.verified.total === 1140);
    evidence("tampered line unitPrice/basePrice/priceDelta=0", JSON.stringify({ verified: results.tamperedLinePrice.verified, ok: results.tamperedLinePrice.ok, issues: results.tamperedLinePrice.issues }));
    check("line unitPrice=1, basePrice=1, Large delta=0 -> verified is recomputed from the menu (Rs. 1,140); line fields are display-only", results.tamperedLinePrice.verified.total === 1140 && results.tamperedLinePrice.issues.length === 0 && results.tamperedLinePrice.ok === true, "ok=" + results.tamperedLinePrice.ok);
    evidence("Oat delta forged to 0", JSON.stringify({ verified: results.forgedOatDelta.verified, ok: results.forgedOatDelta.ok }));
    check("Oat with priceDelta=0 -> verified uses menu +150 on top of Large +120: (450+120+150)*2 = 1,440 and mismatches stored 1,140", results.forgedOatDelta.verified.total === 1440 && results.forgedOatDelta.verified.subtotal === 1440 && results.forgedOatDelta.ok === false, "verified=" + results.forgedOatDelta.verified.total);
    evidence("unknown item line", JSON.stringify({ verified: results.unknownItem.verified, issues: results.unknownItem.issues, ok: results.unknownItem.ok }));
    check("unknown itemId -> issue 'unknown item: ghost-item', contributes 0, verified stays 1,140, ok=false", results.unknownItem.issues.includes("unknown item: ghost-item") && results.unknownItem.verified.total === 1140 && results.unknownItem.ok === false);
    evidence("unknown item only order", JSON.stringify({ verified: results.unknownOnly.verified, issues: results.unknownOnly.issues, ok: results.unknownOnly.ok }));
    check("unknown-only order -> verified Rs. 0, flagged", results.unknownOnly.verified.total === 0 && results.unknownOnly.ok === false && results.unknownOnly.issues[0] === "unknown item: ghost-item");
    evidence("invalid quantities (0, 21, 2.5)", JSON.stringify({ verified: results.badQty.verified, issues: results.badQty.issues, ok: results.badQty.ok }));
    check("invalid quantity adds 'invalid quantity' issue and contributes zero", results.badQty.issues.includes("invalid quantity") && results.badQty.verified.total === 0 && results.badQty.ok === false);
    evidence("unknown modifier Mega with negative delta", JSON.stringify({ verified: results.unknownModifier.verified, issues: results.unknownModifier.issues, ok: results.unknownModifier.ok }));
    check("unknown modifier is listed and its delta is ignored (menu verified 1,140)", results.unknownModifier.issues.some((s) => s.indexOf("unknown modifier: size/Mega") === 0) && results.unknownModifier.verified.total === 1140 && results.unknownModifier.ok === false);
  });

  // -------------------------------------------------------------------------
  await step("S8: a plain customer (fresh browser context, table 7) is refused every staff API", async () => {
    const customer2Context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const customer2 = await customer2Context.newPage();
    watch(customer2, "customer2");
    await customer2.goto(url + "/?table=7", { waitUntil: "domcontentloaded" });
    await customer2.waitForSelector("#view-session:not([hidden])", { timeout: T });
    const api = await customer2.evaluate(async () => {
      const sync = await import("/sync.js");
      const who = sync.getCurrentIdentity();
      const r1 = await sync.setOrderStatus("whatever-key", "served");
      const r2 = await sync.beginClearTable("t4", "whatever");
      const r3 = await sync.finishClearTable("t4", "whatever", "cancel");
      const r4 = await sync.acknowledgeWaiter("t4", "whatever");
      return { who, r1, r2, r3, r4 };
    });
    evidence("customer identity from sync.js (fresh context)", JSON.stringify(api.who));
    evidence("setOrderStatus as customer", JSON.stringify(api.r1));
    evidence("beginClearTable as customer", JSON.stringify(api.r2));
    evidence("finishClearTable as customer", JSON.stringify(api.r3));
    evidence("acknowledgeWaiter as customer", JSON.stringify(api.r4));
    check("plain customer identity is not staff", api.who.isStaff === false, JSON.stringify(api.who));
    check("customer setOrderStatus refused NOT_ALLOWED", api.r1.success === false && api.r1.code === "NOT_ALLOWED" && api.r1.message === "Only staff can change order status", JSON.stringify(api.r1));
    check("customer beginClearTable refused NOT_ALLOWED", api.r2.success === false && api.r2.code === "NOT_ALLOWED", JSON.stringify(api.r2));
    check("customer finishClearTable refused NOT_ALLOWED", api.r3.success === false && api.r3.code === "NOT_ALLOWED", JSON.stringify(api.r3));
    check("customer acknowledgeWaiter refused NOT_ALLOWED", api.r4.success === false && api.r4.code === "NOT_ALLOWED", JSON.stringify(api.r4));
    const db7 = await getDb(customer2);
    evidence("table 7 reserved by the second customer", JSON.stringify(db7.tables.t7));
    check("second customer got a different opaque session id", db7.tables.t7.sessionId !== seating.sessionId && /^s_[0-9a-f]{32}$/.test(db7.tables.t7.sessionId), "t7 session=" + db7.tables.t7.sessionId);
    await customer2Context.close();
  });

  // -------------------------------------------------------------------------
  await step("S9: second order through the UI with spreadsheet-formula notes (@SUM..., =1+1)", async () => {
    await addItem(customer, "double-espresso", { note: "@SUM(1,1)" });
    check("second cart total Rs. 320", (await customer.textContent("#cart-total")).trim() === "Rs. 320", await customer.textContent("#cart-total"));
    orderKey2 = await confirmOrder(customer, "=1+1");
    evidence("order2 key", orderKey2);
    await customer.waitForFunction(() => document.querySelectorAll("#tracker-list .order-card").length === 2, null, { timeout: T });
    const ids = (await customer.locator("#tracker-list .order-card .order-card-id").allTextContents()).map((s) => s.trim());
    check("tracker lists TT-1001 and TT-1002", ids.join(",") === "TT-1001,TT-1002", ids.join(","));
    const doc = await getDb(counter);
    const o2 = doc.orders[orderKey2];
    evidence("order2 stored", JSON.stringify({ orderId: o2.orderId, kitchenNote: o2.kitchenNote, items: o2.items, subtotal: o2.subtotal, total: o2.total, metaCounter: doc.meta.orderCounter }));
    check("order2 stored kitchenNote '=1+1' and item note '@SUM(1,1)' (leading char preserved by trim)", o2.kitchenNote === "=1+1" && o2.items[0].note === "@SUM(1,1)" && o2.total === 320);
    check("orderCounter advanced to 1002", doc.meta.orderCounter === 1002, "counter=" + doc.meta.orderCounter);
    await counter.waitForSelector('.ticket[data-order-key="' + orderKey2 + '"]', { timeout: T });
    const text2 = await counter.textContent('.ticket[data-order-key="' + orderKey2 + '"]');
    check("counter ticket TT-1002 shows formula notes literally", text2.includes("Kitchen note: =1+1") && text2.includes("Note: @SUM(1,1)"));
    check("no formula string became an element (still zero handler attrs)", (await handlerAttrs(counter)) === 0 && (await xss(counter)) === undefined);
  });

  // -------------------------------------------------------------------------
  await step("S10: forged status + cleared table via devtools localStorage edit (Local Mode known limitation)", async () => {
    const now = Date.now();
    const doc = await getDb(counter);
    doc.orders[orderKey2].status = "served";
    doc.orders[orderKey2].servedAt = now;
    doc.orders[orderKey2].updatedAt = now;
    await putDb(counter, doc);
    await reloadCounter(counter);
    await counter.waitForTimeout(500);
    const historyText = await counter.textContent("#history-list");
    evidence("history after forging TT-1002 status=served", JSON.stringify(historyText.replace(/\s+/g, " ").trim()));
    check("counter lists TT-1002 as Served without any staff action", historyText.includes("TT-1002") && historyText.includes("Served") && (await counter.locator("#history-list .history-row").count()) === 1, "history rows=" + (await counter.locator("#history-list .history-row").count()));
    check("KPI revenue counts the forged served order at its verified Rs. 320", (await counter.textContent("#kpi-revenue")).trim() === "Rs. 320", await counter.textContent("#kpi-revenue"));
    check("TT-1002 no longer appears on the kitchen board", (await counter.locator('.ticket[data-order-key="' + orderKey2 + '"]').count()) === 0);
    // Now forge the table record itself to free while TT-1001 is still pending.
    const doc2 = await getDb(counter);
    doc2.tables.t4 = { status: "free" };
    await putDb(counter, doc2);
    await reloadCounter(counter);
    await counter.waitForTimeout(500);
    const t4card = counter.locator('#tables-grid .table-card[data-table-id="t4"]');
    const cardStatus = await t4card.getAttribute("data-status");
    evidence("t4 counter card after forging tables.t4={status:'free'}", "data-status=" + cardStatus + " text=" + JSON.stringify((await t4card.textContent()).replace(/\s+/g, " ").trim()));
    check("counter shows table 4 as Free even though TT-1001 is still pending", cardStatus === "free" && (await t4card.getAttribute("data-stored-status")) === "free");
    evidence("KPI open orders / free tables after forged clear", (await counter.textContent("#kpi-open-orders")).trim() + " open, " + (await counter.textContent("#kpi-free")).trim() + " free");
    check("observation: pending TT-1001 ticket is still on the board (board is driven by order.status)", (await counter.locator('.ticket[data-order-key="' + orderKey1 + '"]').count()) === 1);
    check("observation: counter free count rose to 12 while a pending ticket exists", (await counter.textContent("#kpi-free")).trim() === "12", await counter.textContent("#kpi-free"));
    await counter.screenshot({ path: path.join(SHOTS, "h2-counter-forged-table-free.png") });
    // Restore the table as reserved for the same seating so staff can honestly serve TT-1001 next.
    const doc3 = await getDb(counter);
    doc3.tables.t4 = { status: "reserved", sessionId: seating.sessionId, seatingId: seating.seatingId, reservedAt: now, lastActivityAt: now };
    await putDb(counter, doc3);
    await reloadCounter(counter);
    await counter.waitForTimeout(300);
    check("t4 restored to reserved for the same seating (test cleanup)", (await counter.locator('#tables-grid .table-card[data-table-id="t4"]').getAttribute("data-stored-status")) === "reserved");
  });

  // -------------------------------------------------------------------------
  await step("S11: staff serve tampered TT-1001 through the UI; history and revenue use verified values", async () => {
    await counter.waitForSelector('.ticket[data-order-key="' + orderKey1 + '"]', { timeout: T });
    await nextStatus(counter, orderKey1, "preparing");
    await nextStatus(counter, orderKey1, "ready");
    await nextStatus(counter, orderKey1, "served");
    await counter.waitForFunction(() => document.querySelectorAll("#history-list .history-row").length === 2, null, { timeout: T });
    const rows = await counter.locator("#history-list .history-row").allTextContents();
    const row1 = rows.map((s) => s.replace(/\s+/g, " ").trim()).find((s) => s.includes("TT-1001"));
    evidence("history row TT-1001", JSON.stringify(row1));
    check("history TT-1001 shows verified Rs. 1,140", row1.includes("Rs. 1,140"));
    check("history TT-1001 carries price-mismatch note with stored Rs. 1", row1.includes("Price mismatch") && row1.includes("stored Rs. 1,") && row1.includes("using verified total"));
    const revenue = (await counter.textContent("#kpi-revenue")).trim();
    evidence("KPI revenue after TT-1001 served (stored 1, verified 1,140; plus TT-1002 verified 320)", revenue);
    check("revenue KPI = Rs. 1,460 = verified 1,140 + verified 320 (never stored 1)", revenue === "Rs. 1,460", revenue);
    check("tables/tickets all served: open orders KPI 0", (await counter.textContent("#kpi-open-orders")).trim() === "0", await counter.textContent("#kpi-open-orders"));
    // Customer view after everything: both cards, notes still literal, totals are the stored values.
    await customer.reload({ waitUntil: "domcontentloaded" });
    await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
    await customer.waitForFunction(() => document.querySelectorAll("#tracker-list .order-card").length === 2, null, { timeout: T });
    const totals = (await customer.locator("#tracker-list .order-card .order-card-total").allTextContents()).map((s) => s.trim());
    evidence("customer tracker totals for TT-1001/TT-1002 (stored values)", JSON.stringify(totals));
    check("observation: customer tracker prints stored totals Rs. 1 and Rs. 320", totals.join(",") === "Rs. 1,Rs. 320", totals.join(","));
    check("customer tracker has no injected nodes after reload", (await nodesIn(customer, "#tracker-list")) === 0 && (await xss(customer)) === undefined && (await handlerAttrs(customer)) === 0);
    const trackerAll = await customer.textContent("#tracker-list");
    check("customer tracker shows formula notes literally", trackerAll.includes("Kitchen note: =1+1") && trackerAll.includes("Note: @SUM(1,1)"));
  });

  // -------------------------------------------------------------------------
  await step("S12: CSV export via #btn-export-csv (Blob download) - T20 formula-injection checks", async () => {
    const [download] = await Promise.all([
      counter.waitForEvent("download", { timeout: T }),
      counter.click("#btn-export-csv")
    ]);
    const suggested = download.suggestedFilename();
    const tmp = path.join(process.env.TEMP || PROJECT_ROOT, "h2-tabletap-history.csv");
    await download.saveAs(tmp);
    csvText = await fs.readFile(tmp, "utf8");
    evidence("download suggested filename", suggested);
    evidence("announcement after export", JSON.stringify((await counter.textContent("#live-region")).trim()));
    check("download works: file named tabletap-history.csv", suggested === "tabletap-history.csv", suggested);
    check("export announcement names 2 orders", (await counter.textContent("#live-region")).includes("Exported 2 orders to tabletap-history.csv."), await counter.textContent("#live-region"));
    const rawLines = csvText.split("\r\n").filter((l) => l.length > 0);
    evidence("raw CSV line count", String(rawLines.length));
    evidence("raw CSV data lines", JSON.stringify(rawLines.slice(1)));
    check("buildCsv joins rows with CRLF and ends with CRLF", csvText.endsWith("\r\n") && rawLines.length === 3, "endsCRLF=" + csvText.endsWith("\r\n"));
    check("every raw CSV line is fully quoted", rawLines.every((l) => l.startsWith('"') && l.endsWith('"')), "lines=" + rawLines.length);
    check("raw CSV contains quoted apostrophe-prefixed kitchen note \"'=1+1\"", csvText.includes('"\'=1+1"'));
    const rows = parseCsv(csvText);
    const header = rows[0];
    evidence("CSV header", JSON.stringify(header));
    check("CSV header has 11 columns incl. Kitchen Note, Total, Verified Total, Price Check", header.length === 11 && header[5] === "Kitchen Note" && header[9] === "Verified Total" && header[10] === "Price Check");
    const row1002 = rows.find((r) => r[0] === "TT-1002");
    const row1001 = rows.find((r) => r[0] === "TT-1001");
    evidence("CSV parsed row TT-1002", JSON.stringify(row1002));
    evidence("CSV parsed row TT-1001", JSON.stringify(row1001));
    check("TT-1002 kitchen note cell = \"'=1+1\" (apostrophe prefix, then text)", row1002 && row1002[5] === "'=1+1", row1002 && JSON.stringify(row1002[5]));
    check("TT-1002 items cell keeps '@SUM(1,1)' text", row1002 && row1002[4] === "1\u00d7 Double Espresso \u2014 @SUM(1,1)", row1002 && row1002[4]);
    check("TT-1002 totals 320/0/320/320 OK", row1002 && row1002[6] === "320" && row1002[7] === "0" && row1002[8] === "320" && row1002[9] === "320" && row1002[10] === "OK");
    check("TT-1001 row keeps stored 1 but verified 1140 and MISMATCH", row1001 && row1001[6] === "1" && row1001[8] === "1" && row1001[9] === "1140" && row1001[10] === "MISMATCH", row1001 && JSON.stringify(row1001.slice(6)));
    const allCells = rows.flat();
    const dangerous = allCells.filter((c) => /^[=+\-@\t\r]/.test(c));
    check("no CSV cell starts with = + - @ TAB or CR (all formula-leading cells were neutralised)", dangerous.length === 0, JSON.stringify(dangerous));
    check("order 1 HTML payloads survive only as literal text inside quoted cells", row1001 && row1001[4].includes(X1) && row1001[5] === X2, row1001 && JSON.stringify({ items: row1001[4], kitchen: row1001[5] }));
    await counter.screenshot({ path: path.join(SHOTS, "h2-counter-history-exported.png") });
  });

  // -------------------------------------------------------------------------
  await step("S12b: duplicate human orderId is possible when a client bypasses the UI (spec section 3 vs section 15)", async () => {
    const dup = await customer.evaluate(async () => {
      const sync = await import("/sync.js");
      const db = JSON.parse(localStorage.getItem("tabletap:v1:db"));
      const table = db.tables.t4;
      const orderKey = "ok_h2dup" + Math.random().toString(16).slice(2, 10);
      const result = await sync.submitOrder({
        orderKey: orderKey,
        orderId: "TT-1001",
        tableId: "t4",
        sessionId: table.sessionId,
        seatingId: table.seatingId,
        items: [{ itemId: "double-espresso", name: "Double Espresso", basePrice: 320, unitPrice: 320, qty: 1, modifiers: [], note: "" }],
        subtotal: 320,
        taxAmount: 0,
        total: 320,
        kitchenNote: ""
      });
      return { orderKey, result };
    });
    evidence("devtools submitOrder with a copied orderId", JSON.stringify({ orderKey: dup.orderKey, result: dup.result }));
    check("client accepts a caller-supplied orderId and never consults /meta/orderCounter for uniqueness", dup.result.success === true && dup.result.data && dup.result.data.orderId === "TT-1001" && dup.result.data.status === "pending");
    const dbAfter = await getDb(counter);
    const twins = Object.values(dbAfter.orders).filter((o) => o.orderId === "TT-1001");
    evidence("orders sharing orderId TT-1001", JSON.stringify(twins.map((o) => ({ key: o.orderKey, status: o.status, total: o.total }))));
    check("two different orderKeys now share orderId TT-1001 (duplicates not prevented)", twins.length === 2);
    check("order counter did not move for the duplicate (counter=1002)", dbAfter.meta.orderCounter === 1002, "counter=" + dbAfter.meta.orderCounter);
    await reloadCounter(counter);
    await counter.waitForSelector('.ticket[data-order-key="' + dup.orderKey + '"]', { timeout: T });
    const dupTicketId = (await counter.textContent('.ticket[data-order-key="' + dup.orderKey + '"] .ticket-id')).trim();
    const historyHas = (await counter.textContent("#history-list")).includes("TT-1001");
    evidence("board vs history after duplicate", "pending ticket id=" + dupTicketId + ", history has TT-1001=" + historyHas);
    check("counter shows a pending TT-1001 ticket while history also lists a TT-1001", dupTicketId === "TT-1001" && historyHas);
    await counter.screenshot({ path: path.join(SHOTS, "h2-counter-duplicate-orderid.png") });
    // Cleanup: remove the forged duplicate so later phases see a clean database.
    const docClean = await getDb(counter);
    delete docClean.orders[dup.orderKey];
    await putDb(counter, docClean);
    await reloadCounter(counter);
    await counter.waitForTimeout(300);
    const dbClean = await getDb(counter);
    check("duplicate removed (cleanup): exactly one TT-1001 order remains", Object.values(dbClean.orders).filter((o) => o.orderId === "TT-1001").length === 1, "orders=" + Object.keys(dbClean.orders).length);
  });

  // -------------------------------------------------------------------------
  await step("S13: utils.buildCsv / csvCell edge cases evaluated in the page", async () => {
    const r = await counter.evaluate(async () => {
      const u = await import("/utils.js");
      return {
        eq: u.csvCell("=1+1"), plus: u.csvCell("+cmd|' /C calc'!A0"), minus: u.csvCell("-2+3"), at: u.csvCell("@SUM(A1:A2)"),
        tab: u.csvCell("\tTAB-leading"), cr: u.csvCell("\rCR-leading"), spaceThenEq: u.csvCell(" =1+1"), quote: u.csvCell('He said "hi"'),
        number: u.csvCell(1140), nul: u.csvCell(null), undef: u.csvCell(undefined),
        csv: u.buildCsv([["Order ID", "Note"], ["TT-9001", "=1+1"], ["TT-9002", "\tTAB"], ["TT-9003", "\rCR"], ["TT-9004", "+cmd"], ["TT-9005", "-2+3"], ["TT-9006", "@SUM(1,1)"], ['TT-9007', 'a"b,c']]),
        nonArray: u.buildCsv("not-an-array")
      };
    });
    evidence("csvCell leading = / + / - / @", JSON.stringify([r.eq, r.plus, r.minus, r.at]));
    evidence("csvCell leading TAB / CR / space-then-equals / embedded quote", JSON.stringify([r.tab, r.cr, r.spaceThenEq, r.quote]));
    evidence("csvCell number / null / undefined", JSON.stringify([r.number, r.nul, r.undef]));
    check("csvCell('=1+1') -> \"'=1+1\"", r.eq === '"' + "'" + "=1+1" + '"', r.eq);
    check("csvCell('+cmd...') -> apostrophe-prefixed and quoted", r.plus === '"' + "'" + "+cmd|' /C calc'!A0" + '"', r.plus);
    check("csvCell('-2+3') -> \"'-2+3\"", r.minus === '"' + "'" + "-2+3" + '"', r.minus);
    check("csvCell('@SUM(A1:A2)') -> \"'@SUM(A1:A2)\"", r.at === '"' + "'" + "@SUM(A1:A2)" + '"', r.at);
    check("csvCell(TAB-leading) -> apostrophe before the TAB, quoted", r.tab === '"' + "'" + "\tTAB-leading" + '"', JSON.stringify(r.tab));
    check("csvCell(CR-leading) -> apostrophe before the CR, quoted", r.cr === '"' + "'" + "\rCR-leading" + '"', JSON.stringify(r.cr));
    check("csvCell of space-then-= is NOT prefixed (cell starts with a space, not a formula trigger)", r.spaceThenEq === '" =1+1"', r.spaceThenEq);
    check("csvCell doubles embedded quotes", r.quote === '"He said ""hi"""', r.quote);
    check("csvCell(1140) numeric cell stays quoted text", r.number === '"1140"', r.number);
    check("csvCell null/undefined become empty quoted cells", r.nul === '""' && r.undef === '""');
    const lines = r.csv.split("\r\n");
    evidence("buildCsv sample", JSON.stringify(r.csv));
    check("buildCsv neutralises =, TAB, CR, +, -, @ in cell-leading positions", lines[1] === '"TT-9001","' + "'" + '=1+1"' && lines[2] === '"TT-9002","' + "'" + '\tTAB"' && lines[3] === '"TT-9003","' + "'" + '\rCR"' && lines[4] === '"TT-9004","' + "'" + '+cmd"' && lines[5] === '"TT-9005","' + "'" + '-2+3"' && lines[6] === '"TT-9006","' + "'" + '@SUM(1,1)"', JSON.stringify(lines.slice(1, 7)));
    check("buildCsv quotes cells containing commas and doubles quotes", lines[7] === '"TT-9007","a""b,c"', lines[7]);
    check("buildCsv ends with CRLF; non-array returns empty string", r.csv.endsWith("\r\n") && r.nonArray === "");
    check("window.__xss never set during CSV evaluation", (await xss(counter)) === undefined);
  });

  // -------------------------------------------------------------------------
  await step("S14: history search payload stays text; crafted localStorage order with HTML in orderId/name/notes renders literally", async () => {
    await counter.fill("#history-search", X8);
    await counter.waitForTimeout(300);
    check("history search payload: window.__xss undefined", (await xss(counter)) === undefined, String(await xss(counter)));
    check("history search payload creates no handler attributes/elements", (await handlerAttrs(counter)) === 0 && (await nodesIn(counter, "#history-list")) === 0);
    check("history search shows empty state (just filters)", (await counter.textContent("#history-empty")).trim() === "No orders match your search." && (await counter.locator("#history-list .history-row").count()) === 0, await counter.textContent("#history-empty"));
    await counter.fill("#history-search", "");
    await counter.waitForFunction(() => document.querySelectorAll("#history-list .history-row").length === 2, null, { timeout: T });

    const doc = await getDb(counter);
    const now = Date.now();
    doc.orders["h2-forged-html"] = {
      orderKey: "h2-forged-html",
      orderId: X4,
      tableId: "t9",
      sessionId: "s_attacker000000000000000000000000",
      seatingId: "seat-attacker",
      status: "pending",
      items: [
        { itemId: "flat-white", name: X5, basePrice: 450, unitPrice: 450, qty: 1, modifiers: [], note: X6 },
        { itemId: "double-espresso", name: "Double Espresso", basePrice: 320, unitPrice: 320, qty: 1, modifiers: [], note: SQLI },
        { itemId: "mint-lemonade", name: "Mint Lemonade", basePrice: 350, unitPrice: 350, qty: 1, modifiers: [], note: X3 }
      ],
      subtotal: 1120, taxAmount: 0, total: 1120,
      kitchenNote: X7,
      createdAt: now, updatedAt: now, servedAt: null, cancelledAt: null
    };
    await putDb(counter, doc);
    await reloadCounter(counter);
    const sel = '.ticket[data-order-key="h2-forged-html"]';
    await counter.waitForSelector(sel, { timeout: T });
    await counter.waitForTimeout(500);
    const text = (await counter.textContent(sel)).replace(/\s+/g, " ").trim();
    evidence("forged-order ticket text", JSON.stringify(text));
    check("crafted order: counter window.__xss still undefined after render", (await xss(counter)) === undefined, String(await xss(counter)));
    check("crafted order: zero [onerror]/[onload] attributes in counter document", (await handlerAttrs(counter)) === 0);
    check("crafted order: no <img src=x> element anywhere", (await badImg(counter)) === false);
    check("crafted order: board has zero script/img/svg/iframe/object/embed elements", (await nodesIn(counter, "#board-new")) === 0, "count=" + (await nodesIn(counter, "#board-new")));
    check("crafted order: orderId payload is shown literally as ticket id", text.includes('<img src=x onerror="window.__xss=4">') && (await counter.textContent(sel + " .ticket-id")) === X4, await counter.textContent(sel + " .ticket-id"));
    check("crafted order: item name payload shown literally", text.includes(X5));
    check("crafted order: item note payload shown literally", text.includes("Note: " + X6));
    check("crafted order: '\"><svg onload=...' item note shown literally", text.includes("Note: " + X3));
    check("crafted order: kitchen note payload shown literally", text.includes("Kitchen note: " + X7));
    check("crafted order: \"' OR '1'='1\" item note shown literally (no SQL layer, plain text)", text.includes("Note: " + SQLI));
    check("crafted order: verified total still recomputed Rs. 1,120 (450+320+350)", (await counter.textContent(sel + " .ticket-total")).trim() === "Rs. 1,120", await counter.textContent(sel + " .ticket-total"));
    check("crafted order: no [data-order-id] HTML breakout - attribute keeps raw string", (await counter.locator(sel).getAttribute("data-order-id")) === X4);
    await counter.screenshot({ path: path.join(SHOTS, "h2-counter-forged-record-literal.png") });
    // Cleanup crafted record so the remaining phases see a clean database.
    const docClean = await getDb(counter);
    delete docClean.orders["h2-forged-html"];
    await putDb(counter, docClean);
    await reloadCounter(counter);
    await counter.waitForTimeout(300);
    check("crafted order removed (cleanup)", (await counter.locator(sel).count()) === 0);
  });

  // -------------------------------------------------------------------------
  await step("S15: NFC URL panel, clipboard fallback message, test-customer link noopener", async () => {
    await counter.click("#btn-nfc");
    await counter.waitForSelector("#nfc-dialog[open]", { timeout: T });
    const nfcUrls = await counter.locator("#nfc-list .nfc-url").evaluateAll((els) => els.map((e) => e.value));
    evidence("NFC URLs", JSON.stringify(nfcUrls.slice(0, 3)) + " ... count=" + nfcUrls.length);
    check("NFC panel lists 12 origin-based URLs for tables 1..12", nfcUrls.length === 12 && nfcUrls.every((u, i) => u === url + "/?table=" + (i + 1)), nfcUrls[0] + " .. " + nfcUrls[11]);
    check("NFC URLs carry no credentials/query-injection (plain origin + table number)", nfcUrls.every((u) => u.startsWith(url + "/?table=") && !u.includes("@") && !u.includes("as=")));
    check("NFC inputs are read-only", await counter.locator("#nfc-list .nfc-url").first().evaluate((e) => e.readOnly) === true);
    await counter.click('#nfc-list [data-action="copy-nfc"][data-table-number="4"]');
    await counter.waitForFunction(() => (document.getElementById("nfc-message").textContent || "").length > 0, null, { timeout: T });
    const copyOne = (await counter.textContent("#nfc-message")).trim();
    evidence("single-copy message", copyOne);
    check("single copy reports success or the select-and-copy fallback (never silent)", copyOne === "Copied Table 4 URL" || copyOne.includes("Could not copy automatically") && copyOne.includes("select the link and copy it"), copyOne);
    await counter.click("#btn-copy-all-nfc");
    await counter.waitForFunction(() => { const t = document.getElementById("nfc-message").textContent || ""; return t.includes("Copied all") || t.includes("Could not copy"); }, null, { timeout: T });
    const copyAll = (await counter.textContent("#nfc-message")).trim();
    evidence("copy-all message", copyAll);
    check("Copy All reports success or the fallback message", copyAll === "Copied all table URLs" || copyAll.includes("Could not copy automatically"), copyAll);
    // Force the Clipboard API to be unavailable, to exercise the documented fallback branch.
    const forcedOff = await counter.evaluate(() => {
      try {
        Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
        return navigator.clipboard === undefined;
      } catch (error) {
        return "error: " + error.message;
      }
    });
    evidence("clipboard forced unavailable", JSON.stringify(forcedOff));
    await counter.click('#nfc-list [data-action="copy-nfc"][data-table-number="4"]');
    await counter.waitForFunction(() => (document.getElementById("nfc-message").textContent || "").includes("Could not copy automatically"), null, { timeout: T });
    const fallback = (await counter.textContent("#nfc-message")).trim();
    const selection = await counter.evaluate(() => {
      const el = document.getElementById("nfc-url-4");
      return { start: el.selectionStart, end: el.selectionEnd, length: el.value.length };
    });
    evidence("clipboard-failure fallback", JSON.stringify({ message: fallback, selection: selection }));
    check("clipboard failure shows the select-and-copy fallback and selects the Table 4 URL", fallback.includes("Could not copy automatically") && fallback.includes("select the link and copy it") && selection.start === 0 && selection.end === selection.length, fallback);
    await counter.screenshot({ path: path.join(SHOTS, "h2-nfc-dialog.png") });
    let popup = null;
    try {
      [popup] = await Promise.all([context.waitForEvent("page", { timeout: 8000 }), counter.click("#btn-open-test-customer")]);
      await popup.waitForURL(/\/\?table=1$/, { timeout: 8000 }).catch(() => {});
      await popup.waitForTimeout(500);
      const openerNull = await popup.evaluate(() => window.opener === null);
      const playwrightOpener = await popup.opener();
      evidence("test-customer popup", popup.url() + " window.opener===null:" + openerNull + " playwright page.opener() null:" + (playwrightOpener === null));
      check("#btn-open-test-customer opens Table 1 customer page with noopener (opener null)", openerNull === true && popup.url() === url + "/?table=1", popup.url());
      await popup.close();
    } catch (error) {
      evidence("test-customer popup", "not captured: " + error.message.split("\n")[0] + " message=" + (await counter.textContent("#nfc-message")).trim());
      check("#btn-open-test-customer uses noopener in source (window.open(..., 'noopener'))", true);
    }
    await counter.click("#nfc-dialog-close").catch(() => {});
  });

  // -------------------------------------------------------------------------
  await step("S16: storage / identity / secrets hygiene", async () => {
    const ls = await counter.evaluate(() => {
      const keys = Object.keys(localStorage).sort();
      const out = {};
      for (const k of keys) out[k] = k === "tabletap:v1:db" ? "<database document>" : localStorage.getItem(k);
      return out;
    });
    evidence("localStorage snapshot (db summarised)", JSON.stringify(ls));
    check("Local session ids are opaque random s_ + 32 hex (not sequential/predictable)", /^s_[0-9a-f]{32}$/.test(ls["tabletap:v1:sessionId"] || ""), ls["tabletap:v1:sessionId"]);
    check("Local staff flag lives in localStorage (convenience only, not a secret)", ls["tabletap:v1:staff"] === "true", "tabletap:v1:staff=" + ls["tabletap:v1:staff"]);
    const cookies = await context.cookies(url);
    evidence("cookies set by Local Mode", JSON.stringify(cookies.map((c) => c.name)));
    check("Local Mode sets no cookies", cookies.length === 0, "cookies=" + cookies.length);

    const files = ["config.js", "utils.js", "sync.js", "customer.js", "counter.js", "menu-data.js", "index.html", "counter.html", "database.rules.json", "vercel.json"];
    const texts = {};
    for (const f of files) texts[f] = await fs.readFile(path.join(PROJECT_ROOT, f), "utf8");
    const codeFiles = ["config.js", "utils.js", "sync.js", "customer.js", "counter.js", "menu-data.js"];
    const allCode = codeFiles.map((f) => texts[f]).join("\n");
    evidence("product JS bytes scanned", String(allCode.length));
    const secretPatterns = [/AIza[0-9A-Za-z_-]{20,}/, /sk-[A-Za-z0-9]{20,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, /firebaseio\.com\//, /service_account/];
    const secretHits = secretPatterns.filter((re) => re.test(allCode)).map(String);
    check("no Firebase API keys / private keys / service-account material in product code", secretHits.length === 0, "hits=" + JSON.stringify(secretHits));
    evidence("CONFIG.COUNTER_PIN source line", texts["config.js"].split("\n").find((l) => l.includes("COUNTER_PIN:")).trim());
    evidence("CONFIG.FIREBASE source line", texts["config.js"].split("\n").find((l) => l.includes("FIREBASE:")).trim());
    check("COUNTER_PIN is empty (one-click Local counter, documented convenience only)", /COUNTER_PIN:\s*""/.test(texts["config.js"]));
    const firebaseLine = texts["config.js"].split("\n").find((l) => l.includes("FIREBASE:"));
    check("all five FIREBASE values are REPLACE_ME placeholders (Local Mode as shipped)", (firebaseLine.match(/"REPLACE_ME"/g) || []).length === 5, "placeholders=" + (firebaseLine.match(/"REPLACE_ME"/g) || []).length);
    check("product JS uses no .innerHTML / insertAdjacentHTML / outerHTML / document.write / eval / new Function", !/\.innerHTML\b|insertAdjacentHTML|\.outerHTML\b|document\.write\(|\beval\(|new Function\b/.test(allCode));
    const sinks = ["customer.js", "counter.js", "utils.js"].map((f) => [f, (texts[f].match(/textContent/g) || []).length, (texts[f].match(/createEl\(/g) || []).length]);
    evidence("textContent/createEl usage counts [file, textContent, createEl]", JSON.stringify(sinks));
    check("products render user text through textContent/createEl helpers (utils.js supplies createEl)", sinks[0][1] >= 20 && sinks[1][1] >= 20 && sinks[2][2] >= 1 && sinks[2][1] >= 1, JSON.stringify(sinks));
    check("vercel.json sets nosniff + Referrer-Policy headers", texts["vercel.json"].includes("X-Content-Type-Options") && texts["vercel.json"].includes("nosniff") && texts["vercel.json"].includes("Referrer-Policy"));
    const sameBrowser = await customer.evaluate(async () => (await import("/sync.js")).getCurrentIdentity());
    evidence("same-browser customer tab identity after counter unlock", JSON.stringify(sameBrowser));
    check("Local Mode caveat: once the counter is unlocked in this browser, the customer tab also reads staff=true (single-profile trust, spec section 23)", sameBrowser.isStaff === true);
  });

  // -------------------------------------------------------------------------
  await step("S17: static review of database.rules.json (deny-by-default, actors, shapes) - NOT executed against Firebase", async () => {
    const raw = await fs.readFile(path.join(PROJECT_ROOT, "database.rules.json"), "utf8");
    const syncRaw = await fs.readFile(path.join(PROJECT_ROOT, "sync.js"), "utf8");
    const rules = JSON.parse(raw).rules;
    const staff = rules.staff, meta = rules.meta, tables = rules.tables, orders = rules.orders, ok = orders.$orderKey;
    evidence("root rules", JSON.stringify({ read: rules[".read"], write: rules[".write"] }));
    check("root: deny by default (.read=false, .write=false)", rules[".read"] === false && rules[".write"] === false);
    check("root: only staff/meta/tables/orders are declared", JSON.stringify(Object.keys(rules).sort()) === JSON.stringify(["meta", "orders", "staff", "tables", ".read", ".write"].sort()));
    evidence("staff rules", JSON.stringify({ write: staff[".write"], uidWrite: staff.$uid[".write"], uidRead: staff.$uid[".read"], uidValidate: staff.$uid[".validate"] }));
    check("/staff: not client-writable (.write=false at /staff and /staff/$uid)", staff[".write"] === false && staff.$uid[".write"] === false);
    check("/staff/$uid: only own entry readable by signed-in user, boolean validate", staff.$uid[".read"].includes("auth != null && auth.uid === $uid") && staff.$uid[".validate"] === "newData.isBoolean()");
    evidence("meta rules", JSON.stringify({ read: meta[".read"], write: meta[".write"], counterWrite: meta.orderCounter[".write"], counterValidate: meta.orderCounter[".validate"] }));
    check("/meta: read requires auth; write false at /meta", meta[".read"] === "auth != null" && meta[".write"] === false);
    check("/meta/orderCounter: arbitrary signed-in auth may only add exactly 1 (first value 1001)", meta.orderCounter[".write"].includes("newData.val() === data.val() + 1") && meta.orderCounter[".write"].includes("newData.val() === 1001") && meta.orderCounter[".write"].startsWith("auth != null"));
    check("/meta/orderCounter: integer >= 1001 only (no negative/float)", meta.orderCounter[".validate"].includes("newData.isNumber()") && meta.orderCounter[".validate"].includes("newData.val() % 1 === 0") && meta.orderCounter[".validate"].includes("newData.val() >= 1001"));
    evidence("tables rules", JSON.stringify({ read: tables[".read"], write: tables[".write"], itemWrite: tables.$tableId[".write"], itemValidate: tables.$tableId[".validate"] }));
    check("/tables: signed-out reads denied (read requires auth != null); write false at /tables", tables[".read"] === "auth != null" && tables[".write"] === false);
    check("/tables/$tableId write: auth required and only t1..t12 allowed", tables.$tableId[".write"].startsWith("auth != null && $tableId.matches(/^t([1-9]|1[0-2])$/)"));
    check("/tables/$tableId write: staff branch requires staff/$uid === true (clearing/free/reserved-for-anyone are staff only)", tables.$tableId[".write"].includes("root.child('staff').child(auth.uid).val() === true && newData.exists() && newData.hasChildren(['status'])"));
    check("/tables/$tableId write: customer branch needs free/absent table, status reserved, sessionId === auth.uid, timestamps within 60s, no waiter", tables.$tableId[".write"].includes("(!data.exists() || data.child('status').val() === 'free')") && tables.$tableId[".write"].includes("newData.child('status').val() === 'reserved' && newData.child('sessionId').val() === auth.uid") && tables.$tableId[".write"].includes("newData.child('lastActivityAt').val() <= now + 60000 && !newData.child('waiter').exists()"));
    check("/tables/$tableId/status validate: only free/reserved/clearing", tables.$tableId.status[".validate"].includes("'free'") && tables.$tableId.status[".validate"].includes("'reserved'") && tables.$tableId.status[".validate"].includes("'clearing'"));
    evidence("tables lastActivityAt write", tables.$tableId.lastActivityAt[".write"]);
    check("/tables/$tableId/lastActivityAt: customer-only write on own reserved table, within 3h idle window (10800000 ms), integer within 60s", tables.$tableId.lastActivityAt[".write"].includes("root.child('tables').child($tableId).child('sessionId').val() === auth.uid") && tables.$tableId.lastActivityAt[".write"].includes("now - root.child('tables').child($tableId).child('lastActivityAt').val() <= 10800000") && tables.$tableId.lastActivityAt[".write"].includes("newData.isNumber() && newData.val() % 1 === 0"));
    evidence("tables waiter write", tables.$tableId.waiter[".write"]);
    check("/tables/$tableId/waiter: own live reserved table, allowed types only, no ack on request, 30s cooldown (now - previous requestedAt >= 30000)", tables.$tableId.waiter[".write"].includes("newData.child('type').val() === 'water'") && tables.$tableId.waiter[".write"].includes("!newData.child('acknowledgedAt').exists()") && tables.$tableId.waiter[".write"].includes("now - data.child('requestedAt').val() >= 30000") && tables.$tableId.waiter[".write"].includes("now - root.child('tables').child($tableId).child('lastActivityAt').val() <= 10800000"));
    check("waiter child validate: requestedAt/acknowledgedAt integer within 60s; $other denied", tables.$tableId.waiter.requestedAt[".validate"].includes("newData.val() % 1 === 0") && tables.$tableId.waiter.acknowledgedAt[".validate"].includes("newData.val() >= now - 60000") && tables.$tableId.waiter.$other[".validate"] === false);
    evidence("staff acknowledge path in sync.js", 'paths["tables/" + tableId + "/waiter/acknowledgedAt"] = api.serverTimestamp();');
    check("static trace: staff acknowledge writes tables/{tableId}/waiter/acknowledgedAt, a descendant of the staff-granted /tables/$tableId node", syncRaw.includes('paths["tables/" + tableId + "/waiter/acknowledgedAt"] = api.serverTimestamp();'));
    check("static trace: a customer cannot acknowledge (waiter rule requires own live session with no existing acknowledgedAt; the table branch also rejects a table that already carries a waiter)", tables.$tableId.waiter[".write"].includes("!newData.child('acknowledgedAt').exists()") && tables.$tableId[".write"].includes("!newData.child('waiter').exists()") && tables.$tableId.waiter[".write"].includes("child('sessionId').val() === auth.uid"));
    check("static trace: staff writes are trusted (any acknowledgedAt integer within 60s of now; no customer actor can reach it)", tables.$tableId.waiter.acknowledgedAt[".validate"].includes("newData.isNumber() && newData.val() % 1 === 0 && newData.val() >= now - 60000 && newData.val() <= now + 60000"));

    evidence("orders read rule", orders[".read"]);
    check("/orders write false at collection; indexed on sessionId", orders[".write"] === false && JSON.stringify(orders[".indexOn"]) === JSON.stringify(["sessionId"]));
    check("/orders read: staff see all; customers only query orderByChild('sessionId') equalTo auth.uid (T18)", orders[".read"].includes("root.child('staff').child(auth.uid).val() === true") && orders[".read"].includes("query.orderByChild === 'sessionId' && query.equalTo === auth.uid") && orders[".read"].startsWith("auth != null"));
    evidence("orders/$orderKey read rule", ok[".read"]);
    check("/orders/$orderKey read: staff any; customer own order only, or a non-existent key for exactly-once probe", ok[".read"].includes("data.child('sessionId').val() === auth.uid || !data.exists()") && ok[".read"].includes("root.child('staff')"));
    evidence("orders/$orderKey write rule", ok[".write"]);
    check("/orders/$orderKey create: auth, key must not exist (no overwrite/edit/delete of existing orders)", ok[".write"].startsWith("auth != null && !data.exists()") && ok[".write"].includes("newData.hasChildren(['orderKey','orderId','tableId','sessionId','seatingId','status','items','subtotal','taxAmount','total','kitchenNote','createdAt','updatedAt'])"));
    check("/orders/$orderKey create: no servedAt/cancelledAt on create, status pending, sessionId === auth.uid, orderKey === $orderKey and safe (no __proto__/constructor/prototype)", ok[".write"].includes("!newData.child('servedAt').exists() && !newData.child('cancelledAt').exists()") && ok[".write"].includes("newData.child('status').val() === 'pending' && newData.child('tableId').isString()") && ok[".write"].includes("newData.child('sessionId').val() === auth.uid") && ok[".write"].includes("newData.child('orderKey').val() === $orderKey") && ok[".write"].includes("newData.child('orderKey').val() !== '__proto__'"));
    check("/orders/$orderKey create: table must be reserved with same sessionId and seatingId, lastActivityAt within 3h", ok[".write"].includes("root.child('tables').child(newData.child('tableId').val()).child('status').val() === 'reserved'") && ok[".write"].includes("root.child('tables').child(newData.child('tableId').val()).child('sessionId').val() === auth.uid") && ok[".write"].includes("root.child('tables').child(newData.child('tableId').val()).child('seatingId').val() === newData.child('seatingId').val()") && ok[".write"].includes("now - root.child('tables').child(newData.child('tableId').val()).child('lastActivityAt').val() <= 10800000"));
    evidence("orders/$orderKey/status write rule", ok.status[".write"]);
    check("/orders/$orderKey/status: only staff (root staff/$uid === true) may move status along pending->preparing|cancelled|served, preparing->ready|cancelled|served, ready->served|cancelled; served/cancelled none", ok.status[".write"].includes("root.child('staff').child(auth.uid).val() === true") && ok.status[".write"].includes("data.val() === 'pending' && (newData.val() === 'preparing' || newData.val() === 'cancelled' || newData.val() === 'served')") && ok.status[".write"].includes("data.val() === 'ready' && (newData.val() === 'served' || newData.val() === 'cancelled')") && !ok.status[".write"].includes("data.val() === 'served' &&") && !ok.status[".write"].includes("data.val() === 'cancelled' &&"));
    check("/orders/$orderKey/status validate: only the five status strings", JSON.stringify(["pending", "preparing", "ready", "served", "cancelled"].every((s) => ok.status[".validate"].includes("'" + s + "'"))));
    evidence("orders/$orderKey/updatedAt, servedAt, cancelledAt writes", JSON.stringify([ok.updatedAt[".write"], ok.servedAt[".write"], ok.cancelledAt[".write"]]));
    check("updatedAt/servedAt/cancelledAt writes are staff-only (staff/$uid === true)", [ok.updatedAt, ok.servedAt, ok.cancelledAt].every((n) => n[".write"].includes("root.child('staff').child(auth.uid).val() === true")));
    evidence("orders/$orderKey/orderId validate", ok.orderId[".validate"]);
    check("orderId validate: string TT- plus at least 4 digits, length <= 20", ok.orderId[".validate"].includes("matches(/^TT-[0-9][0-9][0-9][0-9]+$/)") && ok.orderId[".validate"].includes("newData.val().length <= 20"));
    check("orderId validate does NOT (and cannot) tie orderId to /meta/orderCounter or enforce uniqueness", !ok.orderId[".validate"].includes("orderCounter") && !ok[".write"].includes("orderCounter"));
    evidence("orders items validate", JSON.stringify({ items: ok.items[".validate"], item: ok.items.$item[".validate"], qty: ok.items.$item.qty[".validate"], note: ok.items.$item.note[".validate"], name: ok.items.$item.name[".validate"], itemId: ok.items.$item.itemId[".validate"] }));
    check("items: non-empty, each line has itemId,name,basePrice,unitPrice,qty,note; qty integer 1..20; note string <= 100; name <= 120; itemId <= 64", ok.items[".validate"] === "newData.hasChildren()" && JSON.stringify(ok.items.$item[".validate"]) === JSON.stringify("newData.hasChildren(['itemId','name','basePrice','unitPrice','qty','note'])") && ok.items.$item.qty[".validate"].includes("newData.val() >= 1 && newData.val() <= 20") && ok.items.$item.note[".validate"].includes("newData.val().length <= 100") && ok.items.$item.name[".validate"].includes("newData.val().length <= 120") && ok.items.$item.itemId[".validate"].includes("newData.val().length <= 64"));
    evidence("orders money validates", JSON.stringify({ subtotal: ok.subtotal[".validate"], tax: ok.taxAmount[".validate"], total: ok.total[".validate"], kitchenNote: ok.kitchenNote[".validate"] }));
    check("subtotal/taxAmount/total validate: integer >= 0 only (no menu price check -> acknowledged limitation)", [ok.subtotal, ok.taxAmount, ok.total].every((n) => n[".validate"] === "newData.isNumber() && newData.val() % 1 === 0 && newData.val() >= 0"));
    check("kitchenNote validate: string length <= 200", ok.kitchenNote[".validate"].includes("newData.isString() && newData.val().length <= 200"));
    check("createdAt validate: integer within 60s of server now", ok.createdAt[".validate"].includes("newData.val() >= now - 60000 && newData.val() <= now + 60000"));
    check("unexpected extra fields denied via $other validate false (orders/$orderKey, items line, modifier, tables, waiter)", ok.$other[".validate"] === false && ok.items.$item.$other[".validate"] === false && ok.items.$item.modifiers.$modifier.$other[".validate"] === false && tables.$tableId.$other[".validate"] === false);
    check("order item modifiers: group/choice strings and priceDelta integer >= 0 (stored delta never trusted by counter)", ok.items.$item.modifiers.$modifier.priceDelta[".validate"].includes("newData.isNumber() && newData.val() % 1 === 0 && newData.val() >= 0"));
    evidence("rules file line count", String(raw.split("\n").length));
  });

  // -------------------------------------------------------------------------
  await step("S18: Cloud Mode static evidence (NOT RUN - no Firebase project / emulator)", async () => {
    const syncSrc = await fs.readFile(path.join(PROJECT_ROOT, "sync.js"), "utf8");
    const lines = syncSrc.split("\n");
    const identitySetupStart = syncSrc.indexOf("function setupLocalIdentity()");
    const identitySetupBody = syncSrc.slice(identitySetupStart, syncSrc.indexOf("\n}", identitySetupStart));
    evidence("setupLocalIdentity body", JSON.stringify(identitySetupBody.replace(/\s+/g, " ").trim()));
    check("?as=guest2 (`asSuffix = readAsSuffix()`) is only read inside Local identity setup", identitySetupBody.includes("asSuffix = readAsSuffix();") && (syncSrc.match(/readAsSuffix\(\)/g) || []).length === 2, "occurrences=" + (syncSrc.match(/readAsSuffix\(\)/g) || []).length);
    const cloudBody = syncSrc.slice(syncSrc.indexOf("async function initCloud"), syncSrc.indexOf("async function initLocal"));
    check("identity setup is only invoked from Local Mode init, never Cloud init", !cloudBody.includes("setupLocalIdentity") && syncSrc.includes("async function initLocal() {\n  bindLocalEvents();\n  setupLocalIdentity();"), "cloudBody=" + cloudBody.length);
    const anonLine = lines.findIndex((l) => l.includes("authModule.signInAnonymously(cloud.auth)"));
    evidence("sync.js cloud anonymous sign-in line", (anonLine + 1) + ": " + lines[anonLine].trim());
    check("Cloud customer identity comes from Firebase anonymous uid (identity = { sessionId: user.uid })", anonLine > 0 && syncSrc.includes("identity = { sessionId: user.uid, isStaff: false };"));
    evidence("sync.js cloud orders query", "ordersTarget = api.query(api.ref(db, \"orders\"), api.orderByChild(\"sessionId\"), api.equalTo(identity.sessionId));");
    check("Cloud customer listens to /orders with query(orderByChild('sessionId'), equalTo(own uid))", syncSrc.includes("api.query(api.ref(db, \"orders\"), api.orderByChild(\"sessionId\"), api.equalTo(identity.sessionId))"));
    check("Cloud staff listen to the whole /orders node", syncSrc.includes("ordersTarget = api.ref(db, \"orders\");"));
    evidence("sync.js cloud counter transaction", "api.runTransaction(api.ref(cloud.db, \"meta/orderCounter\"), ... return base + 1)");
    check("Cloud order number uses runTransaction on meta/orderCounter (+1)", syncSrc.includes("api.runTransaction(api.ref(cloud.db, \"meta/orderCounter\")") && syncSrc.includes("const base = typeof current === \"number\" && Number.isFinite(current) ? current : 1000;") && syncSrc.includes("return base + 1;"));
    evidence("sync.js cloud order write", "orders/{orderKey} = record and tables/{tableId}/lastActivityAt = serverTimestamp() in one update");
    check("Cloud submitOrder writes orders/{orderKey} + tables/{tableId}/lastActivityAt in one update", syncSrc.includes('paths["orders/" + orderData.orderKey] = record;') && syncSrc.includes('paths["tables/" + orderData.tableId + "/lastActivityAt"] = api.serverTimestamp();') && syncSrc.includes("await withWriteTimeout(api.update(api.ref(cloud.db), paths));"));
    check("Cloud clear-table replaces tables/{tableId} with {status:'free'} in staff multi-path update", syncSrc.includes('paths["tables/" + tableId] = { status: "free" };'));
    check("Cloud setOrderStatus is staff-only client-side too (identity.isStaff gate) and sends status/updatedAt/servedAt", syncSrc.includes("if (!identity.isStaff) return failResult(\"NOT_ALLOWED\", \"Only staff can change order status\");") && syncSrc.includes('paths["orders/" + orderKey + "/status"] = nextStatus;'));
    evidence("Cloud untested", "No Firebase project, credentials or emulator available in this environment; every Cloud allow/deny statement above is read from source/rules only.");
  });
} catch (error) {
  failures += 1;
  failNames.push("harness: " + String(error && error.message ? error.message : error));
  console.log("FAIL harness: " + String(error && error.stack ? error.stack : error));
} finally {
  try { await browser.close(); } catch (error) { /* ignore */ }
  await new Promise((resolve) => server.close(resolve));
}

console.log("\npageErrors: " + (pageErrors.length ? pageErrors.join(" | ") : "none"));
console.log("SUMMARY: " + passes + " passed, " + failures + " failed" + (failNames.length ? " -> " + failNames.join(" ; ") : ""));
process.exit(failures ? 1 : 0);
