import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import * as bolt11 from "@atomiqlabs/bolt11";
import {
  finalizeEvent,
  matchFilter,
  nip19,
  verifyEvent,
  type Event,
  type Filter,
} from "nostr-tools";

const origin = "http://127.0.0.1:5176";
const ownRelay = "wss://relay.vastgoed.net";
const receiptRelay = "wss://relay.minibits.cash";
const endpoint = "https://minibits.cash/.well-known/lnurlp/vastgoed";
// Real production pins: fixture invoice signing is independent of receipt signing.
const provider =
  "beeb48407a6f087ea8f76dc384a5d88c67ced9bd9fb0cdba90930210df3d92e7";
const recipient =
  "6760b43f2d80eb2fd7bd94a2bd0bcc8bb67169fec8f119b841952015d49194ee";
const lnurl = nip19.encodeBytes("lnurl", new TextEncoder().encode(endpoint));
const digest = (raw: string) =>
  createHash("sha256").update(raw, "utf8").digest("hex");
const identifier = "production-nesebar-commercial";
const html =
  '<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"></head><body><main id="app" data-page="listing"></main><script type="module" src="/app.js"></script></body></html>';

for (const { hours, period, sats, mode } of (
  [
    { hours: 1, period: "1 hour", sats: "100" },
    { hours: 24, period: "1 day", sats: "2,400" },
    { hours: 168, period: "1 week", sats: "16,800" },
  ] as const
).flatMap((plan) =>
  (["strict h", "native empty d", "invalid present h"] as const)
    .filter((mode) => mode !== "invalid present h" || plan.hours === 1)
    .map((mode) => ({ ...plan, mode })),
)) {
  test(`Production checkout: ${mode} ${sats}-sat ${period} invoice`, async ({
    page,
    context,
  }) => {
    const listing = finalizeEvent(
      {
        kind: 30402,
        created_at: Math.floor(Date.now() / 1000) - 60,
        content: "Commercial property in Nesebar. Offline production fixture.",
        tags: [
          ["d", identifier],
          ["t", "real-estate"],
          ["title", "Commercial property in Nesebar"],
          ["summary", "Commercial premises for sale"],
          ["location", "Nesebar"],
          ["country", "BG"],
          ["price", "125000", "EUR"],
          ["transaction", "sale"],
          ["property_type", "commercial"],
        ],
      },
      new Uint8Array(32).fill(7),
    );
    const address = `30402:${listing.pubkey}:${identifier}`;
    const urls: string[] = [];
    const blocked: string[] = [];
    const writes: unknown[] = [];
    const reads: { url: string; filter: Filter }[] = [];
    const callbacks: {
      raw: string;
      pr: string;
      hours: number;
      at: number;
    }[] = [];
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      urls.push(url.href);
      if (url.pathname.includes("/src/")) {
        blocked.push(url.href);
        return route.abort();
      }
      if (url.origin === origin) {
        if (url.pathname === "/")
          return route.fulfill({ contentType: "text/html", body: html });
        return route.continue(); // Serve built JS/CSS unchanged, including lazy chunks.
      }
      if (url.origin + url.pathname !== endpoint) {
        blocked.push(url.href);
        return route.abort();
      }
      expect(route.request().method()).toBe("GET");
      if (!url.search)
        return route.fulfill({
          json: {
            tag: "payRequest",
            allowsNostr: true,
            nostrPubkey: provider,
            callback: endpoint,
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
      const at = Math.floor(Date.now() / 1000);
      expect(verifyEvent(request)).toBe(true);
      expect(request).toMatchObject({ kind: 9734, content: "" });
      expect(Math.abs(request.created_at - at)).toBeLessThanOrEqual(30);
      const marker = request.tags.filter(([key]) => key === "vastgoed-boost");
      expect(marker).toHaveLength(1);
      const selectedHours = Number(marker[0][2]);
      expect([1, 24, 168]).toContain(selectedHours);
      expect(selectedHours).toBe(hours);
      const amount = String(100000 * selectedHours);
      expect(request.tags).toEqual([
        ["p", recipient],
        ["a", address],
        ["e", listing.id],
        ["k", "30402"],
        ["amount", amount],
        ["lnurl", lnurl],
        ["relays", receiptRelay],
        ["vastgoed-boost", "v2", String(selectedHours)],
      ]);
      expect(url.searchParams.get("amount")).toBe(amount);
      expect(url.searchParams.get("lnurl")).toBe(lnurl);
      const pr = bolt11.sign(
        bolt11.encode({
          millisatoshis: amount,
          timestamp: at,
          tags: [
            {
              tagName: "payment_hash",
              data: digest(`nonpayable fixture:${raw}`),
            },
            mode === "native empty d"
              ? { tagName: "description", data: "" }
              : {
                  tagName: "purpose_commit_hash",
                  data: digest(mode === "strict h" ? raw : `wrong:${raw}`),
                },
            { tagName: "expire_time", data: 600 },
          ],
        }),
        "06".repeat(32),
      ).paymentRequest!;
      callbacks.push({ raw, pr, hours: selectedHours, at });
      return route.fulfill({ json: { pr } });
    });
    // Every socket is synthetic; never connectToServer or publish a browser EVENT.
    await page.routeWebSocket(/.*/, (socket) => {
      const url = socket.url().replace(/\/$/, "");
      socket.onMessage((raw) => {
        const [type, id, ...filters] = JSON.parse(String(raw));
        if (type === "EVENT") writes.push(id);
        expect(writes, "browser must not publish events").toEqual([]);
        if (type === "CLOSE") return;
        expect(type).toBe("REQ");
        for (const filter of filters as Filter[]) {
          reads.push({ url, filter });
          if (filter.kinds?.some((kind) => [30402, 5].includes(kind)))
            expect(url).toBe(ownRelay);
          if (url === receiptRelay) {
            expect(filter.kinds).toEqual([9735]);
            expect(filter.authors).toEqual([provider]);
            expect(filter["#p"]).toEqual([recipient]);
          }
          if (url === ownRelay && matchFilter(filter, listing))
            socket.send(JSON.stringify(["EVENT", id, listing]));
        }
        socket.send(JSON.stringify(["EOSE", id])); // Metadata and all paid receipt reads stay empty.
      });
    });
    const naddr = nip19.naddrEncode({
      kind: 30402,
      pubkey: listing.pubkey,
      identifier,
    });
    await page.goto(`/?address=${naddr}&lang=en`);
    const boost = page.locator(".listing-footer-actions .boost-button");
    await expect(boost).toBeVisible();
    await expect(boost).toBeEnabled();
    await expect(boost).toHaveText("Boost Listing");
    await expect(boost).toHaveAttribute("title", "Boost Listing");
    await expect(boost.locator("[data-boost-label]")).not.toHaveAttribute(
      "data-i18n",
    );
    await expect(boost.locator("svg")).toHaveAttribute("aria-hidden", "true");
    await expect(boost.locator("svg")).toHaveAttribute("focusable", "false");
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      const box = await boost.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    }
    await boost.locator("svg path").click();
    const dialog = page.getByRole("dialog", {
      name: "Boost listing",
      exact: true,
    });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveJSProperty("tagName", "DIALOG");
    const create = dialog.getByRole("button", {
      name: "Create invoice",
      exact: true,
    });
    const durations = dialog.getByRole("group", {
      name: "Boost duration",
      exact: true,
    });
    await expect(durations.getByRole("button")).toHaveCount(3);
    await expect(dialog.locator("input, select")).toHaveCount(0);
    await expect(durations.locator('[data-boost-hours="1"]')).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await durations.getByRole("button", { name: period, exact: true }).click();
    for (const [value, label] of [
      [1, "1 hour"],
      [24, "1 day"],
      [168, "1 week"],
    ] as const) {
      const button = durations.getByRole("button", {
        name: label,
        exact: true,
      });
      await expect(button).toHaveJSProperty("tagName", "BUTTON");
      await expect(button).toHaveAttribute("type", "button");
      await expect(button).toHaveAttribute("data-boost-hours", String(value));
      await expect(button).toHaveAttribute(
        "aria-pressed",
        String(value === hours),
      );
      await expect(button).toBeEnabled();
    }
    const invoice = dialog.getByLabel("Lightning invoice", { exact: true });
    const wallet = dialog.locator("[data-boost-invoice] a");
    const qr = dialog.locator("canvas");
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(create).toBeVisible();
      await expect(dialog.locator("[data-boost-price] strong")).toHaveText(
        sats,
      );
      await expect(dialog.locator(".boost-period")).toHaveText(period);
      await expect(dialog.locator("details[open]")).toHaveCount(0);
      expect(await dialog.innerText()).not.toMatch(
        /Recipient|Choose Get|No payment is made automatically|Shared advertising|No guaranteed/,
      );
      expect(
        await dialog.evaluate((node) => node.scrollWidth - node.clientWidth),
      ).toBeLessThanOrEqual(1);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth - innerWidth,
        ),
      ).toBeLessThanOrEqual(1);
    }
    expect(callbacks).toHaveLength(0);
    expect(urls.filter((url) => url.startsWith(endpoint))).toEqual([]);
    await expect(invoice).toBeHidden();
    if (mode === "invalid present h")
      await dialog.evaluate((node) => {
        new MutationObserver((changes) => {
          if (
            node.querySelector("[data-boost-invoice] a[href]") ||
            node.querySelector("canvas")?.checkVisibility() ||
            changes.some(
              (change) =>
                change.attributeName === "href" &&
                change.oldValue?.startsWith("lightning:"),
            )
          )
            (node as HTMLElement).dataset.paymentExposed = "true";
        }).observe(node, {
          subtree: true,
          attributes: true,
          attributeOldValue: true,
        });
      });
    await create.click();
    if (mode === "invalid present h") {
      await expect(dialog.getByRole("alert")).toHaveText(
        "This invoice could not be verified.",
      );
      await expect(dialog.getByRole("alert")).toHaveAttribute(
        "data-error-code",
        "invoice-invalid",
      );
      await expect(create).toBeEnabled();
      await page.waitForTimeout(6000); // Multiple render ticks must not automatically retry checkout.
      await expect(invoice).toBeHidden();
      await expect(invoice).toHaveValue("");
      await expect(qr).toBeHidden();
      await expect(wallet).toBeHidden();
      await expect(wallet).not.toHaveAttribute("href");
      await expect(dialog).not.toHaveAttribute("data-payment-exposed");
    } else {
      await expect(wallet).toBeVisible();
      await expect(qr).toBeVisible();
      await expect(qr).toHaveAttribute("width", "256");
      await expect(invoice).toBeHidden();
      await dialog.getByText("Invoice details", { exact: true }).click();
      await expect(invoice).toBeVisible();
      await expect(invoice).toHaveValue(callbacks[0].pr);
      await expect(wallet).toHaveAttribute(
        "href",
        `lightning:${callbacks[0].pr}`,
      );
      await dialog
        .getByRole("button", { name: "Copy invoice", exact: true })
        .click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        callbacks[0].pr,
      );
      const decoded = bolt11.decode(callbacks[0].pr);
      expect(callbacks[0].hours).toBe(hours);
      expect(decoded.millisatoshis).toBe(String(100000 * hours));
      expect(
        decoded.tags.find((tag) => tag.tagName === "expire_time")?.data,
      ).toBe(600);
      expect(decoded.timeExpireDate).toBe(callbacks[0].at + 600);
      expect(
        decoded.tags
          .filter((tag) => tag.tagName === "purpose_commit_hash")
          .map((tag) => tag.data),
      ).toEqual(mode === "strict h" ? [digest(callbacks[0].raw)] : []);
      if (mode === "native empty d")
        expect(
          decoded.tags.find((tag) => tag.tagName === "description")?.data,
        ).toBe("");
      await expect(dialog.locator("[data-boost-status]")).toHaveText(
        "Waiting for payment",
      );
      await expect(boost).not.toContainText("Boost active");
      for (const button of await durations.getByRole("button").all())
        await expect(button).toBeDisabled();
      await expect(
        durations.locator(`[data-boost-hours="${hours}"]`),
      ).toHaveAttribute("aria-pressed", "true");
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(boost).toHaveText("Resume boost payment");
      await expect(boost.locator("svg path")).toHaveCount(1);
      await boost.locator("svg path").click();
      await expect(invoice).toHaveValue(callbacks[0].pr);
      await expect(invoice).toBeHidden();
      await expect(wallet).toHaveAttribute(
        "href",
        `lightning:${callbacks[0].pr}`,
      );
      await expect(dialog.locator("[data-boost-price] strong")).toHaveText(
        sats,
      );
      await expect(dialog.locator(".boost-period")).toHaveText(period);
      await expect(
        durations.locator(`[data-boost-hours="${hours}"]`),
      ).toHaveAttribute("aria-pressed", "true");
      for (const button of await durations.getByRole("button").all())
        await expect(button).toBeDisabled();
    }
    expect(callbacks).toHaveLength(1);
    expect(urls.filter((url) => url.startsWith(endpoint))).toHaveLength(2);
    expect(
      reads.some(
        ({ url, filter }) =>
          url === ownRelay &&
          filter.authors?.includes(listing.pubkey) &&
          filter["#d"]?.includes(identifier) &&
          filter.kinds?.includes(30402),
      ),
    ).toBe(true);
    for (const limit of [100, 1])
      expect(
        reads.some(
          ({ url, filter }) => url === receiptRelay && filter.limit === limit,
        ),
      ).toBe(true);
    const scripts = await page
      .locator('script[type="module"]')
      .evaluateAll((nodes) =>
        nodes.map((node) => (node as HTMLScriptElement).src),
      );
    expect(scripts).toEqual([`${origin}/app.js`]);
    expect(urls).toContain(`${origin}/app.js`);
    expect(urls).toContain(`${origin}/app.css`);
    expect(urls.some((url) => /\/boost-payments[^/]*\.js$/.test(url))).toBe(
      true,
    );
    expect(urls.some((url) => new URL(url).pathname.includes("/src/"))).toBe(
      false,
    );
    expect(blocked).toEqual([]);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
}
