// Lead end-to-end smoke for TableTap Local Mode. Dependency-free except for the cached Playwright install.
// Usage: node tests/e2e-smoke.mjs
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { startServer } from "./serve.mjs";

const require = createRequire(import.meta.url);
const PLAYWRIGHT = process.env.TABLETAP_PLAYWRIGHT
  || path.join(process.env.LOCALAPPDATA || "", "npm-cache", "_npx", "0b9ff77863cb6e9f", "node_modules", "playwright");

let failures = 0;
const passes = [];
function check(name, cond, extra = "") {
  if (cond) { passes.push(name); console.log("PASS " + name + (extra ? " — " + extra : "")); }
  else { failures += 1; console.log("FAIL " + name + (extra ? " — " + extra : "")); }
}

const pw = require(PLAYWRIGHT);
const { server, url } = await startServer(0);
const browser = await pw.chromium.launch({ headless: true, channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const pageErrors = [];
const consoleErrors = [];
function watch(page, label) {
  page.on("pageerror", (e) => { pageErrors.push(label + ": " + e.message); });
  page.on("console", (msg) => { if (msg.type() === "error") consoleErrors.push(label + ": " + msg.text()); });
}
const customer = await context.newPage();
watch(customer, "customer");
const T = 20000;

try {
  await customer.goto(url + "/?table=4", { waitUntil: "domcontentloaded" });
  await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
  check("T03 customer view-session visible at ?table=4", true);
  check("header table label", (await customer.textContent("#header-table")).trim() === "Table 4");
  check("T01 Begin Order locked while empty", await customer.isDisabled("#btn-begin-order") && (await customer.textContent("#btn-begin-order")).trim() === "Select at least 1 item to begin", await customer.textContent("#btn-begin-order"));
  const menuCount = await customer.locator("#menu-list .menu-card").count();
  check("menu renders 18 items", menuCount === 18, "count=" + menuCount);

  // Open Flat White item sheet and configure Large ×2.
  await customer.click('#menu-list .menu-card[data-item-id="flat-white"] .menu-card-title');
  await customer.waitForSelector("#item-sheet[open]", { timeout: T });
  await customer.check('#item-modifiers input[type="radio"][value="Large"]');
  await customer.click("#item-qty-inc");
  check("item sheet qty = 2", (await customer.textContent("#item-qty")).trim() === "2");
  check("item sheet live price Rs. 1,140", (await customer.textContent("#item-live-price")).trim() === "Rs. 1,140", await customer.textContent("#item-live-price"));
  await customer.fill("#item-note", "Less sugar please");
  await customer.click("#item-add-btn");
  await customer.waitForFunction(() => !document.getElementById("item-sheet").open, null, { timeout: T });
  check("cart count 2 items", (await customer.textContent("#cart-count")).trim() === "2 items", await customer.textContent("#cart-count"));
  check("cart total Rs. 1,140", (await customer.textContent("#cart-total")).trim() === "Rs. 1,140", await customer.textContent("#cart-total"));
  const beginText = (await customer.textContent("#btn-begin-order")).trim();
  check("T04 Begin Order enabled 'Begin Order • Rs. 1,140'", !(await customer.isDisabled("#btn-begin-order")) && beginText === "Begin Order • Rs. 1,140", beginText);

  // Reload mid-cart: table and cart kept (T06).
  await customer.reload({ waitUntil: "domcontentloaded" });
  await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
  await customer.waitForFunction(() => (document.getElementById("cart-count")?.textContent || "").trim() === "2 items", null, { timeout: T });
  check("T06 cart survives refresh", (await customer.textContent("#cart-total")).trim() === "Rs. 1,140");

  // Second customer on the same table sees Table in use (T08).
  const guest2 = await context.newPage();
  watch(guest2, "guest2");
  await guest2.goto(url + "/?table=4&as=guest2", { waitUntil: "domcontentloaded" });
  await guest2.waitForSelector("#view-in-use:not([hidden])", { timeout: T });
  check("T08 guest2 sees table in use message", (await guest2.textContent("#in-use-message")).trim() === "Table 4 is currently in use", await guest2.textContent("#in-use-message"));
  await guest2.close();

  // Review sheet and confirm.
  await customer.click("#btn-begin-order");
  await customer.waitForSelector("#review-sheet[open]", { timeout: T });
  check("review total Rs. 1,140", (await customer.textContent("#review-total")).trim() === "Rs. 1,140", await customer.textContent("#review-total"));
  check("review shows modifier", (await customer.textContent("#review-lines")).includes("Large"));
  await customer.fill("#review-kitchen-note", "Bring drinks first");
  await customer.click("#btn-confirm-send");
  await customer.waitForSelector("#tracker-list .order-card", { timeout: T });
  const orderId = (await customer.textContent("#tracker-list .order-card .order-card-id")).trim();
  check("T04/T05 order TT-1001 tracked once", orderId === "TT-1001" && (await customer.locator("#tracker-list .order-card").count()) === 1, "orderId=" + orderId);
  check("cart cleared after success", (await customer.textContent("#cart-count")).trim() === "0 items");
  check("T02 Begin Order locks again when empty", await customer.isDisabled("#btn-begin-order"));

  // Counter tab (same browser context = same localStorage in Local Mode).
  const counter = await context.newPage();
  watch(counter, "counter");
  await counter.setViewportSize({ width: 1280, height: 900 });
  await counter.goto(url + "/counter.html", { waitUntil: "domcontentloaded" });
  await counter.waitForSelector("#view-login:not([hidden])", { timeout: T });
  await counter.click("#btn-login");
  await counter.waitForSelector("#view-counter:not([hidden])", { timeout: T });
  check("counter login unlocks (empty PIN local)", true);
  // T15: opening counter after orders exist shows them, no chime burst.
  await counter.waitForSelector("#board-new .ticket", { timeout: T });
  await counter.waitForTimeout(600);
  const ticketId = (await counter.textContent("#board-new .ticket .ticket-id")).trim();
  check("counter board shows TT-1001 in New column", ticketId === "TT-1001", ticketId);
  check("counter ticket total verified Rs. 1,140", (await counter.textContent("#board-new .ticket .ticket-total")).trim() === "Rs. 1,140", await counter.textContent("#board-new .ticket .ticket-total"));
  check("counter KPI open orders 1", (await counter.textContent("#kpi-open-orders")).trim() === "1");
  check("counter KPI free tables 11", (await counter.textContent("#kpi-free")).trim() === "11", await counter.textContent("#kpi-free"));

  // Move statuses and check customer updates live (T09).
  await counter.click('#board-new .ticket [data-action="next-status"]');
  await counter.waitForSelector("#board-preparing .ticket", { timeout: T });
  await customer.waitForFunction(() => document.querySelector("#tracker-list .order-card")?.getAttribute("data-status") === "preparing", null, { timeout: T });
  check("T09 customer follows Preparing", true);
  await counter.click('#board-preparing .ticket [data-action="next-status"]');
  await counter.waitForSelector("#board-ready .ticket", { timeout: T });
  await customer.waitForSelector("#tracker-list .order-card[data-status='ready'] .ready-banner", { timeout: T });
  check("T09 customer shows Ready banner", (await customer.textContent("#tracker-list .ready-banner")).includes("ready"));
  check("customer header badge Ready", (await customer.textContent("#header-status-badge")).trim() === "Ready", await customer.textContent("#header-status-badge"));
  await counter.click('#board-ready .ticket [data-action="next-status"]');
  await counter.waitForFunction(() => document.querySelectorAll("#board-ready .ticket").length === 0, null, { timeout: T });
  await customer.waitForFunction(() => document.querySelector("#tracker-list .order-card")?.getAttribute("data-status") === "served", null, { timeout: T });
  check("T09 customer follows Served", true);
  const historyText = await counter.textContent("#history-list");
  check("history lists served TT-1001", historyText.includes("TT-1001"));

  // Second order in same seating (T10): add double espresso via card + Add.
  await customer.reload({ waitUntil: "domcontentloaded" });
  await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
  await customer.waitForSelector('#menu-list .menu-card[data-item-id="double-espresso"] [data-action="menu-add"]', { timeout: T });
  await customer.click('#menu-list .menu-card[data-item-id="double-espresso"] [data-action="menu-add"]');
  check("second order cart total Rs. 320", (await customer.textContent("#cart-total")).trim() === "Rs. 320", await customer.textContent("#cart-total"));
  await customer.click("#btn-begin-order");
  await customer.waitForSelector("#review-sheet[open]", { timeout: T });
  await customer.click("#btn-confirm-send");
  await customer.waitForFunction(() => document.querySelectorAll("#tracker-list .order-card").length === 2, null, { timeout: T });
  const ids = await customer.locator("#tracker-list .order-card .order-card-id").allTextContents();
  check("T10 both orders tracked (TT-1001, TT-1002)", ids.map(s => s.trim()).join(",") === "TT-1001,TT-1002", ids.join(","));

  // Clear with unfinished order (T11): dialog, cancel unfinished, table free.
  await counter.waitForSelector("#board-new .ticket", { timeout: T });
  await counter.click('#tables-grid .table-card[data-table-id="t4"] [data-action="clear-table"]');
  await counter.waitForSelector("#clear-dialog[open]", { timeout: T });
  check("T11 clear dialog lists unfinished order", (await counter.textContent("#clear-orders-list")).includes("TT-1002") && !(await counter.isHidden("#clear-orders-list")), await counter.textContent("#clear-orders-list"));
  check("clear dialog default option cancel checked", await counter.isChecked("#clear-cancel-radio"));
  await counter.click("#btn-clear-confirm");
  await counter.waitForSelector("#view-counter:not([hidden])", { timeout: T });
  await counter.waitForFunction(() => document.querySelector('#tables-grid .table-card[data-table-id="t4"]')?.getAttribute("data-status") === "free", null, { timeout: T });
  check("T11 table t4 free after clear", true);
  await customer.waitForSelector("#view-closed:not([hidden])", { timeout: T });
  check("T11 customer sees Thank You: Session Closed", (await customer.textContent("#closed-title")).trim() === "Thank You: Session Closed");
  check("T11 unfinished order cancelled on counter history", (await counter.textContent("#history-list")).includes("TT-1002") && (await counter.textContent("#history-list")).includes("Cancelled"));

  // T12: phone after clear, then refresh → Session Closed, no silent re-reserve.
  await customer.reload({ waitUntil: "domcontentloaded" });
  await customer.waitForSelector("#view-closed:not([hidden])", { timeout: T });
  const tableState = await counter.evaluate(() => { const raw = JSON.parse(localStorage.getItem("tabletap:v1:db")); return raw.tables.t4?.status || "free"; });
  check("T12 refresh after clear stays Session Closed, table stays free", tableState === "free", "state=" + tableState);

  // Start New Order explicit re-reserve.
  await customer.click("#btn-start-new-order");
  await customer.waitForSelector("#view-session:not([hidden])", { timeout: T });
  await customer.waitForSelector('#menu-list .menu-card', { timeout: T });
  check("T12 Start New Order re-reserves explicitly", await customer.isVisible("#view-session"));

  // Console/page errors (T24).
  check("T24 no page errors", pageErrors.length === 0, pageErrors.join(" | "));
  const realConsoleErrors = consoleErrors.filter(l => !l.includes("favicon") && !l.includes("Download the React DevTools"));
  check("T24 no console errors", realConsoleErrors.length === 0, realConsoleErrors.join(" | "));
} catch (error) {
  failures += 1;
  console.log("FAIL harness error: " + (error && error.message ? error.message : error));
  console.log("pageErrors:", pageErrors.join(" | "));
  console.log("consoleErrors:", consoleErrors.join(" | "));
  try { await customer.screenshot({ path: path.join(process.env.TEMP || ".", "tabletap-smoke-fail-customer.png") }); } catch {}
} finally {
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}
console.log("SUMMARY: " + passes.length + " passed, " + failures + " failed");
process.exit(failures ? 1 : 0);
