#!/usr/bin/env node
// TableTap v5 — T1 Flow Tester: real browser flows against the real pages in Local Mode.
// Owner: T1 (tester). This file is a TEST artifact only; it never edits product files.
//
// Run:  node tests/t1-flow.test.mjs
// Needs: Node 18+, Google Chrome installed, the cached Playwright package
//        (TABLETAP_PLAYWRIGHT overrides the path). No npm install, no downloads.
//
// Design notes:
//  - One headless Chrome, one static server on 127.0.0.1:<ephemeral port> (tests/serve.mjs).
//  - Every test gets its OWN fresh browser contexts, so localStorage / the Local Mode database
//    starts empty for each test and one failure cannot leak into another.
//  - "Same customer, second tab" uses the SAME context (same localStorage == same identity).
//  - "Second customer" uses ?as=guest2 (separate stored identity) in the same context, or a new context.
//  - Each test runs under its own budget; a thrown error / timeout is reported as a FAIL for that
//    test only and never prevents the rest of the suite from running.
//  - Exit code 0 only when no check FAILed and the harness itself did not fail.

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { startServer, PROJECT_ROOT } from "./serve.mjs";

const require = createRequire(import.meta.url);
const PLAYWRIGHT = process.env.TABLETAP_PLAYWRIGHT
  || path.join(process.env.LOCALAPPDATA || "", "npm-cache", "_npx", "0b9ff77863cb6e9f", "node_modules", "playwright");
const pw = require(PLAYWRIGHT);

const T = Number(process.env.TABLETAP_T1_TIMEOUT || 15000); // default per-wait timeout (15 s)
const CART_PREFIX = "tabletap:v1:cart:";

let browser = null;
let server = null;
let baseUrl = "";
const results = [];
const pageLabels = new WeakMap();
let pagesWatched = 0;

/* ------------------------------------------------------------------ */
/* Small DOM / storage helpers                                         */
/* ------------------------------------------------------------------ */

const txt = async (page, sel) => ((await page.textContent(sel)) || "").trim();
const attr = (page, sel, name) => page.getAttribute(sel, name);
const count = (page, sel) => page.locator(sel).count();

function waitText(page, sel, expected, timeout = T) {
  return page.waitForFunction(({ sel, expected }) => {
    const el = document.querySelector(sel);
    return !!el && (el.textContent || "").trim() === expected;
  }, { sel, expected }, { timeout });
}

function waitReviewClosed(page) {
  return page.waitForFunction(() => !document.getElementById("review-sheet").open, null, { timeout: T });
}

const readDb = (page) => page.evaluate(() => {
  const raw = localStorage.getItem("tabletap:v1:db");
  try { return raw === null ? null : JSON.parse(raw); } catch (e) { return { __parseError: String(e) }; }
});

const storageKeys = (page, prefix) => page.evaluate((prefix) => {
  const out = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!prefix || k.startsWith(prefix)) out[k] = localStorage.getItem(k);
  }
  return out;
}, prefix);

// Minimal RFC4180-style parser used only to inspect the exported CSV in T20.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; } else { quoted = false; i += 1; }
      } else { cell += ch; i += 1; }
    } else if (ch === '"') { quoted = true; i += 1; }
    else if (ch === ",") { row.push(cell); cell = ""; i += 1; }
    else if (ch === "\r") { i += 1; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i += 1; }
    else { cell += ch; i += 1; }
  }
  if (cell.length > 0 || row.length > 0) { row.push(cell); rows.push(row); }
  return rows;
}

/* ------------------------------------------------------------------ */
/* Console / pageerror / dialog watcher                               */
/* ------------------------------------------------------------------ */

function watch(page, rec) {
  if (pageLabels.has(page)) return;
  const label = rec.id + "-p" + (++rec.pageSeq);
  pageLabels.set(page, label);
  pagesWatched += 1;
  page.on("pageerror", (e) => rec.logs.push({ kind: "pageerror", label, text: String((e && e.message) || e) }));
  page.on("console", (msg) => {
    if (msg.type() === "error") rec.logs.push({ kind: "console", label, text: msg.text() });
  });
  // Any alert()/confirm()/prompt() fired by page scripts lands here; tests can assert it never did.
  page.on("dialog", async (d) => {
    rec.dialogs.push(d.message());
    try { await d.dismiss(); } catch { /* already closed */ }
  });
  // Also catch unhandled rejections that Playwright surfaces as pageerror only sometimes.
  page.on("crash", () => rec.logs.push({ kind: "pageerror", label, text: "PAGE CRASHED" }));
}

/* ------------------------------------------------------------------ */
/* Test runner                                                         */
/* ------------------------------------------------------------------ */

async function run(id, title, fn, budgetMs = 70000) {
  const rec = {
    id, title, checks: [], logs: [], ignoredLabels: new Set(), pageSeq: 0, dialogs: [], fail: null, ms: 0
  };
  results.push(rec);
  const started = Date.now();
  const owned = [];
  let timer = null;

  const h = {
    check(name, cond, extra = "") {
      rec.checks.push({ ok: Boolean(cond), name, extra: String(extra === undefined || extra === null ? "" : extra) });
    },
    async newContext(opts = {}) {
      const ctx = await browser.newContext({
        viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, ...opts
      });
      ctx.setDefaultTimeout(T);
      ctx.setDefaultNavigationTimeout(T);
      ctx.on("page", (p) => { if (!pageLabels.has(p)) watch(p, rec); });
      owned.push(ctx);
      return ctx;
    },
    async newPage(ctx) {
      const p = await ctx.newPage();
      if (!pageLabels.has(p)) watch(p, rec);
      return p;
    },
    ignoreLogs(page) {
      const label = pageLabels.get(page);
      if (label) rec.ignoredLabels.add(label);
    }
  };

  const work = Promise.resolve().then(() => fn(rec, h));
  work.catch(() => { /* handled through the race below */ });
  try {
    await Promise.race([
      work,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("per-test budget " + budgetMs + " ms exceeded")), budgetMs); })
    ]);
  } catch (e) {
    rec.fail = String((e && e.message) || e).split("\n").slice(0, 4).join(" | ");
  } finally {
    if (timer) clearTimeout(timer);
    for (const ctx of owned) { try { await ctx.close(); } catch { /* ignore */ } }
  }
  rec.ms = Date.now() - started;
  if (rec.fail) rec.checks.push({ ok: false, name: "flow ran to completion without exception/timeout", extra: rec.fail });
  for (const c of rec.checks) {
    console.log((c.ok ? "PASS" : "FAIL") + " [" + rec.id + "] " + c.name + (c.extra ? " — " + c.extra : ""));
  }
  const unignored = rec.logs.filter((l) => !rec.ignoredLabels.has(l.label));
  for (const l of unignored) console.log("  LOG [" + rec.id + " " + l.label + "] " + l.kind + ": " + l.text.replace(/\s+/g, " ").slice(0, 320));
  console.log("---- [" + rec.id + "] done in " + rec.ms + " ms (" + rec.checks.filter((c) => c.ok).length + " passed, " + rec.checks.filter((c) => !c.ok).length + " failed) ----");
}

/* ------------------------------------------------------------------ */
/* Shared page helpers                                                 */
/* ------------------------------------------------------------------ */

async function openCustomer(ctx, h, query) {
  const page = await h.newPage(ctx);
  await page.goto(baseUrl + "/?" + query, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#view-session:not([hidden])", { timeout: T });
  return page;
}

async function openCounter(ctx, h) {
  const page = await h.newPage(ctx);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(baseUrl + "/counter.html", { waitUntil: "domcontentloaded" });
  // Local Mode remembers the staff flag: a second counter tab in the same context opens the
  // counter directly instead of showing the sign-in view.
  await page.waitForFunction(() => {
    const login = document.getElementById("view-login");
    const counter = document.getElementById("view-counter");
    return (login && !login.hidden) || (counter && !counter.hidden);
  }, null, { timeout: T });
  if (await page.isVisible("#view-login")) await page.click("#btn-login");
  await page.waitForSelector("#view-counter:not([hidden])", { timeout: T });
  return page;
}

// Opens an item's sheet by title, optionally fills note / picks a modifier, clicks Add to Order.
async function addViaSheet(page, itemId, { note = "", size = "" } = {}) {
  await page.click('#menu-list .menu-card[data-item-id="' + itemId + '"] .menu-card-title');
  await page.waitForSelector("#item-sheet[open]", { timeout: T });
  if (size) await page.check('#item-modifiers input[type="radio"][value="' + size + '"]');
  if (note) await page.fill("#item-note", note);
  await page.click("#item-add-btn");
  await page.waitForFunction(() => !document.getElementById("item-sheet").open, null, { timeout: T });
}

// Confirm the already-open review sheet (optional kitchen note) and wait for n tracker cards.
async function confirmReview(page, expectedCards, kitchenNote = null) {
  if (kitchenNote !== null) await page.fill("#review-kitchen-note", kitchenNote);
  await page.click("#btn-confirm-send");
  await page.waitForFunction((n) => document.querySelectorAll("#tracker-list .order-card").length === n, expectedCards, { timeout: T });
}

// Staff moves one ticket pending -> preparing -> ready -> served through the real buttons.
async function advanceToServed(counter, orderId) {
  await counter.waitForSelector('#board-new .ticket[data-order-id="' + orderId + '"]', { timeout: T });
  await counter.click('#board-new .ticket[data-order-id="' + orderId + '"] [data-action="next-status"]');
  await counter.waitForSelector('#board-preparing .ticket[data-order-id="' + orderId + '"]', { timeout: T });
  await counter.click('#board-preparing .ticket[data-order-id="' + orderId + '"] [data-action="next-status"]');
  await counter.waitForSelector('#board-ready .ticket[data-order-id="' + orderId + '"]', { timeout: T });
  await counter.click('#board-ready .ticket[data-order-id="' + orderId + '"] [data-action="next-status"]');
  await counter.waitForSelector('#history-list .history-row[data-order-id="' + orderId + '"][data-status="served"]', { timeout: T });
}

// ==== END HELPERS ==== do not remove

/* ================================================================== */
/* TESTS                                                              */
/* ================================================================== */

// Every flow is registered inside this function and executed after the browser+server are up.
async function runAllTests() {

/* ---------- T01: empty cart locks Begin Order ---------- */
await run("T01", "Empty cart keeps Begin Order locked", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  const label = await txt(page, "#header-table");
  h.check("T01 session view open for Table 5", label === "Table 5", label);
  h.check("T01 Begin Order button disabled", await page.isDisabled("#btn-begin-order"));
  h.check("T01 Begin Order label asks for an item", (await txt(page, "#btn-begin-order")).includes("Select at least 1 item"), await txt(page, "#btn-begin-order"));
  h.check("T01 cart shows 0 items", (await txt(page, "#cart-count")) === "0 items", await txt(page, "#cart-count"));
  h.check("T01 tracker shows the empty state", await page.isVisible("#tracker-empty"));
  const db = await readDb(page);
  h.check("T01 table t5 reserved in DB", Boolean(db && db.tables && db.tables.t5 && db.tables.t5.status === "reserved"), JSON.stringify(db && db.tables && db.tables.t5));
});

/* ---------- T02: add then remove unlocks then locks; sheet closes ---------- */
await run("T02", "Add one item, remove it: unlock then lock; review sheet closes at 0", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await addViaSheet(page, "flat-white");
  h.check("T02 Begin Order enabled after one item", !(await page.isDisabled("#btn-begin-order")), await txt(page, "#btn-begin-order"));
  h.check("T02 cart bar shows 1 item", (await txt(page, "#cart-count")) === "1 item", await txt(page, "#cart-count"));
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  h.check("T02 review sheet lists one line", (await count(page, "#review-lines .review-line")) === 1, String(await count(page, "#review-lines .review-line")));
  await page.click('#review-lines .review-line [data-action="review-dec"]');
  await waitReviewClosed(page);
  h.check("T02 review sheet closes when the last line is removed", !(await page.evaluate(() => document.getElementById("review-sheet").open)));
  h.check("T02 Begin Order disabled again", await page.isDisabled("#btn-begin-order"));
  h.check("T02 cart bar back to 0 items", (await txt(page, "#cart-count")) === "0 items", await txt(page, "#cart-count"));

  // Simple (no-modifier) item: the card itself carries the −/+ stepper and − removes the line.
  await page.click('#menu-list .menu-card[data-item-id="double-espresso"] [data-action="menu-add"]');
  await page.waitForFunction(() => (document.getElementById("cart-count").textContent || "").trim() === "1 item", null, { timeout: T });
  h.check("T02 simple item card shows its stepper after adding", (await count(page, '.menu-card[data-item-id="double-espresso"] .menu-stepper')) === 1);
  h.check("T02 Begin Order re-enabled for the simple item", !(await page.isDisabled("#btn-begin-order")));
  await page.click('.menu-card[data-item-id="double-espresso"] .menu-stepper [data-action="menu-dec"]');
  await page.waitForFunction(() => (document.getElementById("cart-count").textContent || "").trim() === "0 items", null, { timeout: T });
  h.check("T02 card stepper − removed the last item", (await txt(page, "#cart-count")) === "0 items");
  h.check("T02 Begin Order locked after card removal", await page.isDisabled("#btn-begin-order"));
  h.check("T02 card returns to a + Add button", (await count(page, '.menu-card[data-item-id="double-espresso"] [data-action="menu-add"]')) === 1);
});

/* ---------- T03: free table becomes reserved; identity + counter agree ---------- */
await run("T03", "Tapping a free table reserves it; DB and counter show it", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  h.check("T03 header badge says Reserved", (await txt(page, "#header-status-badge")) === "Reserved", await txt(page, "#header-status-badge"));
  const db = await readDb(page);
  const table = db && db.tables ? db.tables.t5 : null;
  const sessionId = await page.evaluate(() => localStorage.getItem("tabletap:v1:sessionId"));
  h.check("T03 DB t5 stored status reserved", Boolean(table && table.status === "reserved"), JSON.stringify(table));
  h.check("T03 DB t5 seat matches identity sessionId", Boolean(table && table.sessionId && table.sessionId === sessionId), (table && table.sessionId) + " vs " + sessionId);
  h.check("T03 DB t5 has a seatingId", Boolean(table && typeof table.seatingId === "string" && table.seatingId.length > 0), table && table.seatingId);
  h.check("T03 DB t5 has reservedAt timestamp", Boolean(table && Number.isFinite(Number(table.reservedAt)) && Number(table.reservedAt) > 0), table && table.reservedAt);

  const counter = await openCounter(ctx, h);
  const card = '#tables-grid .table-card[data-table-id="t5"]';
  await counter.waitForSelector(card, { timeout: T });
  h.check("T03 counter card exists for Table 5", (await count(counter, card)) === 1);
  h.check("T03 counter card stored status is reserved", (await attr(counter, card, "data-stored-status")) === "reserved", await attr(counter, card, "data-stored-status"));
  h.check("T03 counter card derived status is reserved", (await attr(counter, card, "data-status")) === "reserved", await attr(counter, card, "data-status"));
  h.check("T03 counter badge text says Reserved", (await txt(counter, card + " .badge-status")) === "Reserved", await txt(counter, card + " .badge-status"));
  h.check("T03 counter KPI counts one occupied table", (await txt(counter, "#kpi-occupied")) === "1", await txt(counter, "#kpi-occupied"));
});

/* ---------- T06: refresh mid-cart keeps table + cart ---------- */
await run("T06", "Refresh mid-cart keeps the table and the cart", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await addViaSheet(page, "flat-white", { size: "Large", note: "no ice" });
  const dbBefore = await readDb(page);
  const seatingBefore = dbBefore.tables.t5.seatingId;
  const cartKeys = await storageKeys(page, CART_PREFIX);
  const cartKey = Object.keys(cartKeys)[0] || "";
  h.check("T06 cart persisted under sessionId:seatingId key", cartKey.includes(seatingBefore), cartKey || "(no cart key)");

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#view-session:not([hidden])", { timeout: T });
  h.check("T06 still the session view after reload", (await txt(page, "#header-table")) === "Table 5");
  h.check("T06 cart bar still shows 1 item", (await txt(page, "#cart-count")) === "1 item", await txt(page, "#cart-count"));
  h.check("T06 Begin Order still enabled", !(await page.isDisabled("#btn-begin-order")));
  const dbAfter = await readDb(page);
  h.check("T06 same seating (no silent re-reserve)", dbAfter.tables.t5.seatingId === seatingBefore, seatingBefore + " -> " + dbAfter.tables.t5.seatingId);
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  const lineText = await txt(page, "#review-lines .review-line");
  h.check("T06 restored line keeps the Large modifier", lineText.includes("Large"), lineText);
  h.check("T06 restored line keeps the item note", lineText.includes("no ice"), lineText);
});

/* ---------- T07: same URL in a new tab of the same context resumes ---------- */
await run("T07", "A second tab (same customer) resumes the seating without lock-out", async (rec, h) => {
  const ctx = await h.newContext();
  const pageA = await openCustomer(ctx, h, "table=5");
  await addViaSheet(pageA, "flat-white");
  const db = await readDb(pageA);
  const seating = db.tables.t5.seatingId;

  const pageB = await h.newPage(ctx);
  await pageB.goto(baseUrl + "/?table=5", { waitUntil: "domcontentloaded" });
  await pageB.waitForSelector("#view-session:not([hidden])", { timeout: T });
  h.check("T07 second tab opens the same table session", (await txt(pageB, "#header-table")) === "Table 5", await txt(pageB, "#header-table"));
  h.check("T07 second tab shows no in-use lock-out", !(await pageB.isVisible("#view-in-use")));
  h.check("T07 second tab sees the same seating cart", (await txt(pageB, "#cart-count")) === "1 item", await txt(pageB, "#cart-count"));
  const dbB = await readDb(pageB);
  h.check("T07 second tab kept the same seatingId", Boolean(dbB && dbB.tables.t5.seatingId === seating), seating + " -> " + (dbB && dbB.tables.t5.seatingId));
  h.check("T07 first tab is still in its session view", await pageA.isVisible("#view-session"));
});

/* ---------- T08: second customer (?as=guest2) sees Table in use + picker ---------- */
await run("T08", "Second customer sees Table 4 in use, then the 12-card picker", async (rec, h) => {
  const ctx = await h.newContext();
  const owner = await openCustomer(ctx, h, "table=4");
  const ownerSession = await owner.evaluate(() => localStorage.getItem("tabletap:v1:sessionId"));

  const guest = await h.newPage(ctx);
  guest.setDefaultTimeout(T);
  await guest.goto(baseUrl + "/?table=4&as=guest2", { waitUntil: "domcontentloaded" });
  await guest.waitForSelector("#view-in-use:not([hidden])", { timeout: T });
  const message = await txt(guest, "#in-use-message");
  h.check("T08 guest sees 'Table 4 is currently in use'", message === "Table 4 is currently in use", message);
  h.check("T08 guest sees 'Ask staff to clear it.'", await guest.isVisible("#view-in-use p.muted"), await txt(guest, "#view-in-use p.muted"));
  h.check("T08 Pick Another Table is available", await guest.isVisible("#btn-pick-another"));
  const guestSession = await guest.evaluate(() => localStorage.getItem("tabletap:v1:sessionId:guest2"));
  h.check("T08 guest2 has its own identity", Boolean(guestSession && guestSession !== ownerSession), (guestSession || "none") + " vs " + ownerSession);

  await guest.click("#btn-pick-another");
  await guest.waitForSelector("#view-picker:not([hidden])", { timeout: T });
  h.check("T08 picker shows 12 table cards", (await count(guest, "#picker-list button.picker-card")) === 12, String(await count(guest, "#picker-list button.picker-card")));
  h.check("T08 picker marks Table 4 Occupied", (await txt(guest, '#picker-list button.picker-card[data-table-id="t4"] .badge')) === "Occupied", await txt(guest, '#picker-list button.picker-card[data-table-id="t4"] .badge'));
  h.check("T08 picker marks Table 6 Free", (await txt(guest, '#picker-list button.picker-card[data-table-id="t6"] .badge')) === "Free", await txt(guest, '#picker-list button.picker-card[data-table-id="t6"] .badge'));
  const free = await guest.locator('#picker-list button.picker-card .badge', { hasText: "Free" }).count();
  h.check("T08 exactly 11 Free badges, 1 Occupied", free === 11, "free=" + free);

  // A picker card for an occupied table must still navigate and let the normal in-use flow answer.
  // Use a third guest identity so this stays a real "other customer" check (the Pick Another Table
  // button navigates to "./", which drops the ?as= suffix by design — see report observation O-01).
  const pickerPage = await h.newPage(ctx);
  await pickerPage.goto(baseUrl + "/?as=guest3", { waitUntil: "domcontentloaded" });
  await pickerPage.waitForSelector("#view-picker:not([hidden])", { timeout: T });
  h.check("T08 guest3 picker marks Table 4 Occupied", (await txt(pickerPage, '#picker-list button.picker-card[data-table-id="t4"] .badge')) === "Occupied");
  await pickerPage.click('#picker-list button.picker-card[data-table-id="t4"]');
  await pickerPage.waitForSelector("#view-in-use:not([hidden])", { timeout: T });
  h.check("T08 picking the Occupied card lands on the in-use view", (await txt(pickerPage, "#in-use-message")) === "Table 4 is currently in use", await txt(pickerPage, "#in-use-message"));
});

/* ---------- T13: bad ?table= values fall back to the picker ---------- */
await run("T13", "Invalid ?table= values show the picker; a picker card opens that table", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await h.newPage(ctx);
  for (const bad of ["99", "abc", "-1", "4.5"]) {
    await page.goto(baseUrl + "/?table=" + encodeURIComponent(bad), { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#view-picker:not([hidden])", { timeout: T });
    const cards = await count(page, "#picker-list button.picker-card");
    const sessionHidden = await page.evaluate(() => document.getElementById("view-session").hidden);
    h.check("T13 ?table=" + bad + " shows the picker with 12 cards", cards === 12 && sessionHidden, cards + " cards; session hidden=" + sessionHidden);
    const db = await readDb(page);
    const tableCount = db && db.tables ? Object.keys(db.tables).length : -1;
    h.check("T13 ?table=" + bad + " reserved nothing", tableCount === 0, "tables in DB: " + tableCount);
  }
  await page.click('#picker-list button.picker-card[data-table-id="t6"]');
  await page.waitForSelector("#view-session:not([hidden])", { timeout: T });
  h.check("T13 picker Table 6 card navigates to Table 6", (await txt(page, "#header-table")) === "Table 6", await txt(page, "#header-table"));
  h.check("T13 navigation kept the chosen table in the URL", page.url().includes("table=6"), page.url());
});

/* ---------- T14: HTML in notes is literal text everywhere ---------- */
await run("T14", "HTML payloads in item/kitchen notes stay literal text (no markup, no script)", async (rec, h) => {
  const payload = '<img src=x onerror=alert(1)>';
  const kitchenPayload = '<img src=x onerror=window.__xss=2>';
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");

  await addViaSheet(page, "flat-white", { note: payload });
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  await confirmReview(page, 1);
  const trackerText = await txt(page, "#tracker-list");
  h.check("T14 tracker shows the item note literally", trackerText.includes(payload), trackerText.slice(0, 160));
  h.check("T14 tracker created no <img> element", (await count(page, "#tracker-list img")) === 0);
  h.check("T14 no alert()/dialog fired on the customer page", rec.dialogs.length === 0, rec.dialogs.join(" | "));
  h.check("T14 customer window.__xss was never set", await page.evaluate(() => window.__xss === undefined));

  const db = await readDb(page);
  const stored = Object.values(db.orders || {}).some((o) => (o.items || []).some((l) => l.note === payload));
  h.check("T14 DB stored the literal item note text", stored);

  await addViaSheet(page, "double-espresso");
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  await page.fill("#review-kitchen-note", kitchenPayload);
  await page.click("#btn-confirm-send");
  await page.waitForFunction((n) => document.querySelectorAll("#tracker-list .order-card").length === n, 2, { timeout: T });
  h.check("T14 tracker shows the kitchen note literally", (await txt(page, "#tracker-list")).includes(kitchenPayload));

  const counter = await openCounter(ctx, h);
  await counter.waitForSelector("#board-new .ticket .ticket-kitchen-note", { timeout: T });
  h.check("T14 counter ticket shows the kitchen note literally", (await txt(counter, "#board-new .ticket .ticket-kitchen-note")).includes(kitchenPayload));
  h.check("T14 counter ticket created no <img> element", (await count(counter, "#board-new .ticket img")) === 0);
  h.check("T14 no dialog fired on the counter page", rec.dialogs.length === 0, rec.dialogs.join(" | "));
  h.check("T14 counter window.__xss was never set", await counter.evaluate(() => window.__xss === undefined));
});

/* ---------- T15: counter opened late shows everything and does NOT chime a burst ---------- */
await run("T15", "Counter opened after orders exist: all shown, no chime burst; chime only for a new order", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await addViaSheet(page, "flat-white");
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  await confirmReview(page, 1);

  const counter = await h.newPage(ctx);
  counter.setDefaultTimeout(T);
  await counter.setViewportSize({ width: 1280, height: 900 });
  await counter.addInitScript(() => {
    window.__oscCount = 0;
    const Real = window.AudioContext || window.webkitAudioContext;
    if (!Real) return;
    function WrappedAudioContext(...args) {
      const ctx = new Real(...args);
      const realCreate = ctx.createOscillator.bind(ctx);
      ctx.createOscillator = function countedOscillator() {
        window.__oscCount += 1;
        return realCreate();
      };
      return ctx;
    }
    WrappedAudioContext.prototype = Real.prototype;
    window.AudioContext = WrappedAudioContext;
    window.webkitAudioContext = WrappedAudioContext;
  });
  await counter.goto(baseUrl + "/counter.html", { waitUntil: "domcontentloaded" });
  await counter.waitForSelector("#view-login:not([hidden])", { timeout: T });
  await counter.click("#btn-login");
  await counter.waitForSelector("#view-counter:not([hidden])", { timeout: T });
  await counter.waitForSelector('#board-new .ticket', { timeout: T });

  h.check("T15 sound is Off by default", (await txt(counter, "#btn-sound-toggle")) === "Sound: Off", await txt(counter, "#btn-sound-toggle"));
  h.check("T15 sound toggle aria-pressed=false", (await attr(counter, "#btn-sound-toggle", "aria-pressed")) === "false");
  h.check("T15 late counter shows the existing order ticket", (await count(counter, '#board-new .ticket')) === 1, String(await count(counter, '#board-new .ticket')));
  await counter.waitForTimeout(800);
  const afterLoad = await counter.evaluate(() => window.__oscCount);
  h.check("T15 no oscillators created for pre-existing data", afterLoad === 0, "osc=" + afterLoad);

  await counter.click("#btn-sound-toggle");
  await counter.waitForTimeout(800);
  const afterEnable = await counter.evaluate(() => window.__oscCount);
  h.check("T15 enabling sound alone creates no chime", afterEnable === 0, "osc=" + afterEnable);

  // A genuinely new order must chime (two tones = at least 1 oscillator).
  await addViaSheet(page, "double-espresso");
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  await page.click("#btn-confirm-send");
  await page.waitForFunction((n) => document.querySelectorAll("#tracker-list .order-card").length === n, 2, { timeout: T });
  await counter.waitForSelector('#board-new .ticket[data-order-id="TT-1002"]', { timeout: T });
  await counter.waitForFunction(() => window.__oscCount >= 1, null, { timeout: 5000 });
  const afterNew = await counter.evaluate(() => window.__oscCount);
  h.check("T15 new order after load does chime (oscillator fired)", afterNew >= 1, "osc=" + afterNew + " after new order");
  h.check("T15 sound toggle now reads Sound: On", (await txt(counter, "#btn-sound-toggle")) === "Sound: On", await txt(counter, "#btn-sound-toggle"));
});

/* ---------- T20: CSV export quoting + formula guards ---------- */
await run("T20", "CSV export quotes every cell and prefixes formula-leading cells with an apostrophe", async (rec, h) => {
  const ctx = await h.newContext({ acceptDownloads: true });
  const page = await openCustomer(ctx, h, "table=5");

  await addViaSheet(page, "flat-white", { note: "=1+1" });
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  await confirmReview(page, 1, "=1+1");

  await addViaSheet(page, "double-espresso", { note: "-2+3" });
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  await page.fill("#review-kitchen-note", '@SUM("A1")');
  await page.click("#btn-confirm-send");
  await page.waitForFunction((n) => document.querySelectorAll("#tracker-list .order-card").length === n, 2, { timeout: T });

  const db = await readDb(page);
  const orderIds = Object.values(db.orders || {}).map((o) => o.orderId).sort();
  h.check("T20 two orders exist in the DB", orderIds.length === 2, orderIds.join(","));

  const counter = await openCounter(ctx, h);
  for (const orderId of orderIds) await advanceToServed(counter, orderId);
  h.check("T20 both orders are served in history", (await count(counter, '#history-list .history-row[data-status="served"]')) === 2);

  const [download] = await Promise.all([
    counter.waitForEvent("download", { timeout: T }),
    counter.click("#btn-export-csv")
  ]);
  h.check("T20 download filename is tabletap-history.csv", download.suggestedFilename() === "tabletap-history.csv", download.suggestedFilename());
  const filePath = await download.path();
  const csv = fs.readFileSync(filePath, "utf8");
  const rawLines = csv.split("\r\n").filter((line) => line.length > 0);
  h.check("T20 CSV has a header + 2 served rows", rawLines.length === 3, rawLines.length + " lines");

  const header = '"Order ID","Date","Table","Status","Items","Kitchen Note","Subtotal","Tax","Total","Verified Total","Price Check"';
  h.check("T20 header row is the documented, quoted header", rawLines[0] === header, rawLines[0]);
  const allQuoted = rawLines.every((line) => /^"(?:[^"]|"")*"(?:,"(?:[^"]|"")*")*$/.test(line));
  h.check("T20 every cell on every row is double-quoted", allQuoted, allQuoted ? "all " + rawLines.length + " rows quoted" : rawLines.find((l) => !/^"(?:[^"]|"")*"(?:,"(?:[^"]|"")*")*$/.test(l)));

  const rows = parseCsv(csv);
  h.check("T20 parsed rows have 11 cells each", rows.every((r) => r.length === 11), rows.map((r) => r.length).join(","));
  const body = rows.slice(1);
  h.check("T20 served status text is in the row", body.every((r) => r[3] === "Served"), body.map((r) => r[3]).join(","));
  const kitchenCells = body.map((r) => r[5]);
  h.check("T20 '=1+1' kitchen note is apostrophe-guarded", kitchenCells.includes("'=1+1"), JSON.stringify(kitchenCells));
  h.check("T20 '@SUM(\"A1\")' note is guarded and its quotes doubled", kitchenCells.includes('\'@SUM("A1")') && csv.includes("\"'@SUM(\"\"A1\"\")\""), JSON.stringify(kitchenCells));
  h.check("T20 item note -2+3 survived inside the items cell", body.some((r) => r[4].includes("-2+3")), body.map((r) => r[4]).join(" | "));

  const dangerous = [];
  for (const row of body) {
    for (const cell of row) if (/^[=+\-@\t\r]/.test(cell)) dangerous.push(cell);
  }
  h.check("T20 no data cell starts with a live formula character", dangerous.length === 0, dangerous.join(" | ") || "none");
});

/* ---------- T21: keyboard only + reduced motion ---------- */
await run("T21", "Keyboard-only operation, focus return and reduced motion", async (rec, h) => {
  const ctx = await h.newContext({ reducedMotion: "reduce" });
  const page = await openCustomer(ctx, h, "table=5");

  h.check("T21 context really reports prefers-reduced-motion: reduce", await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches));

  let titleFocused = false;
  for (let i = 0; i < 80 && !titleFocused; i++) {
    await page.keyboard.press("Tab");
    titleFocused = await page.evaluate(() => Boolean(document.activeElement && document.activeElement.classList && document.activeElement.classList.contains("menu-card-title")));
  }
  h.check("T21 Tab reaches the first menu title button", titleFocused);
  const titleName = titleFocused ? await page.evaluate(() => document.activeElement.textContent) : "";

  await page.keyboard.press("Enter");
  await page.waitForSelector("#item-sheet[open]", { timeout: T });
  h.check("T21 Enter on a menu title opens the item sheet", await page.evaluate(() => document.getElementById("item-sheet").open));
  h.check("T21 focus moved inside the dialog", await page.evaluate(() => Boolean(document.activeElement && document.activeElement.closest("dialog"))));
  let addFocused = false;
  for (let i = 0; i < 40 && !addFocused; i++) {
    await page.keyboard.press("Tab");
    addFocused = await page.evaluate(() => document.activeElement && document.activeElement.id === "item-add-btn");
  }
  h.check("T21 Tab reaches Add to Order inside the dialog", addFocused);
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => !document.getElementById("item-sheet").open, null, { timeout: T });
  h.check("T21 keyboard Add puts the item in the cart", (await txt(page, "#cart-count")) === "1 item", await txt(page, "#cart-count"));

  await page.keyboard.press("Enter"); // re-open the (still focused) title? focus moved after dialog close; use explicit focus below
  if (!(await page.evaluate(() => document.getElementById("item-sheet").open))) {
    await page.evaluate((name) => {
      const buttons = Array.from(document.querySelectorAll(".menu-card-title"));
      const btn = buttons.find((b) => b.textContent === name);
      if (btn) btn.focus();
    }, titleName);
    await page.keyboard.press("Enter");
  }
  await page.waitForSelector("#item-sheet[open]", { timeout: T });
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.getElementById("item-sheet").open, null, { timeout: T });
  h.check("T21 Escape closes the item sheet", !(await page.evaluate(() => document.getElementById("item-sheet").open)));
  h.check("T21 focus returns to the menu title that opened it", await page.evaluate(() => Boolean(document.activeElement && document.activeElement.classList && document.activeElement.classList.contains("menu-card-title"))));

  const focusStyle = await page.evaluate(() => {
    const el = document.activeElement;
    const style = getComputedStyle(el);
    return { tag: el.tagName, focusVisible: el.matches(":focus-visible"), outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
  });
  h.check("T21 the focused control shows a visible focus outline", focusStyle.focusVisible && focusStyle.outlineStyle !== "none" && parseFloat(focusStyle.outlineWidth) >= 2, JSON.stringify(focusStyle));

  const motion = await page.evaluate(() => {
    const probe = document.createElement("p");
    probe.className = "ready-banner";
    probe.textContent = "probe";
    document.body.appendChild(probe);
    const bannerStyle = getComputedStyle(probe);
    const bannerAnimation = bannerStyle.animationName;
    const bannerDuration = bannerStyle.animationDuration;
    probe.remove();
    const btn = getComputedStyle(document.getElementById("btn-begin-order"));
    const dialog = getComputedStyle(document.getElementById("item-sheet"));
    return { bannerAnimation, bannerDuration, btnTransition: btn.transitionDuration, dialogAnimation: dialog.animationDuration };
  });
  h.check("T21 .ready-banner animation is disabled under reduced motion", motion.bannerAnimation === "none", JSON.stringify(motion));
  h.check("T21 transitions are effectively instant under reduced motion", parseFloat(motion.btnTransition) <= 0.001, motion.btnTransition);
  h.check("T21 dialog entry animation is effectively instant", parseFloat(motion.dialogAnimation) <= 0.001, motion.dialogAnimation);

  // Baseline contrast: without the preference the same element animates, so the check above is meaningful.
  const plainCtx = await h.newContext();
  const plainPage = await openCustomer(plainCtx, h, "table=5");
  const baseline = await plainPage.evaluate(() => {
    const probe = document.createElement("p");
    probe.className = "ready-banner";
    document.body.appendChild(probe);
    const style = getComputedStyle(probe);
    const result = { animationName: style.animationName, animationDuration: style.animationDuration };
    probe.remove();
    return result;
  });
  h.check("T21 baseline (no reduced motion) .ready-banner does animate", baseline.animationName === "ready-glow", JSON.stringify(baseline));

  const counter = await h.newPage(ctx);
  counter.setDefaultTimeout(T);
  await counter.setViewportSize({ width: 1280, height: 900 });
  await counter.goto(baseUrl + "/counter.html", { waitUntil: "domcontentloaded" });
  await counter.waitForSelector("#view-login:not([hidden])", { timeout: T });
  const loginFocused = await counter.evaluate(() => document.activeElement && document.activeElement.id === "btn-login");
  h.check("T21 counter sign-in focuses the Enter Counter button", loginFocused);
  await counter.keyboard.press("Enter");
  await counter.waitForSelector("#view-counter:not([hidden])", { timeout: T });
  h.check("T21 Enter on the login button enters the counter", await counter.isVisible("#view-counter"));
  await counter.keyboard.press("Tab");
  const counterFocus = await counter.evaluate(() => ({
    tag: document.activeElement.tagName,
    text: (document.activeElement.textContent || "").trim().slice(0, 40),
    area: Boolean(document.activeElement.closest("#tables-grid, #counter-topbar"))
  }));
  h.check("T21 Tab reaches a counter control", counterFocus.tag === "BUTTON" && counterFocus.area, JSON.stringify(counterFocus));
});

/* ---------- T23: opening the HTML file directly shows server instructions ---------- */
await run("T23", "file:// shows the server warning; http:// keeps it hidden", async (rec, h) => {
  const ctx = await h.newContext();
  const filePage = await h.newPage(ctx);
  h.ignoreLogs(filePage); // module scripts are blocked by the browser on file:// — expected, the guard is inline
  await filePage.goto(pathToFileURL(path.join(PROJECT_ROOT, "index.html")).href, { waitUntil: "domcontentloaded" });
  h.check("T23 file:// customer shows #file-warning", await filePage.isVisible("#file-warning"));
  const warnText = await txt(filePage, "#file-warning");
  h.check("T23 warning names the local server command", warnText.includes("python -m http.server 8000") && warnText.includes("http://localhost:8000/"), warnText.slice(0, 120));

  const fileCounter = await h.newPage(ctx);
  h.ignoreLogs(fileCounter);
  await fileCounter.goto(pathToFileURL(path.join(PROJECT_ROOT, "counter.html")).href, { waitUntil: "domcontentloaded" });
  h.check("T23 file:// counter shows #file-warning", await fileCounter.isVisible("#file-warning"));

  const httpCustomer = await h.newPage(ctx);
  await httpCustomer.goto(baseUrl + "/", { waitUntil: "domcontentloaded" });
  await httpCustomer.waitForSelector("#view-picker", { timeout: T });
  h.check("T23 http customer hides #file-warning", await httpCustomer.evaluate(() => document.getElementById("file-warning").hidden));
  const httpCounter = await h.newPage(ctx);
  await httpCounter.goto(baseUrl + "/counter.html", { waitUntil: "domcontentloaded" });
  await httpCounter.waitForSelector("#view-login", { timeout: T });
  h.check("T23 http counter hides #file-warning", await httpCounter.evaluate(() => document.getElementById("file-warning").hidden));
});

/* ---------- T24: full flow with console + pageerror watch ---------- */
await run("T24", "Whole customer + counter flow with the console open: no errors", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await addViaSheet(page, "flat-white");
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  await confirmReview(page, 1);

  const counter = await openCounter(ctx, h);
  await counter.waitForSelector('#board-new .ticket[data-order-id="TT-1001"]', { timeout: T });
  await counter.click('#board-new .ticket[data-order-id="TT-1001"] [data-action="next-status"]');
  await counter.waitForSelector('#board-preparing .ticket[data-order-id="TT-1001"]', { timeout: T });
  await page.waitForFunction(() => {
    const card = document.querySelector('#tracker-list .order-card[data-status="preparing"]');
    return Boolean(card);
  }, null, { timeout: T });
  h.check("T24 phone follows the counter to Preparing", (await count(page, '#tracker-list .order-card[data-status="preparing"]')) === 1);

  await counter.click('#board-preparing .ticket[data-order-id="TT-1001"] [data-action="next-status"]');
  await page.waitForSelector("#tracker-list .order-card .ready-banner", { timeout: T });
  h.check("T24 phone shows the Ready banner live", (await txt(page, "#tracker-list .order-card .ready-banner")).includes("ready"), await txt(page, "#tracker-list .order-card .ready-banner"));
  await counter.click('#board-ready .ticket[data-order-id="TT-1001"] [data-action="next-status"]');
  await page.waitForFunction(() => Boolean(document.querySelector('#tracker-list .order-card[data-status="served"]')), null, { timeout: T });
  h.check("T24 phone follows the counter to Served", (await count(page, '#tracker-list .order-card[data-status="served"]')) === 1);

  await addViaSheet(page, "double-espresso");
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  await page.click("#btn-confirm-send");
  await page.waitForFunction((n) => document.querySelectorAll("#tracker-list .order-card").length === n, 2, { timeout: T });
  await counter.waitForSelector('#board-new .ticket[data-order-id="TT-1002"]', { timeout: T });

  await counter.click('#tables-grid .table-card[data-table-id="t5"] [data-action="clear-table"]');
  await counter.waitForSelector("#clear-dialog[open]", { timeout: T });
  h.check("T24 clear dialog lists the unfinished order", (await count(counter, "#clear-orders-list .clear-order-row")) === 1, String(await count(counter, "#clear-orders-list .clear-order-row")));
  await counter.click("#btn-clear-confirm");
  await counter.waitForFunction(() => {
    const card = document.querySelector('#tables-grid .table-card[data-table-id="t5"]');
    return card && card.getAttribute("data-stored-status") === "free";
  }, null, { timeout: T });
  await page.waitForSelector("#view-closed:not([hidden])", { timeout: T });
  h.check("T24 phone lands on Thank You: Session Closed after the clear", (await txt(page, "#closed-title")).includes("Session Closed"), await txt(page, "#closed-title"));

  const errors = rec.logs.filter((l) => !rec.ignoredLabels.has(l.label));
  h.check("T24 no console errors or page errors in the whole flow", errors.length === 0, errors.length === 0 ? pagesWatched + " pages watched, 0 errors" : JSON.stringify(errors.slice(0, 3)));
  h.check("T24 no alert/confirm dialogs fired", rec.dialogs.length === 0, rec.dialogs.join(" | "));
});

/* ---------- E01 (T05 support): rapid double Confirm creates exactly one order ---------- */
await run("E01", "Double-tap Confirm creates exactly one order (T05 support)", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await addViaSheet(page, "flat-white");
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  await page.evaluate(() => {
    const button = document.getElementById("btn-confirm-send");
    button.click();
    button.click();
    button.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  await page.waitForFunction(() => document.querySelectorAll("#tracker-list .order-card").length === 1, null, { timeout: T });
  await page.waitForTimeout(700);
  const db = await readDb(page);
  const orders = Object.values(db.orders || {});
  h.check("E01 exactly one order in the database", orders.length === 1, "orders=" + orders.length);
  h.check("E01 exactly one tracker card", (await count(page, "#tracker-list .order-card")) === 1);
  h.check("E01 cart is empty after sending", (await txt(page, "#cart-count")) === "0 items", await txt(page, "#cart-count"));
});

/* ---------- E02: waiter request, cooldown, counter alert + Acknowledge ---------- */
await run("E02", "Waiter call: honest confirmation, cooldown, counter alert, acknowledge", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  h.check("E02 four waiter buttons render", (await count(page, "#waiter-buttons button")) === 4, String(await count(page, "#waiter-buttons button")));
  await page.click('#waiter-buttons button[data-waiter-type="water"]');
  await waitText(page, "#waiter-message", "Staff notified: Water.");
  h.check("E02 first request says Staff notified: Water.", (await txt(page, "#waiter-message")) === "Staff notified: Water.");
  await page.click('#waiter-buttons button[data-waiter-type="bill"]');
  await page.waitForFunction(() => (document.getElementById("waiter-message").textContent || "").includes("Please wait"), null, { timeout: T });
  const cooldown = await txt(page, "#waiter-message");
  h.check("E02 immediate second request reports the cooldown", cooldown.startsWith("Please wait"), cooldown);

  const counter = await openCounter(ctx, h);
  const card = '#tables-grid .table-card[data-table-id="t5"]';
  await counter.waitForSelector(card + " .waiter-call", { timeout: T });
  h.check("E02 counter card shows the waiter call", (await txt(counter, card + " .waiter-call .waiter-type")) === "Water", await txt(counter, card + " .waiter-call .waiter-type"));
  await counter.click(card + ' [data-action="ack-waiter"]');
  await counter.waitForFunction(() => !document.querySelector('#tables-grid .table-card[data-table-id="t5"] .waiter-call'), null, { timeout: T });
  h.check("E02 Acknowledge clears the waiter alert", (await count(counter, card + " .waiter-call")) === 0);
  const db = await readDb(page);
  h.check("E02 DB waiter kept type and acknowledgedAt", Boolean(db.tables.t5.waiter && db.tables.t5.waiter.type === "water" && Number.isFinite(Number(db.tables.t5.waiter.acknowledgedAt))), JSON.stringify(db.tables.t5.waiter));
});

/* ---------- E03: staff clears the table while the review sheet is open ---------- */
await run("E03", "Clear while a draft order is open: closed view, no order created", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await addViaSheet(page, "flat-white");
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });

  const counter = await openCounter(ctx, h);
  await counter.click('#tables-grid .table-card[data-table-id="t5"] [data-action="clear-table"]');
  await counter.waitForSelector("#clear-dialog[open]", { timeout: T });
  await counter.click("#btn-clear-confirm");
  await counter.waitForFunction(() => {
    const card = document.querySelector('#tables-grid .table-card[data-table-id="t5"]');
    return card && card.getAttribute("data-stored-status") === "free";
  }, null, { timeout: T });

  await page.waitForSelector("#view-closed:not([hidden])", { timeout: T });
  h.check("E03 phone shows Session Closed after the clear", (await txt(page, "#closed-title")).includes("Session Closed"), await txt(page, "#closed-title"));
  const reviewOpen = await page.evaluate(() => document.getElementById("review-sheet").open);
  h.check("E03 review sheet is not left open over the closed view", reviewOpen === false, "review-sheet.open=" + reviewOpen);
  if (reviewOpen) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
  const db = await readDb(page);
  h.check("E03 no order was created for the cleared seating", Object.keys(db.orders || {}).length === 0, "orders=" + Object.keys(db.orders || {}).length);
  h.check("E03 table is free in the DB", db.tables.t5.status === "free", JSON.stringify(db.tables.t5));
});

/* ---------- E04: two tabs share one cart and one seating ---------- */
await run("E04", "Two tabs of one customer share the cart and a single order", async (rec, h) => {
  const ctx = await h.newContext();
  const pageA = await openCustomer(ctx, h, "table=5");
  await addViaSheet(pageA, "flat-white");
  const pageB = await h.newPage(ctx);
  await pageB.goto(baseUrl + "/?table=5", { waitUntil: "domcontentloaded" });
  await pageB.waitForSelector("#view-session:not([hidden])", { timeout: T });
  h.check("E04 tab B sees tab A's cart", (await txt(pageB, "#cart-count")) === "1 item", await txt(pageB, "#cart-count"));

  await addViaSheet(pageB, "double-espresso");
  const staleOnA = await txt(pageA, "#cart-count");
  h.check("E04 tab A is not live-synced until a reload (observation O-02)", staleOnA === "1 item", "tab A shows " + staleOnA + " before reload");
  await pageA.reload({ waitUntil: "domcontentloaded" });
  await pageA.waitForSelector("#view-session:not([hidden])", { timeout: T });
  h.check("E04 tab A reload sees both items", (await txt(pageA, "#cart-count")) === "2 items", await txt(pageA, "#cart-count"));
  await pageA.click("#btn-begin-order");
  await pageA.waitForSelector("#review-sheet[open]", { timeout: T });
  h.check("E04 review shows both lines", (await count(pageA, "#review-lines .review-line")) === 2, String(await count(pageA, "#review-lines .review-line")));
  await pageA.click("#btn-confirm-send");
  await pageA.waitForFunction(() => document.querySelectorAll("#tracker-list .order-card").length === 1, null, { timeout: T });
  const db = await readDb(pageA);
  const order = Object.values(db.orders || {})[0];
  h.check("E04 one order holds both cart lines", Boolean(order && order.items.length === 2), "items=" + (order ? order.items.length : "none"));
});

/* ---------- E05 (T16 Local Mode slice): offline Confirm still succeeds locally ---------- */
await run("E05", "Offline during Confirm in Local Mode: order still succeeds (Cloud T16 NOT RUN)", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await addViaSheet(page, "flat-white");
  await ctx.setOffline(true);
  h.check("E05 browser context is offline", await page.evaluate(() => navigator.onLine === false), "navigator.onLine=" + (await page.evaluate(() => navigator.onLine)));
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  await page.click("#btn-confirm-send");
  await page.waitForFunction(() => document.querySelectorAll("#tracker-list .order-card").length === 1, null, { timeout: T });
  h.check("E05 Local Mode confirm succeeds with no network", (await count(page, "#tracker-list .order-card")) === 1);
  const db = await readDb(page);
  h.check("E05 one order recorded while offline", Object.keys(db.orders || {}).length === 1, "orders=" + Object.keys(db.orders || {}).length);
  await ctx.setOffline(false);
});

/* ---------- E06: Confirm racing a staff Clear Table ---------- */
await run("E06", "Confirm racing Clear Table leaves no open order on a cleared table", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await addViaSheet(page, "flat-white");
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });

  const counter = await openCounter(ctx, h);
  const clearFlow = (async () => {
    await counter.click('#tables-grid .table-card[data-table-id="t5"] [data-action="clear-table"]');
    await counter.waitForSelector("#clear-dialog[open]", { timeout: T });
    await counter.click("#btn-clear-confirm");
  })();
  const confirmFlow = (async () => { await page.click("#btn-confirm-send").catch(() => {}); })();
  await Promise.all([clearFlow, confirmFlow]);

  await counter.waitForFunction(() => {
    const card = document.querySelector('#tables-grid .table-card[data-table-id="t5"]');
    return card && card.getAttribute("data-stored-status") === "free";
  }, null, { timeout: T });
  await page.waitForSelector("#view-closed:not([hidden])", { timeout: T });
  await page.waitForTimeout(500);

  const db = await readDb(page);
  const orders = Object.values(db.orders || {});
  const openOrders = orders.filter((o) => ["pending", "preparing", "ready"].includes(o.status));
  h.check("E06 table is free after the race", db.tables.t5.status === "free", JSON.stringify(db.tables.t5));
  h.check("E06 no open order survives on a cleared table", openOrders.length === 0, openOrders.map((o) => o.orderId + ":" + o.status).join(",") || "none");
  h.check("E06 never more than one order created", orders.length <= 1, "orders=" + orders.length);
  h.check("E06 phone ends on Session Closed", (await txt(page, "#closed-title")).includes("Session Closed"));
});

/* ---------- E07: note length limits are enforced server-side ---------- */
await run("E07", "Over-long item and kitchen notes are cut to their 100/200 limits", async (rec, h) => {
  const longItemNote = "A".repeat(130);
  const longKitchenNote = "B".repeat(250);
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await page.click('#menu-list .menu-card[data-item-id="flat-white"] .menu-card-title');
  await page.waitForSelector("#item-sheet[open]", { timeout: T });
  await page.fill("#item-note", longItemNote);
  const typed = await page.inputValue("#item-note");
  h.check("E07 note field caps the typed value at 100", typed.length <= 100, "value length=" + typed.length);
  await page.click("#item-add-btn");
  await page.waitForFunction(() => !document.getElementById("item-sheet").open, null, { timeout: T });
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  await page.fill("#review-kitchen-note", longKitchenNote);
  const typedKitchen = await page.inputValue("#review-kitchen-note");
  h.check("E07 kitchen note field caps the typed value at 200", typedKitchen.length <= 200, "value length=" + typedKitchen.length);
  await page.click("#btn-confirm-send");
  await page.waitForFunction(() => document.querySelectorAll("#tracker-list .order-card").length === 1, null, { timeout: T });
  const db = await readDb(page);
  const order = Object.values(db.orders || {})[0];
  const itemNote = order && order.items && order.items[0] ? order.items[0].note : "";
  h.check("E07 stored item note is at most 100 characters", itemNote.length <= 100 && itemNote.length > 0, "stored length=" + itemNote.length);
  h.check("E07 stored kitchen note is at most 200 characters", String(order && order.kitchenNote || "").length <= 200 && String(order && order.kitchenNote || "").length > 0, "stored length=" + String(order && order.kitchenNote || "").length);
});

/* ---------- E08: one live table per customer (UI rule) ---------- */
await run("E08", "A customer holding Table 5 who opens Table 6 is told to see staff", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await page.goto(baseUrl + "/?table=6", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#view-in-use:not([hidden])", { timeout: T });
  const message = await txt(page, "#in-use-message");
  h.check("E08 message names Table 5 as already held", message.includes("You already hold Table 5"), message);
  h.check("E08 message asks the guest to see staff", message.includes("see staff"), message);
  const db = await readDb(page);
  h.check("E08 Table 6 was not reserved", !db.tables.t6 || db.tables.t6.status !== "reserved", JSON.stringify(db.tables.t6));
});

/* ---------- E09: expired seating (3 h idle) locks ordering ---------- */
await run("E09", "Idle past the 3 hour limit shows the expired banner and locks ordering", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await addViaSheet(page, "flat-white");
  const stale = await page.evaluate(() => {
    const db = JSON.parse(localStorage.getItem("tabletap:v1:db"));
    const old = Date.now() - 4 * 60 * 60 * 1000;
    db.tables.t5.lastActivityAt = old;
    db.tables.t5.reservedAt = old;
    localStorage.setItem("tabletap:v1:db", JSON.stringify(db));
    return old;
  });
  h.check("E09 test made the seating older than the idle limit", Number.isFinite(stale));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#view-session:not([hidden])", { timeout: T });
  await page.waitForSelector("#expired-banner:not([hidden])", { timeout: T });
  h.check("E09 expired banner is visible", await page.isVisible("#expired-banner"));
  h.check("E09 Begin Order locked by expiry", await page.isDisabled("#btn-begin-order"));
  h.check("E09 Begin Order explains the timeout", (await txt(page, "#btn-begin-order")).includes("timed out, please ask staff"), await txt(page, "#btn-begin-order"));
  const actionsDisabled = await page.evaluate(() => Array.from(document.querySelectorAll("#menu-list .menu-card-actions button")).every((b) => b.disabled));
  h.check("E09 every Add/stepper menu action is disabled", actionsDisabled);
  const waiterDisabled = await page.evaluate(() => Array.from(document.querySelectorAll("#waiter-buttons button")).every((b) => b.disabled));
  h.check("E09 waiter request buttons are disabled", waiterDisabled);
  await page.click('#menu-list .menu-card[data-item-id="spanish-latte"] .menu-card-title');
  await page.waitForSelector("#item-sheet[open]", { timeout: T });
  h.check("E09 Add to Order inside the item sheet is disabled", await page.isDisabled("#item-add-btn"));
  await page.keyboard.press("Escape");
  h.check("E09 cart is preserved while expired", (await txt(page, "#cart-count")) === "1 item", await txt(page, "#cart-count"));
});

/* ---------- E10: corrupt local data -> error view -> reset -> usable ---------- */
await run("E10", "Corrupt local data shows the reset view and reset repairs it", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  await page.evaluate(() => localStorage.setItem("tabletap:v1:db", "{this is not json"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForSelector("#data-error:not([hidden])", { timeout: T });
  h.check("E10 corrupt data shows the data-error view", await page.isVisible("#data-error"));
  h.check("E10 title explains local data is unreadable", (await txt(page, "#data-error-title")).includes("unreadable"), await txt(page, "#data-error-title"));
  h.check("E10 reset button offers to repair local data", (await txt(page, "#btn-reset-data")) === "Reset local data", await txt(page, "#btn-reset-data"));
  await page.click("#btn-reset-data");
  // A refresh must not silently re-reserve: this tab remembers its ended visit, so it shows Closed.
  await page.waitForSelector("#view-closed:not([hidden])", { timeout: T });
  h.check("E10 after reset the tab shows Session Closed (no silent re-reserve)", (await txt(page, "#closed-title")).includes("Session Closed"), await txt(page, "#closed-title"));
  await page.click("#btn-start-new-order");
  await page.waitForSelector("#view-session:not([hidden])", { timeout: T });
  const db = await readDb(page);
  h.check("E10 Start New Order re-reserves on a repaired database", Boolean(db && !db.__parseError && db.tables && db.tables.t5 && db.tables.t5.status === "reserved"), JSON.stringify(db && db.tables && db.tables.t5));
});

/* ---------- E11: a brand-new tab after a clear still refuses to re-reserve ---------- */
await run("E11", "New tab after a clear stays on Session Closed (persistent ended-visit hint)", async (rec, h) => {
  const ctx = await h.newContext();
  const page = await openCustomer(ctx, h, "table=5");
  const firstSeating = (await readDb(page)).tables.t5.seatingId;

  const counter = await openCounter(ctx, h);
  await counter.click('#tables-grid .table-card[data-table-id="t5"] [data-action="clear-table"]');
  await counter.waitForSelector("#clear-dialog[open]", { timeout: T });
  await counter.click("#btn-clear-confirm");
  await counter.waitForFunction(() => {
    const card = document.querySelector('#tables-grid .table-card[data-table-id="t5"]');
    return card && card.getAttribute("data-stored-status") === "free";
  }, null, { timeout: T });
  await page.waitForSelector("#view-closed:not([hidden])", { timeout: T });
  h.check("E11 the tab that saw the clear shows Session Closed", (await txt(page, "#closed-title")).includes("Session Closed"));

  const fresh = await h.newPage(ctx);
  await fresh.goto(baseUrl + "/?table=5", { waitUntil: "domcontentloaded" });
  await fresh.waitForSelector("#view-closed:not([hidden])", { timeout: T });
  const dbAfter = await readDb(fresh);
  h.check("E11 a brand-new tab also shows Session Closed", (await txt(fresh, "#closed-title")).includes("Session Closed"), await txt(fresh, "#closed-title"));
  h.check("E11 the brand-new tab did not silently re-reserve", !dbAfter.tables.t5 || dbAfter.tables.t5.status === "free", JSON.stringify(dbAfter.tables.t5));

  await fresh.click("#btn-start-new-order");
  await fresh.waitForSelector("#view-session:not([hidden])", { timeout: T });
  const secondSeating = (await readDb(fresh)).tables.t5.seatingId;
  h.check("E11 Start New Order starts a fresh seating", Boolean(secondSeating && secondSeating !== firstSeating), firstSeating + " -> " + secondSeating);
  h.check("E11 fresh visit starts with an empty cart", (await txt(fresh, "#cart-count")) === "0 items", await txt(fresh, "#cart-count"));
});

/* ---------- E12: two staff screens pressing the same status button ---------- */
await run("E12", "Two counter tabs pressing the same status button: one transition, no crash", async (rec, h) => {
  const ctx = await h.newContext();
  const customer = await openCustomer(ctx, h, "table=5");
  await addViaSheet(customer, "flat-white");
  await customer.click("#btn-begin-order");
  await customer.waitForSelector("#review-sheet[open]", { timeout: T });
  await confirmReview(customer, 1);

  const counterA = await openCounter(ctx, h);
  const counterB = await openCounter(ctx, h);
  for (const counter of [counterA, counterB]) {
    await counter.waitForSelector('#board-new .ticket[data-order-id="TT-1001"]', { timeout: T });
  }
  const pressStart = (page) => page.evaluate(() => {
    const button = document.querySelector('#board-new .ticket[data-order-id="TT-1001"] [data-action="next-status"]');
    if (button) button.click();
  });
  await Promise.all([pressStart(counterA), pressStart(counterB)]);

  await counterA.waitForSelector('#board-preparing .ticket[data-order-id="TT-1001"]', { timeout: T });
  const db = await readDb(customer);
  const order = Object.values(db.orders || {}).find((o) => o.orderId === "TT-1001");
  h.check("E12 the order moved exactly once (status preparing)", Boolean(order && order.status === "preparing"), order && order.status);
  const totalA = await count(counterA, "#kitchen-board .ticket");
  const totalB = await count(counterB, "#kitchen-board .ticket");
  h.check("E12 no duplicate ticket on either counter", totalA === 1 && totalB === 1, "A=" + totalA + " B=" + totalB);
  await counterA.waitForTimeout(400);
  const refusalSeen = await Promise.all([counterA, counterB].map((p) => p.evaluate(() => (document.getElementById("live-region").textContent || "").includes("Cannot move order"))));
  h.check("E12 the losing press was refused gracefully (announced, not crashed)", refusalSeen.some(Boolean), "announced on A=" + refusalSeen[0] + ", B=" + refusalSeen[1]);
  const errors = rec.logs.filter((l) => !rec.ignoredLabels.has(l.label));
  h.check("E12 no console/page errors from the double press", errors.length === 0, errors.length === 0 ? "0 errors" : JSON.stringify(errors.slice(0, 3)));
});

} // end runAllTests()


/* ==== END TESTS ==== */

/* ------------------------------------------------------------------ */
/* Entry point                                                         */
/* ------------------------------------------------------------------ */

async function main() {
  console.log("TableTap T1 flow suite | Playwright: " + PLAYWRIGHT);
  console.log("Starting static server + headless Chrome (channel: chrome)…");
  const started = await startServer(0);
  server = started.server;
  baseUrl = started.url;
  browser = await pw.chromium.launch({ headless: true, channel: "chrome" });
  console.log("Server " + baseUrl + " | " + browser.version());

  try {
    // Harness smoke: proves the server + browser pair works before judging the app.
    await run("T00", "Harness can serve and load the customer page", async (rec, h) => {
      const ctx = await h.newContext();
      const page = await h.newPage(ctx);
      await page.goto(baseUrl + "/", { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#view-picker", { timeout: T });
      h.check("T00 index.html served over HTTP", (await page.title()).includes("TableTap"), await page.title());
      h.check("T00 file-guard warning stays hidden over HTTP", await page.evaluate(() => document.getElementById("file-warning").hidden));
    }, 30000);

    await runAllTests();


  } finally {
    if (browser) { try { await browser.close(); } catch { /* ignore */ } }
    if (server) { await new Promise((resolve) => server.close(() => resolve())); }
  }

  const checks = results.reduce((n, r) => n + r.checks.length, 0);
  const failed = results.reduce((n, r) => n + r.checks.filter((c) => !c.ok).length, 0);
  const passed = checks - failed;
  console.log("");
  console.log("SUMMARY: " + passed + " checks passed, " + failed + " failed, " + results.length + " flows, " + pagesWatched + " pages watched");
  for (const r of results) {
    const f = r.checks.filter((c) => !c.ok).length;
    if (f > 0) console.log("  FAILED FLOW " + r.id + ": " + r.title + " (" + f + " failed check(s), " + r.ms + " ms) — first: " + (r.checks.find((c) => !c.ok) || {}).name);
  }
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((error) => {
  console.error("HARNESS FAILURE: " + ((error && error.stack) || error));
  process.exitCode = 2;
});

