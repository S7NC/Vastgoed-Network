export const CURRENCIES = ["EUR", "USD", "GBP", "CHF", "BTC"] as const;
export type DisplayCurrency = (typeof CURRENCIES)[number];
const STORAGE_KEY = "vastgoed:currency";
const MAX_AGE = 15 * 60 * 1000;
const ENDPOINT = "https://api.coinbase.com/v2/exchange-rates?currency=EUR";
let preference: DisplayCurrency | null = null;
let initialized = false;
let rates: Record<string, number> = Object.create(null);
let fetchedAt = 0;
let pending: Promise<void> | null = null;
let failed = false;
const controls = new Map<
  Element,
  { select: HTMLSelectElement; status: HTMLElement }
>();

function supported(value: unknown): value is DisplayCurrency {
  return CURRENCIES.includes(value as DisplayCurrency);
}

export function getCurrency(): DisplayCurrency | null {
  return preference;
}

export function convertPrice(
  value: number,
  currency: string,
): { value: number; currency: DisplayCurrency } | null {
  const source = currency.trim().toUpperCase();
  if (
    !preference ||
    source === preference ||
    !Number.isFinite(value) ||
    value < 0 ||
    Date.now() - fetchedAt >= MAX_AGE ||
    !rates[source] ||
    !rates[preference]
  )
    return null;
  const converted = (value / rates[source]) * rates[preference];
  return Number.isFinite(converted) && (value === 0 || converted > 0)
    ? { value: converted, currency: preference }
    : null;
}

function notify(): void {
  const message = !preference
    ? "Showing original asking prices."
    : pending
      ? "Loading exchange rates; showing original prices where unavailable."
      : failed || Date.now() - fetchedAt >= MAX_AGE
        ? "Exchange rates unavailable; showing original prices."
        : "Estimates using external Coinbase exchange rates. Original asking prices are shown; unavailable currencies remain original.";
  for (const { select, status } of controls.values()) {
    select.value = preference ?? "";
    status.textContent = message;
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("vastgoed:currencychange"));
  }
}

async function loadRates(): Promise<void> {
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const data = await Promise.race([
      (async () => {
        const response = await fetch(ENDPOINT, {
          method: "GET",
          signal: controller.signal,
          credentials: "omit",
          referrerPolicy: "no-referrer",
        });
        if (!response.ok) throw new Error("Exchange rates unavailable");
        return response.json();
      })(),
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => {
          controller.abort();
          reject(new Error("Exchange rate timeout"));
        }, 8000);
      }),
    ]);
    if (
      data?.data?.currency !== "EUR" ||
      !data.data.rates ||
      typeof data.data.rates !== "object"
    ) {
      throw new Error("Invalid exchange rates");
    }
    const valid: Record<string, number> = Object.create(null);
    for (const [code, raw] of Object.entries(data.data.rates)) {
      if (
        !/^[A-Z0-9]+$/.test(code) ||
        (typeof raw !== "string" && typeof raw !== "number")
      )
        continue;
      const rate = Number(raw);
      if (Number.isFinite(rate) && rate > 0) valid[code] = rate;
    }
    if (valid.EUR !== 1 || CURRENCIES.some((code) => !valid[code])) {
      throw new Error("Incomplete exchange rates");
    }
    rates = valid;
    fetchedAt = Date.now();
    failed = false;
  } catch {
    rates = Object.create(null);
    failed = true;
  } finally {
    clearTimeout(timeout);
  }
}

function requestRates(): Promise<void> {
  return (pending ??= loadRates().finally(() => {
    pending = null;
  }));
}

/** Explicit, read-only conversion. Shares rates without changing display preferences. */
export async function lookupConversion(
  value: number,
  sourceCurrency: string,
  currency: DisplayCurrency,
): Promise<{
  value: number;
  currency: DisplayCurrency;
  expiresAt: number;
} | null> {
  const source = sourceCurrency.trim().toUpperCase();
  if (!Number.isFinite(value) || value <= 0 || !source || !supported(currency))
    return null;
  if (failed || Date.now() - fetchedAt >= MAX_AGE || !rates[currency])
    await requestRates();
  if (
    failed ||
    Date.now() - fetchedAt >= MAX_AGE ||
    !rates[source] ||
    !rates[currency]
  )
    return null;
  const converted = (value / rates[source]) * rates[currency];
  return Number.isFinite(converted) && converted > 0
    ? { value: converted, currency, expiresAt: fetchedAt + MAX_AGE }
    : null;
}

/** Null restores original currency. Invalid preferences are ignored. */
export async function setCurrency(
  currency: DisplayCurrency | null,
): Promise<void> {
  if (currency !== null && !supported(currency)) return;
  preference = currency;
  try {
    if (currency) localStorage.setItem(STORAGE_KEY, currency);
    else localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* Storage may be disabled. Keep the in-memory preference. */
  }
  if (
    currency &&
    (failed || Date.now() - fetchedAt >= MAX_AGE || !rates[currency])
  ) {
    void requestRates();
  }
  notify();
  if (pending) {
    await pending;
    notify();
  }
}

/** Safe to call again after footer markup is replaced. No default network request. */
export function initCurrency(): void {
  if (!initialized) {
    initialized = true;
    try {
      const stored = localStorage.getItem(STORAGE_KEY);
      if (supported(stored)) preference = stored;
    } catch {
      /* Original currency is the default when storage is unavailable. */
    }
  }
  if (typeof document !== "undefined") {
    for (const slot of document.querySelectorAll("[data-currency-slot]")) {
      if (controls.has(slot)) continue;
      const label = document.createElement("label");
      label.append("Display currency ");
      const select = document.createElement("select");
      for (const [value, text] of [
        ["", "Original currency"],
        ...CURRENCIES.map((code) => [
          code,
          code === "BTC" ? "Bitcoin (BTC)" : code,
        ]),
      ]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = text;
        select.append(option);
      }
      select.addEventListener("change", () => {
        void setCurrency(supported(select.value) ? select.value : null);
      });
      label.append(select);
      const status = document.createElement("small");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      slot.replaceChildren(label, status);
      controls.set(slot, { select, status });
    }
    for (const slot of controls.keys()) {
      if (!slot.isConnected) controls.delete(slot);
    }
  }
  void setCurrency(preference);
}
