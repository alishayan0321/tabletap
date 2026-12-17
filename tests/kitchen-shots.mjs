// Visual evidence script for the kitchen display: seeds a few realistic Local Mode orders
// through the real customer page, opens kitchen.html, and saves screenshots at three widths.
// Tooling only; writes to screenshots/kitchen-*.png.
import path from "node:path";
import { createRequire } from "node:module";
import { startServer, PROJECT_ROOT } from "./serve.mjs";

const require = createRequire(import.meta.url);
const PLAYWRIGHT = process.env.TABLETAP_PLAYWRIGHT
  || path.join(process.env.LOCALAPPDATA || "", "npm-cache", "_npx", "0b9ff77863cb6e9f", "node_modules", "playwright");
const pw = require(PLAYWRIGHT);
const T = 15000;

const { server, url } = await startServer(0);
const browser = await pw.chromium.launch({ headless: true, channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });

async function order(tableNumber, lines, kitchenNote) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(url + "/?table=" + tableNumber + "&as=shot-" + tableNumber, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#view-session:not([hidden])", { timeout: T });
  for (const line of lines) {
    await page.click('#menu-list .menu-card[data-item-id="' + line.id + '"] .menu-card-title');
    await page.waitForSelector("#item-sheet[open]", { timeout: T });
    if (line.large) await page.check('#item-modifiers input[type="radio"][value="Large"]');
    else if (line.hot) await page.check('#item-modifiers input[type="radio"][value="Hot"]');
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
  await page.close();
}

await order(4, [{ id: "flat-white", large: true, qty: 2, note: "Less sugar" }, { id: "smash-beef-burger", hot: true, qty: 1, note: "No onions" }], "Bring drinks first");
await order(5, [{ id: "alfredo-pasta", qty: 1 }, { id: "mint-lemonade", large: true, qty: 1 }]);
await order(7, [{ id: "flat-white", large: true, qty: 1 }, { id: "loaded-peri-fries", hot: true, qty: 1 }], "Guest is in a hurry");
await order(9, [{ id: "biscoff-shake", large: true, qty: 1 }]);

const kitchen = await context.newPage();
await kitchen.goto(url + "/kitchen.html", { waitUntil: "domcontentloaded" });
await kitchen.waitForSelector("#k-login:not([hidden])", { timeout: T });
await kitchen.click("#k-btn-login");
await kitchen.waitForSelector("#k-view:not([hidden])", { timeout: T });
await kitchen.waitForSelector("#k-col-new .ticket", { timeout: T });

// Start one ticket and mark another ready by clicking the real buttons.
await kitchen.click('#k-col-new .ticket[data-order-id="TT-1001"] [data-action="next-status"]');
await kitchen.waitForSelector('#k-col-preparing .ticket[data-order-id="TT-1001"]', { timeout: T });
await kitchen.click('#k-col-new .ticket[data-order-id="TT-1002"] [data-action="next-status"]');
await kitchen.waitForSelector('#k-col-preparing .ticket[data-order-id="TT-1002"]', { timeout: T });
await kitchen.click('#k-col-preparing .ticket[data-order-id="TT-1002"] [data-action="next-status"]');
await kitchen.waitForSelector('#k-col-ready .ticket[data-order-id="TT-1002"]', { timeout: T });
await kitchen.waitForTimeout(3500);

// Desktop / kitchen screen. Scroll to the top first: clicking buttons scrolls the page,
// and a sticky topbar would otherwise sit over the summary cards in the shot.
await kitchen.setViewportSize({ width: 1440, height: 1000 });
await kitchen.evaluate(() => window.scrollTo(0, 0));
await kitchen.waitForTimeout(400);
await kitchen.screenshot({ path: path.join(PROJECT_ROOT, "screenshots", "kitchen-1440.png") });

// Full-HD kitchen screen
await kitchen.setViewportSize({ width: 1920, height: 1080 });
await kitchen.evaluate(() => window.scrollTo(0, 0));
await kitchen.waitForTimeout(400);
await kitchen.screenshot({ path: path.join(PROJECT_ROOT, "screenshots", "kitchen-1920.png") });

// Phone width: Prep + New column tab
await kitchen.setViewportSize({ width: 390, height: 844 });
await kitchen.evaluate(() => window.scrollTo(0, 0));
await kitchen.waitForTimeout(400);
await kitchen.screenshot({ path: path.join(PROJECT_ROOT, "screenshots", "kitchen-390-new.png"), fullPage: true });

// Overdue ticket: push one waiting ticket back 12 minutes so the red timer is visible in a shot.
await kitchen.evaluate(() => {
  const db = JSON.parse(localStorage.getItem("tabletap:v1:db"));
  const key = Object.keys(db.orders).find((k) => db.orders[k].orderId === "TT-1003");
  db.orders[key].createdAt = Date.now() - 12 * 60 * 1000;
  localStorage.setItem("tabletap:v1:db", JSON.stringify(db));
});
await kitchen.reload({ waitUntil: "domcontentloaded" });
await kitchen.waitForSelector("#k-view:not([hidden])", { timeout: T });
await kitchen.setViewportSize({ width: 1440, height: 1000 });
await kitchen.waitForSelector("#k-col-new .ticket[data-order-id='TT-1003']", { timeout: T });
await kitchen.evaluate(() => window.scrollTo(0, 0));
await kitchen.waitForTimeout(600);
await kitchen.screenshot({ path: path.join(PROJECT_ROOT, "screenshots", "kitchen-1440-overdue.png") });

await browser.close();
server.close();
console.log("screenshots written: kitchen-1440.png, kitchen-1920.png, kitchen-390-new.png, kitchen-1440-overdue.png");
