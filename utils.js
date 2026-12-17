/**
 * TableTap shared helpers: formatting, table IDs, money maths, modifier normalisation, derived status,
 * bill/revenue checks, CSV escaping and safe DOM creation. Exports the contract's formatting functions,
 * label constants and pure helpers. Never touches storage, network, timers or global DOM state;
 * createEl and clearEl only create or change the nodes passed to them.
 */

import { CONFIG } from "./config.js";
import { getMenuItemById, getModifierGroup } from "./menu-data.js";

export const ORDER_STATUS_LABELS = { pending: "Pending", preparing: "Preparing", ready: "Ready", served: "Served", cancelled: "Cancelled" };
export const TABLE_STATUS_LABELS = { free: "Free", reserved: "Reserved", pending: "Pending", preparing: "Preparing", ready: "Ready", clearing: "Clearing" };
export const WAITER_TYPES = [
  { id: "water", label: "Water" },
  { id: "bill", label: "Bill" },
  { id: "napkins", label: "Napkins / Cutlery" },
  { id: "help", label: "Need Help" }
];

/**
 * Internal helper: pads a whole number to two digits for clocks and timestamps.
 * Takes a non-negative integer; returns a string such as "07".
 */
function padTwo(number) {
  if (number < 10) return "0" + String(number);
  return String(number);
}

/**
 * Formats whole rupees for display, for example 1140 becomes "Rs. 1,140".
 * Adds the configured currency symbol and thousands commas; invalid amounts become zero.
 */
export function formatMoney(amount) {
  const number = Number(amount);
  const value = Number.isFinite(number) ? Math.round(number) : 0;
  const digits = String(Math.abs(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  if (value < 0) return CONFIG.CURRENCY_SYMBOL + " -" + digits;
  return CONFIG.CURRENCY_SYMBOL + " " + digits;
}

/**
 * Formats a duration in milliseconds as a running clock: "M:SS" under one hour and
 * "H:MM:SS" from one hour onward. Negative, NaN or non-numeric input shows "0:00".
 */
export function formatElapsed(ms) {
  const milliseconds = Number(ms);
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return "0:00";
  const totalSeconds = Math.floor(milliseconds / 1000);
  const seconds = totalSeconds % 60;
  if (totalSeconds < 3600) {
    const minutes = Math.floor(totalSeconds / 60);
    return String(minutes) + ":" + padTwo(seconds);
  }
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return String(hours) + ":" + padTwo(minutes) + ":" + padTwo(seconds);
}

/**
 * Formats a timestamp as the device's local 24-hour clock time, for example "18:09".
 * Used for the counter clock and history rows. Takes milliseconds; returns "HH:MM".
 */
export function formatClockTime(ms) {
  const date = new Date(Number(ms));
  return padTwo(date.getHours()) + ":" + padTwo(date.getMinutes());
}

/**
 * Formats a timestamp as a short local date and 24-hour time, for example "17 Dec, 14:05".
 * Month names are fixed English abbreviations so the output never depends on browser locale.
 */
export function formatDateTime(ms) {
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const date = new Date(Number(ms));
  const day = date.getDate();
  const month = monthNames[date.getMonth()];
  return String(day) + " " + month + ", " + padTwo(date.getHours()) + ":" + padTwo(date.getMinutes());
}

/**
 * Converts a ?table= query value into a stored table ID such as "t4".
 * Accepts a whole number from 1 to CONFIG.TOTAL_TABLES as a number or a digits-only string
 * (trimmed). Decimals, negatives, empty text, words and out-of-range numbers return null.
 */
export function parseTableId(raw) {
  let text = "";
  if (typeof raw === "number") {
    if (!Number.isInteger(raw)) return null;
    text = String(raw);
  } else if (typeof raw === "string") {
    text = raw.trim();
    if (!/^\d+$/.test(text)) return null;
  } else {
    return null;
  }
  const number = Number(text);
  if (!Number.isInteger(number) || number < 1 || number > CONFIG.TOTAL_TABLES) return null;
  return "t" + String(number);
}

/**
 * Converts a stored table ID like "t4" back into its table number, or null when invalid.
 * Shared by table-ID validation and by labels such as "Table 4".
 */
export function tableNumberFromId(tableId) {
  if (typeof tableId !== "string") return null;
  if (!/^t[1-9]\d*$/.test(tableId)) return null;
  const number = Number(tableId.slice(1));
  if (!Number.isInteger(number) || number < 1 || number > CONFIG.TOTAL_TABLES) return null;
  return number;
}

/**
 * Checks that a table ID is exactly one of "t1" to "t12" for the configured table count.
 * Used before reserving or addressing a table. Returns true or false.
 */
export function isValidTableId(tableId) {
  return tableNumberFromId(tableId) !== null;
}

/**
 * Cleans a single-line or multi-line text input by converting it to a string and trimming
 * leading and trailing whitespace. It does not decode HTML; rendering always uses textContent.
 */
export function sanitizeText(raw) {
  return String(raw ?? "").trim();
}

/**
 * Checks whether trimmed text fits an allowed character count, such as 100 for an item note
 * or 200 for a kitchen note. Returns true when the trimmed length is within maxLength.
 */
export function isNoteWithinLimit(text, maxLength) {
  const limit = Number(maxLength);
  if (!Number.isFinite(limit) || limit < 0) return false;
  return sanitizeText(text).length <= limit;
}

/**
 * Builds the canonical modifier list for an item, so prices never trust the browser's numbers.
 * For each group the item offers (in menu order) it keeps the supplied choice when that choice
 * is a real option, otherwise it falls back to the group's first option. priceDelta always
 * comes from MODIFIER_GROUPS. Extra groups and unknown items produce no entries.
 */
export function normalizeModifiers(itemId, modifiers) {
  const item = getMenuItemById(itemId);
  if (item === null) return [];
  const supplied = Array.isArray(modifiers) ? modifiers : [];
  const normalized = [];
  for (const groupId of item.modifierGroups) {
    const group = getModifierGroup(groupId);
    if (group === null || !Array.isArray(group.options) || group.options.length === 0) continue;
    let chosenOption = null;
    for (const entry of supplied) {
      if (entry === null || typeof entry !== "object") continue;
      if (entry.group !== group.id) continue;
      for (const option of group.options) {
        if (option.name === entry.choice) {
          chosenOption = option;
          break;
        }
      }
      if (chosenOption !== null) break;
    }
    if (chosenOption === null) chosenOption = group.options[0];
    normalized.push({ group: group.id, choice: chosenOption.name, priceDelta: chosenOption.priceDelta });
  }
  return normalized;
}

/**
 * Creates a deterministic text signature for a cart line from its item, modifiers and note.
 * Two adds with the same signature may be merged; any different choice or note is a new line.
 */
export function lineSignature(itemId, modifiers, note) {
  let modifierText = "";
  if (Array.isArray(modifiers)) {
    const parts = [];
    for (const modifier of modifiers) {
      if (modifier === null || typeof modifier !== "object") continue;
      parts.push(String(modifier.group) + "=" + String(modifier.choice));
    }
    modifierText = parts.join(",");
  }
  return String(itemId) + "|" + modifierText + "|" + sanitizeText(note);
}

/**
 * Adds the menu price deltas of chosen modifiers to an item's base price to get one unit price.
 * Non-numeric values count as zero so a malformed line never produces NaN.
 */
export function unitPrice(basePrice, modifiers) {
  const base = Number(basePrice);
  let total = Number.isFinite(base) ? base : 0;
  if (Array.isArray(modifiers)) {
    for (const modifier of modifiers) {
      if (modifier === null || typeof modifier !== "object") continue;
      const delta = Number(modifier.priceDelta);
      if (Number.isFinite(delta)) total += delta;
    }
  }
  return total;
}

/**
 * Returns the line total for a cart or order line: its unit price multiplied by its quantity.
 * Non-numeric inputs count as zero.
 */
export function priceLine(line) {
  if (line === null || typeof line !== "object") return 0;
  const unit = Number(line.unitPrice);
  const quantity = Number(line.qty);
  if (!Number.isFinite(unit) || !Number.isFinite(quantity)) return 0;
  return unit * quantity;
}

/**
 * Totals a list of lines: subtotal is the sum of the line totals, tax is the rounded percentage
 * (CONFIG.TAX_RATE_PERCENT unless a rate is passed, as tests do), and total is subtotal plus tax.
 */
export function calculateTotals(lines, taxRatePercent = CONFIG.TAX_RATE_PERCENT) {
  let subtotal = 0;
  if (Array.isArray(lines)) {
    for (const line of lines) subtotal += priceLine(line);
  }
  const rate = Number(taxRatePercent);
  const safeRate = Number.isFinite(rate) ? rate : 0;
  const taxAmount = Math.round(subtotal * safeRate / 100);
  return { subtotal: subtotal, taxAmount: taxAmount, total: subtotal + taxAmount };
}

/**
 * Internal helper: turns an orders snapshot into an array, accepting either an object map
 * keyed by orderKey or an array. Anything else becomes an empty list.
 */
function ordersToArray(orders) {
  if (Array.isArray(orders)) return orders;
  if (orders !== null && typeof orders === "object") return Object.values(orders);
  return [];
}

/**
 * Internal helper: orders sort oldest first by createdAt, then by orderId alphabetically.
 * Missing timestamps sort last so malformed records never break the list.
 */
function compareOrders(first, second) {
  const firstTime = Number(first && first.createdAt);
  const secondTime = Number(second && second.createdAt);
  const firstKey = Number.isFinite(firstTime) ? firstTime : Infinity;
  const secondKey = Number.isFinite(secondTime) ? secondTime : Infinity;
  if (firstKey !== secondKey) return firstKey - secondKey;
  const firstId = String((first && first.orderId) ?? "");
  const secondId = String((second && second.orderId) ?? "");
  if (firstId < secondId) return -1;
  if (firstId > secondId) return 1;
  return 0;
}

/**
 * Returns the orders that belong to one seating: both tableId and seatingId must match.
 * Accepts the orders snapshot as an object map or an array and sorts oldest first
 * (createdAt ascending, then orderId). A missing tableId or seatingId matches nothing.
 */
export function getSeatingOrders(orders, tableId, seatingId) {
  if (typeof tableId !== "string" || tableId === "") return [];
  if (typeof seatingId !== "string" || seatingId === "") return [];
  const matches = [];
  for (const order of ordersToArray(orders)) {
    if (order === null || typeof order !== "object") continue;
    if (order.tableId === tableId && order.seatingId === seatingId) matches.push(order);
  }
  matches.sort(compareOrders);
  return matches;
}

/**
 * Counts the unfinished orders (pending, preparing or ready) for one table and seating.
 * Used by the counter's KPI and table cards. Returns an integer.
 */
export function countOpenOrders(orders, tableId, seatingId) {
  let count = 0;
  for (const order of getSeatingOrders(orders, tableId, seatingId)) {
    if (order.status === "pending" || order.status === "preparing" || order.status === "ready") count += 1;
  }
  return count;
}

/**
 * Picks the order the kitchen should show first for a seating. Urgency is pending, then
 * preparing, then ready; served and cancelled orders are skipped. Within a status the oldest
 * order wins. Returns the order object or null when none is active.
 */
export function getMostUrgentOrder(orders, tableId, seatingId) {
  const seatingOrders = getSeatingOrders(orders, tableId, seatingId);
  const urgency = ["pending", "preparing", "ready"];
  for (const status of urgency) {
    for (const order of seatingOrders) {
      if (order.status === status) return order;
    }
  }
  return null;
}

/**
 * Derives the status shown on screen without ever writing it back to the table record.
 * Clearing tables stay clearing; free or missing tables are free. Otherwise (reserved) the
 * seating's own orders decide: any pending, else any preparing, else any ready, else reserved.
 * Only orders matching both the table's tableId and seatingId are considered.
 */
export function deriveTableStatus(table, orders) {
  if (table === null || typeof table !== "object") return "free";
  if (table.status === "clearing") return "clearing";
  if (table.status !== "reserved") return "free";
  const seatingOrders = getSeatingOrders(orders, table.tableId, table.seatingId);
  let hasPreparing = false;
  let hasReady = false;
  for (const order of seatingOrders) {
    if (order.status === "pending") return "pending";
    if (order.status === "preparing") hasPreparing = true;
    if (order.status === "ready") hasReady = true;
  }
  if (hasPreparing) return "preparing";
  if (hasReady) return "ready";
  return "reserved";
}

/**
 * Reports whether a reserved seating has gone idle for longer than SEATING_IDLE_HOURS.
 * Measures from lastActivityAt, or reservedAt when activity was never recorded. The table is
 * not released here; callers only use this to refuse new orders and show the timeout message.
 */
export function isSeatingExpired(table, nowMs) {
  if (table === null || typeof table !== "object" || table.status !== "reserved") return false;
  const now = Number(nowMs);
  if (!Number.isFinite(now)) return false;
  let reference = table.lastActivityAt;
  if (reference === null || reference === undefined) reference = table.reservedAt;
  if (reference === null || reference === undefined) reference = now;
  const referenceTime = Number(reference);
  if (!Number.isFinite(referenceTime)) return false;
  return now - referenceTime > CONFIG.SEATING_IDLE_HOURS * 3600000;
}

/**
 * Flags a reserved table whose customer has not ordered anything for longer than
 * RESERVATION_STALE_MINUTES. Staff see the flag; nothing is released automatically.
 * Only orders of this exact table and seating count, so another visit's order never hides it.
 */
export function isStaleReservation(table, orders, nowMs) {
  if (table === null || typeof table !== "object" || table.status !== "reserved") return false;
  if (table.reservedAt === null || table.reservedAt === undefined) return false;
  const now = Number(nowMs);
  const reservedAt = Number(table.reservedAt);
  if (!Number.isFinite(now) || !Number.isFinite(reservedAt)) return false;
  if (now - reservedAt <= CONFIG.RESERVATION_STALE_MINUTES * 60000) return false;
  const seatingOrders = getSeatingOrders(orders, table.tableId, table.seatingId);
  return seatingOrders.length === 0;
}

/**
 * Independently recomputes an order's money from menu-data and compares it with the stored
 * numbers. Each line must name a real menu item; each modifier must be a real group and option
 * whose priceDelta is taken from the menu, never from the order. Unknown items, unknown
 * modifiers (delta counted as zero) and quantities outside whole numbers 1..20 add an issue;
 * unknown lines and invalid-quantity lines contribute zero. Tax is rounded per CONFIG.
 * Returns { ok, issues, stored, verified }; ok is true only when there are no issues and all
 * three stored numbers are integers equal to the verified subtotal, tax and total.
 */
export function verifyOrderTotals(order) {
  const source = (order !== null && typeof order === "object") ? order : {};
  const issues = [];
  const lines = Array.isArray(source.items) ? source.items : [];
  let subtotal = 0;

  for (const rawLine of lines) {
    const line = (rawLine !== null && typeof rawLine === "object") ? rawLine : {};
    const item = getMenuItemById(line.itemId);
    if (item === null) {
      issues.push("unknown item: " + String(line.itemId));
      continue;
    }
    let verifiedUnitPrice = item.price;
    const modifiers = Array.isArray(line.modifiers) ? line.modifiers : [];
    for (const rawModifier of modifiers) {
      const modifier = (rawModifier !== null && typeof rawModifier === "object") ? rawModifier : {};
      const group = getModifierGroup(modifier.group);
      let option = null;
      if (group !== null) {
        for (const candidate of group.options) {
          if (candidate.name === modifier.choice) {
            option = candidate;
            break;
          }
        }
      }
      if (option === null) {
        issues.push("unknown modifier: " + String(modifier.group) + "/" + String(modifier.choice));
      } else {
        verifiedUnitPrice += option.priceDelta;
      }
    }
    const quantity = line.qty;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
      issues.push("invalid quantity");
      continue;
    }
    subtotal += verifiedUnitPrice * quantity;
  }

  const taxRate = Number(CONFIG.TAX_RATE_PERCENT);
  const taxAmount = Math.round(subtotal * taxRate / 100);
  const total = subtotal + taxAmount;
  const stored = { subtotal: source.subtotal, taxAmount: source.taxAmount, total: source.total };
  const verified = { subtotal: subtotal, taxAmount: taxAmount, total: total };
  const storedAreIntegers = Number.isInteger(stored.subtotal) && Number.isInteger(stored.taxAmount) && Number.isInteger(stored.total);
  const matches = stored.subtotal === verified.subtotal && stored.taxAmount === verified.taxAmount && stored.total === verified.total;
  return { ok: issues.length === 0 && storedAreIntegers && matches, issues: issues, stored: stored, verified: verified };
}

/**
 * Returns the verified bill for one seating: the sum of each non-cancelled order's recomputed
 * total from verifyOrderTotals. Served orders stay on the bill; cancelled ones are excluded.
 */
export function calculateSeatingBill(orders, tableId, seatingId) {
  let bill = 0;
  for (const order of getSeatingOrders(orders, tableId, seatingId)) {
    if (order.status === "cancelled") continue;
    bill += verifyOrderTotals(order).verified.total;
  }
  return bill;
}

/**
 * Internal helper: returns the local timestamp (ms) of midnight at the start of the day
 * containing nowMs. Local time matters because "today" means the café's own calendar day.
 */
function startOfLocalDay(nowMs) {
  const date = new Date(Number(nowMs));
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * Sums the verified totals of served orders whose servedAt is at or after local midnight
 * of nowMs. This is the Revenue KPI; stored totals are never trusted for money.
 */
export function revenueForDay(orders, nowMs) {
  const dayStart = startOfLocalDay(nowMs);
  let revenue = 0;
  for (const order of ordersToArray(orders)) {
    if (order === null || typeof order !== "object") continue;
    if (order.status !== "served") continue;
    if (order.servedAt === null || order.servedAt === undefined) continue;
    const servedAt = Number(order.servedAt);
    if (!Number.isFinite(servedAt) || servedAt < dayStart) continue;
    revenue += verifyOrderTotals(order).verified.total;
  }
  return revenue;
}

/**
 * Counts orders completed today: served status with servedAt at or after local midnight
 * of nowMs. Used for the Completed Today KPI on the counter.
 */
export function completedTodayCount(orders, nowMs) {
  const dayStart = startOfLocalDay(nowMs);
  let count = 0;
  for (const order of ordersToArray(orders)) {
    if (order === null || typeof order !== "object") continue;
    if (order.status !== "served") continue;
    if (order.servedAt === null || order.servedAt === undefined) continue;
    const servedAt = Number(order.servedAt);
    if (!Number.isFinite(servedAt) || servedAt < dayStart) continue;
    count += 1;
  }
  return count;
}

/**
 * Turns one value into a safe CSV cell: always wrapped in double quotes, with inner quotes
 * doubled. A leading apostrophe is added to cells starting with = + - @, tab or carriage
 * return so spreadsheet apps treat them as text, never as formulas.
 */
export function csvCell(value) {
  let text = "";
  if (value !== null && value !== undefined) text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return '"' + text.replaceAll('"', '""') + '"';
}

/**
 * Builds CSV text from an array of rows (each row an array of cell values) for history export.
 * Every cell goes through csvCell, cells are joined with commas, rows with CRLF and a final
 * CRLF is added. A non-array input returns an empty string.
 */
export function buildCsv(rows) {
  if (!Array.isArray(rows)) return "";
  const lines = [];
  for (const row of rows) {
    const cells = Array.isArray(row) ? row : [];
    const encodedCells = [];
    for (const value of cells) encodedCells.push(csvCell(value));
    lines.push(encodedCells.join(","));
  }
  return lines.join("\r\n") + "\r\n";
}

/**
 * Creates a DOM element safely: a tag name plus options { className, text, attrs, children }.
 * Sets the class name and text via textContent, attributes via setAttribute (skipping null or
 * undefined), and appends existing nodes or string children as text nodes. Never uses HTML
 * markup strings, so user text cannot become executable markup. Returns the new element.
 */
export function createEl(tagName, options = {}) {
  const opts = (options !== null && typeof options === "object") ? options : {};
  const element = document.createElement(tagName);
  if (typeof opts.className === "string") {
    element.className = opts.className;
  }
  if (opts.text !== undefined && opts.text !== null) {
    element.textContent = String(opts.text);
  }
  const attrs = (opts.attrs !== null && typeof opts.attrs === "object") ? opts.attrs : {};
  for (const name of Object.keys(attrs)) {
    const value = attrs[name];
    if (value === undefined || value === null) continue;
    element.setAttribute(name, String(value));
  }
  const children = Array.isArray(opts.children) ? opts.children : [];
  for (const child of children) {
    if (typeof child === "string") {
      element.appendChild(document.createTextNode(child));
    } else if (child !== null && child !== undefined) {
      element.appendChild(child);
    }
  }
  return element;
}

/**
 * Empties a DOM node by removing each child node in turn. Used before re-rendering a list,
 * so old content is removed without trusting or rebuilding HTML strings.
 */
export function clearEl(node) {
  if (node === null || node === undefined) return;
  if (typeof node.removeChild !== "function") return;
  while (node.firstChild) {
    node.removeChild(node.firstChild);
  }
}
