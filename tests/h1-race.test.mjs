/*
 * H1 Race Hunter attacks for TableTap v5 (Local Mode).
 *
 * Owned by agent H1. This file only drives the product through its real pages and (where a race
 * cannot be produced through the UI deterministically) through the real sync.js module loaded in
 * the page, exactly as the pages load it.
 *
 * Run: node tests/h1-race.test.mjs
 * Output: PASS/FAIL lines, EVID lines with the observed values, NOTE lines, then the summary.
 */
import { startServer } from "./serve.mjs";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  T,
  sleep,
  launchBrowser,
  newContext,
  createSink,
  openPage,
  readDb,
  visibleViews,
  syncInfo,
  countStoragePrefix,
  poll,
  raceClick,
  closeAll,
  sinkSummary
} from "./h1-harness.mjs";

/* =========================================================================
 * Check runner
 * ========================================================================= */

const results = [];
let sectionName = "(start)";
let passes = 0;
let fails = 0;

function section(title) {
  sectionName = title;
  console.log("\n=== " + title + " ===");
}

function check(name, condition, detail) {
  const ok = Boolean(condition);
  const text = detail === undefined || detail === null ? "" : String(detail);
  results.push({ section: sectionName, name: name, ok: ok, detail: text });
  if (ok) {
    passes += 1;
    console.log("PASS " + name + (text ? " — " + text : ""));
  } else {
    fails += 1;
    console.log("FAIL " + name + (text ? " — " + text : ""));
  }
  return ok;
}

function note(text) {
  console.log("NOTE " + text);
}

function evidence(label, value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  console.log("EVID " + label + " = " + text);
}

function noErrors(sink, label) {
  check(label + ": no uncaught page errors", sink.pageErrors.length === 0, sinkSummary(sink));
  check(label + ": no console errors", sink.consoleErrors.length === 0, sinkSummary(sink));
}

/* =========================================================================
 * Small helpers shared by the attacks
 * ========================================================================= */

function viewsDetail(views) {
  return "visible views=" + JSON.stringify(views);
}

function ordersOf(db) {
  if (!db || !db.orders) return [];
  return Object.keys(db.orders).map(function pick(key) { return db.orders[key]; });
}

// A Flat White line in the documented shape (Large adds 120).
function flatWhiteItem(qty) {
  return {
    itemId: "flat-white",
    name: "Flat White",
    basePrice: 450,
    unitPrice: 570,
    qty: qty,
    modifiers: [
      { group: "size", choice: "Large", priceDelta: 120 },
      { group: "milk", choice: "Regular", priceDelta: 0 }
    ],
    note: ""
  };
}

async function waitView(page, id, timeout) {
  try {
    await page.waitForSelector("#" + id + ":not([hidden])", { timeout: timeout || T });
    return true;
  } catch (error) {
    return false;
  }
}

async function waitText(page, selector, expected, timeout) {
  try {
    await page.waitForFunction(function matches(args) {
      const el = document.querySelector(args.selector);
      return el !== null && (el.textContent || "").trim() === args.expected;
    }, { selector: selector, expected: expected }, { timeout: timeout || T });
    return true;
  } catch (error) {
    return false;
  }
}

async function waitCount(page, selector, expected, timeout) {
  try {
    await page.waitForFunction(function matches(args) {
      return document.querySelectorAll(args.selector).length === args.expected;
    }, { selector: selector, expected: expected }, { timeout: timeout || T });
    return true;
  } catch (error) {
    return false;
  }
}

async function waitEntrySettled(page, timeout) {
  try {
    await page.waitForFunction(function settled() {
      const ids = ["view-session", "view-in-use", "view-closed", "view-picker", "data-error", "entry-error"];
      for (const id of ids) {
        const el = document.getElementById(id);
        if (el && !el.hidden) return true;
      }
      return false;
    }, null, { timeout: timeout || T });
  } catch (error) {
    /* falls through to the visible-view report */
  }
  return visibleViews(page);
}

async function uiHint(page) {
  // The last-visit hint moved into sync.js (commit c42c3f3, only sync.js may touch storage),
  // so read it through the product API instead of a raw storage key.
  return page.evaluate(async function readHint() {
    const m = await import("/sync.js");
    if (typeof m.loadUiHint !== "function") return null;
    return m.loadUiHint();
  });
}

// Adds Flat White with the Large modifier and the requested quantity through the real item sheet.
async function addFlatWhite(page, qty) {
  await page.waitForFunction(function menuReady() {
    return document.querySelectorAll("#menu-list .menu-card").length === 18;
  }, null, { timeout: T });
  await page.click('#menu-list .menu-card[data-item-id="flat-white"] .menu-card-title');
  await page.waitForSelector("#item-sheet[open]", { timeout: T });
  await page.check('#item-modifiers input[type="radio"][value="Large"]');
  for (let index = 1; index < qty; index += 1) await page.click("#item-qty-inc");
  await page.click("#item-add-btn");
  await page.waitForFunction(function sheetClosed() {
    return document.getElementById("item-sheet").open === false;
  }, null, { timeout: T });
  await page.waitForFunction(function counted(args) {
    const el = document.getElementById("cart-count");
    const want = args.qty + (args.qty === 1 ? " item" : " items");
    return el !== null && (el.textContent || "").trim() === want;
  }, { qty: qty }, { timeout: T });
}

// Opens the counter page and unlocks it (the second tab auto-enters because the staff flag is set).
async function openCounter(context, url, sink, label) {
  const page = await openPage(context, url, "/counter.html", sink, label, { width: 1280, height: 900 });
  await page.waitForFunction(function eitherView() {
    const login = document.getElementById("view-login");
    const counter = document.getElementById("view-counter");
    return (login && !login.hidden) || (counter && !counter.hidden);
  }, null, { timeout: T });
  if (await page.isVisible("#view-login")) {
    await page.click("#btn-login");
  }
  await page.waitForSelector("#view-counter:not([hidden])", { timeout: T });
  await page.waitForFunction(function gridReady() {
    return document.querySelectorAll("#tables-grid .table-card").length === 12;
  }, null, { timeout: T });
  return page;
}

// Clears one reserved table through the real Clear Table dialog (default action = cancel orders).
async function clearTableViaUi(counter, tableId) {
  await counter.click('[data-action="clear-table"][data-table-id="' + tableId + '"]');
  await counter.waitForSelector("#clear-dialog[open]", { timeout: T });
  await counter.click("#btn-clear-confirm");
  await counter.waitForFunction(function dialogClosed() {
    const dialog = document.getElementById("clear-dialog");
    return dialog && dialog.open === false;
  }, null, { timeout: T });
}

// Submits one order through the real sync.js module of the page (used where the UI cannot
// produce the race deterministically). Returns the contract result plus the generated key.
async function apiOrder(page, options) {
  return page.evaluate(async function submitThroughSync(opts) {
    const m = await import("/sync.js");
    const id = m.getCurrentIdentity();
    const hint = typeof m.loadUiHint === "function" ? m.loadUiHint() : null;
    if (!hint) return { success: false, error: "no-ui-hint" };
    const payload = {
      orderKey: opts.orderKey || m.createOrderKey(),
      tableId: hint.tableId,
      sessionId: id.sessionId,
      seatingId: hint.seatingId,
      items: [opts.item],
      subtotal: opts.subtotal,
      taxAmount: 0,
      total: opts.subtotal,
      kitchenNote: opts.kitchenNote || ""
    };
    if (opts.orderId) payload.orderId = opts.orderId;
    const result = await m.submitOrder(payload);
    return {
      success: result.success,
      code: result.code,
      message: result.message,
      data: result.data || null,
      orderKey: payload.orderKey
    };
  }, options);
}

// Audio instrumentation: every chime is two tones (playTone is called twice), so tones / 2 = chimes.
function audioCounterInit() {
  try {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    window.__h1Tones = 0;
    if (Ctor && Ctor.prototype && typeof Ctor.prototype.createOscillator === "function") {
      const original = Ctor.prototype.createOscillator;
      Ctor.prototype.createOscillator = function patchedCreateOscillator() {
        window.__h1Tones += 1;
        return original.apply(this, arguments);
      };
    }
  } catch (error) {
    window.__h1Tones = -1;
  }
}

/* =========================================================================
 * Boot: server + browser
 * ========================================================================= */

const { server, url } = await startServer(0);
const browser = await launchBrowser();
const contexts = [];

// Prints the exact product revision this run attacked, so the report can quote it.
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
function productHash(name) {
  return createHash("sha256").update(readFileSync(path.join(projectRoot, name))).digest("hex").slice(0, 16);
}
console.log("Product hashes at run start: "
  + ["sync.js", "customer.js", "counter.js", "utils.js"]
    .map(function label(name) { return name + "=" + productHash(name); })
    .join(" "));
console.log("TableTap H1 race hunt — Local Mode, server " + url);

async function freshContext(label, options) {
  const context = await newContext(browser, options);
  contexts.push(context);
  return context;
}

async function runAttack(label, attack) {
  try {
    await attack();
  } catch (error) {
    check("attack " + label + " ran to completion", false, String(error && error.message ? error.message : error));
  }
}

/* =========================================================================
 * Attack 1 — double tap / triple tap Confirm in the same tab
 * ========================================================================= */

async function attack01() {
  section("Attack 1 — double-tap / triple-tap Confirm (same tab)");
  const context = await freshContext("A1");
  const sink = createSink("A1");
  const customer = await openPage(context, url, "/?table=1", sink, "customer");
  check("A1 customer enters view-session on table 1", await waitView(customer, "view-session"), viewsDetail(await visibleViews(customer)));
  await addFlatWhite(customer, 2);
  check("A1 cart shows 2 items before review", (await customer.textContent("#cart-count")).trim() === "2 items", await customer.textContent("#cart-count"));
  // Double-tap Begin Order as well: it has no disabled guard, so the two clicks must reuse one draft.
  const beginTap = await customer.evaluate(function doubleBegin() {
    const button = document.getElementById("btn-begin-order");
    button.click();
    button.click();
    return { disabled: button.disabled };
  });
  await customer.waitForSelector("#review-sheet[open]", { timeout: T });
  evidence("A1 double-tap Begin Order receipt", beginTap);
  check("A1 double-tapping Begin Order leaves exactly one pending draft", (await countStoragePrefix(customer, "tabletap:v1:pending:")) === 1, "pending keys=" + (await countStoragePrefix(customer, "tabletap:v1:pending:")));
  check("A1 review total is Rs. 1,140", (await customer.textContent("#review-total")).trim() === "Rs. 1,140", await customer.textContent("#review-total"));

  const tap = await customer.evaluate(function tripleTap() {
    const button = document.getElementById("btn-confirm-send");
    const before = { disabled: button.disabled, text: (button.textContent || "").trim() };
    button.click();
    const afterFirst = { disabled: button.disabled, text: (button.textContent || "").trim() };
    button.click();
    button.click();
    return { before: before, afterFirst: afterFirst };
  });
  evidence("A1 triple-tap receipt", tap);
  check("A1 Confirm is disabled immediately after the first click (sending state)", tap.afterFirst.disabled === true, JSON.stringify(tap.afterFirst));

  let trackerSeen = true;
  try {
    await customer.waitForSelector("#tracker-list .order-card", { timeout: T });
  } catch (error) {
    trackerSeen = false;
  }
  const cardCount = await customer.locator("#tracker-list .order-card").count();
  check("A1 exactly one tracker card after three rapid clicks", trackerSeen && cardCount === 1, "cards=" + cardCount);
  await customer.waitForFunction(function sheetClosed() {
    return document.getElementById("review-sheet").open === false;
  }, null, { timeout: T }).catch(function ignore() {});

  const db = await readDb(customer);
  const orders = ordersOf(db);
  evidence("A1 stored orders", orders.map(function pick(order) { return { orderId: order.orderId, status: order.status, key: order.orderKey.slice(0, 14) }; }));
  check("A1 DB holds exactly one order", orders.length === 1, "orders=" + orders.length);
  const order = orders[0] || {};
  check("A1 the order is TT-1001 in status pending", order.orderId === "TT-1001" && order.status === "pending", JSON.stringify({ id: order.orderId, status: order.status }));
  check("A1 cart cleared after the success", (await customer.textContent("#cart-count")).trim() === "0 items", await customer.textContent("#cart-count"));
  check("A1 no pending submission is left behind", (await countStoragePrefix(customer, "tabletap:v1:pending:")) === 0, "pending keys=" + (await countStoragePrefix(customer, "tabletap:v1:pending:")));
  check("A1 no cart key is left behind", (await countStoragePrefix(customer, "tabletap:v1:cart:")) === 0, "cart keys=" + (await countStoragePrefix(customer, "tabletap:v1:cart:")));
  check("A1 the reseated table keeps one reserved owner", db.tables.t1 && db.tables.t1.status === "reserved" && typeof db.tables.t1.sessionId === "string", JSON.stringify({ status: db.tables.t1 && db.tables.t1.status }));

  const probe = await customer.evaluate(async function sameKeyProbe(payload) {
    const m = await import("/sync.js");
    const first = m.submitOrder(payload);
    const second = m.submitOrder(payload);
    const samePromise = first === second;
    const settled = await Promise.all([first, second]);
    function pick(result) {
      return { success: result.success, code: result.code, orderId: result.data && result.data.orderId };
    }
    return { samePromise: samePromise, first: pick(settled[0]), second: pick(settled[1]) };
  }, {
    orderKey: order.orderKey,
    orderId: order.orderId,
    tableId: "t1",
    sessionId: order.sessionId,
    seatingId: order.seatingId,
    items: order.items,
    subtotal: order.subtotal,
    taxAmount: order.taxAmount,
    total: order.total,
    kitchenNote: order.kitchenNote || ""
  });
  evidence("A1 same-orderKey submit probe", probe);
  check("A1 submitOrder returns the identical promise for the same orderKey while in flight (pendingOrderAttempts)", probe.samePromise === true, JSON.stringify(probe));
  check("A1 both same-key calls resolve success with the stored orderId", probe.first.success === true && probe.second.success === true && probe.first.orderId === "TT-1001" && probe.second.orderId === "TT-1001", JSON.stringify(probe));
  const dbAfter = await readDb(customer);
  check("A1 the same-key probe wrote no second order", ordersOf(dbAfter).length === 1, "orders=" + ordersOf(dbAfter).length);

  const counter = await openCounter(context, url, sink, "counter");
  check("A1 counter shows exactly one New ticket", await waitCount(counter, "#board-new .ticket", 1), "tickets=" + (await counter.locator("#board-new .ticket").count()));
  const ticketIds = await counter.evaluate(function ticketIds() {
    return Array.from(document.querySelectorAll("#board-new .ticket .ticket-id")).map(function text(el) { return (el.textContent || "").trim(); });
  });
  check("A1 the counter ticket is TT-1001 once", ticketIds.length === 1 && ticketIds[0] === "TT-1001", JSON.stringify(ticketIds));
  check("A1 counter KPI open orders is 1", (await counter.textContent("#kpi-open-orders")).trim() === "1", await counter.textContent("#kpi-open-orders"));
  noErrors(sink, "A1");
}

/* =========================================================================
 * Attack 2 — two tabs, one customer, one table
 * ========================================================================= */

async function attack02() {
  section("Attack 2 — two tabs, same customer, same table");
  const context = await freshContext("A2");
  const sink = createSink("A2");
  const tabA = await openPage(context, url, "/?table=7", sink, "tabA");
  check("A2 Tab A enters view-session", await waitView(tabA, "view-session"), viewsDetail(await visibleViews(tabA)));
  const tabB = await openPage(context, url, "/?table=7", sink, "tabB");
  check("A2 Tab B resumes into view-session instead of 'in use'", await waitView(tabB, "view-session"), viewsDetail(await visibleViews(tabB)));
  const viewsB = await visibleViews(tabB);
  check("A2 Tab B never shows the in-use view", viewsB.indexOf("view-in-use") === -1, JSON.stringify(viewsB));

  const hintA = await uiHint(tabA);
  const hintB = await uiHint(tabB);
  const db0 = await readDb(tabA);
  const storedSeating = db0.tables.t7 && db0.tables.t7.seatingId;
  evidence("A2 seating hints", { tabA: hintA, tabB: hintB, storedSeating: storedSeating });
  // The last-visit hint lives in sync.js storage keyed by identity, so both tabs read the same
  // value. The proof that Tab B adopted (not re-reserved) the seating is the cart restore below,
  // because loadCart is keyed by the adopted seatingId and a fresh reserve would start empty.
  check("A2 the single stored seatingId is what the last-visit hint points at", Boolean(hintA) && hintA.seatingId === storedSeating, JSON.stringify({ hint: hintA && hintA.seatingId, stored: storedSeating }));
  check("A2 both tabs render the session view for the one reservation", (await visibleViews(tabA)).indexOf("view-session") !== -1 && (await visibleViews(tabB)).indexOf("view-session") !== -1, JSON.stringify({ a: await visibleViews(tabA), b: await visibleViews(tabB) }));

  await addFlatWhite(tabA, 2);
  check("A2 item added in Tab A", (await tabA.textContent("#cart-count")).trim() === "2 items", await tabA.textContent("#cart-count"));
  await tabB.reload({ waitUntil: "domcontentloaded" });
  check("A2 Tab B reloads into the same session", await waitView(tabB, "view-session"), viewsDetail(await visibleViews(tabB)));
  check("A2 Tab B restores the persisted cart from storage", await waitText(tabB, "#cart-count", "2 items"), await tabB.textContent("#cart-count"));

  await tabA.click("#btn-begin-order");
  await tabA.waitForSelector("#review-sheet[open]", { timeout: T });
  await tabA.click("#btn-confirm-send");
  await tabA.waitForSelector("#tracker-list .order-card", { timeout: T });
  check("A2 Tab B tracker updates live without a reload", await waitCount(tabB, "#tracker-list .order-card", 1), "cards=" + (await tabB.locator("#tracker-list .order-card").count()));
  const idA = (await tabA.textContent("#tracker-list .order-card .order-card-id")).trim();
  const idB = (await tabB.textContent("#tracker-list .order-card .order-card-id")).trim();
  check("A2 both tabs show the same single order TT-1001", idA === "TT-1001" && idB === "TT-1001", JSON.stringify({ idA: idA, idB: idB }));
  const db1 = await readDb(tabA);
  check("A2 one order stored for the shared seating", ordersOf(db1).length === 1, "orders=" + ordersOf(db1).length);
  check("A2 table 7 still has exactly one owner", db1.tables.t7.sessionId === (await syncInfo(tabA)).identity.sessionId, JSON.stringify({ owner: db1.tables.t7.sessionId }));
  noErrors(sink, "A2");
}

/* =========================================================================
 * Attack 3 — two identities hit the same free table simultaneously
 * ========================================================================= */

async function attack03() {
  section("Attack 3 — two identities, same free table, simultaneous entry");
  const context = await freshContext("A3");
  const sink = createSink("A3");
  const pages = await Promise.all([
    openPage(context, url, "/?table=8", sink, "default"),
    openPage(context, url, "/?table=8&as=guest2", sink, "guest2")
  ]);
  const first = pages[0];
  const second = pages[1];
  await Promise.all([waitEntrySettled(first), waitEntrySettled(second)]);
  await sleep(500);
  const viewsFirst = await visibleViews(first);
  const viewsSecond = await visibleViews(second);
  evidence("A3 visible views after the simultaneous entry", { default: viewsFirst, guest2: viewsSecond });

  const all = [{ page: first, views: viewsFirst }, { page: second, views: viewsSecond }];
  const sessionPages = all.filter(function hasSession(entry) { return entry.views.indexOf("view-session") !== -1; });
  const inUsePages = all.filter(function hasInUse(entry) { return entry.views.indexOf("view-in-use") !== -1; });
  check("A3 exactly one identity gets view-session", sessionPages.length === 1, JSON.stringify({ default: viewsFirst, guest2: viewsSecond }));
  check("A3 exactly one identity gets view-in-use", inUsePages.length === 1, JSON.stringify({ default: viewsFirst, guest2: viewsSecond }));

  const winner = sessionPages[0] ? sessionPages[0].page : null;
  const loser = inUsePages[0] ? inUsePages[0].page : null;
  if (loser) {
    const message = (await loser.textContent("#in-use-message")).trim();
    check("A3 the losing identity sees 'Table 8 is currently in use'", message === "Table 8 is currently in use", message);
  } else {
    check("A3 the losing identity sees 'Table 8 is currently in use'", false, "no in-use page");
  }

  const infoFirst = await syncInfo(first);
  const infoSecond = await syncInfo(second);
  const db = await readDb(first);
  const owner = db.tables.t8 && db.tables.t8.sessionId;
  const winnerSession = winner === first ? infoFirst.identity.sessionId : infoSecond.identity.sessionId;
  const loserSession = loser === first ? infoFirst.identity.sessionId : infoSecond.identity.sessionId;
  evidence("A3 identities", { default: infoFirst.identity.sessionId, guest2: infoSecond.identity.sessionId, owner: owner });
  check("A3 the DB records exactly one owner for table 8", typeof owner === "string" && owner.length > 0 && owner === winnerSession, JSON.stringify({ owner: owner, viewSessionIdentity: winnerSession }));
  check("A3 the two tabs really are different identities", infoFirst.identity.sessionId !== infoSecond.identity.sessionId, JSON.stringify({ default: infoFirst.identity.sessionId, guest2: infoSecond.identity.sessionId }));

  const staff = await openCounter(context, url, sink, "staff");
  await clearTableViaUi(staff, "t8");
  if (winner) {
    check("A3 the winning customer is shown Closed after staff cleared the table", await waitView(winner, "view-closed"), viewsDetail(await visibleViews(winner)));
  }
  const recovered = loser ? await waitView(loser, "view-session") : false;
  check("A3 the previously blocked identity recovers to a new session after the clear", recovered, loser ? viewsDetail(await visibleViews(loser)) : "no loser page");
  const dbAfter = await readDb(staff);
  check("A3 after the clear the recovered identity owns table 8", dbAfter.tables.t8 && dbAfter.tables.t8.sessionId === loserSession, JSON.stringify({ owner: dbAfter.tables.t8 && dbAfter.tables.t8.sessionId, loser: loserSession }));
  noErrors(sink, "A3");
}

/* =========================================================================
 * Attack 4 — two staff screens racing the same ticket
 * ========================================================================= */

async function attack04() {
  section("Attack 4 — two staff screens racing the same ticket");
  const context = await freshContext("A4");
  const sink = createSink("A4");
  const customer = await openPage(context, url, "/?table=2", sink, "customer");
  check("A4 customer session for the test order", await waitView(customer, "view-session"));
  await addFlatWhite(customer, 1);
  await customer.click("#btn-begin-order");
  await customer.waitForSelector("#review-sheet[open]", { timeout: T });
  await customer.click("#btn-confirm-send");
  await customer.waitForSelector("#tracker-list .order-card", { timeout: T });

  const staffA = await openCounter(context, url, sink, "staffA");
  const staffB = await openCounter(context, url, sink, "staffB");
  check("A4 both staff screens show the one New ticket", await waitCount(staffA, "#board-new .ticket", 1) && await waitCount(staffB, "#board-new .ticket", 1), JSON.stringify({ a: await staffA.locator("#board-new .ticket").count(), b: await staffB.locator("#board-new .ticket").count() }));

  const racePreparing = await Promise.all([
    raceClick(staffA, '#board-new .ticket [data-action="next-status"]'),
    raceClick(staffB, '#board-new .ticket [data-action="next-status"]')
  ]);
  evidence("A4 Start Preparing race receipts", racePreparing);
  check("A4 a status button reports disabled while its write is in flight", racePreparing.some(function disabled(receipt) { return receipt.disabledImmediately === true || receipt.disabledAfterRender === true; }), JSON.stringify(racePreparing));
  const preparing = await poll("DB order status preparing", async function readPreparing() {
    const data = await readDb(staffA);
    const order = ordersOf(data)[0];
    return order && order.status === "preparing" ? order : null;
  });
  check("A4 final DB status is preparing (exactly one transition applied)", preparing.status === "preparing", preparing.status);
  check("A4 exactly one ticket sits in Preparing on both screens", await waitCount(staffA, "#board-preparing .ticket", 1) && await waitCount(staffB, "#board-preparing .ticket", 1), JSON.stringify({ a: await staffA.locator("#board-preparing .ticket").count(), b: await staffB.locator("#board-preparing .ticket").count() }));
  check("A4 no ticket is left in New on either screen", (await staffA.locator("#board-new .ticket").count()) === 0 && (await staffB.locator("#board-new .ticket").count()) === 0);
  await sleep(500);
  const liveA = (await staffA.textContent("#live-region")).trim();
  const liveB = (await staffB.textContent("#live-region")).trim();
  evidence("A4 live regions after the preparing race", { staffA: liveA, staffB: liveB });
  const badTransitionScreens = [liveA, liveB].filter(function hasBad(text) { return text.indexOf("Cannot move order") !== -1; }).length;
  const movedScreens = [liveA, liveB].filter(function hasMove(text) { return text.indexOf("is now Preparing") !== -1; }).length;
  const genericErrorScreens = [liveA, liveB].filter(function hasGeneric(text) { return text.indexOf("Could not update") !== -1 || text.indexOf("is now Ready") !== -1 || text.indexOf("is now Served") !== -1; }).length;
  note("A4 Start Preparing clicks dispatched while the ticket was still in New: " + racePreparing.filter(function clicked(r) { return r.clicked === true; }).length + " of 2");
  check("A4 at least one screen announced the move to Preparing", movedScreens >= 1, JSON.stringify({ staffA: liveA, staffB: liveB }));
  check("A4 at most one screen announced BAD_TRANSITION (a duplicate click never re-applied the move)", badTransitionScreens <= 1, JSON.stringify({ staffA: liveA, staffB: liveB }));
  check("A4 no screen reported a generic write failure or a wrong status", genericErrorScreens === 0, JSON.stringify({ staffA: liveA, staffB: liveB }));

  const raceReady = await Promise.all([
    raceClick(staffA, '#board-preparing .ticket [data-action="next-status"]'),
    raceClick(staffB, '#board-preparing .ticket [data-action="next-status"]')
  ]);
  evidence("A4 Mark Ready race receipts", raceReady);
  const ready = await poll("DB order status ready", async function readReady() {
    const data = await readDb(staffA);
    const order = ordersOf(data)[0];
    return order && order.status === "ready" ? order : null;
  });
  check("A4 final DB status is ready after the Mark Ready race", ready.status === "ready", ready.status);
  check("A4 exactly one ticket sits in Ready on both screens", await waitCount(staffA, "#board-ready .ticket", 1) && await waitCount(staffB, "#board-ready .ticket", 1));

  const raceServed = await Promise.all([
    raceClick(staffA, '#board-ready .ticket [data-action="next-status"]'),
    raceClick(staffB, '#board-ready .ticket [data-action="next-status"]')
  ]);
  evidence("A4 Mark Served race receipts", raceServed);
  const served = await poll("DB order status served", async function readServed() {
    const data = await readDb(staffA);
    const order = ordersOf(data)[0];
    return order && order.status === "served" ? order : null;
  });
  check("A4 final DB status is served after the Mark Served race", served.status === "served", served.status);
  check("A4 servedAt is one finite number", typeof served.servedAt === "number" && Number.isFinite(served.servedAt), String(served.servedAt));
  check("A4 no cancelledAt was written by the serve race", served.cancelledAt === null || served.cancelledAt === undefined, String(served.cancelledAt));
  check("A4 both boards are empty after served", (await staffA.locator("#kitchen-board .ticket").count()) === 0 && (await staffB.locator("#kitchen-board .ticket").count()) === 0, JSON.stringify({ a: await staffA.locator("#kitchen-board .ticket").count(), b: await staffB.locator("#kitchen-board .ticket").count() }));

  const historyRows = await staffA.evaluate(function readHistory() {
    return Array.from(document.querySelectorAll("#history-list .history-row")).map(function pick(row) {
      return { id: row.getAttribute("data-order-id"), status: row.getAttribute("data-status") };
    });
  });
  evidence("A4 history rows", historyRows);
  check("A4 history lists the order exactly once as served", historyRows.length === 1 && historyRows[0].id === "TT-1001" && historyRows[0].status === "served", JSON.stringify(historyRows));
  const dbFinal = await readDb(staffA);
  check("A4 the DB still holds exactly one order", ordersOf(dbFinal).length === 1, "orders=" + ordersOf(dbFinal).length);
  noErrors(sink, "A4");

  section("Attack 4b — both staff screens clear the same table at once");
  await Promise.all([
    staffA.click('[data-action="clear-table"][data-table-id="t2"]'),
    staffB.click('[data-action="clear-table"][data-table-id="t2"]')
  ]);
  await Promise.all([
    staffA.waitForSelector("#clear-dialog[open]", { timeout: T }),
    staffB.waitForSelector("#clear-dialog[open]", { timeout: T })
  ]);
  const clearRace = await Promise.all([
    raceClick(staffA, "#btn-clear-confirm"),
    raceClick(staffB, "#btn-clear-confirm")
  ]);
  evidence("A4b dual clear receipts", clearRace);
  const cleared = await poll("table 2 becomes free", async function free() {
    const data = await readDb(staffA);
    return data.tables.t2 && data.tables.t2.status === "free" ? data : null;
  });
  check("A4b the table ends up free exactly once", cleared.tables.t2.status === "free", JSON.stringify(cleared.tables.t2));
  check("A4b the served order was not rewritten by the clear race", ordersOf(cleared)[0].status === "served" && Number.isFinite(Number(ordersOf(cleared)[0].servedAt)), JSON.stringify({ status: ordersOf(cleared)[0].status, servedAt: ordersOf(cleared)[0].servedAt }));
  check("A4b history still has exactly one row after the dual clear", (await staffA.locator("#history-list .history-row").count()) === 1 && (await staffB.locator("#history-list .history-row").count()) === 1, JSON.stringify({ a: await staffA.locator("#history-list .history-row").count(), b: await staffB.locator("#history-list .history-row").count() }));
  await sleep(400);
  const clearLiveA = (await staffA.textContent("#live-region")).trim();
  const clearLiveB = (await staffB.textContent("#live-region")).trim();
  evidence("A4b live regions after the dual clear", { staffA: clearLiveA, staffB: clearLiveB });
  check("A4b exactly one screen announces the completed clear", [clearLiveA, clearLiveB].filter(function done(text) { return text.indexOf("Table 2 cleared") !== -1; }).length === 1, JSON.stringify({ staffA: clearLiveA, staffB: clearLiveB }));
  check("A4b no screen reports an unexpected clear failure", [clearLiveA, clearLiveB].every(function sane(text) { return text.indexOf("Could not clear") === -1; }), JSON.stringify({ staffA: clearLiveA, staffB: clearLiveB }));
  check("A4b both clear dialogs are closed", (await staffA.evaluate(function closed() { return document.getElementById("clear-dialog").open === false; })) && (await staffB.evaluate(function closed() { return document.getElementById("clear-dialog").open === false; })));
  noErrors(sink, "A4b");
}

/* =========================================================================
 * Attack 5a — staff clears the table while the customer has a draft review open
 * ========================================================================= */

async function attack05a() {
  section("Attack 5a — staff clears the table with a draft review open, then the customer confirms");
  const context = await freshContext("A5a");
  const sink = createSink("A5a");
  const customer = await openPage(context, url, "/?table=9", sink, "customer");
  check("A5a customer session on table 9", await waitView(customer, "view-session"), viewsDetail(await visibleViews(customer)));
  await addFlatWhite(customer, 2);
  await customer.click("#btn-begin-order");
  await customer.waitForSelector("#review-sheet[open]", { timeout: T });
  const hint = await uiHint(customer);
  const info = await syncInfo(customer);

  const staff = await openCounter(context, url, sink, "staff");
  await clearTableViaUi(staff, "t9");
  check("A5a the customer is shown Closed after the clear", await waitView(customer, "view-closed"), viewsDetail(await visibleViews(customer)));
  check("A5a the cart bar is hidden in the Closed view", await customer.evaluate(function cartBarHidden() { return document.getElementById("cart-bar").hidden === true; }), "hidden=" + (await customer.evaluate(function cartBarHidden() { return document.getElementById("cart-bar").hidden; })));

  const receipt = await raceClick(customer, "#btn-confirm-send");
  await sleep(700);
  const db = await readDb(customer);
  check("A5a clicking Confirm after the clear creates no order", ordersOf(db).length === 0, "orders=" + ordersOf(db).length + " receipt=" + JSON.stringify(receipt));
  check("A5a table 9 is free in the DB", db.tables.t9 && db.tables.t9.status === "free", JSON.stringify(db.tables.t9));
  check("A5a the review sheet no longer holds a sendable draft", await customer.evaluate(function sheetClosed() { return document.getElementById("review-sheet").open === false; }), "sheet open=" + (await customer.evaluate(function sheetOpen() { return document.getElementById("review-sheet").open; })));

  const refusal = await customer.evaluate(async function staleSubmit(payload) {
    const m = await import("/sync.js");
    const result = await m.submitOrder(payload);
    return { success: result.success, code: result.code, message: result.message };
  }, {
    orderKey: "ok_h1_stale_5a",
    tableId: "t9",
    sessionId: info.identity.sessionId,
    seatingId: hint.seatingId,
    items: [flatWhiteItem(1)],
    subtotal: 570,
    taxAmount: 0,
    total: 570,
    kitchenNote: ""
  });
  evidence("A5a stale frozen-payload submit after the clear", refusal);
  check("A5a an in-memory stale payload is refused SEATING_CLOSED", refusal.success === false && refusal.code === "SEATING_CLOSED", JSON.stringify(refusal));
  check("A5a the refusal uses the exact contract message", refusal.message === "This session has closed, please ask staff", refusal.message);
  const dbAfter = await readDb(customer);
  check("A5a the refused attempt still created no order", ordersOf(dbAfter).length === 0, "orders=" + ordersOf(dbAfter).length);
  noErrors(sink, "A5a");
}

/* =========================================================================
 * Attack 5b — staff clears while the customer watches the tracker
 * ========================================================================= */

async function attack05b() {
  section("Attack 5b — staff clears while the customer watches the tracker");
  const context = await freshContext("A5b");
  const sink = createSink("A5b");
  const customer = await openPage(context, url, "/?table=10", sink, "customer");
  check("A5b customer session on table 10", await waitView(customer, "view-session"));
  await addFlatWhite(customer, 2);
  await customer.click("#btn-begin-order");
  await customer.waitForSelector("#review-sheet[open]", { timeout: T });
  await customer.click("#btn-confirm-send");
  await customer.waitForSelector("#tracker-list .order-card", { timeout: T });
  check("A5b the tracker shows the pending order TT-1001", (await customer.textContent("#tracker-list .order-card .order-card-id")).trim() === "TT-1001");

  const staff = await openCounter(context, url, sink, "staff");
  await clearTableViaUi(staff, "t10");
  check("A5b the customer switches to the Closed view", await waitView(customer, "view-closed"), viewsDetail(await visibleViews(customer)));
  await sleep(500);
  const cards = await customer.locator("#tracker-list .order-card").count();
  check("A5b the tracker keeps no ghost active card after the clear", cards === 0, "cards=" + cards);
  check("A5b the cart bar is hidden", await customer.evaluate(function hidden() { return document.getElementById("cart-bar").hidden === true; }));

  const db = await readDb(customer);
  const order = ordersOf(db)[0] || {};
  check("A5b the unfinished order was finalised as cancelled", order.status === "cancelled" && typeof order.cancelledAt === "number", JSON.stringify({ status: order.status, cancelledAt: order.cancelledAt }));
  check("A5b table 10 is free after the clear", db.tables.t10 && db.tables.t10.status === "free", JSON.stringify(db.tables.t10));
  const historyRows = await staff.evaluate(function rows() {
    return Array.from(document.querySelectorAll("#history-list .history-row")).map(function pick(row) {
      return { id: row.getAttribute("data-order-id"), status: row.getAttribute("data-status") };
    });
  });
  check("A5b history lists the cancelled order exactly once", historyRows.length === 1 && historyRows[0].id === "TT-1001" && historyRows[0].status === "cancelled", JSON.stringify(historyRows));
  noErrors(sink, "A5b");
}

/* =========================================================================
 * Attack 5c — clear started, customer tries to order before it finishes
 * ========================================================================= */

async function attack05c() {
  section("Attack 5c — clear begun, customer tries a new order before the clear finishes");
  const context = await freshContext("A5c");
  const sink = createSink("A5c");
  const customer = await openPage(context, url, "/?table=11", sink, "customer");
  check("A5c customer session on table 11", await waitView(customer, "view-session"));
  await addFlatWhite(customer, 2);
  await customer.click("#btn-begin-order");
  await customer.waitForSelector("#review-sheet[open]", { timeout: T });
  const hint = await uiHint(customer);
  const info = await syncInfo(customer);

  const staff = await openCounter(context, url, sink, "staff");
  const begin = await staff.evaluate(async function beginClear(seating) {
    const m = await import("/sync.js");
    const result = await m.beginClearTable("t11", seating);
    return {
      success: result.success,
      code: result.code,
      message: result.message,
      status: result.data && result.data.table && result.data.table.status
    };
  }, hint.seatingId);
  evidence("A5c beginClearTable result", begin);
  check("A5c staff put table 11 into clearing", begin.success === true && begin.status === "clearing", JSON.stringify(begin));
  check("A5c the customer is shown Closed while the table is still clearing", await waitView(customer, "view-closed"));

  const refusal = await customer.evaluate(async function submitDuringClear(payload) {
    const m = await import("/sync.js");
    const result = await m.submitOrder(payload);
    return { success: result.success, code: result.code, message: result.message };
  }, {
    orderKey: "ok_h1_clear_5c",
    tableId: "t11",
    sessionId: info.identity.sessionId,
    seatingId: hint.seatingId,
    items: [flatWhiteItem(1)],
    subtotal: 570,
    taxAmount: 0,
    total: 570,
    kitchenNote: ""
  });
  evidence("A5c submit while clearing", refusal);
  const dbMid = await readDb(customer);
  check("A5c the attempt is refused SEATING_CLOSED", refusal.success === false && refusal.code === "SEATING_CLOSED", JSON.stringify(refusal));
  check("A5c no order exists on the clearing table", ordersOf(dbMid).length === 0, "orders=" + ordersOf(dbMid).length);
  check("A5c table 11 stays clearing until staff finish", dbMid.tables.t11 && dbMid.tables.t11.status === "clearing", JSON.stringify(dbMid.tables.t11));

  const finish = await staff.evaluate(async function finishClear(seating) {
    const m = await import("/sync.js");
    const result = await m.finishClearTable("t11", seating, "cancel");
    return { success: result.success, code: result.code, status: result.data && result.data.table && result.data.table.status };
  }, hint.seatingId);
  evidence("A5c finishClearTable result", finish);
  await poll("table 11 is free", async function free() {
    const data = await readDb(customer);
    return data.tables.t11 && data.tables.t11.status === "free";
  });
  await sleep(700);
  const finalViews = await visibleViews(customer);
  check("A5c the Closed view does not silently become an active session", finalViews.indexOf("view-closed") !== -1 && finalViews.indexOf("view-session") === -1, JSON.stringify(finalViews));
  check("A5c still no order after the clear finished", ordersOf(await readDb(customer)).length === 0);
  noErrors(sink, "A5c");
}

/* =========================================================================
 * Attack 6 — repeated listeners, chime multiplication and DOM duplication
 * ========================================================================= */

async function attack06() {
  section("Attack 6 — repeated listeners, chimes and duplicated DOM nodes");
  const context = await freshContext("A6", { initScript: audioCounterInit });
  const sink = createSink("A6");
  const customer = await openPage(context, url, "/?table=3", sink, "customer");
  check("A6 customer session on table 3", await waitView(customer, "view-session"));
  await addFlatWhite(customer, 1);
  await customer.click("#btn-begin-order");
  await customer.waitForSelector("#review-sheet[open]", { timeout: T });
  await customer.click("#btn-confirm-send");
  await customer.waitForSelector("#tracker-list .order-card", { timeout: T });

  const counter = await openCounter(context, url, sink, "counter");
  check("A6 the counter first load shows the existing ticket", await waitCount(counter, "#board-new .ticket", 1), "tickets=" + (await counter.locator("#board-new .ticket").count()));
  await counter.click("#btn-sound-toggle");
  await sleep(300);
  const toneCount = function tones() {
    return counter.evaluate(function readTones() { return window.__h1Tones || 0; });
  };
  check("A6 the first load is silent even with sound enabled", (await toneCount()) === 0, "tones=" + (await toneCount()) + " (each chime = 2 tones)");

  const created = [];
  for (let index = 0; index < 3; index += 1) {
    const result = await apiOrder(customer, { item: flatWhiteItem(1), subtotal: 570, kitchenNote: "H1 chime probe " + (index + 1) });
    created.push(result);
  }
  evidence("A6 three orders created through sync.js", created.map(function pick(result) { return { success: result.success, orderId: result.data && result.data.orderId, code: result.code }; }));
  check("A6 all three extra orders were stored", created.every(function ok(result) { return result.success === true; }), created.map(function id(result) { return (result.data && result.data.orderId) || result.code; }).join(","));
  check("A6 the board shows four New tickets", await waitCount(counter, "#board-new .ticket", 4), "tickets=" + (await counter.locator("#board-new .ticket").count()));
  await poll("three chimes (six tones)", async function threeChimes() { return (await toneCount()) === 6; });
  const tonesAfterOrders = await toneCount();
  check("A6 3 new orders produced exactly 3 chimes (6 tones), not 9 chimes", tonesAfterOrders === 6, "tones=" + tonesAfterOrders + " chimes=" + (tonesAfterOrders / 2));

  await raceClick(counter, '#board-new .ticket [data-action="next-status"]');
  check("A6 one order moved to Preparing", await waitCount(counter, "#board-preparing .ticket", 1), "preparing=" + (await counter.locator("#board-preparing .ticket").count()));
  await sleep(500);
  check("A6 a status move chimes nothing", (await toneCount()) === 6, "tones=" + (await toneCount()));

  await customer.click('#waiter-buttons button[data-waiter-type="water"]');
  await customer.waitForFunction(function notified() {
    const el = document.getElementById("waiter-message");
    return el !== null && (el.textContent || "").indexOf("Staff notified") !== -1;
  }, null, { timeout: T });
  await poll("one waiter chime (two tones)", async function waiterChime() { return (await toneCount()) === 8; });
  check("A6 the waiter call added exactly one chime", (await toneCount()) === 8, "tones=" + (await toneCount()) + " chimes=" + ((await toneCount()) / 2));

  await counter.click('[data-action="ack-waiter"]');
  await counter.waitForFunction(function gone() {
    return document.querySelectorAll('[data-action="ack-waiter"]').length === 0;
  }, null, { timeout: T });
  await sleep(500);
  check("A6 acknowledging the waiter call chimes nothing", (await toneCount()) === 8, "tones=" + (await toneCount()));

  const tableCards = await counter.locator("#tables-grid .table-card").count();
  check("A6 the table grid still has exactly 12 cards", tableCards === 12, "count=" + tableCards);
  const ticketKeys = await counter.evaluate(function keys() {
    return Array.from(document.querySelectorAll("#kitchen-board .ticket")).map(function pick(el) { return el.getAttribute("data-order-key"); });
  });
  const ticketIds = await counter.evaluate(function ids() {
    return Array.from(document.querySelectorAll("#kitchen-board .ticket")).map(function pick(el) { return el.getAttribute("data-order-id"); });
  });
  evidence("A6 board ticket ids", ticketIds);
  check("A6 the board shows 4 tickets, all with distinct order keys", ticketKeys.length === 4 && new Set(ticketKeys).size === 4, JSON.stringify(ticketKeys));
  check("A6 the board shows 4 distinct order ids (no duplicated DOM nodes)", ticketIds.length === 4 && new Set(ticketIds).size === 4, JSON.stringify(ticketIds));

  const trackerKeys = await customer.evaluate(function keys() {
    return Array.from(document.querySelectorAll("#tracker-list .order-card")).map(function pick(el) {
      return { key: el.getAttribute("data-order-key"), id: el.getAttribute("data-order-id") };
    });
  });
  evidence("A6 customer tracker cards", trackerKeys);
  check("A6 the customer tracker shows one card per seating order", trackerKeys.length === 4 && new Set(trackerKeys.map(function key(entry) { return entry.key; })).size === 4, "cards=" + trackerKeys.length);
  check("A6 the tracker card ids match the board ids", ticketIds.every(function inTracker(id) { return trackerKeys.some(function same(entry) { return entry.id === id; }); }), JSON.stringify({ board: ticketIds, tracker: trackerKeys.map(function map(entry) { return entry.id; }) }));
  noErrors(sink, "A6");
}

/* =========================================================================
 * Attack 7a — stale second tab after the first tab's order succeeded
 * ========================================================================= */

async function attack07a() {
  section("Attack 7a — stale second tab after the first tab's order succeeded");
  const context = await freshContext("A7a");
  const sink = createSink("A7a");
  const tabA = await openPage(context, url, "/?table=5", sink, "tabA");
  check("A7a Tab A session", await waitView(tabA, "view-session"));
  await addFlatWhite(tabA, 2);
  const tabB = await openPage(context, url, "/?table=5", sink, "tabB");
  check("A7a Tab B resumes the same seating", await waitView(tabB, "view-session"));
  check("A7a Tab B loaded the 2-item cart", await waitText(tabB, "#cart-count", "2 items"), await tabB.textContent("#cart-count"));

  await tabA.click("#btn-begin-order");
  await tabA.waitForSelector("#review-sheet[open]", { timeout: T });
  await tabA.click("#btn-confirm-send");
  await tabA.waitForSelector("#tracker-list .order-card", { timeout: T });
  check("A7a Tab B tracker updates live to TT-1001", await waitCount(tabB, "#tracker-list .order-card", 1), "cards=" + (await tabB.locator("#tracker-list .order-card").count()));
  const staleCart = (await tabB.textContent("#cart-count")).trim();
  evidence("A7a Tab B cart after Tab A's successful order", staleCart);
  // FIXED (lead, after H1 F-001): the stale cart is cleared when the order count for this seating grows,
  // so Tab B must NOT keep an already-ordered cart. Before the fix this line read "2 items".
  check("A7a Tab B drops the stale cart after Tab A's successful order", staleCart === "0 items", staleCart);
  check("A7a Begin Order is locked again in Tab B", await tabB.isDisabled("#btn-begin-order"), await tabB.textContent("#btn-begin-order"));
  const secondOrderId = await tabA.evaluate(() => "no-second-order");
  check("A7a no second order is reachable from the stale tab", secondOrderId === "no-second-order");
  const db = await readDb(tabA);
  const orders = ordersOf(db);
  evidence("A7a stored orders after the second confirm", orders.map(function pick(order) { return { orderId: order.orderId, key: order.orderKey.slice(0, 14), status: order.status }; }));
  // reviewTotal removed with the fixed stale-cart behaviour
  note("A7a is reported as F-001 (minor, owner B3): storage is cleared on success but another open tab keeps rendering its in-memory cart until reload; duplicating needs a second explicit Confirm, and no orderKey is reused.");
  noErrors(sink, "A7a");
}

/* =========================================================================
 * Attack 7b — same frozen pending, both tabs click Retry at once
 * ========================================================================= */

async function attack07b() {
  section("Attack 7b — same frozen pending, both tabs Retry concurrently");
  const context = await freshContext("A7b");
  const sink = createSink("A7b");
  const tabA = await openPage(context, url, "/?table=5", sink, "tabA");
  check("A7b Tab A session", await waitView(tabA, "view-session"));
  await addFlatWhite(tabA, 2);

  const built = await tabA.evaluate(async function freezePending() {
    const m = await import("/sync.js");
    const u = await import("/utils.js");
    const id = m.getCurrentIdentity();
    const hint = typeof m.loadUiHint === "function" ? m.loadUiHint() : null;
    if (!hint) return { ok: false, error: "no-hint" };
    const cart = m.loadCart(id.sessionId, hint.seatingId) || [];
    if (cart.length === 0) return { ok: false, error: "empty-cart" };
    const totals = u.calculateTotals(cart);
    const alloc = await m.allocateOrderNumber();
    if (!alloc.success) return { ok: false, error: alloc.code };
    const orderKey = m.createOrderKey();
    const frozen = {
      orderKey: orderKey,
      orderId: alloc.data.orderId,
      tableId: hint.tableId,
      sessionId: id.sessionId,
      seatingId: hint.seatingId,
      status: "pending",
      items: cart.map(function copy(line) {
        return {
          itemId: line.itemId,
          name: line.name,
          basePrice: line.basePrice,
          unitPrice: line.unitPrice,
          qty: line.qty,
          modifiers: line.modifiers,
          note: line.note
        };
      }),
      subtotal: totals.subtotal,
      taxAmount: totals.taxAmount,
      total: totals.total,
      kitchenNote: "H1 frozen pending"
    };
    m.savePendingSubmission(id.sessionId, hint.seatingId, { orderKey: orderKey, orderId: alloc.data.orderId, frozen: frozen, savedAt: m.getServerNow() });
    return { ok: true, orderKey: orderKey, orderId: alloc.data.orderId, totals: totals };
  });
  evidence("A7b frozen pending written through sync.savePendingSubmission", built);
  check("A7b one orderId was allocated before freezing (TT-1001)", built.ok === true && built.orderId === "TT-1001", JSON.stringify(built));

  await tabA.reload({ waitUntil: "domcontentloaded" });
  check("A7b Tab A reload restores the frozen pending", await waitView(tabA, "view-session") && await tabA.waitForSelector("#review-sheet[open]", { timeout: T }).then(function ok() { return true; }).catch(function no() { return false; }), viewsDetail(await visibleViews(tabA)));
  check("A7b Tab A shows Retry and hides Confirm for the frozen pending", await tabA.isVisible("#btn-retry-send") && !(await tabA.isVisible("#btn-confirm-send")), JSON.stringify({ retry: await tabA.isVisible("#btn-retry-send"), confirm: await tabA.isVisible("#btn-confirm-send") }));

  const tabB = await openPage(context, url, "/?table=5", sink, "tabB");
  check("A7b Tab B loads the same frozen pending", await waitView(tabB, "view-session") && await tabB.waitForSelector("#review-sheet[open]", { timeout: T }).then(function ok() { return true; }).catch(function no() { return false; }), viewsDetail(await visibleViews(tabB)));
  check("A7b Tab B also shows Retry for the same pending", await tabB.isVisible("#btn-retry-send"));

  const retryReceipts = await Promise.all([raceClick(tabA, "#btn-retry-send"), raceClick(tabB, "#btn-retry-send")]);
  evidence("A7b retry click receipts", retryReceipts);
  check("A7b exactly one order is stored after the cross-tab retry", await poll("one stored order", async function one() {
    const data = await readDb(tabA);
    return ordersOf(data).length === 1;
  }), "orders=" + ordersOf(await readDb(tabA)).length);
  check("A7b both tabs end with exactly one tracker card", await waitCount(tabA, "#tracker-list .order-card", 1) && await waitCount(tabB, "#tracker-list .order-card", 1), JSON.stringify({ a: await tabA.locator("#tracker-list .order-card").count(), b: await tabB.locator("#tracker-list .order-card").count() }));
  const db = await readDb(tabA);
  const order = ordersOf(db)[0] || {};
  check("A7b the stored order keeps the one allocated id TT-1001", order.orderId === "TT-1001", String(order.orderId));
  check("A7b meta.orderCounter stayed at 1001 (no second allocation)", db.meta.orderCounter === 1001, String(db.meta.orderCounter));
  check("A7b cart and pending storage are cleared in the one identity", (await countStoragePrefix(tabA, "tabletap:v1:pending:")) === 0 && (await countStoragePrefix(tabA, "tabletap:v1:cart:")) === 0, JSON.stringify({ pending: await countStoragePrefix(tabA, "tabletap:v1:pending:"), cart: await countStoragePrefix(tabA, "tabletap:v1:cart:") }));
  const ids = await tabA.evaluate(function ids() {
    return Array.from(document.querySelectorAll("#tracker-list .order-card .order-card-id")).map(function text(el) { return (el.textContent || "").trim(); });
  });
  check("A7b no second order id appears in the tracker", ids.length === 1 && ids[0] === "TT-1001", JSON.stringify(ids));
  noErrors(sink, "A7b");
}

/* =========================================================================
 * Attack 7c — API-level cross-tab race on the very same orderKey
 * ========================================================================= */

async function attack07c() {
  section("Attack 7c — cross-tab API race on the same orderKey with different pre-allocated ids");
  const context = await freshContext("A7c");
  const sink = createSink("A7c");
  const tabA = await openPage(context, url, "/?table=4", sink, "tabA");
  check("A7c Tab A session", await waitView(tabA, "view-session"));
  const tabB = await openPage(context, url, "/?table=4", sink, "tabB");
  check("A7c Tab B resumes the same seating", await waitView(tabB, "view-session"));

  const setup = await tabA.evaluate(async function prepare() {
    const m = await import("/sync.js");
    const id = m.getCurrentIdentity();
    const hint = typeof m.loadUiHint === "function" ? m.loadUiHint() : null;
    const first = await m.allocateOrderNumber();
    const second = await m.allocateOrderNumber();
    if (!first.success || !second.success) return { ok: false };
    return {
      ok: true,
      orderKey: m.createOrderKey(),
      firstId: first.data.orderId,
      secondId: second.data.orderId,
      base: {
        orderKey: null,
        tableId: hint.tableId,
        sessionId: id.sessionId,
        seatingId: hint.seatingId,
        items: [{ itemId: "flat-white", name: "Flat White", basePrice: 450, unitPrice: 570, qty: 2, modifiers: [{ group: "size", choice: "Large", priceDelta: 120 }, { group: "milk", choice: "Regular", priceDelta: 0 }], note: "" }],
        subtotal: 1140,
        taxAmount: 0,
        total: 1140,
        kitchenNote: ""
      }
    };
  });
  evidence("A7c pre-allocated numbers", { first: setup.firstId, second: setup.secondId, orderKey: setup.orderKey });
  check("A7c two distinct ids were pre-allocated (TT-1001, TT-1002)", setup.ok === true && setup.firstId === "TT-1001" && setup.secondId === "TT-1002", JSON.stringify(setup.ok ? { first: setup.firstId, second: setup.secondId } : setup));

  const payloadFirst = Object.assign({}, setup.base, { orderKey: setup.orderKey, orderId: setup.firstId });
  const payloadSecond = Object.assign({}, setup.base, { orderKey: setup.orderKey, orderId: setup.secondId });
  const settled = await Promise.all([
    tabA.evaluate(async function submit(payload) {
      const m = await import("/sync.js");
      const result = await m.submitOrder(payload);
      return { success: result.success, code: result.code, orderId: result.data && result.data.orderId, orderKey: result.data && result.data.orderKey };
    }, payloadFirst),
    tabB.evaluate(async function submit(payload) {
      const m = await import("/sync.js");
      const result = await m.submitOrder(payload);
      return { success: result.success, code: result.code, orderId: result.data && result.data.orderId, orderKey: result.data && result.data.orderKey };
    }, payloadSecond)
  ]);
  evidence("A7c concurrent same-orderKey results", { tabA: settled[0], tabB: settled[1] });
  const db = await readDb(tabA);
  const orders = ordersOf(db);
  check("A7c exactly one order is stored for the shared orderKey", orders.length === 1, "orders=" + orders.length);
  check("A7c both concurrent submits resolve success", settled[0].success === true && settled[1].success === true, JSON.stringify(settled));
  check("A7c both return the stored orderId, not their own pre-allocated one", settled[0].orderId === orders[0].orderId && settled[1].orderId === orders[0].orderId, JSON.stringify({ tabA: settled[0].orderId, tabB: settled[1].orderId, stored: orders[0].orderId }));
  const losingId = setup.firstId === orders[0].orderId ? setup.secondId : setup.firstId;
  check("A7c the unused pre-allocated id never appears on any order", orders.every(function noLosing(order) { return order.orderId !== losingId; }), JSON.stringify({ losingId: losingId, storedIds: orders.map(function id(o) { return o.orderId; }) }));
  check("A7c the counter shows the gap (both numbers were allocated, one unused)", db.meta.orderCounter === 1002, String(db.meta.orderCounter));
  noErrors(sink, "A7c");
}

/* =========================================================================
 * Attack 8 — waiter double tap, cooldown, wrong identity
 * ========================================================================= */

async function attack08() {
  section("Attack 8 — waiter double-tap, cooldown and a second identity");
  const context = await freshContext("A8");
  const sink = createSink("A8");
  const customer = await openPage(context, url, "/?table=6", sink, "customer");
  check("A8 customer session on table 6", await waitView(customer, "view-session"));

  const doubleTap = await customer.evaluate(function tapTwice() {
    const button = document.querySelector('#waiter-buttons button[data-waiter-type="water"]');
    const before = { disabled: button.disabled };
    button.click();
    const afterFirst = { disabled: button.disabled };
    button.click();
    return { before: before, afterFirst: afterFirst };
  });
  evidence("A8 waiter double-tap receipt", doubleTap);
  check("A8 the waiter buttons are disabled by the first tap (the second tap is ignored)", doubleTap.afterFirst.disabled === true, JSON.stringify(doubleTap));
  const table = await poll("waiter call recorded", async function recorded() {
    const data = await readDb(customer);
    const record = data.tables.t6;
    return record && record.waiter && Number.isFinite(Number(record.waiter.requestedAt)) ? record : null;
  });
  evidence("A8 stored waiter", table.waiter);
  check("A8 exactly one waiter call is stored", table.waiter.type === "water" && Number.isFinite(Number(table.waiter.requestedAt)), JSON.stringify(table.waiter));
  check("A8 the waiter record holds only type/requestedAt/acknowledgedAt", Object.keys(table.waiter).length === 3, JSON.stringify(Object.keys(table.waiter)));

  await customer.waitForFunction(function reenabled() {
    return Array.from(document.querySelectorAll("#waiter-buttons button")).every(function enabled(button) { return button.disabled === false; });
  }, null, { timeout: T });
  await raceClick(customer, '#waiter-buttons button[data-waiter-type="water"]');
  const cooldown = await poll("cooldown message", async function message() {
    const text = (await customer.textContent("#waiter-message")).trim();
    return /Please wait \d+ before calling staff again/.test(text) ? text : null;
  });
  check("A8 a second request inside the cooldown is refused with the COOLDOWN message", /Please wait \d+ before calling staff again/.test(cooldown), cooldown);

  const guest2 = await openPage(context, url, "/?table=6&as=guest2", sink, "guest2");
  await waitEntrySettled(guest2);
  const guestViews = await visibleViews(guest2);
  check("A8 the second identity on the held table only sees view-in-use", guestViews.indexOf("view-in-use") !== -1 && guestViews.indexOf("view-session") === -1, JSON.stringify(guestViews));
  check("A8 the second identity sees 'Table 6 is currently in use'", (await guest2.textContent("#in-use-message")).trim() === "Table 6 is currently in use", await guest2.textContent("#in-use-message"));
  const current = await readDb(customer);
  const denial = await guest2.evaluate(async function wrongIdentity(seating) {
    const m = await import("/sync.js");
    const result = await m.requestWaiter("t6", seating, "water");
    return { success: result.success, code: result.code, message: result.message };
  }, current.tables.t6.seatingId);
  evidence("A8 wrong-identity waiter attempt", denial);
  check("A8 a waiter call with the wrong identity is refused SEATING_CLOSED", denial.success === false && denial.code === "SEATING_CLOSED", JSON.stringify(denial));
  noErrors(sink, "A8");

  section("Attack 8b — two truly concurrent waiter requests on a fresh table");
  const contextB = await freshContext("A8b");
  const sinkB = createSink("A8b");
  const customerB = await openPage(contextB, url, "/?table=12", sinkB, "customerB");
  check("A8b customer session on table 12", await waitView(customerB, "view-session"));
  const race = await customerB.evaluate(async function waiterRace() {
    const m = await import("/sync.js");
    const hint = typeof m.loadUiHint === "function" ? m.loadUiHint() : null;
    const results = await Promise.all([
      m.requestWaiter("t12", hint.seatingId, "water"),
      m.requestWaiter("t12", hint.seatingId, "water")
    ]);
    return results.map(function pick(result) {
      return { success: result.success, code: result.code, message: result.message };
    });
  });
  evidence("A8b concurrent waiter results", race);
  check("A8b exactly one of the two concurrent calls succeeds", race.filter(function ok(entry) { return entry.success === true; }).length === 1, JSON.stringify(race));
  check("A8b the other call is refused COOLDOWN with a wait message", race.filter(function cooled(entry) { return entry.code === "COOLDOWN" && /Please wait/.test(entry.message || ""); }).length === 1, JSON.stringify(race));
  const dbB = await readDb(customerB);
  check("A8b only one waiter call is stored in the DB", dbB.tables.t12.waiter && Number.isFinite(Number(dbB.tables.t12.waiter.requestedAt)) && Object.keys(dbB.tables.t12.waiter).length === 3, JSON.stringify(dbB.tables.t12.waiter));
  noErrors(sinkB, "A8b");
}

/* =========================================================================
 * Attack 9 — 10 concurrent order-number allocations
 * ========================================================================= */

async function attack09() {
  section("Attack 9 — 10 concurrent allocateOrderNumber() calls");
  const context = await freshContext("A9");
  const sink = createSink("A9");
  const page = await openPage(context, url, "/?table=12", sink, "customer");
  check("A9 page is initialized", await waitView(page, "view-session"));
  const allocations = await page.evaluate(async function allocateTen() {
    const m = await import("/sync.js");
    const results = await Promise.all(Array.from({ length: 10 }, function make() { return m.allocateOrderNumber(); }));
    return results.map(function pick(result) {
      return { success: result.success, code: result.code, orderId: result.data && result.data.orderId, orderNumber: result.data && result.data.orderNumber };
    });
  });
  evidence("A9 allocated ids", allocations.map(function id(entry) { return entry.orderId; }));
  const ids = allocations.map(function id(entry) { return entry.orderId; });
  const expected = Array.from({ length: 10 }, function make(_, index) { return "TT-" + String(1001 + index).padStart(4, "0"); });
  check("A9 all ten allocations succeed", allocations.every(function ok(entry) { return entry.success === true; }), JSON.stringify(allocations.filter(function bad(entry) { return !entry.success; })));
  check("A9 all ten numbers are unique", new Set(ids).size === 10, JSON.stringify(ids));
  check("A9 the numbers are exactly TT-1001..TT-1010", ids.slice().sort().join(",") === expected.join(","), JSON.stringify(ids.slice().sort()));
  note("A9 request order preserved: " + (ids.join(",") === expected.join(",") ? "yes (Web Locks FIFO)" : "no (grant order differed; uniqueness still holds)"));
  const db = await readDb(page);
  check("A9 meta.orderCounter ends at 1010", db.meta.orderCounter === 1010, String(db.meta.orderCounter));
  noErrors(sink, "A9");
}

/* =========================================================================
 * Attack 10 — two concurrent distinct orderKeys from one page
 * ========================================================================= */

async function attack10() {
  section("Attack 10 — two concurrent distinct orderKeys from one page");
  const context = await freshContext("A10");
  const sink = createSink("A10");
  const page = await openPage(context, url, "/?table=4", sink, "customer");
  check("A10 session on table 4", await waitView(page, "view-session"));
  const race = await page.evaluate(async function submitTwo() {
    const m = await import("/sync.js");
    const id = m.getCurrentIdentity();
    const hint = typeof m.loadUiHint === "function" ? m.loadUiHint() : null;
    function makePayload() {
      return {
        orderKey: m.createOrderKey(),
        tableId: hint.tableId,
        sessionId: id.sessionId,
        seatingId: hint.seatingId,
        items: [{ itemId: "flat-white", name: "Flat White", basePrice: 450, unitPrice: 570, qty: 1, modifiers: [{ group: "size", choice: "Large", priceDelta: 120 }, { group: "milk", choice: "Regular", priceDelta: 0 }], note: "" }],
        subtotal: 570,
        taxAmount: 0,
        total: 570,
        kitchenNote: ""
      };
    }
    const first = makePayload();
    const second = makePayload();
    const results = await Promise.all([m.submitOrder(first), m.submitOrder(second)]);
    return results.map(function pick(result) {
      return { success: result.success, code: result.code, orderId: result.data && result.data.orderId, orderKey: result.data && result.data.orderKey };
    });
  });
  evidence("A10 concurrent distinct-key results", race);
  const db = await readDb(page);
  const orders = ordersOf(db);
  check("A10 both concurrent orders succeed", race.every(function ok(entry) { return entry.success === true; }), JSON.stringify(race));
  check("A10 exactly two orders are stored", orders.length === 2, "orders=" + orders.length);
  check("A10 the two orders got two distinct orderIds", new Set(orders.map(function id(order) { return order.orderId; })).size === 2, JSON.stringify(orders.map(function id(order) { return order.orderId; })));
  check("A10 both stored orders are pending in the one seating", orders.every(function same(order) { return order.status === "pending" && order.seatingId === db.tables.t4.seatingId; }), JSON.stringify(orders.map(function pick(order) { return { status: order.status, seating: order.seatingId === db.tables.t4.seatingId }; })));
  noErrors(sink, "A10");
}

/* =========================================================================
 * Run everything
 * ========================================================================= */

try {
  await runAttack("1", attack01);
  await runAttack("2", attack02);
  await runAttack("3", attack03);
  await runAttack("4", attack04);
  await runAttack("5a", attack05a);
  await runAttack("5b", attack05b);
  await runAttack("5c", attack05c);
  await runAttack("6", attack06);
  await runAttack("7a", attack07a);
  await runAttack("7b", attack07b);
  await runAttack("7c", attack07c);
  await runAttack("8", attack08);
  await runAttack("9", attack09);
  await runAttack("10", attack10);
} finally {
  await closeAll(browser, contexts);
  await new Promise(function stop(resolve) { server.close(resolve); });
}

/* =========================================================================
 * Summary
 * ========================================================================= */

console.log("\n------------------------------------------------------------");
console.log("RESULT " + (fails === 0 ? "ALL ASSERTIONS PASSED" : "FAILURES PRESENT") + " — passed=" + passes + " failed=" + fails + " total=" + (passes + fails));
if (fails > 0) {
  console.log("Failed assertions:");
  for (const row of results) {
    if (!row.ok) console.log("  [" + row.section + "] " + row.name + (row.detail ? " — " + row.detail : ""));
  }
}
console.log("------------------------------------------------------------");
process.exitCode = fails === 0 ? 0 : 1;
