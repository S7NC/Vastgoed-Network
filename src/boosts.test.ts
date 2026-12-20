import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { readFileSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import type { ViteDevServer } from "vite";
import { createBoosts, getBoostConfig, type BoostClient } from "./boosts";
import {
  BOOST_DEFAULT_RELAYS,
  BOOST_RECIPIENT,
  BOOST_RECIPIENT_NPUB,
  type BoostPaymentResult,
  type BoostPlacement,
} from "./boost-protocol";
import type { BoostInvoice } from "./boost-payments";
import type { Listing } from "./model";
import nl from "./locales/nl";
import fr from "./locales/fr";
import de from "./locales/de";

const mock = vi.hoisted(() => ({
  ready: false,
  placements: [] as BoostPlacement[],
  results: new Map<string, BoostPaymentResult>(),
  notify: () => {},
  create: vi.fn(),
  start: vi.fn(),
  refresh: vi.fn(),
  readPlacements: vi.fn(),
  dispose: vi.fn(),
  loadPayments: vi.fn(),
  invoice: vi.fn(),
}));
vi.mock("./boost-history", () => ({
  createBoostHistory: mock.create.mockImplementation(
    (options: { onChange: () => void }) => {
      mock.notify = options.onChange;
      return {
        start: mock.start,
        refresh: mock.refresh,
        dispose: mock.dispose,
        ready: () => mock.ready,
        placements: mock.readPlacements,
        payment: (hash: string) => mock.results.get(hash),
      };
    },
  ),
}));
vi.mock("./boost-payments", () => {
  mock.loadPayments();
  return { requestBoostInvoice: mock.invoice };
});

const address = `30402:${"a".repeat(64)}:home`;
const listing = {
  address,
  id: "b".repeat(64),
  pubkey: "a".repeat(64),
  title: '<img src=x onerror="alert(1)">',
  status: "active",
  rawEvent: {
    tags: [
      ["d", "home"],
      ["status", "active"],
    ],
  },
} as Listing;
const config = {
  enabled: true,
  paymentsEnabled: true,
  relays: [...BOOST_DEFAULT_RELAYS],
};
const now = () => Math.floor(Date.now() / 1000);
const windowAt = (at = now()): BoostPlacement => ({
  address,
  listing_event_id: "c".repeat(64),
  payment_hash: "d".repeat(64),
  receipt_id: "e".repeat(64),
  starts_at: at,
  ends_at: at + 3600,
});
const bolt11 = "lnbc1u1" + "q".repeat(200);
const makeInvoice = (at = now()): BoostInvoice => ({
  bolt11,
  payment_hash: "f".repeat(64),
  expires_at: at + 600,
  raw_zap: "{}",
  zap_id: "1".repeat(64),
  address,
  listing_event_id: listing.id,
});
const source = readFileSync(new URL("./boosts.ts", import.meta.url), "utf8");

describe("direct boost configuration and receipt-backed view", () => {
  let client: BoostClient | undefined;
  let cached: Listing | undefined;
  let verified: boolean;
  const change = vi.fn();
  const checkListing = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    vi.clearAllMocks();
    mock.ready = false;
    mock.placements = [];
    mock.results.clear();
    mock.refresh.mockImplementation(async () => mock.ready);
    mock.readPlacements.mockImplementation(() => mock.placements);
    cached = listing;
    verified = true;
    checkListing.mockResolvedValue(listing);
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("Unexpected network");
      }),
    );
    vi.stubGlobal(
      "WebSocket",
      vi.fn(() => {
        throw new Error("Unexpected network");
      }),
    );
  });
  afterEach(() => {
    client?.dispose();
    client = undefined;
    expect(vi.getTimerCount()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
    expect(WebSocket).not.toHaveBeenCalled();
    expect(mock.loadPayments).not.toHaveBeenCalled();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function start(value = config) {
    client = createBoosts({
      config: value,
      onChange: change,
      findListing: (value) => (value === address ? cached : undefined),
      checkListing,
      isListingVerified: () => verified,
    });
    client.start();
    return client;
  }

  it("defaults to visible, disabled buttons without requiring a configured public key", () => {
    expect(getBoostConfig({})).toEqual({
      enabled: true,
      paymentsEnabled: false,
      relays: ["wss://relay.minibits.cash"],
    });
    const client = start(getBoostConfig({}));
    expect(client.enabled).toBe(true);
    expect(client.button(listing)).toContain("Boost · 100 sats / hour");
    expect(client.button(listing)).toContain(" disabled");
    expect(client.button(listing)).toContain(
      'title="Boost payments are not enabled yet."',
    );
    expect(mock.create).toHaveBeenCalledWith({
      relays: BOOST_DEFAULT_RELAYS,
      onChange: expect.any(Function),
    });
    expect(checkListing).not.toHaveBeenCalled();
  });

  it("enables direct boost checkout in the packaged production artifact without an env file", () => {
    const workflow = readFileSync(
      new URL("../.github/workflows/ci.yml", import.meta.url),
      "utf8",
    );
    const packaging = workflow
      .split("- run: npm run package")[1]
      ?.split("- run:")[0];
    expect(packaging).toBeDefined();
    const env = Object.fromEntries(
      [...packaging!.matchAll(/\b(VITE_[A-Z_]+):\s*"([^"\n]*)"/g)].map(
        (match) => [match[1], match[2]],
      ),
    );
    expect(env.VITE_PENDING_MEDIA_ENABLED).toBe("true");
    expect(getBoostConfig(env)).toEqual({
      enabled: true,
      paymentsEnabled: true,
      relays: ["wss://relay.minibits.cash"],
    });
  });

  it.each([undefined, "false", "TRUE", true, "1", ""])(
    "requires the exact payment opt-in string, not %s",
    (payments) => {
      expect(
        getBoostConfig({ VITE_BOOST_PAYMENTS_ENABLED: payments })
          .paymentsEnabled,
      ).toBe(false);
    },
  );

  it("allows explicit payments, and only the exact false feature string hides everything", () => {
    expect(getBoostConfig({ VITE_BOOST_PAYMENTS_ENABLED: "true" })).toEqual(
      config,
    );
    expect(getBoostConfig({ VITE_BOOSTS_ENABLED: false }).enabled).toBe(true);
    expect(
      getBoostConfig({
        VITE_BOOSTS_ENABLED: "false",
        VITE_BOOST_PAYMENTS_ENABLED: "true",
      }),
    ).toEqual({ ...config, enabled: false });
    const client = start(
      getBoostConfig({
        VITE_BOOSTS_ENABLED: "false",
        VITE_BOOST_PAYMENTS_ENABLED: "true",
      }),
    );
    client.start();
    expect(client.enabled).toBe(false);
    expect(client.button(listing)).toBe("");
    expect(client.placements()).toEqual([]);
    expect(mock.create).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    "",
    "ws://pay.example",
    "https://pay.example",
    "wss://relay.vastgoed.net",
    "wss://RELAY.VASTGOED.NET.:7443/path",
    "wss://user:pass@pay.example",
    "wss://pay.example/#fragment",
    "wss://pay.example/" + "x".repeat(2048),
    Array.from({ length: 9 }, (_, i) => `wss://relay${i}.example`).join(","),
    42,
    null,
  ])(
    "fails closed without hiding the feature or making history requests (case %#)",
    (relays) => {
      const parsed = getBoostConfig({
        VITE_BOOST_RELAYS: relays,
        VITE_BOOST_PAYMENTS_ENABLED: "true",
      });
      expect(parsed).toEqual({
        enabled: true,
        paymentsEnabled: false,
        relays: [],
      });
      const client = start(parsed);
      expect(client.button(listing)).toContain("Boost · 100 sats / hour");
      expect(client.button(listing)).toContain(" disabled");
      expect(mock.create).not.toHaveBeenCalled();
    },
  );

  it("normalizes and deduplicates one to eight WSS receipt relays", () => {
    expect(
      getBoostConfig({
        VITE_BOOST_RELAYS:
          "wss://one.example, wss://two.example\nwss://one.example/",
      }).relays,
    ).toEqual(["wss://one.example", "wss://two.example"]);
    expect(
      getBoostConfig({
        VITE_BOOST_RELAYS: Array.from(
          { length: 8 },
          (_, i) => `wss://r${i}.example`,
        ).join(" "),
      }).relays,
    ).toHaveLength(8);
    const client = start({ ...config, relays: ["wss://relay.vastgoed.net"] });
    expect(client.enabled).toBe(true);
    expect(mock.create).not.toHaveBeenCalled();
  });

  it("does not offer payment or placement until the complete history is ready", () => {
    const client = start();
    mock.placements = [windowAt()];
    expect(client.button(listing)).toContain("Checking boost history...");
    expect(client.button(listing)).toContain(" disabled");
    expect(client.placements()).toEqual([]);
    expect(client.placement(address)).toBeNull();
    mock.ready = true;
    mock.notify();
    expect(client.placement(address)).toEqual(mock.placements[0]);
    mock.ready = false;
    mock.notify();
    expect(client.placement(address)).toBeNull();
  });

  it("keeps stable-address edits paid but advertises only verified active local listings", () => {
    mock.ready = true;
    const target = windowAt();
    mock.placements = [target];
    const client = start();
    expect(target.listing_event_id).not.toBe(listing.id);
    expect(client.placement(address)).toEqual(target);
    expect(client.button(listing)).toContain("Boost active · 60m remaining");
    expect(client.button(listing)).toContain(" disabled");
    verified = false;
    expect(client.placement(address)).toBeNull();
    expect(client.placements()).toEqual([target]);
    verified = true;
    cached = { ...listing, id: "2".repeat(64) };
    expect(client.placement(address)).toEqual(target);
    cached = { ...listing, status: "sold" };
    expect(client.placement(address)).toBeNull();
    expect(client.button(cached)).toBe("");
    cached = undefined;
    expect(client.placement(address)).toBeNull();
    expect(client.placements()).toEqual([target]);
    client.placements()[0].ends_at = 0;
    expect(client.placements()).toEqual([target]);
  });

  it("rejects expired, malformed-expiration and mismatched local listings", () => {
    mock.ready = true;
    mock.placements = [windowAt()];
    const client = start();
    for (const expiration of [String(now()), "not-a-date", "-1", "1.5"]) {
      cached = {
        ...listing,
        rawEvent: { ...listing.rawEvent, tags: [["expiration", expiration]] },
      };
      expect(client.placement(address)).toBeNull();
      expect(client.button(cached)).toBe("");
    }
    cached = { ...listing, address: address + "other" };
    expect(client.placement(address)).toBeNull();
  });

  it("shares one active-address snapshot across many buttons and placements, with defensive public copies", () => {
    mock.ready = true;
    mock.placements = Array.from({ length: 1000 }, (_, i) => ({
      ...windowAt(),
      address: i ? `${address}-${i}` : address,
    }));
    const locals = new Map(
      mock.placements
        .slice(0, 24)
        .map((item) => [item.address, { ...listing, address: item.address }]),
    );
    client = createBoosts({
      config,
      onChange: change,
      findListing: (address) => locals.get(address),
      checkListing,
      isListingVerified: () => verified,
    });
    client.start();
    for (let i = 0; i < 20; i++) {
      for (const local of locals.values()) {
        expect(client.button(local)).toContain("Boost active");
        expect(client.placement(local.address)).not.toBeNull();
      }
      client.refreshButtons();
    }
    expect(mock.readPlacements).toHaveBeenCalledTimes(1);
    client.placements()[0].ends_at = 0;
    client.placement(address)!.ends_at = 0;
    expect(client.placement(address)!.ends_at).toBe(now() + 3600);
    expect(client.placements()).toHaveLength(1000);
    expect(client.button(listing)).toContain(" disabled");
    expect(mock.readPlacements).toHaveBeenCalledTimes(1);
  });

  it("invalidates a cached address lookup immediately on a same-second history notification", () => {
    mock.ready = true;
    const second = now();
    const client = start();
    expect(client.button(listing)).not.toContain(" disabled");
    expect(mock.readPlacements).toHaveBeenCalledTimes(1);
    mock.placements = [windowAt()];
    mock.notify();
    expect(now()).toBe(second);
    expect(client.placement(address)).toEqual(mock.placements[0]);
    expect(client.button(listing)).toContain(" disabled");
    expect(mock.readPlacements).toHaveBeenCalledTimes(2);
    mock.placements = [];
    mock.notify();
    expect(client.placement(address)).toBeNull();
    expect(client.button(listing)).not.toContain(" disabled");
    expect(mock.readPlacements).toHaveBeenCalledTimes(3);
  });

  it("checks readiness on every cached lookup, even without a notification or clock change", () => {
    mock.ready = true;
    mock.placements = [windowAt()];
    const client = start();
    expect(client.placement(address)).not.toBeNull();
    mock.ready = false;
    expect(client.placement(address)).toBeNull();
    expect(client.placements()).toEqual([]);
    expect(client.button(listing)).toContain("Checking boost history...");
    expect(mock.readPlacements).toHaveBeenCalledTimes(1);
    mock.ready = true;
    expect(client.placement(address)).not.toBeNull();
    expect(mock.readPlacements).toHaveBeenCalledTimes(2);
    client.dispose();
    expect(client.placement(address)).toBeNull();
    expect(client.placements()).toEqual([]);
    expect(mock.readPlacements).toHaveBeenCalledTimes(2);
  });

  it("rebuilds at time boundaries without a timer tick, including clock rollback", () => {
    mock.ready = true;
    const second = now();
    mock.placements = [windowAt(second + 1)];
    const client = start();
    expect(client.placement(address)).toBeNull();
    vi.setSystemTime((second + 1) * 1000);
    expect(client.placement(address)).not.toBeNull();
    expect(client.button(listing)).toContain(" disabled");
    expect(mock.readPlacements).toHaveBeenCalledTimes(2);
    vi.setSystemTime((second + 3601) * 1000);
    expect(client.placement(address)).toBeNull();
    expect(client.placements()).toEqual([]);
    expect(client.button(listing)).not.toContain(" disabled");
    expect(mock.readPlacements).toHaveBeenCalledTimes(3);
    vi.setSystemTime(second * 1000);
    expect(client.placement(address)).toBeNull();
    expect(mock.readPlacements).toHaveBeenCalledTimes(4);
  });

  it("updates countdowns each second but only rerenders for membership/history or 30-second rotation", () => {
    mock.ready = true;
    mock.placements = [windowAt(now() - 3598)];
    const client = start();
    change.mockClear();
    vi.advanceTimersByTime(1000);
    expect(change).not.toHaveBeenCalled();
    expect(client.button(listing)).toContain("1m remaining");
    vi.advanceTimersByTime(1000);
    expect(client.placements()).toEqual([]);
    expect(change).toHaveBeenCalledTimes(1);
    expect(client.button(listing)).not.toContain(" disabled");
    mock.placements = [windowAt()];
    mock.notify();
    change.mockClear();
    vi.advanceTimersByTime(29000);
    expect(change).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(change).toHaveBeenCalledTimes(1);
    expect(mock.refresh).not.toHaveBeenCalled();
  });

  it("does not infer a placement from an invoice, a donation, or a wallet action", () => {
    mock.ready = true;
    const invoice = makeInvoice();
    mock.results.set(invoice.payment_hash, {
      donation: true,
      payment: {
        address,
        listing_event_id: listing.id,
        payment_hash: invoice.payment_hash,
        receipt_id: "3".repeat(64),
        zap_id: invoice.zap_id,
        paid_at: now(),
      },
    });
    const client = start();
    expect(client.placements()).toEqual([]);
    expect(client.placement(address)).toBeNull();
    expect(client.button(listing)).not.toContain(" disabled");
  });

  it("notifies once when the local listing expires without changing its paid window", () => {
    mock.ready = true;
    mock.placements = [windowAt()];
    cached = {
      ...listing,
      rawEvent: {
        ...listing.rawEvent,
        tags: [["expiration", String(now() + 1)]],
      },
    };
    const client = start();
    change.mockClear();
    vi.advanceTimersByTime(1000);
    expect(client.placement(address)).toBeNull();
    expect(client.placements()).toHaveLength(1);
    expect(change).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1000);
    expect(change).toHaveBeenCalledTimes(1);
  });

  it("starts once, disposes history and timers once, and cannot restart after disposal", () => {
    const client = start();
    client.start();
    expect(mock.start).toHaveBeenCalledTimes(1);
    client.dispose();
    client.dispose();
    client.start();
    expect(mock.dispose).toHaveBeenCalledTimes(1);
    expect(mock.start).toHaveBeenCalledTimes(1);
    expect(client.button(listing)).toBe("");
    expect(client.placements()).toEqual([]);
  });

  it("uses matching translated UI keys and interpolation tokens", () => {
    const keys = [...source.matchAll(/\b(?:t|label)\(\s*"([^"\n]+)"/g)].map(
      (match) => match[1],
    );
    keys.push(
      "Resume boost payment",
      "Unable to get a verified Lightning invoice. No invoice is shown. You may try again explicitly.",
      "Could not copy the invoice. Select and copy the invoice text.",
    );
    for (const key of keys) {
      for (const dictionary of [nl, fr, de]) {
        const translated = (dictionary as Record<string, string>)[key];
        expect(translated, key).toBeTruthy();
        expect(translated.match(/\{\w+\}/g) ?? []).toEqual(
          key.match(/\{\w+\}/g) ?? [],
        );
      }
    }
    expect(Object.keys(fr).sort()).toEqual(Object.keys(nl).sort());
    expect(Object.keys(de).sort()).toEqual(Object.keys(nl).sort());
  });

  it("has only lazy provider/QR imports and no publishing, persistent identity, or old RPC paths", () => {
    expect(source).toContain('await import("./boost-payments")');
    expect(source).toContain('import("qrcode")');
    expect(source).not.toMatch(
      /coordinator|reservation|21742|21743|30078|SQLite|nip44|localStorage|sessionStorage|generateSecretKey|new WebSocket|\.send\(|Buffer|fetch\(/i,
    );
    expect(BOOST_RECIPIENT).toBe("vastgoed@minibits.cash");
    expect(BOOST_RECIPIENT_NPUB).toBe(
      "npub1vastg0edsr4jl4aajj3t6z7v3wm8z607erc3nwzpj5spt4y3jnhq4zd6g3",
    );
  });
});

// Optional real-DOM coverage. Both transport modules are replaced before Vite loads them.
// External HTTP and every WebSocket are blocked; no provider or relay is contacted.
type BrowserState = {
  client: BoostClient;
  listing: Listing | null;
  ready: boolean;
  verified: boolean;
  verifiedAt: number;
  placements: BoostPlacement[];
  results: Record<string, BoostPaymentResult>;
  invoice: BoostInvoice;
  notify: () => void;
  starts: number;
  disposes: number;
  refreshes: number;
  placementReads: number;
  checks: number;
  calls: number;
  loads: number;
  order: string[];
  reject: boolean;
  hold: boolean;
  aborted: boolean;
  resolve?: (invoice: BoostInvoice) => void;
  resolveCheck?: (listing: Listing | null) => void;
  onRefresh?: () => void;
  onCheck?: () => void | Listing | null | Promise<Listing | null>;
};
declare global {
  interface Window {
    boostTest: BrowserState;
  }
}

describe.runIf(process.env.BOOST_BROWSER_TESTS === "1")(
  "direct boost dialog with mocked history/provider",
  () => {
    let browser: Browser;
    let server: ViteDevServer;
    let page: Page;
    let url: string;
    let errors: string[];
    let external: string[];

    beforeAll(async () => {
      const { chromium } = await import("@playwright/test");
      const { createServer } = await import("vite");
      server = await createServer({
        cacheDir: "node_modules/.vite-boost-unit-tests",
        server: { host: "127.0.0.1", port: 0, hmr: false },
        logLevel: "silent",
        plugins: [
          {
            name: "boost-view-test-mocks",
            enforce: "pre",
            resolveId(source, importer) {
              if (
                importer?.endsWith("/src/boosts.ts") &&
                ["./boost-history", "./boost-payments"].includes(source)
              )
                return "\0boost-view-test/" + source.slice(2);
            },
            load(id) {
              if (id === "\0boost-view-test/boost-history")
                return `
            export function createBoostHistory(options) {
              const s = window.boostTest;
              s.notify = options.onChange;
              return {
                start() { s.starts++; }, dispose() { s.disposes++; },
                ready: () => s.ready, placements() { s.placementReads++; return s.placements; },
                payment: hash => s.results[hash],
                async refresh() { s.refreshes++; s.order.push('history'); s.onRefresh?.(); return s.ready; }
              };
            }`;
              if (id === "\0boost-view-test/boost-payments")
                return `
            window.boostTest.loads++;
            export async function requestBoostInvoice(listing, relays, signal) {
              const s = window.boostTest;
              s.calls++; s.order.push('invoice');
              if (listing !== s.listing || relays[0] !== 'wss://relay.minibits.cash') throw new Error('Wrong context');
              signal.addEventListener('abort', () => { s.aborted = true; });
              if (s.reject) throw new Error('Provider validation failed');
              if (s.hold) return new Promise(resolve => { s.resolve = resolve; });
              return s.invoice;
            }`;
            },
          },
        ],
      });
      await server.listen();
      url = server.resolvedUrls!.local[0];
      browser = await chromium.launch({ headless: true });
    }, 30000);
    afterAll(async () => {
      await browser?.close();
      await server?.close();
    });
    beforeEach(async () => {
      errors = [];
      external = [];
      page = await browser.newPage({ viewport: { width: 320, height: 800 } });
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/*", (route) => {
        if (!route.request().url().startsWith(url)) {
          external.push(route.request().url());
          return route.abort();
        }
        if (route.request().url() === url)
          return route.fulfill({
            contentType: "text/html",
            body: "<!doctype html><html><body><main></main></body></html>",
          });
        return route.continue();
      });
      await page.goto(url);
      await page.clock.install();
      await page.evaluate(
        async ({ listing, config, invoice }) => {
          window.WebSocket = class {
            constructor() {
              throw new Error("Unexpected WebSocket");
            }
          } as unknown as typeof WebSocket;
          window.boostTest = {
            listing,
            ready: true,
            verified: true,
            verifiedAt: Date.now(),
            placements: [],
            results: {},
            invoice,
            starts: 0,
            disposes: 0,
            refreshes: 0,
            placementReads: 0,
            checks: 0,
            calls: 0,
            loads: 0,
            order: [],
            reject: false,
            hold: false,
            aborted: false,
          } as unknown as BrowserState;
          const { createBoosts } = (await new Function(
            "return import('/src/boosts.ts')",
          )()) as typeof import("./boosts");
          const s = window.boostTest;
          s.client = createBoosts({
            config,
            onChange() {},
            findListing: (address) =>
              s.listing?.address === address ? s.listing : undefined,
            checkListing: async () => {
              s.checks++;
              s.order.push("listing");
              const checked = await s.onCheck?.();
              const fresh = checked === undefined ? s.listing : checked;
              if (fresh) s.verifiedAt = Date.now();
              return fresh;
            },
            isListingVerified: () =>
              s.verified && Date.now() - s.verifiedAt <= 90000,
          });
          document.querySelector("main")!.innerHTML = s.client.button(listing);
          s.client.start();
        },
        { listing, config, invoice: makeInvoice() },
      );
    });
    afterEach(async () => {
      await page?.evaluate(() => window.boostTest?.client.dispose());
      await page?.close();
      expect(errors).toEqual([]);
      expect(external).toEqual([]);
    });

    async function openInvoice() {
      await page.click("[data-boost-address]");
      await page.click("[data-boost-get]");
      await page.waitForFunction(
        () =>
          !document.querySelector<HTMLElement>("[data-boost-invoice]")!.hidden,
      );
    }

    it("shares one 1000-address snapshot across repeated card rendering and DOM button refreshes", async () => {
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
      const result = await page.evaluate(() => {
        const s = window.boostTest;
        const second = Math.floor(Date.now() / 1000);
        s.placements = Array.from({ length: 1000 }, (_, i) => ({
          address: i ? `${s.listing!.address}-${i}` : s.listing!.address,
          listing_event_id: s.listing!.id,
          payment_hash: i.toString(16).padStart(64, "0"),
          receipt_id: i.toString(16).padStart(64, "0"),
          starts_at: second,
          ends_at: second + 3600,
        }));
        const before = s.placementReads;
        s.notify();
        const after = s.placementReads;
        document.querySelector("main")!.innerHTML = Array.from(
          { length: 24 },
          () => s.client.button(s.listing!),
        ).join("");
        for (let i = 0; i < 20; i++) {
          s.client.button(s.listing!);
          s.client.placement(s.listing!.address);
          s.client.refreshButtons();
        }
        const buttons = [
          ...document.querySelectorAll<HTMLButtonElement>(
            "[data-boost-address]",
          ),
        ];
        return {
          snapshotReads: after - before,
          repeatedReads: s.placementReads - after,
          buttons: buttons.length,
          allActive: buttons.every(
            (button) =>
              button.disabled && button.textContent!.includes("Boost active"),
          ),
        };
      });
      expect(result).toEqual({
        snapshotReads: 1,
        repeatedReads: 0,
        buttons: 24,
        allActive: true,
      });
    });

    it("opens safely without an invoice, shows tiny donation terms before checkout, then resumes the same invoice", async () => {
      await page.click("[data-boost-address]");
      expect(
        await page.evaluate(() => [
          window.boostTest.loads,
          window.boostTest.calls,
          window.boostTest.refreshes,
        ]),
      ).toEqual([0, 0, 0]);
      expect(await page.locator("[data-boost-title]").textContent()).toBe(
        listing.title,
      );
      expect(await page.locator("dialog img").count()).toBe(0);
      expect(await page.locator("[data-boost-price]").textContent()).toContain(
        "100 sats / 1 hour · Recipient: vastgoed@minibits.cash",
      );
      const fine = page.locator(".boost-fine-print").first();
      expect(await fine.textContent()).toBe(
        "If this listing is already boosted when your payment settles, your payment is a donation and adds no boost time.",
      );
      expect(
        await fine.evaluate(
          (element) =>
            parseFloat(getComputedStyle(element).fontSize) /
            parseFloat(getComputedStyle(document.documentElement).fontSize),
        ),
      ).toBeLessThanOrEqual(0.8);
      expect(
        await fine.evaluate(
          (element) =>
            !!(
              element.compareDocumentPosition(
                document.querySelector("[data-boost-get]")!,
              ) & Node.DOCUMENT_POSITION_FOLLOWING
            ),
        ),
      ).toBe(true);
      await page.click("[data-boost-get]");
      await page.waitForFunction(
        () =>
          !document.querySelector<HTMLElement>("[data-boost-invoice]")!.hidden,
      );
      expect(await page.evaluate(() => window.boostTest.order)).toEqual([
        "history",
        "listing",
        "invoice",
      ]);
      expect(await page.locator("textarea").inputValue()).toBe(bolt11);
      expect(
        await page.locator("textarea").getAttribute("readonly"),
      ).not.toBeNull();
      expect(
        await page.locator("[data-boost-invoice] a").getAttribute("href"),
      ).toBe("lightning:" + bolt11);
      await page.waitForFunction(
        () => document.querySelector("canvas")!.width === 256,
      );
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= 320),
      ).toBe(true);
      expect(
        await page.evaluate(() => window.boostTest.client.placements()),
      ).toEqual([]);
      await page.click("[data-boost-close]");
      expect(await page.locator("[data-boost-address]").textContent()).toBe(
        "Resume boost payment",
      );
      await page.click("[data-boost-address]");
      expect(await page.locator("textarea").inputValue()).toBe(bolt11);
      expect(await page.evaluate(() => window.boostTest.calls)).toBe(1);
      expect(
        await page.evaluate(() =>
          Object.keys(localStorage).filter((key) => /boost/i.test(key)),
        ),
      ).toEqual([]);
    });

    it("revalidates the current listing on resume after 91 seconds and restores the same saved invoice", async () => {
      await openInvoice();
      await page.click("[data-boost-close]");
      await page.clock.fastForward(91000);
      expect(await page.evaluate(() => window.boostTest.checks)).toBe(1);
      await page.evaluate(() => {
        const s = window.boostTest;
        s.onCheck = () =>
          new Promise((resolve) => {
            s.resolveCheck = resolve;
          });
      });
      await page.click("[data-boost-address]");
      await page.waitForFunction(() => window.boostTest.checks === 2);
      expect(await page.locator("[data-boost-status]").textContent()).toBe(
        "Checking the current listing...",
      );
      expect(await page.locator("[data-boost-invoice]").isVisible()).toBe(
        false,
      );
      expect(
        await page.locator("[data-boost-invoice] a").getAttribute("href"),
      ).toBeNull();
      expect(await page.locator("[data-boost-get]").isVisible()).toBe(false);
      await page.evaluate(() => {
        const s = window.boostTest;
        s.listing = { ...s.listing!, id: "2".repeat(64) };
        s.resolveCheck!(s.listing);
      });
      await page.waitForFunction(
        () =>
          !document.querySelector<HTMLElement>("[data-boost-invoice]")!.hidden,
      );
      expect(await page.locator("textarea").inputValue()).toBe(bolt11);
      expect(
        await page.locator("[data-boost-invoice] a").getAttribute("href"),
      ).toBe("lightning:" + bolt11);
      expect(
        await page.evaluate(() => [
          window.boostTest.calls,
          window.boostTest.loads,
          window.boostTest.invoice.payment_hash,
        ]),
      ).toEqual([1, 1, "f".repeat(64)]);
      expect(await page.evaluate(() => window.boostTest.order)).toEqual([
        "history",
        "listing",
        "invoice",
        "history",
        "listing",
      ]);
    });

    it("periodically revalidates stale listing verification while awaiting a receipt without replacing the invoice", async () => {
      await openInvoice();
      await page.evaluate(() => {
        const s = window.boostTest;
        s.onCheck = () =>
          new Promise((resolve) => {
            s.resolveCheck = resolve;
          });
      });
      await page.clock.fastForward(91000);
      await page.waitForFunction(() => window.boostTest.checks === 2);
      expect(await page.locator("[data-boost-invoice]").isVisible()).toBe(
        false,
      );
      expect(
        await page.locator("[data-boost-invoice] a").getAttribute("href"),
      ).toBeNull();
      await page.clock.fastForward(30000);
      expect(await page.evaluate(() => window.boostTest.checks)).toBe(2);
      await page.evaluate(() =>
        window.boostTest.resolveCheck!(window.boostTest.listing),
      );
      await page.waitForFunction(
        () =>
          !document.querySelector<HTMLElement>("[data-boost-invoice]")!.hidden,
      );
      expect(await page.locator("textarea").inputValue()).toBe(bolt11);
      expect(
        await page.evaluate(() => [
          window.boostTest.calls,
          window.boostTest.invoice.payment_hash,
        ]),
      ).toEqual([1, "f".repeat(64)]);
    });

    it.each(["failed read", "missing listing", "inactive listing"])(
      "keeps a saved invoice inaccessible after %s until a fresh eligible read",
      async (failure) => {
        await openInvoice();
        await page.click("[data-boost-close]");
        await page.clock.fastForward(91000);
        await page.evaluate((failure) => {
          const s = window.boostTest;
          s.onCheck = () => {
            if (failure === "failed read")
              throw new Error("Listing read failed");
            if (failure === "missing listing") return null;
            return { ...s.listing!, status: "sold" };
          };
        }, failure);
        await page.click("[data-boost-address]");
        await page.waitForFunction(() =>
          document
            .querySelector("[data-boost-status]")!
            .textContent!.includes("not eligible for payment"),
        );
        await page.clock.fastForward(30000);
        expect(
          await page.locator("[data-boost-status]").textContent(),
        ).toContain("not eligible for payment");
        expect(await page.locator("[data-boost-invoice]").isVisible()).toBe(
          false,
        );
        expect(await page.locator("textarea").inputValue()).toBe("");
        expect(
          await page.locator("[data-boost-invoice] a").getAttribute("href"),
        ).toBeNull();
        expect(await page.locator("[data-boost-get]").isVisible()).toBe(false);
        expect(
          await page.evaluate(() => [
            window.boostTest.calls,
            window.boostTest.loads,
          ]),
        ).toEqual([1, 1]);
        await page.evaluate(() => {
          window.boostTest.onCheck = undefined;
        });
        await page.clock.fastForward(15000);
        await page.waitForFunction(
          () =>
            !document.querySelector<HTMLElement>("[data-boost-invoice]")!
              .hidden,
        );
        expect(await page.locator("textarea").inputValue()).toBe(bolt11);
        expect(
          await page.evaluate(() => [
            window.boostTest.calls,
            window.boostTest.invoice.payment_hash,
          ]),
        ).toEqual([1, "f".repeat(64)]);
      },
    );

    it.each(["reopen", "dispose"])(
      "ignores a late listing read after %s without changing or issuing an invoice",
      async (action) => {
        await openInvoice();
        await page.click("[data-boost-close]");
        await page.clock.fastForward(91000);
        await page.evaluate(() => {
          const s = window.boostTest;
          s.onCheck = () =>
            new Promise((resolve) => {
              s.resolveCheck = resolve;
            });
        });
        await page.click("[data-boost-address]");
        await page.waitForFunction(() => window.boostTest.checks === 2);
        if (action === "reopen") {
          await page.click("[data-boost-close]");
          expect(await page.locator("dialog").count()).toBe(0);
          await page.evaluate(() => {
            window.boostTest.onCheck = undefined;
          });
          await page.click("[data-boost-address]");
          await page.waitForFunction(
            () =>
              !document.querySelector<HTMLElement>("[data-boost-invoice]")!
                .hidden,
          );
          expect(await page.evaluate(() => window.boostTest.checks)).toBe(3);
        } else {
          await page.evaluate(() => window.boostTest.client.dispose());
        }
        await page.evaluate(async () => {
          window.boostTest.resolveCheck!(null);
          for (let i = 0; i < 5; i++) await Promise.resolve();
        });
        if (action === "reopen") {
          expect(await page.locator("textarea").inputValue()).toBe(bolt11);
          expect(
            await page.locator("[data-boost-status]").textContent(),
          ).toContain("Waiting for provider confirmation");
          expect(await page.locator("[data-boost-error]").textContent()).toBe(
            "",
          );
        } else {
          expect(await page.locator("dialog").count()).toBe(0);
          expect(await page.evaluate(() => window.boostTest.disposes)).toBe(1);
          await page.clock.fastForward(30000);
          expect(await page.evaluate(() => window.boostTest.checks)).toBe(2);
        }
        expect(
          await page.evaluate(() => [
            window.boostTest.calls,
            window.boostTest.invoice.payment_hash,
          ]),
        ).toEqual([1, "f".repeat(64)]);
      },
    );

    it.each([
      "wrong provider",
      "invalid invoice commitment",
      "ambiguous provider response",
      "unsafe URI",
      "wrong address",
      "expired invoice",
    ])(
      "hides %s, never auto-retries, and allows explicit retry",
      async (failure) => {
        await page.evaluate((failure) => {
          const s = window.boostTest;
          if (
            [
              "wrong provider",
              "invalid invoice commitment",
              "ambiguous provider response",
            ].includes(failure)
          )
            s.reject = true;
          if (failure === "unsafe URI")
            s.invoice.bolt11 = "javascript:alert(1)";
          if (failure === "wrong address") s.invoice.address += "wrong";
          if (failure === "expired invoice") s.invoice.expires_at = 1;
        }, failure);
        await page.click("[data-boost-address]");
        await page.click("[data-boost-get]");
        await page.waitForFunction(
          () => !!document.querySelector("[data-boost-error]")!.textContent,
        );
        expect(await page.locator("[data-boost-invoice]").isVisible()).toBe(
          false,
        );
        expect(
          await page.locator("[data-boost-invoice] a").getAttribute("href"),
        ).toBeNull();
        await page.clock.runFor(20000);
        expect(await page.evaluate(() => window.boostTest.calls)).toBe(1);
        await page.evaluate((invoice) => {
          window.boostTest.reject = false;
          window.boostTest.invoice = invoice;
        }, makeInvoice());
        await page.click("[data-boost-get]");
        await page.waitForFunction(
          () =>
            !document.querySelector<HTMLElement>("[data-boost-invoice]")!
              .hidden,
        );
        expect(await page.evaluate(() => window.boostTest.calls)).toBe(2);
      },
    );

    it.each([
      "history incomplete",
      "existing boost",
      "inactive listing",
      "unverified listing",
    ])("rechecks %s before loading the provider module", async (failure) => {
      await page.click("[data-boost-address]");
      await page.evaluate((failure) => {
        const s = window.boostTest;
        if (failure === "history incomplete")
          s.onRefresh = () => {
            s.ready = false;
          };
        if (failure === "existing boost")
          s.onRefresh = () => {
            s.placements = [
              {
                address: s.invoice.address,
                starts_at: 0,
                ends_at: Math.floor(Date.now() / 1000) + 3600,
              } as BoostPlacement,
            ];
            s.notify();
          };
        if (failure === "inactive listing")
          s.onCheck = () => {
            s.listing!.status = "sold";
          };
        if (failure === "unverified listing") s.verified = false;
      }, failure);
      await page.click("[data-boost-get]");
      await page.waitForFunction(() => window.boostTest.refreshes > 0);
      expect(
        await page.evaluate(() => [
          window.boostTest.loads,
          window.boostTest.calls,
        ]),
      ).toEqual([0, 0]);
      expect(await page.locator("[data-boost-invoice]").isVisible()).toBe(
        false,
      );
    });

    it("hides an unpaid QR and wallet link when somebody else boosts, and confirms a donation without extending time", async () => {
      await openInvoice();
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000));
      const second = await page.evaluate(() => Math.floor(Date.now() / 1000));
      const reads = await page.evaluate(() => window.boostTest.placementReads);
      const existing = windowAt();
      await page.evaluate((existing) => {
        const s = window.boostTest;
        s.placements = [existing];
        s.notify();
      }, existing);
      expect(await page.locator("[data-boost-invoice]").isVisible()).toBe(
        false,
      );
      expect(await page.locator("textarea").inputValue()).toBe("");
      expect(
        await page.locator("[data-boost-invoice] a").getAttribute("href"),
      ).toBeNull();
      expect(await page.locator("[data-boost-status]").textContent()).toContain(
        "already boosted",
      );
      expect(await page.evaluate(() => window.boostTest.placementReads)).toBe(
        reads + 1,
      );
      await page.evaluate(() => {
        const s = window.boostTest;
        s.results[s.invoice.payment_hash] = {
          donation: true,
          payment: { payment_hash: s.invoice.payment_hash },
        } as BoostPaymentResult;
        s.notify();
      });
      expect(await page.locator("[data-boost-status]").textContent()).toBe(
        "Payment confirmed as a donation. Boost time was not extended.",
      );
      expect(
        await page.evaluate(() => window.boostTest.client.placements()),
      ).toEqual([existing]);
      expect(await page.locator("[data-boost-get]").isVisible()).toBe(false);
      expect(await page.evaluate(() => window.boostTest.calls)).toBe(1);
      expect(await page.evaluate(() => Math.floor(Date.now() / 1000))).toBe(
        second,
      );
      expect(await page.evaluate(() => window.boostTest.placementReads)).toBe(
        reads + 2,
      );
    });

    it("shows fixed confirmed settlement times, not wallet activity, and allows a new explicit purchase only after expiry", async () => {
      await openInvoice();
      const paid = { ...windowAt(), payment_hash: "f".repeat(64) };
      await page.evaluate((paid) => {
        const s = window.boostTest;
        s.placements = [paid];
        s.results[s.invoice.payment_hash] = {
          donation: false,
          starts_at: paid.starts_at,
          ends_at: paid.ends_at,
          payment: { payment_hash: s.invoice.payment_hash },
        } as BoostPaymentResult;
        s.notify();
      }, paid);
      const confirmed = await page.locator("[data-boost-status]").textContent();
      expect(confirmed).toMatch(/^Payment confirmed\. Boost:/);
      expect(await page.locator("[data-boost-invoice]").isVisible()).toBe(
        false,
      );
      expect(await page.locator("[data-boost-get]").isVisible()).toBe(false);
      await page.clock.fastForward(3601000);
      expect(await page.locator("[data-boost-status]").textContent()).toBe(
        confirmed,
      );
      expect(await page.locator("[data-boost-get]").isVisible()).toBe(true);
      expect(await page.evaluate(() => window.boostTest.calls)).toBe(1);
      await page.evaluate(() => {
        window.boostTest.invoice = {
          ...window.boostTest.invoice,
          payment_hash: "4".repeat(64),
          expires_at: Math.floor(Date.now() / 1000) + 600,
        };
      });
      await page.click("[data-boost-get]");
      await page.waitForFunction(() => window.boostTest.calls === 2);
    });

    it("keeps incomplete-history payments unconfirmed and only replaces an expired invoice on an explicit click", async () => {
      await openInvoice();
      await page.evaluate(() => {
        window.boostTest.ready = false;
        window.boostTest.notify();
      });
      expect(await page.locator("[data-boost-status]").textContent()).toContain(
        "unconfirmed",
      );
      expect(await page.locator("[data-boost-invoice]").isVisible()).toBe(
        false,
      );
      await page.clock.fastForward(601000);
      expect(await page.evaluate(() => window.boostTest.calls)).toBe(1);
      await page.evaluate(() => {
        window.boostTest.ready = true;
        window.boostTest.notify();
      });
      expect(await page.locator("[data-boost-status]").textContent()).toContain(
        "Invoice expired. Payment is unconfirmed.",
      );
      await page.evaluate(() => {
        window.boostTest.invoice = {
          ...window.boostTest.invoice,
          payment_hash: "4".repeat(64),
          expires_at: Math.floor(Date.now() / 1000) + 600,
        };
      });
      await page.click("[data-boost-get]");
      await page.waitForFunction(() => window.boostTest.calls === 2);
    });

    it("deduplicates in-flight clicks, preserves an issued invoice after close, and aborts callbacks on disposal", async () => {
      await page.evaluate(() => {
        window.boostTest.hold = true;
      });
      await page.click("[data-boost-address]");
      await page.click("[data-boost-get]");
      await page.waitForFunction(() => window.boostTest.calls === 1);
      await page.evaluate(() =>
        document
          .querySelector<HTMLButtonElement>("[data-boost-get]")!
          .dispatchEvent(new MouseEvent("click")),
      );
      expect(await page.evaluate(() => window.boostTest.calls)).toBe(1);
      await page.click("[data-boost-close]");
      await page.evaluate(() =>
        window.boostTest.resolve!(window.boostTest.invoice),
      );
      await page.waitForFunction(
        () =>
          document.querySelector("[data-boost-address]")!.textContent ===
          "Resume boost payment",
      );
      await page.click("[data-boost-address]");
      expect(await page.locator("textarea").inputValue()).toBe(bolt11);
      await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
      expect(await page.locator("dialog").count()).toBe(0);
      expect(await page.evaluate(() => window.boostTest.disposes)).toBe(1);
      expect(await page.locator("[data-boost-address]").isHidden()).toBe(true);
    });

    it("aborts an in-flight provider request on disposal and ignores late completion", async () => {
      await page.evaluate(() => {
        window.boostTest.hold = true;
      });
      await page.click("[data-boost-address]");
      await page.click("[data-boost-get]");
      await page.waitForFunction(() => window.boostTest.calls === 1);
      await page.evaluate(() => {
        window.boostTest.client.dispose();
        window.boostTest.resolve!(window.boostTest.invoice);
      });
      expect(await page.evaluate(() => window.boostTest.aborted)).toBe(true);
      expect(await page.locator("dialog").count()).toBe(0);
      expect(
        await page.evaluate(() => window.boostTest.client.placements()),
      ).toEqual([]);
    });
  },
);
