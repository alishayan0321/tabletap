/**
 * H3 Network Hunter — attack suite for TableTap v5 Section 12 (order submission, exactly once)
 * and the network conditions around it: offline, reload mid-send, retry after a restored frozen
 * pending, wrong device clock, slow network, reconnect.
 *
 * Runs against the delivered app in its real default mode: LOCAL MODE. Cloud Mode (Firebase) is
 * implemented in sync.js but cannot be configured here, so Cloud network paths are desk-checked
 * statically (section 7) and reported as NOT RUN at runtime.
 *
 * Usage: node tests/h3-network.test.mjs
 * Requirements: cached Playwright (no install), Chrome, the static server in tests/serve.mjs.
 * Every scenario uses a fresh browser context (fresh localStorage) and closes it in finally.
 */

import path from "node:path";
import fs from "node:fs/promises";
import { createRequire } from "node:module";
import { startServer, PROJECT_ROOT } from "./serve.mjs";

const require = createRequire(import.meta.url);
const PLAYWRIGHT = process.env.TABLETAP_PLAYWRIGHT
  || path.join(process.env.LOCALAPPDATA || "", "npm-cache", "_npx", "0b9ff77863cb6e9f", "node_modules", "playwright");

const T = 20000;                 // default selector timeout
const RELOAD_T = 15000;

let passCount = 0;
let failCount = 0;
const failures = [];
const notRuns = [];
const limitations = [];
const pageErrors = [];
const consoleErrors = [];

function check(name, condition, detail) {
  if (condition) {
    passCount += 1;
    console.log("PASS  " + name + (detail ? "  [" + detail + "]" : ""));
  } else {
    failCount += 1;
    failures.push(name + (detail ? " — " + detail : ""));
    console.log("FAIL  " + name + (detail ? "  [" + detail + "]" : ""));
  }
}

function notRun(name, why) {
  notRuns.push(name + " — " + why);
  console.log("NOT RUN  " + name + "  (" + why + ")");
}

function limitation(name, detail) {
  limitations.push(name + (detail ? " — " + detail : ""));
  console.log("LIMITATION  " + name + (detail ? "  [" + detail + "]" : ""));
}

const observations = [];
function observed(name, detail) {
  observations.push(name + (detail ? " — " + detail : ""));
  console.log("OBSERVED  " + name + (detail ? "  [" + detail + "]" : ""));
}

const findings = [];
function finding(id, severity, owner, where, problem, reproduce, expectedActual, spec, status) {
  findings.push({ id, severity, owner, where, problem, reproduce, expectedActual, spec, status });
  console.log("FINDING " + id + " | " + severity + " | owner: " + owner + " | " + where);
  console.log("        problem: " + problem);
  console.log("        repro: " + reproduce);
  console.log("        expected/actual: " + expectedActual);
  console.log("        spec: " + spec + " | status: " + status);
}

function scenarioHeader(title) {
  console.log("\n--- " + title + " ---");
}

function firstLine(error) {
  return String(error && error.message ? error.message : error).split("\n")[0];
}

// ---------------------------------------------------------------------------
// Page helpers
// ---------------------------------------------------------------------------

function watchPage(page, label) {
  page.on("pageerror", (error) => pageErrors.push("[" + label + "] " + error.message));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push("[" + label + "] " + message.text());
  });
}

async function newContext(browser) {
  return await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
}

async function openCustomer(context, baseUrl, tableNumber, label, options = {}) {
  const page = await context.newPage();
  watchPage(page, label || "customer");
  await page.goto(baseUrl + "/?table=" + tableNumber, { waitUntil: "domcontentloaded", timeout: options.timeout || T });
  await page.waitForSelector("#view-session:not([hidden])", { timeout: options.timeout || T });
  return page;
}

async function openCounter(context, baseUrl) {
  const page = await context.newPage();
  watchPage(page, "counter");
  await page.goto(baseUrl + "/counter.html", { waitUntil: "domcontentloaded", timeout: T });
  await page.waitForFunction(
    () => !document.getElementById("view-login").hidden || !document.getElementById("view-counter").hidden,
    null,
    { timeout: T }
  );
  const onLogin = await page.evaluate(() => !document.getElementById("view-login").hidden);
  if (onLogin) {
    await page.click("#btn-login"); // Local Mode, COUNTER_PIN "" → one press enters
    await page.waitForSelector("#view-counter:not([hidden])", { timeout: T });
  }
  return page;
}

// Adds a no-modifier item straight from the menu card ("+ Add" path, §16).
async function addSimpleItem(page, itemId = "double-espresso") {
  await page.click('#menu-list .menu-card[data-item-id="' + itemId + '"] [data-action="menu-add"]', { timeout: T });
  await page.waitForFunction(() => !document.getElementById("btn-begin-order").disabled, null, { timeout: T });
}

async function openReview(page) {
  await page.click("#btn-begin-order", { timeout: T });
  await page.waitForSelector("#review-sheet[open]", { timeout: T });
}

async function waitTrackerCard(page, timeout = T) {
  await page.waitForSelector("#tracker-list .order-card", { timeout });
}

// Reads the Local Mode document, the cart/pending keys and the interesting UI state in one round trip.
async function readState(page) {
  return await page.evaluate(() => {
    const rawDb = localStorage.getItem("tabletap:v1:db");
    let db = null;
    try { db = rawDb ? JSON.parse(rawDb) : null; } catch (error) { db = null; }
    const orders = db && db.orders ? Object.values(db.orders) : [];
    const pendingKeys = [];
    const cartKeys = [];
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.indexOf("tabletap:v1:pending:") === 0) pendingKeys.push(key);
      if (key && key.indexOf("tabletap:v1:cart:") === 0) cartKeys.push(key);
    }
    const review = document.getElementById("review-sheet");
    const confirm = document.getElementById("btn-confirm-send");
    const retry = document.getElementById("btn-retry-send");
    return {
      orders: orders.map(function pick(order) {
        return { orderKey: order.orderKey, orderId: order.orderId, status: order.status, tableId: order.tableId, seatingId: order.seatingId, total: order.total };
      }),
      orderCounter: db && db.meta ? db.meta.orderCounter : null,
      tableRecord: (function pickTable() {
        const tableNumber = new URLSearchParams(location.search).get("table");
        if (!db || !db.tables || !tableNumber) return null;
        return db.tables["t" + tableNumber] || null;
      })(),
      pendingKeys: pendingKeys,
      cartKeys: cartKeys,
      cartCount: ((document.getElementById("cart-count") || {}).textContent || "").trim(),
      cartTotal: ((document.getElementById("cart-total") || {}).textContent || "").trim(),
      beginDisabled: Boolean(document.getElementById("btn-begin-order").disabled),
      beginText: ((document.getElementById("btn-begin-order") || {}).textContent || "").trim(),
      reviewOpen: Boolean(review && review.open),
      reviewError: ((document.getElementById("review-error") || {}).textContent || "").trim(),
      lockedNoteVisible: Boolean(document.getElementById("review-locked-note")) && !document.getElementById("review-locked-note").hidden,
      lockedNoteText: ((document.getElementById("review-locked-note") || {}).textContent || "").trim(),
      confirmHidden: Boolean(confirm && confirm.hidden),
      confirmDisabled: Boolean(confirm && confirm.disabled),
      retryVisible: Boolean(retry && !retry.hidden),
      retryDisabled: Boolean(retry && retry.disabled),
      retryText: ((retry || {}).textContent || "").trim(),
      trackerIds: Array.from(document.querySelectorAll("#tracker-list .order-card")).map(function id(card) { return card.dataset.orderId; }),
      sessionVisible: !document.getElementById("view-session").hidden,
      expiredVisible: !document.getElementById("expired-banner").hidden,
      expiredText: ((document.getElementById("expired-banner") || {}).textContent || "").trim(),
      menuAddDisabled: Array.from(document.querySelectorAll('#menu-list .menu-card [data-action="menu-add"]')).every(function every(button) { return button.disabled; }),
      menuAddCount: document.querySelectorAll('#menu-list .menu-card [data-action="menu-add"]').length,
      onLine: navigator.onLine
    };
  });
}

function orderFor(state, orderKey) {
  return state.orders.find(function find(order) { return order.orderKey === orderKey; }) || null;
}

// Returns the first pending-submission key and its parsed value on the page, or null.
async function firstPending(page) {
  return await page.evaluate(() => {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key && key.indexOf("tabletap:v1:pending:") === 0) {
        let parsed = null;
        try { parsed = JSON.parse(localStorage.getItem(key)); } catch (error) { parsed = null; }
        return { key: key, value: parsed };
      }
    }
    return null;
  });
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

const pw = require(PLAYWRIGHT);
const { server, url } = await startServer(0);
const browser = await pw.chromium.launch({ headless: true, channel: "chrome" });
console.log("H3 network attack suite · TableTap Local Mode · server " + url + " · Playwright " + require(PLAYWRIGHT + "/package.json").version);

/* =======================================================================
 * S1. Offline in Local Mode: page loaded, then the network is cut.
 *     Local Mode must still place the order (no network needed); the counter
 *     tab already open must follow live through BroadcastChannel.
 * ===================================================================== */
scenarioHeader("S1 offline Local Mode: order + counter live update");
{
  const context = await newContext(browser);
  try {
    const counter = await openCounter(context, url);
    const customer = await openCustomer(context, url, 4, "S1-customer");

    const baseline = await readState(customer);
    check("S1.01 customer at ?table=4 entered the session view", baseline.sessionVisible && baseline.tableRecord !== null, "seatingId=" + (baseline.tableRecord && baseline.tableRecord.seatingId));
    check("S1.02 network is online before the attack", await customer.evaluate(() => navigator.onLine === true));

    await context.setOffline(true);
    check("S1.03 context offline; navigator.onLine is false", await customer.evaluate(() => navigator.onLine === false));
    const registrations = await customer.evaluate(async () => {
      const list = await navigator.serviceWorker.getRegistrations();
      return list.length;
    });
    check("S1.04 no service worker is registered (offline reload cannot be served from cache)", registrations === 0, "registrations=" + registrations);

    // §12.1 → §12.7 with no network at any step.
    await addSimpleItem(customer, "double-espresso");
    const afterAdd = await readState(customer);
    check("S1.05 item added while offline", afterAdd.cartCount === "1 item", "cart=" + afterAdd.cartCount + " / " + afterAdd.cartTotal);
    check("S1.06 cart persisted while offline", afterAdd.cartKeys.length === 1, "keys=" + afterAdd.cartKeys.join(","));

    await openReview(customer);
    const inReview = await readState(customer);
    check("S1.07 review sheet opens while offline", inReview.reviewOpen && inReview.confirmHidden === false);
    check("S1.08 review sheet saved a draft pending key (§12.1)", inReview.pendingKeys.length === 1, "key=" + inReview.pendingKeys.join(","));

    await customer.click("#btn-confirm-send");
    await waitTrackerCard(customer);
    const afterSend = await readState(customer);
    const offlineOrder = afterSend.orders[0] || null;
    check("S1.09 order was created while the context was offline (§12.6/§12.7)", afterSend.orders.length === 1, "orders=" + afterSend.orders.length);
    check("S1.10 order number allocated offline is TT-1001", Boolean(offlineOrder) && offlineOrder.orderId === "TT-1001", offlineOrder && offlineOrder.orderId);
    check("S1.11 cart cleared after success (§12.7)", afterSend.cartKeys.length === 0 && afterSend.cartCount === "0 items", "cart=" + afterSend.cartCount);
    check("S1.12 pending submission cleared after success (§12.7)", afterSend.pendingKeys.length === 0, "pending=" + afterSend.pendingKeys.join(","));
    check("S1.13 tracker shows the new order on the customer page", Boolean(offlineOrder) && afterSend.trackerIds.indexOf(offlineOrder.orderId) !== -1, "tracker=" + afterSend.trackerIds.join(","));
    check("S1.14 the order was created with navigator.onLine === false", afterSend.onLine === false);
    check("S1.15 the review sheet closed after success", afterSend.reviewOpen === false);

    // Counter tab was loaded before the network was cut; it must follow through BroadcastChannel.
    let ticketSeen = false;
    try {
      await counter.waitForFunction(
        (key) => Boolean(document.querySelector('#board-new [data-order-key="' + key + '"]')),
        offlineOrder.orderKey,
        { timeout: 8000 }
      );
      ticketSeen = true;
    } catch (error) {
      ticketSeen = false;
    }
    const counterTickets = await counter.$$eval("#board-new .ticket", (nodes) => nodes.map((node) => ({
      key: node.dataset.orderKey,
      id: (node.querySelector(".ticket-id") || {}).textContent
    })));
    check("S1.16 counter tab (already loaded) received the order live with no network", ticketSeen && counterTickets.length === 1, "tickets=" + JSON.stringify(counterTickets));
    check("S1.17 counter ticket carries the same orderId", counterTickets.length === 1 && String(counterTickets[0].id).trim() === "TT-1001", counterTickets.length ? counterTickets[0].id : "none");

    // Reload while offline: the HTTP page itself cannot be fetched (no cache, no service worker).
    let reloadError = null;
    try {
      await customer.reload({ waitUntil: "domcontentloaded", timeout: 10000 });
    } catch (error) {
      reloadError = firstLine(error);
    }
    check(
      "S1.18 reload while offline fails at the network layer (expected: static site over HTTP, no service worker)",
      Boolean(reloadError) && /ERR_INTERNET_DISCONNECTED|ERR_FAILED|ERR_CACHE|ERR_NETWORK/i.test(reloadError),
      String(reloadError)
    );
    limitation(
      "offline page reload is impossible for a static site served over HTTP",
      "the browser cannot fetch index.html; this is a hosting constraint (needs a server/Vercel; a service worker is not required by the spec), not an app data failure — the order was already safe in localStorage"
    );

    await context.setOffline(false);
    await customer.goto(url + "/?table=4", { waitUntil: "domcontentloaded", timeout: T });
    await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
    const backOnline = await readState(customer);
    check("S1.19 back online, the seating resumes", backOnline.sessionVisible && Boolean(backOnline.tableRecord));
    check("S1.20 the offline order survived the reload", backOnline.orders.length === 1 && backOnline.trackerIds.indexOf("TT-1001") !== -1, "orders=" + backOnline.orders.length + " tracker=" + backOnline.trackerIds.join(","));
    check("S1.21 cart still empty after reload", backOnline.cartKeys.length === 0);
  } catch (error) {
    check("scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * S2a. Reload with the item sheet open: the draft is not persisted, the sheet
 *      is closed and clean after reload, the table/seating is kept.
 * ===================================================================== */
scenarioHeader("S2a reload with the item sheet open");
{
  const context = await newContext(browser);
  try {
    const customer = await openCustomer(context, url, 2, "S2a");
    await customer.click('#menu-list .menu-card[data-item-id="flat-white"] .menu-card-title');
    await customer.waitForSelector("#item-sheet[open]", { timeout: T });
    await customer.check('#item-modifiers input[type="radio"][value="Large"]');
    await customer.click("#item-qty-inc");
    await customer.fill("#item-note", "no sugar");
    check("S2a.01 item sheet configured (Large ×2, note)", (await customer.textContent("#item-qty")).trim() === "2");

    await customer.reload({ waitUntil: "domcontentloaded", timeout: RELOAD_T });
    await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
    const state = await readState(customer);
    const sheetOpen = await customer.evaluate(() => document.getElementById("item-sheet").open);
    check("S2a.02 item sheet is closed after reload", sheetOpen === false);
    check("S2a.03 the unconfirmed item was not added to the cart", state.cartCount === "0 items" && state.cartKeys.length === 0, "cart=" + state.cartCount);
    check("S2a.04 no pending submission was created", state.pendingKeys.length === 0);
    check("S2a.05 table and seating kept after reload", state.sessionVisible && Boolean(state.tableRecord), "status=" + (state.tableRecord && state.tableRecord.status) + " seating=" + (state.tableRecord && state.tableRecord.seatingId));
    check("S2a.06 Begin Order locked while the cart is empty", state.beginDisabled && state.beginText === "Select at least 1 item to begin", state.beginText);
    check("S2a.07 no order was written", state.orders.length === 0);
  } catch (error) {
    check("scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * S2b. Reload while the review sheet is open before Confirm: the draft
 *      pending must be dropped, the cart restored, no order created.
 * ===================================================================== */
scenarioHeader("S2b reload during the review sheet, before Confirm");
{
  const context = await newContext(browser);
  try {
    const customer = await openCustomer(context, url, 3, "S2b");
    await addSimpleItem(customer, "double-espresso");
    await openReview(customer);
    const before = await readState(customer);
    check("S2b.01 review sheet open with a saved draft orderKey", before.reviewOpen && before.pendingKeys.length === 1);
    const draft = await firstPending(customer);
    check("S2b.02 the draft has no frozen payload yet (§12.1 vs §12.4)", Boolean(draft) && draft.value.frozen === null, draft ? "frozen=" + JSON.stringify(draft.value.frozen) : "no draft");

    await customer.reload({ waitUntil: "domcontentloaded", timeout: RELOAD_T });
    await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
    await customer.waitForFunction(() => (document.getElementById("cart-count").textContent || "").trim() === "1 item", null, { timeout: T });
    const after = await readState(customer);
    check("S2b.03 the draft pending key was discarded on reload", after.pendingKeys.length === 0, "pending=" + after.pendingKeys.join(","));
    check("S2b.04 the cart was restored", after.cartKeys.length === 1 && after.cartCount === "1 item", "cart=" + after.cartCount + " " + after.cartTotal);
    check("S2b.05 the review sheet is not reopened for a draft", after.reviewOpen === false);
    check("S2b.06 no order was written", after.orders.length === 0);
    check("S2b.07 Begin Order is enabled again with the restored cart", after.beginDisabled === false && after.beginText.indexOf("Begin Order") === 0, after.beginText);
  } catch (error) {
    check("scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * S2c. Refresh mid-cart / mid-menu: cart, table and resume.
 * ===================================================================== */
scenarioHeader("S2c reload mid-cart");
{
  const context = await newContext(browser);
  try {
    const customer = await openCustomer(context, url, 5, "S2c");
    await customer.click('#menu-list .menu-card[data-item-id="flat-white"] .menu-card-title');
    await customer.waitForSelector("#item-sheet[open]", { timeout: T });
    await customer.check('#item-modifiers input[type="radio"][value="Large"]');
    await customer.click("#item-qty-inc");
    await customer.click("#item-add-btn");
    await customer.waitForFunction(() => !document.getElementById("item-sheet").open, null, { timeout: T });
    await addSimpleItem(customer, "double-espresso");
    const before = await readState(customer);
    check("S2c.01 two lines / three items in the cart before reload", before.cartCount === "3 items" && before.cartTotal === "Rs. 1,460", "cart=" + before.cartCount + " total=" + before.cartTotal);

    await customer.reload({ waitUntil: "domcontentloaded", timeout: RELOAD_T });
    await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
    await customer.waitForFunction(() => (document.getElementById("cart-count").textContent || "").trim() === "3 items", null, { timeout: T });
    const after = await readState(customer);
    check("S2c.02 cart kept across reload", after.cartCount === "3 items" && after.cartKeys.length === 1, "cart=" + after.cartCount);
    check("S2c.03 totals kept", after.cartTotal === before.cartTotal, before.cartTotal + " → " + after.cartTotal);
    check("S2c.04 table kept and resumed", after.sessionVisible && after.tableRecord && after.tableRecord.status === "reserved");
    check("S2c.05 no pending / no order created by a plain refresh", after.pendingKeys.length === 0 && after.orders.length === 0);
  } catch (error) {
    check("scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * S2d. Confirm then immediately reload, five trials with fresh contexts.
 *      Invariant: never a half state —
 *        A) order exists once → tracker shows it, cart + pending cleared; or
 *        B) no order → frozen pending restored with "Not confirmed yet" + Retry,
 *           and Retry creates exactly one order; or
 *        C) no order → cart kept, nothing pending (reload beat the click).
 * ===================================================================== */
scenarioHeader("S2d confirm-then-reload, 5 trials");
{
  const outcomes = [];
  for (let trial = 0; trial < 5; trial += 1) {
    const context = await newContext(browser);
    const label = "S2d-trial" + (trial + 1);
    try {
      const customer = await openCustomer(context, url, 1, label);
      await addSimpleItem(customer, "double-espresso");
      await openReview(customer);

      // Fire Confirm and reload in the same turn; no waiting for the send to settle.
      await customer.evaluate(() => { document.getElementById("btn-confirm-send").click(); });
      if (trial >= 3) await customer.waitForTimeout(trial === 3 ? 10 : 40);
      let reloadFailed = null;
      try {
        await customer.reload({ waitUntil: "domcontentloaded", timeout: RELOAD_T });
      } catch (error) {
        reloadFailed = firstLine(error);
      }
      if (reloadFailed) {
        outcomes.push({ trial: trial + 1, outcome: "reload-failed", detail: reloadFailed });
        check("S2d." + (trial + 1) + " reload after Confirm succeeded", false, reloadFailed);
        continue;
      }
      await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
      // Let the async pending-resume finish (getOrder → review sheet or success path).
      await customer.waitForFunction(
        () => document.getElementById("review-sheet").open || document.querySelectorAll("#tracker-list .order-card").length > 0,
        null,
        { timeout: 6000 }
      ).catch(() => {});

      const state = await readState(customer);
      const index = trial + 1;
      if (state.orders.length === 1) {
        const order = state.orders[0];
        outcomes.push({ trial: index, outcome: "A: order written", detail: order.orderId + " key=" + order.orderKey });
        check("S2d." + index + " outcome A — order written exactly once", true, order.orderId);
        check("S2d." + index + ".a tracker shows the order", state.trackerIds.indexOf(order.orderId) !== -1, "tracker=" + state.trackerIds.join(","));
        check("S2d." + index + ".b cart cleared", state.cartKeys.length === 0 && state.cartCount === "0 items", state.cartCount);
        check("S2d." + index + ".c pending cleared", state.pendingKeys.length === 0);
        check("S2d." + index + ".d review sheet closed", state.reviewOpen === false);
      } else if (state.orders.length === 0 && state.reviewOpen && state.retryVisible) {
        outcomes.push({ trial: index, outcome: "B: frozen pending restored", detail: "review error=" + state.reviewError });
        check("S2d." + index + " outcome B — no order, frozen pending restored", true, state.reviewError);
        check("S2d." + index + ".a review sheet says Not confirmed yet (§12.9)", state.reviewError === "Not confirmed yet", state.reviewError);
        check("S2d." + index + ".b Retry is visible and enabled", state.retryVisible && state.retryDisabled === false);
        check("S2d." + index + ".c Confirm is hidden (editing/re-send locked)", state.confirmHidden === true);
        check("S2d." + index + ".d cart kept for the retry", state.cartKeys.length === 1, "cart=" + state.cartCount);
        // Retry must create exactly one order under the same key.
        const frozenState = await firstPending(customer);
        await customer.click("#btn-retry-send");
        await waitTrackerCard(customer);
        const afterRetry = await readState(customer);
        check("S2d." + index + ".e Retry created exactly one order", afterRetry.orders.length === 1, "orders=" + afterRetry.orders.length);
        check("S2d." + index + ".f Retry reused the same orderKey", Boolean(frozenState) && afterRetry.orders[0].orderKey === frozenState.value.orderKey, frozenState && frozenState.value.orderKey);
        check("S2d." + index + ".g tracker shows it and cart+pending cleared", afterRetry.trackerIds.indexOf(afterRetry.orders[0].orderId) !== -1 && afterRetry.cartKeys.length === 0 && afterRetry.pendingKeys.length === 0);
      } else if (state.orders.length === 0) {
        outcomes.push({ trial: index, outcome: "C: reload beat the click", detail: "cart=" + state.cartCount });
        check("S2d." + index + " outcome C — no order, cart kept, nothing pending", state.reviewOpen === false && state.cartKeys.length === 1 && state.cartCount === "1 item", "cart=" + state.cartCount + " pending=" + state.pendingKeys.length);
        check("S2d." + index + ".a no pending submission left behind", state.pendingKeys.length === 0);
        // Completing the flow must still yield exactly one order.
        await openReview(customer);
        await customer.click("#btn-confirm-send");
        await waitTrackerCard(customer);
        const afterSend = await readState(customer);
        check("S2d." + index + ".b finishing the flow creates exactly one order", afterSend.orders.length === 1, "orders=" + afterSend.orders.length);
      } else {
        outcomes.push({ trial: index, outcome: "FAIL: duplicate orders", detail: state.orders.length + " orders" });
        check("S2d." + index + " never more than one order for one submission", false, state.orders.length + " orders in the database");
      }
    } catch (error) {
      outcomes.push({ trial: trial + 1, outcome: "threw", detail: firstLine(error) });
      check("S2d." + (trial + 1) + " trial completed without throwing", false, firstLine(error));
    } finally {
      await context.close();
    }
  }
  console.log("S2d trial outcomes: " + JSON.stringify(outcomes));
}

/* =======================================================================
 * S3. Restored frozen pending (§12.9/§12.10) using a fabricated pending entry:
 *     order ABSENT → review restored with "Not confirmed yet" + Retry, Retry
 *     creates exactly one order under the same key.
 *     order ALREADY PRESENT → cart + pending cleared, tracker, no stuck sheet.
 * ===================================================================== */
scenarioHeader("S3 frozen pending restore + Retry (§12.9/§12.10)");
{
  const context = await newContext(browser);
  try {
    const customer = await openCustomer(context, url, 7, "S3");
    await addSimpleItem(customer, "double-espresso"); // a real cart exists before we fabricate the pending

    const fabricate = await customer.evaluate(async () => {
      const sync = await import("/sync.js"); // same module instance the page already loaded
      const identity = sync.getCurrentIdentity();
      const db = JSON.parse(localStorage.getItem("tabletap:v1:db"));
      const seatingId = db.tables.t7.seatingId;
      const frozen = {
        orderKey: "ok_frozenh3_retry1",
        orderId: "TT-1001",
        tableId: "t7",
        sessionId: identity.sessionId,
        seatingId: seatingId,
        status: "pending",
        items: [{
          itemId: "flat-white",
          name: "Flat White",
          basePrice: 450,
          unitPrice: 570,
          qty: 2,
          modifiers: [
            { group: "size", choice: "Large", priceDelta: 120 },
            { group: "milk", choice: "Regular", priceDelta: 0 }
          ],
          note: ""
        }],
        subtotal: 1140,
        taxAmount: 0,
        total: 1140,
        kitchenNote: ""
      };
      const pending = { orderKey: frozen.orderKey, orderId: "TT-1001", frozen: frozen, savedAt: Date.now() };
      sync.savePendingSubmission(identity.sessionId, seatingId, pending);
      return {
        sessionId: identity.sessionId,
        seatingId: seatingId,
        stored: localStorage.getItem("tabletap:v1:pending:" + identity.sessionId + ":" + seatingId) !== null
      };
    });
    check("S3.01 fabricated frozen pending written through sync.savePendingSubmission", fabricate.stored, "session=" + fabricate.sessionId + " seating=" + fabricate.seatingId);

    await customer.reload({ waitUntil: "domcontentloaded", timeout: RELOAD_T });
    await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
    await customer.waitForSelector("#review-sheet[open]", { timeout: T });
    await customer.waitForFunction(() => {
      const errorText = (document.getElementById("review-error").textContent || "").trim();
      const noteElement = document.getElementById("review-locked-note");
      const noteText = (noteElement.textContent || "").trim();
      return errorText.length > 0 || (!noteElement.hidden && noteText.length > 0);
    }, null, { timeout: 8000 });
    const restored = await readState(customer);
    check("S3.02 §12.10 the pending is checked on refresh and the sheet is restored", restored.reviewOpen === true);
    check(
      "S3.03 the restored sheet reports the failed attempt honestly",
      restored.reviewError === "Not confirmed yet" || (restored.reviewError === "" && /earlier attempt was not saved/i.test(restored.lockedNoteText)),
      "error=" + JSON.stringify(restored.reviewError) + " note=" + restored.lockedNoteText.slice(0, 70)
    );
    observed(
      "the restored frozen sheet says \"The earlier attempt was not saved…\" instead of \"Not confirmed yet\"",
      "Local Mode's getOrder confirmed the order absent, so openReviewSheet()'s confirmed-absent branch renders the locked note; the exact §12.9 wording is reserved for the unknown outcome, which Local Mode cannot reach"
    );
    check("S3.04 Retry is visible and enabled", restored.retryVisible && restored.retryDisabled === false, restored.retryText);
    check("S3.05 Confirm is hidden and disabled (frozen payload cannot be re-confirmed)", restored.confirmHidden === true && restored.confirmDisabled === true);
    check("S3.06 the frozen lines are static: no steppers in the review sheet", (await customer.$$eval("#review-lines button", (nodes) => nodes.length)) === 0);
    check("S3.07 kitchen note is locked", await customer.evaluate(() => document.getElementById("review-kitchen-note").disabled === true));
    check("S3.08 locked note explains the state", restored.lockedNoteVisible && /earlier attempt was not saved|Not confirmed yet/i.test(restored.lockedNoteText), restored.lockedNoteText.slice(0, 90));
    check("S3.09 frozen payload rendered (Flat White, Rs. 1,140)", (await customer.textContent("#review-lines")).includes("Flat White") && (await customer.textContent("#review-total")).trim() === "Rs. 1,140");
    const frozenBefore = await firstPending(customer);
    check("S3.10 frozen orderKey/orderId are TT-1001 under a frozen key", Boolean(frozenBefore) && frozenBefore.value.orderId === "TT-1001", frozenBefore && frozenBefore.value.orderKey);

    // Double-tap Retry: single-flight must still create exactly one order.
    await customer.evaluate(() => {
      const retry = document.getElementById("btn-retry-send");
      retry.click();
      retry.click();
    });
    await waitTrackerCard(customer);
    await customer.waitForFunction(() => (document.getElementById("review-sheet").open === false), null, { timeout: T }).catch(() => {});
    const afterRetry = await readState(customer);
    check("S3.11 Retry created exactly one order (double tap)", afterRetry.orders.length === 1, "orders=" + afterRetry.orders.length);
    check("S3.12 Retry reused the frozen orderKey", afterRetry.orders[0].orderKey === "ok_frozenh3_retry1", afterRetry.orders[0].orderKey);
    check("S3.13 Retry kept the frozen orderId TT-1001", afterRetry.orders[0].orderId === "TT-1001", afterRetry.orders[0].orderId);
    check("S3.14 tracker shows TT-1001", afterRetry.trackerIds.indexOf("TT-1001") !== -1, "tracker=" + afterRetry.trackerIds.join(","));
    check("S3.15 cart cleared after the successful retry", afterRetry.cartKeys.length === 0 && afterRetry.cartCount === "0 items");
    check("S3.16 pending cleared after the successful retry", afterRetry.pendingKeys.length === 0);
    check("S3.17 review sheet closed", afterRetry.reviewOpen === false);
    check("S3.18 only one order exists and no extra order number was consumed", afterRetry.orders.length === 1 && afterRetry.orderCounter === 1000, "orders=" + afterRetry.orders.length + " counter=" + afterRetry.orderCounter);

    // Second scenario: the order already exists for the same key (§12.10 "exists → treat as success").
    await addSimpleItem(customer, "double-espresso");
    const fabricateAgain = await customer.evaluate(async () => {
      const sync = await import("/sync.js");
      const identity = sync.getCurrentIdentity();
      const db = JSON.parse(localStorage.getItem("tabletap:v1:db"));
      const seatingId = db.tables.t7.seatingId;
      const existing = Object.values(db.orders)[0];
      const pending = {
        orderKey: existing.orderKey,
        orderId: existing.orderId,
        frozen: {
          orderKey: existing.orderKey,
          orderId: existing.orderId,
          tableId: "t7",
          sessionId: identity.sessionId,
          seatingId: seatingId,
          status: "pending",
          items: existing.items,
          subtotal: existing.subtotal,
          taxAmount: existing.taxAmount,
          total: existing.total,
          kitchenNote: ""
        },
        savedAt: Date.now()
      };
      sync.savePendingSubmission(identity.sessionId, seatingId, pending);
      return { stored: true, cartBefore: sync.loadCart(identity.sessionId, seatingId).length };
    });
    check("S3.19 cart re-added and pending fabricated for an order that already exists", fabricateAgain.cartBefore === 1, "cart=" + fabricateAgain.cartBefore);

    await customer.reload({ waitUntil: "domcontentloaded", timeout: RELOAD_T });
    await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
    await customer.waitForTimeout(400);
    const existingState = await readState(customer);
    check("S3.20 an existing order resolves the pending without a stuck review sheet", existingState.reviewOpen === false);
    check("S3.21 cart cleared because the order was already placed", existingState.cartKeys.length === 0 && existingState.cartCount === "0 items", "cart=" + existingState.cartCount);
    check("S3.22 pending cleared", existingState.pendingKeys.length === 0);
    check("S3.23 tracker still shows TT-1001 and there is still exactly one order", existingState.trackerIds.indexOf("TT-1001") !== -1 && existingState.orders.length === 1);

    limitation(
      "the ambiguous frozen state (locked editing while getOrder is unknown) is not reachable in Local Mode",
      "getOrder is a local read that returns exists/absent here; only a Cloud timeout can leave confirmedAbsent=false. §12.9's lock branch exists in isEditingLocked() and openReviewSheet() but is untested by this suite."
    );
  } catch (error) {
    check("scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * S4a. Device clock 4 hours ahead on a second tab of the same browser
 *      (same identity): resume must show the expired state and lock ordering,
 *      and must not refresh lastActivityAt.
 * ===================================================================== */
scenarioHeader("S4a clock +4h on a second tab");
{
  const context = await newContext(browser);
  try {
    const normal = await openCustomer(context, url, 8, "S4a-normal");
    const before = await readState(normal);
    const activityBefore = before.tableRecord.lastActivityAt;
    check("S4a.01 normal tab reserved the table and is not expired", before.expiredVisible === false && Boolean(activityBefore));

    const skewed = await context.newPage();
    watchPage(skewed, "S4a-skewed");
    await skewed.addInitScript((skewMs) => {
      const realNow = Date.now.bind(Date);
      Date.now = () => realNow() + skewMs;
    }, 4 * 60 * 60 * 1000);
    await skewed.goto(url + "/?table=8", { waitUntil: "domcontentloaded", timeout: T });
    await skewed.waitForSelector("#view-session:not([hidden])", { timeout: T });
    await skewed.waitForTimeout(400);
    const skewedState = await readState(skewed);
    check("S4a.02 +4h tab resumed the same seating (same identity)", skewedState.sessionVisible && Boolean(skewedState.tableRecord), "status=" + (skewedState.tableRecord && skewedState.tableRecord.status));
    check("S4a.03 expired banner is shown with the exact spec text", skewedState.expiredVisible && skewedState.expiredText === "This session has timed out, please ask staff", skewedState.expiredText);
    check("S4a.04 Begin Order is disabled and says the session timed out", skewedState.beginDisabled === true && skewedState.beginText === "This session has timed out, please ask staff", skewedState.beginText);
    check("S4a.05 menu add buttons are disabled", skewedState.menuAddDisabled === true, "adds=" + skewedState.menuAddCount);
    check("S4a.06 no order could be created from the skewed tab", skewedState.orders.length === 0, "orders=" + skewedState.orders.length);
    const after = await readState(normal);
    check("S4a.07 the skewed tab did not refresh lastActivityAt", after.tableRecord.lastActivityAt === activityBefore, "before=" + activityBefore + " after=" + after.tableRecord.lastActivityAt);
    check("S4a.08 the normal tab still considers the seating live", after.expiredVisible === false);
    limitation(
      "two tabs of one browser disagree about expiry when their clocks differ",
      "+4h tab shows the timed-out UI while the normal tab still orders; Local Mode timers come from the device clock (sync.js:2171-2174), Cloud Mode would use .info/serverTimeOffset (NOT RUN)"
    );
  } catch (error) {
    check("scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * S4b. Clock 2 hours behind: the skewed tab reserves with timestamps 2h in the
 *      past; a normal tab still sees < 3h idle → not expired, ordering works.
 * ===================================================================== */
scenarioHeader("S4b clock -2h (reservation written in the past, still inside the limit)");
{
  const context = await newContext(browser);
  try {
    const skewed = await context.newPage();
    watchPage(skewed, "S4b-skewed");
    await skewed.addInitScript((skewMs) => {
      const realNow = Date.now.bind(Date);
      Date.now = () => realNow() + skewMs;
    }, -2 * 60 * 60 * 1000);
    await skewed.goto(url + "/?table=9", { waitUntil: "domcontentloaded", timeout: T });
    await skewed.waitForSelector("#view-session:not([hidden])", { timeout: T });
    const reserved = await readState(skewed);
    const ageHours = Math.round((Date.now() - reserved.tableRecord.lastActivityAt) / 3600000);
    check("S4b.01 the -2h clock wrote lastActivityAt about 2h in the past", ageHours === 2, "ageHours=" + ageHours);

    const normal = await openCustomer(context, url, 9, "S4b-normal");
    const state = await readState(normal);
    check("S4b.02 a correct-clock tab still sees the seating as live (2h < 3h)", state.expiredVisible === false, "expired=" + state.expiredVisible);
    check("S4b.03 menu adds are enabled (Begin Order is locked only because the cart is empty)", state.menuAddDisabled === false && state.beginText === "Select at least 1 item to begin", "begin=" + state.beginText);
    await addSimpleItem(normal, "double-espresso");
    await openReview(normal);
    await normal.click("#btn-confirm-send");
    await waitTrackerCard(normal);
    const after = await readState(normal);
    check("S4b.04 the order succeeds and is written once", after.orders.length === 1, "orders=" + after.orders.length);
    limitation("Local Mode trusts the device clock for activity timestamps", "a clock 2h behind still passes because the 3h idle limit absorbs it; only a >3h skew reclassifies the seating");
  } catch (error) {
    check("scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * S4c. Clock 4 hours behind: a correct-clock tab must see the seating as
 *      expired and block adding/touch/order (§11 expired seating).
 * ===================================================================== */
scenarioHeader("S4c clock -4h (reservation looks older than the idle limit)");
{
  const context = await newContext(browser);
  try {
    const skewed = await context.newPage();
    watchPage(skewed, "S4c-skewed");
    await skewed.addInitScript((skewMs) => {
      const realNow = Date.now.bind(Date);
      Date.now = () => realNow() + skewMs;
    }, -4 * 60 * 60 * 1000);
    await skewed.goto(url + "/?table=10", { waitUntil: "domcontentloaded", timeout: T });
    await skewed.waitForSelector("#view-session:not([hidden])", { timeout: T });
    const reserved = await readState(skewed);
    const ageHours = Math.round((Date.now() - reserved.tableRecord.lastActivityAt) / 3600000);
    check("S4c.01 the -4h clock wrote lastActivityAt about 4h in the past", ageHours === 4, "ageHours=" + ageHours);
    const skewedSelf = await readState(skewed);
    check("S4c.02 the skewed tab itself does not look expired (relative clock is consistent)", skewedSelf.expiredVisible === false);

    const normal = await openCustomer(context, url, 10, "S4c-normal");
    await normal.waitForTimeout(400);
    const state = await readState(normal);
    check("S4c.03 a correct-clock tab sees the seating as expired", state.expiredVisible === true, state.expiredText);
    check("S4c.04 ordering is blocked (menu add + Begin Order disabled)", state.menuAddDisabled === true && state.beginDisabled === true, state.beginText);
    await normal.click('#menu-list .menu-card[data-item-id="double-espresso"] [data-action="menu-add"]', { force: true }).catch(() => {});
    await normal.waitForTimeout(200);
    const afterClick = await readState(normal);
    check("S4c.05 a forced click on a disabled Add does not modify the cart", afterClick.cartCount === "0 items", "cart=" + afterClick.cartCount);
    check("S4c.06 no order exists", afterClick.orders.length === 0);
    const lastActivity = afterClick.tableRecord.lastActivityAt;
    check("S4c.07 the correct-clock tab did not refresh lastActivityAt either", lastActivity === reserved.tableRecord.lastActivityAt);
    limitation(
      "Local Mode trusts the local clock, so a wrong clock can wrongly expire a healthy seating",
      "a device 4h behind writes timestamps a correct-clock tab reads as expired; §11 then blocks ordering. No data loss, but a guest can be locked out until staff clear the table"
    );
  } catch (error) {
    check("scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * S5. Slow network: every JS/CSS response delayed 500 ms.
 * ===================================================================== */
scenarioHeader("S5 slow network static assets");
{
  const context = await newContext(browser);
  try {
    const delayed = [];
    await context.route("**/*.{js,css}", async (route) => {
      delayed.push(route.request().url());
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.continue().catch(() => {});
    });
    const customer = await context.newPage();
    watchPage(customer, "S5");
    const startedAt = Date.now();
    await customer.goto(url + "/?table=11", { waitUntil: "load", timeout: 40000 });
    await customer.waitForSelector("#view-session:not([hidden])", { timeout: 40000 });
    const elapsed = Date.now() - startedAt;
    const state = await readState(customer);
    check("S5.01 the app still loads under 500 ms per-asset latency", state.sessionVisible === true, "elapsed=" + elapsed + " ms");
    check("S5.02 the route really delayed the bundle assets", delayed.length >= 4 && elapsed >= 1500, "requests=" + delayed.length + " elapsed=" + elapsed);
    check("S5.03 empty cart → Begin Order locked with the correct label", state.beginDisabled === true && state.beginText === "Select at least 1 item to begin", state.beginText);
    check("S5.04 all 18 menu items render", (await customer.locator("#menu-list .menu-card").count()) === 18);
    check("S5.05 no page errors while loading slowly", pageErrors.filter((entry) => entry.indexOf("[S5]") === 0).length === 0, pageErrors.join(" | "));
    // The order flow itself is local; it must still work after the slow load.
    await addSimpleItem(customer, "double-espresso");
    await openReview(customer);
    await customer.click("#btn-confirm-send");
    await waitTrackerCard(customer);
    const after = await readState(customer);
    check("S5.06 an order placed after a slow load succeeds exactly once", after.orders.length === 1, "orders=" + after.orders.length);
    notRun("Cloud Mode slow-network behaviour (writes, listeners, reconnect)", "needs a real Firebase project + deployed rules + a staff user; config.js is all REPLACE_ME so Cloud Mode never starts");
  } catch (error) {
    check("scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * S6. Reconnect in Local Mode: offline then online, both tabs, snapshots
 *     persist and live updates keep working.
 * ===================================================================== */
scenarioHeader("S6 reconnect with customer + counter");
{
  const context = await newContext(browser);
  try {
    const counter = await openCounter(context, url);
    const customer = await openCustomer(context, url, 12, "S6");
    const badgeText = (await customer.textContent("#sync-badge")).trim();
    check("S6.01 customer sync badge is Local (this browser only)", badgeText === "Local (this browser only)", badgeText);

    await context.setOffline(true);
    check("S6.02 offline before the first order", await customer.evaluate(() => navigator.onLine === false));
    await addSimpleItem(customer, "double-espresso");
    await openReview(customer);
    await customer.click("#btn-confirm-send");
    await waitTrackerCard(customer);
    const first = await readState(customer);
    check("S6.03 order 1 placed while offline", first.orders.length === 1, first.orders[0] && first.orders[0].orderId);
    let counterFirst = 0;
    try {
      await counter.waitForFunction(() => document.querySelectorAll("#board-new .ticket").length >= 1, null, { timeout: 8000 });
      counterFirst = await counter.$$eval("#board-new .ticket", (nodes) => nodes.length);
    } catch (error) { counterFirst = 0; }
    check("S6.04 counter saw order 1 while offline (BroadcastChannel, no network)", counterFirst === 1, "tickets=" + counterFirst);

    await context.setOffline(false);
    await customer.waitForTimeout(200);
    check("S6.05 back online; navigator.onLine true", await customer.evaluate(() => navigator.onLine === true));
    const stateAfterReconnect = await readState(customer);
    check("S6.06 snapshots persist across the offline→online transition", stateAfterReconnect.orders.length === 1 && stateAfterReconnect.trackerIds.indexOf(stateAfterReconnect.orders[0].orderId) !== -1);
    check("S6.07 sync badge unchanged after reconnect (Local Mode has no network to lose)", (await customer.textContent("#sync-badge")).trim() === "Local (this browser only)");

    await addSimpleItem(customer, "double-espresso");
    await openReview(customer);
    await customer.click("#btn-confirm-send");
    await customer.waitForFunction(() => document.querySelectorAll("#tracker-list .order-card").length === 2, null, { timeout: T });
    const second = await readState(customer);
    check("S6.08 order 2 placed after reconnect", second.orders.length === 2, "orders=" + second.orders.length);
    let counterTwo = 0;
    try {
      await counter.waitForFunction(() => document.querySelectorAll("#board-new .ticket").length >= 2, null, { timeout: 8000 });
      counterTwo = await counter.$$eval("#board-new .ticket", (nodes) => nodes.filter((node) => node.closest("#board-new")).length);
    } catch (error) { counterTwo = 0; }
    check("S6.09 counter received order 2 live after reconnect", counterTwo === 2, "tickets=" + counterTwo);
    const counterIds = await counter.$$eval("#board-new .ticket .ticket-id", (nodes) => nodes.map((node) => node.textContent.trim()));
    check("S6.10 counter shows both order ids", counterIds.length === 2 && counterIds.indexOf("TT-1001") !== -1 && counterIds.indexOf("TT-1002") !== -1, counterIds.join(","));
    const reloaded = await readState(customer);
    check("S6.11 both orders persisted in the DB", reloaded.orders.length === 2 && reloaded.orderCounter === 1002, "counter=" + reloaded.orderCounter);
    notRun("Cloud Mode reconnect (connection badge live/reconnecting, missed-write recovery)", "needs Firebase .info/connected; Local Mode connection is always 'local'");
  } catch (error) {
    check("scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * S7. Cloud Mode desk-check — static evidence only, no runtime claim.
 * ===================================================================== */
scenarioHeader("S7 Cloud Mode desk-check (static)");
{
  const syncText = await fs.readFile(path.join(PROJECT_ROOT, "sync.js"), "utf8");
  const configText = await fs.readFile(path.join(PROJECT_ROOT, "config.js"), "utf8");
  const lines = syncText.split("\n");

  function findLine(text, needle) {
    const index = text.indexOf(needle);
    if (index < 0) return null;
    return text.slice(0, index).split("\n").length;
  }
  function quote(label, text, needle, file) {
    const lineNumber = findLine(text, needle);
    if (lineNumber === null) {
      check("S7 " + label, false, "not found: " + needle);
      return null;
    }
    const sourceLine = text.split("\n")[lineNumber - 1].trim();
    check("S7 " + label, true, (file || "sync.js") + ":" + lineNumber);
    console.log("        " + (file || "sync.js") + ":" + lineNumber + "  " + sourceLine);
    return lineNumber;
  }

  quote("WRITE_TIMEOUT_MS is 8000", configText, "WRITE_TIMEOUT_MS: 8000", "config.js");
  quote("writes are wrapped by withWriteTimeout", syncText, "function withWriteTimeout(promise)");
  quote("the timeout defaults to 8000 ms", syncText, "CONFIG.WRITE_TIMEOUT_MS) > 0 ? Number(CONFIG.WRITE_TIMEOUT_MS) : 8000");
  quote("a timeout is reported as code TIMEOUT, not thrown", syncText, 'return failResult("TIMEOUT", MSG_NOT_CONFIRMED);');
  quote(".info/connected drives live/reconnecting", syncText, '.info/connected');
  quote("connected=true becomes live", syncText, 'updateConnectionStatus(connected ? "live" : "reconnecting")');
  quote(".info/serverTimeOffset feeds the clock correction", syncText, '.info/serverTimeOffset');
  quote("getServerNow uses the offset in Cloud Mode", syncText, 'if (mode === "cloud") return Date.now() + serverTimeOffset;');
  quote("single-flight map for one order key", syncText, "const pendingOrderAttempts = new Map();");
  quote("submitOrder joins the in-flight promise", syncText, "if (canJoin && pendingOrderAttempts.has(orderKey))");

  const cloudSlice = syncText.slice(
    syncText.indexOf("async function submitOrderCloud"),
    syncText.indexOf("// Allocates the next Cloud Mode order number")
  );
  check("S7 submitOrderCloud verifies /orders/{key} after a failed write (§12.8)", cloudSlice.indexOf("cloudReadOrder(orderData.orderKey)") !== -1, "cloudReadOrder present in the failure branch");
  check("S7 submitOrderCloud re-checks seating on refusal", cloudSlice.indexOf("SEATING_CLOSED") !== -1);
  const updateLine = findLine(syncText, 'await withWriteTimeout(api.update(api.ref(cloud.db), paths));');
  check("S7 the order + lastActivityAt go out in one multi-path update (§12.6)", updateLine !== null, "sync.js:" + updateLine);

  // Never fall back from Cloud to Local at runtime: exactly one assignment to `mode`.
  const assignments = lines
    .map((line, index) => ({ line: line.trim(), number: index + 1 }))
    .filter((entry) => /^mode\s*=\s*/.test(entry.line));
  check("S7 mode is assigned once, in initSync (no runtime fallback)", assignments.length === 1 && assignments[0].number === 1910, JSON.stringify(assignments));
  if (assignments.length) console.log("        sync.js:" + assignments[0].number + "  " + assignments[0].line);

  // initSync offline/stall behaviour: the CDN imports are not wrapped in the 8 s timeout.
  const initSlice = syncText.slice(syncText.indexOf("async function initCloud"), syncText.indexOf("// Starts Local Mode once"));
  const importCount = (initSlice.match(/await import\(/g) || []).length;
  check("S7 initCloud awaits the three CDN imports", importCount === 3, "imports=" + importCount);
  check("S7 the CDN imports are NOT wrapped by withWriteTimeout (unbounded init on a stalled link)", initSlice.indexOf("withWriteTimeout(await import") === -1);
  const importLine = findLine(syncText, 'const appModule = await import(cdnBase + "firebase-app.js");');
  console.log("        sync.js:" + importLine + "  " + lines[importLine - 1].trim());
  const signInLine = findLine(syncText, "signInAnonymously(cloud.auth)");
  console.log("        sync.js:" + signInLine + "  " + lines[signInLine - 1].trim() + "   (this one IS wrapped by withWriteTimeout)");
  const localSlice = syncText.slice(syncText.indexOf("async function initLocal"), syncText.indexOf("// Cloud Mode mutations"));
  check("S7 initLocal performs no network access (so Local Mode cannot hang offline)", localSlice.indexOf("fetch(") === -1 && localSlice.indexOf("import(") === -1 && localSlice.indexOf("http") === -1);

  notRun("every Cloud Mode runtime path (write timeout returned as TIMEOUT, .info/connected transitions, serverTimeOffset, single-flight across two tabs, timeout→getOrder verification, 'never fall back to Local')", "needs a real Firebase project: databaseURL + rules deployed (database.rules.json), anonymous auth enabled, a /staff/{uid} entry and email/password auth; config.js FIREBASE is REPLACE_ME, and no credential may be invented here");
}

/* =======================================================================
 * S8. Local Mode send failure injected at the storage boundary: the app must
 *     report an honest failure, keep the cart, drop the pending, and a second
 *     Confirm must create exactly one order (no lost/half state).
 * ===================================================================== */
scenarioHeader("S8 injected local write failure during Confirm");
{
  const context = await newContext(browser);
  try {
    const customer = await context.newPage();
    watchPage(customer, "S8");
    await customer.addInitScript(() => {
      const originalSetItem = Storage.prototype.setItem;
      globalThis.__h3Fail = { armed: false, writes: 0 };
      Storage.prototype.setItem = function patchedSetItem(key, value) {
        if (key === "tabletap:v1:db" && globalThis.__h3Fail.armed) {
          globalThis.__h3Fail.writes += 1;
          if (globalThis.__h3Fail.writes >= 2) throw new Error("injected write failure");
        }
        return originalSetItem.call(this, key, value);
      };
    });
    await customer.goto(url + "/?table=6", { waitUntil: "domcontentloaded", timeout: T });
    await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
    await addSimpleItem(customer, "double-espresso");
    await openReview(customer);

    // First db write = order-number allocation; second = the order itself (§12.3 then §12.6).
    await customer.evaluate(() => {
      globalThis.__h3Fail.armed = true;
      globalThis.__h3Fail.writes = 0;
      document.getElementById("btn-confirm-send").click();
    });
    await customer.waitForFunction(() => (document.getElementById("review-error").textContent || "").trim().length > 0, null, { timeout: 10000 });
    const failed = await readState(customer);
    check("S8.01 the failure is reported honestly in the review sheet", failed.reviewError.length > 0, failed.reviewError);
    check("S8.02 no order was written", failed.orders.length === 0);
    check("S8.03 the cart is kept", failed.cartKeys.length === 1 && failed.cartCount === "1 item", "cart=" + failed.cartCount);
    check("S8.04 the pending submission is dropped after a definite refusal", failed.pendingKeys.length === 0, "pending=" + failed.pendingKeys.join(","));
    check("S8.05 the review sheet stays open for another attempt", failed.reviewOpen === true);
    check("S8.06 Confirm is re-enabled after the failed attempt", failed.confirmDisabled === false, "disabled=" + failed.confirmDisabled);

    // FINDING F-001: after a definite refusal, the sheet's own next action is inert.
    await customer.evaluate(() => { globalThis.__h3Fail.armed = false; });
    await customer.click("#btn-confirm-send");
    await customer.waitForTimeout(800);
    const secondTry = await readState(customer);
    finding(
      "F-001",
      "minor",
      "B3",
      "customer.js — handleConfirmSend, first guard `if (!pending || pending.frozen) return;`, reached after handleSubmitResult's definite-refusal block sets state.pending = null",
      "After a definite refusal (storage write refused, SEATING_CLOSED, …) the review sheet stays open with an enabled \"Confirm & Send to Kitchen\" button that silently does nothing: handleSubmitResult set state.pending = null, so a second Confirm returns at `if (!pending || pending.frozen) return;`. No message change, no order, no state change.",
      "1) open ?table=6, add Double Espresso, press Begin Order 2) force a refused write (the test injects a Storage.setItem failure on the second db write, the order write) 3) read the message, press Confirm again 4) nothing happens: message unchanged, orders 0, pending 0; the only working retry is Back to menu → Begin Order → Confirm",
      "expected: the visible next action retries the order (or the sheet says what to do next); actual: the button is inert and the app looks broken",
      "Section 12.9 (keep the cart, offer the retry) and Section 21 (every failed state has a clear message and a next action)",
      "open"
    );
    check("S8.07 the visible next action after a refusal is actionable (see F-001)", secondTry.orders.length > 0, "observed: orders=" + secondTry.orders.length + ", message unchanged → inert Confirm");
    check("S8.08 the refuse path leaves no pending behind", secondTry.pendingKeys.length === 0);

    // Documented workaround: close the sheet and use Begin Order again.
    await customer.click("#review-close");
    await customer.waitForFunction(() => !document.getElementById("review-sheet").open, null, { timeout: T });
    await openReview(customer);
    await customer.click("#btn-confirm-send");
    await waitTrackerCard(customer);
    const recovered = await readState(customer);
    check("S8.09 after Back to menu + Begin Order, exactly one order is placed", recovered.orders.length === 1, "orders=" + recovered.orders.length + " id=" + (recovered.orders[0] && recovered.orders[0].orderId));
    check("S8.10 tracker shows it, cart and pending cleared", recovered.trackerIds.indexOf(recovered.orders[0].orderId) !== -1 && recovered.cartKeys.length === 0 && recovered.pendingKeys.length === 0);
    notRun("§12.8 TIMEOUT (write never resolves) and the getOrder-after-timeout verification", "Local Mode writes are synchronous localStorage operations wrapped in Web Locks; they cannot time out. TIMEOUT is Cloud-only (withWriteTimeout). §12.9's ambiguous locked-editing branch therefore cannot be reached here either.");
  } catch (error) {
    check("scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * S9. §12.2/§12.3 observable: hold the Local Mode db lock so the order-number
 *     allocation waits, and confirm the "Sending…" + disabled state is real.
 * ===================================================================== */
scenarioHeader("S9 Sending state and order-number allocation (§12.2/§12.3)");
{
  const context = await newContext(browser);
  try {
    const customer = await openCustomer(context, url, 11, "S9");
    await addSimpleItem(customer, "double-espresso");
    await openReview(customer);

    // Our lock is requested first, so the app's allocation waits behind it for ~1.2 s.
    await customer.evaluate(() => {
      globalThis.__h3Hold = navigator.locks.request("tabletap-db", () => new Promise((resolve) => setTimeout(resolve, 1200)));
    });
    await customer.evaluate(() => { document.getElementById("btn-confirm-send").click(); });
    await customer.waitForTimeout(250);
    const sending = await readState(customer);
    const confirmLabel = (await customer.textContent("#btn-confirm-send")).trim();
    check("S9.01 Confirm is disabled and says Sending… while the write is in flight (§12.2)", sending.confirmDisabled === true && /Sending/.test(confirmLabel), "label=" + JSON.stringify(confirmLabel) + " disabled=" + sending.confirmDisabled);
    check("S9.02 the cart bar is locked during the send", sending.beginDisabled === true && /Sending/.test(sending.beginText), sending.beginText);
    check("S9.03 no order exists yet while the send is in flight", sending.orders.length === 0, "orders=" + sending.orders.length);
    check("S9.04 a draft pending exists during the send", sending.pendingKeys.length === 1, "pending=" + sending.pendingKeys.length);

    await waitTrackerCard(customer, 12000);
    const done = await readState(customer);
    check("S9.05 the send completes after the delay with exactly one order", done.orders.length === 1 && done.trackerIds.indexOf(done.orders[0].orderId) !== -1, "orders=" + done.orders.length);
    check("S9.06 exactly one order number was allocated (§12.3)", Boolean(done.orders[0]) && done.orders[0].orderId === "TT-1001", done.orders[0] && done.orders[0].orderId);
    check("S9.07 the review sheet closed and the cart is cleared", done.reviewOpen === false && done.cartKeys.length === 0 && done.pendingKeys.length === 0);
  } catch (error) {
    check("S9 scenario completed without an unexpected throw", false, firstLine(error));
  } finally {
    await context.close();
  }
}

/* =======================================================================
 * Wrap-up
 * ===================================================================== */

await browser.close();
await new Promise((resolve) => server.close(resolve));

console.log("\n================ H3 SUMMARY ================");
console.log("PASS " + passCount + " · FAIL " + failCount + " · NOT RUN " + notRuns.length + " · LIMITATION " + limitations.length);
if (failures.length) {
  console.log("\nFailures:");
  for (const failure of failures) console.log(" - " + failure);
}
if (limitations.length) {
  console.log("\nLimitations observed:");
  for (const entry of limitations) console.log(" - " + entry);
}
if (notRuns.length) {
  console.log("\nNot run:");
  for (const entry of notRuns) console.log(" - " + entry);
}
if (observations.length) {
  console.log("\nObservations (behaviour noted, not a defect):");
  for (const entry of observations) console.log(" - " + entry);
}
if (findings.length) {
  console.log("\nFindings:");
  for (const item of findings) console.log(" - " + item.id + " | " + item.severity + " | owner: " + item.owner + " | " + item.where);
}

const unexpectedErrors = pageErrors.filter((entry) => !/S2d/.test(entry));
console.log("\nPage errors: " + pageErrors.length + (unexpectedErrors.length ? " → " + unexpectedErrors.join(" | ") : " (none unexpected)"));
console.log("Console errors: " + consoleErrors.length + (consoleErrors.length ? " → " + consoleErrors.slice(0, 6).join(" | ") : ""));

if (failCount > 0) process.exitCode = 1;
process.exit(process.exitCode || 0);
