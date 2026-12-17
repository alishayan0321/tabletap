// ==========================================================================
// tests/h4-ux.test.mjs — H4 UX Hunter acceptance run (TableTap v5)
//
// Attacks the built UI with real headless Chromium at 360×740, 390×844,
// 768×1024 and 1280×900:
//   1. overflow / clipping and dialog fit          (requirements §16/§17/§21)
//   2. tap targets ≥ 44×44                          (§21)
//   3. keyboard-only operation, focus trap/return, :focus-visible (§21, T21)
//   4. prefers-reduced-motion                       (§21, T21)
//   5. long names and notes, empty states           (§16, §17, §20.2)
//   6. colour-only meaning                          (§18, §21)
//   7. measured WCAG contrast on computed styles    (§18, §21)
//   8. simulated keyboard-open (small height)       (§21)
//   9. screenshots for eyeballing
//
// Usage: node tests/h4-ux.test.mjs
// Owned by H4. Writes only screenshots/h4-*.png. Never edits product files.
// ==========================================================================
import path from "node:path";
import { mkdir } from "node:fs/promises";
import {
  loadPlaywright, LAUNCH, VIEWPORTS, MIN_TARGET, settle,
  openCustomer, openCounter, addFlatWhite, confirmOrder,
  probeTargets, probeFit, probeInViewport, probeWrap, probeStatusText,
  probeContrast, probeMotion, probeFocus, probeCounterLayout
} from "./h4-helpers.mjs";
import { startServer, PROJECT_ROOT } from "./serve.mjs";

const T = 20000;
const SHOTS = path.join(PROJECT_ROOT, "screenshots");
await mkdir(SHOTS, { recursive: true });

let passes = 0;
const failures = [];
const matrix = [];
const pageErrors = [];
const consoleErrors = [];

function note(area, viewport, measured, status) {
  matrix.push({ area, viewport, measured, status });
}
function check(area, viewport, cond, measured) {
  const status = cond ? "PASS" : "FAIL";
  if (cond) passes += 1;
  else failures.push(area + " @ " + viewport + " — " + measured);
  note(area, viewport, measured, status);
  console.log(status + " [" + viewport + "] " + area + " — " + measured);
  return cond;
}
function watch(page, label) {
  page.on("pageerror", (e) => pageErrors.push(label + ": " + String(e.message || e).slice(0, 300)));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      // Remote Google Fonts are optional; a blocked CDN request is not an app error.
      if (/fonts\.(googleapis|gstatic)\.com|ERR_(NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|CONNECTION)/.test(text)) return;
      consoleErrors.push(label + ": " + text.slice(0, 300));
    }
  });
}

// Brings one kitchen column into view (narrow counters use tabs, wide counters show all).
async function openBoardTab(counter, key) {
  if (await counter.locator("#kitchen-tabs").isVisible()) {
    await counter.click("#tab-" + key);
  }
  await counter.waitForFunction((board) => {
    const column = document.querySelector('.kitchen-column[data-board="' + board + '"]');
    return Boolean(column && column.getBoundingClientRect().width > 0);
  }, key, { timeout: 5000 });
}
const LONG_ITEM_NOTE = ("averyverylongnotewithoutspaces" + "x".repeat(110)).slice(0, 130);
const LONG_KITCHEN_NOTE = "kitchen" + "k".repeat(230);
const LONG_SEARCH = "z".repeat(80);
const summary = (obj) => JSON.stringify(obj);

// True when every CSS duration in a comma list is effectively zero.
// Chromium serialises 0.001ms as "1e-06s", so parse instead of matching text.
function isNeutralMotion(value) {
  const parts = String(value || "").split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length > 0 && parts.every((part) => {
    const match = part.match(/^(-?[\d.]+(?:e-?\d+)?)(ms|s)$/i);
    if (!match) return false;
    const ms = Number(match[1]) * (match[2].toLowerCase() === "s" ? 1000 : 1);
    return ms <= 0.002;
  });
}

const pw = loadPlaywright();
const { server, url } = await startServer(0);
const browser = await pw.chromium.launch(LAUNCH);
let hardStop = null;
const watchdog = setTimeout(() => {
  console.log("FAIL [all] run exceeded 9 minutes — aborting");
  hardStop = "watchdog";
  process.exitCode = 3;
  browser.close().catch(() => {});
  server.close();
}, 9 * 60 * 1000);

try {
  /* ======================================================================
     SECTION 1 — Customer page at four viewports: overflow, bottom bar,
     tap targets, item/review dialogs, long note limits, empty states.
     ====================================================================== */
  for (const vp of VIEWPORTS) {
    const tag = vp.name;
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: vp.mobile,
      hasTouch: vp.mobile,
      deviceScaleFactor: 1
    });
    const page = await openCustomer(ctx, url);
    watch(page, "customer " + tag);

    // --- horizontal overflow on the menu ---
    const over = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
      bw: document.body.scrollWidth,
      iw: window.innerWidth,
      sh: document.body.scrollHeight
    }));
    check("customer no horizontal overflow (menu)", tag,
      over.sw <= over.iw && over.bw <= over.iw + 1, summary(over));

    // --- bottom padding of the shell + fixed bar covering content ---
    const padBottom = await page.evaluate(() => getComputedStyle(document.querySelector(".customer-shell")).paddingBottom);
    check("customer-shell padding-bottom 132px", tag, padBottom === "132px", padBottom);

    // --- empty tracker state before any order ---
    const trackerEmpty = await page.evaluate(() => {
      const el = document.querySelector("#tracker-empty");
      const r = el ? el.getBoundingClientRect() : null;
      return { hidden: el ? el.hidden : null, text: el ? el.textContent.trim() : "", visible: Boolean(r && r.height > 0) };
    });
    check("empty tracker state visible with message", tag,
      trackerEmpty.visible && trackerEmpty.text.length > 10, summary(trackerEmpty));

    // --- empty search state ---
    await page.fill("#menu-search", LONG_SEARCH);
    await page.waitForFunction(() => document.querySelectorAll("#menu-list .menu-card").length === 0, null, { timeout: T });
    const searchEmpty = await page.evaluate(() => {
      const el = document.querySelector("#menu-empty");
      const r = el.getBoundingClientRect();
      return { hidden: el.hidden, text: el.textContent.trim(), visible: r.height > 0, sw: document.documentElement.scrollWidth, iw: window.innerWidth };
    });
    check("empty search state visible with message", tag,
      searchEmpty.visible && searchEmpty.text.length > 10, summary(searchEmpty));
    check("no horizontal overflow with empty search", tag,
      searchEmpty.sw <= searchEmpty.iw, searchEmpty.sw + " vs " + searchEmpty.iw);
    await page.fill("#menu-search", "");
    await page.waitForFunction(() => document.querySelectorAll("#menu-list .menu-card").length === 18, null, { timeout: T });

    // --- screenshots at 390: menu ---
    if (tag === "390x844") {
      await page.screenshot({ path: path.join(SHOTS, "h4-01-customer-menu-390.png") });
    }

    // --- bottom bar vs last content, Begin Order bounds + text ---
    await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await settle(page, 250);
    const bar = await page.evaluate(() => {
      const barEl = document.querySelector("#cart-bar");
      const br = barEl.getBoundingClientRect();
      const sections = [...document.querySelectorAll("#view-session > section, #view-session > p.syncing-note")]
        .filter((el) => !el.hidden && getComputedStyle(el).display !== "none");
      const last = sections[sections.length - 1];
      const lr = last.getBoundingClientRect();
      const btn = document.querySelector("#btn-begin-order");
      const b = btn.getBoundingClientRect();
      return {
        barTop: Math.round(br.top * 10) / 10,
        barHeight: Math.round(br.height * 10) / 10,
        lastClass: last.className,
        lastBottom: Math.round(lr.bottom * 10) / 10,
        scrollY: Math.round(window.scrollY),
        btn: {
          x: Math.round(b.x * 10) / 10, y: Math.round(b.y * 10) / 10,
          right: Math.round(b.right * 10) / 10, bottom: Math.round(b.bottom * 10) / 10,
          scrollWidth: btn.scrollWidth, clientWidth: btn.clientWidth,
          text: btn.textContent.trim()
        },
        iw: window.innerWidth, ih: window.innerHeight
      };
    });
    check("fixed bottom bar does not cover last content", tag,
      bar.lastBottom <= bar.barTop + 1.5, summary(bar));
    check("#btn-begin-order fully inside viewport", tag,
      bar.btn.x >= -0.5 && bar.btn.y >= -0.5 && bar.btn.right <= bar.iw + 0.5 && bar.btn.bottom <= bar.ih + 0.5,
      summary(bar.btn) + " viewport " + bar.iw + "x" + bar.ih);
    check("#btn-begin-order label not clipped", tag,
      bar.btn.scrollWidth <= bar.btn.clientWidth + 1,
      "scrollWidth=" + bar.btn.scrollWidth + " clientWidth=" + bar.btn.clientWidth + " text=" + bar.btn.text);

    // --- tap targets on the menu (scroll back to top first) ---
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await settle(page, 150);
    const targets = await page.evaluate(probeTargets, { min: MIN_TARGET });
    check("customer tap targets ≥44×44", tag,
      targets.belowCount === 0,
      targets.belowCount + "/" + targets.total + " below 44: " +
        targets.groups.map((g) => g.key + " " + g.minW + "×" + g.minH + " ×" + g.count).join("; "));

    // --- normal-motion baseline (compared to the reduced-motion section) ---
    const motionNormal = await page.evaluate(probeMotion, [".btn", ".menu-card"]);
    if (tag === "390x844") note("motion baseline (no preference)", tag, summary(motionNormal), "INFO");

    // --- header status badge carries text (colour-only check) ---
    const headerBadge = await page.evaluate(probeStatusText);
    check("status badge has text label", tag,
      headerBadge.length > 0 && headerBadge.every((b) => b.text.length > 0 && b.status.length > 0),
      headerBadge.map((b) => b.status + "=" + b.text + "×" + b.count).join("; "));

    // --- item sheet: fit, overflow, long note maxlength ---
    await page.locator('.menu-card[data-item-id="flat-white"] .menu-card-title').click();
    await page.waitForSelector("#item-sheet[open]");
    await settle(page, 200);
    const sheetFit = await page.evaluate(probeFit, "#item-sheet");
    check("#item-sheet fits viewport", tag,
      sheetFit.found && sheetFit.open && sheetFit.x >= -0.5 && sheetFit.y >= -0.5 &&
      sheetFit.right <= sheetFit.iw + 0.5 && sheetFit.bottom <= sheetFit.ih + 0.5,
      summary(sheetFit));
    check("no horizontal overflow with item sheet open", tag,
      sheetFit.docScrollWidth <= sheetFit.iw, sheetFit.docScrollWidth + " vs " + sheetFit.iw);

    const noteTyped = await page.locator("#item-note").pressSequentially(LONG_ITEM_NOTE, { delay: 0 })
      .then(async () => ({
        length: (await page.inputValue("#item-note")).length,
        counter: (await page.textContent("#item-note-count")).trim(),
        maxlength: await page.getAttribute("#item-note", "maxlength")
      }));
    check("item note maxlength 100 enforced + counter", tag,
      noteTyped.length === 100 && noteTyped.counter === "100/100" && noteTyped.maxlength === "100",
      summary(noteTyped));

    const sheetTargets = await page.evaluate(probeTargets, { min: MIN_TARGET, root: "#item-sheet" });
    check("item-sheet tap targets ≥44×44", tag,
      sheetTargets.belowCount === 0,
      sheetTargets.belowCount + "/" + sheetTargets.total + " below 44: " +
        sheetTargets.groups.map((g) => g.key + " " + g.minW + "×" + g.minH + " ×" + g.count).join("; "));

    if (tag === "360x740") {
      // Geometry evidence for the open item sheet at the smallest phone width.
      note("item sheet geometry 360", tag, summary(sheetFit), "INFO");
    }

    // Add the item with the 100-char note, then open the review sheet.
    await page.click("#item-add-btn");
    await page.waitForFunction(() => !document.querySelector("#item-sheet").open, null, { timeout: T });
    await page.click("#btn-begin-order");
    await page.waitForSelector("#review-sheet[open]");
    await settle(page, 200);
    const reviewFit = await page.evaluate(probeFit, "#review-sheet");
    check("#review-sheet fits viewport", tag,
      reviewFit.found && reviewFit.open && reviewFit.x >= -0.5 && reviewFit.y >= -0.5 &&
      reviewFit.right <= reviewFit.iw + 0.5 && reviewFit.bottom <= reviewFit.ih + 0.5,
      summary(reviewFit));
    check("no horizontal overflow with review sheet open", tag,
      reviewFit.docScrollWidth <= reviewFit.iw, reviewFit.docScrollWidth + " vs " + reviewFit.iw);

    const reviewWrap = await page.evaluate(probeWrap, { selector: ".review-line-note", container: ".review-line" });
    check("long item note wraps inside review line", tag,
      reviewWrap.found && reviewWrap.scrollWidth <= reviewWrap.clientWidth + 1 && reviewWrap.insideHost,
      summary(reviewWrap));

    const reviewTargets = await page.evaluate(probeTargets, { min: MIN_TARGET, root: "#review-sheet" });
    check("review-sheet tap targets ≥44×44", tag,
      reviewTargets.belowCount === 0,
      reviewTargets.belowCount + "/" + reviewTargets.total + " below 44: " +
        reviewTargets.groups.map((g) => g.key + " " + g.minW + "×" + g.minH + " ×" + g.count).join("; "));

    const kitchenTyped = await page.locator("#review-kitchen-note").pressSequentially(LONG_KITCHEN_NOTE, { delay: 0 })
      .then(async () => ({
        length: (await page.inputValue("#review-kitchen-note")).length,
        counter: (await page.textContent("#review-kitchen-note-count")).trim()
      }));
    check("kitchen note maxlength 200 enforced + counter", tag,
      kitchenTyped.length === 200 && kitchenTyped.counter === "200/200", summary(kitchenTyped));

    if (tag === "390x844") {
      await page.screenshot({ path: path.join(SHOTS, "h4-02-customer-review-390.png") });
    }

    await page.click("#btn-confirm-send");
    await page.waitForFunction(() => !document.querySelector("#review-sheet").open, null, { timeout: T });
    await page.waitForSelector(".order-card", { timeout: T });
    await settle(page, 250);

    const tracker = await page.evaluate(() => ({
      cards: document.querySelectorAll(".order-card").length,
      emptyHidden: document.querySelector("#tracker-empty").hidden,
      badge: (document.querySelector(".order-card .badge-status") || {}).textContent
    }));
    check("order card rendered, empty state cleared", tag,
      tracker.cards === 1 && tracker.emptyHidden === true && (tracker.badge || "").trim().length > 0, summary(tracker));

    const noteWrap = await page.evaluate(probeWrap, { selector: ".order-card-line-note", container: ".order-card" });
    check("long note wraps inside tracker card", tag,
      noteWrap.found && noteWrap.scrollWidth <= noteWrap.clientWidth + 1 && noteWrap.insideHost, summary(noteWrap));

    const noOverflowAfter = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth, iw: window.innerWidth
    }));
    check("no horizontal overflow after ordering", tag,
      noOverflowAfter.sw <= noOverflowAfter.iw, summary(noOverflowAfter));

    await ctx.close();
  }

  /* ======================================================================
     SECTION 2 — Keyboard-only journey through the customer page (390).
     ====================================================================== */
  {
    const tag = "390x844";
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await openCustomer(ctx, url);
    watch(page, "keyboard");

    // Focus order and :focus-visible for the first stops reached with real Tab presses.
    const stops = [];
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(40);
      stops.push(await page.evaluate(probeFocus, ""));
    }
    const visibleRing = stops.filter((s) => parseFloat(s.outlineWidth) > 0 && s.outlineStyle !== "none");
    check("Tab reaches focusable controls (not body)", tag,
      stops.every((s) => !s.isBody) && stops.length === 6,
      stops.map((s) => (s.id ? "#" + s.id : "." + String(s.cls).split(" ")[0] || s.tag)).join(" > "));
    check("every keyboard stop shows :focus-visible ring", tag,
      visibleRing.length === stops.length,
      stops.map((s) => (s.id || s.cls || s.tag) + ":" + s.outlineWidth + " " + s.outlineStyle).join("; "));

    // Open the item sheet with the keyboard (Enter on the title button).
    await page.locator('.menu-card[data-item-id="flat-white"] .menu-card-title').focus();
    await page.keyboard.press("Enter");
    await page.waitForSelector("#item-sheet[open]");

    // Native modal trap: 15 Tab presses must never land on a background control.
    // (Chromium's native <dialog> passes through document.body for one stop
    // before wrapping; that stop is measured separately as a minor finding.)
    const trap = [];
    for (let i = 0; i < 15; i += 1) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(25);
      trap.push(await page.evaluate(probeFocus, "#item-sheet"));
    }
    const escaped = trap.filter((s) => !s.inside);
    const escapedControls = escaped.filter((s) => !s.isBody);
    check("dialog Trap: no Tab stop lands on a background control", tag,
      escapedControls.length === 0,
      escapedControls.map((s) => s.id || s.cls || s.tag).join(",") || "none");
    check("dialog Trap: Tab cycles without a body stop", tag,
      escaped.length === 0,
      escaped.length + " body stop(s) in 15 tabs: " +
        trap.map((s) => (s.isBody ? "BODY" : (s.id || s.cls || s.tag))).join(" > "));

    // Arrow keys move radio selection inside a modifier group.
    await page.locator("#item-modifiers .modifier-option input").first().focus();
    const beforeArrow = await page.evaluate(() => {
      const checked = document.querySelector('#item-modifiers input[type="radio"]:checked');
      return checked ? checked.value : "";
    });
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(120);
    const afterArrow = await page.evaluate(() => {
      const checked = document.querySelector('#item-modifiers input[type="radio"]:checked');
      return checked ? checked.value : "";
    });
    check("arrow keys change modifier radio", tag,
      beforeArrow !== "" && afterArrow !== "" && beforeArrow !== afterArrow,
      beforeArrow + " → " + afterArrow);

    // Escape closes and returns focus to the opener.
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("#item-sheet").open, null, { timeout: 5000 });
    await page.waitForTimeout(120);
    const afterEscape = await page.evaluate(probeFocus, "");
    check("Escape closes item sheet and returns focus to opener", tag,
      !afterEscape.isBody && /menu-card-title/.test(afterEscape.cls) && /Flat White/.test(afterEscape.text),
      summary(afterEscape));

    // Reopen, Tab to the note, then to Add to Order and activate with Enter.
    await page.keyboard.press("Enter");
    await page.waitForSelector("#item-sheet[open]");
    let reachedNote = false;
    for (let i = 0; i < 14 && !reachedNote; i += 1) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(20);
      const f = await page.evaluate(probeFocus, "#item-sheet");
      if (f.id === "item-note") reachedNote = true;
    }
    check("Tab reaches the item note field", tag, reachedNote, "reached=" + reachedNote);
    await page.keyboard.type("less ice");
    const counterText = (await page.textContent("#item-note-count")).trim();
    let reachedAdd = false;
    for (let i = 0; i < 14 && !reachedAdd; i += 1) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(20);
      const f = await page.evaluate(probeFocus, "#item-sheet");
      if (f.id === "item-add-btn") reachedAdd = true;
    }
    check("Tab reaches Add to Order; Enter adds the line", tag, reachedAdd, "reachedAdd=" + reachedAdd + " counter=" + counterText);
    if (reachedAdd) {
      await page.keyboard.press("Enter");
      await page.waitForFunction(() => !document.querySelector("#item-sheet").open, null, { timeout: 5000 });
      await page.waitForFunction(() => /1 item/.test(document.querySelector("#cart-count").textContent), null, { timeout: 5000 });
    }
    const cartCount = (await page.textContent("#cart-count")).trim();
    check("keyboard-only add updates the cart", tag, /^1 item/.test(cartCount), cartCount);

    // Begin Order reachable and Enter opens the review sheet; Escape returns focus.
    let reachedBegin = false;
    const trail = [];
    for (let i = 0; i < 90 && !reachedBegin; i += 1) {
      await page.keyboard.press("Tab");
      await page.waitForTimeout(15);
      const f = await page.evaluate(probeFocus, "");
      if (trail.length < 4) trail.push(f.isBody ? "BODY" : (f.id || f.cls || f.tag));
      if (f.id === "btn-begin-order") reachedBegin = true;
    }
    check("Tab reaches Begin Order", tag, reachedBegin, "reached=" + reachedBegin + " trail=" + trail.join(" > "));
    if (reachedBegin) {
      await page.keyboard.press("Enter");
      await page.waitForSelector("#review-sheet[open]", { timeout: 5000 });
      await page.keyboard.press("Escape");
      await page.waitForFunction(() => !document.querySelector("#review-sheet").open, null, { timeout: 5000 });
      await page.waitForTimeout(150);
      const back = await page.evaluate(probeFocus, "");
      check("Begin Order Enter opens review; Escape returns focus", tag,
        back.id === "btn-begin-order", summary(back));
    }

    // No clickable non-button elements (a div with a click handler would be invisible to keyboard).
    const clickable = await page.evaluate(() => {
      const bad = [];
      for (const el of document.querySelectorAll("[data-action], [data-waiter-type], [role=button]")) {
        if (["BUTTON", "A", "INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) continue;
        if (el.closest(".sr-only")) continue;
        bad.push(el.tagName + "." + String(el.className).split(" ")[0]);
      }
      return bad;
    });
    check("no clickable non-button elements", tag, clickable.length === 0, clickable.join(","));
    await ctx.close();
  }

  /* ======================================================================
     SECTION 3 — Counter quick pass at 360 / 768 / 1280: layout, dialogs,
     tap targets, empty states, colour-only meaning.
     ====================================================================== */
  for (const vp of VIEWPORTS.filter((v) => v.name !== "390x844")) {
    const tag = vp.name;
    const ctx = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: vp.mobile,
      hasTouch: vp.mobile,
      deviceScaleFactor: 1
    });
    const customer = await openCustomer(ctx, url);
    watch(customer, "customer-seed " + tag);
    await addFlatWhite(customer, { itemNote: LONG_ITEM_NOTE.slice(0, 100) });
    await confirmOrder(customer, { kitchenNote: LONG_KITCHEN_NOTE.slice(0, 200) });

    const counter = await openCounter(ctx, url);
    watch(counter, "counter " + tag);

    const over = await counter.evaluate(() => ({
      sw: document.documentElement.scrollWidth, iw: window.innerWidth, cw: document.documentElement.clientWidth
    }));
    check("counter no horizontal overflow", tag, over.sw <= over.iw, summary(over));

    const layout = await counter.evaluate(probeCounterLayout);
    if (tag === "1280x900") {
      check("kitchen tabs hidden ≥960px", tag, layout.tabsDisplay === "none", layout.tabsDisplay);
      check("all 3 kitchen columns visible at 1280", tag,
        layout.columnsVisible.length === 3, layout.columnsVisible.join(","));
    }
    if (tag === "360x740") {
      check("kitchen tabs visible on narrow counter", tag,
        layout.tabsDisplay === "flex" && layout.tabsRect >= 44, layout.tabsDisplay + " h=" + layout.tabsRect);
      check("only the active kitchen column visible on narrow counter", tag,
        layout.columnsVisible.length === 1, layout.columnsVisible.join(","));
    }
    check("tables grid column count", tag,
      layout.gridCols === ({ "360x740": 1, "768x1024": 2, "1280x900": 4 }[tag] ?? layout.gridCols),
      layout.gridCols + " (" + layout.gridColsRaw + ")");
    check("KPI cards fit the viewport and labels are not clipped", tag,
      layout.kpiCards.every((c) => c.left >= -0.5 && c.right <= over.iw + 0.5 && c.labelClipped === false),
      layout.kpiCards.map((c) => c.left + "→" + c.right + " " + c.label + (c.labelClipped ? " CLIPPED" : "")).join("; "));

    // Empty columns still explain themselves at wide widths.
    if (tag === "1280x900") {
      const empties = layout.emptyMessages;
      check("empty board columns show a message", tag,
        empties.filter((e) => e.board !== "new").every((e) => e.visible && !e.hidden && e.text.length > 5),
        summary(empties));
    }

    const historyEmpty = await counter.evaluate(() => {
      const el = document.querySelector("#history-empty");
      const r = el.getBoundingClientRect();
      return { hidden: el.hidden, text: el.textContent.trim(), visible: r.height > 0 };
    });
    check("history empty state visible before any completed order", tag,
      historyEmpty.visible && historyEmpty.text.length > 5, summary(historyEmpty));

    const targets = await counter.evaluate(probeTargets, { min: MIN_TARGET });
    check("counter tap targets ≥44×44", tag,
      targets.belowCount === 0,
      targets.belowCount + "/" + targets.total + " below 44: " +
        targets.groups.map((g) => g.key + " " + g.minW + "×" + g.minH + " ×" + g.count).join("; "));

    const badges = await counter.evaluate(probeStatusText);
    check("every counter status badge has text", tag,
      badges.length > 0 && badges.every((b) => b.text.length > 0 && b.status.length > 0),
      badges.map((b) => b.status + "=" + b.text + "×" + b.count).join("; "));

    const timer = await counter.evaluate(() => {
      const el = document.querySelector(".ticket-timer");
      return el ? { cls: el.className, text: el.textContent.trim(), numeric: /\d/.test(el.textContent) } : null;
    });
    check("ticket timer pairs colour class with numeric text", tag,
      Boolean(timer && timer.numeric && /timer-(ok|warn|critical)/.test(timer.cls)), summary(timer));

    // Dialogs: NFC, orders, clear, cancel — each must fit and Escape must close.
    const dialogFit = async (openName, opener, dialogSelector) => {
      await opener();
      await counter.waitForSelector(dialogSelector + "[open]", { timeout: 10000 });
      await settle(counter, 150);
      const fit = await counter.evaluate(probeFit, dialogSelector);
      check(dialogSelector + " fits viewport", tag,
        fit.found && fit.x >= -0.5 && fit.y >= -0.5 && fit.right <= fit.iw + 0.5 && fit.bottom <= fit.ih + 0.5,
        summary(fit));
      check("no horizontal overflow with " + dialogSelector, tag,
        fit.docScrollWidth <= fit.iw, fit.docScrollWidth + " vs " + fit.iw);
      const dialogTargets = await counter.evaluate(probeTargets, { min: MIN_TARGET, root: dialogSelector });
      check(dialogSelector + " tap targets ≥44×44", tag,
        dialogTargets.belowCount === 0,
        dialogTargets.belowCount + "/" + dialogTargets.total + " below 44: " +
          dialogTargets.groups.map((g) => g.key + " " + g.minW + "×" + g.minH + " ×" + g.count).join("; "));
      await counter.keyboard.press("Escape");
      await counter.waitForFunction((sel) => !document.querySelector(sel).open, dialogSelector, { timeout: 5000 });
      await counter.waitForTimeout(100);
      return fit;
    };
    await dialogFit("nfc", () => counter.click("#btn-nfc"), "#nfc-dialog");
    await dialogFit("orders", async () => {
      await counter.locator('.table-card[data-table-id="t4"] [data-action="view-orders"]').click();
    }, "#orders-dialog");
    await dialogFit("clear", async () => {
      await counter.locator('.table-card[data-table-id="t4"] [data-action="clear-table"]').click();
    }, "#clear-dialog");
    await dialogFit("cancel", async () => {
      await counter.locator('.ticket [data-action="cancel-order"]').first().click();
    }, "#cancel-order-dialog");

    if (tag === "1280x900") {
      await counter.evaluate(() => document.querySelector("#kitchen-section").scrollIntoView({ block: "start" }));
      await settle(counter, 250);
      await counter.screenshot({ path: path.join(SHOTS, "h4-04-counter-board-1280.png") });
      await counter.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      await settle(counter, 200);
      await counter.screenshot({ path: path.join(SHOTS, "h4-05-counter-tables-1280.png") });
    }
    await ctx.close();
  }

  /* ======================================================================
     SECTION 4 — Counter at 390: waiter alert, keyboard ops, long notes,
     ready state, history. Same context as the customer phone.
     ====================================================================== */
  {
    const tag = "390x844";
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const customer = await openCustomer(ctx, url);
    watch(customer, "customer-390");
    await addFlatWhite(customer, { itemNote: LONG_ITEM_NOTE.slice(0, 100) });
    await confirmOrder(customer, { kitchenNote: LONG_KITCHEN_NOTE.slice(0, 200) });
    await customer.click('#waiter-buttons button[data-waiter-type="help"]');
    await customer.waitForTimeout(250);

    const counter = await openCounter(ctx, url);
    watch(counter, "counter-390");
    // The 390 counter reuses the same helper (click login); keyboard login is
    // covered separately below with a dedicated context.
    const over = await counter.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
    check("counter no horizontal overflow", tag, over.sw <= over.iw, summary(over));

    const layout = await counter.evaluate(probeCounterLayout);
    check("kitchen tabs flex + single active column at 390", tag,
      layout.tabsDisplay === "flex" && layout.columnsVisible.length === 1 && layout.tabsRect >= 44,
      layout.tabsDisplay + " h=" + layout.tabsRect + " cols=" + layout.columnsVisible.join(","));
    check("tables grid is one column at 390", tag, layout.gridCols === 1, layout.gridCols + " (" + layout.gridColsRaw + ")");
    check("KPI cards fit at 390", tag,
      layout.kpiCards.every((c) => c.left >= -0.5 && c.right <= over.iw + 0.5 && c.labelClipped === false),
      layout.kpiCards.map((c) => c.left + "→" + c.right + (c.labelClipped ? " CLIPPED" : "")).join("; "));

    // Waiter call: text + Acknowledge control and its measured height.
    const waiter = await counter.evaluate(() => {
      const el = document.querySelector(".waiter-call");
      if (!el) return null;
      const btn = el.querySelector("button");
      const r = btn.getBoundingClientRect();
      return {
        type: (el.querySelector(".waiter-type") || {}).textContent,
        when: (el.querySelector(".waiter-when") || {}).textContent,
        buttonText: btn.textContent.trim(),
        buttonW: Math.round(r.width), buttonH: Math.round(r.height)
      };
    });
    check("waiter alert has type text and Acknowledge", tag,
      Boolean(waiter && waiter.type && waiter.buttonText && waiter.buttonText.length > 3), summary(waiter));
    const waiterMotionNormal = await counter.evaluate(probeMotion, [".waiter-call"]);
    note("waiter-call motion (no preference)", tag, summary(waiterMotionNormal[".waiter-call"]), "INFO");
    const waiterTargets = await counter.evaluate(probeTargets, { min: MIN_TARGET });
    check("counter tap targets ≥44×44 (waiter present)", tag,
      waiterTargets.belowCount === 0,
      waiterTargets.belowCount + "/" + waiterTargets.total + " below 44: " +
        waiterTargets.groups.map((g) => g.key + " " + g.minW + "×" + g.minH + " ×" + g.count).join("; "));

    // Long note wrapping on the live ticket.
    const ticketLine = await counter.evaluate(() => {
      const line = document.querySelector(".ticket-line");
      const qty = line.querySelector(".ticket-line-qty");
      const name = line.querySelector(".ticket-line-name");
      const q = qty.getBoundingClientRect(), n = name.getBoundingClientRect();
      return {
        qty: { top: Math.round(q.top), bottom: Math.round(q.bottom), right: Math.round(q.right) },
        name: { top: Math.round(n.top), bottom: Math.round(n.bottom), left: Math.round(n.left) },
        inline: n.top < q.bottom - 2
      };
    });
    check("ticket line keeps quantity and item name on one line", tag,
      ticketLine.inline, summary(ticketLine));

    const ticketNote = await counter.evaluate(probeWrap, { selector: ".ticket-line-note", container: ".ticket" });
    const ticketKitchen = await counter.evaluate(probeWrap, { selector: ".ticket-kitchen-note", container: ".ticket" });
    check("long item note wraps in counter ticket", tag,
      ticketNote.found && ticketNote.scrollWidth <= ticketNote.clientWidth + 1 && ticketNote.insideHost, summary(ticketNote));
    check("long kitchen note wraps in counter ticket", tag,
      ticketKitchen.found && ticketKitchen.scrollWidth <= ticketKitchen.clientWidth + 1 && ticketKitchen.insideHost, summary(ticketKitchen));
    const ticketOverflow = await counter.evaluate(() => {
      const t = document.querySelector(".ticket");
      return { sw: document.documentElement.scrollWidth, iw: window.innerWidth, ticketW: Math.round(t.getBoundingClientRect().width) };
    });
    check("no horizontal overflow with long notes", tag, ticketOverflow.sw <= ticketOverflow.iw, summary(ticketOverflow));

    // Keyboard: Clear Table opens from the keyboard and Escape closes it, returning focus.
    const clearOpener = counter.locator('.table-card[data-table-id="t4"] [data-action="clear-table"]');
    await clearOpener.focus();
    await counter.keyboard.press("Enter");
    await counter.waitForSelector("#clear-dialog[open]", { timeout: 5000 });
    await counter.keyboard.press("Escape");
    await counter.waitForFunction(() => !document.querySelector("#clear-dialog").open, null, { timeout: 5000 });
    await counter.waitForTimeout(120);
    const clearBack = await counter.evaluate(probeFocus, "");
    check("Clear Table opens via keyboard; Escape closes and returns focus", tag,
      /clear-table|btn-danger/.test(clearBack.cls || "") && /Clear Table/.test(clearBack.text || ""),
      summary(clearBack));

    // Keyboard: next-status advances the ticket.
    await counter.locator('.ticket[data-status="pending"] [data-action="next-status"]').first().focus();
    await counter.keyboard.press("Enter");
    await counter.waitForSelector('.ticket[data-status="preparing"]', { timeout: 10000, state: "attached" });
    check("ticket next-status works from the keyboard", tag,
      (await counter.locator('.ticket[data-status="preparing"]').count()) === 1,
      "pending→preparing");

    // Screenshot of the mobile counter board with its tabs (Preparing board active).
    await openBoardTab(counter, "preparing");
    await counter.evaluate(() => {
      const section = document.querySelector("#kitchen-section");
      const sticky = document.querySelector("#counter-topbar");
      const offset = sticky ? sticky.getBoundingClientRect().height + 24 : 160;
      window.scrollTo({ top: section.getBoundingClientRect().top + window.scrollY - offset, behavior: "instant" });
    });
    await settle(counter, 250);
    await counter.screenshot({ path: path.join(SHOTS, "h4-06-counter-390.png") });

    // Advance to ready and check the customer banner + screenshot.
    await counter.locator('.ticket[data-status="preparing"] [data-action="next-status"]').first().click();
    await openBoardTab(counter, "ready");
    await counter.waitForSelector('.ticket[data-status="ready"]', { timeout: 10000 });
    await customer.waitForSelector(".ready-banner", { timeout: 10000 });
    const readyText = (await customer.textContent(".ready-banner")).trim();
    check("ready banner visible with text on the phone", tag, readyText.length > 10, readyText);
    await customer.evaluate(() => {
      const card = document.querySelector(".order-card");
      window.scrollTo({ top: card.getBoundingClientRect().top + window.scrollY - 220, behavior: "instant" });
    });
    await settle(customer, 250);
    await customer.screenshot({ path: path.join(SHOTS, "h4-03-customer-tracker-ready-390.png") });

    // Served → history row wraps the long notes.
    await counter.locator('.ticket[data-status="ready"] [data-action="next-status"]').first().click();
    await counter.waitForSelector(".history-row", { timeout: 10000 });
    const historyState = await counter.evaluate(() => ({
      emptyHidden: document.querySelector("#history-empty").hidden,
      rows: document.querySelectorAll(".history-row").length,
      meta: (document.querySelector(".history-row-meta") || {}).textContent
    }));
    check("history row appears and empty state clears", tag,
      historyState.rows === 1 && historyState.emptyHidden === true, summary(historyState).slice(0, 240));
    const metaWrap = await counter.evaluate(probeWrap, { selector: ".history-row-meta", container: ".history-row" });
    const linesWrap = await counter.evaluate(probeWrap, { selector: ".history-row-lines", container: ".history-row" });
    check("history row meta and lines wrap inside the row", tag,
      metaWrap.found && metaWrap.scrollWidth <= metaWrap.clientWidth + 1 && metaWrap.insideHost &&
      linesWrap.found && linesWrap.scrollWidth <= linesWrap.clientWidth + 1 && linesWrap.insideHost,
      summary(metaWrap) + " | " + summary(linesWrap));

    // Contrast probes on real rendered surfaces.
    const contrast = await counter.evaluate(probeContrast, [
      { name: "kpi label (.kpi-label)", selector: ".kpi-label" },
      { name: "kpi value (.kpi-value)", selector: ".kpi-value" },
      { name: "muted note (.section-subtitle)", selector: ".section-subtitle" },
      { name: "clock (.clock)", selector: ".clock" },
      { name: "history meta (.history-row-meta)", selector: ".history-row-meta" },
      { name: "history lines (.history-row-lines)", selector: ".history-row-lines" },
      { name: "history badge (.history-row .badge-status)", selector: ".history-row .badge-status" },
      { name: "table dwell (.table-dwell)", selector: ".table-dwell" }
    ]);
    // Gradient fills cannot be sampled from computed background-color; the
    // declared-token pair below covers those (see the "gradient" flag).
    const contrastFails = contrast.filter((c) => c.found && !c.pass && !c.gradient);
    check("contrast meets WCAG AA on counter", tag,
      contrastFails.length === 0,
      contrast.map((c) => (c.gradient ? "~" : "") + c.name.split(" ")[0] + " " + (c.ratio ?? "n/a")).join("; "));
    note("contrast counter detail", tag, summary(contrast), contrastFails.length ? "FAIL" : "PASS");
    await ctx.close();
  }

  /* ======================================================================
     SECTION 5 — Keyboard login on the counter (dedicated context) + customer
     sheet contrast probes.
     ====================================================================== */
  {
    const tag = "390x844";
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const counter = await ctx.newPage();
    watch(counter, "counter-login-kbd");
    await counter.goto(url + "/counter.html", { waitUntil: "domcontentloaded" });
    await counter.waitForSelector("#view-login:not([hidden])", { timeout: T });
    const focused = await counter.evaluate(probeFocus, "");
    check("login view focuses the Enter Counter button", tag,
      focused.id === "btn-login", summary(focused));
    await counter.keyboard.press("Enter");
    await counter.waitForSelector("#view-counter:not([hidden])", { timeout: T });
    check("keyboard Enter logs into the counter", tag, await counter.locator("#view-counter").isVisible(), "view-counter visible");

    // Tab reaches table actions without a pointer.
    let reachedAction = false;
    for (let i = 0; i < 40 && !reachedAction; i += 1) {
      await counter.keyboard.press("Tab");
      await counter.waitForTimeout(15);
      const f = await counter.evaluate(probeFocus, "");
      if (/view-orders|clear-table/.test(f.cls || "") || f.id === "btn-nfc") reachedAction = true;
    }
    check("Tab reaches counter table actions", tag, reachedAction, "reached=" + reachedAction);

    // Customer sheet contrast probes.
    const customer = await openCustomer(ctx, url);
    watch(customer, "customer-contrast");
    await customer.locator('.menu-card[data-item-id="flat-white"] .menu-card-title').click();
    await customer.waitForSelector("#item-sheet[open]");
    const contrast = await customer.evaluate(probeContrast, [
      { name: "body text (.section-title)", selector: "#item-sheet-title" },
      { name: "menu description (.menu-card-desc)", selector: ".menu-card-desc" },
      { name: "muted tracker empty (.muted)", selector: "#tracker-empty" },
      { name: "field label (.field-label)", selector: "#item-sheet .field-label" },
      { name: "field hint (.field-hint)", selector: "#item-sheet .field-hint" },
      { name: "char count (.char-count)", selector: "#item-note-count" },
      { name: "modifier price (.modifier-price)", selector: ".modifier-price" },
      { name: "tag text (.tag)", selector: ".tag" },
      { name: "primary button text (.btn-primary)", selector: "#item-add-btn" }
    ]);
    const contrastFails = contrast.filter((c) => c.found && !c.pass && !c.gradient);
    check("contrast meets WCAG AA on customer", tag,
      contrastFails.length === 0,
      contrast.map((c) => (c.gradient ? "~" : "") + c.name.split(" (")[0] + " " + (c.ratio ?? "n/a")).join("; "));
    note("contrast customer detail", tag, summary(contrast), contrastFails.length ? "FAIL" : "PASS");

    // Picker state: free/occupied is never colour-only.
    const picker = await ctx.newPage();
    watch(picker, "picker");
    await picker.goto(url + "/?table=abc", { waitUntil: "domcontentloaded" });
    await picker.waitForSelector("#view-picker:not([hidden])", { timeout: T });
    await settle(picker, 250);
    const pickerState = await picker.evaluate(() => {
      const cards = [...document.querySelectorAll("#picker-list .picker-card")];
      const badges = cards.map((c) => {
        const b = c.querySelector(".badge");
        return { text: b ? b.textContent.trim() : "", status: b ? b.dataset.status : "" };
      });
      return {
        cards: cards.length,
        badges: [...new Set(badges.map((b) => b.text + ":" + b.status))],
        allText: badges.every((b) => b.text === "Free" || b.text === "Occupied"),
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth
      };
    });
    check("picker shows 12 tables with Free/Occupied text badges", tag,
      pickerState.cards === 12 && pickerState.allText && pickerState.sw <= pickerState.iw, summary(pickerState));
    await ctx.close();
  }

  /* ======================================================================
     SECTION 6 — prefers-reduced-motion: same journey, animations neutralised,
     functionality intact.
     ====================================================================== */
  {
    const tag = "390x844";
    const ctx = await browser.newContext({
      viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: "reduce"
    });
    const customer = await openCustomer(ctx, url);
    watch(customer, "reduced-motion");
    const motionBefore = await customer.evaluate(probeMotion, [".btn", ".menu-card"]);
    check("reduced motion: media query active", tag, motionBefore.reducedMotion === true, "matchMedia=" + motionBefore.reducedMotion);
    const btnTransition = motionBefore[".btn"] ? motionBefore[".btn"].transitionDuration : "";
    check("reduced motion: .btn transition ≈0.001ms", tag,
      isNeutralMotion(btnTransition), btnTransition);

    await addFlatWhite(customer, {});
    await confirmOrder(customer, {});
    const counter = await openCounter(ctx, url);
    watch(counter, "counter-reduced");
    // Wait for the pending ticket, then push it to ready.
    await counter.waitForSelector('.ticket[data-status="pending"]', { timeout: T });
    await counter.locator('.ticket[data-status="pending"] [data-action="next-status"]').first().click();
    await counter.waitForSelector('.ticket[data-status="preparing"]', { timeout: T, state: "attached" });
    await openBoardTab(counter, "preparing");
    await counter.locator('.ticket[data-status="preparing"] [data-action="next-status"]').first().click();
    await openBoardTab(counter, "ready");
    await counter.waitForSelector('.ticket[data-status="ready"]', { timeout: T });
    await customer.waitForSelector(".ready-banner", { timeout: T });

    const motion = await customer.evaluate(probeMotion, [".ready-banner", ".btn", ".order-card", ".timer-chip"]);
    const banner = motion[".ready-banner"] || {};
    check("reduced motion: ready banner animation neutralised", tag,
      isNeutralMotion(banner.animationDuration) || banner.animationName === "none",
      "name=" + banner.animationName + " duration=" + banner.animationDuration + " iterations=" + banner.animationIterationCount);
    check("reduced motion: transitions neutralised", tag,
      isNeutralMotion(motion[".btn"] ? motion[".btn"].transitionDuration : ""),
      "btn=" + (motion[".btn"] || {}).transitionDuration);
    check("reduced motion: functionality still works (banner + tracker)", tag,
      (await customer.textContent(".ready-banner")).trim().length > 10 && (await customer.locator(".order-card").count()) === 1,
      "banner visible");

    // Waiter call animation in the reduced context (counter side).
    await customer.click('#waiter-buttons button[data-waiter-type="water"]');
    await counter.waitForSelector(".waiter-call", { timeout: T });
    const waiterMotion = await counter.evaluate(probeMotion, [".waiter-call"]);
    const wm = waiterMotion[".waiter-call"] || {};
    check("reduced motion: waiter-call pulse neutralised", tag,
      isNeutralMotion(wm.animationDuration) || wm.animationName === "none",
      "name=" + wm.animationName + " duration=" + wm.animationDuration);
    await ctx.close();
  }

  /* ======================================================================
     SECTION 7 — Simulated mobile keyboard (360×640): the review sheet must
     scroll so Confirm stays reachable. Real soft keyboard: NOT RUN.
     ====================================================================== */
  {
    const tag = "360x640 (simulated keyboard)";
    const ctx = await browser.newContext({ viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true });
    const customer = await openCustomer(ctx, url);
    watch(customer, "keyboard-open");
    await addFlatWhite(customer, { itemNote: LONG_ITEM_NOTE.slice(0, 100) });
    await customer.click("#btn-begin-order");
    await customer.waitForSelector("#review-sheet[open]");
    await settle(customer, 200);
    const fit = await customer.evaluate(probeFit, "#review-sheet");
    check("review sheet scrolls inside a short viewport", tag,
      fit.scrollable === true && fit.bottom <= fit.ih + 0.5, summary(fit));
    await customer.evaluate(() => {
      const d = document.querySelector("#review-sheet");
      d.scrollTop = d.scrollHeight;
    });
    await settle(customer, 200);
    const confirmPos = await customer.evaluate(probeInViewport, "#btn-confirm-send");
    check("#btn-confirm-send reachable after scrolling inside dialog", tag,
      confirmPos.found && confirmPos.inside === true, summary(confirmPos));
    note("real soft keyboard", tag, "headless Chromium cannot open a soft keyboard", "NOT RUN");
    await ctx.close();
  }

  /* ======================================================================
     SECTION 8 — Page/console errors seen during the whole run (T24 adjacent).
     ====================================================================== */
  check("no uncaught page errors", "all", pageErrors.length === 0, pageErrors.slice(0, 4).join(" | "));
  check("no console errors", "all", consoleErrors.length === 0, consoleErrors.slice(0, 4).join(" | "));
} catch (error) {
  check("run completed without throwing", "all", false, String(error && error.stack || error).slice(0, 600));
} finally {
  clearTimeout(watchdog);
  await browser.close().catch(() => {});
  server.close();
}

/* ---------------- summary ---------------- */
console.log("\n=== MATRIX ===");
for (const row of matrix) {
  console.log("| " + row.area + " | " + row.viewport + " | " + String(row.measured).replace(/\|/g, "/") + " | " + row.status + " |");
}
console.log("\n=== SUMMARY ===");
console.log("PASS " + passes + "  FAIL " + failures.length);
for (const f of failures) console.log("FAILED: " + f);
if (hardStop) console.log("watchdog=" + hardStop);
process.exitCode = failures.length > 0 ? 1 : 0;
