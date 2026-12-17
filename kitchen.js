/**
 * TableTap kitchen display logic: staff unlock, live ticket columns (New, Preparing, Ready),
 * timers, new-order chime and an aggregated "to prepare now" list for the cooks.
 * Exports nothing; imports CONFIG, utils.js helpers and the sync.js data API only.
 * Never touches storage or Firebase directly, never builds HTML strings, never autoplays audio.
 * Moving a ticket only goes forward (pending -> preparing -> ready); serving and cancelling
 * stay on the counter page so a cook cannot close a table's bill by accident.
 */

import { CONFIG } from "./config.js";
import { getModifierGroup } from "./menu-data.js";
import {
  formatElapsed,
  formatClockTime,
  tableNumberFromId,
  sanitizeText,
  createEl,
  clearEl
} from "./utils.js";
import {
  initSync,
  getSyncMode,
  verifyStaff,
  loginStaff,
  logoutStaff,
  watchTables,
  watchOrders,
  watchConnection,
  setOrderStatus,
  getServerNow
} from "./sync.js";

// The three ticket columns: board tab key, order status shown there, and the element ids
// inside the dom cache for its body, tab, count badge and empty-state note.
const BOARD_COLUMNS = [
  { key: "new", status: "pending", body: "k-col-new", tab: "k-tab-new", count: "k-col-count-new", empty: "k-empty-new" },
  { key: "preparing", status: "preparing", body: "k-col-preparing", tab: "k-tab-preparing", count: "k-col-count-preparing", empty: "k-empty-preparing" },
  { key: "ready", status: "ready", body: "k-col-ready", tab: "k-tab-ready", count: "k-col-count-ready", empty: "k-empty-ready" }
];
// The single next kitchen step for each status a cook may advance from this page.
const NEXT_STATUS = { pending: "preparing", preparing: "ready" };
const NEXT_STATUS_LABELS = { pending: "Start Preparing", preparing: "Mark Ready" };
// Statuses whose dishes still need cooking; the prep list adds these up.
const PREPARING_STATUSES = ["pending", "preparing"];
// Human words for the sync connection states reported by sync.js.
const SYNC_BADGE_TEXT = {
  live: "Live",
  reconnecting: "Reconnecting",
  local: "Local (this browser only)",
  error: "Error"
};
// The three ticket timer colour classes; exactly one is on a timer at any time.
const TIMER_CLASSES = ["timer-ok", "timer-warn", "timer-critical"];

// All live state for the kitchen display. Nothing here is persisted by kitchen.js.
const state = {
  mode: null,
  connection: "",
  connectionSeen: false,
  orders: Object.create(null),
  ordersInitialized: false,
  subscribed: false,
  unsubscribers: [],
  sessionToken: 0,
  loggingIn: false,
  loggingOut: false,
  soundEnabled: false,
  seenOrderKeys: new Set(),
  inFlightOrders: new Set(),
  activeBoard: "new"
};

// Cached element references, filled once by cacheDom() after the page has loaded.
const dom = {};
// The shared Web Audio context, created only inside a user click on the sound toggle.
let audioContext = null;
// Identifier of the one-second timer so it is never started twice.
let timerHandle = 0;

// ---------------------------------------------------------------------------
// Small DOM and message helpers
// ---------------------------------------------------------------------------

// Returns the element with this id, or null when it is missing from the page.
function byId(id) {
  return document.getElementById(id);
}

// Looks up every element kitchen.js needs and stores the references in dom under its raw id.
function cacheDom() {
  const ids = [
    "k-sync-error", "k-sync-error-title", "k-sync-error-text", "k-btn-retry",
    "k-login", "k-login-brand", "k-login-title", "k-login-form", "k-login-email-field", "k-login-email",
    "k-login-password-field", "k-login-password-label", "k-login-password", "k-btn-login", "k-login-error", "k-login-hint",
    "k-view", "k-topbar", "k-brand", "k-clock", "k-sync", "k-btn-sound", "k-btn-print", "k-link-counter", "k-btn-logout", "k-live",
    "k-count-new", "k-count-preparing", "k-count-ready",
    "k-prep-list", "k-prep-empty",
    "k-tabs", "k-board",
    "k-tab-new", "k-tab-preparing", "k-tab-ready",
    "k-col-new", "k-col-preparing", "k-col-ready",
    "k-col-count-new", "k-col-count-preparing", "k-col-count-ready",
    "k-empty-new", "k-empty-preparing", "k-empty-ready"
  ];
  for (const id of ids) dom[id] = byId(id);
}

// Puts a short message into the polite live region so screen readers announce it.
function announce(message) {
  const text = sanitizeText(message);
  if (text === "" || !dom["k-live"]) return;
  if (dom["k-live"].textContent === text) {
    dom["k-live"].textContent = "";
    window.setTimeout(function repeatAnnouncement() { dom["k-live"].textContent = text; }, 40);
    return;
  }
  dom["k-live"].textContent = text;
}

// Picks the most helpful text from a failed sync result, or a fallback sentence.
function failureMessage(result, fallback) {
  if (result && typeof result.message === "string" && sanitizeText(result.message) !== "") return sanitizeText(result.message);
  return fallback;
}

// Reports whether the kitchen view is currently visible to the cook.
function isKitchenVisible() {
  return dom["k-view"] !== undefined && dom["k-view"].hidden === false;
}

// Returns the whole table number for a table id, or a question mark for bad data.
function tableNumber(tableId) {
  const number = tableNumberFromId(tableId);
  return number === null ? "?" : number;
}

// ---------------------------------------------------------------------------
// Sound: optional chime for new orders, enabled only by a click
// ---------------------------------------------------------------------------

// Turns the sound toggle's look, pressed state and label to match state.soundEnabled.
function updateSoundButton() {
  const button = dom["k-btn-sound"];
  if (!button) return;
  const on = state.soundEnabled;
  button.setAttribute("aria-pressed", on ? "true" : "false");
  button.setAttribute("aria-label", on ? "Sound alerts: on" : "Sound alerts: off");
  button.textContent = on ? "Sound: On" : "Sound: Off";
  button.classList.toggle("is-pressed", on);
}

// Creates the shared AudioContext on demand. Returns null when Web Audio is unavailable.
function ensureAudioContext() {
  try {
    if (audioContext) return audioContext;
    const AudioConstructor = window.AudioContext || window.webkitAudioContext;
    if (typeof AudioConstructor !== "function") return null;
    audioContext = new AudioConstructor();
    return audioContext;
  } catch (error) {
    return null;
  }
}

// Plays one short soft tone on the shared context using a sine oscillator and a gain envelope.
function playTone(context, frequency, startTime, duration) {
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = "sine";
  oscillator.frequency.setValueAtTime(frequency, startTime);
  gain.gain.setValueAtTime(0.0001, startTime);
  gain.gain.exponentialRampToValueAtTime(0.2, startTime + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
  oscillator.connect(gain);
  gain.connect(context.destination);
  oscillator.start(startTime);
  oscillator.stop(startTime + duration + 0.03);
  oscillator.onended = function releaseNodes() {
    try {
      oscillator.disconnect();
      gain.disconnect();
    } catch (error) {
      // Already disconnected: nothing to clean up.
    }
  };
}

// Plays the double chime (two rising tones) when alerts are enabled; never throws.
function playChime() {
  if (!state.soundEnabled) return;
  try {
    const context = ensureAudioContext();
    if (!context) return;
    if (context.state === "suspended") {
      const resumeResult = context.resume();
      if (resumeResult && typeof resumeResult.catch === "function") resumeResult.catch(function ignoreResumeFailure() {});
    }
    const start = context.currentTime + 0.02;
    playTone(context, 880, start, 0.14);
    playTone(context, 1318.5, start + 0.17, 0.2);
  } catch (error) {
    // Audio blocked or unavailable: stay silent and keep the kitchen display usable.
  }
}

// Handles the Sound toggle click: the first enabling click creates and resumes the
// AudioContext inside the user gesture so browsers allow later chimes.
function onSoundToggle() {
  const next = !state.soundEnabled;
  if (next) {
    const context = ensureAudioContext();
    if (!context) {
      announce("Sound alerts are not available in this browser.");
      return;
    }
    try {
      if (context.state === "suspended") {
        const resumeResult = context.resume();
        if (resumeResult && typeof resumeResult.catch === "function") resumeResult.catch(function ignoreResumeFailure() {});
      }
    } catch (error) {
      announce("Sound alerts could not be started in this browser.");
      return;
    }
  }
  state.soundEnabled = next;
  updateSoundButton();
  announce(next ? "Sound alerts on. You will hear a chime for each new order." : "Sound alerts off.");
}

// ---------------------------------------------------------------------------
// Snapshot helpers
// ---------------------------------------------------------------------------

// Copies the sync orders map into a clean map keyed by orderKey; bad entries are skipped.
function normalizeOrders(rawOrders) {
  const orders = Object.create(null);
  if (!rawOrders || typeof rawOrders !== "object") return orders;
  for (const key of Object.keys(rawOrders)) {
    const order = rawOrders[key];
    if (order && typeof order === "object") {
      orders[key] = Object.assign({}, order, { orderKey: order.orderKey || key });
    }
  }
  return orders;
}

// Returns the timer state class for an elapsed waiting time in milliseconds.
function timerClassFor(elapsedMs) {
  const elapsed = Number(elapsedMs);
  const warnAfter = CONFIG.WAIT_WARN_MINUTES * 60000;
  const criticalAfter = CONFIG.WAIT_CRITICAL_MINUTES * 60000;
  if (!Number.isFinite(elapsed)) return "timer-ok";
  if (elapsed >= criticalAfter) return "timer-critical";
  if (elapsed >= warnAfter) return "timer-warn";
  return "timer-ok";
}

// Builds a stable key for one dish configuration so identical dishes from different tables add up.
function prepSignature(line) {
  const itemId = sanitizeText(line.itemId);
  const modifiers = Array.isArray(line.modifiers) ? line.modifiers : [];
  const choices = [];
  for (const modifier of modifiers) {
    if (!modifier || typeof modifier !== "object") continue;
    const group = sanitizeText(modifier.group);
    const choice = sanitizeText(modifier.choice);
    if (choice !== "") choices.push(group + "=" + choice);
  }
  return itemId + "|" + choices.join(",");
}

// ---------------------------------------------------------------------------
// Subscriptions: every snapshot callback is handled here
// ---------------------------------------------------------------------------

// Starts the three sync watchers exactly once while staff are signed in.
function subscribeToData() {
  if (state.subscribed) return;
  state.subscribed = true;
  const token = state.sessionToken;
  const watchers = [
    [watchOrders, onOrdersSnapshot],
    [watchConnection, onConnectionChange]
  ];
  for (const entry of watchers) {
    try {
      state.unsubscribers.push(entry[0](entry[1]));
    } catch (error) {
      if (token === state.sessionToken) announce("Live updates could not be started. Reload the page and try again.");
    }
  }
}

// Handles an orders snapshot. Orders present on the first emission are only remembered;
// any later new key chimes once and is announced. Every update repaints the board.
function onOrdersSnapshot(rawOrders, info) {
  const firstEmission = !state.ordersInitialized || Boolean(info && info.initial === true);
  const orders = normalizeOrders(rawOrders);
  state.orders = orders;
  if (!isKitchenVisible()) return;
  if (firstEmission) {
    state.ordersInitialized = true;
    for (const key of Object.keys(orders)) state.seenOrderKeys.add(key);
  } else {
    const newKeys = [];
    for (const key of Object.keys(orders)) {
      if (!state.seenOrderKeys.has(key)) {
        state.seenOrderKeys.add(key);
        newKeys.push(key);
      }
    }
    newKeys.sort(function oldestFirst(a, b) {
      const timeA = Number(orders[a].createdAt);
      const timeB = Number(orders[b].createdAt);
      const safeA = Number.isFinite(timeA) ? timeA : 0;
      const safeB = Number.isFinite(timeB) ? timeB : 0;
      if (safeA !== safeB) return safeA - safeB;
      return a.localeCompare(b);
    });
    for (const key of newKeys) {
      const order = orders[key];
      playChime();
      announce("New order: " + String(order.orderId || "order") + " for Table " + tableNumber(order.tableId) + ".");
    }
  }
  renderAll();
}

// Handles a connection status change and refreshes the sync badge.
function onConnectionChange(status, info) {
  const known = status === "live" || status === "reconnecting" || status === "local" || status === "error";
  const previous = state.connection;
  state.connection = known ? status : "reconnecting";
  updateConnectionUI();
  if (!isKitchenVisible()) return;
  const isUpdate = Boolean(info && info.initial === false) || state.connectionSeen;
  state.connectionSeen = true;
  if (!isUpdate || previous === state.connection) return;
  if (state.connection === "live") announce("Connection restored. Live updates are running.");
  else if (state.connection === "reconnecting") announce("Connection lost. Reconnecting…");
  else if (state.connection === "error") announce("Connection error. Live updates may be unavailable until the page is reloaded.");
}

// Writes the sync badge text and colour state.
function updateConnectionUI() {
  const badge = dom["k-sync"];
  if (!badge) return;
  let status = state.connection;
  if (status === "") status = state.mode === "local" ? "local" : "reconnecting";
  if (!SYNC_BADGE_TEXT[status]) status = "reconnecting";
  badge.dataset.sync = status;
  badge.textContent = SYNC_BADGE_TEXT[status];
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

// Rebuilds every live section from the current snapshots and server time.
function renderAll() {
  if (!isKitchenVisible()) return;
  const now = getServerNow();
  renderClock(now);
  renderCounts();
  renderPrep();
  renderBoard(now);
}

// Puts the server clock time into the top-bar clock.
function renderClock(now) {
  dom["k-clock"].textContent = formatClockTime(now);
}

// Counts the orders in each of the three ticket columns and updates the summary cards.
function renderCounts() {
  const counts = { pending: 0, preparing: 0, ready: 0 };
  for (const key of Object.keys(state.orders)) {
    const status = state.orders[key].status;
    if (counts[status] !== undefined) counts[status] += 1;
  }
  dom["k-count-new"].textContent = String(counts.pending);
  dom["k-count-preparing"].textContent = String(counts.preparing);
  dom["k-count-ready"].textContent = String(counts.ready);
  dom["k-col-count-new"].textContent = String(counts.pending);
  dom["k-col-count-preparing"].textContent = String(counts.preparing);
  dom["k-col-count-ready"].textContent = String(counts.ready);
  // The tab title shows the number of orders still waiting to be started,
  // so a cook glancing at a background tab sees new work without watching the screen.
  document.title = "TableTap — Kitchen" + (counts.pending > 0 ? " (" + counts.pending + " new)" : "");
}

// Adds every dish from orders still waiting or cooking into one prep list, per dish configuration.
function renderPrep() {
  const totals = new Map();
  for (const key of Object.keys(state.orders)) {
    const order = state.orders[key];
    if (PREPARING_STATUSES.indexOf(order.status) === -1) continue;
    const number = tableNumber(order.tableId);
    const items = Array.isArray(order.items) ? order.items : [];
    for (const rawLine of items) {
      const line = rawLine && typeof rawLine === "object" ? rawLine : {};
      const quantity = Number(line.qty);
      if (!Number.isFinite(quantity) || quantity <= 0) continue;
      const signature = prepSignature(line);
      let entry = totals.get(signature);
      if (!entry) {
        // The prep list only names choices the cook has to act on: the first option of each
        // modifier group is the default, so "Regular" milk or "Mild" spice is left out.
        // The aggregation signature above still includes every modifier, so a default and
        // an explicit "Regular" never get mixed into a different total.
        const choices = [];
        for (const modifier of (Array.isArray(line.modifiers) ? line.modifiers : [])) {
          if (!modifier || typeof modifier !== "object") continue;
          const choice = sanitizeText(modifier.choice);
          if (choice === "") continue;
          const group = getModifierGroup(sanitizeText(modifier.group));
          const isDefault = Boolean(group) && group.options.length > 0 && sanitizeText(group.options[0].name) === choice;
          if (!isDefault) choices.push(choice);
        }
        entry = {
          name: sanitizeText(line.name) || sanitizeText(line.itemId) || "Unnamed item",
          modifiers: choices.join(", "),
          qty: 0,
          tables: []
        };
        totals.set(signature, entry);
      }
      entry.qty += quantity;
      if (entry.tables.indexOf(number) === -1) entry.tables.push(number);
    }
  }
  const entries = Array.from(totals.values()).sort(function byName(a, b) {
    const nameCompare = a.name.localeCompare(b.name);
    if (nameCompare !== 0) return nameCompare;
    return a.modifiers.localeCompare(b.modifiers);
  });
  clearEl(dom["k-prep-list"]);
  dom["k-prep-empty"].hidden = entries.length > 0;
  const fragment = document.createDocumentFragment();
  for (const entry of entries) {
    const row = createEl("div", { className: "k-prep-row" });
    row.appendChild(createEl("span", { className: "k-prep-qty", text: String(entry.qty) + "×", attrs: { "aria-label": "Quantity " + entry.qty } }));
    const main = createEl("div", { className: "k-prep-main" });
    main.appendChild(createEl("span", { className: "k-prep-name", text: entry.name }));
    if (entry.modifiers !== "") main.appendChild(createEl("span", { className: "k-prep-mods", text: entry.modifiers }));
    row.appendChild(main);
    const tables = entry.tables.map(function asLabel(number) { return "Table " + number; }).join(", ");
    row.appendChild(createEl("span", { className: "k-prep-tables", text: tables }));
    fragment.appendChild(row);
  }
  dom["k-prep-list"].appendChild(fragment);
}

// Builds one kitchen ticket: head, timer, lines with options and notes, kitchen note, next-step button.
function buildTicket(key, order, now) {
  const orderId = String(order.orderId || key);
  const number = tableNumber(order.tableId);
  const createdAt = Number(order.createdAt);
  const elapsed = Number.isFinite(createdAt) ? now - createdAt : 0;
  const busy = state.inFlightOrders.has(key);

  const ticket = createEl("article", {
    className: "ticket k-ticket",
    attrs: {
      "data-order-key": key,
      "data-order-id": orderId,
      "data-status": order.status,
      "data-created-at": Number.isFinite(createdAt) ? String(createdAt) : String(now),
      "aria-busy": busy ? "true" : null
    }
  });

  const head = createEl("div", {
    className: "ticket-head",
    children: [
      createEl("span", { className: "ticket-id", text: orderId }),
      createEl("span", { className: "ticket-table k-ticket-table", text: "Table " + number }),
      createEl("span", {
        className: "ticket-timer " + timerClassFor(elapsed),
        text: formatElapsed(elapsed),
        attrs: { title: "Time since this order was placed", "aria-label": "Waiting for " + formatElapsed(elapsed) }
      })
    ]
  });

  const lines = createEl("div", { className: "ticket-lines k-ticket-lines" });
  const items = Array.isArray(order.items) ? order.items : [];
  if (items.length === 0) {
    lines.appendChild(createEl("p", { className: "ticket-empty muted", text: "No item lines were saved for this order." }));
  }
  for (const rawLine of items) {
    const line = rawLine && typeof rawLine === "object" ? rawLine : {};
    const quantity = line.qty === null || line.qty === undefined ? "?" : String(line.qty);
    const name = sanitizeText(line.name) || sanitizeText(line.itemId) || "Unnamed item";
    const lineEl = createEl("div", { className: "ticket-line k-ticket-line" });
    const mainEl = createEl("div", { className: "ticket-line-main" });
    mainEl.appendChild(createEl("span", { className: "ticket-line-qty", text: quantity + "×" }));
    mainEl.appendChild(createEl("span", { className: "ticket-line-name", text: name }));
    lineEl.appendChild(mainEl);
    const modifiers = Array.isArray(line.modifiers) ? line.modifiers : [];
    const choices = [];
    for (const rawModifier of modifiers) {
      if (!rawModifier || typeof rawModifier !== "object") continue;
      const choice = sanitizeText(rawModifier.choice);
      if (choice !== "") choices.push(choice);
    }
    if (choices.length > 0) {
      lineEl.appendChild(createEl("div", { className: "ticket-line-mods", text: choices.join(", ") }));
    }
    const note = sanitizeText(line.note);
    if (note !== "") {
      lineEl.appendChild(createEl("div", { className: "ticket-line-note", text: "Note: " + note }));
    }
    lines.appendChild(lineEl);
  }

  const kitchenNote = sanitizeText(order.kitchenNote);
  ticket.appendChild(head);
  ticket.appendChild(lines);
  if (kitchenNote !== "") {
    ticket.appendChild(createEl("div", { className: "ticket-kitchen-note", text: "Kitchen note: " + kitchenNote }));
  }

  const nextStatus = NEXT_STATUS[order.status];
  if (nextStatus) {
    const actions = createEl("div", { className: "ticket-actions k-ticket-actions" });
    const nextButton = createEl("button", {
      className: "btn btn-primary btn-block",
      text: NEXT_STATUS_LABELS[order.status],
      attrs: { type: "button", "data-action": "next-status", "data-next-status": nextStatus, "data-order-key": key, disabled: busy ? "" : null }
    });
    nextButton.addEventListener("click", function nextStatusClick() { onNextStep(key, nextStatus); });
    actions.appendChild(nextButton);
    ticket.appendChild(actions);
  } else if (order.status === "ready") {
    // Ready orders wait at the pass for the counter to serve; nothing for the cook to press.
    ticket.appendChild(createEl("p", { className: "k-ticket-done muted", text: "Waiting at the pass — counter will serve it." }));
  }
  return ticket;
}

// Fills the three columns with their status's orders, oldest first.
function renderBoard(now) {
  for (const column of BOARD_COLUMNS) {
    const body = dom[column.body];
    const items = [];
    for (const key of Object.keys(state.orders)) {
      const order = state.orders[key];
      if (order && order.status === column.status) items.push({ key: key, order: order });
    }
    items.sort(function oldestFirst(a, b) {
      const timeA = Number.isFinite(Number(a.order.createdAt)) ? Number(a.order.createdAt) : 0;
      const timeB = Number.isFinite(Number(b.order.createdAt)) ? Number(b.order.createdAt) : 0;
      if (timeA !== timeB) return timeA - timeB;
      const idCompare = String(a.order.orderId || a.key).localeCompare(String(b.order.orderId || b.key));
      if (idCompare !== 0) return idCompare;
      return a.key.localeCompare(b.key);
    });
    clearEl(body);
    const fragment = document.createDocumentFragment();
    for (const item of items) fragment.appendChild(buildTicket(item.key, item.order, now));
    body.appendChild(fragment);
    dom[column.empty].hidden = items.length > 0;
  }
  dom["k-board"].dataset.activeBoard = state.activeBoard;
  for (const column of BOARD_COLUMNS) {
    const tab = dom[column.tab];
    if (!tab) continue;
    const active = column.key === state.activeBoard;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
  }
}

// ---------------------------------------------------------------------------
// Live timers: one interval updates text and classes in place, never rebuilding
// ---------------------------------------------------------------------------

// Updates the clock, the ready-at-pass wait times and the ticket timers.
function onTick() {
  let now = 0;
  try {
    now = getServerNow();
  } catch (error) {
    return;
  }
  renderClock(now);
  if (!isKitchenVisible()) return;
  updateLiveTimers(now);
}

// Refreshes the moving numbers of existing tickets without replacing nodes.
function updateLiveTimers(now) {
  const tickets = dom["k-board"].querySelectorAll(".ticket");
  for (const ticket of tickets) {
    const createdAt = Number(ticket.getAttribute("data-created-at"));
    const elapsed = Number.isFinite(createdAt) ? now - createdAt : 0;
    const timerEl = ticket.querySelector(".ticket-timer");
    if (!timerEl) continue;
    const waitText = formatElapsed(elapsed);
    if (timerEl.textContent !== waitText) timerEl.textContent = waitText;
    const wantedClass = timerClassFor(elapsed);
    for (const className of TIMER_CLASSES) timerEl.classList.toggle(className, className === wantedClass);
  }
}

// Starts the one-second timer once.
function startTimers() {
  if (timerHandle !== 0) return;
  timerHandle = window.setInterval(onTick, 1000);
  onTick();
}

// Switches the narrow-screen ticket column and highlights its tab without touching data.
function setActiveBoard(key) {
  let valid = false;
  for (const column of BOARD_COLUMNS) {
    if (column.key === key) valid = true;
  }
  if (!valid) return;
  state.activeBoard = key;
  for (const column of BOARD_COLUMNS) {
    const tab = dom[column.tab];
    if (!tab) continue;
    const active = column.key === key;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
  }
  dom["k-board"].dataset.activeBoard = key;
}

// ---------------------------------------------------------------------------
// Ticket actions
// ---------------------------------------------------------------------------

// Moves one ticket to its next status (pending -> preparing -> ready); failures are announced
// and the board repaints from the latest snapshot either way.
async function onNextStep(orderKey, nextStatus) {
  if (state.inFlightOrders.has(orderKey)) return;
  const order = state.orders[orderKey];
  if (!order) {
    if (isKitchenVisible()) renderAll();
    return;
  }
  const orderId = String(order.orderId || orderKey);
  const token = state.sessionToken;
  state.inFlightOrders.add(orderKey);
  if (isKitchenVisible()) renderBoard(getServerNow());
  let result = null;
  try {
    result = await setOrderStatus(orderKey, nextStatus);
  } catch (error) {
    result = { success: false, message: "Could not update order " + orderId + ". Please try again." };
  }
  state.inFlightOrders.delete(orderKey);
  if (token !== state.sessionToken) {
    if (isKitchenVisible()) renderAll();
    return;
  }
  if (result && result.success) {
    announce("Order " + orderId + " is now " + (nextStatus === "ready" ? "ready" : "being prepared") + ".");
  } else {
    announce(failureMessage(result, "Could not update order " + orderId + ". Please try again."));
  }
  if (isKitchenVisible()) renderAll();
}

// ---------------------------------------------------------------------------
// Sign in, sign out and view switching
// ---------------------------------------------------------------------------

// Shows the start-up error view with the sync failure message and an action hint.
function showSyncError(result) {
  const message = sanitizeText(result && result.message) || "The kitchen display could not connect. Check your connection and try again.";
  let guidance = " Check your connection and Firebase settings, then try again.";
  if (result && result.error === "CORRUPT_LOCAL_DATA") {
    guidance = " Nothing was overwritten. Open the customer page and choose Reset local data, or clear this site's saved data in the browser, then try again.";
  }
  dom["k-sync-error"].hidden = false;
  dom["k-login"].hidden = true;
  dom["k-view"].hidden = true;
  dom["k-sync-error-title"].textContent = "Kitchen display could not start";
  dom["k-sync-error-text"].textContent = message + guidance;
}

// Configures the unlock card for Local Mode (PIN or no PIN) or Cloud Mode (email + password).
function configureLoginView() {
  const cloud = state.mode === "cloud";
  dom["k-login-error"].textContent = "";
  dom["k-login-title"].textContent = cloud ? "Kitchen staff sign in" : "Kitchen unlock";
  dom["k-login-email"].value = "";
  dom["k-login-password"].value = "";
  if (cloud) {
    dom["k-login-email-field"].hidden = false;
    dom["k-login-email"].disabled = false;
    dom["k-login-password-label"].textContent = "Password";
    dom["k-login-password-field"].hidden = false;
    dom["k-login-password"].disabled = false;
    dom["k-btn-login"].textContent = "Sign In";
    dom["k-login-hint"].textContent = "Use the staff account you created in Firebase. This screen uses the same staff membership as the counter.";
  } else {
    const hasPin = CONFIG.COUNTER_PIN !== "";
    dom["k-login-email-field"].hidden = true;
    dom["k-login-email"].disabled = true;
    dom["k-login-password-label"].textContent = "PIN";
    dom["k-login-password-field"].hidden = !hasPin;
    dom["k-login-password"].disabled = !hasPin;
    dom["k-btn-login"].textContent = "Enter Kitchen";
    dom["k-login-hint"].textContent = hasPin
      ? "Local Mode: the PIN is only a convenience, not real security. Data stays in this browser on this device."
      : "No PIN is set for Local Mode; press Enter Kitchen.";
  }
  dom["k-btn-login"].disabled = false;
}

// Shows the unlock view and moves keyboard focus to the right first field or button.
function showLoginView() {
  dom["k-sync-error"].hidden = true;
  dom["k-view"].hidden = true;
  dom["k-login"].hidden = false;
  dom["k-login-error"].textContent = "";
  dom["k-login-password"].value = "";
  dom["k-btn-login"].disabled = false;
  dom["k-btn-login"].textContent = state.mode === "cloud" ? "Sign In" : "Enter Kitchen";
  if (state.mode === "cloud") {
    dom["k-login-email"].focus();
  } else if (CONFIG.COUNTER_PIN !== "") {
    dom["k-login-password"].focus();
  } else {
    dom["k-btn-login"].focus();
  }
}

// Disables the unlock button and shows a busy label while loginStaff is running.
function setLoginBusy(busy) {
  dom["k-btn-login"].disabled = busy;
  if (busy) dom["k-btn-login"].textContent = state.mode === "cloud" ? "Signing in…" : "Unlocking…";
  else dom["k-btn-login"].textContent = state.mode === "cloud" ? "Sign In" : "Enter Kitchen";
}

// Handles the unlock form submit for both modes, then enters the kitchen display on success.
async function onLoginSubmit(event) {
  event.preventDefault();
  if (state.loggingIn) return;
  state.loggingIn = true;
  dom["k-login-error"].textContent = "";
  setLoginBusy(true);
  let result = null;
  try {
    if (state.mode === "cloud") {
      const email = sanitizeText(dom["k-login-email"].value);
      result = await loginStaff(email, dom["k-login-password"].value);
    } else {
      const pin = CONFIG.COUNTER_PIN === "" ? "" : dom["k-login-password"].value;
      result = await loginStaff("", pin);
    }
  } catch (error) {
    result = { success: false, message: "Sign in failed. Please check your connection and try again." };
  }
  state.loggingIn = false;
  if (result && result.success) {
    dom["k-login-password"].value = "";
    dom["k-login-error"].textContent = "";
    setLoginBusy(false);
    enterKitchen();
    return;
  }
  setLoginBusy(false);
  dom["k-login-error"].textContent = failureMessage(result, "Sign in failed. Please try again.");
  if (state.mode === "cloud") {
    if (sanitizeText(dom["k-login-email"].value) === "") dom["k-login-email"].focus();
    else dom["k-login-password"].focus();
  } else if (CONFIG.COUNTER_PIN !== "") {
    dom["k-login-password"].focus();
    dom["k-login-password"].select();
  }
}

// Shows the kitchen view, subscribes to live data once and paints the first render.
function enterKitchen() {
  state.sessionToken += 1;
  state.connectionSeen = false;
  dom["k-sync-error"].hidden = true;
  dom["k-login"].hidden = true;
  dom["k-view"].hidden = false;
  updateSoundButton();
  subscribeToData();
  updateConnectionUI();
  renderAll();
  try {
    dom["k-view"].focus({ preventScroll: true });
  } catch (error) {
    // Focus is a convenience; the display is already usable.
  }
  announce("Kitchen display ready.");
}

// Handles Log out: disables the button, calls logoutStaff, then resets the page to the unlock view.
async function onLogout() {
  if (state.loggingOut) return;
  state.loggingOut = true;
  state.sessionToken += 1;
  dom["k-btn-logout"].disabled = true;
  dom["k-btn-logout"].textContent = "Logging out…";
  let result = null;
  let failed = false;
  try {
    result = await logoutStaff();
    if (result && result.success === false) failed = true;
  } catch (error) {
    failed = true;
    result = { success: false, message: "Could not log out. Please check your connection and try again." };
  }
  state.loggingOut = false;
  dom["k-btn-logout"].disabled = false;
  dom["k-btn-logout"].textContent = "Log out";
  if (failed) {
    announce(failureMessage(result, "Could not log out. Please check your connection and try again."));
    return;
  }
  resetToLoginView();
}

// Unsubscribes watchers, forgets seen sets and shows the unlock view.
function resetToLoginView() {
  for (const unsubscribe of state.unsubscribers) {
    try {
      if (typeof unsubscribe === "function") unsubscribe();
    } catch (error) {
      // The subscription may already be gone; nothing else to do.
    }
  }
  state.unsubscribers = [];
  state.subscribed = false;
  state.sessionToken += 1;
  state.orders = Object.create(null);
  state.ordersInitialized = false;
  state.seenOrderKeys.clear();
  state.inFlightOrders.clear();
  state.activeBoard = "new";
  state.connection = "";
  state.connectionSeen = false;
  state.soundEnabled = false;
  updateSoundButton();
  dom["k-live"].textContent = "";
  clearEl(dom["k-col-new"]);
  clearEl(dom["k-col-preparing"]);
  clearEl(dom["k-col-ready"]);
  clearEl(dom["k-prep-list"]);
  document.title = "TableTap — Kitchen";
  try {
    setActiveBoard("new");
  } catch (error) {
    // The board attribute is refreshed on the next sign-in anyway.
  }
  dom["k-view"].hidden = true;
  configureLoginView();
  showLoginView();
}

// ---------------------------------------------------------------------------
// Wiring and start-up
// ---------------------------------------------------------------------------

// Attaches every static listener once; dynamic buttons get their listeners when built.
function bindStaticEvents() {
  dom["k-login-form"].addEventListener("submit", onLoginSubmit);
  dom["k-btn-retry"].addEventListener("click", function retryConnect() { window.location.reload(); });
  dom["k-btn-sound"].addEventListener("click", onSoundToggle);
  dom["k-btn-print"].addEventListener("click", function printTickets() { window.print(); });
  dom["k-btn-logout"].addEventListener("click", onLogout);

  dom["k-tabs"].addEventListener("click", function onBoardTabClick(event) {
    const target = event.target && typeof event.target.closest === "function" ? event.target.closest("button[data-k-board-tab]") : null;
    if (!target) return;
    setActiveBoard(target.getAttribute("data-k-board-tab"));
  });
}

// Starts the page: initializes sync as the counter role (same staff rules as the counter),
// then shows either the sync error, the kitchen display (persisted Local staff) or the unlock view.
async function init() {
  cacheDom();
  if (CONFIG.BRAND_NAME) {
    dom["k-brand"].textContent = CONFIG.BRAND_NAME;
    if (dom["k-login-brand"]) dom["k-login-brand"].textContent = CONFIG.BRAND_NAME;
  }
  bindStaticEvents();
  updateSoundButton();
  let result = null;
  try {
    result = await initSync({ role: "counter" });
  } catch (error) {
    result = { ok: false, mode: "local", error: "INIT_FAILED", message: "The data service could not start." };
  }
  if (!result || !result.ok) {
    showSyncError(result || {});
    return;
  }
  state.mode = (result.mode || getSyncMode()) === "cloud" ? "cloud" : "local";
  updateConnectionUI();
  startTimers();
  if (state.mode === "local" && verifyStaff()) {
    enterKitchen();
    return;
  }
  configureLoginView();
  showLoginView();
}

// Start the kitchen display.
init();
