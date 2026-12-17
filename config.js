/**
 * TableTap configuration data: brand, table, timing, tax, staff PIN and Firebase settings.
 * Exports only CONFIG. Never imports anything and never touches storage, network or the DOM.
 * The Firebase web settings below are project identifiers, not secrets; database rules protect data.
 */

export const CONFIG = {
  BRAND_NAME: "TableTap",
  BRAND_TAGLINE: "Tap. Reserve. Order.",
  CURRENCY_SYMBOL: "Rs.",
  TOTAL_TABLES: 12,
  // Percentage tax applied to the subtotal and rounded to whole rupees.
  TAX_RATE_PERCENT: 0,
  WAIT_WARN_MINUTES: 5,
  WAIT_CRITICAL_MINUTES: 10,
  RESERVATION_STALE_MINUTES: 45,
  // SEATING_IDLE_HOURS: hours a seating may stay idle before it expires.
  // 3 hours = 10,800,000 ms. This limit is repeated inside database.rules.json -
  // change both together.
  SEATING_IDLE_HOURS: 3,
  WAITER_CALL_COOLDOWN_SECONDS: 30,
  WRITE_TIMEOUT_MS: 8000,
  // COUNTER_PIN is a Local Mode convenience only, never real security.
  // "" means the Local Mode staff area needs no PIN (one click to enter).
  COUNTER_PIN: "",
  // Public Firebase web app configuration; these values are not secrets.
  // Any "REPLACE_ME" value keeps the app in Local Mode. Replace every value to use Cloud Mode.
  FIREBASE: { apiKey: "REPLACE_ME", authDomain: "REPLACE_ME", databaseURL: "REPLACE_ME", projectId: "REPLACE_ME", appId: "REPLACE_ME" }
};
