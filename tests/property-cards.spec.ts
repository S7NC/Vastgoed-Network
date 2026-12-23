import { expect, test, type Page } from "@playwright/test";
import { finalizeEvent, matchFilter, nip19, type Filter } from "nostr-tools";

const photos = "https://card-photos.example";
const longTitle =
  "Publisher's spacious courtyard residence with a garden, workshop and room for the whole family";
const customType = "Photos";
const fixtures = [
  {
    id: "sale",
    title: "For rent",
    type: "house",
    tags: [
      ["transaction", "sale"],
      ["bedrooms", "3"],
      ["bathrooms", "2"],
      ["area", "128"],
      ["image", `${photos}/first.svg`],
      ["image", ` ${photos}/first.svg `],
      ["image", `${photos}/second.svg`],
      ["image", "http://unsafe.example/photo.jpg"],
      ["image", "https://user:pass@unsafe.example/photo.jpg"],
      ["image", "javascript:alert(1)"],
    ],
  },
  {
    id: "rent",
    title: "Photos",
    type: "apartment",
    tags: [
      ["transaction", "rent"],
      ["bedrooms", "1"],
      ["image", `${photos}/rental.svg`],
    ],
  },
  { id: "missing", title: longTitle, type: customType, tags: [] },
  {
    id: "unknown",
    title: "Unclassified publisher offering",
    type: "a publisher-authored type with a very long unbroken value abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz",
    tags: [
      ["transaction", "exchange"],
      ["image", "http://unsafe.example/absent.jpg"],
    ],
  },
].map((fixture, index) => ({
  ...fixture,
  event: finalizeEvent(
    {
      kind: 30402,
      created_at: 1700000000 + index,
      content: "Offline publisher-supplied listing fixture.",
      tags: [
        ["d", `card-${fixture.id}`],
        ["t", "real-estate"],
        ["title", fixture.title],
        ["property_type", fixture.type],
        ["location", "Utrecht"],
        ["price", "425000", "EUR"],
        ...fixture.tags,
      ],
    },
    new Uint8Array(32).fill(17),
  ),
}));

const card = (page: Page, id: string) =>
  page.locator(`.property-card[data-listing-address$=":card-${id}"]`);

async function offline(page: Page) {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const requests: { url: string; method: string }[] = [];
  const messages: string[] = [];
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({ url: url.href, method: request.method() });
    if (request.method() !== "GET") return route.abort();
    if (url.origin === origin) return route.continue();
    if (url.origin === photos)
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="#dce1d8"/></svg>',
      });
    if (url.href === "https://tiles.openfreemap.org/styles/positron")
      return route.fulfill({
        json: { version: 8, sources: {}, layers: [] },
      });
    return route.abort();
  });
  // Intercept every socket, including Vite HMR; never connect to a real relay.
  await page.routeWebSocket(/^wss?:\/\//, (socket) => {
    socket.onMessage((raw) => {
      const message: unknown = JSON.parse(String(raw));
      if (!Array.isArray(message)) return;
      const [type, subscription, ...filters] = message;
      messages.push(type);
      if (type !== "REQ") return;
      for (const { event } of fixtures)
        if ((filters as Filter[]).some((filter) => matchFilter(filter, event)))
          socket.send(JSON.stringify(["EVENT", subscription, event]));
      socket.send(JSON.stringify(["EOSE", subscription]));
    });
  });
  return { requests, messages };
}

async function open(page: Page, presentation: "home" | "search" | "profile") {
  const network = await offline(page);
  const path =
    presentation === "profile"
      ? `/profile/?pubkey=${nip19.npubEncode(fixtures[0].event.pubkey)}`
      : presentation === "home"
        ? "/"
        : "/search/";
  await page.goto(`${path}${path.includes("?") ? "&" : "?"}lang=en`);
  await expect(page.locator(".property-card")).toHaveCount(fixtures.length);
  if (presentation !== "profile")
    await expect(page.locator("#listing-grid")).toHaveAttribute(
      "aria-busy",
      "false",
    );
  await page.waitForLoadState("networkidle");
  return network;
}

async function expectLayout(page: Page) {
  const measurements = await page
    .locator(".property-card")
    .evaluateAll((cards) =>
      cards.map((element) => {
        const box = element.getBoundingClientRect();
        const footer = element
          .querySelector(".property-footnote")!
          .getBoundingClientRect();
        const body = element.querySelector(".property-body")!;
        return {
          top: box.top,
          bottom: box.bottom,
          footerBottom: footer.bottom,
          inset: box.bottom - footer.bottom,
          expectedInset:
            parseFloat(getComputedStyle(body).paddingBottom) +
            parseFloat(getComputedStyle(element).borderBottomWidth),
          overflows: [
            element,
            body,
            ...element.querySelectorAll(
              "h3, .property-facts, .property-footnote",
            ),
          ].some((node) => node.scrollWidth > node.clientWidth + 1),
        };
      }),
    );
  for (const measurement of measurements) {
    expect(measurement.overflows).toBe(false);
    expect(measurement.inset).toBeCloseTo(measurement.expectedInset, 0);
    for (const peer of measurements.filter(
      (peer) => Math.abs(peer.top - measurement.top) < 1,
    ))
      expect(
        Math.abs(peer.footerBottom - measurement.footerBottom),
      ).toBeLessThan(1);
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
}

for (const presentation of ["home", "search", "profile"] as const) {
  for (const width of [320, 1440]) {
    test(`${presentation}: useful supplied metadata and aligned cards at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 1000 });
      const network = await open(page, presentation);
      const requestCount = network.messages.length;
      await expect(
        card(page, "sale").locator(".property-footnote-type"),
      ).toHaveText("house");
      await expect(
        card(page, "sale").locator(".property-footnote-transaction"),
      ).toHaveText("For sale");
      await expect(
        card(page, "rent").locator(".property-footnote-transaction"),
      ).toHaveText("For rent");
      await expect(
        card(page, "sale").locator("[data-photo-count]"),
      ).toHaveAttribute("data-photo-count", "2");
      await expect(
        card(page, "rent").locator("[data-photo-count]"),
      ).toHaveAttribute("data-photo-count", "1");
      await expect(card(page, "sale").locator(".property-facts li")).toHaveText(
        ["3 beds", "2 baths", "128 m²"],
      );
      for (const id of ["missing", "unknown"]) {
        await expect(
          card(page, id).locator(
            ".property-footnote-transaction, [data-photo-count], .property-facts",
          ),
        ).toHaveCount(0);
        await expect(card(page, id).locator(".image-placeholder")).toHaveText(
          "No photograph supplied",
        );
      }
      await expect(
        page
          .locator(".property-footnote")
          .filter({ hasText: "Published on Nostr" }),
      ).toHaveCount(0);
      await expect(
        page.locator(
          ".property-card button, .property-card [data-boost-address]",
        ),
      ).toHaveCount(0);
      for (const fixture of fixtures) {
        const element = card(page, fixture.id);
        await expect(element.locator("h3")).toHaveText(fixture.title);
        await expect(element.locator(".property-city")).toHaveText("Utrecht");
        await expect(element.locator(".price")).toContainText("425,000");
        const link = new URL(
          (await element.locator("h3 a").getAttribute("href")) ?? "",
          page.url(),
        );
        const decoded = nip19.decode(link.searchParams.get("address")!);
        expect(decoded.type).toBe("naddr");
        if (decoded.type === "naddr")
          expect(decoded.data.identifier).toBe(`card-${fixture.id}`);
      }
      await expectLayout(page);
      if (presentation !== "profile") {
        await page.locator('[data-listing-view="list"]').click();
        await expect(page.locator("#listing-grid")).toHaveAttribute(
          "data-presentation",
          "list",
        );
        expect(
          await card(page, "sale").evaluate(
            (element) => getComputedStyle(element).display,
          ),
        ).toBe("grid");
        const columns = await card(page, "sale").evaluate(
          (element) =>
            getComputedStyle(element).gridTemplateColumns.split(" ").length,
        );
        expect(columns).toBe(width === 320 ? 1 : 2);
        await expectLayout(page);
        await page.locator('[data-listing-view="grid"]').click();
        if (presentation === "search") {
          await page.locator("#view-map").click();
          await expect(page.locator(".search-layout")).toHaveAttribute(
            "data-view",
            "map",
          );
          await expect(page.locator("#search-area")).toBeEnabled();
          await expectLayout(page);
        }
      }
      for (const element of await page.locator(".property-card img").all())
        await element.scrollIntoViewIfNeeded();
      await expect
        .poll(
          () =>
            network.requests.filter(({ url }) => url.startsWith(photos)).length,
        )
        .toBe(2);
      expect(
        network.requests
          .filter(({ url }) => url.startsWith(photos))
          .map(({ url }) => url)
          .sort(),
      ).toEqual([`${photos}/first.svg`, `${photos}/rental.svg`]);
      expect(
        network.requests.some(({ url }) => url.includes("unsafe.example")),
      ).toBe(false);
      expect(network.requests.every(({ method }) => method === "GET")).toBe(
        true,
      );
      expect(
        network.messages.every((type) => ["REQ", "CLOSE"].includes(type)),
      ).toBe(true);
      expect(network.messages).toHaveLength(requestCount);
    });
  }

  test(`${presentation}: live NL/FR/DE photo labels without translating authored text`, async ({
    page,
  }) => {
    const network = await open(page, presentation);
    const requestCount = network.messages.length;
    if (presentation === "profile")
      await card(page, "sale").evaluate((element) =>
        Reflect.set(window, "originalPropertyCard", element),
      );
    for (const [language, sale, rent, label, type] of [
      ["nl", "Te koop", "Te huur", "Foto's", "huis"],
      ["fr", "À vendre", "À louer", "Photos", "maison"],
      ["de", "Zu verkaufen", "Zu vermieten", "Fotos", "Haus"],
      ["en", "For sale", "For rent", "Photos", "house"],
    ]) {
      await page
        .locator(".site-footer select[data-language-select]")
        .selectOption(language);
      await expect(
        card(page, "sale").locator(".property-footnote-transaction"),
      ).toHaveText(sale);
      await expect(
        card(page, "rent").locator(".property-footnote-transaction"),
      ).toHaveText(rent);
      await expect(
        card(page, "sale").locator(".property-footnote-type"),
      ).toHaveText(type);
      await expect(
        card(page, "missing").locator(
          ".property-footnote-type[data-user-content]",
        ),
      ).toHaveText(customType);
      for (const fixture of fixtures)
        await expect(card(page, fixture.id).locator("h3")).toHaveText(
          fixture.title,
        );
      const counter = card(page, "sale").locator("[data-photo-count]");
      await expect(counter.locator('[data-i18n="Photos"]')).toHaveText(label);
      await expect(counter).toMatchAriaSnapshot(`- text: ${label} 2`);
      await expect(counter).not.toHaveAttribute("aria-label");
      await expect(counter.locator("svg")).toHaveAttribute(
        "aria-hidden",
        "true",
      );
      expect(
        await counter
          .locator(".property-footnote-label")
          .evaluate((element) => {
            const style = getComputedStyle(element);
            return (
              style.display !== "none" &&
              style.visibility !== "hidden" &&
              style.clipPath === "inset(50%)"
            );
          }),
      ).toBe(true);
    }
    if (presentation === "profile")
      expect(
        await card(page, "sale").evaluate(
          (element) => element === Reflect.get(window, "originalPropertyCard"),
        ),
      ).toBe(true);
    expect(network.messages).toHaveLength(requestCount);
    expect(network.requests.every(({ method }) => method === "GET")).toBe(true);
    expect(
      network.messages.every((type) => ["REQ", "CLOSE"].includes(type)),
    ).toBe(true);
  });
}
