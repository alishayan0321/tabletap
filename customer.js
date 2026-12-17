/*
 * TableTap — customer.js
 * Owns the customer page: entry (table pick, reserve, resume, in-use, closed), menu browsing and
 * search, item sheet (modifiers, note, quantity), persistent cart, review sheet, exactly-once
 * submission with verify-and-retry, live order tracker, waiter calls and the optional ready chime.
 * It imports config, menu data, pure helpers and the sync layer; it never touches localStorage,
 * BroadcastChannel, Firebase or any storage directly (all persistence goes through sync.js).
 * All user text is rendered with textContent / createEl — never innerHTML.
 */

import { CONFIG } from "./config.js";
import {
  MENU_CATEGORIES,
  MENU_ITEMS,
  getMenuItemById,
  getModifierGroup
} from "./menu-data.js";
import {
  ORDER_STATUS_LABELS,
  WAITER_TYPES,
  formatMoney,
  formatElapsed,
  parseTableId,
  tableNumberFromId,
  sanitizeText,
  normalizeModifiers,
  lineSignature,
  unitPrice,
  calculateTotals,
  getSeatingOrders,
  deriveTableStatus,
  isSeatingExpired,
  createEl,
  clearEl
} from "./utils.js";
import {
  initSync,
  getSyncMode,
  getCurrentIdentity,
  createOrderKey,
  allocateOrderNumber,
  reserveTable,
  touchTable,
  submitOrder,
  requestWaiter,
  getServerNow,
  watchTables,
  watchOrders,
  watchConnection,
  getOrder,
  resetLocalData,
  saveCart,
  loadCart,
  clearCart,
  savePendingSubmission,
  loadPendingSubmission,
  clearPendingSubmission,
  saveUiHint,
  loadUiHint,
  clearUiHint as clearStoredUiHint
} from "./sync.js";

/* ---------- Module state ---------- */

const state = {
  mode: null,
  identity: { sessionId: null, isStaff: false },
  tableId: null,            // "t4" once a valid ?table= is known
  seatingId: null,          // adopted seatingId for this visit
  tables: null,             // normalized tables snapshot map
  orders: {},               // normalized orders snapshot map
  connection: "local",
  cart: [],                 // Line[] for this seating
  pending: null,            // pending submission for this seating (contract Â§7)
  expired: false,           // current seating is past SEATING_IDLE_HOURS
  sending: false,           // a submitOrder attempt is in flight
  confirmedAbsent: false,   // last timeout was followed by getOrder returning no order
  itemDraft: null,          // item sheet draft { itemId, modifiers, note, qty }
  activeCategory: "All",    // selected category pill
  kitchenNoteDraft: "",     // review kitchen note kept while the dialog is closed
  entered: false,           // entry flow already ran for the current table snapshot
  entryFailed: false,       // reservation attempt failed; entry-error panel visible
  seenOrderStatuses: {},    // orderKey -> last status seen (for the ready alert)
  readyAlerted: {},         // orderKey -> true once alerted
  soundEnabled: false,      // guest pressed the ready-chime toggle (default off)
  audioContext: null,
  tickHandle: null,
  lastCartTouchAt: 0,
  lastSeatingOrderCount: 0
};

/* ---------- Small DOM helpers ---------- */

// Returns the element with the given id, or null.
function byId(id) {
  return document.getElementById(id);
}

// Sets an element's text safely (textContent only — never innerHTML).
function setText(id, text) {
  const node = byId(id);
  if (node) node.textContent = text === null || text === undefined ? "" : String(text);
}

// Shows or hides an element using the hidden attribute.
function setHidden(id, hidden) {
  const node = byId(id);
  if (node) node.hidden = Boolean(hidden);
}

// Reveals exactly one top-level customer view and hides the other three.
function showView(viewId) {
  const views = ["view-picker", "view-in-use", "view-closed", "view-session"];
  for (const id of views) setHidden(id, id !== viewId);
  setHidden("view-loading", true);
  if (viewId !== "view-session") {
    setHidden("cart-bar", true);
    setHidden("view-session", true);
  } else {
    setHidden("cart-bar", false);
  }
}

// Announces a short message to screen readers via the polite live region.
function announce(message) {
  const region = byId("live-region");
  if (!region) return;
  region.textContent = "";
  // A tiny later tick makes identical consecutive announcements reach assistive tech again.
  window.setTimeout(function later() { region.textContent = message; }, 40);
}

// Returns the human table label, e.g. "Table 4".
function tableLabel(tableId) {
  const n = tableNumberFromId(tableId);
  return n === null ? "Table" : "Table " + n;
}

// Returns the last-visit UI hint for this identity (owned by sync.js, which is the only storage writer).
function getUiHint() {
  return loadUiHint();
}

// Saves the non-authoritative "last seating this browser visited" hint so refresh after Clear shows Closed.
function setUiHint(tableId, seatingId) {
  saveUiHint({ tableId: tableId, seatingId: seatingId });
}

// Removes the last-seating hint (used when the guest explicitly starts a new order).
function clearUiHint() {
  clearStoredUiHint();
}

// Generates an opaque seating id for a fresh visit.
function newSeatingId() {
  let random;
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    random = globalThis.crypto.randomUUID().replaceAll("-", "");
  } else {
    random = String(Date.now()) + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);
  }
  return "seat_" + random;
}

/* ---------- Cart & totals ---------- */

// Total quantity of all lines in the cart (the cart bar count).
function cartQuantity() {
  let count = 0;
  for (const line of state.cart) count += Number(line.qty) || 0;
  return count;
}

// Total quantity of one menu item across all cart lines (shown on that item's card stepper).
function itemQuantity(itemId) {
  let count = 0;
  for (const line of state.cart) {
    if (line.itemId === itemId) count += Number(line.qty) || 0;
  }
  return count;
}

// Persists the cart through the sync layer after every change.
function persistCart() {
  if (!state.seatingId || !state.identity.sessionId) return;
  saveCart(state.identity.sessionId, state.seatingId, state.cart);
}

// Sends a throttled activity touch for the current seating; failures are harmless.
function touchActivity() {
  if (!state.seatingId || !state.tableId || state.expired) return;
  const now = Date.now();
  if (now - state.lastCartTouchAt < 5000) return;
  state.lastCartTouchAt = now;
  touchTable(state.tableId, state.identity.sessionId, state.seatingId).catch(function ignore() {});
}

// Adds qty of a configured item to the cart, merging identical lines (same modifiers and note).
// Returns { ok: true } or { ok: false, message } when the quantity cap (20) would be exceeded.
function addToCart(itemId, modifiers, note, qty) {
  if (state.expired) return { ok: false, message: "This session has timed out, please ask staff" };
  const item = getMenuItemById(itemId);
  if (item === null) return { ok: false, message: "That item is no longer on the menu." };
  const quantity = Math.max(1, Math.min(20, Math.floor(Number(qty) || 1)));
  const canonicalModifiers = normalizeModifiers(itemId, modifiers);
  const cleanNote = sanitizeText(note).slice(0, 100);
  const signature = lineSignature(itemId, canonicalModifiers, cleanNote);
  let existing = null;
  for (const line of state.cart) {
    if (lineSignature(line.itemId, line.modifiers, line.note) === signature) { existing = line; break; }
  }
  if (existing) {
    if (existing.qty + quantity > 20) return { ok: false, message: "Maximum quantity is 20." };
    existing.qty += quantity;
  } else {
    state.cart.push({
      itemId: item.id,
      name: item.name,
      basePrice: item.price,
      unitPrice: unitPrice(item.price, canonicalModifiers),
      qty: quantity,
      modifiers: canonicalModifiers,
      note: cleanNote
    });
  }
  persistCart();
  touchActivity();
  renderMenu();
  renderCartBar();
  return { ok: true };
}

// Changes the quantity of the cart line at index by delta; removes the line when it reaches 0.
// Returns false when the change is not allowed (locked pending, expired seating or bad index).
function changeLineQuantity(index, delta) {
  if (state.expired || isEditingLocked()) return false;
  const line = state.cart[index];
  if (!line) return false;
  const next = line.qty + delta;
  if (next > 20) {
    announce("Maximum quantity is 20.");
    return false;
  }
  if (next <= 0) state.cart.splice(index, 1);
  else line.qty = next;
  persistCart();
  touchActivity();
  renderMenu();
  renderCartBar();
  if (state.cart.length === 0) {
    // Removing the last item closes the review sheet and locks the Begin Order button (Â§16).
    const sheet = byId("review-sheet");
    if (sheet && sheet.open) sheet.close();
    return true;
  }
  renderReviewLines();
  return true;
}

/* ---------- Entry / lifecycle ---------- */

// Starts the customer page: sync init, views, subscriptions and entry flow.
async function init() {
  state.mode = null;
  const result = await initSync();
  state.mode = getSyncMode();
  state.identity = getCurrentIdentity();
  wireStaticListeners();
  subscribeToSync();
  startTicker();
  renderWaiterButtons();
  renderSyncBadge();

  if (!result.ok) {
    showDataError(result);
    return;
  }
  state.tableId = parseTableId(new URLSearchParams(window.location.search).get("table"));
  if (state.tableId === null) {
    showView("view-picker");
    setHidden("view-session", true);
    setHidden("view-loading", true);
    renderPicker();
    return;
  }
  // Valid table: the first tables snapshot either already arrived or will arrive through watchTables.
  state.entered = false;
  setHidden("view-loading", false);
  if (state.tables) runEntryFlow();
}

// Shows the data-error view for corrupt local data or a failed cloud start.
function showDataError(result) {
  const isCorrupt = result && result.error === "CORRUPT_LOCAL_DATA";
  const title = isCorrupt ? "Saved local data is unreadable" : "Could not connect to the cloud";
  const text = isCorrupt
    ? "The data saved in this browser cannot be read. Nothing was overwritten. You can reset it to start fresh."
    : (result && result.message ? result.message : "Cloud Mode could not start. Check your connection and Firebase settings, then try again.");
  setText("data-error-title", title);
  setText("data-error-text", text);
  const button = byId("btn-reset-data");
  if (button) {
    button.textContent = isCorrupt ? "Reset local data" : "Try again";
    button.dataset.resetMode = isCorrupt ? "local" : "reload";
  }
  setHidden("data-error", false);
  setHidden("view-session", true);
  setHidden("view-picker", true);
  setHidden("view-in-use", true);
  setHidden("view-closed", true);
  setHidden("view-loading", true);
  setHidden("entry-error", true);
  setHidden("cart-bar", true);
}

// Subscribes to sync snapshots and connection status; handlers are stable (no stacking).
function subscribeToSync() {
  watchConnection(function onConnection(status) {
    state.connection = status;
    renderSyncBadge();
    if (status === "error" && state.mode === "cloud" && !state.tables) {
      showDataError({ error: "CLOUD_INIT_FAILED", message: "Cloud Mode could not connect. Check your connection and reload." });
    }
  });
  watchTables(function onTables(tables) {
    state.tables = tables;
    renderSyncBadge();
    if (!state.tableId) {
      renderPicker();
      return;
    }
    if (!state.entered) {
      // Loading note stays visible until entry finishes; entry flow may run once per snapshot.
      if (!state.entryFailed) runEntryFlow();
    } else if (state.seatingId) {
      refreshSessionFromSnapshot();
    }
    maybeRecoverFromInUse(tables);
  });
  watchOrders(function onOrders(orders) {
    state.orders = orders || {};
    if (!state.seatingId) return;
    // Another tab of this same customer may have just placed this seating's order: when the number of
    // orders in this seating GROWS and this tab is not the one sending, drop the stale cart so a second
    // Confirm cannot silently create a duplicate purchase (H1 F-001). Status changes do not clear carts.
    const ordersNow = seatingOrders();
    const previousCount = Number.isInteger(state.lastSeatingOrderCount) ? state.lastSeatingOrderCount : 0;
    if (ordersNow.length > previousCount && !state.sending && !state.pending && state.cart.length > 0) {
      state.cart = [];
      persistCart();
      renderMenu();
      renderCartBar();
    }
    state.lastSeatingOrderCount = ordersNow.length;
    renderTracker();
    detectReadyAlerts();
  });
}

// Maps the connection status to the badge text/data attribute.
function renderSyncBadge() {
  const map = { live: "Live", reconnecting: "Reconnecting", local: "Local (this browser only)", error: "Error" };
  const text = map[state.connection] || String(state.connection || "");
  const badges = document.querySelectorAll(".sync-badge");
  for (const badge of badges) {
    badge.dataset.sync = state.connection || "local";
    badge.textContent = text;
  }
  const notes = document.querySelectorAll(".syncing-note");
  for (const note of notes) note.hidden = state.mode !== "local";
}

/* ---------- Entry flow (reserve / resume / in use / closed / expired) ---------- */

// Decides what the current table state means for this browser and shows the right view.
async function runEntryFlow() {
  if (state.entered || state.entryFailed) return;
  const tables = state.tables;
  if (!tables || !tables[state.tableId]) return;
  state.entered = true;
  setHidden("view-loading", false);
  setHidden("data-error", true);
  setHidden("entry-error", true);

  const mySession = state.identity.sessionId;
  const table = tables[state.tableId];
  const hint = getUiHint();

  // Â§11 one-table-per-customer rule (UI only): holding another live table means see staff.
  const heldElsewhere = findOtherHeldTable(tables, mySession, state.tableId);
  if (heldElsewhere !== null) {
    showInUse("You already hold " + tableLabel(heldElsewhere) + ". Please see staff to move tables.");
    return;
  }

  // Stored clearing: the visit is ending; nobody may take the table yet.
  if (table.status === "clearing") {
    if (hint && hint.tableId === state.tableId && hint.seatingId !== table.seatingId) {
      discardStaleLocalData(hint.seatingId);
      clearUiHint();
      setUiHint(state.tableId, hint.seatingId);
      showClosedView();
      return;
    }
    showInUse(tableLabel(state.tableId) + " is currently in use");
    return;
  }

  if (table.status === "free") {
    // A refresh must not silently re-reserve: if this tab already had a visit that ended, show Closed.
    if (hint && hint.tableId === state.tableId) {
      discardStaleLocalData(hint.seatingId);
      showClosedView();
      return;
    }
    await reserveFresh();
    return;
  }

  if (table.status === "reserved" && table.sessionId === mySession) {
    // Same customer identity: resume/adopt the existing seating (the server answer is the existing record).
    const targetSeatingId = table.seatingId;
    if (hint && hint.tableId === state.tableId && hint.seatingId !== targetSeatingId) {
      discardStaleLocalData(hint.seatingId);
      clearUiHint();
      setUiHint(state.tableId, hint.seatingId);
      showClosedView();
      return;
    }
    await adoptSeating(targetSeatingId, true);
    return;
  }

  // Someone else holds the table.
  showInUse(tableLabel(state.tableId) + " is currently in use");
}

// Returns tableId of another table this session currently holds as a live reservation, or null.
function findOtherHeldTable(tables, sessionId, targetTableId) {
  const now = getServerNow();
  for (const id of Object.keys(tables)) {
    if (id === targetTableId) continue;
    const t = tables[id];
    if (t && t.status === "reserved" && t.sessionId === sessionId && !isSeatingExpired(t, now)) return id;
  }
  return null;
}

// Shows the "currently in use" view with the message text and both next actions.
function showInUse(message) {
  setText("in-use-message", message);
  setHidden("view-loading", true);
  setHidden("entry-error", true);
  showView("view-in-use");
  setHidden("view-session", true);
}

// Shows the "Thank You: Session Closed" view; never auto-reserves from here.
function showClosedView() {
  setText("closed-title", "Thank You: Session Closed");
  setHidden("closed-message", true);
  setHidden("view-loading", true);
  setHidden("entry-error", true);
  showView("view-closed");
  setHidden("view-session", true);
}

// Discards stale local cart/pending for an ended seating (through sync; never raw storage).
function discardStaleLocalData(oldSeatingId) {
  if (!oldSeatingId || !state.identity.sessionId) return;
  clearCart(state.identity.sessionId, oldSeatingId);
  clearPendingSubmission(state.identity.sessionId, oldSeatingId);
}

// Reserves the table as a fresh visit with a new seatingId, then adopts it.
async function reserveFresh() {
  const seatingId = newSeatingId();
  const result = await reserveTable(state.tableId, state.identity.sessionId, seatingId);
  if (!result.success) {
    if (result.code === "TABLE_TAKEN") {
      showInUse(result.message || (tableLabel(state.tableId) + " is currently in use"));
      return;
    }
    showEntryError(result.message || "Could not reserve this table. Please try again.");
    return;
  }
  const table = result.data && result.data.table;
  if (table && table.sessionId === state.identity.sessionId && table.status === "reserved") {
    await adoptSeating(table.seatingId, result.data.resumed === true);
  } else {
    showInUse(result.message || (tableLabel(state.tableId) + " is currently in use"));
  }
}

// Shows the entry-failure panel with a retry that re-runs the entry flow.
function showEntryError(message) {
  state.entryFailed = true;
  setHidden("view-loading", true);
  setHidden("view-session", true);
  setHidden("view-picker", true);
  setHidden("view-in-use", true);
  setHidden("view-closed", true);
  setHidden("cart-bar", true);
  setText("entry-error-text", message);
  setHidden("entry-error", false);
}

// Adopts an existing seating (from the snapshot or a fresh reserve), restores cart/pending and enters the session view.
async function adoptSeating(seatingId) {
  state.seatingId = seatingId;
  state.entered = true;
  state.entryFailed = false;
  setUiHint(state.tableId, seatingId);
  setHidden("view-loading", true);
  setHidden("entry-error", true);
  setHidden("data-error", true);
  showView("view-session");
  setHidden("view-session", false);

  // Restore cart and pending for this seating through sync (keys are namespaced by sessionId + seatingId).
  const savedCart = loadCart(state.identity.sessionId, seatingId);
  state.cart = Array.isArray(savedCart) ? savedCart.map(normalizeCartLine).filter(Boolean) : [];
  let restoredPending = asPending(loadPendingSubmission(state.identity.sessionId, seatingId));
  state.pending = restoredPending;
  state.confirmedAbsent = false;

  if (restoredPending && restoredPending.frozen) {
    await resumeFrozenPending(restoredPending);
  } else if (restoredPending && !restoredPending.frozen) {
    // Draft key from a review sheet that never confirmed: discard it; the guest can review again.
    clearPendingSubmission(state.identity.sessionId, state.seatingId);
    state.pending = null;
  }
  touchActivity();
  renderAll();
}

// Defensive check that a loaded pending value is an object with a string orderKey.
function asPending(value) {
  return value && typeof value === "object" && typeof value.orderKey === "string" ? value : null;
}

// Normalizes one saved cart line back into the documented line shape; drops junk.
function normalizeCartLine(raw) {
  if (!raw || typeof raw !== "object") return null;
  const item = getMenuItemById(raw.itemId);
  if (item === null) return null;
  const modifiers = normalizeModifiers(item.id, raw.modifiers);
  const qty = Math.floor(Number(raw.qty));
  if (!Number.isInteger(qty) || qty < 1 || qty > 20) return null;
  const note = sanitizeText(raw.note).slice(0, 100);
  return {
    itemId: item.id,
    name: item.name,
    basePrice: item.price,
    unitPrice: unitPrice(item.price, modifiers),
    qty: qty,
    modifiers: modifiers,
    note: note
  };
}

// Updates header badge/expiry and handles the table being cleared or taken while the session view is open.
function refreshSessionFromSnapshot() {
  if (!state.tables || !state.tableId) return;
  const table = state.tables[state.tableId];
  if (state.seatingId && !state.entryFailed) {
    if (table.status === "free" || table.status === "clearing") {
      handleSeatingEndedWhileOpen();
      return;
    }
    if (table.status === "reserved" && table.sessionId !== state.identity.sessionId) {
      state.entered = false;
      state.seatingId = null;
      state.cart = [];
      state.pending = null;
      showInUse(tableLabel(state.tableId) + " is currently in use");
      return;
    }
  }
  renderHeaderStatus();
  refreshSessionExpiryUI();
}

// The table was cleared or released while the customer page is open: close any sheet, show Closed, drop stale data.
function handleSeatingEndedWhileOpen() {
  const oldSeating = state.seatingId;
  discardStaleLocalData(oldSeating);
  state.cart = [];
  state.pending = null;
  state.sending = false;
  state.confirmedAbsent = false;
  state.seatingId = null;
  // A modal sheet must not stay open over the Closed view, and its buttons must stop doing anything.
  const reviewSheet = byId("review-sheet");
  if (reviewSheet && reviewSheet.open) reviewSheet.close();
  const itemSheet = byId("item-sheet");
  if (itemSheet && itemSheet.open) itemSheet.close();
  const confirm = byId("btn-confirm-send");
  if (confirm) confirm.disabled = true;
  const retry = byId("btn-retry-send");
  if (retry) retry.disabled = true;
  renderMenu();
  renderCartBar();
  const trackerHost = byId("tracker-list");
  if (trackerHost) clearEl(trackerHost);
  if (oldSeating) setUiHint(state.tableId, oldSeating);
  showClosedView();
}

// Reflects the expired state on the banner, menu buttons, cart bar, item sheet and review controls.
function refreshSessionExpiryUI() {
  const table = state.tables && state.tableId ? state.tables[state.tableId] : null;
  if (!table || !state.seatingId) return;
  state.expired = isSeatingExpired(table, getServerNow());
  setHidden("expired-banner", !state.expired);
  for (const button of document.querySelectorAll("#menu-list .menu-card-actions button")) {
    button.disabled = state.expired;
  }
  setHidden("cart-bar", !state.seatingId);
  const addBtn = byId("item-add-btn");
  if (addBtn) addBtn.disabled = state.expired;
  updateCartBarButton();
  const confirm = byId("btn-confirm-send");
  if (confirm) confirm.disabled = state.expired || state.sending || Boolean(state.pending && state.pending.frozen);
  const retry = byId("btn-retry-send");
  if (retry && !retry.hidden) retry.disabled = state.expired || state.sending;
  // Waiter requests are pointless once the seating has expired: keep the buttons visibly disabled.
  for (const waiterButton of document.querySelectorAll("#waiter-buttons button")) {
    waiterButton.disabled = state.expired;
  }
  // Refresh any review steppers currently rendered.
  const sheet = byId("review-sheet");
  if (sheet && sheet.open && !(state.pending && state.pending.frozen)) renderReviewLines();
}

// Re-renders everything derived from state (called after adopting a seating).
function renderAll() {
  renderHeaderStatus();
  renderMenu();
  renderCartBar();
  renderTracker();
  refreshSessionExpiryUI();
}

/* ---------- Header status & timers ---------- */

// Renders table number and derived status badge in the header (status comes from the shared pure helper).
function renderHeaderStatus() {
  setText("header-table", tableLabel(state.tableId));
  if (!state.tables || !state.tableId) return;
  const table = state.tables[state.tableId];
  const badge = byId("header-status-badge");
  if (!badge) return;
  const status = deriveTableStatus(table, state.orders);
  const labels = { free: "Free", reserved: "Reserved", pending: "Pending", preparing: "Preparing", ready: "Ready", clearing: "Clearing" };
  badge.dataset.status = status;
  badge.textContent = labels[status] || status;
}

// One-second ticker for the header seating timer and expiry state.
function startTicker() {
  if (state.tickHandle) return;
  state.tickHandle = window.setInterval(function tick() {
    if (!state.tables || !state.tableId || !state.seatingId) return;
    const table = state.tables[state.tableId];
    const timer = byId("seating-timer");
    if (timer) {
      if (table.status === "reserved" || table.status === "clearing") {
        timer.textContent = formatElapsed(Math.max(0, getServerNow() - Number(table.reservedAt || getServerNow())));
      } else {
        timer.textContent = "0:00";
      }
    }
    refreshSessionExpiryUI();
  }, 1000);
}

/* ---------- Picker view ---------- */

// Renders the free/occupied table picker cards from the current tables snapshot.
function renderPicker() {
  const list = byId("picker-list");
  if (!list || !state.tables) return;
  clearEl(list);
  for (let n = 1; n <= CONFIG.TOTAL_TABLES; n++) {
    const id = "t" + n;
    const table = state.tables[id];
    const status = table ? table.status : "free";
    const occupied = status !== "free";
    const button = createEl("button", { className: "picker-card", attrs: { type: "button", "data-table-id": id } });
    button.appendChild(createEl("span", { className: "picker-card-title", text: "Table " + n }));
    const badge = createEl("span", { className: "badge badge-status", text: occupied ? "Occupied" : "Free" });
    badge.dataset.status = occupied ? "reserved" : "free";
    button.appendChild(badge);
    button.addEventListener("click", function pickTable() { navigateToTable(n); });
    list.appendChild(button);
  }
}

// Navigates to a chosen table while preserving a ?as= guest suffix when present.
function navigateToTable(n) {
  const params = new URLSearchParams(window.location.search);
  const next = new URLSearchParams();
  next.set("table", String(n));
  const asSuffix = params.get("as");
  if (asSuffix) next.set("as", asSuffix);
  window.location.href = "./?" + next.toString();
}

/* ---------- Menu rendering (category pills, search, cards) ---------- */

// Renders the category pill row.
function renderPills() {
  const container = byId("category-pills");
  if (!container) return;
  clearEl(container);
  const categories = ["All"].concat(MENU_CATEGORIES);
  for (const category of categories) {
    const active = state.activeCategory === category;
    const pill = createEl("button", { className: "pill" + (active ? " is-active" : ""), text: category, attrs: { type: "button", "data-category": category, "aria-pressed": active ? "true" : "false" } });
    pill.addEventListener("click", function chooseCategory() {
      state.activeCategory = category;
      renderPills();
      renderMenu();
    });
    container.appendChild(pill);
  }
}

// Returns true when an item matches the search text (name, description or tags, case-insensitive).
function itemMatchesSearch(item, query) {
  if (!query) return true;
  const needle = query.toLowerCase();
  const haystack = [item.name, item.description].concat(item.tags || []).join(" ").toLowerCase();
  return haystack.indexOf(needle) !== -1;
}

// Renders the menu cards for the active category and search text.
function renderMenu() {
  const list = byId("menu-list");
  if (!list) return;
  renderPills();
  clearEl(list);
  const searchInput = byId("menu-search");
  const query = sanitizeText(searchInput ? searchInput.value : "").toLowerCase();
  let visible = 0;
  for (const item of MENU_ITEMS) {
    if (state.activeCategory !== "All" && item.category !== state.activeCategory) continue;
    if (!itemMatchesSearch(item, query)) continue;
    visible += 1;
    list.appendChild(buildMenuCard(item));
  }
  const empty = byId("menu-empty");
  if (empty) empty.hidden = visible !== 0;
  for (const button of list.querySelectorAll("button")) {
    if (state.expired || (isEditingLocked() && button.dataset.action === "menu-add")) button.disabled = true;
  }
}

// Builds one menu card (title button opens the item sheet; + Add or a stepper for simple items).
function buildMenuCard(item) {
  const card = createEl("article", { className: "menu-card", attrs: { "data-item-id": item.id } });
  const main = createEl("div", { className: "menu-card-main" });
  const titleButton = createEl("button", { className: "menu-card-title", text: item.name, attrs: { type: "button", "aria-label": "View " + item.name + " details" } });
  titleButton.addEventListener("click", function openSheet() { openItemSheet(item.id); });
  main.appendChild(titleButton);
  main.appendChild(createEl("p", { className: "menu-card-desc", text: item.description }));
  const tags = createEl("div", { className: "menu-card-tags" });
  for (const tag of item.tags || []) {
    const tagEl = createEl("span", { className: "tag", text: tag });
    tagEl.dataset.tag = tag;
    tags.appendChild(tagEl);
  }
  main.appendChild(tags);
  card.appendChild(main);

  const foot = createEl("div", { className: "menu-card-foot" });
  foot.appendChild(createEl("span", { className: "menu-card-meta", text: (item.prepMinutes || 0) + " min prep" }));
  foot.appendChild(createEl("span", { className: "menu-card-price", text: formatMoney(item.price) }));
  const actions = createEl("div", { className: "menu-card-actions" });

  const hasModifiers = Array.isArray(item.modifierGroups) && item.modifierGroups.length > 0;
  const qty = itemQuantity(item.id);
  if (!hasModifiers && qty > 0) {
    // Simple items (no modifiers): the card itself carries a direct âˆ’/+ stepper for the default line.
    actions.appendChild(buildCardStepper(item, qty));
  } else {
    const add = createEl("button", { className: "btn btn-primary", text: "+ Add", attrs: { type: "button", "data-action": "menu-add", "aria-label": "Add " + item.name } });
    add.addEventListener("click", function addItem() {
      if (state.expired || isEditingLocked()) return;
      if (hasModifiers) { openItemSheet(item.id); return; }
      const res = addToCart(item.id, [], "", 1);
      if (!res.ok) announce(res.message);
    });
    actions.appendChild(add);
  }
  foot.appendChild(actions);
  card.appendChild(foot);
  return card;
}

// Builds the âˆ’/+ stepper for a simple (no-modifier) item already in the cart.
function buildCardStepper(item, qty) {
  const stepper = createEl("div", { className: "menu-stepper", attrs: { role: "group", "aria-label": item.name + " quantity" } });
  const dec = createEl("button", { className: "btn btn-stepper", text: "âˆ’", attrs: { type: "button", "data-action": "menu-dec", "aria-label": "Remove one " + item.name } });
  dec.addEventListener("click", function decItem() {
    let index = -1;
    for (let i = 0; i < state.cart.length; i++) {
      const line = state.cart[i];
      if (line.itemId === item.id && (!line.modifiers || line.modifiers.length === 0) && !line.note) { index = i; break; }
    }
    if (index !== -1) changeLineQuantity(index, -1);
  });
  const qtyEl = createEl("output", { className: "stepper-qty", text: String(qty), attrs: { "aria-label": item.name + " in cart" } });
  const inc = createEl("button", { className: "btn btn-stepper", text: "+", attrs: { type: "button", "data-action": "menu-inc", "aria-label": "Add one more " + item.name } });
  inc.addEventListener("click", function incItem() {
    if (state.expired || isEditingLocked()) return;
    const res = addToCart(item.id, [], "", 1);
    if (!res.ok) announce(res.message);
  });
  stepper.appendChild(dec);
  stepper.appendChild(qtyEl);
  stepper.appendChild(inc);
  return stepper;
}

/* ---------- Item sheet ---------- */

// Opens the item sheet for one menu item with sensible defaults (first option of every modifier group).
function openItemSheet(itemId) {
  const item = getMenuItemById(itemId);
  if (item === null) return;
  state.itemDraft = {
    itemId: item.id,
    modifiers: normalizeModifiers(item.id, []),
    note: "",
    qty: 1
  };
  const sheet = byId("item-sheet");
  if (!sheet) return;
  setText("item-sheet-title", item.name);
  setText("item-sheet-desc", item.description);
  const tagsHost = byId("item-sheet-tags");
  if (tagsHost) {
    clearEl(tagsHost);
    for (const tag of item.tags || []) {
      const tagEl = createEl("span", { className: "tag", text: tag });
      tagEl.dataset.tag = tag;
      tagsHost.appendChild(tagEl);
    }
  }
  const modHost = byId("item-modifiers");
  if (modHost) {
    clearEl(modHost);
    for (const groupId of item.modifierGroups || []) {
      const group = getModifierGroup(groupId);
      if (group === null) continue;
      const fieldset = createEl("fieldset", { className: "modifier-group" });
      fieldset.appendChild(createEl("legend", { className: "field-label", text: group.name }));
      for (const option of group.options) {
        const label = createEl("label", { className: "modifier-option" });
        const input = createEl("input", { attrs: { type: "radio", name: "modifier-" + group.id, value: option.name } });
        input.checked = state.itemDraft.modifiers.some(function chosen(m) { return m.group === group.id && m.choice === option.name; });
        input.addEventListener("change", function pickModifier() {
          if (!input.checked) return;
          const kept = state.itemDraft.modifiers.filter(function keep(m) { return m.group !== group.id; });
          kept.push({ group: group.id, choice: option.name, priceDelta: option.priceDelta });
          state.itemDraft.modifiers = normalizeModifiers(item.id, kept);
          updateItemSheetPrice();
        });
        label.appendChild(input);
        label.appendChild(createEl("span", { className: "modifier-name", text: option.name }));
        if (option.priceDelta > 0) label.appendChild(createEl("span", { className: "modifier-price", text: "+ " + formatMoney(option.priceDelta) }));
        fieldset.appendChild(label);
      }
      modHost.appendChild(fieldset);
    }
  }
  const note = byId("item-note");
  if (note) { note.value = ""; note.disabled = state.expired; }
  setText("item-note-count", "0/100");
  setText("item-qty", "1");
  const dec = byId("item-qty-dec");
  if (dec) dec.disabled = false;
  const inc = byId("item-qty-inc");
  if (inc) inc.disabled = false;
  setText("item-sheet-message", "");
  updateItemSheetPrice();
  const add = byId("item-add-btn");
  if (add) add.disabled = state.expired;
  if (!sheet.open) sheet.showModal();
}

// Updates the live price shown inside the item sheet from the current draft.
function updateItemSheetPrice() {
  const draft = state.itemDraft;
  if (!draft) return;
  const item = getMenuItemById(draft.itemId);
  if (item === null) return;
  setText("item-live-price", formatMoney(unitPrice(item.price, draft.modifiers) * draft.qty));
}

// Closes the item sheet and clears the draft.
function closeItemSheet() {
  const sheet = byId("item-sheet");
  if (sheet && sheet.open) sheet.close();
  state.itemDraft = null;
}

// Handles Add to Order in the item sheet: validates, adds to cart, closes sheet.
function handleItemAdd() {
  const draft = state.itemDraft;
  if (!draft) return;
  if (state.expired) { setText("item-sheet-message", "This session has timed out, please ask staff"); return; }
  if (isEditingLocked()) { setText("item-sheet-message", "Your previous order is not confirmed yet. Use Retry in the review sheet first."); return; }
  const noteEl = byId("item-note");
  const res = addToCart(draft.itemId, draft.modifiers, noteEl ? noteEl.value : "", draft.qty);
  if (!res.ok) { setText("item-sheet-message", res.message); return; }
  closeItemSheet();
}

/* ---------- Cart bar & begin order ---------- */

// Returns true while a frozen pending submission is unresolved (cart editing must stay locked — Â§12).
function isEditingLocked() {
  return Boolean(state.pending && state.pending.frozen && !state.confirmedAbsent);
}

// Renders the fixed bottom cart bar: item count, total and the Begin Order button.
function renderCartBar() {
  const count = cartQuantity();
  setText("cart-count", count + (count === 1 ? " item" : " items"));
  const totals = calculateTotals(state.cart);
  setText("cart-total", formatMoney(totals.total));
  updateCartBarButton();
}

// Sets the Begin Order button's label, disabled state and aria-disabled per the contract.
function updateCartBarButton() {
  const begin = byId("btn-begin-order");
  if (!begin) return;
  const frozenPending = Boolean(state.pending && state.pending.frozen);
  if (state.expired) {
    begin.disabled = true;
    begin.setAttribute("aria-disabled", "true");
    begin.textContent = "This session has timed out, please ask staff";
    return;
  }
  if (state.sending) {
    begin.disabled = true;
    begin.setAttribute("aria-disabled", "true");
    begin.textContent = "Sending…";
    return;
  }
  const count = cartQuantity();
  if (count === 0 && !frozenPending) {
    begin.disabled = true;
    begin.setAttribute("aria-disabled", "true");
    begin.textContent = "Select at least 1 item to begin";
    return;
  }
  begin.disabled = false;
  begin.setAttribute("aria-disabled", "false");
  if (frozenPending) {
    begin.textContent = state.confirmedAbsent ? "Review & Retry" : "Order not confirmed yet — Review";
    return;
  }
  begin.textContent = "Begin Order • " + formatMoney(calculateTotals(state.cart).total);
}

// Handles Begin Order: creates the orderKey/pending draft on first open, then shows the review sheet.
function handleBeginOrder() {
  if (state.expired || state.sending) return;
  if (state.pending && state.pending.frozen) {
    openReviewSheet();
    return;
  }
  if (cartQuantity() === 0) return;
  const orderKey = state.pending && state.pending.orderKey ? state.pending.orderKey : createOrderKey();
  state.pending = {
    orderKey: orderKey,
    orderId: state.pending ? state.pending.orderId : null,
    frozen: null,
    savedAt: getServerNow()
  };
  savePendingSubmission(state.identity.sessionId, state.seatingId, state.pending);
  openReviewSheet();
}

/* ---------- Pending-resume after refresh ---------- */

// Handles a frozen pending submission found at load: verify with getOrder before anything else (Â§12.10).
async function resumeFrozenPending(pending) {
  const check = await verifyOrderExists(pending.orderKey);
  if (check === "exists") {
    // Already saved on the server: treat as success, clear cart + pending.
    clearCart(state.identity.sessionId, state.seatingId);
    clearPendingSubmission(state.identity.sessionId, state.seatingId);
    state.cart = [];
    state.pending = null;
    state.confirmedAbsent = false;
    announce("Your earlier order was placed.");
    return;
  }
  state.confirmedAbsent = check === "absent";
  state.pending = pending;
  openReviewSheet();
}

// Reads /orders/{key} safely: "exists" | "absent" | "unknown".
async function verifyOrderExists(orderKey) {
  try {
    const res = await getOrder(orderKey);
    if (res && res.success) {
      if (res.data && res.data.order) return "exists";
      return "absent";
    }
  } catch (error) { /* treat like unknown */ }
  return "unknown";
}

// Shows a message inside the review sheet's aria-live error area.
function setReviewError(text) {
  const el = byId("review-error");
  if (el) el.textContent = text || "";
}

/* ---------- Review sheet ---------- */

// Opens the review sheet: editable cart view, or the frozen pending payload with Retry when present.
function openReviewSheet() {
  const sheet = byId("review-sheet");
  if (!sheet) return;
  setReviewError("");
  if (!sheet.open) sheet.showModal();

  if (state.pending && state.pending.frozen) {
    const frozen = state.pending.frozen;
    renderFrozenLines(frozen.items);
    const kNote = byId("review-kitchen-note");
    if (kNote) { kNote.value = frozen.kitchenNote || ""; kNote.disabled = true; }
    setText("review-kitchen-note-count", (frozen.kitchenNote || "").length + "/200");
    setText("review-subtotal", formatMoney(frozen.subtotal));
    setText("review-tax", formatMoney(frozen.taxAmount));
    setText("review-total", formatMoney(frozen.total));
    setHidden("review-locked-note", false);
    setText("review-locked-note", state.confirmedAbsent
      ? "The earlier attempt was not saved. Retry sends the same order again with the same order key, or go back to menu to edit your cart."
      : "Not confirmed yet. Retry checks again with the same order key; editing is locked until the order is confirmed absent.");
    setHidden("btn-retry-send", false);
    const confirm = byId("btn-confirm-send");
    if (confirm) { confirm.hidden = true; confirm.disabled = true; state.sending = false; }
    const retryButton = byId("btn-retry-send");
    if (retryButton) { retryButton.hidden = false; retryButton.disabled = state.expired || state.sending; retryButton.textContent = "Retry"; }
    if (state.confirmedAbsent) {
      setReviewError("");
    } else {
      setReviewError("Not confirmed yet");
    }
    return;
  }

  // Fresh review from the current cart.
  setHidden("review-locked-note", true);
  const confirm = byId("btn-confirm-send");
  if (confirm) { confirm.hidden = false; confirm.textContent = "Confirm & Send to Kitchen"; confirm.classList.remove("is-sending"); confirm.disabled = state.expired || state.sending; }
  const retry = byId("btn-retry-send");
  if (retry) retry.hidden = true;
  const kNote = byId("review-kitchen-note");
  if (kNote) { kNote.value = state.kitchenNoteDraft || ""; kNote.disabled = state.expired; }
  setText("review-kitchen-note-count", (state.kitchenNoteDraft || "").length + "/200");
  renderReviewLines();
}

// Renders editable review lines from state.cart (steppers enabled unless locked/expired).
function renderReviewLines() {
  const host = byId("review-lines");
  if (!host) return;
  const sheet = byId("review-sheet");
  if (!sheet || !sheet.open) return;
  if (state.pending && state.pending.frozen) return; // frozen view is rendered separately
  clearEl(host);
  const locked = isEditingLocked() || state.expired || state.sending;
  state.cart.forEach(function eachLine(line, index) {
    host.appendChild(buildReviewLine(line, index, locked));
  });
  if (state.cart.length === 0) {
    host.appendChild(createEl("p", { className: "review-lines-empty muted", text: "Your order is empty. Add an item from the menu." }));
  }
  const totals = calculateTotals(state.cart);
  setText("review-subtotal", formatMoney(totals.subtotal));
  setText("review-tax", formatMoney(totals.taxAmount));
  setText("review-total", formatMoney(totals.total));
}

// Builds one editable review line with steppers.
function buildReviewLine(line, index, locked) {
  const row = createEl("div", { className: "review-line" + (locked ? " is-locked" : ""), attrs: { "data-line-index": String(index) } });
  const main = createEl("div", { className: "review-line-main" });
  main.appendChild(createEl("span", { className: "review-line-name", text: line.name }));
  if (line.modifiers && line.modifiers.length > 0) {
    const modText = line.modifiers.map(function describe(m) {
      return m.choice + (m.priceDelta > 0 ? " (+ " + formatMoney(m.priceDelta) + ")" : "");
    }).join(", ");
    main.appendChild(createEl("span", { className: "review-line-mods", text: modText }));
  }
  if (line.note) main.appendChild(createEl("span", { className: "review-line-note", text: "Note: " + line.note }));
  row.appendChild(main);

  const controls = createEl("div", { className: "review-line-controls" });
  const dec = createEl("button", { className: "btn btn-stepper", text: "âˆ’", attrs: { type: "button", "data-action": "review-dec", "aria-label": "Remove one " + line.name } });
  dec.disabled = locked;
  dec.addEventListener("click", function decReview() { changeLineQuantity(index, -1); });
  const qty = createEl("span", { className: "review-line-qty", text: String(line.qty) });
  const inc = createEl("button", { className: "btn btn-stepper", text: "+", attrs: { type: "button", "data-action": "review-inc", "aria-label": "Add one more " + line.name } });
  inc.disabled = locked;
  inc.addEventListener("click", function incReview() { changeLineQuantity(index, 1); });
  controls.appendChild(dec);
  controls.appendChild(qty);
  controls.appendChild(inc);
  row.appendChild(controls);
  row.appendChild(createEl("span", { className: "review-line-price", text: formatMoney((Number(line.unitPrice) || 0) * (Number(line.qty) || 0)) }));
  return row;
}

// Renders the frozen pending payload's lines as static rows (editing locked).
function renderFrozenLines(items) {
  const host = byId("review-lines");
  if (!host) return;
  clearEl(host);
  for (const line of items || []) {
    const row = createEl("div", { className: "review-line is-locked" });
    const main = createEl("div", { className: "review-line-main" });
    main.appendChild(createEl("span", { className: "review-line-name", text: line.name }));
    if (line.modifiers && line.modifiers.length > 0) {
      main.appendChild(createEl("span", { className: "review-line-mods", text: line.modifiers.map(function d(m) { return m.choice; }).join(", ") }));
    }
    if (line.note) main.appendChild(createEl("span", { className: "review-line-note", text: "Note: " + line.note }));
    row.appendChild(main);
    const controls = createEl("div", { className: "review-line-controls" });
    controls.appendChild(createEl("span", { className: "review-line-qty", text: "×" + line.qty }));
    row.appendChild(controls);
    row.appendChild(createEl("span", { className: "review-line-price", text: formatMoney((Number(line.unitPrice) || 0) * (Number(line.qty) || 0)) }));
    host.appendChild(row);
  }
}

// Toggles "Sending…" states on the confirm/retry buttons and the cart bar button.
function syncSendingUI(sending) {
  const confirm = byId("btn-confirm-send");
  if (confirm) {
    confirm.disabled = sending || state.expired;
    confirm.classList.toggle("is-sending", sending);
    if (!state.pending || !state.pending.frozen) {
      confirm.textContent = sending ? "Sending…" : "Confirm & Send to Kitchen";
    }
  }
  const retry = byId("btn-retry-send");
  if (retry) { retry.disabled = sending || state.expired; retry.textContent = sending ? "Retrying…" : "Retry"; }
  updateCartBarButton();
}

// Handles Confirm & Send to Kitchen (fresh frozen payload flow).
async function handleConfirmSend() {
  if (state.sending || state.expired) return;
  // After a definite refusal the pending draft is discarded; a second Confirm must start a fresh key
  // (H3 F-001: it used to return silently, leaving the failed state with no working next action).
  let pending = state.pending;
  if (pending && pending.frozen) return;
  if (!pending) {
    pending = { orderKey: createOrderKey(), orderId: null, frozen: null, savedAt: getServerNow() };
    state.pending = pending;
    savePendingSubmission(state.identity.sessionId, state.seatingId, pending);
  }
  const kitchenNoteEl = byId("review-kitchen-note");
  const kitchenNote = sanitizeText(kitchenNoteEl ? kitchenNoteEl.value : "").slice(0, 200);
  if (state.cart.length === 0) { closeReviewSheet(); return; }
  state.sending = true;
  syncSendingUI(true);
  try {
    // Step 3: allocate the human order number once and persist it immediately.
    if (!pending.orderId) {
      const alloc = await allocateOrderNumber();
      if (!alloc.success) {
        setReviewError(alloc.message || "Could not reserve an order number. Please try again.");
        return;
      }
      pending.orderId = alloc.data.orderId;
      savePendingSubmission(state.identity.sessionId, state.seatingId, pending);
    }
    // Step 4: freeze the payload; retries resend exactly this snapshot.
    const totals = calculateTotals(state.cart);
    const itemsCopy = state.cart.map(function copyLine(line) {
      return {
        itemId: line.itemId,
        name: line.name,
        basePrice: line.basePrice,
        unitPrice: line.unitPrice,
        qty: line.qty,
        modifiers: line.modifiers.map(function copyMod(m) { return { group: m.group, choice: m.choice, priceDelta: m.priceDelta }; }),
        note: line.note
      };
    });
    pending.frozen = {
      orderKey: pending.orderKey,
      orderId: pending.orderId,
      tableId: state.tableId,
      sessionId: state.identity.sessionId,
      seatingId: state.seatingId,
      status: "pending",
      items: itemsCopy,
      subtotal: totals.subtotal,
      taxAmount: totals.taxAmount,
      total: totals.total,
      kitchenNote: kitchenNote
    };
    pending.savedAt = getServerNow();
    state.pending = pending;
    savePendingSubmission(state.identity.sessionId, state.seatingId, pending);
    const result = await submitOrder(pending.frozen);
    await handleSubmitResult(result, pending);
  } catch (error) {
    setReviewError("Not confirmed yet");
    setHidden("btn-retry-send", false);
  } finally {
    state.sending = false;
    syncSendingUI(false);
  }
}

// Applies the outcome of one submitOrder attempt according to Â§12 steps 7–9.
async function handleSubmitResult(result, pending) {
  if (result && result.success) {
    await finishOrderSuccess();
    return;
  }
  const code = result ? result.code : "UNKNOWN";
  if (code === "TIMEOUT") {
    const check = await verifyOrderExists(pending.orderKey);
    if (check === "exists") {
      await finishOrderSuccess();
      return;
    }
    state.confirmedAbsent = check === "absent";
    setReviewError("Not confirmed yet");
    const retry = byId("btn-retry-send");
    if (retry) { retry.hidden = false; retry.disabled = false; }
    renderReviewLines();
    renderCartBar();
    updateCartBarButton();
    return;
  }
  // Definite refusals: no pending survives, the cart stays editable.
  const message = result && result.message ? result.message : "Could not send the order. Please try again.";
  clearPendingSubmission(state.identity.sessionId, state.seatingId);
  state.pending = null;
  state.confirmedAbsent = false;
  setReviewError(message);
  const retry = byId("btn-retry-send");
  if (retry) retry.hidden = true;
  renderReviewLines();
  renderCartBar();
  if (code === "SEATING_EXPIRED") refreshSessionExpiryUI();
}

// Handles Retry: resends the frozen payload with the same orderKey and re-verifies on timeout.
async function handleRetrySend() {
  const pending = state.pending;
  if (!pending || !pending.frozen || state.sending) return;
  if (state.expired) { setReviewError("This session has timed out, please ask staff"); return; }
  state.sending = true;
  state.confirmedAbsent = false;
  syncSendingUI(true);
  try {
    const result = await submitOrder(pending.frozen);
    await handleSubmitResult(result, pending);
  } catch (error) {
    setReviewError("Not confirmed yet");
  } finally {
    state.sending = false;
    syncSendingUI(false);
  }
}

// Success path (Â§12.7): clear cart + pending, close the sheet, show the tracker.
async function finishOrderSuccess() {
  clearCart(state.identity.sessionId, state.seatingId);
  clearPendingSubmission(state.identity.sessionId, state.seatingId);
  state.cart = [];
  state.pending = null;
  state.confirmedAbsent = false;
  state.kitchenNoteDraft = "";
  const sheet = byId("review-sheet");
  if (sheet && sheet.open) sheet.close();
  renderMenu();
  renderCartBar();
  renderTracker();
  announce("Order sent to the kitchen.");
  touchActivity();
}

// Closes the review sheet: removes the draft if nothing was frozen; after a confirmed-absent timeout lets editing resume.
function closeReviewSheet() {
  rememberKitchenNoteDraft();
  const sheet = byId("review-sheet");
  if (sheet && sheet.open) sheet.close();
  finalizeReviewClosed();
}

// Bookkeeping when the review dialog is closed by button, Escape or the X: draft removal or confirmed-absent unlock.
function finalizeReviewClosed() {
  const pending = state.pending;
  if (!pending || state.sending) return;
  if (!pending.frozen) {
    // Never confirmed: drop the draft orderKey; the next Confirm starts fresh.
    clearPendingSubmission(state.identity.sessionId, state.seatingId);
    state.pending = null;
  } else if (state.confirmedAbsent) {
    // The old order is confirmed absent: discard the pending so the next Confirm starts a new key.
    clearPendingSubmission(state.identity.sessionId, state.seatingId);
    state.pending = null;
    state.confirmedAbsent = false;
    state.kitchenNoteDraft = "";
    announce("The earlier attempt was not saved. You can edit your cart and try again.");
  }
  // Otherwise (frozen + ambiguous): keep locked; Begin Order reopens this review.
  renderMenu();
  renderCartBar();
  renderTracker();
}

// Keeps the kitchen note text while the sheet is closed (draft only, not sent).
function rememberKitchenNoteDraft() {
  const el = byId("review-kitchen-note");
  if (el && !el.disabled) state.kitchenNoteDraft = el.value;
}

/* ---------- Tracker rendering ---------- */

// Returns the orders of this seating, oldest first (utils sorts by createdAt then orderId).
function seatingOrders() {
  if (!state.tableId || !state.seatingId) return [];
  return getSeatingOrders(state.orders, state.tableId, state.seatingId);
}

// Renders one order card per order in this seating.
function renderTracker() {
  const host = byId("tracker-list");
  if (!host) return;
  clearEl(host);
  const orders = seatingOrders();
  const empty = byId("tracker-empty");
  if (empty) empty.hidden = orders.length !== 0;
  for (const order of orders) host.appendChild(buildOrderCard(order));
  renderHeaderStatus();
}

// Builds one live order tracker card with steps, ready banner and cancelled state.
function buildOrderCard(order) {
  const card = createEl("article", { className: "order-card", attrs: { "data-order-key": order.orderKey, "data-order-id": order.orderId, "data-status": order.status } });
  const head = createEl("div", { className: "order-card-head" });
  head.appendChild(createEl("span", { className: "order-card-id", text: order.orderId || "Order" }));
  const badge = createEl("span", { className: "badge badge-status order-card-status", text: ORDER_STATUS_LABELS[order.status] || order.status });
  badge.dataset.status = order.status;
  head.appendChild(badge);
  head.appendChild(createEl("span", { className: "order-card-total", text: formatMoney(order.total) }));
  card.appendChild(head);

  if (order.status === "cancelled") {
    card.appendChild(createEl("p", { className: "order-cancelled", text: "Cancelled — this order will not be prepared." }));
  } else {
    const steps = createEl("ol", { className: "order-steps", attrs: { "aria-label": "Order progress" } });
    const flow = [
      { key: "received", label: "Received" },
      { key: "preparing", label: "Preparing" },
      { key: "ready", label: "Ready" },
      { key: "served", label: "Served" }
    ];
    const activeIndex = { pending: 0, preparing: 1, ready: 2, served: 3 }[order.status];
    const current = Number.isInteger(activeIndex) ? activeIndex : 0;
    const terminal = order.status === "served";
    flow.forEach(function addStep(step, index) {
      let cls = "order-step";
      if (terminal || index < current) cls += " is-done";
      if (!terminal && index === current) cls += " is-current";
      const attrs = { "data-step": step.key };
      if (!terminal && index === current) attrs["aria-current"] = "step";
      steps.appendChild(createEl("li", { className: cls, text: step.label, attrs: attrs }));
    });
    card.appendChild(steps);
    if (order.status === "ready") {
      card.appendChild(createEl("p", { className: "ready-banner", text: "Your order is ready! Please collect it from the counter.", attrs: { role: "status" } }));
    }
  }

  // Order lines summary (name × qty, modifiers, note).
  const lines = createEl("div", { className: "order-card-items" });
  for (const line of order.items || []) {
    const row = createEl("div", { className: "order-card-item" });
    const nameWrap = createEl("span", { className: "line-name" });
    nameWrap.appendChild(createEl("span", { className: "qty", text: (line.qty || 1) + "×" }));
    nameWrap.appendChild(document.createTextNode(line.name || line.itemId || "Item"));
    if (line.modifiers && line.modifiers.length > 0) {
      nameWrap.appendChild(createEl("span", { className: "order-card-line-mod", text: line.modifiers.map(function mName(m) { return m.choice; }).join(", ") }));
    }
    if (line.note) nameWrap.appendChild(createEl("span", { className: "order-card-line-note", text: "Note: " + line.note }));
    row.appendChild(nameWrap);
    row.appendChild(createEl("span", { className: "line-total", text: formatMoney((Number(line.unitPrice) || 0) * (Number(line.qty) || 0)) }));
    lines.appendChild(row);
  }
  if (order.kitchenNote) card.appendChild(createEl("p", { className: "order-card-note", text: "Kitchen note: " + order.kitchenNote }));
  card.appendChild(lines);
  return card;
}

// Detects orders that just became ready: announces via live region and (if the guest enabled sound) chimes.
function detectReadyAlerts() {
  const orders = seatingOrders();
  for (const order of orders) {
    const wasKnown = Object.prototype.hasOwnProperty.call(state.seenOrderStatuses, order.orderKey);
    const previous = state.seenOrderStatuses[order.orderKey];
    if (order.status === "ready" && wasKnown && previous !== "ready" && !state.readyAlerted[order.orderKey]) {
      state.readyAlerted[order.orderKey] = true;
      announce("Order " + (order.orderId || "") + " is ready");
      if (state.soundEnabled) playChime();
    }
    state.seenOrderStatuses[order.orderKey] = order.status;
  }
}

// Plays a short Web Audio chime; only ever called after a guest gesture enabled sound.
function playChime() {
  try {
    if (!state.audioContext) return;
    const ctx = state.audioContext;
    if (ctx.state === "suspended") ctx.resume();
    const now = ctx.currentTime;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.18, now + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);
    gain.connect(ctx.destination);
    const osc = ctx.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.setValueAtTime(1175, now + 0.16);
    osc.connect(gain);
    osc.start(now);
    osc.stop(now + 0.6);
  } catch (error) { /* audio blocked or unavailable — banner + live region still inform */ }
}

/* ---------- Waiter calls ---------- */

// Renders the four waiter buttons from WAITER_TYPES.
function renderWaiterButtons() {
  const host = byId("waiter-buttons");
  if (!host) return;
  clearEl(host);
  for (const type of WAITER_TYPES) {
    const button = createEl("button", { className: "btn btn-ghost", text: type.label, attrs: { type: "button", "data-waiter-type": type.id } });
    button.addEventListener("click", function callWaiter() { handleWaiterRequest(type.id, type.label); });
    host.appendChild(button);
  }
}

// Sends a waiter request with the cooldown enforced by sync; reports honest sent / not sent text.
async function handleWaiterRequest(typeId, label) {
  if (!state.seatingId) return;
  if (state.expired) { setText("waiter-message", "This session has timed out, please ask staff"); return; }
  const buttons = document.querySelectorAll("#waiter-buttons button");
  for (const b of buttons) b.disabled = true;
  try {
    const res = await requestWaiter(state.tableId, state.seatingId, typeId);
    if (res.success) {
      setText("waiter-message", "Staff notified: " + label + ".");
      announce("Request sent: " + label);
    } else {
      const prefix = res.code === "COOLDOWN" ? "" : "Not sent: ";
      setText("waiter-message", prefix + (res.message || "Please try again."));
      announce(prefix + (res.message || "Request not sent."));
    }
  } catch (error) {
    setText("waiter-message", "Not sent: could not reach staff. Please try again.");
  } finally {
    for (const b of buttons) b.disabled = state.expired;
  }
}

/* ---------- In-use recovery ---------- */

let lastInUseStatus = null;

// If the in-use view was showing for a table that later becomes free (staff cleared it), re-run entry once.
function maybeRecoverFromInUse(tables) {
  if (!tables || !state.tableId) return;
  const inUse = byId("view-in-use");
  if (!inUse || inUse.hidden) { lastInUseStatus = null; return; }
  const table = tables[state.tableId];
  if (!table) return;
  const available = table.status === "free" || (table.status === "reserved" && table.sessionId === state.identity.sessionId);
  if (available && lastInUseStatus !== null && lastInUseStatus !== "free" && lastInUseStatus !== "reserved-mine") {
    state.entered = false;
    state.entryFailed = false;
    setHidden("view-in-use", true);
    runEntryFlow();
  }
  lastInUseStatus = table.status === "reserved" && table.sessionId === state.identity.sessionId ? "reserved-mine" : table.status;
}

/* ---------- Static listener wiring ---------- */

// Wires every static control exactly once. Dynamic lists attach listeners to their own elements.
function wireStaticListeners() {
  const on = function (id, event, handler) {
    const el = byId(id);
    if (el) el.addEventListener(event, handler);
  };

  on("btn-reset-data", "click", function resetOrReload() {
    const button = byId("btn-reset-data");
    if (button && button.dataset.resetMode === "local") resetLocalData();
    window.location.reload();
  });
  on("btn-entry-retry", "click", function retryEntry() {
    state.entryFailed = false;
    state.entered = false;
    setHidden("entry-error", true);
    setHidden("view-loading", false);
    runEntryFlow();
  });
  on("btn-pick-another", "click", function pickAnother() {
    // T1 O-01: the picker goes to the SAME customer. Dropping ?as=guest2 here made the guest's browser
    // fall back to the default identity and silently resume the owner's session — so keep the suffix.
    const params = new URLSearchParams(window.location.search);
    const asSuffix = params.get("as");
    let target = "./";
    if (asSuffix) {
      const next = new URLSearchParams();
      next.set("as", asSuffix);
      target = "./?" + next.toString();
    }
    window.location.href = target;
  });
  on("btn-start-new-order", "click", async function startNew() {
    // Explicit user action: forget the ended visit hint and reserve a fresh seating.
    const oldHint = getUiHint();
    if (oldHint) discardStaleLocalData(oldHint.seatingId);
    clearUiHint();
    state.entered = false;
    state.entryFailed = false;
    state.seatingId = null;
    state.cart = [];
    state.pending = null;
    state.expired = false;
    state.seenOrderStatuses = {};
    state.readyAlerted = {};
    setHidden("view-closed", true);
    setHidden("view-loading", false);
    await runEntryFlow();
  });

  on("menu-search", "input", function searchInput() { renderMenu(); });

  on("btn-customer-sound", "click", function toggleSound() {
    state.soundEnabled = !state.soundEnabled;
    const button = byId("btn-customer-sound");
    if (button) {
      button.setAttribute("aria-pressed", state.soundEnabled ? "true" : "false");
      button.setAttribute("aria-label", state.soundEnabled ? "Ready-order chime: on. Tap to turn off." : "Ready-order chime: off. Tap to turn on.");
      button.textContent = state.soundEnabled ? "Sound On" : "Sound Off";
      button.classList.toggle("is-pressed", state.soundEnabled);
    }
    if (state.soundEnabled) {
      try {
        const AudioCtor = window.AudioContext || window.webkitAudioContext;
        if (AudioCtor && !state.audioContext) state.audioContext = new AudioCtor();
        if (state.audioContext && state.audioContext.state === "suspended") state.audioContext.resume();
      } catch (error) { /* audio unavailable; banner + live region still work */ }
    }
  });

  on("btn-call-staff", "click", function callStaff() {
    const section = byId("waiter-section");
    if (!section) return;
    section.scrollIntoView({ behavior: "smooth", block: "start" });
    const first = document.querySelector("#waiter-buttons button");
    if (first) first.focus({ preventScroll: true });
  });

  on("btn-order-more", "click", function orderMore() {
    const menu = byId("menu-area");
    if (menu) menu.scrollIntoView({ behavior: "smooth", block: "start" });
    const search = byId("menu-search");
    if (search) search.focus({ preventScroll: true });
  });

  // Item sheet controls.
  on("item-sheet-close", "click", closeItemSheet);
  on("item-sheet-close-x", "click", closeItemSheet);
  on("item-add-btn", "click", handleItemAdd);
  on("item-qty-dec", "click", function qtyDown() {
    if (!state.itemDraft) return;
    state.itemDraft.qty = Math.max(1, state.itemDraft.qty - 1);
    setText("item-qty", String(state.itemDraft.qty));
    updateItemSheetPrice();
  });
  on("item-qty-inc", "click", function qtyUp() {
    if (!state.itemDraft) return;
    if (state.itemDraft.qty >= 20) { setText("item-sheet-message", "Maximum quantity is 20."); return; }
    state.itemDraft.qty += 1;
    setText("item-qty", String(state.itemDraft.qty));
    updateItemSheetPrice();
  });
  on("item-note", "input", function noteCount() {
    const note = byId("item-note");
    if (note) setText("item-note-count", Math.min(100, note.value.length) + "/100");
  });
  const itemSheet = byId("item-sheet");
  if (itemSheet) {
    itemSheet.addEventListener("close", function onItemClose() { state.itemDraft = null; });
    itemSheet.addEventListener("cancel", function onItemCancel() { state.itemDraft = null; });
  }

  // Review sheet controls.
  on("review-close", "click", closeReviewSheet);
  on("review-close-x", "click", closeReviewSheet);
  on("btn-confirm-send", "click", handleConfirmSend);
  on("btn-retry-send", "click", handleRetrySend);
  on("review-kitchen-note", "input", function kitchenCount() {
    const el = byId("review-kitchen-note");
    if (el) { setText("review-kitchen-note-count", Math.min(200, el.value.length) + "/200"); state.kitchenNoteDraft = el.value; }
  });
  const reviewSheet = byId("review-sheet");
  if (reviewSheet) {
    reviewSheet.addEventListener("close", finalizeReviewClosed);
    reviewSheet.addEventListener("cancel", rememberKitchenNoteDraft);
  }

  on("btn-begin-order", "click", handleBeginOrder);
  window.addEventListener("beforeunload", function cleanup() {
    if (state.tickHandle) window.clearInterval(state.tickHandle);
  });
}

/* ---------- Boot ---------- */

// The module is deferred by default, so the static DOM already exists; run init and report unexpected failures.
init().catch(function failed(error) {
  console.error("TableTap customer init failed:", error);
  showDataError({ error: "CLIENT_INIT_FAILED", message: "Something went wrong while starting the page. Reload to try again." });
});
