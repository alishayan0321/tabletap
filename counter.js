/**
 * TableTap counter page logic: sign-in, table grid, KPIs, kitchen board, history, NFC, dialogs, chimes, timers.
 * Exports nothing; imports CONFIG, utils.js helpers and the sync.js data API only.
 * Never touches storage or Firebase directly, never builds HTML strings, never autoplays audio.
 * Local Mode keeps working on its own; Cloud Mode never falls back and shows the sync error instead.
 */

import { CONFIG } from "./config.js";
import {
  ORDER_STATUS_LABELS,
  TABLE_STATUS_LABELS,
  WAITER_TYPES,
  formatMoney,
  formatElapsed,
  formatClockTime,
  formatDateTime,
  tableNumberFromId,
  deriveTableStatus,
  getSeatingOrders,
  countOpenOrders,
  isStaleReservation,
  verifyOrderTotals,
  calculateSeatingBill,
  revenueForDay,
  completedTodayCount,
  buildCsv,
  createEl,
  clearEl,
  sanitizeText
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
  beginClearTable,
  finishClearTable,
  acknowledgeWaiter,
  getServerNow
} from "./sync.js";

// The single next kitchen step for each unfinished order status.
const NEXT_STATUS = { pending: "preparing", preparing: "ready", ready: "served" };
// The label on the one large next-step button for each status.
const NEXT_STATUS_LABELS = { pending: "Start Preparing", preparing: "Mark Ready", ready: "Mark Served" };
// The three kitchen columns: board tab key, order status shown there, body element key
// and tab button element key inside the dom cache.
const BOARD_COLUMNS = [
  { key: "new", status: "pending", bodyKey: "boardNew", tabKey: "boardTabNew" },
  { key: "preparing", status: "preparing", bodyKey: "boardPreparing", tabKey: "boardTabPreparing" },
  { key: "ready", status: "ready", bodyKey: "boardReady", tabKey: "boardTabReady" }
];
// Human words for the sync connection states reported by sync.js.
const SYNC_BADGE_TEXT = {
  live: "Live",
  reconnecting: "Reconnecting",
  local: "Local (this browser only)",
  error: "Error"
};
// Orders in these statuses still need work from the kitchen or the counter.
const OPEN_STATUSES = ["pending", "preparing", "ready"];
// CSV header row, exactly as frozen in the contract.
const CSV_HEADER = ["Order ID", "Date", "Table", "Status", "Items", "Kitchen Note", "Subtotal", "Tax", "Total", "Verified Total", "Price Check"];
// The three ticket timer colour classes; exactly one is on a timer at any time.
const TIMER_CLASSES = ["timer-ok", "timer-warn", "timer-critical"];

// All live state for this counter page. Nothing here is persisted by counter.js.
const state = {
  mode: null,
  connection: "",
  connectionSeen: false,
  tables: {},
  orders: Object.create(null),
  ordersInitialized: false,
  tablesInitialized: false,
  subscribed: false,
  unsubscribers: [],
  sessionToken: 0,
  loggingIn: false,
  loggingOut: false,
  soundEnabled: false,
  seenOrderKeys: new Set(),
  seenWaiterKeys: new Set(),
  inFlightOrders: new Set(),
  inFlightWaiters: new Set(),
  activeBoard: "new",
  historyQuery: "",
  ordersDialogTableId: null,
  clearTarget: null,
  clearing: false,
  cancelTarget: null,
  canceling: false,
  dialogOpeners: new Map()
};

// Cached element references; filled once by cacheDom() after the page has loaded.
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

// Looks up every element counter.js needs and stores the references in dom.
function cacheDom() {
  const ids = [
    "sync-error", "sync-error-title", "sync-error-text", "btn-retry-connect",
    "view-login", "login-title", "login-form", "login-email-field", "login-email-label", "login-email",
    "login-password-field", "login-password-label", "login-password", "btn-login", "login-error", "login-hint", "login-brand",
    "view-counter", "counter-topbar", "brand-name", "clock", "sync-badge", "btn-sound-toggle", "btn-nfc", "btn-logout", "live-region",
    "kpi-free", "kpi-occupied", "kpi-open-orders", "kpi-completed", "kpi-revenue",
    "tables-heading", "tables-grid", "kitchen-heading", "kitchen-tabs", "tab-new", "tab-preparing", "tab-ready", "kitchen-board",
    "board-new", "board-preparing", "board-ready",
    "history-search", "btn-export-csv", "history-list", "history-empty", "syncing-note",
    "orders-dialog", "orders-dialog-title", "orders-dialog-list", "orders-dialog-empty", "orders-dialog-close",
    "clear-dialog", "clear-dialog-title", "clear-orders-list", "clear-none-text", "clear-cancel-radio", "clear-served-radio",
    "clear-dialog-error", "btn-clear-confirm", "btn-clear-dismiss",
    "cancel-order-dialog", "cancel-order-title", "cancel-order-text", "btn-cancel-confirm", "btn-cancel-dismiss",
    "nfc-dialog", "nfc-dialog-title", "nfc-list", "btn-copy-all-nfc", "btn-open-test-customer", "nfc-tips", "nfc-dialog-close", "nfc-message"
  ];
  for (const id of ids) {
    const key = id.replace(/-([a-z])/g, function upper(match, letter) { return letter.toUpperCase(); });
    dom[key] = byId(id);
  }
  dom.emailInput = dom.loginEmail;
  dom.passwordInput = dom.loginPassword;
  dom.boardNew = byId("board-new");
  dom.boardPreparing = byId("board-preparing");
  dom.boardReady = byId("board-ready");
  dom.boardTabNew = byId("tab-new");
  dom.boardTabPreparing = byId("tab-preparing");
  dom.boardTabReady = byId("tab-ready");
}

// Puts a short message into the polite live region so screen readers announce it.
function announce(message) {
  const text = sanitizeText(message);
  if (text === "" || !dom.liveRegion) return;
  if (dom.liveRegion.textContent === text) {
    dom.liveRegion.textContent = "";
    window.setTimeout(function repeatAnnouncement() { dom.liveRegion.textContent = text; }, 40);
    return;
  }
  dom.liveRegion.textContent = text;
}

// Picks the most helpful text from a failed sync result, or a fallback sentence.
function failureMessage(result, fallback) {
  if (result && typeof result.message === "string" && sanitizeText(result.message) !== "") return sanitizeText(result.message);
  return fallback;
}

// Reports whether the counter view is currently visible to staff.
function isCounterVisible() {
  return dom.viewCounter !== undefined && dom.viewCounter.hidden === false;
}

// Returns the whole table number for a table id, or a question mark for bad data.
function tableNumber(tableId) {
  const number = tableNumberFromId(tableId);
  return number === null ? "?" : number;
}

// ---------------------------------------------------------------------------
// Dialogs: open, close and return keyboard focus
// ---------------------------------------------------------------------------

// Opens a native modal dialog and remembers which control opened it.
function openDialog(dialog, opener) {
  state.dialogOpeners.set(dialog, opener || document.activeElement);
  if (!dialog.open) {
    try {
      dialog.showModal();
    } catch (error) {
      dialog.setAttribute("open", "");
    }
  }
}

// Closes a native dialog when it is open; its close handler returns focus.
function closeDialog(dialog) {
  if (dialog && dialog.open) dialog.close();
}

// Returns focus to the opener after a dialog closes, or to a nearby heading if that
// opener was re-rendered away (for example a Clear Table button that became hidden).
function restoreDialogFocus(dialog, fallbackId) {
  if (!isCounterVisible()) return;
  const opener = state.dialogOpeners.get(dialog);
  state.dialogOpeners.delete(dialog);
  if (opener && typeof opener.focus === "function" && document.contains(opener) && !opener.hidden) {
    opener.focus();
    return;
  }
  const fallback = byId(fallbackId);
  if (fallback) {
    if (!fallback.hasAttribute("tabindex")) fallback.setAttribute("tabindex", "-1");
    fallback.focus();
  }
}

// ---------------------------------------------------------------------------
// Sound: a two-tone Web Audio chime, only after the staff switch it on
// ---------------------------------------------------------------------------

// Turns the sound toggle's look, pressed state and label to match state.soundEnabled.
function updateSoundButton() {
  if (!dom.btnSoundToggle) return;
  const on = state.soundEnabled;
  dom.btnSoundToggle.setAttribute("aria-pressed", on ? "true" : "false");
  dom.btnSoundToggle.textContent = on ? "Sound: On" : "Sound: Off";
  dom.btnSoundToggle.classList.toggle("is-pressed", on);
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
    // Audio blocked or unavailable: stay silent and keep the counter usable.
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
  announce(next ? "Sound alerts on. You will hear a chime for each new order or waiter call." : "Sound alerts off.");
}

// ---------------------------------------------------------------------------
// Snapshot helpers
// ---------------------------------------------------------------------------

// Builds the twelve default free table records used before any snapshot arrives.
function createDefaultTables() {
  const tables = {};
  for (let number = 1; number <= CONFIG.TOTAL_TABLES; number += 1) {
    const tableId = "t" + number;
    tables[tableId] = { tableId: tableId, status: "free", sessionId: null, seatingId: null, reservedAt: null, lastActivityAt: null, waiter: null };
  }
  return tables;
}

// Copies the sync tables map into exactly twelve normalized records, one per table id.
function normalizeTables(rawTables) {
  const tables = createDefaultTables();
  if (!rawTables || typeof rawTables !== "object") return tables;
  for (const tableId of Object.keys(tables)) {
    const row = rawTables[tableId];
    if (row && typeof row === "object") {
      tables[tableId] = Object.assign({}, tables[tableId], row, { tableId: tableId });
    }
  }
  return tables;
}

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

// Returns the active waiter call of a reserved table, or null when there is none.
// An acknowledged call is finished; a clearing or free table cannot be acknowledged.
function getActiveWaiter(table) {
  if (!table || table.status !== "reserved") return null;
  const waiter = table.waiter;
  if (!waiter || typeof waiter !== "object") return null;
  if (waiter.acknowledgedAt === null || waiter.acknowledgedAt === undefined) return waiter;
  return null;
}

// The stable identity of one waiter call: table plus the time it was requested.
function waiterKey(tableId, waiter) {
  return tableId + ":" + String(waiter.requestedAt);
}

// Returns the readable name of a waiter request type, with a safe fallback.
function waiterTypeLabel(type) {
  for (const entry of WAITER_TYPES) {
    if (entry.id === type) return entry.label;
  }
  return "Assistance requested";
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

// ---------------------------------------------------------------------------
// Subscriptions: every snapshot callback is handled here
// ---------------------------------------------------------------------------

// Starts the three sync watchers exactly once while staff are signed in.
function subscribeToData() {
  if (state.subscribed) return;
  state.subscribed = true;
  const token = state.sessionToken;
  const watchers = [
    [watchTables, onTablesSnapshot],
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

// Handles a tables snapshot. Active waiter calls are remembered so the first load,
// a reconnect or an existing call never chimes, while a new call chimes once.
function onTablesSnapshot(rawTables, info) {
  const firstEmission = !state.tablesInitialized || Boolean(info && info.initial === true);
  const tables = normalizeTables(rawTables);
  state.tables = tables;
  if (!isCounterVisible()) return;
  if (firstEmission) {
    state.tablesInitialized = true;
    for (const tableId of Object.keys(tables)) {
      const waiter = getActiveWaiter(tables[tableId]);
      if (waiter) state.seenWaiterKeys.add(waiterKey(tableId, waiter));
    }
  } else {
    const newCalls = [];
    for (const tableId of Object.keys(tables)) {
      const waiter = getActiveWaiter(tables[tableId]);
      if (!waiter) continue;
      const key = waiterKey(tableId, waiter);
      if (!state.seenWaiterKeys.has(key)) {
        state.seenWaiterKeys.add(key);
        newCalls.push({ tableId: tableId, waiter: waiter });
      }
    }
    for (const call of newCalls) {
      playChime();
      announce("Waiter call from Table " + tableNumber(call.tableId) + ": " + waiterTypeLabel(call.waiter.type) + ".");
    }
  }
  renderAll();
}

// Handles an orders snapshot. Orders present on the first emission or marked initial
// are only remembered. Any other new order key chimes once and is announced.
function onOrdersSnapshot(rawOrders, info) {
  const firstEmission = !state.ordersInitialized || Boolean(info && info.initial === true);
  const orders = normalizeOrders(rawOrders);
  state.orders = orders;
  if (!isCounterVisible()) return;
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
      announce("New order received: " + String(order.orderId || "order") + " for Table " + tableNumber(order.tableId) + ".");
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
  if (!isCounterVisible()) return;
  const isUpdate = Boolean(info && info.initial === false) || state.connectionSeen;
  state.connectionSeen = true;
  if (!isUpdate || previous === state.connection) return;
  if (state.connection === "live") announce("Connection restored. Live updates are running.");
  else if (state.connection === "reconnecting") announce("Connection lost. Reconnecting…");
  else if (state.connection === "error") announce("Connection error. Live updates may be unavailable until the page is reloaded.");
}

// Writes the sync badge text and colour state, and shows the local-mode note locally.
function updateConnectionUI() {
  if (!dom.syncBadge) return;
  let status = state.connection;
  if (status === "") status = state.mode === "local" ? "local" : "reconnecting";
  if (!SYNC_BADGE_TEXT[status]) status = "reconnecting";
  dom.syncBadge.dataset.sync = status;
  dom.syncBadge.textContent = SYNC_BADGE_TEXT[status];
  dom.syncingNote.hidden = state.mode !== "local";
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

// Rebuilds every live section from the current snapshots and server time.
function renderAll() {
  if (!isCounterVisible()) return;
  const now = getServerNow();
  renderClock(now);
  renderKpis(now);
  renderTables(now);
  renderKitchen(now);
  renderHistory();
  if (dom.ordersDialog.open) renderOrdersDialog();
  if (dom.clearDialog.open && state.clearTarget) fillClearList();
}

// Puts the server clock time into the top-bar clock.
function renderClock(now) {
  dom.clock.textContent = formatClockTime(now);
}

// Fills the five KPI values: table counts, open orders, completed today and revenue.
function renderKpis(now) {
  let freeCount = 0;
  for (const tableId of Object.keys(state.tables)) {
    if (deriveTableStatus(state.tables[tableId], state.orders) === "free") freeCount += 1;
  }
  const occupiedCount = Math.max(0, CONFIG.TOTAL_TABLES - freeCount);
  let openCount = 0;
  for (const key of Object.keys(state.orders)) {
    if (OPEN_STATUSES.indexOf(state.orders[key].status) !== -1) openCount += 1;
  }
  dom.kpiFree.textContent = String(freeCount);
  dom.kpiOccupied.textContent = String(occupiedCount);
  dom.kpiOpenOrders.textContent = String(openCount);
  dom.kpiCompleted.textContent = String(completedTodayCount(state.orders, now));
  dom.kpiRevenue.textContent = formatMoney(revenueForDay(state.orders, now));
}

// Builds one table card with derived status, dwell, open count, verified bill,
// stale flag, active waiter alert and the View Orders / Clear Table buttons.
function buildTableCard(tableId, now) {
  const table = state.tables[tableId];
  const number = tableNumber(tableId);
  const derived = deriveTableStatus(table, state.orders);
  const statusLabel = TABLE_STATUS_LABELS[derived] || derived;
  const storedStatus = table.status;
  const reservedAt = table.reservedAt === null || table.reservedAt === undefined ? NaN : Number(table.reservedAt);
  let dwellText = "—";
  if (derived !== "free" && Number.isFinite(reservedAt)) dwellText = formatElapsed(now - reservedAt);
  const openCount = countOpenOrders(state.orders, tableId, table.seatingId);
  const bill = calculateSeatingBill(state.orders, tableId, table.seatingId);
  const stale = isStaleReservation(table, state.orders, now);
  const waiter = getActiveWaiter(table);
  const canClear = storedStatus === "reserved" || storedStatus === "clearing";

  const card = createEl("article", {
    className: "table-card glass-panel",
    attrs: {
      "data-table-id": tableId,
      "data-status": derived,
      "data-stored-status": storedStatus,
      "aria-label": "Table " + number + ": " + statusLabel
    }
  });

  const badge = createEl("span", {
    className: "badge badge-status",
    text: statusLabel,
    attrs: { "data-status": derived }
  });
  const head = createEl("div", {
    className: "table-card-head",
    children: [createEl("h3", { className: "table-card-title", text: "Table " + number }), badge]
  });

  const meta = createEl("div", { className: "table-card-meta" });
  meta.appendChild(createEl("span", {
    className: "table-dwell",
    text: dwellText,
    attrs: { title: "Time since this table was reserved", "aria-label": "Time at table: " + dwellText }
  }));
  meta.appendChild(createEl("span", {
    className: "table-open-count",
    text: openCount + (openCount === 1 ? " open order" : " open orders"),
    attrs: { title: "Open orders for this seating", "aria-label": "Open orders: " + openCount }
  }));
  meta.appendChild(createEl("span", {
    className: "table-bill",
    text: formatMoney(bill),
    attrs: { title: "Bill so far for this seating, verified from the menu and excluding cancelled orders", "aria-label": "Verified bill: " + formatMoney(bill) }
  }));

  const body = createEl("div", { className: "table-card-body", children: [meta] });

  const staleFlag = createEl("p", {
    className: "stale-flag",
    text: "Stale reservation — no order yet",
    attrs: { hidden: stale ? null : "" }
  });

  if (waiter) {
    const requestedAt = Number(waiter.requestedAt);
    const waiterElapsed = Number.isFinite(requestedAt) && waiter.requestedAt !== null ? now - requestedAt : 0;
    const ackBusy = state.inFlightWaiters.has(tableId);
    const ackButton = createEl("button", {
      className: "btn btn-primary",
      text: ackBusy ? "Acknowledging…" : "Acknowledge",
      attrs: { type: "button", "data-action": "ack-waiter", "data-table-id": tableId, disabled: ackBusy ? "" : null }
    });
    ackButton.addEventListener("click", function acknowledgeClick() { onAcknowledgeWaiter(tableId, ackButton); });
    const waiterEl = createEl("div", {
      className: "waiter-call",
      attrs: { "data-requested-at": waiter.requestedAt, "data-waiter-type": waiter.type, role: "group", "aria-label": "Waiter call from Table " + number },
      children: [
        createEl("span", { className: "waiter-type", text: waiterTypeLabel(waiter.type) }),
        createEl("span", { className: "waiter-when", text: formatElapsed(waiterElapsed), attrs: { "aria-label": "Waiting for " + formatElapsed(waiterElapsed) } }),
        ackButton
      ]
    });
    body.appendChild(waiterEl);
  }

  const viewButton = createEl("button", {
    className: "btn btn-ghost",
    text: "View Orders",
    attrs: { type: "button", "data-action": "view-orders", "data-table-id": tableId }
  });
  viewButton.addEventListener("click", function viewOrdersClick() { openOrdersDialog(tableId, viewButton); });

  // A stored clearing table shows "Resume Clearing" so staff can finish a clear that was interrupted.
  const clearButton = createEl("button", {
    className: "btn btn-danger",
    text: storedStatus === "clearing" ? "Resume Clearing" : "Clear Table",
    attrs: { type: "button", "data-action": "clear-table", "data-table-id": tableId, hidden: canClear ? null : "" }
  });
  clearButton.addEventListener("click", function clearTableClick() { openClearDialog(tableId, clearButton); });

  const actions = createEl("div", { className: "table-card-actions row", children: [viewButton, clearButton] });

  card.appendChild(head);
  card.appendChild(body);
  card.appendChild(staleFlag);
  card.appendChild(actions);
  return card;
}

// Rebuilds the twelve table cards in table-number order inside one fragment.
function renderTables(now) {
  clearEl(dom.tablesGrid);
  const fragment = document.createDocumentFragment();
  for (let number = 1; number <= CONFIG.TOTAL_TABLES; number += 1) {
    const tableId = "t" + number;
    if (!state.tables[tableId]) state.tables[tableId] = normalizeTables({})[tableId];
    fragment.appendChild(buildTableCard(tableId, now));
  }
  dom.tablesGrid.appendChild(fragment);
}

// Builds one kitchen ticket: head, timer, lines, kitchen note, verified total,
// mismatch flag, next-step button and (pending only) the Cancel button.
function buildTicket(key, order, now) {
  const orderId = String(order.orderId || key);
  const number = tableNumber(order.tableId);
  const createdAt = Number(order.createdAt);
  const elapsed = Number.isFinite(createdAt) ? now - createdAt : 0;
  const busy = state.inFlightOrders.has(key);
  const verified = verifyOrderTotals(order);

  const ticket = createEl("article", {
    className: "ticket glass-panel",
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
      createEl("span", { className: "ticket-table", text: "Table " + number }),
      createEl("span", {
        className: "ticket-timer " + timerClassFor(elapsed),
        text: formatElapsed(elapsed),
        attrs: { title: "Time since this order was placed", "aria-label": "Waiting for " + formatElapsed(elapsed) }
      })
    ]
  });

  const lines = createEl("div", { className: "ticket-lines" });
  const items = Array.isArray(order.items) ? order.items : [];
  if (items.length === 0) {
    lines.appendChild(createEl("p", { className: "ticket-empty muted", text: "No item lines were saved for this order." }));
  }
  for (const rawLine of items) {
    const line = rawLine && typeof rawLine === "object" ? rawLine : {};
    const quantity = line.qty === null || line.qty === undefined ? "?" : String(line.qty);
    const name = sanitizeText(line.name) || sanitizeText(line.itemId) || "Unnamed item";
    const lineEl = createEl("div", { className: "ticket-line" });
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

  const flagText = "Price mismatch — stored " + formatMoney(verified.stored.total) + ", verified " + formatMoney(verified.verified.total) + ". Using verified total.";
  const flag = createEl("p", {
    className: "ticket-flag",
    text: verified.ok ? "" : flagText,
    attrs: {
      hidden: verified.ok ? "" : null,
      role: verified.ok ? null : "note",
      title: verified.ok ? null : verified.issues.join("; ")
    }
  });

  const foot = createEl("div", {
    className: "ticket-foot",
    children: [
      createEl("span", { className: "ticket-total", text: formatMoney(verified.verified.total), attrs: { title: "Verified total, recomputed from the menu", "aria-label": "Verified total: " + formatMoney(verified.verified.total) } }),
      flag
    ]
  });

  const actions = createEl("div", { className: "ticket-actions" });
  const nextStatus = NEXT_STATUS[order.status];
  if (nextStatus) {
    const nextButton = createEl("button", {
      className: "btn btn-primary btn-block",
      text: NEXT_STATUS_LABELS[order.status],
      attrs: { type: "button", "data-action": "next-status", "data-next-status": nextStatus, "data-order-key": key, disabled: busy ? "" : null }
    });
    nextButton.addEventListener("click", function nextStatusClick() { onNextStep(key, nextStatus); });
    actions.appendChild(nextButton);
  }
  if (order.status === "pending") {
    const cancelButton = createEl("button", {
      className: "btn btn-danger",
      text: "Cancel",
      attrs: { type: "button", "data-action": "cancel-order", "data-order-key": key, disabled: busy ? "" : null }
    });
    cancelButton.addEventListener("click", function cancelOrderClick() { openCancelDialog(key, cancelButton); });
    actions.appendChild(cancelButton);
  }

  ticket.appendChild(head);
  ticket.appendChild(lines);
  if (kitchenNote !== "") {
    ticket.appendChild(createEl("div", { className: "ticket-kitchen-note", text: "Kitchen note: " + kitchenNote }));
  }
  ticket.appendChild(foot);
  ticket.appendChild(actions);
  return ticket;
}

// Fills the three kitchen columns with their status's orders, oldest first.
function renderKitchen(now) {
  for (const column of BOARD_COLUMNS) {
    const body = dom[column.bodyKey];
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

    const section = body.closest(".kitchen-column");
    if (section) {
      const countEl = section.querySelector(".column-count");
      if (countEl) countEl.textContent = String(items.length);
      const emptyEl = section.querySelector(".column-empty");
      if (emptyEl) emptyEl.hidden = items.length > 0;
    }
  }
  dom.kitchenBoard.dataset.activeBoard = state.activeBoard;
}

// ---------------------------------------------------------------------------
// Live timers: one interval updates text and classes in place, never rebuilding
// ---------------------------------------------------------------------------

// Updates the clock, KPIs, table dwell timers, waiter waits, stale flags and ticket timers.
function onTick() {
  let now = 0;
  try {
    now = getServerNow();
  } catch (error) {
    return;
  }
  renderClock(now);
  if (!isCounterVisible()) return;
  renderKpis(now);
  updateLiveTimers(now);
}

// Refreshes the moving numbers of existing cards and tickets without replacing nodes.
function updateLiveTimers(now) {
  const cards = dom.tablesGrid.querySelectorAll(".table-card");
  for (const card of cards) {
    const tableId = card.getAttribute("data-table-id");
    const table = state.tables[tableId];
    if (!table) continue;
    const derived = deriveTableStatus(table, state.orders);
    const dwellEl = card.querySelector(".table-dwell");
    const reservedAt = table.reservedAt === null || table.reservedAt === undefined ? NaN : Number(table.reservedAt);
    if (dwellEl) {
      let dwellText = "—";
      if (derived !== "free" && Number.isFinite(reservedAt)) dwellText = formatElapsed(now - reservedAt);
      if (dwellEl.textContent !== dwellText) dwellEl.textContent = dwellText;
    }
    const staleEl = card.querySelector(".stale-flag");
    if (staleEl) staleEl.hidden = !isStaleReservation(table, state.orders, now);
    const waiterWhen = card.querySelector(".waiter-when");
    if (waiterWhen) {
      const waiterEl = waiterWhen.closest(".waiter-call");
      const rawRequestedAt = waiterEl ? waiterEl.getAttribute("data-requested-at") : null;
      const requestedAt = rawRequestedAt === null || rawRequestedAt === "" ? NaN : Number(rawRequestedAt);
      const waitText = Number.isFinite(requestedAt) ? formatElapsed(now - requestedAt) : "0:00";
      if (waiterWhen.textContent !== waitText) waiterWhen.textContent = waitText;
    }
  }
  const tickets = dom.kitchenBoard.querySelectorAll(".ticket");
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

// ---------------------------------------------------------------------------
// History search, rendering and CSV export
// ---------------------------------------------------------------------------

// Returns the instant used to sort and label an archived order: when it was served
// or cancelled, falling back to its last update then creation time.
function archivedTimestamp(order) {
  const candidates = [order.servedAt, order.cancelledAt, order.updatedAt, order.createdAt];
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue;
    const value = Number(candidate);
    if (Number.isFinite(value)) return value;
  }
  return 0;
}

// Tells whether one served/cancelled order matches the current history search text.
function historyMatches(order, query) {
  const parts = [];
  parts.push(order.orderId);
  parts.push("Table " + tableNumber(order.tableId));
  parts.push(ORDER_STATUS_LABELS[order.status] || order.status);
  parts.push(order.status);
  // "canceled" with one L is accepted as a spelling of the cancelled status.
  if (order.status === "cancelled") parts.push("canceled");
  parts.push(order.kitchenNote);
  const items = Array.isArray(order.items) ? order.items : [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    parts.push(item.name);
    parts.push(item.itemId);
    parts.push(item.note);
    if (Array.isArray(item.modifiers)) {
      for (const modifier of item.modifiers) {
        if (modifier && typeof modifier === "object") parts.push(modifier.choice);
      }
    }
  }
  const haystack = parts.map(function toText(value) { return sanitizeText(value); }).join("\n").toLowerCase();
  return haystack.indexOf(query) !== -1;
}

// Returns all served/cancelled orders newest first and the subset matching the search.
function getHistoryOrders() {
  const all = [];
  for (const key of Object.keys(state.orders)) {
    const order = state.orders[key];
    if (order && (order.status === "served" || order.status === "cancelled")) {
      all.push({ key: key, order: order, timestamp: archivedTimestamp(order) });
    }
  }
  all.sort(function newestFirst(a, b) {
    if (b.timestamp !== a.timestamp) return b.timestamp - a.timestamp;
    const idCompare = String(b.order.orderId || "").localeCompare(String(a.order.orderId || ""));
    if (idCompare !== 0) return idCompare;
    return b.key.localeCompare(a.key);
  });
  const query = sanitizeText(state.historyQuery).toLowerCase();
  let visible = all;
  if (query !== "") {
    visible = all.filter(function keepMatching(entry) { return historyMatches(entry.order, query); });
  }
  return { all: all, visible: visible };
}

// Describes an order's items as one line: quantity, name, modifiers and any line note.
function describeOrderLines(items) {
  if (!Array.isArray(items)) return "";
  const parts = [];
  for (const rawLine of items) {
    if (!rawLine || typeof rawLine !== "object") continue;
    const quantity = rawLine.qty === null || rawLine.qty === undefined ? "?" : String(rawLine.qty);
    const name = sanitizeText(rawLine.name) || sanitizeText(rawLine.itemId) || "Unnamed item";
    let text = quantity + "× " + name;
    const modifiers = Array.isArray(rawLine.modifiers) ? rawLine.modifiers : [];
    const choices = [];
    for (const modifier of modifiers) {
      if (!modifier || typeof modifier !== "object") continue;
      const choice = sanitizeText(modifier.choice);
      if (choice !== "") choices.push(choice);
    }
    if (choices.length > 0) text += " (" + choices.join(", ") + ")";
    const note = sanitizeText(rawLine.note);
    if (note !== "") text += " — " + note;
    parts.push(text);
  }
  return parts.join("; ");
}

// Builds one history row: order id and status badge, then a meta line with table,
// date, verified total and price-check state, then an items summary.
function buildHistoryRow(entry) {
  const order = entry.order;
  const verified = verifyOrderTotals(order);
  const number = tableNumber(order.tableId);
  const dateText = entry.timestamp > 0 ? formatDateTime(entry.timestamp) : "Time not recorded";
  let metaText = "Table " + number + " Â· " + dateText + " Â· " + formatMoney(verified.verified.total);
  metaText += verified.ok ? " Â· Verified" : " Â· Price mismatch — stored " + formatMoney(verified.stored.total) + ", using verified total";
  const summary = describeOrderLines(order.items);
  const statusLabel = ORDER_STATUS_LABELS[order.status] || order.status;
  const row = createEl("article", {
    className: "history-row glass-panel",
    attrs: { "data-order-key": entry.key, "data-order-id": String(order.orderId || ""), "data-status": order.status }
  });
  const head = createEl("div", {
    className: "history-row-head",
    children: [
      createEl("span", { className: "history-id", text: String(order.orderId || entry.key) }),
      createEl("span", { className: "badge badge-status", text: statusLabel, attrs: { "data-status": order.status } })
    ]
  });
  row.appendChild(head);
  row.appendChild(createEl("p", { className: "history-row-meta", text: metaText }));
  if (summary !== "") row.appendChild(createEl("p", { className: "history-row-lines muted", text: summary }));
  return row;
}

// Renders the filtered history rows and the matching empty-state message.
function renderHistory() {
  const history = getHistoryOrders();
  clearEl(dom.historyList);
  const fragment = document.createDocumentFragment();
  for (const entry of history.visible) fragment.appendChild(buildHistoryRow(entry));
  dom.historyList.appendChild(fragment);
  if (history.visible.length > 0) {
    dom.historyEmpty.hidden = true;
    dom.historyEmpty.textContent = "";
  } else {
    dom.historyEmpty.hidden = false;
    dom.historyEmpty.textContent = history.all.length === 0 ? "No completed orders yet." : "No orders match your search.";
  }
}

// Handles typing in the history search box: filters the rows and the CSV export.
function onHistorySearchInput() {
  state.historyQuery = dom.historySearch.value;
  if (isCounterVisible()) renderHistory();
}

// Exports the currently shown served/cancelled orders as a quoted, formula-safe CSV file.
function onExportCsv() {
  const history = getHistoryOrders();
  const rows = [CSV_HEADER];
  for (const entry of history.visible) {
    const order = entry.order;
    const verified = verifyOrderTotals(order);
    const dateText = entry.timestamp > 0 ? formatDateTime(entry.timestamp) : "";
    rows.push([
      String(order.orderId || entry.key),
      dateText,
      "Table " + tableNumber(order.tableId),
      ORDER_STATUS_LABELS[order.status] || order.status,
      describeOrderLines(order.items),
      sanitizeText(order.kitchenNote),
      order.subtotal,
      order.taxAmount,
      order.total,
      verified.verified.total,
      verified.ok ? "OK" : "MISMATCH"
    ]);
  }
  try {
    const csv = buildCsv(rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = createEl("a", { attrs: { href: url, download: "tabletap-history.csv" } });
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(function releaseExportUrl() { URL.revokeObjectURL(url); }, 1000);
    const count = history.visible.length;
    announce("Exported " + count + (count === 1 ? " order" : " orders") + " to tabletap-history.csv.");
  } catch (error) {
    announce("CSV export could not be created in this browser.");
  }
}

// ---------------------------------------------------------------------------
// Orders dialog: View Orders for one table's current seating
// ---------------------------------------------------------------------------

// Opens the View Orders dialog for a table and remembers which table to list.
function openOrdersDialog(tableId, opener) {
  state.ordersDialogTableId = tableId;
  renderOrdersDialog();
  openDialog(dom.ordersDialog, opener);
}

// Fills the View Orders dialog with every order of the table's current seating.
function renderOrdersDialog() {
  const tableId = state.ordersDialogTableId;
  if (!tableId) return;
  const table = state.tables[tableId];
  const seatingId = table && table.seatingId ? table.seatingId : "";
  const orders = seatingId === "" ? [] : getSeatingOrders(state.orders, tableId, seatingId);
  dom.ordersDialogTitle.textContent = "Table " + tableNumber(tableId) + " — orders";
  clearEl(dom.ordersDialogList);
  const fragment = document.createDocumentFragment();
  for (const order of orders) {
    const verified = verifyOrderTotals(order);
    const key = String(order.orderKey || "");
    const row = createEl("div", { className: "clear-order-row", attrs: { "data-order-key": key } });
    row.appendChild(createEl("span", { className: "clear-order-id", text: String(order.orderId || key) }));
    row.appendChild(createEl("span", {
      className: "badge badge-status",
      text: ORDER_STATUS_LABELS[order.status] || order.status,
      attrs: { "data-status": order.status }
    }));
    row.appendChild(createEl("span", { className: "order-amount", text: formatMoney(verified.verified.total) }));
    fragment.appendChild(row);
  }
  dom.ordersDialogList.appendChild(fragment);
  dom.ordersDialogEmpty.hidden = orders.length > 0;
}

// Resets the View Orders dialog state after it closes.
function onOrdersDialogClosed() {
  state.ordersDialogTableId = null;
  restoreDialogFocus(dom.ordersDialog, "tables-heading");
}

// ---------------------------------------------------------------------------
// Clear Table dialog: begin clearing, then finish with cancel or served
// ---------------------------------------------------------------------------

// Opens the Clear Table dialog for a reserved or clearing table and resets its controls.
function openClearDialog(tableId, opener) {
  const table = state.tables[tableId];
  if (!table || !table.seatingId || (table.status !== "reserved" && table.status !== "clearing")) {
    announce("This table is not reserved right now.");
    return;
  }
  const number = tableNumber(tableId);
  // Resume mode: the table is already clearing, so begin is idempotent and finish does the work.
  state.clearTarget = { tableId: tableId, seatingId: table.seatingId, tableNumber: number, resume: table.status === "clearing" };
  dom.clearDialogTitle.textContent = "Clear Table " + number;
  dom.clearDialogError.textContent = "";
  dom.clearCancelRadio.checked = true;
  dom.clearServedRadio.checked = false;
  dom.btnClearConfirm.textContent = "Clear Table";
  setClearBusy(false);
  fillClearList();
  openDialog(dom.clearDialog, opener);
}

// Lists the unfinished orders of the seating being cleared and toggles the none note.
function fillClearList() {
  const target = state.clearTarget;
  if (!target) return;
  const seatingOrders = getSeatingOrders(state.orders, target.tableId, target.seatingId);
  const unfinished = seatingOrders.filter(function isUnfinished(order) {
    return order && (order.status === "pending" || order.status === "preparing" || order.status === "ready");
  });
  clearEl(dom.clearOrdersList);
  const fragment = document.createDocumentFragment();
  for (const order of unfinished) {
    const verified = verifyOrderTotals(order);
    const row = createEl("div", { className: "clear-order-row", attrs: { "data-order-key": String(order.orderKey || "") } });
    row.appendChild(createEl("span", { className: "clear-order-id", text: String(order.orderId || order.orderKey || "") }));
    row.appendChild(createEl("span", {
      className: "badge badge-status",
      text: ORDER_STATUS_LABELS[order.status] || order.status,
      attrs: { "data-status": order.status }
    }));
    row.appendChild(createEl("span", { className: "order-amount", text: formatMoney(verified.verified.total) }));
    fragment.appendChild(row);
  }
  dom.clearOrdersList.appendChild(fragment);
  dom.clearNoneText.hidden = unfinished.length > 0;
}

// Enables or disables the Clear dialog's buttons and radios while a write is running.
function setClearBusy(busy) {
  dom.btnClearConfirm.disabled = busy;
  dom.btnClearDismiss.disabled = busy;
  dom.clearCancelRadio.disabled = busy;
  dom.clearServedRadio.disabled = busy;
}

// Handles the Clear Table confirm click: begin clearing, then finish in two steps.
// Only one clear write runs at a time; the dialog stays open while it is in flight.
async function onClearConfirm() {
  if (state.clearing || !state.clearTarget) return;
  const target = state.clearTarget;
  const token = state.sessionToken;
  const action = dom.clearServedRadio.checked ? "served" : "cancel";
  state.clearing = true;
  setClearBusy(true);
  dom.btnClearConfirm.textContent = "Clearing…";
  dom.clearDialogError.textContent = "";
  let result = null;
  try {
    const beginResult = await beginClearTable(target.tableId, target.seatingId);
    if (beginResult && beginResult.success) {
      const finishResult = await finishClearTable(target.tableId, target.seatingId, action);
      result = finishResult || { success: false };
    } else {
      result = beginResult || { success: false };
    }
  } catch (error) {
    result = { success: false, message: "Could not clear Table " + target.tableNumber + ". Please try again." };
  }
  state.clearing = false;
  if (token !== state.sessionToken) return;
  dom.btnClearConfirm.textContent = "Clear Table";
  setClearBusy(false);
  if (result && result.success) {
    state.clearTarget = null;
    closeDialog(dom.clearDialog);
    announce("Table " + target.tableNumber + " cleared." + (action === "cancel" ? " Unfinished orders were cancelled." : " Unfinished orders were marked as served."));
  } else {
    const message = failureMessage(result, "Could not clear Table " + target.tableNumber + ". Please try again.");
    dom.clearDialogError.textContent = message;
    if (result && result.code === "SEATING_CLOSED") {
      announce(message + " — the table list has been refreshed.");
      state.clearTarget = null;
      closeDialog(dom.clearDialog);
    } else {
      announce(message);
    }
  }
  if (isCounterVisible()) renderAll();
}

// Resets the Clear dialog state after it closes (including Escape).
function onClearDialogClosed() {
  state.clearTarget = null;
  state.clearing = false;
  dom.btnClearConfirm.textContent = "Clear Table";
  setClearBusy(false);
  restoreDialogFocus(dom.clearDialog, "tables-heading");
}

// ---------------------------------------------------------------------------
// Cancel order dialog
// ---------------------------------------------------------------------------

// Opens the cancel confirmation dialog for a pending order.
function openCancelDialog(orderKey, opener) {
  const order = state.orders[orderKey];
  if (!order || order.status !== "pending") {
    announce("Only pending orders can be cancelled.");
    if (isCounterVisible()) renderAll();
    return;
  }
  const orderId = String(order.orderId || orderKey);
  const number = tableNumber(order.tableId);
  state.cancelTarget = { orderKey: orderKey, orderId: orderId, tableNumber: number };
  dom.cancelOrderTitle.textContent = "Cancel order?";
  dom.cancelOrderText.textContent = "Cancel order " + orderId + " for Table " + number + "? The guest will see it as Cancelled.";
  dom.btnCancelConfirm.textContent = "Cancel Order";
  setCancelBusy(false);
  openDialog(dom.cancelOrderDialog, opener);
}

// Enables or disables the cancel dialog's buttons while the cancellation is running.
function setCancelBusy(busy) {
  dom.btnCancelConfirm.disabled = busy;
  dom.btnCancelDismiss.disabled = busy;
}

// Confirms cancellation: disables the buttons, cancels the pending order, closes the
// dialog and reports the outcome in the live region.
async function onCancelConfirm() {
  if (state.canceling || !state.cancelTarget) return;
  const target = state.cancelTarget;
  const token = state.sessionToken;
  state.canceling = true;
  setCancelBusy(true);
  dom.btnCancelConfirm.textContent = "Cancelling…";
  let result = null;
  try {
    result = await setOrderStatus(target.orderKey, "cancelled");
  } catch (error) {
    result = { success: false, message: "Could not cancel order " + target.orderId + ". Please try again." };
  }
  state.canceling = false;
  if (token !== state.sessionToken) return;
  state.cancelTarget = null;
  dom.btnCancelConfirm.textContent = "Cancel Order";
  setCancelBusy(false);
  closeDialog(dom.cancelOrderDialog);
  if (result && result.success) announce("Order " + target.orderId + " cancelled.");
  else announce(failureMessage(result, "Could not cancel order " + target.orderId + ". Please try again."));
  if (isCounterVisible()) renderAll();
}

// Resets the cancel dialog state after it closes (including Escape).
function onCancelDialogClosed() {
  state.cancelTarget = null;
  state.canceling = false;
  dom.btnCancelConfirm.textContent = "Cancel Order";
  setCancelBusy(false);
  restoreDialogFocus(dom.cancelOrderDialog, "kitchen-heading");
}

// ---------------------------------------------------------------------------
// Kitchen and waiter actions
// ---------------------------------------------------------------------------

// Moves one order to its next status. The order's buttons stay disabled until the
// write settles; success relies on the snapshot, failure is announced.
async function onNextStep(orderKey, nextStatus) {
  if (state.inFlightOrders.has(orderKey)) return;
  const order = state.orders[orderKey];
  if (!order) {
    if (isCounterVisible()) renderAll();
    return;
  }
  const orderId = String(order.orderId || orderKey);
  const token = state.sessionToken;
  state.inFlightOrders.add(orderKey);
  if (isCounterVisible()) renderKitchen(getServerNow());
  let result = null;
  try {
    result = await setOrderStatus(orderKey, nextStatus);
  } catch (error) {
    result = { success: false, message: "Could not update order " + orderId + ". Please try again." };
  }
  state.inFlightOrders.delete(orderKey);
  if (token !== state.sessionToken) {
    if (isCounterVisible()) renderAll();
    return;
  }
  if (result && result.success) {
    announce("Order " + orderId + " is now " + (ORDER_STATUS_LABELS[nextStatus] || nextStatus) + ".");
  } else {
    announce(failureMessage(result, "Could not update order " + orderId + ". Please try again."));
  }
  if (isCounterVisible()) renderAll();
}

// Acknowledges the active waiter call on one table, disabling its button until the
// write settles; failures are announced.
async function onAcknowledgeWaiter(tableId, buttonEl) {
  if (state.inFlightWaiters.has(tableId)) return;
  const table = state.tables[tableId];
  const waiter = getActiveWaiter(table);
  if (!waiter) {
    if (isCounterVisible()) renderAll();
    return;
  }
  const seatingId = table.seatingId;
  const token = state.sessionToken;
  state.inFlightWaiters.add(tableId);
  if (buttonEl) {
    buttonEl.disabled = true;
    buttonEl.textContent = "Acknowledging…";
  }
  let result = null;
  try {
    result = await acknowledgeWaiter(tableId, seatingId);
  } catch (error) {
    result = { success: false, message: "Could not acknowledge the waiter call for Table " + tableNumber(tableId) + ". Please try again." };
  }
  state.inFlightWaiters.delete(tableId);
  if (token !== state.sessionToken) {
    if (isCounterVisible()) renderAll();
    return;
  }
  if (result && result.success) announce("Waiter call for Table " + tableNumber(tableId) + " acknowledged.");
  else announce(failureMessage(result, "Could not acknowledge the waiter call for Table " + tableNumber(tableId) + ". Please try again."));
  if (isCounterVisible()) renderAll();
}

// Switches the narrow-screen kitchen tab and highlights it without touching data.
function setActiveBoard(key) {
  let valid = false;
  for (const column of BOARD_COLUMNS) {
    if (column.key === key) valid = true;
  }
  if (!valid) return;
  state.activeBoard = key;
  for (const column of BOARD_COLUMNS) {
    const tab = dom[column.tabKey];
    if (!tab) continue;
    const active = column.key === key;
    tab.classList.toggle("is-active", active);
    tab.setAttribute("aria-selected", active ? "true" : "false");
  }
  dom.kitchenBoard.dataset.activeBoard = key;
}

// ---------------------------------------------------------------------------
// NFC URL dialog
// ---------------------------------------------------------------------------

// Builds the customer URL for one table number from this page's origin.
function buildTableUrl(number) {
  return window.location.origin + "/?table=" + number;
}

// Returns every table's customer URL in table-number order.
function getNfcUrls() {
  const urls = [];
  for (let number = 1; number <= CONFIG.TOTAL_TABLES; number += 1) urls.push(buildTableUrl(number));
  return urls;
}

// Opens the NFC dialog and fills it with one labelled read-only URL row per table.
function openNfcDialog(opener) {
  clearEl(dom.nfcList);
  dom.nfcMessage.textContent = "";
  const urls = getNfcUrls();
  const fragment = document.createDocumentFragment();
  for (let index = 0; index < urls.length; index += 1) {
    const number = index + 1;
    const url = urls[index];
    const inputId = "nfc-url-" + number;
    const input = createEl("input", {
      className: "nfc-url",
      attrs: { type: "text", id: inputId, value: url, readonly: "", "aria-label": "Table " + number + " URL", spellcheck: "false" }
    });
    input.value = url;
    const copyButton = createEl("button", {
      className: "btn btn-ghost",
      text: "Copy",
      attrs: { type: "button", "data-action": "copy-nfc", "data-table-number": number, "aria-label": "Copy Table " + number + " URL" }
    });
    copyButton.addEventListener("click", function copyClick() { onCopyNfc(copyButton, input, number); });
    const row = createEl("div", {
      className: "nfc-row",
      children: [
        createEl("label", { className: "field-label nfc-label", text: "Table " + number, attrs: { for: inputId } }),
        input,
        copyButton
      ]
    });
    fragment.appendChild(row);
  }
  dom.nfcList.appendChild(fragment);
  openDialog(dom.nfcDialog, opener);
}

// Tries to copy text with the Clipboard API; returns true on success, never throws.
async function copyToClipboard(text) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (error) {
    return false;
  }
  return false;
}

// Copies one table URL; on failure selects the link and explains what to do.
async function onCopyNfc(buttonEl, inputEl, number) {
  if (buttonEl.disabled) return;
  buttonEl.disabled = true;
  const copied = await copyToClipboard(inputEl.value);
  buttonEl.disabled = false;
  if (copied) {
    dom.nfcMessage.textContent = "Copied Table " + number + " URL";
  } else {
    try {
      inputEl.focus();
      inputEl.select();
    } catch (error) {
      // Selecting is a convenience only; the message still tells staff what to do.
    }
    dom.nfcMessage.textContent = "Could not copy automatically — select the link and copy it.";
  }
}

// Copies every table URL, one per line; on failure selects the first link and explains.
async function onCopyAllNfc() {
  if (dom.btnCopyAllNfc.disabled) return;
  dom.btnCopyAllNfc.disabled = true;
  const copied = await copyToClipboard(getNfcUrls().join("\n"));
  dom.btnCopyAllNfc.disabled = false;
  if (copied) {
    dom.nfcMessage.textContent = "Copied all table URLs";
  } else {
    const firstInput = dom.nfcList.querySelector(".nfc-url");
    if (firstInput) {
      try {
        firstInput.focus();
        firstInput.select();
      } catch (error) {
        // Selection is a convenience only.
      }
    }
    dom.nfcMessage.textContent = "Could not copy automatically — select the link and copy it.";
  }
}

// Opens the Table 1 customer page in a new tab for testing; reports if the browser refuses.
function onOpenTestCustomer() {
  try {
    window.open(buildTableUrl(1), "_blank", "noopener");
    dom.nfcMessage.textContent = "Opening the Table 1 customer page in a new tab…";
  } catch (error) {
    dom.nfcMessage.textContent = "Could not open a new tab. Copy the Table 1 URL and paste it into a new tab.";
  }
}

// ---------------------------------------------------------------------------
// Sign in, sign out and view switching
// ---------------------------------------------------------------------------

// Shows the start-up error view with the sync failure message and an action hint.
function showSyncError(result) {
  const message = sanitizeText(result && result.message) || "The counter could not connect. Check your connection and try again.";
  let guidance = " Check your connection and Firebase settings, then try again.";
  if (result && result.error === "CORRUPT_LOCAL_DATA") {
    guidance = " Nothing was overwritten. Open the customer page and choose Reset local data, or clear this site's saved data in the browser, then try again.";
  }
  dom.syncError.hidden = false;
  dom.viewLogin.hidden = true;
  dom.viewCounter.hidden = true;
  dom.syncErrorTitle.textContent = "Counter could not start";
  dom.syncErrorText.textContent = message + guidance;
}

// Configures the sign-in card for Local Mode (PIN or no PIN) or Cloud Mode (email + password).
function configureLoginView() {
  const cloud = state.mode === "cloud";
  dom.loginError.textContent = "";
  dom.loginTitle.textContent = cloud ? "Staff sign in" : "Counter unlock";
  dom.emailInput.value = "";
  dom.passwordInput.value = "";
  if (cloud) {
    dom.loginEmailField.hidden = false;
    dom.emailInput.disabled = false;
    dom.loginPasswordLabel.textContent = "Password";
    dom.loginPasswordField.hidden = false;
    dom.passwordInput.disabled = false;
    dom.btnLogin.textContent = "Sign In";
    dom.loginHint.textContent = "Use the staff account you created in Firebase.";
  } else {
    const hasPin = CONFIG.COUNTER_PIN !== "";
    dom.loginEmailField.hidden = true;
    dom.emailInput.disabled = true;
    dom.loginPasswordLabel.textContent = "PIN";
    dom.loginPasswordField.hidden = !hasPin;
    dom.passwordInput.disabled = !hasPin;
    dom.btnLogin.textContent = "Enter Counter";
    dom.loginHint.textContent = hasPin
      ? "Local Mode: the PIN is only a convenience, not real security. Data stays in this browser on this device."
      : "No PIN is set for Local Mode; press Enter Counter.";
  }
  dom.btnLogin.disabled = false;
}

// Shows the sign-in view and moves keyboard focus to the right first field or button.
function showLoginView() {
  dom.syncError.hidden = true;
  dom.viewCounter.hidden = true;
  dom.viewLogin.hidden = false;
  dom.loginError.textContent = "";
  dom.passwordInput.value = "";
  dom.btnLogin.disabled = false;
  dom.btnLogin.textContent = state.mode === "cloud" ? "Sign In" : "Enter Counter";
  if (state.mode === "cloud") {
    dom.emailInput.focus();
  } else if (CONFIG.COUNTER_PIN !== "") {
    dom.passwordInput.focus();
  } else {
    dom.btnLogin.focus();
  }
}

// Disables the sign-in button and shows a busy label while loginStaff is running.
function setLoginBusy(busy) {
  dom.btnLogin.disabled = busy;
  if (busy) dom.btnLogin.textContent = state.mode === "cloud" ? "Signing in…" : "Unlocking…";
  else dom.btnLogin.textContent = state.mode === "cloud" ? "Sign In" : "Enter Counter";
}

// Handles the sign-in form submit for both modes, then enters the counter on success.
async function onLoginSubmit(event) {
  event.preventDefault();
  if (state.loggingIn) return;
  state.loggingIn = true;
  dom.loginError.textContent = "";
  setLoginBusy(true);
  let result = null;
  try {
    if (state.mode === "cloud") {
      const email = sanitizeText(dom.emailInput.value);
      result = await loginStaff(email, dom.passwordInput.value);
    } else {
      const pin = CONFIG.COUNTER_PIN === "" ? "" : dom.passwordInput.value;
      result = await loginStaff("", pin);
    }
  } catch (error) {
    result = { success: false, message: "Sign in failed. Please check your connection and try again." };
  }
  state.loggingIn = false;
  if (result && result.success) {
    dom.passwordInput.value = "";
    dom.loginError.textContent = "";
    setLoginBusy(false);
    enterCounter();
    return;
  }
  setLoginBusy(false);
  dom.loginError.textContent = failureMessage(result, "Sign in failed. Please try again.");
  if (state.mode === "cloud") {
    if (sanitizeText(dom.emailInput.value) === "") dom.emailInput.focus();
    else dom.passwordInput.focus();
  } else if (CONFIG.COUNTER_PIN !== "") {
    dom.passwordInput.focus();
    dom.passwordInput.select();
  }
}

// Shows the counter view, subscribes to live data once and paints the first render.
function enterCounter() {
  state.sessionToken += 1;
  state.connectionSeen = false;
  dom.syncError.hidden = true;
  dom.viewLogin.hidden = true;
  dom.viewCounter.hidden = false;
  updateSoundButton();
  subscribeToData();
  updateConnectionUI();
  renderAll();
  try {
    dom.viewCounter.focus({ preventScroll: true });
  } catch (error) {
    // Focus is a convenience; the counter is already usable.
  }
  announce("Counter ready.");
}

// Handles Log out: disables the button, calls logoutStaff, then resets the page to sign in.
async function onLogout() {
  if (state.loggingOut) return;
  state.loggingOut = true;
  state.sessionToken += 1;
  dom.btnLogout.disabled = true;
  dom.btnLogout.textContent = "Logging out…";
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
  dom.btnLogout.disabled = false;
  dom.btnLogout.textContent = "Log out";
  if (failed) {
    announce(failureMessage(result, "Could not log out. Please check your connection and try again."));
    return;
  }
  resetToLoginView();
}

// Unsubscribes watchers, closes dialogs, forgets seen sets and shows the sign-in view.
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
  const dialogs = [dom.ordersDialog, dom.clearDialog, dom.cancelOrderDialog, dom.nfcDialog];
  for (const dialog of dialogs) {
    state.dialogOpeners.delete(dialog);
    if (dialog.open) dialog.close();
  }
  state.sessionToken += 1;
  state.orders = Object.create(null);
  state.tables = createDefaultTables();
  state.ordersInitialized = false;
  state.tablesInitialized = false;
  state.seenOrderKeys.clear();
  state.seenWaiterKeys.clear();
  state.inFlightOrders.clear();
  state.inFlightWaiters.clear();
  state.ordersDialogTableId = null;
  state.clearTarget = null;
  state.cancelTarget = null;
  state.clearing = false;
  state.canceling = false;
  state.historyQuery = "";
  state.activeBoard = "new";
  state.connection = "";
  state.connectionSeen = false;
  state.soundEnabled = false;
  updateSoundButton();
  dom.historySearch.value = "";
  dom.liveRegion.textContent = "";
  try {
    setActiveBoard("new");
  } catch (error) {
    // The board attribute is refreshed on the next sign-in anyway.
  }
  dom.viewCounter.hidden = true;
  configureLoginView();
  showLoginView();
}

// ---------------------------------------------------------------------------
// Wiring and start-up
// ---------------------------------------------------------------------------

// Attaches every static listener once; dynamic buttons get their listeners when built.
function bindStaticEvents() {
  dom.loginForm.addEventListener("submit", onLoginSubmit);
  dom.btnRetryConnect.addEventListener("click", function retryConnect() { window.location.reload(); });
  dom.btnSoundToggle.addEventListener("click", onSoundToggle);
  dom.btnNfc.addEventListener("click", function openNfc() { openNfcDialog(dom.btnNfc); });
  dom.btnLogout.addEventListener("click", onLogout);

  dom.kitchenTabs.addEventListener("click", function onBoardTabClick(event) {
    const target = event.target && typeof event.target.closest === "function" ? event.target.closest("button[data-board-tab]") : null;
    if (!target) return;
    setActiveBoard(target.getAttribute("data-board-tab"));
  });

  dom.historySearch.addEventListener("input", onHistorySearchInput);
  dom.btnExportCsv.addEventListener("click", onExportCsv);

  // View Orders dialog.
  dom.ordersDialogClose.addEventListener("click", function closeOrdersDialog() { closeDialog(dom.ordersDialog); });
  dom.ordersDialog.addEventListener("close", onOrdersDialogClosed);

  // Clear Table dialog: Escape and Keep Table close it only when no write is running.
  dom.clearDialog.addEventListener("cancel", function guardClearEscape(event) {
    if (state.clearing) event.preventDefault();
  });
  dom.clearDialog.addEventListener("close", onClearDialogClosed);
  dom.btnClearConfirm.addEventListener("click", onClearConfirm);
  dom.btnClearDismiss.addEventListener("click", function dismissClear() { if (!state.clearing) closeDialog(dom.clearDialog); });

  // Cancel Order dialog: Escape and Keep Order are ignored while cancelling.
  dom.cancelOrderDialog.addEventListener("cancel", function guardCancelEscape(event) {
    if (state.canceling) event.preventDefault();
  });
  dom.cancelOrderDialog.addEventListener("close", onCancelDialogClosed);
  dom.btnCancelConfirm.addEventListener("click", onCancelConfirm);
  dom.btnCancelDismiss.addEventListener("click", function dismissCancel() { if (!state.canceling) closeDialog(dom.cancelOrderDialog); });

  // NFC dialog.
  dom.nfcDialogClose.addEventListener("click", function closeNfcDialog() { closeDialog(dom.nfcDialog); });
  dom.btnCopyAllNfc.addEventListener("click", onCopyAllNfc);
  dom.btnOpenTestCustomer.addEventListener("click", onOpenTestCustomer);
  dom.nfcDialog.addEventListener("close", function onNfcDialogClosed() {
    restoreDialogFocus(dom.nfcDialog, "btn-nfc");
  });
}

// Starts the page: initializes sync as the counter, then shows either the sync error,
// the counter (persisted Local Mode staff) or the sign-in view.
async function init() {
  cacheDom();
  if (CONFIG.BRAND_NAME) {
    dom.brandName.textContent = CONFIG.BRAND_NAME;
    if (dom.loginBrand) dom.loginBrand.textContent = CONFIG.BRAND_NAME;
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
    enterCounter();
    return;
  }
  configureLoginView();
  showLoginView();
}

// Start the counter page.
init();
