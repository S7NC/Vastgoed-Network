import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import * as bolt11 from "@atomiqlabs/bolt11";
import {
  finalizeEvent,
  getPublicKey,
  matchFilter,
  nip19,
  verifyEvent,
  type Event,
  type Filter,
} from "nostr-tools";
import {
  BOOST_LNURL_URL,
  BOOST_PROVIDER_PUBKEY,
  BOOST_RECIPIENT_PUBKEY,
  type BoostHours,
} from "../src/boost-protocol";

const origin = "http://127.0.0.1:5174";
const ownRelay = "wss://relay.vastgoed.net";
const receiptRelay = "wss://boost-receipts.example";
const metadataRelays = [
  "wss://purplepag.es",
  "wss://relay.damus.io",
  "wss://nos.lol",
];
const authorSecret = new Uint8Array(32).fill(7);
const testProviderSecret = new Uint8Array(32).fill(11);
const testProvider = getPublicKey(testProviderSecret);
const epoch = 1800000000;
const lnurl = nip19.encodeBytes(
  "lnurl",
  new TextEncoder().encode(BOOST_LNURL_URL),
);
const digest = (raw: string) =>
  createHash("sha256").update(raw, "utf8").digest("hex");
const tag = (event: Event, name: string) =>
  event.tags.find(([key]) => key === name)![1];
const address = (event: Event) => `30402:${event.pubkey}:${tag(event, "d")}`;
const title = (event: Event) => tag(event, "title");
const headings = (page: Page) =>
  page.locator("#listing-grid .property-card h3");
const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Boost listing", exact: true });
const invoice = (page: Page) =>
  dialog(page).locator("[data-boost-invoice] textarea");
const getInvoice = (page: Page) => dialog(page).locator("[data-boost-get]");
const plans = [
  { hours: 1, period: "1 hour", sats: "100" },
  { hours: 24, period: "1 day", sats: "2,400" },
  { hours: 168, period: "1 week", sats: "16,800" },
] as const;
const durationGroup = (page: Page) =>
  dialog(page).getByRole("group", { name: "Boost duration", exact: true });
async function expectPlan(page: Page, hours: BoostHours, locked = false) {
  const group = durationGroup(page);
  await expect(group.getByRole("button")).toHaveCount(3);
  await expect(dialog(page).locator("input, select")).toHaveCount(0);
  for (const plan of plans) {
    const button = group.getByRole("button", {
      name: plan.period,
      exact: true,
    });
    await expect(button).toHaveJSProperty("tagName", "BUTTON");
    await expect(button).toHaveAttribute("type", "button");
    await expect(button).toHaveAttribute(
      "data-boost-hours",
      String(plan.hours),
    );
    await expect(button).toHaveAttribute(
      "aria-pressed",
      String(plan.hours === hours),
    );
    if (locked) await expect(button).toBeDisabled();
    else await expect(button).toBeEnabled();
  }
  const plan = plans.find((plan) => plan.hours === hours)!;
  await expect(dialog(page).locator("[data-boost-price] strong")).toHaveText(
    plan.sats,
  );
  await expect(dialog(page).locator(".boost-period")).toHaveText(plan.period);
}
async function expandInvoice(page: Page) {
  await expect(dialog(page).locator("[data-boost-invoice]")).toBeVisible();
  await dialog(page).getByText("Invoice details", { exact: true }).click();
  await expect(
    dialog(page).getByLabel("Lightning invoice", { exact: true }),
  ).toBeVisible();
}
const detailURL = (event: Event) =>
  `/listing/?lang=en&address=${nip19.naddrEncode({ kind: 30402, pubkey: event.pubkey, identifier: tag(event, "d") })}`;

function listing(
  name: string,
  created_at = epoch - 86400,
  extra: string[][] = [],
): Event {
  return finalizeEvent(
    {
      kind: 30402,
      created_at,
      content: "Signed browser fixture. No real payment.",
      tags: [
        ["d", name],
        ["t", "real-estate"],
        ["title", name],
        ["location", name.startsWith("Organic") ? "Utrecht" : "Rotterdam"],
        ["country", "NL"],
        ["price", "425000", "EUR"],
        ["transaction", "sale"],
        ["property_type", "house"],
        ["image", "https://property-images.example/test.svg"],
        ...extra,
      ],
    },
    authorSecret,
  );
}

function zap(target: Event, at: number, hours?: BoostHours): string {
  return JSON.stringify(
    finalizeEvent(
      {
        kind: 9734,
        created_at: at,
        content: "",
        tags: [
          ["p", BOOST_RECIPIENT_PUBKEY],
          ["a", address(target)],
          ["e", target.id],
          ["k", "30402"],
          ["amount", String(100000 * (hours ?? 1))],
          ["lnurl", lnurl],
          ["relays", receiptRelay],
          hours === undefined
            ? ["vastgoed-boost", "v1"]
            : ["vastgoed-boost", "v2", String(hours)],
        ],
      },
      new Uint8Array(32).fill(13),
    ),
  );
}

function makeInvoice(
  raw: string,
  at: number,
  missingHash = false,
  binding: "invoice-hash" | "provider-receipt" = "invoice-hash",
  lifetime = 600,
): string {
  return bolt11.sign(
    bolt11.encode({
      millisatoshis: tag(JSON.parse(raw) as Event, "amount"),
      timestamp: at,
      tags: [
        { tagName: "payment_hash", data: digest(`nonpayable fixture:${raw}`) },
        ...(missingHash
          ? [
              {
                tagName: "description" as const,
                data: "Unsupported plaintext description",
              },
            ]
          : binding === "provider-receipt"
            ? [{ tagName: "description" as const, data: "" }]
            : [{ tagName: "purpose_commit_hash" as const, data: digest(raw) }]),
        { tagName: "expire_time", data: lifetime },
      ],
    }),
    "06".repeat(32),
  ).paymentRequest!;
}

function receipt(
  raw: string,
  pr: string,
  paidAt: number,
  secret = testProviderSecret,
): Event {
  const request = JSON.parse(raw) as Event;
  return finalizeEvent(
    {
      kind: 9735,
      created_at: paidAt,
      content: "",
      tags: [
        ["p", BOOST_RECIPIENT_PUBKEY],
        ["a", tag(request, "a")],
        ["e", tag(request, "e")],
        ["description", raw],
        ["bolt11", pr],
      ],
    },
    secret,
  );
}

function paid(target: Event, at = epoch - 10): Event {
  const raw = zap(target, at - 1);
  return receipt(raw, makeInvoice(raw, at - 1), at);
}

async function mockNetwork(
  page: Page,
  count = 3,
  targets: Event[] = [],
  receipts = targets.map((e) => paid(e)),
) {
  await page.clock.install({ time: new Date(epoch * 1000) });
  await page.clock.pauseAt(new Date(epoch * 1000));
  const organic = Array.from({ length: count }, (_, i) =>
    listing(`Organic ${String(i + 1).padStart(2, "0")}`, epoch - 1000 + i),
  );
  const fixtures = [...organic, ...targets];
  const reads: { url: string; filter: Filter }[] = [];
  const writes: Event[] = [];
  const http: string[] = [];
  const blocked: string[] = [];
  const callbacks: {
    raw: string;
    pr: string;
    at: number;
    hours: BoostHours;
  }[] = [];
  const live = new Set<(event: Event) => void>();
  const mode = {
    history: "ok" as "ok" | "timeout" | "closed",
    missingHash: false,
    binding: "invoice-hash" as "invoice-hash" | "provider-receipt",
    invoiceLifetime: 600,
    callbackGate: undefined as Promise<void> | undefined,
    listingTimeout: false,
    noResults: new Set<string>(),
  };
  // Socket handlers can outlive a document; mirror only explicit browser-clock advances.
  let clockTime = epoch * 1000;
  const now = () => Math.floor(clockTime / 1000);
  const pump = async () => {
    clockTime += 16;
    await page.clock.runFor(16);
    expect(await page.evaluate(() => Date.now())).toBe(clockTime);
  };

  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (
      url.origin === "https://property-images.example" &&
      ["/test.svg", "/second.svg"].includes(url.pathname)
    )
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="520"><rect width="800" height="520" fill="#dce6e4"/></svg>',
      });
    if (url.origin + url.pathname !== BOOST_LNURL_URL) {
      blocked.push(url.href);
      return route.abort();
    }
    expect(route.request().method()).toBe("GET");
    http.push(url.href);
    const at = await now();
    if (!url.search)
      return route.fulfill({
        json: {
          tag: "payRequest",
          allowsNostr: true,
          nostrPubkey: testProvider,
          callback: BOOST_LNURL_URL,
          minSendable: 1000,
          maxSendable: 1_000_000_000,
          metadata: JSON.stringify([
            ["text/plain", "Vastgoed boost"],
            ["text/identifier", "vastgoed@minibits.cash"],
          ]),
        },
      });
    const raw = url.searchParams.get("nostr")!;
    const request = JSON.parse(raw) as Event;
    const target = fixtures.find((event) => event.id === tag(request, "e"))!;
    expect(target).toBeTruthy();
    expect(verifyEvent(request)).toBe(true);
    expect(request).toMatchObject({ kind: 9734, content: "", created_at: at });
    const marker = request.tags.filter(([key]) => key === "vastgoed-boost");
    expect(marker).toHaveLength(1);
    const hours = Number(marker[0][2]) as BoostHours;
    expect([1, 24, 168]).toContain(hours);
    const amount = String(100000 * hours);
    expect(request.tags).toEqual([
      ["p", BOOST_RECIPIENT_PUBKEY],
      ["a", address(target)],
      ["e", target.id],
      ["k", "30402"],
      ["amount", amount],
      ["lnurl", lnurl],
      ["relays", receiptRelay],
      ["vastgoed-boost", "v2", String(hours)],
    ]);
    expect(url.searchParams.get("amount")).toBe(amount);
    expect(url.searchParams.get("lnurl")).toBe(lnurl);
    const pr = makeInvoice(
      raw,
      at,
      mode.missingHash,
      mode.binding,
      mode.invoiceLifetime,
    );
    callbacks.push({ raw, pr, at, hours });
    await mode.callbackGate;
    return route.fulfill({ json: { pr } });
  });
  // Change only the real provider pin in Vite's shared module, never production configuration or validation.
  await page.route("**/src/boost-protocol.ts*", async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    expect(source).toContain(BOOST_PROVIDER_PUBKEY);
    await route.fulfill({
      response,
      body: source.replaceAll(BOOST_PROVIDER_PUBKEY, testProvider),
    });
  });
  // No connectToServer(), including for Vite HMR: every socket remains entirely synthetic.
  await page.routeWebSocket(/.*/, (socket) => {
    const url = socket.url().replace(/\/$/, "");
    if (new URL(url).origin === origin.replace("http:", "ws:")) return;
    expect([ownRelay, receiptRelay, ...metadataRelays]).toContain(url);
    const subscriptions = new Map<string, Filter[]>();
    const broadcast = (event: Event) => {
      // Intentionally allow adversarial live frames; the application must reject them itself.
      for (const [id, filters] of subscriptions)
        if (
          filters.some(
            (filter) => filter.kinds?.includes(9735) && filter.limit === 1,
          )
        )
          socket.send(JSON.stringify(["EVENT", id, event]));
    };
    if (url === receiptRelay) live.add(broadcast);
    socket.onClose(() => {
      live.delete(broadcast);
      subscriptions.clear();
    });
    socket.onMessage(async (raw) => {
      const [type, id, ...filters] = JSON.parse(String(raw));
      if (type === "EVENT") {
        writes.push(id);
        expect(writes, "browser must never publish ANY Nostr EVENT").toEqual(
          [],
        );
        return;
      }
      if (type === "CLOSE") {
        subscriptions.delete(id);
        return;
      }
      expect(type).toBe("REQ");
      subscriptions.set(id, filters);
      for (const filter of filters as Filter[]) {
        reads.push({ url, filter });
        if (url === receiptRelay) {
          expect(filter.kinds).toEqual([9735]);
          expect(filter.authors).toEqual([testProvider]);
          expect(filter["#p"]).toEqual([BOOST_RECIPIENT_PUBKEY]);
          if (filter.limit === 1) expect(filter).toMatchObject({ since: 0 });
          else {
            expect(filter.limit).toBe(100);
            expect(filter.until).toBeLessThanOrEqual(await now());
            if (mode.history === "timeout") return;
            if (mode.history === "closed") {
              socket.send(
                JSON.stringify(["CLOSED", id, "fixture unavailable"]),
              );
              return;
            }
          }
        } else if (metadataRelays.includes(url))
          expect(filter.kinds).toEqual([0, 10002]);
        else if (
          filter.kinds?.includes(30402) &&
          filter.authors &&
          mode.listingTimeout
        )
          return;
        const candidates =
          url === receiptRelay ? receipts : filter.authors ? fixtures : organic;
        for (const event of candidates
          .filter(
            (event) =>
              matchFilter(filter, event) &&
              !(
                url === ownRelay &&
                event.kind === 30402 &&
                mode.noResults.has(address(event))
              ),
          )
          .sort(
            (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
          )
          .slice(0, filter.limit ?? 100))
          socket.send(JSON.stringify(["EVENT", id, event]));
      }
      socket.send(JSON.stringify(["EOSE", id]));
    });
  });
  return {
    organic,
    fixtures,
    receipts,
    reads,
    http,
    callbacks,
    mode,
    now,
    pump,
    listingReads: (target: Event) =>
      reads.filter(
        ({ url, filter }) =>
          url === ownRelay &&
          filter.kinds?.includes(30402) &&
          filter.authors?.includes(target.pubkey) &&
          filter["#d"]?.includes(tag(target, "d")),
      ).length,
    connections: () => live.size,
    async ads(count: number) {
      await expect
        .poll(async () => {
          await pump();
          return page.locator(".boost-advertising").count();
        })
        .toBe(count);
    },
    async advance(seconds: number) {
      clockTime += seconds * 1000;
      await page.clock.fastForward(seconds * 1000);
      await pump();
    },
    async sendReceipt(event: Event) {
      // Relay history stores each ID once, even when live frames replay it.
      if (!receipts.some((stored) => stored.id === event.id))
        receipts.push(event);
      live.forEach((send) => send(event));
      await pump();
    },
    assertRouting() {
      expect(
        reads.some(
          ({ url, filter }) =>
            url === receiptRelay && filter.limit === 1 && filter.since === 0,
        ),
      ).toBe(true);
      expect(
        reads.some(
          ({ url, filter }) =>
            url === receiptRelay &&
            filter.limit === 100 &&
            filter.since === 0 &&
            filter.until! >= epoch,
        ),
      ).toBe(true);
      for (const { url, filter } of reads) {
        if (filter.kinds?.some((kind) => [30402, 5].includes(kind)))
          expect(url).toBe(ownRelay);
        expect(
          filter.kinds?.some((kind) => [21742, 21743, 30078].includes(kind)),
        ).toBe(false);
      }
      expect(writes).toEqual([]);
      expect(http).toHaveLength(callbacks.length * 2);
      expect(
        blocked.filter(
          (url) => !url.startsWith("https://tiles.openfreemap.org/"),
        ),
      ).toEqual([]);
    },
  };
}

test("Home resolves paid stable addresses outside discovery, excludes invalid targets, and refreshes listing checks", async ({
  page,
}) => {
  const older = listing("Paid old revision");
  const edited = finalizeEvent(
    {
      ...older,
      created_at: epoch - 5000,
      tags: older.tags.map((t) =>
        t[0] === "title" ? ["title", "Paid current revision"] : t,
      ),
    },
    authorSecret,
  );
  const withdrawn = listing("Withdrawn", epoch - 90000, [
    ["status", "withdrawn"],
  ]);
  const deleted = listing("Deleted", epoch - 90001);
  const missing = listing("Missing", epoch - 90002);
  const network = await mockNetwork(page, 3, [
    older,
    withdrawn,
    deleted,
    missing,
  ]);
  network.fixtures.splice(network.fixtures.indexOf(missing), 1);
  network.fixtures.push(
    edited,
    finalizeEvent(
      {
        kind: 5,
        created_at: epoch - 100,
        content: "",
        tags: [
          ["e", deleted.id],
          ["a", address(deleted)],
        ],
      },
      authorSecret,
    ),
  );
  await page.goto("/?lang=en");
  await network.ads(1);
  await expect(headings(page)).toHaveText([
    title(edited),
    ...network.organic.toReversed().map(title),
  ]);
  await expect(page.locator("#listing-grid .boost-advertising")).toHaveText([
    "Boosted",
  ]);
  await expect(page.locator("#listing-grid")).not.toContainText(
    /Withdrawn|Deleted|Missing|Paid old revision/,
  );
  await expect(
    page.locator(".home-intro .boost-advertising, #home-spotlight"),
  ).toHaveCount(0);
  await expect(page.locator(".boost-button")).toHaveCount(0);
  for (const target of [older, withdrawn, deleted, missing]) {
    expect(
      network.reads.some(
        ({ url, filter }) =>
          url === ownRelay &&
          filter.kinds?.includes(30402) &&
          filter.authors?.includes(target.pubkey) &&
          filter["#d"]?.includes(tag(target, "d")),
      ),
    ).toBe(true);
    if (target !== missing)
      for (const [key, value] of [
        ["#a", address(target)],
        ["#e", target.id],
      ])
        expect(
          network.reads.some(
            ({ filter }) =>
              filter.kinds?.includes(5) && filter[key as "#a"]?.includes(value),
          ),
        ).toBe(true);
  }
  network.mode.listingTimeout = true;
  const checks = network.reads.filter(({ filter }) =>
    filter["#d"]?.includes(tag(older, "d")),
  ).length;
  await network.advance(91);
  await expect
    .poll(async () => {
      await network.pump();
      return network.reads.filter(({ filter }) =>
        filter["#d"]?.includes(tag(older, "d")),
      ).length;
    })
    .toBeGreaterThan(checks);
  await network.ads(0);
  await expect(page.locator(".boost-button")).toHaveCount(0);
  network.assertRouting();
});

test("Home boost showcase resolves an expired placement outside discovery below the hero without promoting the feed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const target = listing("Historical waterfront home", epoch - 90000, [
    ["image", "https://property-images.example/second.svg"],
  ]);
  const network = await mockNetwork(
    page,
    3,
    [target],
    [paid(target, epoch - 7200)],
  );
  await page.goto("/?lang=en");
  const section = page.locator("#home-boosts");
  const card = section.locator(".home-boost-card");
  await expect
    .poll(async () => {
      await network.pump();
      return card.locator("h3").allTextContents();
    })
    .toEqual([title(target)]);
  await expect(section).toBeVisible();
  await expect(
    page.locator(".home-intro + .home-professional-cta + #home-boosts"),
  ).toHaveCount(1);
  await expect(section.locator("[data-home-boosts-grid]")).toHaveAttribute(
    "data-count",
    "1",
  );
  await expect(card).toHaveAttribute("data-listing-address", address(target));
  await expect(card).toHaveAttribute("data-boost-active", "false");
  await expect(card.locator(".home-boost-badge")).toHaveCount(0);
  await expect(section).not.toContainText(
    /Paid spotlight|Previously boosted|previous paid placements/,
  );
  await expect(section.locator(".property-card")).toHaveCount(0);
  expect(network.listingReads(target)).toBeGreaterThan(0);
  await expect(headings(page)).toHaveText([
    ...network.organic.toReversed().map(title),
    title(target),
  ]);
  await expect(page.locator("#listing-grid .boost-advertising")).toHaveCount(0);
  const layout = await card.evaluate((node) => {
    const media = node
      .querySelector(".home-boost-media")!
      .getBoundingClientRect();
    const details = node
      .querySelector(".home-boost-details")!
      .getBoundingClientRect();
    const section = node.closest("#home-boosts")!.getBoundingClientRect();
    return {
      sideBySide: details.left >= media.right - 1,
      width: node.getBoundingClientRect().width,
      sectionWidth: section.width,
      belowCta:
        section.top >=
        document
          .querySelector(".home-professional-cta")!
          .getBoundingClientRect().bottom,
    };
  });
  expect(layout.sideBySide).toBe(true);
  expect(layout.width).toBeCloseTo(layout.sectionWidth, 0);
  expect(layout.belowCta).toBe(true);
  await card.scrollIntoViewIfNeeded();
  const images = card.locator("img.home-boost-photo");
  await expect(images).toHaveCount(2);
  await expect
    .poll(async () => {
      await network.pump();
      return images.evaluateAll((nodes) =>
        nodes.every((node) => (node as HTMLImageElement).naturalWidth > 0),
      );
    })
    .toBe(true);
  await expect(images.nth(1)).toHaveAttribute(
    "src",
    "https://property-images.example/second.svg",
  );
  await expect(card.locator("[data-photo-index]")).toHaveCount(2);
  await card.locator('[data-photo-index="1"]').click();
  await expect(card.locator('[data-photo-index="1"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(images.nth(1)).toHaveClass(/is-current/);
  await card.locator("[data-photo-pause]").click();
  await expect(card.locator("[data-photo-pause]")).toHaveText(
    "Resume photo rotation",
  );
  await expect(card.locator("[data-photo-pause]")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await network.advance(6);
  await expect(images.nth(1)).toHaveClass(/is-current/);
  await card.locator('[data-photo-index="0"]').click();
  await expect(images.nth(0)).toHaveClass(/is-current/);
  const link = card.getByRole("link", { name: "View listing", exact: true });
  const destination = new URL((await link.getAttribute("href"))!, origin);
  expect(destination.searchParams.get("lang")).toBe("en");
  expect(nip19.decode(destination.searchParams.get("address")!)).toMatchObject({
    type: "naddr",
    data: { kind: 30402, pubkey: target.pubkey, identifier: tag(target, "d") },
  });
  for (const anchor of await card.getByRole("link").all())
    await expect(anchor).toHaveAttribute(
      "href",
      `${destination.pathname}${destination.search}`,
    );
  await link.click();
  await expect(page).toHaveURL(destination.href);
  await expect(page.locator("h1")).toHaveText(title(target));
  await page.goBack();
  await expect
    .poll(async () => {
      await network.pump();
      return page.locator("#home-boosts .home-boost-card h3").allTextContents();
    })
    .toEqual([title(target)]);
  await page.locator('#home-boosts [data-photo-index="1"]').click();
  await expect(
    page.locator('#home-boosts [data-photo-index="1"]'),
  ).toHaveAttribute("aria-pressed", "true");
  // Exercise the same restoration path even when Chromium does not cache routed pages.
  await page.evaluate(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    );
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });
  await expect
    .poll(async () => {
      await network.pump();
      return page.locator("#home-boosts .home-boost-card h3").allTextContents();
    })
    .toEqual([title(target)]);
  await page.locator('#home-boosts [data-photo-index="1"]').click();
  await expect(
    page.locator('#home-boosts [data-photo-index="1"]'),
  ).toHaveAttribute("aria-pressed", "true");
  expect(network.http).toEqual([]);
  network.assertRouting();
});

test("Home boost showcase selects the newest three true boost windows, not donations or listing creation dates", async ({
  page,
}) => {
  const latest = listing("Historical latest", epoch - 90000);
  const revision = finalizeEvent(
    {
      ...latest,
      created_at: epoch - 85000,
      tags: latest.tags.map((entry) =>
        entry[0] === "title" ? ["title", "Historical latest revision"] : entry,
      ),
    },
    authorSecret,
  );
  const second = listing("Historical second", epoch - 50000);
  const third = listing("Historical third", epoch - 60000);
  const older = listing("Long-running older boost", epoch - 1);
  const inactive = listing("Inactive recent target", epoch - 90001, [
    ["status", "withdrawn"],
  ]);
  const deleted = listing("Deleted recent target", epoch - 90002);
  const oldWindowAt = epoch - 4 * 86400;
  const oldWindow = zap(older, oldWindowAt - 1, 168);
  const network = await mockNetwork(
    page,
    3,
    [latest, second, third, older, inactive, deleted],
    [
      paid(latest, epoch - 20000),
      paid(latest, epoch - 6000),
      paid(second, epoch - 7000),
      paid(third, epoch - 8000),
      receipt(oldWindow, makeInvoice(oldWindow, oldWindowAt - 1), oldWindowAt),
      paid(older, epoch - 10),
      paid(inactive, epoch - 1000),
      paid(deleted, epoch - 2000),
    ],
  );
  network.fixtures.push(
    revision,
    finalizeEvent(
      {
        kind: 5,
        created_at: epoch - 100,
        content: "",
        tags: [
          ["e", deleted.id],
          ["a", address(deleted)],
        ],
      },
      authorSecret,
    ),
  );
  await page.goto("/?lang=en");
  const section = page.locator("#home-boosts");
  const cards = section.locator(".home-boost-card");
  await expect
    .poll(async () => {
      await network.pump();
      return cards.locator("h3").allTextContents();
    })
    .toEqual([title(revision), title(second), title(third)]);
  await expect(section.locator("[data-home-boosts-grid]")).toHaveAttribute(
    "data-count",
    "3",
  );
  await expect(cards.locator(".home-boost-badge")).toHaveCount(0);
  await expect(cards.first()).toHaveAttribute("data-listing-id", revision.id);
  await expect(
    section.locator(`[data-listing-address="${address(latest)}"]`),
  ).toHaveCount(1);
  await expect(section).not.toContainText(
    /Long-running older boost|Inactive recent target|Deleted recent target/,
  );
  for (const target of [latest, second, third, older, inactive, deleted])
    expect(network.listingReads(target)).toBeGreaterThan(0);
  await expect(headings(page)).toHaveText([
    title(older),
    ...network.organic.toReversed().map(title),
    title(second),
    title(third),
    title(revision),
  ]);
  await expect(page.locator("#listing-grid .boost-advertising")).toHaveText([
    "Boosted",
  ]);
  // A new donation is newer than every real boost but must not change the showcase.
  await network.sendReceipt(paid(older, epoch));
  await expect(cards.locator("h3")).toHaveText([
    title(revision),
    title(second),
    title(third),
  ]);
  expect(network.http).toEqual([]);
  network.assertRouting();
});

for (const width of [1280, 320])
  for (const count of [1, 3])
    test(`Home boost showcase ${width}px with ${count} placements fits without horizontal overflow`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const targets = Array.from({ length: count }, (_, index) =>
        listing(
          `Historical responsive home ${index + 1}`,
          epoch - 90000 + index,
        ),
      );
      const network = await mockNetwork(
        page,
        3,
        targets,
        targets.map((target, index) => paid(target, epoch - 7200 + index)),
      );
      await page.goto("/?lang=en");
      const section = page.locator("#home-boosts");
      const cards = section.locator(".home-boost-card");
      await expect
        .poll(async () => {
          await network.pump();
          return cards.count();
        })
        .toBe(count);
      await expect(section).toBeVisible();
      await expect(section.locator("[data-home-boosts-grid]")).toHaveAttribute(
        "data-count",
        String(count),
      );
      const layout = await section.evaluate((node) => {
        const cards = [...node.querySelectorAll(".home-boost-card")];
        return {
          pageOverflow: document.documentElement.scrollWidth - innerWidth,
          sectionOverflow: node.scrollWidth - node.clientWidth,
          cards: cards.map((card) => {
            const box = card.getBoundingClientRect();
            const media = card
              .querySelector(".home-boost-media")!
              .getBoundingClientRect();
            const details = card
              .querySelector(".home-boost-details")!
              .getBoundingClientRect();
            return {
              left: box.left,
              right: box.right,
              top: box.top,
              bottom: box.bottom,
              overflow: card.scrollWidth - card.clientWidth,
              stacked: details.top >= media.bottom - 1,
            };
          }),
        };
      });
      expect(layout.pageOverflow).toBeLessThanOrEqual(1);
      expect(layout.sectionOverflow).toBeLessThanOrEqual(1);
      for (const card of layout.cards) {
        expect(card.left).toBeGreaterThanOrEqual(0);
        expect(card.right).toBeLessThanOrEqual(width);
        expect(card.overflow).toBeLessThanOrEqual(1);
        expect(card.stacked).toBe(width === 320 || count === 3);
      }
      if (count === 3)
        for (let index = 1; index < count; index++) {
          if (width === 320)
            expect(layout.cards[index].top).toBeGreaterThanOrEqual(
              layout.cards[index - 1].bottom,
            );
          else
            expect(layout.cards[index].top).toBeCloseTo(layout.cards[0].top, 0);
        }
      await expect(
        page.locator("#listing-grid .boost-advertising"),
      ).toHaveCount(0);
      network.assertRouting();
    });

test("An empty fresh address read never promotes or invoices a cached active listing", async ({
  page,
}) => {
  const network = await mockNetwork(page);
  const target = network.organic[0];
  await page.goto("/?lang=en");
  await expect(headings(page)).toHaveText(
    network.organic.toReversed().map(title),
  );
  await expect(page.locator("#listing-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  network.mode.noResults.add(address(target));
  await network.sendReceipt(paid(target));
  await expect
    .poll(async () => {
      await network.pump();
      return network.listingReads(target);
    })
    .toBeGreaterThan(0);
  await network.ads(0);
  await expect(headings(page)).toHaveText(
    network.organic.toReversed().map(title),
  );
  // Load a valid detail before making the fresh checkout read empty.
  await network.advance(3600);
  network.mode.noResults.delete(address(target));
  await page.goto(detailURL(target));
  const cta = page.locator(".listing-footer-actions .boost-button");
  await expect
    .poll(async () => {
      await network.pump();
      return cta.isEnabled();
    })
    .toBe(true);
  network.mode.noResults.add(address(target));
  await cta.click();
  const checks = network.listingReads(target);
  await getInvoice(page).click();
  await expect(dialog(page).getByRole("alert")).toHaveText(
    "This listing is no longer active.",
  );
  expect(network.listingReads(target)).toBeGreaterThan(checks);
  await expect(invoice(page)).toBeHidden();
  await expect(
    dialog(page).locator("[data-boost-invoice] a"),
  ).not.toHaveAttribute("href");
  expect(network.http).toEqual([]);
  network.assertRouting();
});

test("A newer inactive relay revision overrides a cached active listing for quotes and paid placement", async ({
  page,
}) => {
  const network = await mockNetwork(page);
  const target = network.organic[0];
  await page.goto("/?lang=en");
  await expect(headings(page)).toHaveText(
    network.organic.toReversed().map(title),
  );
  await page.goto(detailURL(target));
  const cta = page.locator(".listing-footer-actions .boost-button");
  await expect(cta).toBeEnabled();
  await cta.click();
  network.fixtures.splice(
    network.fixtures.indexOf(target),
    1,
    finalizeEvent(
      {
        ...target,
        created_at: epoch - 1,
        tags: [...target.tags, ["status", "withdrawn"]],
      },
      authorSecret,
    ),
  );
  await getInvoice(page).click();
  await expect(dialog(page).getByRole("alert")).toHaveText(
    "This listing is no longer active.",
  );
  await expect(invoice(page)).toBeHidden();
  await dialog(page)
    .getByRole("button", { name: "Close", exact: true })
    .click();
  await page.goto("/?lang=en");
  await expect(page.locator("#listing-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  const checks = network.listingReads(target);
  await network.sendReceipt(paid(target));
  await expect
    .poll(async () => {
      await network.pump();
      return network.listingReads(target);
    })
    .toBeGreaterThan(checks);
  await network.ads(0);
  await expect(headings(page)).toHaveText(
    network.organic
      .toReversed()
      .filter((e) => e.id !== target.id)
      .map(title),
  );
  await expect(page.locator(".boost-button")).toHaveCount(0);
  expect(network.http).toEqual([]);
  network.assertRouting();
});

test("Search applies boost priority before pagination while preserving organic sorts and filters", async ({
  page,
}) => {
  const older = listing("Paid older");
  const network = await mockNetwork(page, 25, [older]);
  await page.goto("/search/?lang=en");
  await network.ads(1);
  await expect(headings(page)).toHaveText([
    title(older),
    ...network.organic.toReversed().slice(0, 23).map(title),
  ]);
  await expect(page.locator(".boost-button")).toHaveCount(0);
  await page.getByRole("button", { name: "Next page", exact: true }).click();
  await expect(headings(page)).toHaveText(
    network.organic.toReversed().slice(23).map(title),
  );
  await page
    .getByRole("button", { name: "Previous page", exact: true })
    .click();
  await page.getByLabel("Sort", { exact: true }).selectOption("oldest");
  await expect(headings(page)).toHaveText([
    title(older),
    ...network.organic.slice(0, 23).map(title),
  ]);
  await page.locator('#search-form [name="location"]').fill("Utrecht");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(headings(page)).toHaveText(
    network.organic.slice(0, 24).map(title),
  );
  await network.ads(0);
  await page.getByLabel("Sort", { exact: true }).selectOption("newest");
  await expect(headings(page)).toHaveText(
    network.organic.toReversed().slice(0, 24).map(title),
  );
  network.assertRouting();
});

test("Four receipt-backed advertisers retain feed priority and reconnect after persisted pageshow", async ({
  page,
}) => {
  const targets = Array.from({ length: 4 }, (_, i) =>
    listing(`Paid ${i}`, epoch - 5000 + i),
  );
  const network = await mockNetwork(page, 3, targets);
  await page.goto("/?lang=en");
  await network.ads(4);
  const expected = [
    ...targets.toReversed().map(title),
    ...network.organic.toReversed().map(title),
  ];
  await expect(headings(page)).toHaveText(expected);
  await expect(page.locator("#listing-grid .boost-advertising")).toHaveCount(4);
  await expect(
    page.locator(".home-intro .boost-advertising, #home-spotlight"),
  ).toHaveCount(0);
  const before = network.reads.filter(
    ({ filter }) => filter.kinds?.includes(9735) && filter.limit === 1,
  ).length;
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    ),
  );
  await expect.poll(network.connections).toBe(0);
  await page.evaluate(() =>
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    ),
  );
  await network.ads(4);
  await expect(headings(page)).toHaveText(expected);
  await expect(page.locator("#listing-grid .boost-advertising")).toHaveCount(4);
  expect(
    network.reads.filter(
      ({ filter }) => filter.kinds?.includes(9735) && filter.limit === 1,
    ).length,
  ).toBeGreaterThan(before);
  network.assertRouting();
});

for (const width of [1280, 320])
  for (const binding of ["invoice-hash", "provider-receipt"] as const)
    test(`${width}px ${binding} guest checkout is explicit, resumable, and activated only by a paid receipt`, async ({
      page,
      context,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      const network = await mockNetwork(page);
      network.mode.binding = binding;
      const target = network.organic[0];
      await page.goto(detailURL(target));
      const cta = page.locator(".listing-footer-actions .boost-button");
      await expect(cta).toBeEnabled();
      await expect(cta).toHaveText("Boost Listing");
      await expect(cta).toHaveAttribute("title", "Boost Listing");
      await expect(cta.locator("[data-boost-label]")).not.toHaveAttribute(
        "data-i18n",
      );
      await expect(cta.locator("svg")).toHaveAttribute("aria-hidden", "true");
      await expect(cta.locator("svg")).toHaveAttribute("focusable", "false");
      const buttonBox = await cta.boundingBox();
      expect(buttonBox!.height).toBeGreaterThanOrEqual(44);
      expect(buttonBox!.x).toBeGreaterThanOrEqual(0);
      expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(width);
      await expect(page.locator("#site-navigation [data-connect]")).toHaveText(
        "Sign In",
      );
      await cta.locator("svg path").click();
      await expect(dialog(page).locator("[data-boost-status]")).toBeEmpty();
      await expect(dialog(page).locator("[data-boost-status]")).toBeHidden();
      await expect(getInvoice(page)).toHaveText("Create invoice");
      await expectPlan(page, 1);
      await expect(dialog(page).locator("[data-boost-price]")).toHaveText(
        /100\s+sats\s*1 hour/,
      );
      await expect(
        dialog(page).getByRole("button", { name: "Close", exact: true }),
      ).toHaveCount(1);
      await expect(dialog(page).locator("[data-boost-close]")).toHaveAttribute(
        "aria-label",
        "Close",
      );
      const initialText = (await dialog(page).innerText())
        .replace(await durationGroup(page).innerText(), "")
        .replace(/\s+/g, " ")
        .trim();
      expect(initialText.length).toBeLessThan(200);
      expect(initialText).not.toMatch(
        /Choose Get|No payment is made automatically|Shared advertising|No guaranteed|Recipient:/,
      );
      await expect(dialog(page).locator("details[open]")).toHaveCount(0);
      const layout = await dialog(page).evaluate((node) => {
        const heading = node.querySelector("h2")!.getBoundingClientRect();
        const listing = node
          .querySelector("[data-boost-title]")!
          .getBoundingClientRect();
        const close = node
          .querySelector("[data-boost-close]")!
          .getBoundingClientRect();
        return {
          width: node.getBoundingClientRect().width,
          separated: listing.top >= heading.bottom,
          closeTop: close.top < heading.bottom,
        };
      });
      expect(layout.width).toBeLessThanOrEqual(400);
      expect(layout.separated).toBe(true);
      expect(layout.closeTop).toBe(true);
      const fine = dialog(page).locator(".boost-fine-print").first();
      await expect(fine).toHaveText(
        "Payments during an active boost are donations, not extensions.",
      );
      await expect(fine).toBeVisible();
      const style = await fine.evaluate((node) => {
        const s = getComputedStyle(node);
        const luminance = (color: string) =>
          color
            .match(/[\d.]+/g)!
            .slice(0, 3)
            .map(Number)
            .map((v) => v / 255)
            .map((v) =>
              v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4,
            )
            .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
        const a = luminance(s.color),
          b = luminance(
            getComputedStyle(node.closest("dialog")!).backgroundColor,
          );
        return {
          rem:
            parseFloat(s.fontSize) /
            parseFloat(getComputedStyle(document.documentElement).fontSize),
          opacity: s.opacity,
          contrast: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05),
        };
      });
      expect(style.rem).toBeLessThanOrEqual(0.8);
      expect(style.rem).toBeGreaterThanOrEqual(0.75);
      expect(style.opacity).toBe("1");
      expect(style.contrast).toBeGreaterThanOrEqual(4.5);
      expect(network.http).toEqual([]);
      await expect(invoice(page)).toBeHidden();
      await getInvoice(page).click();
      await expect(dialog(page).locator("[data-boost-invoice]")).toBeVisible();
      await expect(invoice(page)).toBeHidden();
      await expandInvoice(page);
      const rawInvoice = await invoice(page).inputValue();
      expect(network.callbacks).toHaveLength(1);
      const callback = network.callbacks[0];
      expect(callback.hours).toBe(1);
      await expectPlan(page, 1, true);
      const decoded = bolt11.decode(rawInvoice);
      expect(decoded.millisatoshis).toBe("100000");
      if (binding === "invoice-hash")
        expect(
          decoded.tags.find((t) => t.tagName === "purpose_commit_hash")?.data,
        ).toBe(digest(callback.raw));
      else {
        expect(
          decoded.tags.filter((t) => t.tagName === "purpose_commit_hash"),
        ).toEqual([]);
        expect(
          decoded.tags.find((t) => t.tagName === "description")?.data,
        ).toBe("");
      }
      await expect(
        dialog(page).getByRole("img", { name: "Lightning invoice QR code" }),
      ).toBeVisible();
      await expect
        .poll(() => dialog(page).locator("canvas").getAttribute("width"))
        .toBe("256");
      await expect(
        dialog(page).getByRole("link", { name: "Open wallet" }),
      ).toHaveAttribute("href", `lightning:${rawInvoice}`);
      await dialog(page).getByRole("link", { name: "Open wallet" }).click();
      await dialog(page).getByRole("button", { name: "Copy invoice" }).click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        rawInvoice,
      );
      await expect(dialog(page).locator("[data-boost-status]")).toHaveText(
        "Waiting for payment",
      );
      await expect(cta).not.toContainText("Boost active");
      expect(network.receipts).toEqual([]);
      expect(
        await dialog(page).evaluate(
          (node) => node.scrollWidth - node.clientWidth,
        ),
      ).toBeLessThanOrEqual(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(1);
      await dialog(page)
        .getByRole("button", { name: "Close", exact: true })
        .click();
      await expect(cta).toBeFocused();
      await expect(cta).toHaveText("Resume boost payment");
      await expect(cta.locator("svg path")).toHaveCount(1);
      const checks = network.listingReads(target);
      await network.advance(91);
      await expect(cta).toBeEnabled();
      await cta.click();
      await expect(invoice(page)).toHaveValue(rawInvoice);
      await expect(invoice(page)).toBeHidden();
      await expectPlan(page, 1, true);
      expect(network.listingReads(target)).toBeGreaterThan(checks);
      await expect(
        dialog(page).getByRole("img", { name: "Lightning invoice QR code" }),
      ).toBeVisible();
      expect(network.callbacks).toHaveLength(1);
      await network.advance(5);
      const paidAt = await network.now();
      await network.sendReceipt(receipt(callback.raw, callback.pr, paidAt));
      await expect(dialog(page).locator("[data-boost-status]")).toHaveText(
        "Boost active",
      );
      await expect(
        dialog(page).locator("[data-boost-status-detail]"),
      ).toHaveText(
        await page.evaluate(
          (at) =>
            `Ends ${new Date((at + 3600) * 1000).toLocaleString("en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`,
          paidAt,
        ),
      );
      await expect(cta).toHaveText("Boost active · 1h remaining");
      await expect(cta.locator("svg path")).toHaveCount(1);
      await expect(cta).toBeDisabled();
      await expect(invoice(page)).toBeHidden();
      await dialog(page)
        .getByRole("button", { name: "Close", exact: true })
        .click();
      await network.advance(3599);
      await expect(cta).toHaveText("Boost active · 1m remaining");
      await network.advance(1);
      await expect(cta).toBeEnabled();
      await expect(cta).toHaveText("Boost Listing");
      await expect(cta).toHaveAttribute("title", "Boost Listing");
      await expect(cta.locator("svg path")).toHaveCount(1);
      await cta.click();
      await getInvoice(page).click();
      await expandInvoice(page);
      expect(network.callbacks).toHaveLength(2);
      expect(await invoice(page).inputValue()).not.toBe(rawInvoice);
      network.assertRouting();
    });

for (const { hours, binding, lifetime } of [
  { hours: 24, binding: "invoice-hash", lifetime: 600 },
  { hours: 168, binding: "invoice-hash", lifetime: 86400 },
  { hours: 24, binding: "provider-receipt", lifetime: 86400 },
  { hours: 168, binding: "provider-receipt", lifetime: 600 },
] as const)
  test(`${hours}h ${binding} checkout preserves its plan and grants only the receipt-derived window`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    const network = await mockNetwork(page);
    network.mode.binding = binding;
    network.mode.invoiceLifetime = lifetime;
    const target = network.organic[0];
    await page.goto(detailURL(target));
    const cta = page.locator(".listing-footer-actions .boost-button");
    await expect(cta).toBeEnabled();
    await cta.click();
    await expect(getInvoice(page)).toHaveText("Create invoice");
    await expectPlan(page, 1);
    for (const plan of plans) {
      await durationGroup(page)
        .getByRole("button", { name: plan.period, exact: true })
        .click();
      await expectPlan(page, plan.hours);
      expect(
        await dialog(page).evaluate(
          (node) => node.scrollWidth - node.clientWidth,
        ),
      ).toBeLessThanOrEqual(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(1);
    }
    await durationGroup(page).locator(`[data-boost-hours="${hours}"]`).click();
    await expectPlan(page, hours);
    expect(network.http).toEqual([]);

    let release!: () => void;
    network.mode.callbackGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await getInvoice(page).click();
    await expect.poll(() => network.callbacks.length).toBe(1);
    try {
      await expect(getInvoice(page)).toHaveAttribute("aria-busy", "true");
      await expectPlan(page, hours, true);
    } finally {
      release();
    }
    await expandInvoice(page);
    const callback = network.callbacks[0];
    expect(callback.hours).toBe(hours);
    const request = JSON.parse(callback.raw) as Event;
    expect(request.tags).toContainEqual([
      "vastgoed-boost",
      "v2",
      String(hours),
    ]);
    expect(tag(request, "amount")).toBe(String(100000 * hours));
    const decoded = bolt11.decode(callback.pr);
    expect(decoded.millisatoshis).toBe(String(100000 * hours));
    expect(
      decoded.tags.find((tag) => tag.tagName === "expire_time")?.data,
    ).toBe(lifetime);
    expect(decoded.timeExpireDate).toBe(callback.at + lifetime);
    await expect(invoice(page)).toHaveValue(callback.pr);
    await expect(dialog(page).locator("[data-boost-countdown]")).toHaveText(
      `Invoice expires in ${lifetime}s.`,
    );
    await expectPlan(page, hours, true);
    await expect(getInvoice(page)).toBeHidden();
    await dialog(page)
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await expect(cta).toHaveText("Resume boost payment");
    await cta.click();
    await expectPlan(page, hours, true);
    await expect(dialog(page).locator("[data-boost-invoice]")).toBeVisible();
    await expect(invoice(page)).toHaveValue(callback.pr);
    await expect(invoice(page)).toBeHidden();
    expect(network.callbacks).toHaveLength(1);

    await network.advance(5);
    const paidAt = network.now();
    const proof = receipt(callback.raw, callback.pr, paidAt);
    await network.sendReceipt(proof);
    await expect(dialog(page).locator("[data-boost-status]")).toHaveText(
      "Boost active",
    );
    const ends = await page.evaluate(
      (at) =>
        `Ends ${new Date(at * 1000).toLocaleString("en-GB", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}`,
      paidAt + hours * 3600,
    );
    await expect(dialog(page).locator("[data-boost-status-detail]")).toHaveText(
      ends,
    );
    await expect(cta).toHaveText(`Boost active · ${hours / 24}d remaining`);
    await expect(cta).toBeDisabled();
    await expectPlan(page, hours, true);
    await expect(invoice(page)).toBeHidden();
    await expect(getInvoice(page)).toBeHidden();
    await network.sendReceipt(proof); // A replay must not stack another paid window.
    await network.advance(10);
    const donationAt = network.now();
    const donation = zap(target, donationAt, hours === 24 ? 168 : 24);
    await network.sendReceipt(
      receipt(
        donation,
        makeInvoice(donation, donationAt, false, binding),
        donationAt,
      ),
    );
    await expect(dialog(page).locator("[data-boost-status-detail]")).toHaveText(
      ends,
    );
    await dialog(page)
      .getByRole("button", { name: "Close", exact: true })
      .click();

    if (hours === 168) {
      await network.advance(paidAt + 86400 - network.now());
      await expect
        .poll(async () => {
          await network.pump();
          return cta.textContent();
        })
        .toBe("Boost active · 6d remaining");
      await expect(cta).toBeDisabled();
    }
    await network.advance(paidAt + hours * 3600 - 1 - network.now());
    await expect
      .poll(async () => {
        await network.pump();
        return cta.textContent();
      })
      .toBe("Boost active · 1m remaining");
    await expect(cta).toBeDisabled();
    await network.advance(1);
    await expect
      .poll(async () => {
        await network.pump();
        return cta.isEnabled();
      })
      .toBe(true);
    await cta.click();
    await expect(getInvoice(page)).toBeVisible();
    await expect(getInvoice(page)).toHaveText("Create invoice");
    await expect(durationGroup(page).getByRole("button").first()).toBeEnabled();
    expect(network.callbacks).toHaveLength(1);
    network.assertRouting();
  });

test("An unpaid week invoice expires after 600 seconds and unlocks selection without automatically requoting", async ({
  page,
}) => {
  const network = await mockNetwork(page);
  const target = network.organic[0];
  await page.goto(detailURL(target));
  const cta = page.locator(".listing-footer-actions .boost-button");
  await expect(cta).toBeEnabled();
  await cta.click();
  await durationGroup(page)
    .getByRole("button", { name: "1 week", exact: true })
    .click();
  await getInvoice(page).click();
  await expandInvoice(page);
  const first = network.callbacks[0];
  await expectPlan(page, 168, true);
  await network.advance(599);
  await expectPlan(page, 168, true);
  await network.advance(1);
  await expect(dialog(page).locator("[data-boost-status]")).toHaveText(
    "Invoice expired",
  );
  await expect(invoice(page)).toBeHidden();
  await expectPlan(page, 168);
  await expect(getInvoice(page)).toHaveText("New invoice");
  await durationGroup(page)
    .getByRole("button", { name: "1 day", exact: true })
    .click();
  await expectPlan(page, 24);
  expect(network.callbacks).toHaveLength(1);
  await getInvoice(page).click();
  await expect.poll(() => network.callbacks.length).toBe(2);
  await expectPlan(page, 24, true);
  await expect(invoice(page)).toHaveValue(network.callbacks[1].pr);
  expect(network.callbacks[1].hours).toBe(24);
  expect(network.callbacks[1].pr).not.toBe(first.pr);
  expect(network.receipts).toEqual([]);
  network.assertRouting();
});

for (const failure of ["empty", "timeout"] as const)
  test(`Resuming a stale unpaid invoice fails closed on a fresh ${failure} listing read`, async ({
    page,
  }) => {
    const network = await mockNetwork(page);
    const target = network.organic[0];
    await page.goto(detailURL(target));
    const cta = page.locator(".listing-footer-actions .boost-button");
    await expect(cta).toBeEnabled();
    await cta.click();
    await getInvoice(page).click();
    await expandInvoice(page);
    const saved = await invoice(page).inputValue();
    await dialog(page)
      .getByRole("button", { name: "Close", exact: true })
      .click();
    await network.advance(91);
    if (failure === "empty") network.mode.noResults.add(address(target));
    else network.mode.listingTimeout = true;
    const checks = network.listingReads(target);
    await expect(cta).toBeEnabled();
    await cta.click();
    await expect
      .poll(() => network.listingReads(target))
      .toBeGreaterThan(checks);
    await expect(invoice(page)).toBeHidden();
    if (failure === "timeout") await network.advance(11);
    await expect(dialog(page)).toContainText("Listing could not be verified.");
    await expect(
      dialog(page).getByRole("img", { name: "Lightning invoice QR code" }),
    ).toBeHidden();
    await expect(
      dialog(page).locator("[data-boost-invoice] a"),
    ).not.toHaveAttribute("href");
    expect(network.callbacks).toHaveLength(1);
    if (failure === "timeout") {
      network.mode.listingTimeout = false;
      await dialog(page)
        .getByRole("button", { name: "Close", exact: true })
        .click();
      await cta.click();
      await expect(invoice(page)).toHaveValue(saved);
      await expect(
        dialog(page).getByRole("img", { name: "Lightning invoice QR code" }),
      ).toBeVisible();
      expect(network.callbacks).toHaveLength(1);
    }
    network.assertRouting();
  });

test("An intervening payer wins the hour; a pending guest payment becomes a donation without extension", async ({
  page,
}) => {
  const network = await mockNetwork(page);
  const target = network.organic[0];
  await page.goto(detailURL(target));
  const cta = page.locator(".listing-footer-actions .boost-button");
  await expect(cta).toBeEnabled();
  await cta.click();
  await getInvoice(page).click();
  await expandInvoice(page);
  const own = network.callbacks[0];
  await network.advance(5);
  const winnerAt = await network.now();
  await network.sendReceipt(paid(target, winnerAt));
  await expect(cta).toContainText("Boost active");
  await expect(dialog(page).locator("[data-boost-status]")).toHaveText(
    "Boost active",
  );
  await expect(invoice(page)).toBeHidden();
  await network.advance(10);
  await network.sendReceipt(receipt(own.raw, own.pr, await network.now()));
  await expect(dialog(page)).toContainText("Thanks for your donation");
  await network.advance(3589);
  await expect(cta).toHaveText("Boost active · 1m remaining");
  await network.advance(1);
  await expect(cta).toBeEnabled();
  network.assertRouting();
});

for (const failure of ["expired", "timeout", "closed", "invalid"] as const)
  test(`${failure} receipts/history never establish advertising or an unsafe quote`, async ({
    page,
  }) => {
    const target = listing("Untrusted paid target");
    const valid = paid(
      target,
      failure === "expired" ? epoch - 3601 : epoch - 10,
    );
    const forged = { ...valid, sig: "0".repeat(128) };
    const raw = zap(target, epoch - 11);
    const wrongProvider = receipt(
      raw,
      makeInvoice(raw, epoch - 11),
      epoch - 10,
      new Uint8Array(32).fill(12),
    );
    const network = await mockNetwork(
      page,
      3,
      [target],
      failure === "invalid" ? [forged, wrongProvider] : [valid],
    );
    if (failure === "timeout" || failure === "closed")
      network.mode.history = failure;
    await page.goto("/?lang=en");
    await expect
      .poll(async () => {
        await network.pump();
        return network.reads.some(
          ({ filter }) => filter.limit === 100 && filter.kinds?.includes(9735),
        );
      })
      .toBe(true);
    if (failure === "timeout") await network.advance(11);
    if (failure === "expired" || failure === "invalid") {
      await network.sendReceipt(wrongProvider);
      await network.sendReceipt(forged);
    }
    await network.ads(0);
    await expect(page.locator(".boost-button")).toHaveCount(0);
    await expect
      .poll(async () => {
        await network.pump();
        return headings(page).allTextContents();
      })
      .toEqual([
        ...network.organic.toReversed().map(title),
        ...(failure === "expired" ? [title(target)] : []),
      ]);
    expect(
      network.reads.some(({ filter }) => filter["#d"]?.includes(title(target))),
    ).toBe(failure === "expired");
    const before = network.reads.length;
    await page.goto(detailURL(network.organic[0]));
    const cta = page.locator(".listing-footer-actions .boost-button");
    await expect(cta).toHaveCount(1);
    await expect(cta).toBeVisible();
    await expect
      .poll(async () => {
        await network.pump();
        return network.reads
          .slice(before)
          .some(
            ({ url, filter }) =>
              url === receiptRelay &&
              filter.limit === 100 &&
              filter.kinds?.includes(9735),
          );
      })
      .toBe(true);
    if (failure === "timeout") await network.advance(11);
    if (failure === "expired" || failure === "invalid")
      await expect
        .poll(async () => {
          await network.pump();
          return cta.isEnabled();
        })
        .toBe(true);
    else await expect(cta).toBeDisabled();
    expect(network.http).toEqual([]);
    network.assertRouting();
  });

test("An unsupported plaintext invoice never exposes an invoice, QR or wallet link", async ({
  page,
}) => {
  const network = await mockNetwork(page);
  network.mode.missingHash = true;
  await page.goto(detailURL(network.organic[0]));
  const cta = page.locator(".listing-footer-actions .boost-button");
  await expect(cta).toBeEnabled();
  await cta.click();
  await getInvoice(page).click();
  await expect(dialog(page).getByRole("alert")).toContainText(
    "This invoice could not be verified.",
  );
  await expect(dialog(page).getByRole("alert")).toHaveAttribute(
    "data-error-code",
    "invoice-invalid",
  );
  await expect(invoice(page)).toBeHidden();
  await expect(
    dialog(page).getByRole("img", { name: "Lightning invoice QR code" }),
  ).toBeHidden();
  await expect(
    dialog(page).locator("[data-boost-invoice] a"),
  ).not.toHaveAttribute("href");
  await expect(getInvoice(page)).toBeEnabled();
  expect(network.callbacks).toHaveLength(1);
  network.assertRouting();
});

for (const paymentsEnabled of [true, false])
  test(`${paymentsEnabled ? "Enabled" : "Paused"} payments expose Boost only on individual published listings, never Home, Search or My Listings`, async ({
    page,
  }) => {
    const network = await mockNetwork(page);
    if (!paymentsEnabled)
      await page.route("**/src/boosts.ts*", async (route) => {
        const response = await route.fetch();
        const source = await response.text();
        const expression = 'env.VITE_BOOST_PAYMENTS_ENABLED === "true"';
        expect(source).toContain(expression);
        await route.fulfill({
          response,
          body: source.replace(expression, "false"),
        });
      });
    for (const url of ["/?lang=en", "/search/?lang=en"]) {
      await page.goto(url);
      await expect(headings(page)).toHaveText(
        network.organic.toReversed().map(title),
      );
      await expect(page.locator("#listing-grid")).toHaveAttribute(
        "aria-busy",
        "false",
      );
      await expect(page.locator(".boost-button")).toHaveCount(0);
    }
    await page.goto(detailURL(network.organic[0]));
    await expect(page.locator(".boost-button")).toHaveCount(1);
    const cta = page.locator(".listing-footer-actions .boost-button");
    await expect(cta).toBeVisible();
    await expect(cta).toHaveText("Boost Listing");
    await expect(cta.locator("svg path")).toHaveCount(1);
    await expect(cta).toHaveCSS("background-color", "rgb(242, 200, 121)");
    await expect(cta).toHaveCSS("color", "rgb(23, 62, 53)");
    await cta.hover();
    await network.advance(1);
    await expect(cta).toHaveCSS(
      "background-color",
      paymentsEnabled ? "rgb(234, 188, 98)" : "rgb(242, 200, 121)",
    );
    await expect(cta).toHaveCSS("color", "rgb(23, 62, 53)");
    if (paymentsEnabled) await expect(cta).toBeEnabled();
    else {
      await expect(cta).toBeDisabled();
      await expect(cta).toHaveAttribute(
        "title",
        "Boost Listing: Boost payments are not enabled yet.",
      );
      for (const language of ["nl", "fr", "de", "en"] as const) {
        const expected = await page.evaluate(async (language) => {
          const { setLanguage, t } = await new Function(
            "return import('/src/i18n.ts')",
          )();
          setLanguage(language);
          return {
            text: t("Boost Listing"),
            title: `${t("Boost Listing")}: ${t("Boost payments are not enabled yet.")}`,
          };
        }, language);
        await network.advance(1);
        await expect(cta).toHaveText(expected.text);
        await expect(cta).toHaveAttribute("title", expected.title);
        await expect(cta).toBeDisabled();
        await cta.locator("svg path").dispatchEvent("click");
        await expect(page.locator(".boost-dialog")).toHaveCount(0);
        await expect(cta.locator("svg path")).toHaveCount(1);
      }
    }
    await page.evaluate(
      (pubkey) => sessionStorage.setItem("vastgoed-pubkey", pubkey),
      getPublicKey(authorSecret),
    );
    await page.goto("/dashboard/?lang=en");
    await expect(page.locator(".client-property-row")).toHaveCount(3);
    await expect(page.locator(".boost-button")).toHaveCount(0);
    expect(network.http).toEqual([]);
    network.assertRouting();
  });
