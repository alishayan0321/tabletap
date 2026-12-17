/**
 * TableTap sync layer: the only module that touches localStorage, BroadcastChannel, Web Locks and Firebase.
 * Exports initSync, getSyncMode, getCurrentIdentity, table/order/waiter writes, watchers, staff auth and cart/pending persistence.
 * Local Mode keeps one JSON document under "tabletap:v1:db" and never loads Firebase.
 * Cloud Mode dynamically imports the pinned Firebase 11.10.0 SDK, signs customers in anonymously and staff in on a separate named app.
 * It never falls back from Cloud Mode to Local Mode at runtime, and it never touches the DOM.
 */

import { CONFIG } from "./config.js";

// ---------------------------------------------------------------------------
// Fixed names, keys and small lookup tables
// ---------------------------------------------------------------------------

// The pinned Firebase SDK version loaded from the official CDN only inside initCloud().
const FIREBASE_VERSION = "11.10.0";
// The single localStorage key holding the Local Mode database document.
const DB_STORAGE_KEY = "tabletap:v1:db";
// The localStorage key holding the default customer identity.
const SESSION_KEY = "tabletap:v1:sessionId";
// The prefix for a separate "?as=guest2" customer identity.
const SESSION_AS_PREFIX = "tabletap:v1:sessionId:";
// The localStorage key holding the Local Mode staff convenience flag.
const STAFF_KEY = "tabletap:v1:staff";
// The prefixes for per-visit cart and pending-submission persistence.
const CART_PREFIX = "tabletap:v1:cart:";
const PENDING_PREFIX = "tabletap:v1:pending:";
// The Web Lock name used to serialise Local Mode read-modify-write changes.
const DB_LOCK_NAME = "tabletap-db";
// The BroadcastChannel name used to tell other tabs that the local database changed.
const DB_CHANNEL_NAME = "tabletap-db";
// At most one table touch is written per table in this many milliseconds.
const TOUCH_THROTTLE_MS = 60 * 1000;
// The second Firebase app name reserved for the counter page so staff login never replaces a customer identity.
const COUNTER_APP_NAME = "tabletap-counter";
// The only customer waiter request types.
const WAITER_TYPES = ["water", "bill", "napkins", "help"];
// The statuses a staff member may move an order to with setOrderStatus.
const STAFF_NEXT_STATUSES = ["preparing", "ready", "served", "cancelled"];
// The order statuses that still count as unfinished when a table is cleared.
const UNFINISHED_ORDER_STATUSES = ["pending", "preparing", "ready"];
// The complete allowed order transition map used by setOrderStatus.
const ALLOWED_NEXT_STATUS = {
  pending: ["preparing", "cancelled"],
  preparing: ["ready"],
  ready: ["served"],
  served: [],
  cancelled: []
};
// Object keys that must never be used as database keys.
const FORBIDDEN_KEYS = ["__proto__", "constructor", "prototype"];
// The regular expression an order key must match.
const ORDER_KEY_PATTERN = /^[A-Za-z0-9_-]+$/;
// The message shown when Local Mode data cannot be read or written.
const CORRUPT_LOCAL_MESSAGE = "Saved local data is unreadable.";
// Reusable exact messages frozen by the contract.
const MSG_SEATING_CLOSED = "This session has closed, please ask staff";
const MSG_SEATING_EXPIRED = "This session has timed out, please ask staff";
const MSG_NOT_CONFIRMED = "Not confirmed yet";
const MSG_INVALID_TABLE_OR_CUSTOMER = "Invalid table or customer";

// ---------------------------------------------------------------------------
// In-memory state shared by all functions in this module
// ---------------------------------------------------------------------------

// The active backend mode: null before initSync, then "local" or "cloud" forever.
let mode = null;
// The fixed page role: null before initSync, then "customer" or "counter".
let role = null;
// The single promise returned by every initSync() call.
let initPromise = null;
// The current customer or staff identity. Never read from storage in Cloud Mode.
let identity = { sessionId: null, isStaff: false };
// The "?as=" suffix read once during Local Mode init, or null for the default identity.
let asSuffix = null;
// All live watcher callbacks, grouped by data kind.
const listeners = {
  tables: new Set(),
  orders: new Set(),
  connection: new Set()
};
// The latest normalized snapshots, or null when a kind has no snapshot yet.
const lastSnapshot = {
  tables: null,
  orders: null,
  connection: null
};
// In-flight order submission promises keyed by orderKey, used for single-flight joins.
const pendingOrderAttempts = new Map();
// Last successful touch time per tableId on this client, used for the 60 second throttle.
const lastTouchByTable = new Map();
// Local Mode BroadcastChannel instance, when the browser provides one.
let localChannel = null;
// Whether the storage and channel listeners have been bound for Local Mode.
let localEventsBound = false;
// The exact JSON text last read or written by this tab, used to ignore duplicate cross-tab notices.
let lastLocalRawJson = null;
// Whether Local Mode is currently showing the corrupt-data state.
let localCorrupt = false;
// The fallback promise chain used as a mutex when navigator.locks is unavailable.
let localPromiseChain = Promise.resolve();
// The Cloud Mode SDK, app instances, auth, database and listener bookkeeping.
const cloud = {
  appModule: null,
  authModule: null,
  dbModule: null,
  app: null,
  auth: null,
  db: null,
  api: null,
  unsubscribers: [],
  token: 0,
  attached: false,
  tablesFirst: true,
  ordersFirst: true
};
// The server clock offset in milliseconds reported by Firebase .info/serverTimeOffset.
let serverTimeOffset = 0;

// ---------------------------------------------------------------------------
// Result builders and small generic helpers
// ---------------------------------------------------------------------------

// Builds the standard successful result envelope with data attached.
function okResult(data) {
  return { success: true, data: data };
}

// Builds the standard expected-failure envelope with a machine code and a human message.
function failResult(code, message) {
  return { success: false, code: code, message: message };
}

// Returns true when a value is an ordinary object (not null and not an array).
function isPlainObject(value) {
  return typeof value === "object" && value !== null && Array.isArray(value) === false;
}

// Returns true when an object has its own property with the given key, so prototype keys never count.
function hasOwn(object, key) {
  return Object.prototype.hasOwnProperty.call(object, key);
}

// Returns true when a value is a safe identifier string (non-empty, no spaces, not a prototype key).
function isSafeName(value, maxLength) {
  if (typeof value !== "string") return false;
  if (value.length < 1 || value.length > maxLength) return false;
  if (FORBIDDEN_KEYS.indexOf(value) !== -1) return false;
  return ORDER_KEY_PATTERN.test(value);
}

// Returns true when tableId is exactly "t1" through "tN" for CONFIG.TOTAL_TABLES.
function isValidTableId(tableId) {
  if (typeof tableId !== "string") return false;
  const total = Number(CONFIG.TOTAL_TABLES) || 12;
  for (let number = 1; number <= total; number++) {
    if (tableId === "t" + number) return true;
  }
  return false;
}

// Builds the ordered list of all valid table ids, for example ["t1", "t2", ...].
function getAllTableIds() {
  const ids = [];
  const total = Number(CONFIG.TOTAL_TABLES) || 12;
  for (let number = 1; number <= total; number++) {
    ids.push("t" + number);
  }
  return ids;
}

// Returns the human table number for a table id ("t4" gives 4), or null when it is not valid.
function tableNumberFromId(tableId) {
  if (!isValidTableId(tableId)) return null;
  return Number(tableId.slice(1));
}

// Returns the exact "currently in use" message for a table id.
function tableTakenMessage(tableId) {
  return "Table " + tableNumberFromId(tableId) + " is currently in use";
}

// Returns true when an order key is a string of allowed characters and safe to use as a key.
function isValidOrderKey(orderKey) {
  return isSafeName(orderKey, 64);
}

// Returns the placeholder configuration check: any Firebase value equal to REPLACE_ME means Local Mode.
function isLocalFirebaseConfig() {
  const firebaseConfig = CONFIG ? CONFIG.FIREBASE : null;
  if (!isPlainObject(firebaseConfig)) return true;
  const keys = Object.keys(firebaseConfig);
  for (let index = 0; index < keys.length; index++) {
    if (firebaseConfig[keys[index]] === "REPLACE_ME") return true;
  }
  return false;
}

// Generates a random identifier with crypto.getRandomValues when available, else with timestamp and Math.random.
function randomId() {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    cryptoObject.getRandomValues(bytes);
    let hex = "";
    for (let index = 0; index < bytes.length; index++) {
      hex += bytes[index].toString(16).padStart(2, "0");
    }
    return hex;
  }
  return Date.now().toString(36) + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

// Returns the idle limit in milliseconds after which a seating has expired.
function seatingIdleLimitMs() {
  const hours = Number(CONFIG.SEATING_IDLE_HOURS);
  return (Number.isFinite(hours) ? hours : 3) * 3600 * 1000;
}

// Returns true when a stored table record is reserved but its last activity is older than the idle limit.
function isStoredTableExpired(tableRecord, now) {
  if (!isPlainObject(tableRecord)) return false;
  if (tableRecord.status !== "reserved") return false;
  let last = Number(tableRecord.lastActivityAt);
  if (!Number.isFinite(last)) last = Number(tableRecord.reservedAt);
  if (!Number.isFinite(last)) return false;
  return now - last > seatingIdleLimitMs();
}

// ---------------------------------------------------------------------------
// localStorage wrappers: every access is guarded so private or full storage never crashes the app
// ---------------------------------------------------------------------------

// Reads a string from localStorage, returning null when the key is missing or storage is unavailable.
function storageGet(key) {
  try {
    const storage = globalThis.localStorage;
    if (!storage || typeof storage.getItem !== "function") return null;
    const value = storage.getItem(key);
    return value === undefined ? null : value;
  } catch (error) {
    return null;
  }
}

// Writes a string to localStorage and returns true on success, false when the write was refused.
function storageSet(key, value) {
  try {
    const storage = globalThis.localStorage;
    if (!storage || typeof storage.setItem !== "function") return false;
    storage.setItem(key, value);
    return true;
  } catch (error) {
    return false;
  }
}

// Removes a localStorage key and returns true when the removal did not throw.
function storageRemove(key) {
  try {
    const storage = globalThis.localStorage;
    if (!storage || typeof storage.removeItem !== "function") return false;
    storage.removeItem(key);
    return true;
  } catch (error) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Data-shape normalizers: snapshots always contain fresh objects with every expected field
// ---------------------------------------------------------------------------

// Normalizes one waiter record to { type, requestedAt, acknowledgedAt } or null when there is no call.
function normalizeWaiter(rawWaiter) {
  if (!isPlainObject(rawWaiter)) return null;
  if (typeof rawWaiter.type !== "string" || rawWaiter.type.length === 0) return null;
  let requestedAt = null;
  if (Number.isFinite(rawWaiter.requestedAt)) requestedAt = rawWaiter.requestedAt;
  let acknowledgedAt = null;
  if (Number.isFinite(rawWaiter.acknowledgedAt)) acknowledgedAt = rawWaiter.acknowledgedAt;
  return { type: rawWaiter.type, requestedAt: requestedAt, acknowledgedAt: acknowledgedAt };
}

// Normalizes one stored table record for callbacks; a missing record becomes a free table with null fields.
function normalizeTableRecord(tableId, rawRecord) {
  const normalized = {
    tableId: tableId,
    status: "free",
    sessionId: null,
    seatingId: null,
    reservedAt: null,
    lastActivityAt: null,
    waiter: null
  };
  if (!isPlainObject(rawRecord)) return normalized;
  if (rawRecord.status === "reserved" || rawRecord.status === "clearing" || rawRecord.status === "free") {
    normalized.status = rawRecord.status;
  }
  if (typeof rawRecord.sessionId === "string") normalized.sessionId = rawRecord.sessionId;
  if (typeof rawRecord.seatingId === "string") normalized.seatingId = rawRecord.seatingId;
  if (Number.isFinite(rawRecord.reservedAt)) normalized.reservedAt = rawRecord.reservedAt;
  if (Number.isFinite(rawRecord.lastActivityAt)) normalized.lastActivityAt = rawRecord.lastActivityAt;
  normalized.waiter = normalizeWaiter(rawRecord.waiter);
  return normalized;
}

// Normalizes the whole tables map so it always contains t1 through t12 in order.
function normalizeTables(rawTables) {
  const normalized = {};
  const ids = getAllTableIds();
  for (let index = 0; index < ids.length; index++) {
    const tableId = ids[index];
    let rawRecord = null;
    if (isPlainObject(rawTables) && hasOwn(rawTables, tableId)) rawRecord = rawTables[tableId];
    normalized[tableId] = normalizeTableRecord(tableId, rawRecord);
  }
  return normalized;
}

// Makes a fresh deep copy of a normalized tables map for one watcher callback.
function cloneTables(tables) {
  const copy = {};
  const ids = getAllTableIds();
  for (let index = 0; index < ids.length; index++) {
    const tableId = ids[index];
    copy[tableId] = normalizeTableRecord(tableId, tables[tableId]);
  }
  return copy;
}

// Copies one order line, including its modifier objects, so callers cannot mutate internal data.
function normalizeOrderLine(rawLine) {
  const line = isPlainObject(rawLine) ? rawLine : {};
  const modifiers = [];
  if (Array.isArray(line.modifiers)) {
    for (let index = 0; index < line.modifiers.length; index++) {
      const rawModifier = line.modifiers[index];
      if (!isPlainObject(rawModifier)) continue;
      modifiers.push({
        group: rawModifier.group,
        choice: rawModifier.choice,
        priceDelta: rawModifier.priceDelta
      });
    }
  }
  return {
    itemId: line.itemId,
    name: line.name,
    basePrice: line.basePrice,
    unitPrice: line.unitPrice,
    qty: line.qty,
    modifiers: modifiers,
    note: typeof line.note === "string" ? line.note : ""
  };
}

// Normalizes one stored or snapshot order, filling omitted fields with their documented defaults.
function normalizeOrderRecord(orderKey, rawOrder) {
  const raw = isPlainObject(rawOrder) ? rawOrder : {};
  const items = [];
  if (Array.isArray(raw.items)) {
    for (let index = 0; index < raw.items.length; index++) {
      items.push(normalizeOrderLine(raw.items[index]));
    }
  }
  return {
    orderKey: typeof raw.orderKey === "string" ? raw.orderKey : orderKey,
    orderId: typeof raw.orderId === "string" ? raw.orderId : "",
    tableId: typeof raw.tableId === "string" ? raw.tableId : "",
    sessionId: typeof raw.sessionId === "string" ? raw.sessionId : "",
    seatingId: typeof raw.seatingId === "string" ? raw.seatingId : "",
    status: typeof raw.status === "string" ? raw.status : "pending",
    items: items,
    subtotal: Number.isFinite(raw.subtotal) ? raw.subtotal : 0,
    taxAmount: Number.isFinite(raw.taxAmount) ? raw.taxAmount : 0,
    total: Number.isFinite(raw.total) ? raw.total : 0,
    kitchenNote: typeof raw.kitchenNote === "string" ? raw.kitchenNote : "",
    createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : null,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : null,
    servedAt: Number.isFinite(raw.servedAt) ? raw.servedAt : null,
    cancelledAt: Number.isFinite(raw.cancelledAt) ? raw.cancelledAt : null
  };
}

// Normalizes an orders map keyed by orderKey, skipping unsafe keys and non-object values.
function normalizeOrderMap(rawOrders) {
  const normalized = {};
  if (!isPlainObject(rawOrders)) return normalized;
  const keys = Object.keys(rawOrders);
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (FORBIDDEN_KEYS.indexOf(key) !== -1) continue;
    const rawOrder = rawOrders[key];
    if (!isPlainObject(rawOrder)) continue;
    normalized[key] = normalizeOrderRecord(key, rawOrder);
  }
  return normalized;
}

// Makes a fresh deep copy of a normalized orders map for one watcher callback.
function cloneOrders(orders) {
  const copy = {};
  if (!isPlainObject(orders)) return copy;
  const keys = Object.keys(orders);
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    copy[key] = normalizeOrderRecord(key, orders[key]);
  }
  return copy;
}

// ---------------------------------------------------------------------------
// Listener bookkeeping and snapshot emission
// ---------------------------------------------------------------------------

// Calls one watcher callback inside try/catch so a broken listener cannot stop the others.
function safeCall(callback, args) {
  try {
    callback.apply(null, args);
  } catch (error) {
    console.error("TableTap sync watcher callback failed:", error);
  }
}

// Sends a fresh tables snapshot to every tables watcher and marks whether this is its first snapshot.
function emitTables(tables, initial) {
  const options = { initial: initial === true };
  const callbacks = Array.from(listeners.tables);
  for (let index = 0; index < callbacks.length; index++) {
    safeCall(callbacks[index], [cloneTables(tables), options]);
  }
}

// Sends a fresh orders snapshot to every orders watcher and marks whether this is its first snapshot.
function emitOrders(orders, initial) {
  const options = { initial: initial === true };
  const callbacks = Array.from(listeners.orders);
  for (let index = 0; index < callbacks.length; index++) {
    safeCall(callbacks[index], [cloneOrders(orders), options]);
  }
}

// Sends a connection status string to every connection watcher with the given initial flag.
function emitConnection(status, initial) {
  const options = { initial: initial === true };
  const callbacks = Array.from(listeners.connection);
  for (let index = 0; index < callbacks.length; index++) {
    safeCall(callbacks[index], [status, options]);
  }
}

// Records the very first known connection status and tells existing watchers it is their initial value.
function setInitialConnection(status) {
  lastSnapshot.connection = status;
  emitConnection(status, true);
}

// Changes the connection status after init and notifies watchers only when it actually changed.
function updateConnectionStatus(status) {
  if (lastSnapshot.connection === status) return;
  lastSnapshot.connection = status;
  emitConnection(status, false);
}

// Builds an idempotent unsubscribe function that removes one callback from a listener set.
function makeUnsubscribe(set, callback) {
  let removed = false;
  return function unsubscribe() {
    if (removed) return;
    removed = true;
    set.delete(callback);
  };
}

// ---------------------------------------------------------------------------
// Local Mode storage: parse, seed, persist, broadcast and react to other tabs
// ---------------------------------------------------------------------------

// Creates a brand new empty Local Mode database document.
function freshLocalDb() {
  return { tables: {}, orders: {}, meta: { orderCounter: 1000 } };
}

// Parses Local Mode database text and returns the plain object, or null when the document is corrupt.
function parseStoredDb(rawJson) {
  if (typeof rawJson !== "string") return null;
  let parsed;
  try {
    parsed = JSON.parse(rawJson);
  } catch (error) {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  if (hasOwn(parsed, "tables") && !isPlainObject(parsed.tables)) return null;
  if (hasOwn(parsed, "orders") && !isPlainObject(parsed.orders)) return null;
  if (hasOwn(parsed, "meta") && !isPlainObject(parsed.meta)) return null;
  return parsed;
}

// Fills missing top-level sections of a validated document so callers can read them safely.
function prepareLocalDb(parsed) {
  const db = parsed;
  if (!isPlainObject(db.tables)) db.tables = {};
  if (!isPlainObject(db.orders)) db.orders = {};
  if (!isPlainObject(db.meta)) db.meta = {};
  return db;
}

// Reads tabletap:v1:db and reports whether it is missing, valid, or corrupt.
function readLocalDoc() {
  const rawJson = storageGet(DB_STORAGE_KEY);
  if (rawJson === null) return { status: "missing", db: null, rawJson: null };
  const parsed = parseStoredDb(rawJson);
  if (parsed === null) return { status: "corrupt", db: null, rawJson: rawJson };
  return { status: "ok", db: prepareLocalDb(parsed), rawJson: rawJson };
}

// Reads the database for a mutating Local Mode operation; corrupt data is flagged and refused.
function loadLocalDbForWrite() {
  const doc = readLocalDoc();
  if (doc.status === "corrupt") {
    markLocalStateCorrupt();
    return { ok: false, db: null };
  }
  if (doc.status === "missing") return { ok: true, db: freshLocalDb() };
  return { ok: true, db: doc.db };
}

// Switches this tab into the corrupt-data state and tells watchers about the error.
function markLocalStateCorrupt() {
  localCorrupt = true;
  lastLocalRawJson = null;
  lastSnapshot.tables = normalizeTables({});
  lastSnapshot.orders = {};
  emitTables(lastSnapshot.tables, false);
  emitOrders(lastSnapshot.orders, false);
  updateConnectionStatus("error");
}

// Persists a Local Mode document, remembers its text, posts the cross-tab notice and notifies own watchers.
function saveLocalDbAndNotify(db) {
  const json = JSON.stringify(db);
  if (!storageSet(DB_STORAGE_KEY, json)) return false;
  lastLocalRawJson = json;
  localCorrupt = false;
  lastSnapshot.tables = normalizeTables(db.tables);
  lastSnapshot.orders = normalizeOrderMap(db.orders);
  postDbChanged();
  emitTables(lastSnapshot.tables, false);
  emitOrders(lastSnapshot.orders, false);
  return true;
}

// Tells other tabs through BroadcastChannel that the local database changed; a missing channel is fine.
function postDbChanged() {
  if (!localChannel) return;
  try {
    if (typeof localChannel.postMessage === "function") {
      localChannel.postMessage({ type: "db-changed" });
    }
  } catch (error) {
    // A closed or unsupported channel is ignored; the storage event is the fallback.
  }
}

// Reloads the Local Mode document after another tab reported a change and emits fresh snapshots.
function refreshLocalFromStorage() {
  if (mode !== "local") return;
  const rawJson = storageGet(DB_STORAGE_KEY);
  if (rawJson === null) {
    if (lastLocalRawJson === null && localCorrupt === false) return;
    lastLocalRawJson = null;
    localCorrupt = false;
    lastSnapshot.tables = normalizeTables({});
    lastSnapshot.orders = {};
    emitTables(lastSnapshot.tables, false);
    emitOrders(lastSnapshot.orders, false);
    updateConnectionStatus("local");
    return;
  }
  if (rawJson === lastLocalRawJson && localCorrupt === false) return;
  const parsed = parseStoredDb(rawJson);
  if (parsed === null) {
    markLocalStateCorrupt();
    return;
  }
  const db = prepareLocalDb(parsed);
  lastLocalRawJson = rawJson;
  localCorrupt = false;
  lastSnapshot.tables = normalizeTables(db.tables);
  lastSnapshot.orders = normalizeOrderMap(db.orders);
  emitTables(lastSnapshot.tables, false);
  emitOrders(lastSnapshot.orders, false);
  updateConnectionStatus("local");
}

// Handles a window "storage" event for the local database key and reloads the snapshot.
function handleStorageEvent(event) {
  if (mode !== "local") return;
  if (!event) return;
  if (event.key === DB_STORAGE_KEY || event.key === null) {
    refreshLocalFromStorage();
  }
}

// Handles a BroadcastChannel message telling this tab that another tab changed the database.
function handleChannelMessage(event) {
  if (mode !== "local") return;
  if (!event || !event.data || event.data.type !== "db-changed") return;
  refreshLocalFromStorage();
}

// Binds storage and BroadcastChannel listeners once during Local Mode init.
function bindLocalEvents() {
  if (localEventsBound) return;
  localEventsBound = true;
  try {
    const windowObject = globalThis.window;
    if (windowObject && typeof windowObject.addEventListener === "function") {
      windowObject.addEventListener("storage", handleStorageEvent);
    }
  } catch (error) {
    // Storage events are only a fallback notification; ignore environments without window.
  }
  try {
    const Channel = globalThis.BroadcastChannel;
    if (typeof Channel === "function") {
      localChannel = new Channel(DB_CHANNEL_NAME);
      if (typeof localChannel.addEventListener === "function") {
        localChannel.addEventListener("message", handleChannelMessage);
      } else if (localChannel && "onmessage" in localChannel) {
        localChannel.onmessage = handleChannelMessage;
      }
    }
  } catch (error) {
    localChannel = null;
  }
}

// ---------------------------------------------------------------------------
// Local identity and lock helper
// ---------------------------------------------------------------------------

// Reads the optional "?as=guest2" suffix from location.search, returning null when absent or invalid.
function readAsSuffix() {
  try {
    const locationObject = globalThis.location;
    if (!locationObject || typeof locationObject.search !== "string") return null;
    const params = new URLSearchParams(locationObject.search);
    const rawSuffix = params.get("as");
    if (typeof rawSuffix !== "string") return null;
    if (/^[A-Za-z0-9_-]{1,24}$/.test(rawSuffix) === false) return null;
    return rawSuffix;
  } catch (error) {
    return null;
  }
}

// Loads or creates the persistent Local Mode customer identity and reads the saved staff flag.
function setupLocalIdentity() {
  asSuffix = readAsSuffix();
  const identityKey = asSuffix ? SESSION_AS_PREFIX + asSuffix : SESSION_KEY;
  let sessionId = storageGet(identityKey);
  if (typeof sessionId !== "string" || sessionId.length === 0) {
    sessionId = "s_" + randomId();
    storageSet(identityKey, sessionId);
  }
  identity = {
    sessionId: sessionId,
    isStaff: storageGet(STAFF_KEY) === "true"
  };
}

// Runs a Local Mode read-modify-write task under the "tabletap-db" Web Lock, or under an in-module promise chain if locks are unavailable.
function withLocalLock(task) {
  const navigatorObject = globalThis.navigator;
  const locks = navigatorObject && navigatorObject.locks && typeof navigatorObject.locks.request === "function"
    ? navigatorObject.locks
    : null;
  if (locks) {
    return locks.request(DB_LOCK_NAME, async function lockedTask() {
      return await task();
    });
  }
  const run = localPromiseChain.then(function runWhenPreviousSettled() {
    return task();
  });
  localPromiseChain = run.then(function rememberSuccess() {
    return undefined;
  }, function rememberFailure() {
    return undefined;
  });
  return run;
}

// ---------------------------------------------------------------------------
// Local Mode mutations
// ---------------------------------------------------------------------------

// Reserves a table in Local Mode under the lock, resuming an existing reservation held by the same session.
async function reserveTableLocal(tableId, sessionId, seatingId) {
  try {
    return await withLocalLock(async function reserveUnderLock() {
      const loaded = loadLocalDbForWrite();
      if (!loaded.ok) return failResult("UNKNOWN", CORRUPT_LOCAL_MESSAGE);
      const db = loaded.db;
      const existing = hasOwn(db.tables, tableId) ? db.tables[tableId] : null;
      if (isPlainObject(existing)) {
        if (existing.status === "reserved" && existing.sessionId === sessionId) {
          return okResult({ table: normalizeTableRecord(tableId, existing), resumed: true });
        }
        if (existing.status !== "reserved" && existing.status !== "free" && existing.status !== undefined) {
          return failResult("TABLE_TAKEN", tableTakenMessage(tableId));
        }
        if (existing.status === "reserved") {
          return failResult("TABLE_TAKEN", tableTakenMessage(tableId));
        }
      }
      const now = getServerNow();
      const record = {
        status: "reserved",
        sessionId: sessionId,
        seatingId: seatingId,
        reservedAt: now,
        lastActivityAt: now
      };
      db.tables[tableId] = record;
      if (!saveLocalDbAndNotify(db)) return failResult("UNKNOWN", "Could not save the reservation on this device.");
      return okResult({ table: normalizeTableRecord(tableId, record), resumed: false });
    });
  } catch (error) {
    console.error("TableTap reserveTable failed:", error);
    return failResult("UNKNOWN", "Could not reserve the table. Please try again.");
  }
}

// Records throttled table activity in Local Mode after checking ownership and expiry under the lock.
async function touchTableLocal(tableId, sessionId, seatingId) {
  try {
    const before = getServerNow();
    const previousBefore = lastTouchByTable.get(tableId);
    if (previousBefore !== undefined && before - previousBefore < TOUCH_THROTTLE_MS) {
      return okResult({ throttled: true });
    }
    return await withLocalLock(async function touchUnderLock() {
      const loaded = loadLocalDbForWrite();
      if (!loaded.ok) return failResult("UNKNOWN", CORRUPT_LOCAL_MESSAGE);
      const db = loaded.db;
      const table = hasOwn(db.tables, tableId) ? db.tables[tableId] : null;
      if (!isPlainObject(table) || table.status !== "reserved" || table.sessionId !== sessionId || table.seatingId !== seatingId) {
        return failResult("SEATING_CLOSED", MSG_SEATING_CLOSED);
      }
      const now = getServerNow();
      const previous = lastTouchByTable.get(tableId);
      if (previous !== undefined && now - previous < TOUCH_THROTTLE_MS) {
        return okResult({ throttled: true });
      }
      if (isStoredTableExpired(table, now)) return failResult("SEATING_EXPIRED", MSG_SEATING_EXPIRED);
      table.lastActivityAt = now;
      if (!saveLocalDbAndNotify(db)) return failResult("UNKNOWN", "Could not save activity on this device.");
      lastTouchByTable.set(tableId, now);
      return okResult({ throttled: false, table: normalizeTableRecord(tableId, table) });
    });
  } catch (error) {
    console.error("TableTap touchTable failed:", error);
    return failResult("UNKNOWN", "Could not update table activity. Please try again.");
  }
}

// Checks a Local Mode order payload against the stored table and, when valid, creates the order exactly once.
async function submitOrderLocal(orderData, orderId) {
  return await withLocalLock(async function submitUnderLock() {
    const loaded = loadLocalDbForWrite();
    if (!loaded.ok) return failResult("UNKNOWN", CORRUPT_LOCAL_MESSAGE);
    const db = loaded.db;
    const table = hasOwn(db.tables, orderData.tableId) ? db.tables[orderData.tableId] : null;
    if (!isPlainObject(table) || table.status !== "reserved" || table.sessionId !== orderData.sessionId || table.seatingId !== orderData.seatingId) {
      return failResult("SEATING_CLOSED", MSG_SEATING_CLOSED);
    }
    const now = getServerNow();
    if (isStoredTableExpired(table, now)) return failResult("SEATING_EXPIRED", MSG_SEATING_EXPIRED);
    if (hasOwn(db.orders, orderData.orderKey) && isPlainObject(db.orders[orderData.orderKey])) {
      const existing = normalizeOrderRecord(orderData.orderKey, db.orders[orderData.orderKey]);
      return okResult({ orderKey: orderData.orderKey, orderId: existing.orderId, status: existing.status, order: existing });
    }
    const record = {
      orderKey: orderData.orderKey,
      orderId: orderId,
      tableId: orderData.tableId,
      sessionId: orderData.sessionId,
      seatingId: orderData.seatingId,
      status: "pending",
      items: orderData.items,
      subtotal: orderData.subtotal,
      taxAmount: orderData.taxAmount,
      total: orderData.total,
      kitchenNote: orderData.kitchenNote,
      createdAt: now,
      updatedAt: now
    };
    db.orders[orderData.orderKey] = record;
    table.lastActivityAt = now;
    if (!saveLocalDbAndNotify(db)) return failResult("UNKNOWN", "Could not save the order on this device.");
    const normalized = normalizeOrderRecord(orderData.orderKey, record);
    return okResult({ orderKey: normalized.orderKey, orderId: normalized.orderId, status: normalized.status, order: normalized });
  });
}

// Allocates the next Local Mode order number under the lock and returns TT-1001 style ids.
async function allocateOrderNumberLocal() {
  try {
    return await withLocalLock(async function allocateUnderLock() {
      const loaded = loadLocalDbForWrite();
      if (!loaded.ok) return failResult("UNKNOWN", CORRUPT_LOCAL_MESSAGE);
      const db = loaded.db;
      const storedCounter = db.meta.orderCounter;
      const base = typeof storedCounter === "number" && Number.isFinite(storedCounter) ? storedCounter : 1000;
      const next = base + 1;
      db.meta.orderCounter = next;
      if (!saveLocalDbAndNotify(db)) return failResult("UNKNOWN", "Could not allocate an order number.");
      const orderId = "TT-" + String(next).padStart(4, "0");
      return okResult({ orderId: orderId, orderNumber: next });
    });
  } catch (error) {
    console.error("TableTap allocateOrderNumber failed:", error);
    return failResult("UNKNOWN", "Could not allocate an order number.");
  }
}

// Moves an order along the allowed Local Mode staff transitions and records timestamps.
async function setOrderStatusLocal(orderKey, nextStatus) {
  try {
    return await withLocalLock(async function transitionUnderLock() {
      const loaded = loadLocalDbForWrite();
      if (!loaded.ok) return failResult("UNKNOWN", CORRUPT_LOCAL_MESSAGE);
      const db = loaded.db;
      if (!hasOwn(db.orders, orderKey) || !isPlainObject(db.orders[orderKey])) {
        return failResult("UNKNOWN", "Order not found");
      }
      const rawOrder = db.orders[orderKey];
      const fromStatus = rawOrder.status;
      if (!hasOwn(ALLOWED_NEXT_STATUS, fromStatus) || ALLOWED_NEXT_STATUS[fromStatus].indexOf(nextStatus) === -1) {
        return failResult("BAD_TRANSITION", "Cannot move order from " + fromStatus + " to " + nextStatus + ".");
      }
      const now = getServerNow();
      rawOrder.status = nextStatus;
      rawOrder.updatedAt = now;
      if (nextStatus === "served") rawOrder.servedAt = now;
      if (nextStatus === "cancelled") rawOrder.cancelledAt = now;
      db.orders[orderKey] = rawOrder;
      if (!saveLocalDbAndNotify(db)) return failResult("UNKNOWN", "Could not save the order on this device.");
      return okResult({ order: normalizeOrderRecord(orderKey, rawOrder) });
    });
  } catch (error) {
    console.error("TableTap setOrderStatus failed:", error);
    return failResult("UNKNOWN", "Could not update the order status. Please try again.");
  }
}

// Creates or refreshes a waiter call in Local Mode after ownership, expiry and cooldown checks.
async function requestWaiterLocal(tableId, seatingId, type) {
  try {
    return await withLocalLock(async function requestWaiterUnderLock() {
      const loaded = loadLocalDbForWrite();
      if (!loaded.ok) return failResult("UNKNOWN", CORRUPT_LOCAL_MESSAGE);
      const db = loaded.db;
      const table = hasOwn(db.tables, tableId) ? db.tables[tableId] : null;
      if (!isPlainObject(table) || table.status !== "reserved" || table.sessionId !== identity.sessionId || table.seatingId !== seatingId) {
        return failResult("SEATING_CLOSED", MSG_SEATING_CLOSED);
      }
      const now = getServerNow();
      if (isStoredTableExpired(table, now)) return failResult("SEATING_EXPIRED", MSG_SEATING_EXPIRED);
      const cooldownMs = (Number(CONFIG.WAITER_CALL_COOLDOWN_SECONDS) || 30) * 1000;
      if (isPlainObject(table.waiter) && Number.isFinite(table.waiter.requestedAt)) {
        const elapsed = now - table.waiter.requestedAt;
        if (elapsed < cooldownMs) {
          let seconds = Math.ceil((cooldownMs - elapsed) / 1000);
          if (seconds < 1) seconds = 1;
          return failResult("COOLDOWN", "Please wait " + seconds + " before calling staff again.");
        }
      }
      table.waiter = { type: type, requestedAt: now, acknowledgedAt: null };
      if (!saveLocalDbAndNotify(db)) return failResult("UNKNOWN", "Could not send the waiter call on this device.");
      return okResult({ table: normalizeTableRecord(tableId, table) });
    });
  } catch (error) {
    console.error("TableTap requestWaiter failed:", error);
    return failResult("UNKNOWN", "Could not call staff. Please try again.");
  }
}

// Marks the active Local Mode waiter call as acknowledged, keeping its type and requested time.
async function acknowledgeWaiterLocal(tableId, seatingId) {
  try {
    return await withLocalLock(async function acknowledgeUnderLock() {
      const loaded = loadLocalDbForWrite();
      if (!loaded.ok) return failResult("UNKNOWN", CORRUPT_LOCAL_MESSAGE);
      const db = loaded.db;
      const table = hasOwn(db.tables, tableId) ? db.tables[tableId] : null;
      if (!isPlainObject(table) || table.status !== "reserved" || table.seatingId !== seatingId) {
        return failResult("UNKNOWN", "No waiter call to acknowledge");
      }
      if (!isPlainObject(table.waiter) || table.waiter.acknowledgedAt) {
        return failResult("UNKNOWN", "No waiter call to acknowledge");
      }
      const now = getServerNow();
      table.waiter.acknowledgedAt = now;
      if (!saveLocalDbAndNotify(db)) return failResult("UNKNOWN", "Could not save the acknowledgement on this device.");
      return okResult({ table: normalizeTableRecord(tableId, table) });
    });
  } catch (error) {
    console.error("TableTap acknowledgeWaiter failed:", error);
    return failResult("UNKNOWN", "Could not acknowledge the waiter call. Please try again.");
  }
}

// Starts the two-stage table clear in Local Mode by marking a matching reserved or already-clearing seating as clearing.
async function beginClearTableLocal(tableId, seatingId) {
  try {
    return await withLocalLock(async function beginClearUnderLock() {
      const loaded = loadLocalDbForWrite();
      if (!loaded.ok) return failResult("UNKNOWN", CORRUPT_LOCAL_MESSAGE);
      const db = loaded.db;
      const table = hasOwn(db.tables, tableId) ? db.tables[tableId] : null;
      if (!isPlainObject(table)) return failResult("SEATING_CLOSED", "That seating is no longer active");
      if (table.status === "clearing" && table.seatingId === seatingId) {
        return okResult({ table: normalizeTableRecord(tableId, table) });
      }
      if (table.status !== "reserved" || table.seatingId !== seatingId) {
        return failResult("SEATING_CLOSED", "That seating is no longer active");
      }
      table.status = "clearing";
      if (!saveLocalDbAndNotify(db)) return failResult("UNKNOWN", "Could not save the table on this device.");
      return okResult({ table: normalizeTableRecord(tableId, table) });
    });
  } catch (error) {
    console.error("TableTap beginClearTable failed:", error);
    return failResult("UNKNOWN", "Could not start clearing the table. Please try again.");
  }
}

// Finishes the Local Mode clear in one locked mutation: finalises unfinished orders and replaces the table with {status:"free"}.
async function finishClearTableLocal(tableId, seatingId, action) {
  try {
    return await withLocalLock(async function finishClearUnderLock() {
      const loaded = loadLocalDbForWrite();
      if (!loaded.ok) return failResult("UNKNOWN", CORRUPT_LOCAL_MESSAGE);
      const db = loaded.db;
      const table = hasOwn(db.tables, tableId) ? db.tables[tableId] : null;
      if (!isPlainObject(table) || table.status !== "clearing" || table.seatingId !== seatingId) {
        return failResult("SEATING_CLOSED", "Table is not in clearing state");
      }
      const now = getServerNow();
      const nextStatus = action === "cancel" ? "cancelled" : "served";
      const updatedOrders = [];
      const keys = Object.keys(db.orders);
      for (let index = 0; index < keys.length; index++) {
        const key = keys[index];
        if (FORBIDDEN_KEYS.indexOf(key) !== -1) continue;
        const rawOrder = db.orders[key];
        if (!isPlainObject(rawOrder)) continue;
        if (rawOrder.tableId !== tableId || rawOrder.seatingId !== seatingId) continue;
        if (UNFINISHED_ORDER_STATUSES.indexOf(rawOrder.status) === -1) continue;
        rawOrder.status = nextStatus;
        rawOrder.updatedAt = now;
        if (nextStatus === "served") rawOrder.servedAt = now;
        if (nextStatus === "cancelled") rawOrder.cancelledAt = now;
        db.orders[key] = rawOrder;
        updatedOrders.push(normalizeOrderRecord(key, rawOrder));
      }
      db.tables[tableId] = { status: "free" };
      if (!saveLocalDbAndNotify(db)) return failResult("UNKNOWN", "Could not clear the table on this device.");
      return okResult({ table: normalizeTableRecord(tableId, { status: "free" }), orders: updatedOrders });
    });
  } catch (error) {
    console.error("TableTap finishClearTable failed:", error);
    return failResult("UNKNOWN", "Could not clear the table. Please try again.");
  }
}

// Reads one order from Local Mode storage by key, returning null in data when it does not exist.
function getOrderLocal(orderKey) {
  const doc = readLocalDoc();
  if (doc.status === "corrupt") {
    markLocalStateCorrupt();
    return failResult("UNKNOWN", CORRUPT_LOCAL_MESSAGE);
  }
  if (doc.status !== "ok") return okResult({ order: null });
  const db = doc.db;
  if (!hasOwn(db.orders, orderKey)) return okResult({ order: null });
  const rawOrder = db.orders[orderKey];
  if (!isPlainObject(rawOrder)) return okResult({ order: null });
  return okResult({ order: normalizeOrderRecord(orderKey, rawOrder) });
}

// ---------------------------------------------------------------------------
// Cloud Mode helpers
// ---------------------------------------------------------------------------

// Returns true when an error was raised by this module's own write-timeout helper.
function isOwnTimeout(error) {
  return Boolean(error) && error.tableTapTimeout === true;
}

// Creates the error used when one of our Cloud Mode writes or reads is not confirmed within the limit.
function makeTimeoutError() {
  const error = new Error("TIMEOUT");
  error.tableTapTimeout = true;
  return error;
}

// Wraps a Firebase promise so waiting stops after CONFIG.WRITE_TIMEOUT_MS and reports a timeout; late settlement is ignored.
function withWriteTimeout(promise) {
  const milliseconds = Number(CONFIG.WRITE_TIMEOUT_MS) > 0 ? Number(CONFIG.WRITE_TIMEOUT_MS) : 8000;
  return new Promise(function timeoutExecutor(resolve, reject) {
    let settled = false;
    const timer = setTimeout(function onTimeout() {
      if (settled) return;
      settled = true;
      reject(makeTimeoutError());
    }, milliseconds);
    Promise.resolve(promise).then(function onResolved(value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    }, function onRejected(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
  });
}

// Returns true when a Firebase error text or code indicates a permission denial.
function isPermissionError(error) {
  if (!error) return false;
  const code = error.code ? String(error.code) : "";
  const message = error.message ? String(error.message) : "";
  return /permission|denied/i.test(code + " " + message);
}

// Returns true when Cloud Mode's SDK, auth and database are ready for use.
function cloudReady() {
  return Boolean(cloud.db && cloud.api && cloud.auth && cloud.authModule);
}

// Builds a readable Message from any thrown value.
function errorMessage(error, fallback) {
  if (error && typeof error.message === "string" && error.message.length > 0) return error.message;
  return fallback;
}

// Signs out the counter's named Firebase auth app without letting a slow sign-out block logoutStaff.
async function safeCloudSignOut() {
  if (!cloud.auth || !cloud.authModule) return;
  try {
    await withWriteTimeout(cloud.authModule.signOut(cloud.auth));
  } catch (error) {
    // Logout is local-first: even if the network is slow or missing, the page forgets the staff session.
  }
}

// Detaches every Cloud Mode database listener and invalidates late callbacks from the old attachment.
function detachCloudListeners() {
  cloud.token = cloud.token + 1;
  cloud.attached = false;
  const unsubscribers = cloud.unsubscribers;
  cloud.unsubscribers = [];
  for (let index = 0; index < unsubscribers.length; index++) {
    try {
      if (typeof unsubscribers[index] === "function") unsubscribers[index]();
    } catch (error) {
      // Ignore a listener that was already detached by the SDK.
    }
  }
}

// Attaches Cloud tables, orders and connection listeners after customer auth or staff login; staff see all orders, customers only their own query.
function attachCloudDataListeners(asStaff) {
  detachCloudListeners();
  const token = cloud.token;
  cloud.attached = true;
  cloud.tablesFirst = true;
  cloud.ordersFirst = true;
  const api = cloud.api;
  const db = cloud.db;
  const unsubscribers = [];

  // Connection flag: live while Firebase says connected, reconnecting whenever it says false.
  unsubscribers.push(api.onValue(api.ref(db, ".info/connected"), function onConnected(snapshot) {
    if (cloud.token !== token || !cloud.attached) return;
    const connected = snapshot.val() === true;
    updateConnectionStatus(connected ? "live" : "reconnecting");
  }));

  // Server clock offset used by getServerNow() and by the integer timestamps inside transactions.
  unsubscribers.push(api.onValue(api.ref(db, ".info/serverTimeOffset"), function onServerTimeOffset(snapshot) {
    if (cloud.token !== token) return;
    const value = snapshot.val();
    serverTimeOffset = typeof value === "number" && Number.isFinite(value) ? value : 0;
  }));

  // Tables map: every table is normalized and emitted with initial:true only for the first snapshot of this attachment.
  unsubscribers.push(api.onValue(api.ref(db, "tables"), function onTables(snapshot) {
    if (cloud.token !== token || !cloud.attached) return;
    const rawTables = isPlainObject(snapshot.val()) ? snapshot.val() : {};
    const normalized = normalizeTables(rawTables);
    lastSnapshot.tables = normalized;
    const isFirst = cloud.tablesFirst;
    cloud.tablesFirst = false;
    emitTables(normalized, isFirst);
  }));

  // Orders: staff receive every order; customers receive only orders whose sessionId is their anonymous uid.
  let ordersTarget = null;
  if (asStaff) {
    ordersTarget = api.ref(db, "orders");
  } else {
    ordersTarget = api.query(api.ref(db, "orders"), api.orderByChild("sessionId"), api.equalTo(identity.sessionId));
  }
  unsubscribers.push(api.onValue(ordersTarget, function onOrders(snapshot) {
    if (cloud.token !== token || !cloud.attached) return;
    const rawOrders = isPlainObject(snapshot.val()) ? snapshot.val() : {};
    const normalized = normalizeOrderMap(rawOrders);
    lastSnapshot.orders = normalized;
    const isFirst = cloud.ordersFirst;
    cloud.ordersFirst = false;
    emitOrders(normalized, isFirst);
  }));

  cloud.unsubscribers = unsubscribers;
}

// Reads one table record once from Cloud Mode and returns its raw value or null.
async function cloudReadTable(tableId) {
  const snapshot = await withWriteTimeout(cloud.api.get(cloud.api.ref(cloud.db, "tables/" + tableId)));
  const value = snapshot && typeof snapshot.exists === "function" ? (snapshot.exists() ? snapshot.val() : null) : null;
  if (!isPlainObject(value)) return null;
  return value;
}

// Reads one order record once from Cloud Mode and returns its raw value or null.
async function cloudReadOrder(orderKey) {
  const snapshot = await withWriteTimeout(cloud.api.get(cloud.api.ref(cloud.db, "orders/" + orderKey)));
  return snapshot && typeof snapshot.exists === "function" ? (snapshot.exists() ? snapshot.val() : null) : null;
}

// Reads the whole orders map once from Cloud Mode as staff; returns {} when empty.
async function cloudReadAllOrders() {
  const snapshot = await withWriteTimeout(cloud.api.get(cloud.api.ref(cloud.db, "orders")));
  if (!snapshot || typeof snapshot.exists !== "function" || !snapshot.exists()) return {};
  const value = snapshot.val();
  return isPlainObject(value) ? value : {};
}

// Waiter cooldown check shared by Local and Cloud logic: returns remaining whole seconds, or 0 when a new call is allowed.
function waiterCooldownSeconds(waiter, now) {
  if (!isPlainObject(waiter) || !Number.isFinite(waiter.requestedAt)) return 0;
  const cooldownMs = (Number(CONFIG.WAITER_CALL_COOLDOWN_SECONDS) || 30) * 1000;
  const elapsed = now - waiter.requestedAt;
  if (elapsed >= cooldownMs) return 0;
  let seconds = Math.ceil((cooldownMs - elapsed) / 1000);
  if (seconds < 1) seconds = 1;
  return seconds;
}

// ---------------------------------------------------------------------------
// Cloud Mode lifecycle
// ---------------------------------------------------------------------------

// Starts Cloud Mode once: loads the pinned modular SDK dynamically, builds the right Firebase app, signs in the customer or waits for staff login, then attaches listeners.
async function initCloud() {
  setInitialConnection("reconnecting");
  try {
    const cdnBase = "https://www.gstatic.com/firebasejs/" + FIREBASE_VERSION + "/";
    const appModule = await import(cdnBase + "firebase-app.js");
    const authModule = await import(cdnBase + "firebase-auth.js");
    const dbModule = await import(cdnBase + "firebase-database.js");
    cloud.appModule = appModule;
    cloud.authModule = authModule;
    cloud.dbModule = dbModule;
    cloud.api = {
      ref: dbModule.ref,
      get: dbModule.get,
      update: dbModule.update,
      onValue: dbModule.onValue,
      query: dbModule.query,
      orderByChild: dbModule.orderByChild,
      equalTo: dbModule.equalTo,
      runTransaction: dbModule.runTransaction,
      serverTimestamp: dbModule.serverTimestamp
    };
    if (role === "counter") {
      cloud.app = appModule.initializeApp(CONFIG.FIREBASE, COUNTER_APP_NAME);
    } else {
      cloud.app = appModule.initializeApp(CONFIG.FIREBASE);
    }
    cloud.auth = authModule.getAuth(cloud.app);
    cloud.db = dbModule.getDatabase(cloud.app);
    if (role === "counter") {
      identity = { sessionId: null, isStaff: false };
      return { ok: true, mode: "cloud" };
    }
    let user = cloud.auth.currentUser;
    if (!user) {
      try {
        const credential = await withWriteTimeout(authModule.signInAnonymously(cloud.auth));
        user = credential && credential.user ? credential.user : cloud.auth.currentUser;
      } catch (signInError) {
        if (cloud.auth.currentUser) {
          user = cloud.auth.currentUser;
        } else if (isOwnTimeout(signInError)) {
          throw new Error("Cloud sign-in timed out. Check your connection and try again.");
        } else {
          throw signInError;
        }
      }
    }
    if (!user || typeof user.uid !== "string" || user.uid.length === 0) {
      throw new Error("Anonymous sign-in did not return a customer identity.");
    }
    identity = { sessionId: user.uid, isStaff: false };
    attachCloudDataListeners(false);
    return { ok: true, mode: "cloud" };
  } catch (error) {
    detachCloudListeners();
    updateConnectionStatus("error");
    return {
      ok: false,
      mode: "cloud",
      error: "CLOUD_INIT_FAILED",
      message: "Cloud Mode could not start. " + errorMessage(error, "Check your connection and Firebase settings, then try again.")
    };
  }
}

// Starts Local Mode once: binds storage events, creates or loads identity, loads or seeds the database, and flags corrupt data.
async function initLocal() {
  bindLocalEvents();
  setupLocalIdentity();
  const doc = readLocalDoc();
  if (doc.status === "corrupt") {
    localCorrupt = true;
    lastLocalRawJson = null;
    lastSnapshot.tables = normalizeTables({});
    lastSnapshot.orders = {};
    emitTables(lastSnapshot.tables, true);
    emitOrders(lastSnapshot.orders, true);
    setInitialConnection("error");
    return { ok: false, mode: "local", error: "CORRUPT_LOCAL_DATA", message: CORRUPT_LOCAL_MESSAGE };
  }
  let db = null;
  if (doc.status === "missing") {
    db = freshLocalDb();
    const json = JSON.stringify(db);
    if (storageSet(DB_STORAGE_KEY, json)) {
      lastLocalRawJson = json;
    } else {
      lastLocalRawJson = null;
    }
  } else {
    db = doc.db;
    lastLocalRawJson = doc.rawJson;
  }
  localCorrupt = false;
  lastSnapshot.tables = normalizeTables(db.tables);
  lastSnapshot.orders = normalizeOrderMap(db.orders);
  emitTables(lastSnapshot.tables, true);
  emitOrders(lastSnapshot.orders, true);
  setInitialConnection("local");
  return { ok: true, mode: "local" };
}

// ---------------------------------------------------------------------------
// Cloud Mode mutations
// ---------------------------------------------------------------------------

// Reserves or resumes a Cloud Mode table without no-op writes: a plain read first, then a transaction only when the table is missing or free.
async function reserveTableCloud(tableId, sessionId, seatingId) {
  if (!cloudReady()) return failResult("UNKNOWN", "Cloud Mode is not available. Reload the page and try again.");
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      let existing = null;
      try {
        existing = await cloudReadTable(tableId);
      } catch (error) {
        if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
        if (isPermissionError(error)) return failResult("UNKNOWN", "You do not have permission to read this table.");
        return failResult("UNKNOWN", "Could not check the table. Please try again.");
      }
      if (existing && existing.status === "reserved") {
        if (existing.sessionId === sessionId) {
          return okResult({ table: normalizeTableRecord(tableId, existing), resumed: true });
        }
        return failResult("TABLE_TAKEN", tableTakenMessage(tableId));
      }
      if (existing && existing.status !== "free" && existing.status !== undefined) {
        return failResult("TABLE_TAKEN", tableTakenMessage(tableId));
      }
      const api = cloud.api;
      let outcome = null;
      try {
        outcome = await withWriteTimeout(api.runTransaction(api.ref(cloud.db, "tables/" + tableId), function decideReservation(current) {
          // Inside a transaction write plain integer server-corrected timestamps; serverTimestamp sentinels are not valid here.
          if (!isPlainObject(current) || current.status === "free" || current.status === undefined) {
            const now = getServerNow();
            return {
              status: "reserved",
              sessionId: sessionId,
              seatingId: seatingId,
              reservedAt: now,
              lastActivityAt: now
            };
          }
          // Returning undefined aborts: the table is held by someone else or is clearing; it is re-read below.
          return undefined;
        }));
      } catch (error) {
        if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
        if (isPermissionError(error)) return failResult("UNKNOWN", "You do not have permission to reserve this table.");
        return failResult("UNKNOWN", "Could not reserve the table. Please try again.");
      }
      if (outcome && outcome.committed === true) {
        let committedValue = null;
        if (outcome.snapshot && typeof outcome.snapshot.val === "function") committedValue = outcome.snapshot.val();
        if (!isPlainObject(committedValue)) committedValue = { status: "reserved", sessionId: sessionId, seatingId: seatingId };
        return okResult({ table: normalizeTableRecord(tableId, committedValue), resumed: false });
      }
      // The transaction aborted because the cached table differed from the server: re-read to learn who holds it now.
      let latest = null;
      try {
        latest = await cloudReadTable(tableId);
      } catch (error) {
        if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
        return failResult("UNKNOWN", "Could not confirm the reservation. Please try again.");
      }
      if (latest && latest.status === "reserved") {
        if (latest.sessionId === sessionId) {
          return okResult({ table: normalizeTableRecord(tableId, latest), resumed: true });
        }
        return failResult("TABLE_TAKEN", tableTakenMessage(tableId));
      }
      if (latest && latest.status !== "free" && latest.status !== undefined) {
        return failResult("TABLE_TAKEN", tableTakenMessage(tableId));
      }
      // Otherwise the table became free again between the read and the transaction; try once more.
    }
    return failResult("UNKNOWN", "Could not reserve the table because it kept changing. Please try again.");
  } catch (error) {
    console.error("TableTap reserveTable (cloud) failed:", error);
    return failResult("UNKNOWN", "Could not reserve the table. Please try again.");
  }
}

// Writes throttled table activity in Cloud Mode as a child-path update after checking ownership and expiry with a plain read.
async function touchTableCloud(tableId, sessionId, seatingId) {
  if (!cloudReady()) return failResult("UNKNOWN", "Cloud Mode is not available. Reload the page and try again.");
  const before = getServerNow();
  const previousBefore = lastTouchByTable.get(tableId);
  if (previousBefore !== undefined && before - previousBefore < TOUCH_THROTTLE_MS) {
    return okResult({ throttled: true });
  }
  try {
    let table = null;
    try {
      table = await cloudReadTable(tableId);
    } catch (error) {
      if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      if (isPermissionError(error)) return failResult("UNKNOWN", "You do not have permission to read this table.");
      return failResult("UNKNOWN", "Could not check the table. Please try again.");
    }
    if (!table || table.status !== "reserved" || table.sessionId !== sessionId || table.seatingId !== seatingId || table.sessionId !== identity.sessionId) {
      return failResult("SEATING_CLOSED", MSG_SEATING_CLOSED);
    }
    const now = getServerNow();
    if (isStoredTableExpired(table, now)) return failResult("SEATING_EXPIRED", MSG_SEATING_EXPIRED);
    const paths = {};
    paths["tables/" + tableId + "/lastActivityAt"] = cloud.api.serverTimestamp();
    try {
      await withWriteTimeout(cloud.api.update(cloud.api.ref(cloud.db), paths));
    } catch (error) {
      if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      if (isPermissionError(error)) return failResult("NOT_ALLOWED", "You can only update your own active table.");
      return failResult("UNKNOWN", "Could not update table activity. Please try again.");
    }
    lastTouchByTable.set(tableId, now);
    const predicted = Object.assign({}, table, { lastActivityAt: now });
    return okResult({ throttled: false, table: normalizeTableRecord(tableId, predicted) });
  } catch (error) {
    console.error("TableTap touchTable (cloud) failed:", error);
    return failResult("UNKNOWN", "Could not update table activity. Please try again.");
  }
}

// Submits a Cloud Mode order exactly once: validate seating and existing key with plain reads, then one multi-path update with server timestamps.
async function submitOrderCloud(orderData, orderId) {
  if (!cloudReady()) return failResult("UNKNOWN", "Cloud Mode is not available. Reload the page and try again.");
  const api = cloud.api;
  try {
    let table = null;
    try {
      table = await cloudReadTable(orderData.tableId);
    } catch (error) {
      if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      if (isPermissionError(error)) return failResult("UNKNOWN", "Could not check your table. Please ask staff.");
      return failResult("UNKNOWN", "Could not place the order. Please check your connection and try again.");
    }
    if (!table || table.status !== "reserved" || table.sessionId !== orderData.sessionId || table.seatingId !== orderData.seatingId || table.sessionId !== identity.sessionId) {
      return failResult("SEATING_CLOSED", MSG_SEATING_CLOSED);
    }
    const now = getServerNow();
    if (isStoredTableExpired(table, now)) return failResult("SEATING_EXPIRED", MSG_SEATING_EXPIRED);
    let existing = null;
    try {
      existing = await cloudReadOrder(orderData.orderKey);
    } catch (error) {
      if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      if (isPermissionError(error)) return failResult("UNKNOWN", "Could not check the order. Please ask staff.");
      return failResult("UNKNOWN", "Could not place the order. Please check your connection and try again.");
    }
    if (existing !== null) {
      if (!isPlainObject(existing)) return failResult("UNKNOWN", "Invalid order");
      const normalizedExisting = normalizeOrderRecord(orderData.orderKey, existing);
      return okResult({ orderKey: orderData.orderKey, orderId: normalizedExisting.orderId, status: normalizedExisting.status, order: normalizedExisting });
    }
    // A fresh serverTimestamp sentinel is used for each server-written field; Cloud records never contain servedAt or cancelledAt.
    const record = {
      orderKey: orderData.orderKey,
      orderId: orderId,
      tableId: orderData.tableId,
      sessionId: orderData.sessionId,
      seatingId: orderData.seatingId,
      status: "pending",
      items: orderData.items,
      subtotal: orderData.subtotal,
      taxAmount: orderData.taxAmount,
      total: orderData.total,
      kitchenNote: orderData.kitchenNote,
      createdAt: api.serverTimestamp(),
      updatedAt: api.serverTimestamp()
    };
    const paths = {};
    paths["orders/" + orderData.orderKey] = record;
    paths["tables/" + orderData.tableId + "/lastActivityAt"] = api.serverTimestamp();
    try {
      await withWriteTimeout(api.update(api.ref(cloud.db), paths));
    } catch (updateError) {
      if (isOwnTimeout(updateError)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      // The write was refused or failed: first verify whether the order exists (for example a racing retry already created it).
      let latestOrder = null;
      try {
        latestOrder = await cloudReadOrder(orderData.orderKey);
      } catch (readError) {
        if (isOwnTimeout(readError)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
        return failResult("UNKNOWN", "Could not confirm the order yet. Please try again.");
      }
      if (latestOrder !== null) {
        if (!isPlainObject(latestOrder)) return failResult("UNKNOWN", "Could not place the order. Please ask staff.");
        const normalizedExisting = normalizeOrderRecord(orderData.orderKey, latestOrder);
        return okResult({ orderKey: orderData.orderKey, orderId: normalizedExisting.orderId, status: normalizedExisting.status, order: normalizedExisting });
      }
      // No order was written. Re-read the table to explain a closed or expired seating before reporting a generic failure.
      let latestTable = null;
      try {
        latestTable = await cloudReadTable(orderData.tableId);
      } catch (readError) {
        if (isOwnTimeout(readError)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
        return failResult("UNKNOWN", "Could not confirm your seating. Please try again.");
      }
      if (!latestTable || latestTable.status !== "reserved" || latestTable.sessionId !== orderData.sessionId || latestTable.seatingId !== orderData.seatingId || latestTable.sessionId !== identity.sessionId) {
        return failResult("SEATING_CLOSED", MSG_SEATING_CLOSED);
      }
      if (isStoredTableExpired(latestTable, getServerNow())) return failResult("SEATING_EXPIRED", MSG_SEATING_EXPIRED);
      if (isPermissionError(updateError)) return failResult("UNKNOWN", "Could not place the order. Please ask staff.");
      return failResult("UNKNOWN", "Could not place the order. Please try again.");
    }
    const predictedRaw = {
      orderKey: orderData.orderKey,
      orderId: orderData.orderId,
      tableId: orderData.tableId,
      sessionId: orderData.sessionId,
      seatingId: orderData.seatingId,
      status: "pending",
      items: orderData.items,
      subtotal: orderData.subtotal,
      taxAmount: orderData.taxAmount,
      total: orderData.total,
      kitchenNote: orderData.kitchenNote,
      createdAt: now,
      updatedAt: now
    };
    const predicted = normalizeOrderRecord(orderData.orderKey, predictedRaw);
    return okResult({ orderKey: predicted.orderKey, orderId: predicted.orderId, status: "pending", order: predicted });
  } catch (error) {
    console.error("TableTap submitOrder (cloud) failed:", error);
    return failResult("UNKNOWN", "Could not place the order. Please try again.");
  }
}

// Allocates the next Cloud Mode order number with a transaction on /meta/orderCounter so duplicates are impossible.
async function allocateOrderNumberCloud() {
  if (!cloudReady()) return failResult("UNKNOWN", "Cloud Mode is not available. Reload the page and try again.");
  try {
    const api = cloud.api;
    const outcome = await withWriteTimeout(api.runTransaction(api.ref(cloud.db, "meta/orderCounter"), function nextCounter(current) {
      // Firebase can pass null on an empty cache: treat null or any non-number as the starting value 1000.
      const base = typeof current === "number" && Number.isFinite(current) ? current : 1000;
      return base + 1;
    }));
    if (!outcome || outcome.committed !== true) return failResult("UNKNOWN", "Could not allocate an order number.");
    const value = outcome.snapshot && typeof outcome.snapshot.val === "function" ? outcome.snapshot.val() : null;
    if (typeof value !== "number" || Number.isFinite(value) === false) return failResult("UNKNOWN", "Could not allocate an order number.");
    const orderId = "TT-" + String(value).padStart(4, "0");
    return okResult({ orderId: orderId, orderNumber: value });
  } catch (error) {
    if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
    return failResult("UNKNOWN", "Could not allocate an order number. Please try again.");
  }
}

// Updates a Cloud Mode order's mutable status fields with one multi-path staff update, then verifies a rejected write before reporting a failure.
async function setOrderStatusCloud(orderKey, nextStatus) {
  if (!cloudReady()) return failResult("UNKNOWN", "Cloud Mode is not available. Reload the page and try again.");
  const api = cloud.api;
  try {
    let rawOrder = null;
    try {
      rawOrder = await cloudReadOrder(orderKey);
    } catch (error) {
      if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      if (isPermissionError(error)) return failResult("NOT_ALLOWED", "Only staff can change order status");
      return failResult("UNKNOWN", "Could not load the order. Please try again.");
    }
    if (!isPlainObject(rawOrder)) return failResult("UNKNOWN", "Order not found");
    const fromStatus = rawOrder.status;
    if (!hasOwn(ALLOWED_NEXT_STATUS, fromStatus) || ALLOWED_NEXT_STATUS[fromStatus].indexOf(nextStatus) === -1) {
      return failResult("BAD_TRANSITION", "Cannot move order from " + fromStatus + " to " + nextStatus + ".");
    }
    const paths = {};
    paths["orders/" + orderKey + "/status"] = nextStatus;
    paths["orders/" + orderKey + "/updatedAt"] = api.serverTimestamp();
    if (nextStatus === "served") paths["orders/" + orderKey + "/servedAt"] = api.serverTimestamp();
    if (nextStatus === "cancelled") paths["orders/" + orderKey + "/cancelledAt"] = api.serverTimestamp();
    try {
      await withWriteTimeout(api.update(api.ref(cloud.db), paths));
    } catch (updateError) {
      if (isOwnTimeout(updateError)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      let latest = null;
      try {
        latest = await cloudReadOrder(orderKey);
      } catch (readError) {
        if (isOwnTimeout(readError)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
        if (isPermissionError(readError)) return failResult("NOT_ALLOWED", "Only staff can change order status");
        return failResult("UNKNOWN", "Could not confirm the order status. Please try again.");
      }
      if (isPlainObject(latest)) {
        if (latest.status === nextStatus) {
          return okResult({ order: normalizeOrderRecord(orderKey, latest) });
        }
        if (latest.status !== fromStatus) {
          return failResult("BAD_TRANSITION", "Cannot move order from " + latest.status + " to " + nextStatus + ".");
        }
      }
      if (isPermissionError(updateError)) return failResult("NOT_ALLOWED", "Only staff can change order status");
      return failResult("UNKNOWN", "Could not update the order status. Please try again.");
    }
    const now = getServerNow();
    const predictedRaw = Object.assign({}, rawOrder, { status: nextStatus, updatedAt: now });
    if (nextStatus === "served") predictedRaw.servedAt = now;
    if (nextStatus === "cancelled") predictedRaw.cancelledAt = now;
    return okResult({ order: normalizeOrderRecord(orderKey, predictedRaw) });
  } catch (error) {
    console.error("TableTap setOrderStatus (cloud) failed:", error);
    return failResult("UNKNOWN", "Could not update the order status. Please try again.");
  }
}

// Requests a waiter call in Cloud Mode by updating only the waiter child path after a fresh ownership, expiry and cooldown check.
async function requestWaiterCloud(tableId, seatingId, type) {
  if (!cloudReady()) return failResult("UNKNOWN", "Cloud Mode is not available. Reload the page and try again.");
  try {
    let table = null;
    try {
      table = await cloudReadTable(tableId);
    } catch (error) {
      if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      if (isPermissionError(error)) return failResult("UNKNOWN", "You do not have permission to read this table.");
      return failResult("UNKNOWN", "Could not call staff. Please try again.");
    }
    if (!table || table.status !== "reserved" || table.sessionId !== identity.sessionId || table.seatingId !== seatingId) {
      return failResult("SEATING_CLOSED", MSG_SEATING_CLOSED);
    }
    const now = getServerNow();
    if (isStoredTableExpired(table, now)) return failResult("SEATING_EXPIRED", MSG_SEATING_EXPIRED);
    const waitSeconds = waiterCooldownSeconds(table.waiter, now);
    if (waitSeconds > 0) {
      return failResult("COOLDOWN", "Please wait " + waitSeconds + " before calling staff again.");
    }
    const waiterValue = { type: type, requestedAt: cloud.api.serverTimestamp(), acknowledgedAt: null };
    const paths = {};
    paths["tables/" + tableId + "/waiter"] = waiterValue;
    try {
      await withWriteTimeout(cloud.api.update(cloud.api.ref(cloud.db), paths));
    } catch (error) {
      if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      if (isPermissionError(error)) return failResult("NOT_ALLOWED", "You can only call staff from your own active table.");
      return failResult("UNKNOWN", "Could not call staff. Please try again.");
    }
    const predicted = Object.assign({}, table, {
      waiter: { type: type, requestedAt: now, acknowledgedAt: null }
    });
    return okResult({ table: normalizeTableRecord(tableId, predicted) });
  } catch (error) {
    console.error("TableTap requestWaiter (cloud) failed:", error);
    return failResult("UNKNOWN", "Could not call staff. Please try again.");
  }
}

// Acknowledges a waiter call in Cloud Mode by updating only tables/{tableId}/waiter/acknowledgedAt with a server timestamp.
async function acknowledgeWaiterCloud(tableId, seatingId) {
  if (!cloudReady()) return failResult("UNKNOWN", "Cloud Mode is not available. Reload the page and try again.");
  const api = cloud.api;
  try {
    let table = null;
    try {
      table = await cloudReadTable(tableId);
    } catch (error) {
      if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      if (isPermissionError(error)) return failResult("NOT_ALLOWED", "Only staff can acknowledge waiter calls");
      return failResult("UNKNOWN", "Could not load the table. Please try again.");
    }
    if (!isPlainObject(table) || table.status !== "reserved" || table.seatingId !== seatingId || !isPlainObject(table.waiter) || table.waiter.acknowledgedAt) {
      return failResult("UNKNOWN", "No waiter call to acknowledge");
    }
    const paths = {};
    paths["tables/" + tableId + "/waiter/acknowledgedAt"] = api.serverTimestamp();
    try {
      await withWriteTimeout(api.update(api.ref(cloud.db), paths));
    } catch (updateError) {
      if (isOwnTimeout(updateError)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      let latest = null;
      try {
        latest = await cloudReadTable(tableId);
      } catch (readError) {
        if (isOwnTimeout(readError)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
        return failResult("UNKNOWN", "Could not confirm the acknowledgement. Please try again.");
      }
      if (isPlainObject(latest) && isPlainObject(latest.waiter) && latest.waiter.acknowledgedAt) {
        return okResult({ table: normalizeTableRecord(tableId, latest) });
      }
      if (isPermissionError(updateError)) return failResult("NOT_ALLOWED", "Only staff can acknowledge waiter calls");
      return failResult("UNKNOWN", "Could not acknowledge the waiter call. Please try again.");
    }
    const now = getServerNow();
    const acknowledged = normalizeWaiter(table.waiter);
    const predicted = Object.assign({}, table, {
      waiter: { type: acknowledged ? acknowledged.type : "", requestedAt: acknowledged ? acknowledged.requestedAt : null, acknowledgedAt: now }
    });
    return okResult({ table: normalizeTableRecord(tableId, predicted) });
  } catch (error) {
    console.error("TableTap acknowledgeWaiter (cloud) failed:", error);
    return failResult("UNKNOWN", "Could not acknowledge the waiter call. Please try again.");
  }
}

// Starts clearing a Cloud Mode table by updating only tables/{tableId}/status to "clearing"; already clearing with this seating is an idempotent success.
async function beginClearTableCloud(tableId, seatingId) {
  if (!cloudReady()) return failResult("UNKNOWN", "Cloud Mode is not available. Reload the page and try again.");
  const api = cloud.api;
  try {
    let table = null;
    try {
      table = await cloudReadTable(tableId);
    } catch (error) {
      if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      if (isPermissionError(error)) return failResult("NOT_ALLOWED", "Only staff can clear tables.");
      return failResult("UNKNOWN", "Could not load the table. Please try again.");
    }
    if (isPlainObject(table) && table.status === "clearing" && table.seatingId === seatingId) {
      return okResult({ table: normalizeTableRecord(tableId, table) });
    }
    if (!isPlainObject(table) || table.status !== "reserved" || table.seatingId !== seatingId) {
      return failResult("SEATING_CLOSED", "That seating is no longer active");
    }
    const paths = {};
    paths["tables/" + tableId + "/status"] = "clearing";
    try {
      await withWriteTimeout(api.update(api.ref(cloud.db), paths));
    } catch (updateError) {
      if (isOwnTimeout(updateError)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      let latest = null;
      try {
        latest = await cloudReadTable(tableId);
      } catch (readError) {
        if (isOwnTimeout(readError)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
        return failResult("UNKNOWN", "Could not confirm clearing the table. Please try again.");
      }
      if (isPlainObject(latest) && latest.status === "clearing" && latest.seatingId === seatingId) {
        return okResult({ table: normalizeTableRecord(tableId, latest) });
      }
      if (!isPlainObject(latest) || latest.status === "free" || latest.seatingId !== seatingId) {
        return failResult("SEATING_CLOSED", "That seating is no longer active");
      }
      if (isPermissionError(updateError)) return failResult("NOT_ALLOWED", "Only staff can clear tables.");
      return failResult("UNKNOWN", "Could not start clearing the table. Please try again.");
    }
    const predicted = Object.assign({}, table, { status: "clearing" });
    return okResult({ table: normalizeTableRecord(tableId, predicted) });
  } catch (error) {
    console.error("TableTap beginClearTable (cloud) failed:", error);
    return failResult("UNKNOWN", "Could not start clearing the table. Please try again.");
  }
}

// Finishes clearing a Cloud Mode table: re-reads the seating's orders as staff, then sends one multi-path update that finalises unfinished orders and replaces the table with {status:"free"}.
async function finishClearTableCloud(tableId, seatingId, action) {
  if (!cloudReady()) return failResult("UNKNOWN", "Cloud Mode is not available. Reload the page and try again.");
  const api = cloud.api;
  try {
    let table = null;
    try {
      table = await cloudReadTable(tableId);
    } catch (error) {
      if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      if (isPermissionError(error)) return failResult("NOT_ALLOWED", "Only staff can clear tables.");
      return failResult("UNKNOWN", "Could not load the table. Please try again.");
    }
    if (!isPlainObject(table) || table.status !== "clearing" || table.seatingId !== seatingId) {
      return failResult("SEATING_CLOSED", "Table is not in clearing state");
    }
    let rawOrders = null;
    try {
      rawOrders = await cloudReadAllOrders();
    } catch (error) {
      if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      if (isPermissionError(error)) return failResult("NOT_ALLOWED", "Only staff can clear tables.");
      return failResult("UNKNOWN", "Could not read the orders for this table. Please try again.");
    }
    const now = getServerNow();
    const nextStatus = action === "cancel" ? "cancelled" : "served";
    const paths = {};
    const updatedOrders = [];
    const keys = Object.keys(rawOrders);
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      if (FORBIDDEN_KEYS.indexOf(key) !== -1) continue;
      const rawOrder = rawOrders[key];
      if (!isPlainObject(rawOrder)) continue;
      if (rawOrder.tableId !== tableId || rawOrder.seatingId !== seatingId) continue;
      if (UNFINISHED_ORDER_STATUSES.indexOf(rawOrder.status) === -1) continue;
      paths["orders/" + key + "/status"] = nextStatus;
      paths["orders/" + key + "/updatedAt"] = api.serverTimestamp();
      if (nextStatus === "served") {
        paths["orders/" + key + "/servedAt"] = api.serverTimestamp();
      } else {
        paths["orders/" + key + "/cancelledAt"] = api.serverTimestamp();
      }
      const predictedRaw = Object.assign({}, rawOrder, { status: nextStatus, updatedAt: now });
      if (nextStatus === "served") predictedRaw.servedAt = now;
      if (nextStatus === "cancelled") predictedRaw.cancelledAt = now;
      updatedOrders.push(normalizeOrderRecord(key, predictedRaw));
    }
    // Replacing the whole table node at this path removes its session, seating, waiter and timestamps in the same atomic update.
    paths["tables/" + tableId] = { status: "free" };
    try {
      await withWriteTimeout(api.update(api.ref(cloud.db), paths));
    } catch (updateError) {
      if (isOwnTimeout(updateError)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
      let latestTable = null;
      try {
        latestTable = await cloudReadTable(tableId);
      } catch (readError) {
        if (isOwnTimeout(readError)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
        return failResult("UNKNOWN", "Could not confirm the table was cleared. Please try again.");
      }
      if (!isPlainObject(latestTable) || latestTable.status !== "clearing" || latestTable.seatingId !== seatingId) {
        return failResult("SEATING_CLOSED", "Table is not in clearing state");
      }
      if (isPermissionError(updateError)) return failResult("NOT_ALLOWED", "Only staff can clear tables.");
      return failResult("UNKNOWN", "Could not clear the table. Please try again.");
    }
    return okResult({ table: normalizeTableRecord(tableId, { status: "free" }), orders: updatedOrders });
  } catch (error) {
    console.error("TableTap finishClearTable (cloud) failed:", error);
    return failResult("UNKNOWN", "Could not clear the table. Please try again.");
  }
}

// ---------------------------------------------------------------------------
// Order payload validation used before any order number is allocated or written
// ---------------------------------------------------------------------------

// Validates a submitOrder payload and returns either a failure result or a cleaned copy containing only stored order fields.
function validateOrderPayload(orderPayload) {
  const invalid = failResult("UNKNOWN", "Invalid order");
  if (!isPlainObject(orderPayload)) return { ok: false, failure: invalid };
  const orderKey = orderPayload.orderKey;
  if (!isValidOrderKey(orderKey)) return { ok: false, failure: invalid };
  if (!isValidTableId(orderPayload.tableId)) return { ok: false, failure: invalid };
  if (typeof orderPayload.sessionId !== "string" || orderPayload.sessionId.length === 0) return { ok: false, failure: invalid };
  if (typeof orderPayload.seatingId !== "string" || orderPayload.seatingId.length === 0) return { ok: false, failure: invalid };
  if (orderPayload.status !== undefined && orderPayload.status !== null && orderPayload.status !== "pending") {
    return { ok: false, failure: invalid };
  }
  let providedOrderId = null;
  const rawOrderId = orderPayload.orderId;
  if (rawOrderId !== undefined && rawOrderId !== null && rawOrderId !== "") {
    if (typeof rawOrderId !== "string" || /^TT-\d{4,}$/.test(rawOrderId) === false) return { ok: false, failure: invalid };
    providedOrderId = rawOrderId;
  }
  if (!Number.isInteger(orderPayload.subtotal) || orderPayload.subtotal < 0) return { ok: false, failure: invalid };
  if (!Number.isInteger(orderPayload.taxAmount) || orderPayload.taxAmount < 0) return { ok: false, failure: invalid };
  if (!Number.isInteger(orderPayload.total) || orderPayload.total < 0) return { ok: false, failure: invalid };
  let kitchenNote = "";
  if (orderPayload.kitchenNote !== undefined && orderPayload.kitchenNote !== null) {
    if (typeof orderPayload.kitchenNote !== "string") return { ok: false, failure: invalid };
    kitchenNote = orderPayload.kitchenNote.trim();
    if (kitchenNote.length > 200) return { ok: false, failure: invalid };
  }
  if (!Array.isArray(orderPayload.items)) return { ok: false, failure: invalid };
  if (orderPayload.items.length < 1 || orderPayload.items.length > 50) return { ok: false, failure: invalid };
  const cleanedItems = [];
  for (let index = 0; index < orderPayload.items.length; index++) {
    const rawLine = orderPayload.items[index];
    if (!isPlainObject(rawLine)) return { ok: false, failure: invalid };
    if (typeof rawLine.itemId !== "string" || rawLine.itemId.length === 0) return { ok: false, failure: invalid };
    if (typeof rawLine.name !== "string" || rawLine.name.length === 0) return { ok: false, failure: invalid };
    if (!Number.isInteger(rawLine.basePrice) || rawLine.basePrice < 0) return { ok: false, failure: invalid };
    if (!Number.isInteger(rawLine.unitPrice) || rawLine.unitPrice < 0) return { ok: false, failure: invalid };
    if (!Number.isInteger(rawLine.qty) || rawLine.qty < 1 || rawLine.qty > 20) return { ok: false, failure: invalid };
    let note = "";
    if (rawLine.note !== undefined && rawLine.note !== null) {
      if (typeof rawLine.note !== "string") return { ok: false, failure: invalid };
      note = rawLine.note.trim();
      if (note.length > 100) return { ok: false, failure: invalid };
    }
    const rawModifiers = rawLine.modifiers === undefined || rawLine.modifiers === null ? [] : rawLine.modifiers;
    if (!Array.isArray(rawModifiers)) return { ok: false, failure: invalid };
    const modifiers = [];
    for (let modifierIndex = 0; modifierIndex < rawModifiers.length; modifierIndex++) {
      const rawModifier = rawModifiers[modifierIndex];
      if (!isPlainObject(rawModifier)) return { ok: false, failure: invalid };
      if (typeof rawModifier.group !== "string" || rawModifier.group.length === 0) return { ok: false, failure: invalid };
      if (typeof rawModifier.choice !== "string" || rawModifier.choice.length === 0) return { ok: false, failure: invalid };
      if (!Number.isInteger(rawModifier.priceDelta)) return { ok: false, failure: invalid };
      modifiers.push({ group: rawModifier.group, choice: rawModifier.choice, priceDelta: rawModifier.priceDelta });
    }
    cleanedItems.push({
      itemId: rawLine.itemId,
      name: rawLine.name,
      basePrice: rawLine.basePrice,
      unitPrice: rawLine.unitPrice,
      qty: rawLine.qty,
      modifiers: modifiers,
      note: note
    });
  }
  return {
    ok: true,
    orderId: providedOrderId,
    data: {
      orderKey: orderKey,
      tableId: orderPayload.tableId,
      sessionId: orderPayload.sessionId,
      seatingId: orderPayload.seatingId,
      items: cleanedItems,
      subtotal: orderPayload.subtotal,
      taxAmount: orderPayload.taxAmount,
      total: orderPayload.total,
      kitchenNote: kitchenNote
    }
  };
}

// ---------------------------------------------------------------------------
// Order submission single-flight coordinator
// ---------------------------------------------------------------------------

// Runs one order submission attempt: validates the payload, allocates an orderId when missing, then writes to the active backend.
async function runSubmitOrderAttempt(orderPayload) {
  try {
    const checked = validateOrderPayload(orderPayload);
    if (!checked.ok) return checked.failure;
    let orderId = checked.orderId;
    if (!orderId) {
      const allocated = await allocateOrderNumber();
      if (!allocated.success) return allocated;
      orderId = allocated.data.orderId;
    }
    if (mode === "local") return await submitOrderLocal(checked.data, orderId);
    if (mode === "cloud") return await submitOrderCloud(checked.data, orderId);
    return failResult("UNKNOWN", "Sync is not ready yet.");
  } catch (error) {
    console.error("TableTap submitOrder attempt failed:", error);
    return failResult("UNKNOWN", "Could not place the order. Please try again.");
  }
}

// ---------------------------------------------------------------------------
// Exported public API
// ---------------------------------------------------------------------------

// Starts the sync layer once and returns the same promise on every later call; the role is fixed on the first call.
export function initSync(options = {}) {
  if (initPromise) return initPromise;
  role = options && options.role === "counter" ? "counter" : "customer";
  mode = isLocalFirebaseConfig() ? "local" : "cloud";
  initPromise = (async function initialize() {
    try {
      if (mode === "local") return await initLocal();
      return await initCloud();
    } catch (error) {
      console.error("TableTap initSync failed:", error);
      if (mode === "local") {
        setupLocalIdentityIfNeeded();
        updateConnectionStatus("error");
        return { ok: false, mode: "local", error: "LOCAL_INIT_FAILED", message: "Local storage could not be opened in this browser." };
      }
      updateConnectionStatus("error");
      return { ok: false, mode: "cloud", error: "CLOUD_INIT_FAILED", message: errorMessage(error, "Cloud Mode could not start.") };
    }
  })();
  return initPromise;
}

// Makes sure identity is ready for the unlikely case that Local Mode init threw an unexpected storage error.
function setupLocalIdentityIfNeeded() {
  if (identity.sessionId === null) {
    try {
      setupLocalIdentity();
    } catch (error) {
      identity = { sessionId: "s_" + randomId(), isStaff: false };
    }
  }
}

// Returns "local" or "cloud" after initSync has been called, or null before it.
export function getSyncMode() {
  return mode;
}

// Returns a fresh copy of the current identity { sessionId, isStaff }.
export function getCurrentIdentity() {
  return { sessionId: identity.sessionId, isStaff: identity.isStaff };
}

// Creates a new safe order key based on crypto.randomUUID, with a timestamp-and-random fallback for older browsers.
export function createOrderKey() {
  const cryptoObject = globalThis.crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === "function") {
    return "ok_" + cryptoObject.randomUUID().replaceAll("-", "");
  }
  return "ok_" + randomId();
}

// Allocates the next human order number (TT-1001 first) from Local Mode storage or the Cloud counter transaction.
export async function allocateOrderNumber() {
  if (mode === "local") return await allocateOrderNumberLocal();
  if (mode === "cloud") return await allocateOrderNumberCloud();
  return failResult("UNKNOWN", "Sync is not ready yet.");
}

// Reserves a table for this session and seating, or resumes the same customer's existing reservation.
export async function reserveTable(tableId, sessionId, seatingId) {
  if (!isValidTableId(tableId) || typeof sessionId !== "string" || sessionId.length === 0 || typeof seatingId !== "string" || seatingId.length === 0) {
    return failResult("UNKNOWN", MSG_INVALID_TABLE_OR_CUSTOMER);
  }
  if (mode === "local") return await reserveTableLocal(tableId, sessionId, seatingId);
  if (mode === "cloud") return await reserveTableCloud(tableId, sessionId, seatingId);
  return failResult("UNKNOWN", "Sync is not ready yet.");
}

// Records throttled activity on the caller's own live reserved table, at most once per table in 60 seconds.
export async function touchTable(tableId, sessionId, seatingId) {
  if (!isValidTableId(tableId) || typeof sessionId !== "string" || sessionId.length === 0 || typeof seatingId !== "string" || seatingId.length === 0) {
    return failResult("UNKNOWN", MSG_INVALID_TABLE_OR_CUSTOMER);
  }
  if (mode === "local") return await touchTableLocal(tableId, sessionId, seatingId);
  if (mode === "cloud") return await touchTableCloud(tableId, sessionId, seatingId);
  return failResult("UNKNOWN", "Sync is not ready yet.");
}

// Submits an order exactly once per orderKey; parallel calls for the same key join the same in-flight promise.
export function submitOrder(orderPayload) {
  const orderKey = isPlainObject(orderPayload) ? orderPayload.orderKey : null;
  const canJoin = typeof orderKey === "string" && orderKey.length > 0 && orderKey.length <= 64;
  if (canJoin && pendingOrderAttempts.has(orderKey)) {
    return pendingOrderAttempts.get(orderKey);
  }
  const attempt = runSubmitOrderAttempt(orderPayload);
  const tracked = attempt.finally(function forgetAttempt() {
    if (canJoin && pendingOrderAttempts.get(orderKey) === tracked) {
      pendingOrderAttempts.delete(orderKey);
    }
  });
  if (canJoin) pendingOrderAttempts.set(orderKey, tracked);
  return tracked;
}

// Moves an order to the next staff-selected status after validating staff role and the allowed transition.
export async function setOrderStatus(orderKey, nextStatus) {
  if (!identity.isStaff) return failResult("NOT_ALLOWED", "Only staff can change order status");
  if (STAFF_NEXT_STATUSES.indexOf(nextStatus) === -1) return failResult("UNKNOWN", "Unknown status");
  if (!isValidOrderKey(orderKey)) return failResult("UNKNOWN", "Invalid order");
  if (mode === "local") return await setOrderStatusLocal(orderKey, nextStatus);
  if (mode === "cloud") return await setOrderStatusCloud(orderKey, nextStatus);
  return failResult("UNKNOWN", "Sync is not ready yet.");
}

// Sends a waiter request for the caller's own reserved live table, respecting the cooldown.
export async function requestWaiter(tableId, seatingId, type) {
  if (!isValidTableId(tableId) || typeof seatingId !== "string" || seatingId.length === 0 || WAITER_TYPES.indexOf(type) === -1) {
    return failResult("UNKNOWN", "Invalid waiter request");
  }
  if (mode === "local") return await requestWaiterLocal(tableId, seatingId, type);
  if (mode === "cloud") return await requestWaiterCloud(tableId, seatingId, type);
  return failResult("UNKNOWN", "Sync is not ready yet.");
}

// Acknowledges the active waiter call on a reserved table; staff only.
export async function acknowledgeWaiter(tableId, seatingId) {
  if (!identity.isStaff) return failResult("NOT_ALLOWED", "Only staff can acknowledge waiter calls");
  if (!isValidTableId(tableId) || typeof seatingId !== "string" || seatingId.length === 0) {
    return failResult("UNKNOWN", "No waiter call to acknowledge");
  }
  if (mode === "local") return await acknowledgeWaiterLocal(tableId, seatingId);
  if (mode === "cloud") return await acknowledgeWaiterCloud(tableId, seatingId);
  return failResult("UNKNOWN", "Sync is not ready yet.");
}

// Begins the two-stage clear by marking the matching active seating as clearing; staff only and idempotent when already clearing.
export async function beginClearTable(tableId, seatingId) {
  if (!identity.isStaff) return failResult("NOT_ALLOWED", "Only staff can clear tables.");
  if (!isValidTableId(tableId) || typeof seatingId !== "string" || seatingId.length === 0) {
    return failResult("UNKNOWN", MSG_INVALID_TABLE_OR_CUSTOMER);
  }
  if (mode === "local") return await beginClearTableLocal(tableId, seatingId);
  if (mode === "cloud") return await beginClearTableCloud(tableId, seatingId);
  return failResult("UNKNOWN", "Sync is not ready yet.");
}

// Finishes the clear: cancels or marks served every unfinished order of the clearing seating and replaces the table with {status:"free"}.
export async function finishClearTable(tableId, seatingId, unfinishedOrderAction) {
  if (!identity.isStaff) return failResult("NOT_ALLOWED", "Only staff can clear tables.");
  if (unfinishedOrderAction !== "cancel" && unfinishedOrderAction !== "served") {
    return failResult("UNKNOWN", "Unknown clear action");
  }
  if (!isValidTableId(tableId) || typeof seatingId !== "string" || seatingId.length === 0) {
    return failResult("UNKNOWN", MSG_INVALID_TABLE_OR_CUSTOMER);
  }
  if (mode === "local") return await finishClearTableLocal(tableId, seatingId, unfinishedOrderAction);
  if (mode === "cloud") return await finishClearTableCloud(tableId, seatingId, unfinishedOrderAction);
  return failResult("UNKNOWN", "Sync is not ready yet.");
}

// Registers a tables watcher and immediately serves the latest snapshot with {initial:true} when one exists.
export function watchTables(callback) {
  if (typeof callback !== "function") return function unsubscribeNoop() {};
  listeners.tables.add(callback);
  if (lastSnapshot.tables !== null) {
    safeCall(callback, [cloneTables(lastSnapshot.tables), { initial: true }]);
  }
  return makeUnsubscribe(listeners.tables, callback);
}

// Registers an orders watcher and immediately serves the latest snapshot with {initial:true} when one exists.
export function watchOrders(callback) {
  if (typeof callback !== "function") return function unsubscribeNoop() {};
  listeners.orders.add(callback);
  if (lastSnapshot.orders !== null) {
    safeCall(callback, [cloneOrders(lastSnapshot.orders), { initial: true }]);
  }
  return makeUnsubscribe(listeners.orders, callback);
}

// Registers a connection watcher and immediately reports the current status with {initial:true} when it is known.
export function watchConnection(callback) {
  if (typeof callback !== "function") return function unsubscribeNoop() {};
  listeners.connection.add(callback);
  if (lastSnapshot.connection !== null) {
    safeCall(callback, [lastSnapshot.connection, { initial: true }]);
  }
  return makeUnsubscribe(listeners.connection, callback);
}

// Signs staff in: Local Mode checks the optional convenience PIN; Cloud Mode signs in the counter's named app, verifies /staff/{uid} and attaches staff listeners.
export async function loginStaff(email, password) {
  if (mode === "local") {
    const pin = CONFIG.COUNTER_PIN;
    const pinIsEmpty = pin === "" || pin === undefined || pin === null;
    if (!pinIsEmpty && password !== pin) {
      return failResult("NOT_ALLOWED", "Incorrect PIN");
    }
    storageSet(STAFF_KEY, "true");
    identity.isStaff = true;
    return okResult({ identity: getCurrentIdentity() });
  }
  if (mode !== "cloud") return failResult("UNKNOWN", "Sync is not ready yet.");
  if (role !== "counter") return failResult("NOT_ALLOWED", "Staff login is only available on the counter page");
  const emailText = typeof email === "string" ? email.trim() : "";
  const passwordText = typeof password === "string" ? password : "";
  if (emailText.length === 0 || passwordText.length === 0) {
    return failResult("UNKNOWN", "Enter your staff email and password.");
  }
  if (!cloudReady()) return failResult("UNKNOWN", "Cloud Mode is not available. Reload the page and try again.");
  let credential = null;
  try {
    credential = await withWriteTimeout(cloud.authModule.signInWithEmailAndPassword(cloud.auth, emailText, passwordText));
  } catch (error) {
    if (isOwnTimeout(error)) return failResult("TIMEOUT", "Sign-in timed out.");
    return failResult("NOT_ALLOWED", "Incorrect email or password.");
  }
  const user = credential && credential.user ? credential.user : cloud.auth.currentUser;
  if (!user || typeof user.uid !== "string" || user.uid.length === 0) {
    await safeCloudSignOut();
    identity = { sessionId: null, isStaff: false };
    return failResult("NOT_ALLOWED", "Incorrect email or password.");
  }
  let staffValue = null;
  try {
    const staffSnapshot = await withWriteTimeout(cloud.api.get(cloud.api.ref(cloud.db, "staff/" + user.uid)));
    staffValue = staffSnapshot && typeof staffSnapshot.val === "function" ? staffSnapshot.val() : null;
  } catch (error) {
    await safeCloudSignOut();
    identity = { sessionId: null, isStaff: false };
    if (isOwnTimeout(error)) return failResult("TIMEOUT", "Sign-in timed out.");
    return failResult("UNKNOWN", "Could not verify staff access. Please try again.");
  }
  if (staffValue !== true) {
    await safeCloudSignOut();
    identity = { sessionId: null, isStaff: false };
    return failResult("NOT_ALLOWED", "This account is not staff.");
  }
  identity = { sessionId: user.uid, isStaff: true };
  lastSnapshot.tables = null;
  lastSnapshot.orders = null;
  attachCloudDataListeners(true);
  return okResult({ identity: getCurrentIdentity() });
}

// Signs staff out: Local Mode clears the staff flag; Cloud counter detaches staff listeners from its named app and signs out; Cloud customer is unchanged.
export async function logoutStaff() {
  if (mode === "local") {
    storageRemove(STAFF_KEY);
    identity.isStaff = false;
    return okResult({ identity: getCurrentIdentity() });
  }
  if (mode !== "cloud") return failResult("UNKNOWN", "Sync is not ready yet.");
  if (role !== "counter") {
    return okResult({ identity: getCurrentIdentity() });
  }
  detachCloudListeners();
  await safeCloudSignOut();
  identity = { sessionId: null, isStaff: false };
  lastSnapshot.tables = null;
  lastSnapshot.orders = null;
  serverTimeOffset = 0;
  updateConnectionStatus("reconnecting");
  return okResult({ identity: getCurrentIdentity() });
}

// Synchronously reports whether the current identity is signed in as staff.
export function verifyStaff() {
  return identity.isStaff === true;
}

// Returns the current time in milliseconds, corrected by the Firebase server clock offset in Cloud Mode.
export function getServerNow() {
  if (mode === "cloud") return Date.now() + serverTimeOffset;
  return Date.now();
}

// Reads one order by key for verification after a timeout or refresh; returns data.order null when it does not exist.
export async function getOrder(orderKey) {
  if (!isValidOrderKey(orderKey)) return failResult("UNKNOWN", "Invalid order");
  if (mode === "local") return getOrderLocal(orderKey);
  if (mode !== "cloud") return failResult("UNKNOWN", "Sync is not ready yet.");
  if (!cloudReady()) return failResult("UNKNOWN", "Cloud Mode is not available. Reload the page and try again.");
  try {
    const rawOrder = await cloudReadOrder(orderKey);
    if (!isPlainObject(rawOrder)) return okResult({ order: null });
    return okResult({ order: normalizeOrderRecord(orderKey, rawOrder) });
  } catch (error) {
    if (isOwnTimeout(error)) return failResult("TIMEOUT", MSG_NOT_CONFIRMED);
    if (isPermissionError(error)) return failResult("NOT_ALLOWED", "You do not have permission to read this order.");
    return failResult("UNKNOWN", "Could not check the order. Please try again.");
  }
}

// Replaces the Local Mode database with a fresh empty document after corrupt data or on user request; Cloud Mode refuses.
export function resetLocalData() {
  if (mode !== "local") return failResult("NOT_ALLOWED", "Reset is only available in Local Mode.");
  const db = freshLocalDb();
  const json = JSON.stringify(db);
  if (!storageSet(DB_STORAGE_KEY, json)) return failResult("UNKNOWN", "Could not reset local data on this device.");
  lastLocalRawJson = json;
  localCorrupt = false;
  lastTouchByTable.clear();
  lastSnapshot.tables = normalizeTables(db.tables);
  lastSnapshot.orders = {};
  postDbChanged();
  emitTables(lastSnapshot.tables, false);
  emitOrders(lastSnapshot.orders, false);
  updateConnectionStatus("local");
  return { success: true };
}

// Returns true when a cart or pending call belongs to the current identity and has a usable seating id.
function ownsStorageSlot(sessionId, seatingId) {
  if (typeof sessionId !== "string" || sessionId.length === 0) return false;
  if (sessionId !== identity.sessionId) return false;
  if (typeof seatingId !== "string" || seatingId.length === 0) return false;
  return true;
}

// Builds the localStorage key for one customer's cart at one seating.
function cartStorageKey(sessionId, seatingId) {
  return CART_PREFIX + sessionId + ":" + seatingId;
}

// Builds the localStorage key for one customer's pending submission at one seating.
function pendingStorageKey(sessionId, seatingId) {
  return PENDING_PREFIX + sessionId + ":" + seatingId;
}

// Saves the current customer's cart lines for one seating as JSON; foreign sessions are ignored and false is returned.
export function saveCart(sessionId, seatingId, lines) {
  if (!ownsStorageSlot(sessionId, seatingId)) return false;
  if (!Array.isArray(lines)) return false;
  try {
    return storageSet(cartStorageKey(sessionId, seatingId), JSON.stringify(lines));
  } catch (error) {
    return false;
  }
}

// Loads the current customer's cart array for one seating, returning [] when missing, foreign or corrupt.
export function loadCart(sessionId, seatingId) {
  if (!ownsStorageSlot(sessionId, seatingId)) return [];
  const raw = storageGet(cartStorageKey(sessionId, seatingId));
  if (raw === null) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

// Removes the current customer's saved cart for one seating; foreign sessions are ignored.
export function clearCart(sessionId, seatingId) {
  if (!ownsStorageSlot(sessionId, seatingId)) return false;
  return storageRemove(cartStorageKey(sessionId, seatingId));
}

// Saves the current customer's pending submission object for one seating as JSON; foreign sessions are ignored.
export function savePendingSubmission(sessionId, seatingId, pending) {
  if (!ownsStorageSlot(sessionId, seatingId)) return false;
  if (!isPlainObject(pending)) return false;
  try {
    return storageSet(pendingStorageKey(sessionId, seatingId), JSON.stringify(pending));
  } catch (error) {
    return false;
  }
}

// Loads the current customer's pending submission for one seating, returning null when missing, foreign or corrupt.
export function loadPendingSubmission(sessionId, seatingId) {
  if (!ownsStorageSlot(sessionId, seatingId)) return null;
  const raw = storageGet(pendingStorageKey(sessionId, seatingId));
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : null;
  } catch (error) {
    return null;
  }
}

// Removes the current customer's pending submission for one seating; foreign sessions are ignored.
export function clearPendingSubmission(sessionId, seatingId) {
  if (!ownsStorageSlot(sessionId, seatingId)) return false;
  return storageRemove(pendingStorageKey(sessionId, seatingId));
}

// ---------------------------------------------------------------------------
// Non-authoritative UI hint (which seating this browser last visited at a table)
// Kept inside sync.js because only this module may touch browser storage (§7.1).
// It never holds identity or cart data: it only lets a refresh after staff Clear
// show "Session Closed" instead of silently reserving the table again (§11, T12).
// ---------------------------------------------------------------------------

// Builds the storage key for this customer identity's UI hint.
function uiHintStorageKey() {
  return "tabletap:v1:ui:" + String(identity.sessionId);
}

// Saves { tableId, seatingId } as the last-visit hint for the current identity; ignores junk input.
export function saveUiHint(hint) {
  if (identity.sessionId === null) return false;
  if (!isPlainObject(hint)) return false;
  if (typeof hint.tableId !== "string" || typeof hint.seatingId !== "string") return false;
  return storageSet(uiHintStorageKey(), JSON.stringify({ tableId: hint.tableId, seatingId: hint.seatingId }));
}

// Loads the last-visit hint for the current identity, or null when absent/unreadable.
export function loadUiHint() {
  if (identity.sessionId === null) return null;
  const raw = storageGet(uiHintStorageKey());
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!isPlainObject(parsed)) return null;
    if (typeof parsed.tableId !== "string" || typeof parsed.seatingId !== "string") return null;
    return { tableId: parsed.tableId, seatingId: parsed.seatingId };
  } catch (error) {
    return null;
  }
}

// Removes the last-visit hint for the current identity.
export function clearUiHint() {
  if (identity.sessionId === null) return false;
  return storageRemove(uiHintStorageKey());
}
