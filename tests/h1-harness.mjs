/*
 * H1 race-hunting harness for TableTap (Local Mode).
 *
 * Owned by agent H1. This file does not touch product code: it only starts the static test
 * server, launches the cached Playwright Chromium, and gives the attack script small helpers
 * (console-error sinks, view readers, Local Mode DB readers and a polling wait).
 *
 * Usage: imported by tests/h1-race.test.mjs. Run that file, not this one.
 */
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// The cached Playwright install the lead documented; TABLETAP_PLAYWRIGHT can override it.
export const PLAYWRIGHT_PATH = process.env.TABLETAP_PLAYWRIGHT
  || path.join(process.env.LOCALAPPDATA || "", "npm-cache", "_npx", "0b9ff77863cb6e9f", "node_modules", "playwright");

// Default Playwright timeout for one wait. Attacks may raise it for slow first paints.
export const T = 20000;

// Small promise-based pause, used only between poll attempts.
export function sleep(ms) {
  return new Promise(function resolveLater(resolve) { setTimeout(resolve, ms); });
}

// Loads the cached Playwright module and launches headless Chrome.
export async function launchBrowser() {
  const playwright = require(PLAYWRIGHT_PATH);
  return playwright.chromium.launch({ headless: true, channel: "chrome" });
}

// Creates one isolated browser context. Local Mode storage lives per context, so each attack
// that needs a clean database gets its own context (same-context tabs share the database).
export async function newContext(browser, options = {}) {
  const context = await browser.newContext({
    viewport: options.viewport || { width: 390, height: 844 },
    hasTouch: options.hasTouch !== false,
    isMobile: options.isMobile !== false,
    locale: "en-US"
  });
  if (options.initScript) await context.addInitScript(options.initScript);
  return context;
}

// Registers one console/pageerror sink shared by the pages of an attack.
export function createSink(label) {
  return { label: label, pageErrors: [], consoleErrors: [] };
}

// Opens a page, attaches the sink, optionally switches to the counter viewport, then navigates.
export async function openPage(context, url, pathAndQuery, sink, label, options = {}) {
  const page = await context.newPage();
  if (sink) {
    page.on("pageerror", function onPageError(error) {
      sink.pageErrors.push(label + ": " + error.message);
    });
    page.on("console", function onConsole(message) {
      if (message.type() !== "error") return;
      const text = message.text();
      // The test server answers the automatic favicon probe, so only real page errors are kept.
      if (/favicon\.ico/i.test(text)) return;
      sink.consoleErrors.push(label + ": " + text);
    });
  }
  if (options.width) await page.setViewportSize({ width: options.width, height: options.height || 900 });
  await page.goto(url + pathAndQuery, { waitUntil: "domcontentloaded", timeout: options.timeout || T });
  return page;
}

// Reads the Local Mode database document straight from localStorage (read-only probe).
export async function readDb(page) {
  return page.evaluate(function readLocalDb() {
    const raw = localStorage.getItem("tabletap:v1:db");
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (error) { return null; }
  });
}

// Returns the ids of the top-level customer views that are currently visible.
export async function visibleViews(page) {
  return page.evaluate(function readVisibleViews() {
    const ids = ["view-session", "view-in-use", "view-closed", "view-picker", "view-loading", "data-error", "entry-error"];
    const visible = [];
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el && !el.hidden) visible.push(id);
    }
    return visible;
  });
}

// Returns the sync module's mode and identity as seen by the page (uses the real module instance).
export async function syncInfo(page) {
  return page.evaluate(async function readSyncInfo() {
    const m = await import("/sync.js");
    return { mode: m.getSyncMode(), identity: m.getCurrentIdentity() };
  });
}

// Counts localStorage keys with one prefix (used to prove cart/pending cleanup).
export async function countStoragePrefix(page, prefix) {
  return page.evaluate(function countKeys(prefixText) {
    let total = 0;
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (typeof key === "string" && key.indexOf(prefixText) === 0) total += 1;
    }
    return total;
  }, prefix);
}

// Polls a Node-side predicate until it returns a truthy value; throws on timeout.
export async function poll(description, predicate, timeout = 15000, interval = 100) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeout) {
    try {
      last = await predicate();
      if (last) return last;
    } catch (error) {
      last = error;
    }
    await sleep(interval);
  }
  const detail = last instanceof Error ? last.message : JSON.stringify(last);
  throw new Error("poll timeout for " + description + " — last: " + detail);
}

// Clicks a selector inside the page without Playwright's actionability waits (race clicks must
// be dispatched even when a snapshot is about to re-render the button). Returns a small receipt:
// the clicked node's own disabled state, and the state of the same selector after the synchronous
// re-render, which is how the "buttons are disabled while the write is in flight" rule is observed.
export async function raceClick(page, selector) {
  return page.evaluate(function clickNow(css) {
    const el = document.querySelector(css);
    if (!el) return { clicked: false, disabledImmediately: null, disabledAfterRender: null, text: null };
    const text = (el.textContent || "").trim();
    el.click();
    const after = document.querySelector(css);
    return {
      clicked: true,
      disabledImmediately: Boolean(el.disabled),
      disabledAfterRender: after ? Boolean(after.disabled) : null,
      text: text
    };
  }, selector);
}

// Returns a one-line summary of both error lists for evidence output.
export function sinkSummary(sink) {
  return JSON.stringify({
    pageErrors: sink.pageErrors,
    consoleErrors: sink.consoleErrors
  });
}

// Closes pages and contexts without letting a cleanup failure hide the attack results.
export async function closeAll(browser, contexts) {
  for (const context of contexts) {
    try { await context.close(); } catch (error) { /* already gone */ }
  }
  try { await browser.close(); } catch (error) { /* already gone */ }
}
