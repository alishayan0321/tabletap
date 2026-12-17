// ==========================================================================
// tests/h4-helpers.mjs — shared measurement helpers for the H4 UX hunter.
// Owned by H4. No product code is imported or modified here; everything runs
// in a real headless Chromium against tests/serve.mjs.
// ==========================================================================
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

// The cached Playwright install (same path tests/e2e-smoke.mjs uses).
export const PLAYWRIGHT = process.env.TABLETAP_PLAYWRIGHT
  || path.join(process.env.LOCALAPPDATA || "", "npm-cache", "_npx", "0b9ff77863cb6e9f", "node_modules", "playwright");

// Exposed so a failure explains itself instead of throwing MODULE_NOT_FOUND.
export function loadPlaywright() {
  const pw = require(PLAYWRIGHT);
  if (!pw || !pw.chromium) throw new Error("Playwright chromium not available at " + PLAYWRIGHT);
  return pw;
}

// Viewports required by prompt card H4. Phones emulate touch; tablets/desktop do not.
export const VIEWPORTS = [
  { name: "360x740", width: 360, height: 740, mobile: true },
  { name: "390x844", width: 390, height: 844, mobile: true },
  { name: "768x1024", width: 768, height: 1024, mobile: false },
  { name: "1280x900", width: 1280, height: 900, mobile: false }
];

// Browser launch options. channel:"chrome" is the documented fallback because the
// chromium_headless_shell revision cached for Playwright 1.57 is absent on this box.
export const LAUNCH = { headless: true, channel: "chrome" };

// Waits for the page to paint and for web fonts to settle (2 s cap: fonts are remote).
export async function settle(page, ms = 150) {
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) {
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 2000))]);
    }
  }).catch(() => {});
  await page.waitForTimeout(ms);
}

// Loads the customer page for a table and waits for the ordering view.
export async function openCustomer(context, url, query = "?table=4") {
  const page = await context.newPage();
  await page.goto(url + "/" + query, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#view-session:not([hidden])", { timeout: 20000 });
  await settle(page);
  return page;
}

// Loads the counter page, signs in through the Local Mode form and waits for the board.
export async function openCounter(context, url) {
  const page = await context.newPage();
  await page.goto(url + "/counter.html", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#view-login:not([hidden]), #view-counter:not([hidden])", { timeout: 20000 });
  if (await page.locator("#view-login").isVisible()) {
    await page.locator("#btn-login").click();
    await page.waitForSelector("#view-counter:not([hidden])", { timeout: 20000 });
  }
  await settle(page, 350);
  return page;
}

// Adds the first menu item (Flat White) through the item sheet, with optional notes.
export async function addFlatWhite(page, { itemNote = "", qty = 1 } = {}) {
  await page.locator('.menu-card[data-item-id="flat-white"] .menu-card-title').click();
  await page.waitForSelector("#item-sheet[open]");
  for (let i = 1; i < qty; i += 1) await page.click("#item-qty-inc");
  if (itemNote) await page.locator("#item-note").fill(itemNote);
  await page.click("#item-add-btn");
  await page.waitForFunction(() => !document.querySelector("#item-sheet").open, null, { timeout: 10000 });
}

// Opens the review sheet, optionally types the kitchen note, and confirms once.
export async function confirmOrder(page, { kitchenNote = "" } = {}) {
  await page.click("#btn-begin-order");
  await page.waitForSelector("#review-sheet[open]");
  if (kitchenNote) await page.locator("#review-kitchen-note").fill(kitchenNote);
  await page.click("#btn-confirm-send");
  await page.waitForFunction(() => !document.querySelector("#review-sheet").open, null, { timeout: 15000 });
  await page.waitForSelector(".order-card", { timeout: 15000 });
}

// Tallest measured height that is still a real touch target (CSS px).
export const MIN_TARGET = 44;

// ---------------------------------------------------------------------------
// In-page probes. Each is a self-contained function so page.evaluate can
// serialise it; they must not reference Node-side values.
// ---------------------------------------------------------------------------

// Measures visible interactive target sizes, optionally scoped to one root
// (an open dialog), and groups offenders by CSS class / id.
export function probeTargets(options) {
  const min = Number(options && options.min ? options.min : 44);
  const rootSelector = options && options.root ? options.root : "";
  const root = rootSelector ? document.querySelector(rootSelector) : document;
  if (!root) return { total: 0, belowCount: 0, below: [], groups: [], all: [] };
  const out = [];
  const selector = "button, a[href], input:not([type=hidden]), textarea, select, [role=button], [tabindex]:not([tabindex='-1'])";
  const seen = new Set();
  function push(el, box, kind, label) {
    const key = (el.id || "") + "|" + (el.className || "") + "|" + label + "|" + Math.round(box.top);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      tag: el.tagName.toLowerCase(),
      id: el.id || "",
      cls: typeof el.className === "string" ? el.className : "",
      text: (label || el.textContent || "").trim().slice(0, 60),
      kind: kind,
      w: Math.round(box.width * 10) / 10,
      h: Math.round(box.height * 10) / 10
    });
  }
  const candidates = [];
  if (root !== document && root.matches && root.matches(selector)) candidates.push(root);
  for (const el of root.querySelectorAll(selector)) candidates.push(el);
  for (const el of candidates) {
    const box = el.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) continue;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    if (el.closest(".sr-only") || el.classList.contains("sr-only")) continue;
    if (el.closest("[inert]")) continue;
    const type = (el.getAttribute("type") || "").toLowerCase();
    if (el.tagName === "INPUT" && (type === "radio" || type === "checkbox")) {
      const label = el.closest("label");
      if (label) {
        const lb = label.getBoundingClientRect();
        push(label, lb, "radio-label", label.textContent);
        continue;
      }
    }
    push(el, box, el.tagName === "BUTTON" ? "button" : "control", "");
  }
  const below = out.filter((t) => Math.min(t.w, t.h) + 0.01 < min)
    .sort((a, b) => Math.min(a.w, a.h) - Math.min(b.w, b.h));
  const groupMap = new Map();
  for (const item of below) {
    const key = item.id ? "#" + item.id : "." + String(item.cls || item.tag).split(" ").join(".");
    const current = groupMap.get(key) || { key, count: 0, minH: item.h, minW: item.w, sample: item.text };
    current.count += 1;
    current.minH = Math.min(current.minH, item.h);
    current.minW = Math.min(current.minW, item.w);
    groupMap.set(key, current);
  }
  return {
    total: out.length,
    belowCount: below.length,
    below: below.slice(0, 14),
    groups: [...groupMap.values()].sort((a, b) => a.minH - b.minH),
    all: out
  };
}

// Dialog/viewport fit for one selector.
export function probeFit(selector) {
  const el = document.querySelector(selector);
  if (!el) return { found: false };
  const r = el.getBoundingClientRect();
  return {
    found: true,
    open: el.hasAttribute("open") || getComputedStyle(el).display !== "none",
    x: Math.round(r.x * 10) / 10,
    y: Math.round(r.y * 10) / 10,
    right: Math.round(r.right * 10) / 10,
    bottom: Math.round(r.bottom * 10) / 10,
    w: Math.round(r.width * 10) / 10,
    h: Math.round(r.height * 10) / 10,
    iw: window.innerWidth,
    ih: window.innerHeight,
    scrollable: el.scrollHeight > el.clientHeight + 1,
    docScrollWidth: document.documentElement.scrollWidth
  };
}

// Checks whether an element is fully inside the visual viewport.
export function probeInViewport(selector) {
  const el = document.querySelector(selector);
  if (!el) return { found: false };
  const r = el.getBoundingClientRect();
  return {
    found: true,
    x: r.x, y: r.y, right: r.right, bottom: r.bottom,
    iw: window.innerWidth, ih: window.innerHeight,
    inside: r.x >= -0.5 && r.y >= -0.5 && r.right <= window.innerWidth + 0.5 && r.bottom <= window.innerHeight + 0.5
  };
}

// Wrapping check: no horizontal clipping inside the element or its container.
export function probeWrap(options) {
  const selector = options && options.selector;
  const containerSelector = options && options.container;
  const el = document.querySelector(selector);
  if (!el) return { found: false };
  const host = containerSelector ? el.closest(containerSelector) : null;
  const r = el.getBoundingClientRect();
  const hr = host ? host.getBoundingClientRect() : null;
  return {
    found: true,
    scrollWidth: el.scrollWidth,
    clientWidth: el.clientWidth,
    width: Math.round(r.width * 10) / 10,
    height: Math.round(r.height * 10) / 10,
    lineHeight: getComputedStyle(el).lineHeight,
    insideHost: hr ? r.left >= hr.left - 1 && r.right <= hr.right + 1 : true,
    hostWidth: hr ? Math.round(hr.width * 10) / 10 : null,
    textLength: (el.textContent || "").length
  };
}

// Colour-only meaning: every status surface must still carry text.
export function probeStatusText() {
  const seen = new Map();
  for (const b of document.querySelectorAll(".badge-status")) {
    const status = b.getAttribute("data-status") || "";
    const text = (b.textContent || "").trim();
    const key = status + "|" + text;
    const current = seen.get(key) || { status, text, count: 0, color: getComputedStyle(b).color };
    current.count += 1;
    seen.set(key, current);
  }
  return [...seen.values()];
}

// WCAG contrast probe. Approximates translucent surfaces by compositing every
// ancestor background over the page base (#07080b) and ignores background-image
// gradients (reported via `gradient`), which is why token pairs are also probed.
export function probeContrast(probes) {
  function parseColor(value) {
    const m = String(value || "").match(/rgba?\(([^)]+)\)/i);
    if (!m) return null;
    const parts = m[1].split(",").map((n) => parseFloat(n));
    return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
  }
  function blend(top, bottom) {
    const a = top.a;
    return { r: top.r * a + bottom.r * (1 - a), g: top.g * a + bottom.g * (1 - a), b: top.b * a + bottom.b * (1 - a), a: 1 };
  }
  function effectiveBg(el) {
    const chain = [];
    let node = el;
    while (node && node.nodeType === 1) {
      const cs = getComputedStyle(node);
      chain.push({ bg: parseColor(cs.backgroundColor), gradient: cs.backgroundImage !== "none" });
      node = node.parentElement;
    }
    let bg = { r: 7, g: 8, b: 11, a: 1 };
    for (let i = chain.length - 1; i >= 0; i -= 1) {
      if (chain[i].bg && chain[i].bg.a > 0) bg = blend(chain[i].bg, bg);
    }
    const own = chain[0] || {};
    return { color: bg, gradient: Boolean(own.gradient) };
  }
  function channel(c) {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  }
  function luminance(c) {
    return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b);
  }
  function ratio(fg, bg) {
    const l1 = luminance(fg), l2 = luminance(bg);
    const hi = Math.max(l1, l2), lo = Math.min(l1, l2);
    return (hi + 0.05) / (lo + 0.05);
  }
  function parseHex(value) {
    const hex = String(value || "").trim().replace("#", "");
    if (hex.length !== 6) return null;
    return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16), a: 1 };
  }
  const root = getComputedStyle(document.documentElement);
  const token = (name) => {
    const raw = root.getPropertyValue(name).trim();
    return raw.charAt(0) === "#" ? parseHex(raw) : parseColor(raw);
  };
  const results = [];
  for (const probe of probes) {
    const el = document.querySelector(probe.selector);
    if (!el) { results.push({ name: probe.name, found: false }); continue; }
    const cs = getComputedStyle(el);
    const fg = parseColor(cs.color);
    const bgInfo = effectiveBg(el);
    if (!fg || !bgInfo.color) { results.push({ name: probe.name, found: false }); continue; }
    const r = ratio(fg, bgInfo.color);
    const size = parseFloat(cs.fontSize);
    const weight = parseInt(cs.fontWeight, 10) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const threshold = large ? 3 : 4.5;
    results.push({
      name: probe.name,
      found: true,
      fg: cs.color,
      bg: "rgb(" + Math.round(bgInfo.color.r) + ", " + Math.round(bgInfo.color.g) + ", " + Math.round(bgInfo.color.b) + ")",
      gradient: bgInfo.gradient,
      fontSize: size,
      weight: weight,
      large: large,
      ratio: Math.round(r * 100) / 100,
      threshold: threshold,
      pass: r + 0.005 >= threshold
    });
  }
  // Explicit token pairs (exactly the design-system colours, no gradient sampling).
  const pairs = [
    { name: "token: body text (#f3f0e9 on #07080b)", fg: token("--text"), bg: token("--bg") },
    { name: "token: muted (#959ba7 on #07080b)", fg: token("--muted"), bg: token("--bg") },
    { name: "token: primary button text (#0b0d11 on accent #f5a623)", fg: token("--text-on-accent"), bg: token("--accent") },
    { name: "token: accent on #07080b", fg: token("--accent"), bg: token("--bg") }
  ];
  for (const pair of pairs) {
    if (!pair.fg || !pair.bg) continue;
    const r = ratio(pair.fg, pair.bg);
    results.push({ name: pair.name, found: true, fg: "", bg: "", gradient: false, fontSize: 16, weight: 400, large: false, ratio: Math.round(r * 100) / 100, threshold: 4.5, pass: r + 0.005 >= 4.5, tokenPair: true });
  }
  return results;
}

// Computed animation/transition values for reduced-motion assertions.
export function probeMotion(selectors) {
  const out = {};
  for (const selector of selectors) {
    const el = document.querySelector(selector);
    if (!el) { out[selector] = null; continue; }
    const cs = getComputedStyle(el);
    out[selector] = {
      animationName: cs.animationName,
      animationDuration: cs.animationDuration,
      animationIterationCount: cs.animationIterationCount,
      transitionDuration: cs.transitionDuration,
      transform: cs.transform
    };
  }
  out.reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  return out;
}

// Focus stops collected by real Tab presses.
export function probeFocus(selector) {
  const el = document.activeElement;
  if (!el) return { found: false };
  const cs = getComputedStyle(el);
  return {
    found: true,
    tag: el.tagName.toLowerCase(),
    id: el.id || "",
    cls: typeof el.className === "string" ? el.className : "",
    text: (el.textContent || el.value || "").trim().slice(0, 40),
    outlineStyle: cs.outlineStyle,
    outlineWidth: cs.outlineWidth,
    outlineColor: cs.outlineColor,
    inside: selector ? Boolean(el.closest(selector)) : true,
    isBody: el === document.body
  };
}

// Counter layout facts: kitchen tabs/columns, tables grid, KPI fit.
export function probeCounterLayout() {
  const tabs = document.querySelector(".kitchen-tabs");
  const columns = [...document.querySelectorAll(".kitchen-column")];
  const visibleColumns = columns.filter((c) => c.getBoundingClientRect().width > 0);
  const grid = document.querySelector(".tables-grid");
  const gridCols = grid ? getComputedStyle(grid).gridTemplateColumns.split(" ").filter(Boolean) : [];
  const emptyMessages = columns.map((c) => {
    const empty = c.querySelector(".column-empty");
    return {
      board: c.getAttribute("data-board"),
      hidden: empty ? empty.hidden : null,
      visible: empty ? empty.getBoundingClientRect().height > 0 : false,
      text: empty ? (empty.textContent || "").trim().slice(0, 50) : ""
    };
  });
  const cards = [...document.querySelectorAll(".kpi-card")].map((c) => {
    const r = c.getBoundingClientRect();
    const label = c.querySelector(".kpi-label");
    return {
      right: Math.round(r.right),
      left: Math.round(r.left),
      label: label ? (label.textContent || "").trim() : "",
      labelClipped: label ? label.scrollWidth > label.clientWidth + 1 : null
    };
  });
  return {
    tabsDisplay: tabs ? getComputedStyle(tabs).display : "missing",
    tabsRect: tabs ? Math.round(tabs.getBoundingClientRect().height) : 0,
    columnsTotal: columns.length,
    columnsVisible: visibleColumns.map((c) => c.getAttribute("data-board")),
    gridCols: gridCols.length,
    gridColsRaw: gridCols.join(" "),
    kpiCards: cards,
    emptyMessages: emptyMessages,
    docScrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth
  };
}

// Text of the first visible offending selector, or "".
export function textOf(selector) {
  const el = document.querySelector(selector);
  return el ? (el.textContent || "").trim() : "";
}
