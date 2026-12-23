import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Listing } from "./model";

const rateData = () => ({
  data: {
    currency: "EUR",
    rates: { EUR: "1", USD: "1.2", GBP: "0.8", CHF: "0.9", BTC: "0.00002" },
  },
});

describe("display currency", () => {
  let storage: Map<string, string>;
  let fetcher: ReturnType<typeof vi.fn>;
  let events: EventTarget;

  beforeEach(() => {
    vi.resetModules();
    storage = new Map();
    vi.stubGlobal("localStorage", {
      getItem: vi.fn((key: string) => storage.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
      removeItem: vi.fn((key: string) => storage.delete(key)),
    });
    events = new EventTarget();
    vi.stubGlobal("window", events);
    fetcher = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => rateData() });
    vi.stubGlobal("fetch", fetcher);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("keeps the original default without fetching, including invalid stored preferences", async () => {
    storage.set("vastgoed:currency", "DOGE");
    const currency = await import("./currency");
    currency.initCurrency();
    expect(currency.getCurrency()).toBeNull();
    expect(currency.convertPrice(100, "EUR")).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("converts cross-rates, persists selection, emits updates and reuses fresh rates", async () => {
    const changed = vi.fn();
    events.addEventListener("vastgoed:currencychange", changed);
    const currency = await import("./currency");
    const loading = currency.setCurrency("BTC");
    expect(currency.convertPrice(100, "EUR")).toBeNull();
    await loading;
    expect(currency.convertPrice(120, "USD")).toEqual({
      value: 0.002,
      currency: "BTC",
    });
    expect(storage.get("vastgoed:currency")).toBe("BTC");
    expect(changed).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[0][0]).toBe(
      "https://api.coinbase.com/v2/exchange-rates?currency=EUR",
    );
    await currency.setCurrency("USD");
    expect(currency.convertPrice(1, "BTC")?.value).toBeCloseTo(60000, 8);
    expect(currency.convertPrice(1, "BTC")?.currency).toBe("USD");
    expect(fetcher).toHaveBeenCalledTimes(1);
    await currency.setCurrency(null);
    expect(currency.convertPrice(100, "EUR")).toBeNull();
    expect(storage.has("vastgoed:currency")).toBe(false);
  });

  it("restores an explicitly stored preference on initialization", async () => {
    storage.set("vastgoed:currency", "CHF");
    const currency = await import("./currency");
    currency.initCurrency();
    await currency.setCurrency(currency.getCurrency());
    expect(currency.getCurrency()).toBe("CHF");
    expect(currency.convertPrice(100, "EUR")).toEqual({
      value: 90,
      currency: "CHF",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("works when storage access is denied", async () => {
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("denied");
      },
      setItem() {
        throw new Error("denied");
      },
      removeItem() {
        throw new Error("denied");
      },
    });
    const currency = await import("./currency");
    expect(() => currency.initCurrency()).not.toThrow();
    await expect(currency.setCurrency("GBP")).resolves.toBeUndefined();
    expect(currency.convertPrice(100, "EUR")).toEqual({
      value: 80,
      currency: "GBP",
    });
  });

  it.each(["0", "-1", "Infinity", "NaN", "", null, true, {}])(
    "rejects invalid required rates: %j",
    async (invalid) => {
      const data = rateData();
      (data.data.rates as Record<string, unknown>).BTC = invalid;
      fetcher.mockResolvedValue({ ok: true, json: async () => data });
      const currency = await import("./currency");
      await currency.setCurrency("BTC");
      expect(currency.convertPrice(100, "EUR")).toBeNull();
    },
  );

  it("rejects unknown currencies, nonfinite amounts, negatives and unchanged currencies", async () => {
    const currency = await import("./currency");
    await currency.setCurrency("EUR");
    for (const [value, code] of [
      [100, "XYZ"],
      [100, "__proto__"],
      [NaN, "USD"],
      [Infinity, "USD"],
      [-1, "USD"],
      [100, "EUR"],
    ] as const) {
      expect(currency.convertPrice(value, code)).toBeNull();
    }
    expect(currency.convertPrice(0, "USD")).toEqual({
      value: 0,
      currency: "EUR",
    });
  });

  it.each(["http", "network", "json", "base", "missing"])(
    "keeps original prices on %s failure and can retry",
    async (failure) => {
      fetcher.mockImplementationOnce(async () => {
        if (failure === "network") throw new Error("offline");
        return {
          ok: failure !== "http",
          json: async () => {
            if (failure === "json") throw new Error("bad JSON");
            return failure === "base"
              ? { data: { currency: "USD", rates: rateData().data.rates } }
              : {};
          },
        };
      });
      const changed = vi.fn();
      events.addEventListener("vastgoed:currencychange", changed);
      const currency = await import("./currency");
      await expect(currency.setCurrency("USD")).resolves.toBeUndefined();
      expect(changed).toHaveBeenCalledTimes(2);
      expect(currency.convertPrice(100, "EUR")).toBeNull();
      await currency.setCurrency("USD");
      expect(currency.convertPrice(100, "EUR")).toEqual({
        value: 120,
        currency: "USD",
      });
    },
  );

  it("times out stalled requests and ignores responses arriving after the timeout", async () => {
    vi.useFakeTimers();
    let resolve!: (value: unknown) => void;
    fetcher.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const currency = await import("./currency");
    const request = currency.setCurrency("BTC");
    await vi.advanceTimersByTimeAsync(8000);
    await request;
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    resolve({ ok: true, json: async () => rateData() });
    await Promise.resolve();
    expect(currency.convertPrice(100, "EUR")).toBeNull();
  });

  it("expires cached rates after fifteen minutes and refreshes on selection", async () => {
    vi.useFakeTimers();
    const currency = await import("./currency");
    await currency.setCurrency("USD");
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    expect(currency.convertPrice(100, "EUR")).toBeNull();
    await currency.setCurrency("GBP");
    expect(currency.convertPrice(100, "EUR")).toEqual({
      value: 80,
      currency: "GBP",
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("deduplicates requests and never restores a superseded preference", async () => {
    let resolve!: (value: unknown) => void;
    fetcher.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const currency = await import("./currency");
    const first = currency.setCurrency("BTC");
    const second = currency.setCurrency("GBP");
    const original = currency.setCurrency(null);
    resolve({ ok: true, json: async () => rateData() });
    await Promise.all([first, second, original]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(currency.getCurrency()).toBeNull();
    expect(currency.convertPrice(100, "EUR")).toBeNull();
  });

  it("looks up explicit cross-rates without changing preferences, storage or events", async () => {
    const changed = vi.fn();
    events.addEventListener("vastgoed:currencychange", changed);
    const currency = await import("./currency");
    const euro = await currency.lookupConversion(
      100 / 100_000_000,
      "BTC",
      "EUR",
    );
    expect(euro?.value).toBeCloseTo(0.05, 12);
    expect(euro?.currency).toBe("EUR");
    expect(euro?.expiresAt).toBeGreaterThan(Date.now());
    const dollars = await currency.lookupConversion(0.000001, "BTC", "USD");
    expect(dollars?.value).toBeCloseTo(0.06, 12);
    expect(dollars?.currency).toBe("USD");
    expect(
      (await currency.lookupConversion(0.000001, "BTC", "GBP"))?.value,
    ).toBeCloseTo(0.04);
    expect(
      (await currency.lookupConversion(0.000001, "BTC", "CHF"))?.value,
    ).toBeCloseTo(0.045);
    expect(currency.getCurrency()).toBeNull();
    expect(currency.convertPrice(100, "EUR")).toBeNull();
    expect(localStorage.setItem).not.toHaveBeenCalled();
    expect(localStorage.removeItem).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1]).toMatchObject({
      method: "GET",
      credentials: "omit",
    });
    await currency.setCurrency("BTC");
    await currency.lookupConversion(0.000001, "BTC", "EUR");
    expect(currency.getCurrency()).toBe("BTC");
    expect(storage.get("vastgoed:currency")).toBe("BTC");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each(["lookup", "preference"])(
    "shares pending requests when %s starts first",
    async (first) => {
      let resolve!: (value: unknown) => void;
      fetcher.mockReturnValue(
        new Promise((done) => {
          resolve = done;
        }),
      );
      const currency = await import("./currency");
      const requests =
        first === "lookup"
          ? [
              currency.lookupConversion(0.000001, "BTC", "EUR"),
              currency.setCurrency("USD"),
            ]
          : [
              currency.setCurrency("USD"),
              currency.lookupConversion(0.000001, "BTC", "EUR"),
            ];
      const third = currency.lookupConversion(0.000024, "BTC", "GBP");
      expect(fetcher).toHaveBeenCalledTimes(1);
      resolve({ ok: true, json: async () => rateData() });
      await Promise.all(requests);
      expect((await third)?.value).toBeCloseTo(0.96);
      expect(currency.getCurrency()).toBe("USD");
      expect(currency.convertPrice(100, "EUR")?.value).toBe(120);
    },
  );

  it("rejects invalid explicit amounts without requesting rates", async () => {
    const currency = await import("./currency");
    for (const value of [0, -1, NaN, Infinity, -Infinity]) {
      expect(await currency.lookupConversion(value, "BTC", "EUR")).toBeNull();
    }
    expect(await currency.lookupConversion(1, "", "EUR")).toBeNull();
    expect(
      await currency.lookupConversion(1, "BTC", "DOGE" as never),
    ).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not reuse stale explicit estimates after expiry or a failed refresh", async () => {
    vi.useFakeTimers();
    const currency = await import("./currency");
    const first = await currency.lookupConversion(0.000001, "BTC", "EUR");
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000 - 1);
    expect(await currency.lookupConversion(0.000001, "BTC", "EUR")).toEqual(
      first,
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    fetcher.mockRejectedValueOnce(new Error("offline"));
    expect(await currency.lookupConversion(0.000001, "BTC", "EUR")).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(2);
    const data = rateData();
    data.data.rates.BTC = "0.00001";
    fetcher.mockResolvedValueOnce({ ok: true, json: async () => data });
    const recovered = await currency.lookupConversion(0.000001, "BTC", "EUR");
    expect(recovered?.value).toBeCloseTo(0.1);
    expect(recovered?.expiresAt).toBe(Date.now() + 15 * 60 * 1000);
    expect(currency.getCurrency()).toBeNull();
  });

  it("returns null for missing source rates and incomplete responses", async () => {
    const currency = await import("./currency");
    expect(await currency.lookupConversion(1, "UNKNOWN", "EUR")).toBeNull();
    expect(await currency.lookupConversion(1, "__proto__", "EUR")).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    const data = rateData();
    delete (data.data.rates as Partial<typeof data.data.rates>).BTC;
    fetcher.mockResolvedValueOnce({ ok: true, json: async () => data });
    expect(await currency.lookupConversion(0.000001, "BTC", "EUR")).toBeNull();
  });

  it("times out explicit lookups, coalesces failures and permits a later retry", async () => {
    vi.useFakeTimers();
    fetcher.mockReturnValueOnce(new Promise(() => {}));
    const currency = await import("./currency");
    const requests = [
      currency.lookupConversion(0.000001, "BTC", "EUR"),
      currency.lookupConversion(0.000024, "BTC", "USD"),
    ];
    await vi.advanceTimersByTimeAsync(8000);
    expect(await Promise.all(requests)).toEqual([null, null]);
    expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(
      (await currency.lookupConversion(0.000001, "BTC", "EUR"))?.value,
    ).toBeCloseTo(0.05);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("formats estimates with original asking price and rental frequency, with BTC precision", async () => {
    const currency = await import("./currency");
    const { formatPrice } = await import("./model");
    const listing = {
      price: 123.456,
      currency: "EUR",
      frequency: "month",
    } as Listing;
    const original = formatPrice(listing);
    await currency.setCurrency("USD");
    expect(formatPrice(listing)).toBe(
      `$148.15 / month (estimate; original asking price: ${original})`,
    );
    await currency.setCurrency("BTC");
    expect(formatPrice(listing)).toContain("0.00246912 / month (estimate;");
    expect(formatPrice(listing)).toContain(original);
    expect(formatPrice({ ...listing, price: null })).toBe("On request");
    expect(formatPrice({ ...listing, currency: "XYZ" })).not.toContain(
      "estimate",
    );
  });

  it("separates converted values from the secondary asking-price note", async () => {
    const currency = await import("./currency");
    const { formatPriceParts } = await import("./model");
    const { renderPrice } = await import("./price-view");
    const listing = {
      price: 100,
      currency: "EUR",
      frequency: "month",
    } as Listing;
    expect(formatPriceParts(listing)).toEqual({
      amount: "€100 / month",
      original: null,
    });
    await currency.setCurrency("USD");
    expect(formatPriceParts(listing)).toEqual({
      amount: "$120 / month",
      original: "€100 / month",
    });
    const markup = renderPrice(listing);
    expect(markup).toContain('class="price-value">US$120 / month</span>');
    expect(markup).toContain(
      '<small class="price-conversion-note">(estimate; original asking price: €100 / month)</small>',
    );
    expect(markup).toContain("data-price-converted");
    await currency.setCurrency(null);
    expect(renderPrice(listing)).not.toContain("price-conversion-note");
    expect(
      renderPrice({ ...listing, currency: '<img src=x onerror="bad()">' }),
    ).not.toContain("<img");
  });

  it("mounts an accessible selector once and reports loading, source and failure", async () => {
    class Element extends EventTarget {
      children: (Element | string)[] = [];
      attributes = new Map<string, string>();
      value = "";
      textContent = "";
      isConnected = true;
      append(...children: (Element | string)[]) {
        this.children.push(...children);
      }
      replaceChildren(...children: (Element | string)[]) {
        this.children = children;
      }
      setAttribute(name: string, value: string) {
        this.attributes.set(name, value);
      }
    }
    const slot = new Element();
    vi.stubGlobal("document", {
      querySelectorAll: () => [slot],
      createElement: () => new Element(),
    });
    const currency = await import("./currency");
    currency.initCurrency();
    const label = slot.children[0] as Element;
    const select = label.children[1] as Element;
    const status = slot.children[1] as Element;
    expect(label.children[0]).toBe("Display currency ");
    expect((select.children[0] as Element).textContent).toBe(
      "Original currency",
    );
    expect((select.children[5] as Element).textContent).toBe("Bitcoin (BTC)");
    expect(status.attributes.get("aria-live")).toBe("polite");
    expect(status.textContent).toContain("original asking prices");
    currency.initCurrency();
    expect(slot.children[0]).toBe(label);
    expect(fetcher).not.toHaveBeenCalled();
    select.value = "BTC";
    select.dispatchEvent(new Event("change"));
    expect(status.textContent).toContain("Loading");
    await currency.setCurrency("BTC");
    expect(status.textContent).toContain("Estimates using external Coinbase");
    expect(select.value).toBe("BTC");
    vi.useFakeTimers();
    await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
    fetcher.mockRejectedValue(new Error("offline"));
    await currency.setCurrency("USD");
    expect(status.textContent).toBe(
      "Exchange rates unavailable; showing original prices.",
    );
    expect(currency.convertPrice(100, "EUR")).toBeNull();
  });
});
