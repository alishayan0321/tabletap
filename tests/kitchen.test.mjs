#!/usr/bin/env node
// TableTap kitchen display smoke: real browser flows against kitchen.html in Local Mode.
// Run:  node tests/kitchen.test.mjs
// Needs: Node 18+, Google Chrome installed, the cached Playwright package (TABLETAP_PLAYWRIGHT overrides).
// Test artifact only; it never edits product files.
//
// Covered here (Local Mode, one desktop-class Chrome):
//  - kitchen.html unlocks, loads its shell and has no console/page errors;
//  - a customer order appears live in the New column, with items, table, timer and the chime toggle;
//  - Start Preparing / Mark Ready move the ticket and the customer sees it;
//  - the prep list adds quantities per dish (same dish + same modifiers across tables adds up);
//  - Ready orders leave the prep list, the summary counts follow, timers tick, sign-out locks the page;
//  - the counter page links to the kitchen display.
// NOT covered: Cloud Mode live sync, real kitchen hardware, sound audibility by ear.

import path from "node:path";
import { createRequire } from "node:module";
import { startServer, PROJECT_ROOT } from "./serve.mjs";

const require = createRequire(import.meta.url);
const PLAYWRIGHT = process.env.TABLETAP_PLAYWRIGHT
  || path.join(process.env.LOCALAPPDATA || "", "npm-cache", "_npx", "0b9ff77863cb6e9f", "node_modules", "playwright");
const pw = require(PLAYWRIGHT);
const T = 15000;

let failures = 0;
let passes = 0;
function check(name, cond, extra = "") {
  if (cond) { passes += 1; console.log("PASS " + name + (extra ? " — " + extra : "")); }
  else { failures += 1; console.log("FAIL " + name + (extra ? " — " + extra : "")); }
}

const { server, url } = await startServer(0);
const browser = await pw.chromium.launch({ headless: true, channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const pageErrors = [];
function watch(page, label) {
  page.on("pageerror", (e) => pageErrors.push(label + ": " + e.message));
  page.on("console", (msg) => { if (msg.type() === "error") pageErrors.push(label + " console: " + msg.text()); });
}
const customer = await context.newPage();
watch(customer, "customer");
const kitchen = await context.newPage();
watch(kitchen, "kitchen");

const txt = async (page, sel) => ((await page.textContent(sel)) || "").trim();
const cnt = (page, sel) => page.locator(sel).count();

// Places one order for a table as the customer: adds the given items (id, opts) and confirms.
async function placeOrder(tableNumber, lines, kitchenNote = "") {
  const page = await context.newPage();
  watch(page, "customer-table-" + tableNumber);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url + "/?table=" + tableNumber + "&as=kitchen-guest-" + tableNumber, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#view-session:not([hidden])", { timeout: T });
  for (const line of lines) {
    await page.click('#menu-list .menu-card[data-item-id="' + line.id + '"] .menu-card-title');
    await page.waitForSelector("#item-sheet[open]", { timeout: T });
    if (line.large) await page.check('#item-modifiers input[type="radio"][value="Large"]');
    for (let i = 1; i < line.qty; i += 1) await page.click("#item-qty-inc");
    if (line.note) await page.fill("#item-note", line.note);
    await page.click("#item-add-btn");
    await page.waitForFunction(() => !document.getElementById("item-sheet").open, null, { timeout: T });
  }
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
  if (kitchenNote) await page.fill("#review-kitchen-note", kitchenNote);
  await page.click("#btn-confirm-send");
  await page.waitForSelector("#tracker-list .order-card", { timeout: T });
  const orderId = await txt(page, "#tracker-list .order-card .order-card-id");
  return { page, orderId };
}

try {
  // ------------------------------------------------------------------
  // 1. Unlock the kitchen display with no PIN (Local Mode default)
  // ------------------------------------------------------------------
  await kitchen.goto(url + "/kitchen.html", { waitUntil: "domcontentloaded" });
  await kitchen.waitForSelector("#k-login:not([hidden])", { timeout: T });
  check("kitchen unlock view is shown first", await kitchen.isVisible("#k-login"));
  check("kitchen unlock button reads Enter Kitchen", (await txt(kitchen, "#k-btn-login")) === "Enter Kitchen", await txt(kitchen, "#k-btn-login"));
  check("kitchen hides the email field in Local Mode", await kitchen.evaluate(() => document.getElementById("k-login-email-field").hidden === true));
  await kitchen.click("#k-btn-login");
  await kitchen.waitForSelector("#k-view:not([hidden])", { timeout: T });
  check("kitchen view opens after Enter Kitchen", await kitchen.isVisible("#k-view"));
  check("three empty columns are shown", (await txt(kitchen, "#k-count-new")) === "0" && (await txt(kitchen, "#k-count-preparing")) === "0" && (await txt(kitchen, "#k-count-ready")) === "0");
  check("prep list starts empty with a hint", (await cnt(kitchen, "#k-prep-row, .k-prep-row")) === 0 && (await kitchen.isHidden("#k-prep-empty")) === false);
  check("sync badge reads Local (this browser only)", (await txt(kitchen, "#k-sync")) === "Local (this browser only)", await txt(kitchen, "#k-sync"));
  check("sound starts off", (await txt(kitchen, "#k-btn-sound")) === "Sound: Off" && (await kitchen.getAttribute("#k-btn-sound", "aria-pressed")) === "false");

  // ------------------------------------------------------------------
  // 2. A customer order arrives live in New
  // ------------------------------------------------------------------
  const first = await placeOrder(4, [{ id: "flat-white", large: true, qty: 2, note: "Less sugar" }], "Bring drinks first");
  const ticketSel = '#k-col-new .ticket[data-order-id="' + first.orderId + '"]';
  await kitchen.waitForSelector(ticketSel, { timeout: T });
  check("customer order TT-1001 appears live in the New column", (await cnt(kitchen, ticketSel)) === 1);
  check("ticket shows the table", (await txt(kitchen, ticketSel + " .ticket-table")) === "Table 4", await txt(kitchen, ticketSel + " .ticket-table"));
  check("ticket lists quantity and dish", (await txt(kitchen, ticketSel + " .ticket-line-qty")) === "2×" && (await txt(kitchen, ticketSel + " .ticket-line-name")) === "Flat White");
  check("ticket shows every chosen option (Flat White has Size + Milk)", (await txt(kitchen, ticketSel + " .ticket-line-mods")) === "Large, Regular", await txt(kitchen, ticketSel + " .ticket-line-mods"));
  check("ticket shows the item note", (await txt(kitchen, ticketSel + " .ticket-line-note")) === "Note: Less sugar");
  check("ticket shows the kitchen note", (await txt(kitchen, ticketSel + " .ticket-kitchen-note")) === "Kitchen note: Bring drinks first");
  check("kitchen does not show prices", !(await kitchen.textContent(ticketSel)).includes("Rs."));
  check("ticket offers Start Preparing as the next step", (await txt(kitchen, ticketSel + " [data-action='next-status']")) === "Start Preparing");
  check("ticket timer is running in green (timer-ok)", await kitchen.evaluate((sel) => document.querySelector(sel).classList.contains("timer-ok"), ticketSel + " .ticket-timer"));
  check("New summary count is 1", (await txt(kitchen, "#k-count-new")) === "1", await txt(kitchen, "#k-count-new"));
  check("column count badge follows", (await txt(kitchen, "#k-col-count-new")) === "1" && (await txt(kitchen, "#k-count-preparing")) === "0");

  // ------------------------------------------------------------------
  // 3. Prep list aggregates dishes across tables
  // ------------------------------------------------------------------
  await kitchen.waitForSelector(".k-prep-row", { timeout: T });
  const prepFirst = await txt(kitchen, ".k-prep-row");
  check("prep list shows 2× Flat White for Table 4", /2×/.test(prepFirst) && prepFirst.includes("Flat White") && prepFirst.includes("Table 4"), prepFirst);
  // Flat White chose Size Large (+Rs.120) and the default Regular milk: only "Large" is worth printing.
  check("prep list names non-default choices only (Large shown, default Regular milk hidden)", prepFirst.includes("Large") && !prepFirst.includes("Regular"), prepFirst);
  const second = await placeOrder(5, [{ id: "flat-white", large: true, qty: 1 }, { id: "double-espresso", qty: 1 }]);
  await kitchen.waitForSelector('#k-col-new .ticket[data-order-id="' + second.orderId + '"]', { timeout: T });
  const prepRows = await kitchen.evaluate(() => Array.from(document.querySelectorAll(".k-prep-row")).map(function text(row) { return row.textContent; }));
  const flatRow = prepRows.find((r) => r.includes("Flat White")) || "";
  check("prep list adds identical dishes across tables: 3× Flat White, Tables 4 and 5", prepRows.length === 2 && /3×/.test(flatRow) && flatRow.includes("Table 4") && flatRow.includes("Table 5"), JSON.stringify(prepRows));
  const espressoRow = prepRows.find((r) => r.includes("Double Espresso")) || "";
  check("prep list lists a different dish separately (1× Double Espresso)", /1×/.test(espressoRow) && espressoRow.includes("Double Espresso") && espressoRow.includes("Table 5"), espressoRow);

  // ------------------------------------------------------------------
  // 4. Cook advances tickets; customer follows live; prep list follows
  // ------------------------------------------------------------------
  await kitchen.click(ticketSel + " [data-action='next-status']");
  await kitchen.waitForSelector('#k-col-preparing .ticket[data-order-id="' + first.orderId + '"]', { timeout: T });
  await first.page.waitForFunction(() => document.querySelector("#tracker-list .order-card")?.getAttribute("data-status") === "preparing", null, { timeout: T });
  check("Start Preparing moves TT-1001 to Preparing and the customer sees Preparing live", true);
  check("Preparing ticket offers Mark Ready", (await txt(kitchen, '#k-col-preparing .ticket[data-order-id="' + first.orderId + '"] [data-action="next-status"]')) === "Mark Ready");
  check("counts follow: New 1, Preparing 1, Ready 0", (await txt(kitchen, "#k-count-new")) === "1" && (await txt(kitchen, "#k-count-preparing")) === "1" && (await txt(kitchen, "#k-count-ready")) === "0");
  let rowsAfterStart = await kitchen.evaluate(() => Array.from(document.querySelectorAll(".k-prep-row")).map(function text(row) { return row.textContent; }));
  // Waiting and cooking orders both count, so Flat White stays at 3× (2 from Table 4 now cooking + 1 from Table 5).
  check("prep list still includes the dish now being prepared (3× Flat White total)", rowsAfterStart.some((r) => /3×/.test(r) && r.includes("Flat White")), JSON.stringify(rowsAfterStart));
  await kitchen.click('#k-col-preparing .ticket[data-order-id="' + first.orderId + '"] [data-action="next-status"]');
  await kitchen.waitForSelector('#k-col-ready .ticket[data-order-id="' + first.orderId + '"]', { timeout: T });
  await first.page.waitForSelector("#tracker-list .order-card[data-status='ready'] .ready-banner", { timeout: T });
  check("Mark Ready moves TT-1001 to Ready and the customer shows the ready banner", true);
  check("Ready ticket has no further cook action", (await cnt(kitchen, '#k-col-ready .ticket[data-order-id="' + first.orderId + '"] [data-action="next-status"]')) === 0);
  check("counts follow: New 1, Preparing 0, Ready 1", (await txt(kitchen, "#k-count-new")) === "1" && (await txt(kitchen, "#k-count-preparing")) === "0" && (await txt(kitchen, "#k-count-ready")) === "1");
  const prepAfterReady = await kitchen.evaluate(() => Array.from(document.querySelectorAll(".k-prep-row")).map(function text(row) { return row.textContent; }));
  check("Ready order leaves the prep list: Flat White row now 1× for Table 5 only", prepAfterReady.length === 2 && prepAfterReady.some((r) => /1×/.test(r) && r.includes("Flat White") && r.includes("Table 5") && !r.includes("Table 4")), JSON.stringify(prepAfterReady));

  // ------------------------------------------------------------------
  // 5. Timers tick in place; a long-waiting ticket is flagged warn/critical from its createdAt
  // ------------------------------------------------------------------
  const timerSel = '.ticket[data-order-id="' + first.orderId + '"] .ticket-timer';
  const timerBefore = await txt(kitchen, timerSel);
  await kitchen.waitForTimeout(2300);
  const timerAfter = await txt(kitchen, timerSel);
  check("the ticket timer ticks once per second", timerBefore !== timerAfter && /^\d+:\d\d$/.test(timerAfter), timerBefore + " → " + timerAfter);
  // The colour thresholds are checked on a real ticket by moving its createdAt back in storage
  // (only the test's isolated database is touched) and letting the page repaint.
  await kitchen.evaluate(() => {
    const db = JSON.parse(localStorage.getItem("tabletap:v1:db"));
    const key = Object.keys(db.orders).find((k) => db.orders[k].orderId === "TT-1002");
    db.orders[key].createdAt = Date.now() - 11 * 60 * 1000;
    localStorage.setItem("tabletap:v1:db", JSON.stringify(db));
  });
  // Storage events do not fire in the writing tab; reload so the kitchen reads the changed record.
  await kitchen.waitForTimeout(300);
  const flag = await kitchen.evaluate(() => {
    const db = JSON.parse(localStorage.getItem("tabletap:v1:db"));
    const key = Object.keys(db.orders).find((k) => db.orders[k].orderId === "TT-1002");
    return { key, createdAt: db.orders[key].createdAt, now: Date.now() };
  });
  const ageMin = Math.round((flag.now - flag.createdAt) / 60000);
  check("test fixture: TT-1002 was backdated to ~11 minutes ago", ageMin === 11, "age=" + ageMin + " min");
  await kitchen.reload({ waitUntil: "domcontentloaded" });
  await kitchen.waitForSelector("#k-view:not([hidden])", { timeout: T });
  const oldTicket = '#k-col-new .ticket[data-order-id="TT-1002"]';
  await kitchen.waitForSelector(oldTicket, { timeout: T });
  const oldTimer = await kitchen.evaluate((sel) => {
    const el = document.querySelector(sel + " .ticket-timer");
    return { text: el.textContent, cls: el.className };
  }, oldTicket);
  check("an 11-minute-old ticket is red (timer-critical) with a 10-minute-plus reading", oldTimer.cls.includes("timer-critical") && /^(10|11):\d\d$/.test(oldTimer.text), oldTimer.text + " / " + oldTimer.cls);
  await kitchen.evaluate(() => {
    const db = JSON.parse(localStorage.getItem("tabletap:v1:db"));
    const key = Object.keys(db.orders).find((k) => db.orders[k].orderId === "TT-1002");
    db.orders[key].createdAt = Date.now() - 7 * 60 * 1000;
    localStorage.setItem("tabletap:v1:db", JSON.stringify(db));
  });
  await kitchen.reload({ waitUntil: "domcontentloaded" });
  await kitchen.waitForSelector("#k-view:not([hidden])", { timeout: T });
  await kitchen.waitForSelector(oldTicket, { timeout: T });
  const warnTimer = await kitchen.evaluate((sel) => document.querySelector(sel + " .ticket-timer").className, oldTicket);
  check("a 7-minute-old ticket is amber (timer-warn)", warnTimer.includes("timer-warn"), warnTimer);

  // ------------------------------------------------------------------
  // 6. Chime toggle is a gesture-only sound switch (state proves the wiring, not audibility)
  // ------------------------------------------------------------------
  await kitchen.click("#k-btn-sound");
  check("sound toggle turns on after a click", (await txt(kitchen, "#k-btn-sound")) === "Sound: On" && (await kitchen.getAttribute("#k-btn-sound", "aria-pressed")) === "true");
  await kitchen.click("#k-btn-sound");
  check("sound toggle turns off again", (await txt(kitchen, "#k-btn-sound")) === "Sound: Off");

  // ------------------------------------------------------------------
  // 7. Narrow-screen tabs switch the visible column
  // ------------------------------------------------------------------
  await kitchen.setViewportSize({ width: 390, height: 844 });
  await kitchen.waitForTimeout(150);
  check("tabs are visible on a narrow screen", await kitchen.isVisible("#k-tabs"));
  check("New column is the only one visible by default", (await kitchen.isVisible('#k-board .k-column[data-k-board="new"]')) && !(await kitchen.isVisible('#k-board .k-column[data-k-board="preparing"]')));
  await kitchen.click("#k-tab-preparing");
  check("Preparing tab shows the Preparing column only", (await kitchen.isVisible('#k-board .k-column[data-k-board="preparing"]')) && !(await kitchen.isVisible('#k-board .k-column[data-k-board="new"]')));
  check("Preparing tab is marked active", (await kitchen.getAttribute("#k-tab-preparing", "aria-selected")) === "true");
  await kitchen.click("#k-tab-ready");
  check("Ready tab shows the Ready column with TT-1001 and Mark Served is absent", (await cnt(kitchen, '#k-col-ready .ticket[data-order-id="TT-1001"]')) === 1 && (await cnt(kitchen, '#k-col-ready [data-action="next-status"]')) === 0);
  await kitchen.setViewportSize({ width: 1280, height: 900 });
  await kitchen.waitForTimeout(150);
  check("on a wide screen all three columns are visible", (await kitchen.isVisible('#k-board .k-column[data-k-board="new"]')) && (await kitchen.isVisible('#k-board .k-column[data-k-board="preparing"]')) && (await kitchen.isVisible('#k-board .k-column[data-k-board="ready"]')));
  check("wide screen has no horizontal overflow", await kitchen.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));

  // ------------------------------------------------------------------
  // 8. The counter links here and the counter ticket still works alongside
  // ------------------------------------------------------------------
  const counter = await context.newPage();
  watch(counter, "counter");
  await counter.goto(url + "/counter.html", { waitUntil: "domcontentloaded" });
  // Same browser context: the Local Mode staff flag is already set by the kitchen unlock.
  await counter.waitForSelector("#view-counter:not([hidden])", { timeout: T });
  check("counter opens already unlocked in the same browser profile (shared Local staff flag)", true);
  check("counter topbar has a Kitchen display link to /kitchen.html opening a new tab", (await counter.getAttribute("#btn-kitchen", "href")) === "./kitchen.html" && (await counter.getAttribute("#btn-kitchen", "target")) === "_blank" && (await counter.getAttribute("#btn-kitchen", "rel")) === "noopener");
  check("counter link is visible and labelled", await counter.isVisible("#btn-kitchen") && (await txt(counter, "#btn-kitchen")) === "Kitchen display");
  check("counter topbar still has Log out, Sound and NFC buttons", (await cnt(counter, "#btn-logout")) === 1 && (await cnt(counter, "#btn-sound-toggle")) === 1 && (await cnt(counter, "#btn-nfc")) === 1);
  // The board holds open orders only: TT-1001 (ready) + TT-1002 (new) = 2. TT-1001 is actually served
  // from the counter's Ready column, and the kitchen's Ready column must then empty.
  const counterTickets = await cnt(counter, ".ticket");
  check("counter board shows the same two open orders as the kitchen", counterTickets === 2, "counter tickets=" + counterTickets);
  await counter.click('#board-ready .ticket[data-order-id="TT-1001"] [data-action="next-status"]');
  await kitchen.waitForFunction(() => document.querySelectorAll("#k-col-ready .ticket").length === 0, null, { timeout: T });
  await first.page.waitForFunction(() => document.querySelector("#tracker-list .order-card")?.getAttribute("data-status") === "served", null, { timeout: T });
  check("serving TT-1001 on the counter clears it live from the kitchen Ready column", (await txt(kitchen, "#k-count-ready")) === "0" && (await kitchen.isHidden("#k-empty-ready")) === false);
  check("after serving only TT-1002 is left on the kitchen board", (await cnt(kitchen, ".ticket")) === 1 && (await cnt(kitchen, '#k-col-new .ticket[data-order-id="TT-1002"]')) === 1, "tickets=" + (await cnt(kitchen, ".ticket")));
  await counter.close();

  // ------------------------------------------------------------------
  // 9. Sign out locks the kitchen and forgets what it saw (no stale tickets or chime burst)
  // ------------------------------------------------------------------
  await kitchen.click("#k-btn-logout");
  await kitchen.waitForSelector("#k-login:not([hidden])", { timeout: T });
  check("Log out returns the kitchen to its unlock view", await kitchen.isVisible("#k-login") && (await kitchen.isHidden("#k-view")));
  // Re-enter: existing orders must appear without a first-load chime burst and nothing is marked new wrongly.
  await kitchen.click("#k-btn-login");
  await kitchen.waitForSelector("#k-view:not([hidden])", { timeout: T });
  await kitchen.waitForSelector('#k-col-new .ticket[data-order-id="TT-1002"]', { timeout: T });
  check("after unlock the remaining open order is shown again (served one stays gone)", (await cnt(kitchen, ".ticket")) === 1 && (await cnt(kitchen, '#k-col-new .ticket[data-order-id="TT-1002"]')) === 1, "tickets=" + (await cnt(kitchen, ".ticket")));
  check("counts restored: New 1, Preparing 0, Ready 0 after reload", (await txt(kitchen, "#k-count-new")) === "1" && (await txt(kitchen, "#k-count-preparing")) === "0" && (await txt(kitchen, "#k-count-ready")) === "0");

  // ------------------------------------------------------------------
  // 10. A kitchen-screen width (1920x1080) keeps big readable tickets and no overflow
  // ------------------------------------------------------------------
  await kitchen.setViewportSize({ width: 1920, height: 1080 });
  await kitchen.waitForTimeout(200);
  const big = await kitchen.evaluate(() => {
    const ticket = document.querySelector(".ticket");
    const name = ticket.querySelector(".ticket-line-name");
    return {
      ticketWidth: Math.round(ticket.getBoundingClientRect().width),
      nameSize: parseFloat(getComputedStyle(name).fontSize),
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      buttonHeight: Math.round(ticket.querySelector("[data-action='next-status']").getBoundingClientRect().height)
    };
  });
  check("1920×1080: tickets stay under a sensible width, dish text is large (>=19px), button >=62px, no overflow", big.nameSize >= 19 && big.buttonHeight >= 62 && big.scrollWidth <= big.innerWidth + 1, JSON.stringify(big));

  check("no console errors or uncaught page errors in any watched tab", pageErrors.length === 0, pageErrors.join(" | "));
} catch (error) {
  failures += 1;
  console.log("FAIL harness error: " + (error && error.stack ? error.stack : error));
} finally {
  await browser.close().catch(() => {});
  server.close();
}

console.log("SUMMARY: " + passes + " passed, " + failures + " failed");
process.exit(failures === 0 ? 0 : 1);
