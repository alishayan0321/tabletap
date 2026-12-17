// H3 scratch probe (deleted before delivery): validate Playwright behaviours used by the network hunter.
import path from "node:path";
import { createRequire } from "node:module";
import { startServer } from "./serve.mjs";

const require = createRequire(import.meta.url);
const pw = require(path.join(process.env.LOCALAPPDATA, "npm-cache", "_npx", "0b9ff77863cb6e9f", "node_modules", "playwright"));
const { server, url } = await startServer(0);
const browser = await pw.chromium.launch({ headless: true, channel: "chrome" });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("PAGEERR", e.message));
  page.on("console", (m) => { if (m.type() === "error") console.log("CONSOLEERR", m.text()); });
  await page.goto(url + "/?table=4", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#view-session:not([hidden])");
  console.log("loaded, onLine=", await page.evaluate(() => navigator.onLine));
  await context.setOffline(true);
  console.log("offline, onLine=", await page.evaluate(() => navigator.onLine));
  try {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 8000 });
    console.log("reload resolved; url=", page.url(), "title=", await page.title(), "bodylen=", (await page.evaluate(() => document.body.innerText).catch((e) => "evalErr " + e.message)).slice(0, 120));
  } catch (e) {
    console.log("reload threw:", String(e.message).split("\n")[0]);
    console.log("after failure url=", page.url());
    console.log("body=", (await page.evaluate(() => document.body.innerText).catch((e2) => "evalErr " + e2.message)).slice(0, 200));
  }
  await context.setOffline(false);
  await page.goto(url + "/?table=4", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#view-session:not([hidden])");
  console.log("back online loaded");

  // page.addInitScript with arg probe (skewed clock page only)
  const ctx2 = await browser.newContext();
  const pB = await ctx2.newPage();
  await pB.addInitScript((skewMs) => {
    const realNow = Date.now.bind(Date);
    Date.now = () => realNow() + skewMs;
  }, 4 * 3600 * 1000);
  await pB.goto(url + "/?table=5", { waitUntil: "domcontentloaded" });
  await pB.waitForSelector("#view-session:not([hidden])");
  console.log("skewed B Date.now - real approx hours:", await pB.evaluate(() => Math.round((Date.now() - performance.timeOrigin - performance.now()) / 3600000)));
  const pA = await ctx2.newPage();
  await pA.goto(url + "/?table=5", { waitUntil: "domcontentloaded" });
  await pA.waitForSelector("#view-session:not([hidden])");
  console.log("normal A elapsed hours:", await pA.evaluate(() => Math.round((Date.now() - performance.timeOrigin - performance.now()) / 3600000)));
  console.log("normal A expired hidden?", await pA.evaluate(() => document.getElementById("expired-banner").hidden));
  const pC = await ctx2.newPage();
  await pC.goto(url + "/?table=5", { waitUntil: "domcontentloaded" }).catch((e) => console.log("pC goto err", e.message));
  await ctx2.close();

  // route brace glob probe + delay
  const ctx3 = await browser.newContext();
  const delayed = [];
  await ctx3.route("**/*.{js,css}", (route) => {
    delayed.push(route.request().url());
    setTimeout(() => route.continue().catch(() => {}), 500);
  });
  const p3 = await ctx3.newPage();
  const t0 = Date.now();
  await p3.goto(url + "/?table=6", { waitUntil: "load", timeout: 25000 });
  await p3.waitForSelector("#view-session:not([hidden])", { timeout: 20000 });
  console.log("slow route: elapsed ms", Date.now() - t0, "delayed count", delayed.length, delayed.slice(0, 8));
  await ctx3.close();
} catch (e) {
  console.log("PROBE ERROR", e && e.stack ? e.stack : e);
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
