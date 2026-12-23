import { expect, test, type Page } from "@playwright/test";
import {
  finalizeEvent,
  matchFilter,
  nip19,
  verifyEvent,
  type Event,
  type Filter,
} from "nostr-tools";

const origin = "http://127.0.0.1:5173";
const imageOrigin = "https://property-images.example";
const styleURL = "https://tiles.openfreemap.org/styles/positron";
const architecture = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="520" viewBox="0 0 800 520"><rect width="800" height="520" fill="#dce6e4"/><path d="M0 390L800 350V520H0" fill="#8b9e88"/><path d="M140 380V190L420 90L660 200V380Z" fill="#eee7d6"/><path d="M120 200L420 70L680 200L660 220L420 110L140 220Z" fill="#455752"/><path d="M200 240H300V330H200ZM470 240H570V330H470Z" fill="#769b9c"/><path d="M350 250H420V380H350Z" fill="#596e60"/></svg>`;

async function mockPublicNetwork(
  page: Page,
  hold: boolean | ((filter: Filter) => boolean) = false,
) {
  // A fixed test-only key and dates keep signatures, ordering and screenshots stable.
  const secret = new Uint8Array(32).fill(7);
  const homes = [
    [
      "Canal townhouse",
      "Utrecht",
      "425000",
      "EUR",
      "",
      "52.09",
      "5.12",
      "NL",
      "3",
    ],
    [
      "Harbour apartment",
      "Rotterdam",
      "1800",
      "EUR",
      "month",
      "51.92",
      "4.48",
      "NL",
      "2",
    ],
    [
      "Dune cottage",
      "The Hague",
      "650",
      "EUR",
      "week",
      "52.07",
      "4.30",
      "NL",
      "1",
    ],
    [
      "Garden residence",
      "London",
      "550000",
      "GBP",
      "",
      "51.50",
      "-0.12",
      "GB",
      "4",
    ],
    ["Courtyard studio", "Delft", "1200", "EUR", "month", "", "", "NL", "1"],
  ];
  const fixtures: Event[] = homes.map(
    (
      [
        title,
        location,
        price,
        currency,
        frequency,
        latitude,
        longitude,
        country,
        bedrooms,
      ],
      index,
    ) =>
      finalizeEvent(
        {
          kind: 30402,
          created_at: 1700000000 + index * 86400,
          content:
            "Test-only signed real estate listing. Contact the publisher independently.",
          tags: [
            ["d", `public-test-${index}`],
            ["t", "real-estate"],
            ["title", title],
            ["location", location],
            ["country", country],
            ["price", price, currency, frequency],
            ["transaction", frequency ? "rent" : "sale"],
            ["property_type", "house"],
            ["bedrooms", bedrooms],
            ["image", `${imageOrigin}/${index}.svg`],
            ...(latitude
              ? [
                  ["latitude", latitude],
                  ["longitude", longitude],
                ]
              : []),
          ],
        },
        secret,
      ),
  );
  fixtures.forEach((event) => expect(verifyEvent(event)).toBe(true));
  const requests: Filter[] = [];
  const publications: unknown[] = [];
  const websocketMessages: string[] = [];
  const httpRequests: { url: string; body: string | null }[] = [];
  let styleRequests = 0;
  let deletionChecksFailed = false;
  const pending: (() => void)[] = [];

  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = request.url();
    httpRequests.push({ url, body: request.postData() });
    if (new URL(url).origin === origin) return route.continue();
    if (new URL(url).origin === imageOrigin) {
      return route.fulfill({
        contentType: "image/svg+xml",
        body: architecture,
      });
    }
    if (url === styleURL) {
      styleRequests++;
      return route.fulfill({
        json: {
          version: 8,
          sources: {},
          layers: [
            {
              id: "offline-background",
              type: "background",
              paint: { "background-color": "#e5ece6" },
            },
          ],
        },
      });
    }
    return route.abort();
  });
  await page.routeWebSocket(/^wss:\/\//, (socket) => {
    socket.onMessage((raw) => {
      websocketMessages.push(String(raw));
      const [type, subscription, ...filters] = JSON.parse(String(raw));
      if (type === "EVENT") {
        publications.push(subscription);
        return;
      }
      if (type !== "REQ") return;
      requests.push(...(filters as Filter[]));
      const respond = () => {
        if (
          deletionChecksFailed &&
          (filters as Filter[]).some((filter) => filter.kinds?.includes(5))
        ) {
          socket.send(
            JSON.stringify([
              "CLOSED",
              subscription,
              "error: deletion check failed",
            ]),
          );
          return;
        }
        const sent = new Set<string>();
        for (const filter of filters as Filter[]) {
          if (
            Object.values(filter).some(
              (value) => Array.isArray(value) && value.length > 10,
            )
          ) {
            socket.send(
              JSON.stringify([
                "CLOSED",
                subscription,
                "invalid: unsupported or oversized filter",
              ]),
            );
            return;
          }
          const matches = fixtures
            .filter((event) => matchFilter(filter, event))
            .sort(
              (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
            )
            .slice(0, Math.min(filter.limit ?? 50, 100));
          for (const event of matches) {
            if (sent.has(event.id)) continue;
            socket.send(JSON.stringify(["EVENT", subscription, event]));
            sent.add(event.id);
          }
        }
        socket.send(JSON.stringify(["EOSE", subscription]));
      };
      if (typeof hold === "function" ? (filters as Filter[]).some(hold) : hold)
        pending.push(respond);
      else respond();
    });
  });
  return {
    fixtures,
    secret,
    requests,
    publications,
    httpRequests,
    websocketMessages,
    get styleRequests() {
      return styleRequests;
    },
    failDeletionChecks() {
      deletionChecksFailed = true;
    },
    release() {
      hold = false;
      pending.splice(0).forEach((respond) => respond());
    },
  };
}

async function populated(page: Page) {
  await expect(page.locator("[data-loaded-count]")).toHaveText("5");
  await expect(page.locator("[data-match-count]")).toHaveText("5");
  await expect(page.locator("#listing-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.locator(".property-card")).toHaveCount(5);
  await expect(page.locator("#search-network-feedback")).toBeHidden();
}

async function screenshot(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(
      Array.from(
        document.querySelectorAll<HTMLImageElement>(
          ".property-card img, img.home-architecture",
        ),
      ).map((image) => {
        image.loading = "eager";
        return image.decode();
      }),
    );
  });
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    window.scrollTo({ top: 0, behavior: "instant" });
  });
  await page.screenshot({ path: test.info().outputPath(name), fullPage: true });
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
}

for (const [count, titles] of [
  [
    1,
    {
      en: "1 property, without borders",
      nl: "1 pand, zonder grenzen",
      fr: "1 bien, sans frontières",
      de: "1 Immobilie, ohne Grenzen",
    },
  ],
  [
    3,
    {
      en: "3 properties, without borders",
      nl: "3 panden, zonder grenzen",
      fr: "3 biens, sans frontières",
      de: "3 Immobilien, ohne Grenzen",
    },
  ],
] as const) {
  test(`Home combines ${count} loaded properties with a localized borderless headline`, async ({
    page,
  }) => {
    const network = await mockPublicNetwork(page);
    network.fixtures.splice(count);
    await page.goto("/?lang=nl");
    await expect(page.locator("[data-loaded-count]")).toHaveCount(1);
    await expect(page.locator(".home-intro-description")).toHaveCount(0);
    await expect(page.locator(".home-intro")).not.toContainText(
      "Een plek voor",
    );
    await expect(page.locator(".home-intro")).not.toContainText(
      "Vind je volgende plek, waar dan ook.",
    );
    for (const language of ["nl", "fr", "de", "en"] as const) {
      await page
        .locator(".site-footer [data-language-select]")
        .selectOption(language);
      await expect(page.locator("#home-title")).toHaveText(titles[language]);
      await expect(page.locator("#home-title")).toHaveAccessibleName(
        titles[language],
      );
    }
  });
}

test("Home collection title fills its available width in Dutch", async ({
  page,
}) => {
  await mockPublicNetwork(page);
  await page.goto("/?lang=nl");
  const title = page.locator("#home-collection-title");
  await expect(title).toHaveText("Een stapje dichter bij je volgende plek.");
  for (const width of [390, 1280, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const layout = await title.evaluate((node) => {
      const copy = node.parentElement!.getBoundingClientRect();
      const heading = node.getBoundingClientRect();
      const section = node
        .closest(".home-collection-heading")!
        .getBoundingClientRect();
      return {
        titleWidth: heading.width,
        copyWidth: copy.width,
        sectionWidth: section.width,
      };
    });
    expect(layout.titleWidth).toBeCloseTo(layout.copyWidth, 0);
    if (width > 700) expect(layout.titleWidth).toBeGreaterThan(600);
    else expect(layout.titleWidth).toBeCloseTo(layout.sectionWidth, 0);
    await noOverflow(page);
  }
});

for (const width of [320, 390, 768, 1280, 1920]) {
  test(`${width}px Home sections are edge-to-edge and footer links use columns`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await mockPublicNetwork(page);
    await page.goto("/?lang=en");
    await expect(page.locator("[data-loaded-count]")).toHaveText("5");
    const viewportWidth = await page.evaluate(
      () => document.documentElement.clientWidth,
    );
    for (const selector of [".home-intro", ".publish-editorial"]) {
      const box = await page.locator(selector).boundingBox();
      expect(box).not.toBeNull();
      expect(Math.abs(box!.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(box!.width - viewportWidth)).toBeLessThanOrEqual(1);
    }
    const hero = await page.locator(".home-intro").boundingBox();
    const header = await page.locator(".site-header").boundingBox();
    expect(
      Math.abs(hero!.y - (header!.y + header!.height)),
    ).toBeLessThanOrEqual(1);
    const professionalCta = page.locator(".home-professional-cta");
    await expect(
      page.locator(".home-intro + .home-professional-cta"),
    ).toBeVisible();
    await expect(page.locator("#home-boosts")).toBeHidden();
    await expect(professionalCta.getByRole("heading")).toHaveText(
      "Are you a real estate professional?",
    );
    const screenEstateLink = professionalCta.getByRole("link", {
      name: "Discover ScreenEstate",
    });
    await expect(screenEstateLink).toHaveAttribute(
      "href",
      "https://ScreenEstate.com",
    );
    await expect(screenEstateLink).toHaveAttribute("target", "_blank");
    const ctaBox = await professionalCta.boundingBox();
    const collectionBox = await page.locator("#home-listings").boundingBox();
    expect(ctaBox!.y).toBeGreaterThanOrEqual(hero!.y + hero!.height);
    expect(ctaBox!.y + ctaBox!.height).toBeLessThanOrEqual(collectionBox!.y);
    const results = await page.locator(".search-layout").boundingBox();
    expect(results!.x).toBeGreaterThanOrEqual(16);
    expect(results!.width).toBeLessThan(viewportWidth);
    const links = page.getByRole("navigation", { name: "Footer navigation" });
    await expect(links.locator(".footer-link-group h2")).toHaveText([
      "Explore",
      "Publishers",
      "Network",
    ]);
    await expect(links.getByRole("link")).toHaveCount(13);
    const columns = await links.evaluate(
      (node) => getComputedStyle(node).gridTemplateColumns.split(" ").length,
    );
    expect(columns).toBe(width <= 600 ? 2 : 3);
    const language = page.locator(".site-footer [data-language-select]");
    await expect(language).toHaveAccessibleName("Language");
    await expect(language.locator("option")).toHaveText([
      "English",
      "Nederlands",
      "Français",
      "Deutsch",
    ]);
    await expect(
      page.locator(".site-footer [data-language-button]"),
    ).toHaveCount(0);
    await expect(
      page.locator(".footer-preferences [data-currency-slot] select"),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Preferences", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".footer-statement-main")).toHaveText(
      "Property without borders.",
    );
    await expect(page.locator(".footer-statement-note")).toHaveText(
      "Connections without gatekeepers.",
    );
    await noOverflow(page);
    const viewport = page.viewportSize()!;
    const footer = page.locator(".site-footer");
    const footerHeight = (await footer.boundingBox())!.height;
    await page.setViewportSize({
      ...viewport,
      height: Math.max(viewport.height, Math.ceil(footerHeight) + 320),
    });
    await footer.screenshot({
      path: test.info().outputPath(`footer-${width}.png`),
    });
    await page.setViewportSize(viewport);
    if (width === 390 || width === 1280) {
      await page
        .locator(".property-card")
        .first()
        .screenshot({
          path: test.info().outputPath(`property-card-${width}.png`),
        });
      await screenshot(page, `full-width-home-${width}.png`);
    }
  });
}

for (const width of [1280, 390]) {
  test(`${width}px photographic homepage hero retains navigation, inventory, search and collection links without a latest-listings panel`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const network = await mockPublicNetwork(page);
    await page.goto("/");
    await populated(page);
    await expect(page.locator("section.home-intro")).toBeVisible();
    await expect(
      page.locator(".home-intro-copy #home-search-slot form#search-form"),
    ).toBeVisible();
    await expect(page.locator("#site-navigation .primary-nav a")).toHaveText([
      "Search",
      "Place listing",
      "How it works",
      "Advertising",
      "Library",
    ]);
    await expect(page.locator("#site-navigation [data-connect]")).toHaveText(
      "Sign In",
    );
    await expect(page.locator('#site-navigation a[href="/"]')).toHaveCount(0);
    const heading = page.getByRole("heading", { level: 1 });
    await expect(heading).toHaveCount(1);
    await expect(heading).toHaveAttribute("id", "home-title");
    await expect(heading).toHaveText("5 properties, without borders");
    await expect(heading).toHaveAccessibleName("5 properties, without borders");
    await expect(heading).toHaveAttribute(
      "aria-describedby",
      "home-inventory-note",
    );
    const inventoryNote = page.locator("#home-inventory-note");
    await expect(inventoryNote).toBeVisible();
    await expect(inventoryNote).toHaveText(
      "Active listings loaded from the network.",
    );
    await expect(heading).toHaveAccessibleDescription(
      "Active listings loaded from the network.",
    );
    await expect(page.locator("[data-loaded-count]")).toHaveCount(1);
    await expect(heading.locator("[data-loaded-count]")).toHaveText("5");
    await expect(heading.locator("[data-home-listing-label]")).toHaveCount(1);
    await expect(heading.locator("[data-home-listing-label]")).toHaveText(
      "properties,",
    );
    await expect(page.locator(".home-intro-copy > .eyebrow")).toHaveCount(0);
    await expect(page.locator(".home-intro")).not.toContainText(
      "Your next chapter starts here.",
    );
    expect(
      await heading.evaluate((node) =>
        parseFloat(getComputedStyle(node).fontSize),
      ),
    ).toBeGreaterThan(32);
    await expect(page.locator(".home-intro-description")).toHaveCount(0);
    await expect(heading.locator("em")).toHaveText("without borders");
    const photograph = page.locator("img.home-architecture");
    await expect(photograph).toBeVisible();
    await expect(photograph).toHaveAttribute(
      "src",
      /^\/assets\/images\/home-(residence|neighborhood|exterior)\.jpg$/,
    );
    const selectedImage = (await photograph.getAttribute("src"))!;
    await expect(photograph).toHaveAttribute("alt", "");
    await expect
      .poll(() =>
        photograph.evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect(
      page.locator(
        "#home-spotlight, .home-latest-heading, .home-spotlight-card",
      ),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: /^(Latest|Featured) listings$/ }),
    ).toHaveCount(0);
    await expect(page.locator(".home-intro .property-card")).toHaveCount(0);
    await page.getByLabel("Sort", { exact: true }).selectOption("oldest");
    await expect(page.locator(".property-card h3").first()).toHaveText(
      "Canal townhouse",
    );
    await page.getByRole("radio", { name: "For rent", exact: true }).check();
    await page.locator('input[name="location"]').fill("Delft");
    await populated(page);
    await expect(heading).toHaveAccessibleName("5 properties, without borders");
    await expect(photograph).toBeVisible();
    await expect(photograph).toHaveAttribute("src", selectedImage);
    await noOverflow(page);
    await expect(page.locator("#home-listings h2")).toHaveText(
      "A little closer to your next place.",
    );
    await expect(page.locator("#home-listings")).toContainText(
      "Recent listings from the network. Sale, rent, and listings awaiting classification.",
    );
    await expect(
      page.getByRole("link", { name: "Browse all properties", exact: true }),
    ).toHaveAttribute("href", "/search/");
    await page.locator('.home-explore-link[href="#home-listings"]').click();
    await expect(page).toHaveURL((url) => url.hash === "#home-listings");
    await expect(page.locator("#home-listings h2")).toBeInViewport();
    const card = page
      .locator(".property-card")
      .filter({ hasText: "Courtyard studio" });
    const link = card.locator("h3 a");
    const href = (await link.getAttribute("href"))!;
    const decoded = nip19.decode(
      new URL(href, origin).searchParams.get("address")!,
    );
    expect(decoded.type).toBe("naddr");
    if (decoded.type === "naddr") {
      const fixture = network.fixtures[4];
      expect(decoded.data).toMatchObject({
        kind: fixture.kind,
        pubkey: fixture.pubkey,
        identifier: fixture.tags.find(([name]) => name === "d")![1],
      });
    }
    await link.click();
    await expect(page).toHaveURL(new URL(href, origin).href);
    await expect(page.locator(".listing-heading h1")).toHaveText(
      "Courtyard studio",
    );
    await expect(page.locator(".listing-address")).toHaveText("Delft");
  });
}

test("homepage inventory starts at zero and animates to the loaded count without filtering the collection", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const network = await mockPublicNetwork(page, true);
  await page.goto("/");
  await expect(page.locator("#home-title")).toHaveText(
    "0 properties, without borders",
  );
  await expect(page.locator("#home-title [data-loaded-count]")).toHaveText("0");
  await expect(page.locator("#home-spotlight")).toHaveCount(0);
  await expect(page.locator(".home-architecture")).toBeVisible();
  const count = page.locator("#home-title [data-loaded-count]");
  await count.evaluate((node) => {
    const samples: { text: string | null; animations: number }[] = [];
    Reflect.set(window, "__homeCountSamples", samples);
    new MutationObserver(() => {
      samples.push({
        text: node.textContent,
        animations: node.getAnimations().length,
      });
    }).observe(node, { childList: true, characterData: true, subtree: true });
  });
  network.release();
  await populated(page);
  await expect(count).not.toHaveAttribute("data-count-animating", "true");
  const samples = await page.evaluate(
    () =>
      Reflect.get(window, "__homeCountSamples") as {
        text: string | null;
        animations: number;
      }[],
  );
  expect(samples.some(({ text }) => Number(text) > 0 && Number(text) < 5)).toBe(
    true,
  );
  expect(samples.some(({ animations }) => animations > 0)).toBe(true);
  await expect(page.locator("#home-title")).toHaveText(
    "5 properties, without borders",
  );
  await expect(page.locator(".home-architecture")).toBeVisible();
  await page.locator('input[name="location"]').fill("No matching town");
  await page.getByRole("radio", { name: "For rent", exact: true }).check();
  await populated(page);
  await expect(page.locator("#home-title")).toHaveText(
    "5 properties, without borders",
  );
});

test("reduced motion exposes one exact inventory heading without a count-up or pulse animation", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const network = await mockPublicNetwork(page, true);
  await page.goto("/?lang=en");
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveCount(1);
  await expect(heading).toHaveAttribute("id", "home-title");
  await expect(heading).toHaveAccessibleName("0 properties, without borders");
  await expect(page.locator("[data-loaded-count]")).toHaveCount(1);
  const count = heading.locator("[data-loaded-count]");
  await expect(count).toHaveText("0");
  await count.evaluate((node) => {
    const samples: { text: string | null; animations: number }[] = [];
    Reflect.set(window, "__homeCountSamples", samples);
    new MutationObserver(() => {
      samples.push({
        text: node.textContent,
        animations: node.getAnimations().length,
      });
    }).observe(node, { childList: true, characterData: true, subtree: true });
  });
  network.release();
  await populated(page);
  await expect(heading).toHaveText("5 properties, without borders");
  await expect(heading).toHaveAccessibleName("5 properties, without borders");
  expect(await count.evaluate((node) => node.getAnimations().length)).toBe(0);
  const samples = await page.evaluate(
    () =>
      Reflect.get(window, "__homeCountSamples") as {
        text: string | null;
        animations: number;
      }[],
  );
  expect(samples.length).toBeGreaterThan(0);
  expect(samples.some(({ text }) => text === "5")).toBe(true);
  expect(samples.every(({ text }) => text === "0" || text === "5")).toBe(true);
  expect(samples.every(({ animations }) => animations === 0)).toBe(true);
});

test("homepage inventory and collection suppress inactive and deleted listings", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  const timestamp = network.fixtures[4].created_at;
  for (let index = 0; index < network.fixtures.length; index++) {
    const fixture = network.fixtures[index];
    network.fixtures[index] = finalizeEvent(
      {
        kind: fixture.kind,
        created_at: timestamp,
        content: fixture.content,
        tags: [...fixture.tags, ...(index === 4 ? [["status", "sold"]] : [])],
      },
      network.secret,
    );
  }
  const removed = network.fixtures[3];
  network.fixtures.push(
    finalizeEvent(
      {
        kind: 5,
        created_at: timestamp + 1,
        content: "Remove test listing",
        tags: [
          ["e", removed.id],
          [
            "a",
            `${removed.kind}:${removed.pubkey}:${removed.tags.find(([name]) => name === "d")![1]}`,
          ],
        ],
      },
      network.secret,
    ),
  );
  const expected = network.fixtures
    .slice(0, 3)
    .map((fixture) => fixture.tags.find(([name]) => name === "title")![1]);
  await page.goto("/");
  await expect(page.locator("[data-loaded-count]")).toHaveText("3");
  await expect(page.locator("[data-match-count]")).toHaveText("3");
  const cards = page.locator("#listing-grid .property-card");
  await expect(cards).toHaveCount(3);
  expect(await cards.locator("h3").allTextContents()).toEqual(
    expect.arrayContaining(expected),
  );
  await expect(page.locator("#listing-grid")).not.toContainText(
    /Courtyard studio|Garden residence/,
  );
  await page.getByLabel("Sort", { exact: true }).selectOption("oldest");
  await expect(page.locator("[data-loaded-count]")).toHaveText("3");
  await expect(cards).toHaveCount(3);
  expect(await cards.locator("h3").allTextContents()).toEqual(
    expect.arrayContaining(expected),
  );
});

test("homepage basic filters leave all five showcase listings intact and submit to Search", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  await page.goto("/");
  await expect(page.locator("[data-loaded-count]")).toHaveText("5");
  const requests = network.requests.length;
  const sale = page.getByRole("radio", { name: "For sale", exact: true });
  const rent = page.getByRole("radio", { name: "For rent", exact: true });
  await expect(sale).toBeChecked();
  await expect(rent).not.toBeChecked();
  for (const radio of [sale, rent]) {
    await expect(radio).toHaveAttribute("name", "transaction");
  }
  const location = page.locator('input[name="location"]');
  await expect(location).toBeVisible();
  await expect(location).toHaveAccessibleName("Place or region");
  const propertyType = page.locator('select[name="propertyType"]');
  expect(
    await propertyType
      .locator("option")
      .evaluateAll((options) =>
        options.map((option) => (option as HTMLOptionElement).value).sort(),
      ),
  ).toEqual(["", "commercial", "industrial", "land", "residential"]);
  await expect(propertyType).toHaveValue("");
  await expect(
    page.locator(
      "#property-map, .map-panel, [data-search-view], #toggle-filters, #advanced-filters",
    ),
  ).toHaveCount(0);
  await expect(
    page.locator(
      '[name="country"], [name="currency"], [name="minPrice"], [name="maxPrice"], [name="bedrooms"], [name="frequency"]',
    ),
  ).toHaveCount(0);
  await expect(page.locator(".property-card h3")).toHaveText([
    "Courtyard studio",
    "Garden residence",
    "Dune cottage",
    "Harbour apartment",
    "Canal townhouse",
  ]);
  await rent.check();
  await location.fill("Rotterdam");
  await propertyType.selectOption("residential");
  await populated(page);
  expect(network.requests.length).toBe(requests);
  await page
    .locator('form:has(input[name="location"]) button[type="submit"]')
    .click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/search/" &&
      url.searchParams.get("location") === "Rotterdam" &&
      url.searchParams.get("transaction") === "rent" &&
      url.searchParams.get("propertyType") === "residential",
  );
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
  await page.goBack();
  await expect(page).toHaveURL(`${origin}/`);
  await populated(page);
  await page.goForward();
  await expect(location).toHaveValue("Rotterdam");
  await expect(page.locator('#search-form [name="transaction"]')).toHaveValue(
    "rent",
  );
  await expect(propertyType).toHaveValue("residential");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
  await expect(page.locator("[data-loaded-count]")).toHaveText("5");
  expect(network.styleRequests).toBe(0);
  expect(network.publications).toEqual([]);
});

test("homepage advanced search carries current unsubmitted filters and language", async ({
  page,
}) => {
  await mockPublicNetwork(page);
  await page.goto("/?lang=nl");
  await expect(page.locator("[data-loaded-count]")).toHaveText("5");
  await page.locator('input[name="transaction"][value="rent"]').check();
  await page.locator('input[name="location"]').fill("Rotterdam");
  await page.locator('select[name="propertyType"]').selectOption("residential");
  await page.locator("#advanced-search-link").click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/search/" &&
      url.searchParams.get("lang") === "nl" &&
      url.searchParams.get("transaction") === "rent" &&
      url.searchParams.get("propertyType") === "residential",
  );
  await expect(page.locator("html")).toHaveAttribute("lang", "nl");
  await expect(page.locator('#search-form [name="location"]')).toHaveValue(
    "Rotterdam",
  );
  await expect(page.locator('#search-form [name="transaction"]')).toHaveValue(
    "rent",
  );
  await expect(page.locator('#search-form [name="propertyType"]')).toHaveValue(
    "residential",
  );
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
  await expect(page.locator(".search-layout")).toHaveAttribute(
    "data-view",
    "list",
  );
  await expect(page.locator("#property-map")).toBeHidden();
  await expect(page.locator("#property-map canvas")).toHaveCount(0);
});

test("Home inventory and collection include historical ordinary listings and listings without photographs", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  const original = network.fixtures[0];
  const unclassified = finalizeEvent(
    {
      kind: 30402,
      created_at: original.created_at - 86400,
      content: "Historical ordinary listing from the network.",
      tags: [
        ["d", "historical-unclassified"],
        ["t", "real-estate"],
        ["title", "Historical unclassified property"],
        ["location", "Utrecht"],
        ["price", "240000", "EUR"],
        ["image", `${imageOrigin}/historical.svg`],
      ],
    },
    network.secret,
  );
  expect(verifyEvent(unclassified)).toBe(true);
  network.fixtures.push(unclassified);
  const newest = network.fixtures[4];
  network.fixtures[4] = finalizeEvent(
    {
      kind: newest.kind,
      created_at: newest.created_at,
      content: newest.content,
      tags: newest.tags.filter(([name]) => name !== "image"),
    },
    network.secret,
  );
  await page.goto(
    "/?transaction=sale&location=Nowhere&propertyType=industrial",
  );
  await expect(page.locator("[data-loaded-count]")).toHaveText("6");
  await expect(page.locator("[data-match-count]")).toHaveText("6");
  await expect(page.locator(".property-card")).toHaveCount(6);
  const card = page
    .locator(".property-card")
    .filter({ hasText: "Historical unclassified property" });
  await expect(card).toBeVisible();
  const newestCard = page.locator(".property-card").first();
  await expect(newestCard.locator("h3")).toHaveText("Courtyard studio");
  await expect(newestCard.locator(".property-image img")).toHaveCount(0);
  await expect(newestCard.locator(".image-placeholder")).toHaveText(
    "No photograph supplied",
  );
  await expect(page.locator(".home-architecture")).toBeVisible();
  const discovery = network.requests.filter(
    (filter) => filter.kinds?.includes(30402) && !filter.authors,
  );
  expect(discovery.length).toBeGreaterThan(0);
  for (const filter of discovery) expect(filter["#t"]).toContain("real-estate");
  await card.locator("h3 a").click();
  await expect(page.locator(".listing-heading h1")).toHaveText(
    "Historical unclassified property",
  );
  expect(network.publications).toEqual([]);
});

test("public detail renders the actual structured address as literal public content", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  const original = network.fixtures[0];
  const street = '<img src=x onerror="window.__addressXss=true"> Oudegracht';
  network.fixtures[0] = finalizeEvent(
    {
      kind: original.kind,
      created_at: original.created_at,
      content: original.content,
      tags: [
        ...original.tags,
        ...Object.entries({
          street,
          house_number: "12",
          unit: "A",
          postal_code: "3511 AA",
          municipality: "Utrecht",
        }).map(([key, value]) => ["vastgoed", key, value]),
      ],
    },
    network.secret,
  );
  await page.goto("/search/");
  await populated(page);
  await page
    .locator(".property-card")
    .filter({ hasText: "Canal townhouse" })
    .locator("h3 a")
    .click();
  await expect(page.locator("p.listing-public-address")).toHaveText(
    `${street} 12 A, 3511 AA Utrecht`,
  );
  await expect(page.locator(".listing-public-address img")).toHaveCount(0);
  expect(
    await page.evaluate(() => Reflect.get(window, "__addressXss")),
  ).toBeUndefined();
  await page.locator(".site-footer [data-language-select]").selectOption("fr");
  await expect(page.locator("p.listing-public-address")).toHaveText(
    `${street} 12 A, 3511 AA Utrecht`,
  );
});

test("publisher profile reads ordinary 30402 listings without discovery or classification tags", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  const original = network.fixtures[0];
  const ordinary = finalizeEvent(
    {
      kind: original.kind,
      created_at: original.created_at,
      content: original.content,
      tags: original.tags.filter(
        ([name]) => !["t", "transaction", "property_type"].includes(name),
      ),
    },
    network.secret,
  );
  expect(verifyEvent(ordinary)).toBe(true);
  network.fixtures.splice(0, network.fixtures.length, ordinary);
  await page.goto(`/profile/?pubkey=${nip19.npubEncode(ordinary.pubkey)}`);
  await expect(page.locator(".property-card h3")).toHaveText([
    "Canal townhouse",
  ]);
  const profileRequests = network.requests.filter((filter) =>
    filter.kinds?.includes(30402),
  );
  expect(profileRequests.length).toBeGreaterThan(0);
  for (const filter of profileRequests) {
    expect(filter.authors).toEqual([ordinary.pubkey]);
    expect(filter["#t"]).toBeUndefined();
  }
  expect(network.publications).toEqual([]);
});

test("homepage keeps its photographic hero and zero inventory for an empty network", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  network.fixtures.splice(0);
  await page.goto("/");
  await expect(page.locator("#listing-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.locator("[data-loaded-count]")).toHaveText("0");
  await expect(page.locator("#home-title")).toHaveText(
    "0 properties, without borders",
  );
  await expect(page.locator(".property-card")).toHaveCount(0);
  await expect(page.locator("#home-spotlight")).toHaveCount(0);
  await expect(page.locator(".home-spotlight-card")).toHaveCount(0);
  await expect(page.locator(".home-architecture")).toBeVisible();
});

// Keep the first five-column desktop width and mobile; 1280 uses the same layout.
for (const width of [1201, 390]) {
  test(`${width}px homepage grid/list presentation stays responsive without a map`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const network = await mockPublicNetwork(page);
    await page.goto("/");
    await expect(page.locator("[data-loaded-count]")).toHaveText("5");
    await populated(page);
    const grid = page.locator("#listing-grid");
    await expect(grid).toHaveAttribute("data-presentation", "grid");
    for (const view of ["list", "grid"]) {
      const button = page.locator(`[data-listing-view="${view}"]`);
      await expect(button).toHaveRole("button");
      await button.click();
      await expect(grid).toHaveAttribute("data-presentation", view);
      await expect(button).toHaveAttribute("aria-pressed", "true");
      await expect(
        page.locator(
          `[data-listing-view="${view === "list" ? "grid" : "list"}"]`,
        ),
      ).toHaveAttribute("aria-pressed", "false");
      const columns = await grid.evaluate(
        (node) => getComputedStyle(node).gridTemplateColumns.split(" ").length,
      );
      expect(columns).toBe(width >= 1201 && view === "grid" ? 5 : 1);
      if (width >= 1201 && view === "list") {
        const card = page.locator(".property-card").first();
        const image = (await card.locator(".property-image").boundingBox())!;
        const heading = (await card.locator("h3").boundingBox())!;
        expect(heading.x).toBeGreaterThanOrEqual(image.x + image.width - 1);
        expect(heading.y).toBeLessThan(image.y + image.height);
      }
      await noOverflow(page);
    }
    await expect(page.locator("#property-map")).toHaveCount(0);
    expect(network.styleRequests).toBe(0);
    await screenshot(page, `homepage-${width}.png`);
  });
}

test("Search retains exact legacy property filters alongside broad categories", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  await page.goto("/search/");
  await populated(page);
  const requests = network.requests.length;
  const propertyType = page.locator('#search-form [name="propertyType"]');
  const values = await propertyType
    .locator("option")
    .evaluateAll((options) =>
      options.map((option) => (option as HTMLOptionElement).value),
    );
  expect(values).toEqual(
    expect.arrayContaining([
      "",
      "land",
      "residential",
      "commercial",
      "industrial",
      "house",
      "apartment",
      "other",
    ]),
  );
  for (const type of ["house", "apartment", "other", "residential"]) {
    await propertyType.selectOption(type);
    await page
      .getByRole("button", { name: "Apply filters", exact: true })
      .click();
    await expect(page.locator(".property-card")).toHaveCount(
      type === "house" || type === "residential" ? 5 : 0,
    );
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === "/search/" &&
        url.searchParams.get("propertyType") === type,
    );
  }
  expect(network.requests.length).toBe(requests);
});

test("Search regression: disconnected relay reports incomplete results and Refresh recovers", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  let offline = true;
  await page.routeWebSocket(/^wss:\/\//, (socket) => {
    if (offline) {
      socket.close({ code: 1011, reason: "Test relay unavailable" });
      return;
    }
    socket.onMessage((raw) => {
      const [type, subscription, ...filters] = JSON.parse(String(raw));
      if (type !== "REQ") return;
      for (const event of network.fixtures)
        if ((filters as Filter[]).some((filter) => matchFilter(filter, event)))
          socket.send(JSON.stringify(["EVENT", subscription, event]));
      socket.send(JSON.stringify(["EOSE", subscription]));
    });
  });
  await page.goto("/search/");
  await expect(page.locator("#search-network-feedback")).toContainText(
    "Results may be incomplete",
  );
  await expect(page.locator("#load-more")).toBeEnabled();
  offline = false;
  await page
    .getByRole("button", { name: "Refresh latest", exact: true })
    .click();
  await populated(page);
  await expect(page.locator("#search-network-feedback")).toBeHidden();
});

test("Search regression: fresh listings render while the actual IndexedDB cache open is blocked", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  const blocker = await page.context().newPage();
  try {
    await blocker.route(`${origin}/__cache-blocker`, (route) =>
      route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><html></html>",
      }),
    );
    await blocker.goto(`${origin}/__cache-blocker`);
    await expect(blocker.locator("script, #app")).toHaveCount(0);
    expect(network.requests).toHaveLength(0);
    await blocker.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("keyval-store", 1);
        request.onupgradeneeded = () =>
          request.result.createObjectStore("keyval");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      Reflect.set(window, "__releaseCacheBlocker", () => db.close());
      Reflect.set(
        window,
        "__cacheUpgrade",
        new Promise<void>((resolve, reject) => {
          const request = indexedDB.open("keyval-store", 2);
          request.onblocked = () =>
            Reflect.set(window, "__cacheUpgradeBlocked", true);
          request.onsuccess = () => {
            request.result.close();
            resolve();
          };
          request.onerror = () => reject(request.error);
        }),
      );
    });
    await blocker.waitForFunction(() =>
      Reflect.get(window, "__cacheUpgradeBlocked"),
    );
    // Observe the real open request without replacing IndexedDB or its timing.
    await page.addInitScript(() => {
      const open = indexedDB.open.bind(indexedDB);
      indexedDB.open = (name, version) => {
        const request = open(name, version);
        if (name === "keyval-store")
          Reflect.set(window, "__cacheOpen", request);
        return request;
      };
    });
    await page.goto("/search/");
    await page.waitForFunction(() => Reflect.has(window, "__cacheOpen"));
    await expect(page.locator(".property-card")).toHaveCount(5);
    await expect(page.locator("[data-loaded-count]")).toHaveText("5");
    expect(
      network.requests.some(
        (filter) => filter.kinds?.includes(30402) && filter["#t"],
      ),
    ).toBe(true);
    await expect(page.locator("#listing-grid")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(
      await page.evaluate(() => Reflect.get(window, "__cacheOpen").readyState),
    ).toBe("pending");
    await blocker.evaluate(() =>
      Reflect.get(window, "__releaseCacheBlocker")(),
    );
    await blocker.evaluate(() => Reflect.get(window, "__cacheUpgrade"));
    await populated(page);
    expect(
      await page.evaluate(() => Reflect.get(window, "__cacheOpen").readyState),
    ).toBe("done");
  } finally {
    await blocker.close();
  }
});

for (const path of ["/", "/search/"]) {
  for (const stage of [
    "address refresh",
    "address deletion",
    "event deletion",
  ]) {
    test(`${path} progressively renders safe batches while ${stage} is pending and keeps filters interactive`, async ({
      page,
    }) => {
      let heldAuthor = "";
      const held = (filter: Filter) =>
        Boolean(
          filter.authors?.includes(heldAuthor) &&
          (stage === "address refresh"
            ? filter.kinds?.includes(30402) && filter["#d"]
            : filter.kinds?.includes(5) &&
              filter[stage === "address deletion" ? "#a" : "#e"]),
        );
      const network = await mockPublicNetwork(page, held);
      const otherSecret = new Uint8Array(32).fill(8);
      for (const index of [3, 4]) {
        const original = network.fixtures[index];
        network.fixtures[index] = finalizeEvent(
          {
            kind: original.kind,
            created_at: original.created_at,
            content: original.content,
            tags: original.tags,
          },
          otherSecret,
        );
      }
      heldAuthor = network.fixtures[3].pubkey;
      expect(heldAuthor).not.toBe(network.fixtures[0].pubkey);

      const suppressed = [
        "Withdrawn property",
        "Address-deleted property",
        "Event-deleted property",
      ];
      for (const [index, title] of suppressed.entries()) {
        const original = network.fixtures[index];
        const listing = finalizeEvent(
          {
            kind: original.kind,
            created_at: original.created_at + 1,
            content: original.content,
            tags: original.tags.map((tag) => {
              if (tag[0] === "d") return ["d", `progressive-inactive-${index}`];
              if (tag[0] === "title") return ["title", title];
              return tag;
            }),
          },
          network.secret,
        );
        network.fixtures.push(
          listing,
          finalizeEvent(
            {
              kind: index === 0 ? 30402 : 5,
              created_at: listing.created_at + 1,
              content: "Remove test listing",
              tags:
                index === 0
                  ? [
                      ...listing.tags.filter(([name]) => name !== "t"),
                      ["status", "withdrawn"],
                    ]
                  : index === 1
                    ? [
                        [
                          "a",
                          `30402:${listing.pubkey}:progressive-inactive-${index}`,
                        ],
                      ]
                    : [["e", listing.id]],
            },
            network.secret,
          ),
        );
      }
      network.fixtures.forEach((event) =>
        expect(verifyEvent(event)).toBe(true),
      );

      // Record inserted headings, including cards removed before the next assertion.
      await page.addInitScript(() => {
        const titles: string[] = [];
        Reflect.set(window, "__progressiveListingTitles", titles);
        new MutationObserver((records) => {
          for (const record of records) {
            for (const node of record.addedNodes) {
              if (!(node instanceof Element)) continue;
              if (node.matches(".property-card h3"))
                titles.push(node.textContent!.trim());
              for (const heading of node.querySelectorAll(".property-card h3"))
                titles.push(heading.textContent!.trim());
            }
          }
        }).observe(document, { childList: true, subtree: true });
      });
      await page.goto(`${path}?lang=en`);
      await expect.poll(() => network.requests.some(held)).toBe(true);
      const grid = page.locator("#listing-grid");
      const headings = grid.locator(".property-card h3");
      await expect(headings).toHaveText([
        "Dune cottage",
        "Harbour apartment",
        "Canal townhouse",
      ]);
      await expect(page.locator("[data-loaded-count]")).toHaveText("3");
      await expect(grid).toHaveAttribute("aria-busy", "true");
      for (const title of [
        "Garden residence",
        "Courtyard studio",
        ...suppressed,
      ])
        await expect(
          grid.locator(".property-card").filter({ hasText: title }),
        ).toHaveCount(0);

      await page.getByLabel("Sort", { exact: true }).selectOption("oldest");
      const ready = ["Canal townhouse", "Harbour apartment", "Dune cottage"];
      await expect(headings).toHaveText(ready);
      const location = page.locator('#search-form [name="location"]');
      await expect(location).toBeEnabled();
      await location.fill("Utrecht");
      if (path === "/search/") {
        await page
          .getByRole("button", { name: "Apply filters", exact: true })
          .click();
        await expect(headings).toHaveText(["Canal townhouse"]);
        await expect(page.locator("[data-match-count]")).toHaveText("1");
        await expect(page.locator("[data-loaded-count]")).toHaveText("3");
        await location.fill("");
        await page
          .getByRole("button", { name: "Apply filters", exact: true })
          .click();
      }
      await expect(headings).toHaveText(ready);
      await location.fill("Rotterdam");
      await expect(grid).toHaveAttribute("aria-busy", "true");

      network.release();
      await populated(page);
      await expect(headings).toHaveText([
        ...ready,
        "Garden residence",
        "Courtyard studio",
      ]);
      await expect(location).toHaveValue("Rotterdam");
      const rendered = await page.evaluate(
        () => Reflect.get(window, "__progressiveListingTitles") as string[],
      );
      for (const title of suppressed) expect(rendered).not.toContain(title);
      expect(network.publications).toEqual([]);
    });
  }
}

test("Search regression: draft filters survive sort, currency events and network completion until applied", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page, true);
  await page.goto("/search/?transaction=rent");
  const location = page.locator('#search-form [name="location"]');
  const transaction = page.locator('#search-form [name="transaction"]');
  await location.fill("Utrecht");
  await transaction.selectOption("sale");
  await page.getByLabel("Sort", { exact: true }).selectOption("oldest");
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("vastgoed:currencychange")),
  );
  network.release();
  await expect(page.locator("#listing-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  const committed = ["Harbour apartment", "Dune cottage", "Courtyard studio"];
  await expect(page.locator(".property-card h3")).toHaveText(committed);
  await expect(page.locator("[data-match-count]")).toHaveText("3");
  await expect(location).toHaveValue("Utrecht");
  await expect(transaction).toHaveValue("sale");
  const requests = network.requests.length;
  await page.getByLabel("Sort", { exact: true }).selectOption("newest");
  await expect(page.locator(".property-card h3")).toHaveText(
    [...committed].reverse(),
  );
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent("vastgoed:currencychange")),
  );
  await expect(page.locator(".property-card h3")).toHaveText(
    [...committed].reverse(),
  );
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("transaction") === "rent" &&
      !url.searchParams.has("location"),
  );
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator(".property-card h3")).toHaveText([
    "Canal townhouse",
  ]);
  await expect(page).toHaveURL(
    (url) =>
      url.searchParams.get("transaction") === "sale" &&
      url.searchParams.get("location") === "Utrecht",
  );
  expect(network.requests.length).toBe(requests);
});

test("Search regression: exact villa and warehouse deep links survive apply, reload and history", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  for (const [index, type] of ["villa", "warehouse"].entries()) {
    const original = network.fixtures[index];
    network.fixtures[index] = finalizeEvent(
      {
        kind: original.kind,
        created_at: original.created_at,
        content: original.content,
        tags: original.tags.map((tag) =>
          tag[0] === "property_type" ? ["property_type", type] : tag,
        ),
      },
      network.secret,
    );
  }
  await page.goto("/search/?propertyType=villa");
  const type = page.locator('#search-form [name="propertyType"]');
  await expect(type).toHaveValue("villa");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Canal townhouse",
  ]);
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page).toHaveURL(
    (url) => url.searchParams.get("propertyType") === "villa",
  );
  await page.reload();
  await expect(type).toHaveValue("villa");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Canal townhouse",
  ]);
  // Navigate to another exact deep link, rather than adding an option in the test.
  await page.goto("/search/?propertyType=warehouse");
  await expect(type).toHaveValue("warehouse");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await page.reload();
  await expect(type).toHaveValue("warehouse");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
  await type.selectOption("residential");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator(".property-card")).toHaveCount(4);
  await page.goBack();
  await expect(type).toHaveValue("warehouse");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
  await page.goForward();
  await expect(type).toHaveValue("residential");
  await expect(page.locator(".property-card")).toHaveCount(4);
  await page.goBack();
  await expect(type).toHaveValue("warehouse");
  await page.goBack();
  await expect(type).toHaveValue("warehouse");
  await page.goBack();
  await expect(type).toHaveValue("villa");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Canal townhouse",
  ]);
  await page.goForward();
  await expect(type).toHaveValue("warehouse");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
});

for (const action of ["refresh", "reload"]) {
  test(`Search regression: cached active address is replaced by untagged withdrawal on ${action}`, async ({
    page,
  }) => {
    const network = await mockPublicNetwork(page);
    await page.goto("/search/");
    await populated(page);
    const original = network.fixtures[0];
    const withdrawn = finalizeEvent(
      {
        kind: original.kind,
        created_at: original.created_at + 1,
        content: original.content,
        tags: [
          ...original.tags.filter(([name]) => name !== "t"),
          ["status", "withdrawn"],
        ],
      },
      network.secret,
    );
    // The relay no longer returns the old tagged version at all.
    network.fixtures[0] = withdrawn;
    const requests = network.requests.length;
    if (action === "refresh") await page.locator("#refresh").click();
    else await page.reload();
    await expect(page.locator("[data-loaded-count]")).toHaveText("4");
    await expect(page.locator("#listing-grid")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    await expect(page.locator(".property-card h3")).toHaveText([
      "Courtyard studio",
      "Garden residence",
      "Dune cottage",
      "Harbour apartment",
    ]);
    expect(
      network.requests
        .slice(requests)
        .some(
          (filter) =>
            filter.kinds?.includes(30402) &&
            filter.authors?.includes(original.pubkey) &&
            filter["#d"]?.includes("public-test-0") &&
            !filter["#t"],
        ),
    ).toBe(true);
    await page.reload();
    await expect(page.locator("[data-loaded-count]")).toHaveText("4");
    await expect(
      page.locator(".property-card").filter({ hasText: "Canal townhouse" }),
    ).toHaveCount(0);
  });
}

test("Search regression: deletion-query failure preserves a fetched withdrawal but excludes unchecked new listings", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  await page.goto("/search/");
  await populated(page);
  const original = network.fixtures[0];
  const withdrawn = finalizeEvent(
    {
      kind: original.kind,
      created_at: original.created_at + 1,
      content: original.content,
      tags: [
        ...original.tags.filter(([name]) => name !== "t"),
        ["status", "withdrawn"],
      ],
    },
    network.secret,
  );
  const unchecked = finalizeEvent(
    {
      kind: original.kind,
      created_at: network.fixtures[4].created_at + 1,
      content: original.content,
      tags: original.tags.map((tag) => {
        if (tag[0] === "d") return ["d", "unchecked-new-listing"];
        if (tag[0] === "title") return ["title", "Unchecked new property"];
        return tag;
      }),
    },
    network.secret,
  );
  expect(verifyEvent(withdrawn)).toBe(true);
  expect(verifyEvent(unchecked)).toBe(true);
  network.fixtures[0] = withdrawn;
  network.fixtures.push(unchecked);
  network.failDeletionChecks();
  await page.locator("#refresh").click();
  for (const reload of [false, true]) {
    if (reload) {
      // No relay copy can repair a withdrawal missing from persisted state.
      network.fixtures.splice(0);
      await page.reload();
    }
    await expect(page.locator("#listing-grid")).toHaveAttribute(
      "aria-busy",
      "false",
    );
    await expect(page.locator("[data-loaded-count]")).toHaveText("4");
    await expect(page.locator(".property-card h3")).toHaveText([
      "Courtyard studio",
      "Garden residence",
      "Dune cottage",
      "Harbour apartment",
    ]);
    for (const title of ["Canal townhouse", "Unchecked new property"])
      await expect(
        page.locator(".property-card").filter({ hasText: title }),
      ).toHaveCount(0);
    await expect(page.locator("#search-network-feedback")).toBeVisible();
    await expect(page.locator("#search-network-feedback")).toContainText(
      "Results may be incomplete",
    );
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          const storageModule = "/src/storage.ts";
          const { readLocal } = await import(storageModule);
          const cached: Event[] = await readLocal("events", []);
          return cached.some((event) => event.id === id);
        }, withdrawn.id),
      )
      .toBe(true);
  }
});

test("Search regression: untagged own-relay listings read on a profile do not leak into search", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  const original = network.fixtures[0];
  network.fixtures[0] = finalizeEvent(
    {
      kind: original.kind,
      created_at: original.created_at,
      content: original.content,
      tags: original.tags.filter(([name]) => name !== "t"),
    },
    network.secret,
  );
  await page.goto(`/profile/?pubkey=${nip19.npubEncode(original.pubkey)}`);
  await expect(page.locator(".property-card")).toHaveCount(5);
  await expect(
    page.locator(".property-card").filter({ hasText: "Canal townhouse" }),
  ).toBeVisible();
  // Public profile reads are not persisted, so retain these own-relay events
  // explicitly to exercise search with an already-known untagged listing.
  await page.evaluate(async (events) => {
    const storageModule = "/src/storage.ts";
    const { writeLocal } = await import(storageModule);
    await writeLocal("events", events);
  }, network.fixtures);
  const requests = network.requests.length;
  await page.locator('#site-navigation a[href="/search/"]').click();
  await expect(page.locator("#listing-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.locator("[data-loaded-count]")).toHaveText("4");
  await expect(page.locator(".property-card")).toHaveCount(4);
  await expect(
    page.locator(".property-card").filter({ hasText: "Canal townhouse" }),
  ).toHaveCount(0);
  expect(
    network.requests
      .slice(requests)
      .some(
        (filter) =>
          filter.authors?.includes(original.pubkey) &&
          filter["#d"]?.includes("public-test-0"),
      ),
  ).toBe(true);
  await page.locator("#refresh").click();
  await expect(page.locator("#refresh")).toBeEnabled();
  await expect(page.locator("[data-loaded-count]")).toHaveText("4");
});

test("Search regression: targeted address and event-ID deletions suppress listings beyond 100 publishers", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  const original = network.fixtures[0];
  const publishers = Array.from({ length: 101 }, (_, index) => {
    const secret = new Uint8Array(32);
    secret[31] = index + 1;
    const listing = finalizeEvent(
      {
        kind: 30402,
        created_at: original.created_at + index,
        content: original.content,
        tags: original.tags.map((tag) =>
          tag[0] === "d" ? ["d", `publisher-${index}`] : tag,
        ),
      },
      secret,
    );
    const address = `30402:${listing.pubkey}:publisher-${index}`;
    const deletion = finalizeEvent(
      {
        kind: 5,
        created_at: listing.created_at + 1,
        content: "Remove test listing",
        tags: [[index % 2 ? "e" : "a", index % 2 ? listing.id : address]],
      },
      secret,
    );
    return { listing, deletion, address };
  });
  network.fixtures.splice(
    0,
    network.fixtures.length,
    ...publishers.flatMap(({ listing, deletion }) => [listing, deletion]),
  );
  await page.goto("/search/");
  await expect(page.locator("#listing-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await page.locator("#load-more").click();
  await expect(page.locator("#listing-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.locator("[data-loaded-count]")).toHaveText("0");
  await expect(page.locator("[data-match-count]")).toHaveText("0");
  await expect(page.locator(".property-card")).toHaveCount(0);
  const deletions = network.requests.filter((filter) =>
    filter.kinds?.includes(5),
  );
  expect(deletions.length).toBeGreaterThanOrEqual(4);
  for (const filter of deletions) {
    expect(filter.authors!.length).toBeLessThanOrEqual(10);
    expect(Boolean(filter["#a"]) !== Boolean(filter["#e"])).toBe(true);
    expect((filter["#a"] ?? filter["#e"])!.length).toBeLessThanOrEqual(10);
  }
  for (const { listing, address } of publishers) {
    expect(
      deletions.some(
        (filter) =>
          filter.authors?.includes(listing.pubkey) &&
          filter["#a"]?.includes(address),
      ),
    ).toBe(true);
    expect(
      deletions.some(
        (filter) =>
          filter.authors?.includes(listing.pubkey) &&
          filter["#e"]?.includes(listing.id),
      ),
    ).toBe(true);
  }
  expect(network.publications).toEqual([]);
});

test("desktop opens filters without map requests and opts into real map pins", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const network = await mockPublicNetwork(page, true);
  await page.goto("/search/");
  await expect(page.locator(".search-hero")).toHaveCount(0);
  await expect(page.locator("[data-loaded-count]")).toHaveText("0");
  await expect(page.locator("[data-match-count]")).toHaveText("0");
  await expect(page.locator("[data-mapped-count]")).toHaveText("0");
  await expect(page.locator("#search-form")).toBeVisible();
  await expect(page.locator("#search-form")).toBeInViewport();
  await expect(page.locator("#property-map")).toBeHidden();
  await expect(page.locator("#toggle-filters")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(page.locator("#toggle-filters")).toHaveAccessibleName(
    "Hide filters",
  );
  await expect(page.locator("#advanced-filters")).toBeVisible();
  await page.locator("#toggle-filters").click();
  await expect(page.locator("#advanced-filters")).toBeHidden();
  await expect(page.locator("#toggle-filters")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(page.locator("#toggle-filters")).toHaveAccessibleName(
    "Show filters",
  );
  await page.locator("#toggle-filters").click();
  network.release();
  await populated(page);
  await expect(page.locator("#result-count")).toHaveText(
    "5 matching properties / 5 active properties loaded",
  );
  await expect(page.locator("[data-mapped-count]")).toHaveText("4");
  await expect(page.locator("#property-map canvas")).toHaveCount(0);
  expect(network.styleRequests).toBe(0);
  expect(
    network.httpRequests.filter(({ url }) =>
      /tiles\.openfreemap\.org|maplibre.*worker|\/src\/map\.ts/.test(url),
    ),
  ).toEqual([]);
  await expect(page.locator("[data-search-view]")).toHaveCount(2);
  await expect(page.locator('[data-search-view="split"]')).toHaveCount(0);
  await expect(page.locator(".search-layout")).toHaveAttribute(
    "data-view",
    "list",
  );
  await page
    .getByRole("button", { name: "Define search area on map", exact: true })
    .click();
  await expect(
    page.locator("#property-map canvas.maplibregl-canvas"),
  ).toBeVisible();
  await expect(page.locator(".property-price-pin")).toHaveCount(4);
  await expect(
    page.locator(".property-price-pin").filter({ hasText: "1,200" }),
  ).toHaveCount(0);
  await expect.poll(() => network.styleRequests).toBe(1);
  await expect(page.locator("#map-feedback")).toBeHidden();
  await expect(page.locator(".search-layout")).toHaveAttribute(
    "data-view",
    "map",
  );
  for (const [view, label] of [
    ["list", "Filters"],
    ["map", "Define search area on map"],
  ]) {
    await expect(
      page.locator(`[data-search-view="${view}"]`),
    ).toHaveAccessibleName(label);
    await page.locator(`[data-search-view="${view}"]`).click();
    await expect(page.locator(".search-layout")).toHaveAttribute(
      "data-view",
      view,
    );
    await expect(page.locator(`[data-search-view="${view}"]`)).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  }
  await noOverflow(page);
  await screenshot(page, "public-desktop.png");
  expect(network.publications).toEqual([]);
});

async function mockAdvancedSearchNetwork(page: Page) {
  const network = await mockPublicNetwork(page);
  for (const [index, original] of network.fixtures.entries()) {
    network.fixtures[index] = finalizeEvent(
      {
        kind: original.kind,
        created_at: original.created_at,
        content: original.content,
        tags: original.tags.map((tag) => {
          if (tag[0] === "transaction")
            return ["type", tag[1] === "sale" ? "sell" : "rent_out"];
          if (tag[0] === "property_type")
            return ["property", index === 2 ? "commercial" : "apartment"];
          if (tag[0] === "latitude") return ["lat", tag[1]];
          if (tag[0] === "longitude") return ["lon", tag[1]];
          return tag;
        }),
      },
      network.secret,
    );
  }
  return network;
}

test("Advanced search regression: live type and property tags support Buy, rent and exact property filters", async ({
  page,
}) => {
  const network = await mockAdvancedSearchNetwork(page);
  await page.goto("/search/?transaction=sale&propertyType=apartment");
  const transaction = page.locator('#search-form [name="transaction"]');
  const property = page.locator('#search-form [name="propertyType"]');
  await expect(transaction).toHaveValue("sale");
  await expect(transaction.locator('option[value="sale"]')).toHaveText("Buy");
  await expect(property).toHaveValue("apartment");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Garden residence",
    "Canal townhouse",
  ]);
  await expect(page.locator("[data-loaded-count]")).toHaveText("5");
  await expect(page.locator("[data-mapped-count]")).toHaveText("2");
  const requests = network.requests.length;
  await transaction.selectOption("rent");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator(".property-card h3")).toHaveText([
    "Courtyard studio",
    "Harbour apartment",
  ]);
  await expect(page.locator("#search-data-feedback")).toBeHidden();
  await property.selectOption("commercial");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator(".property-card h3")).toHaveText(["Dune cottage"]);
  await transaction.selectOption("sale");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator(".property-card")).toHaveCount(0);
  expect(network.requests.length).toBe(requests);
});

test("Advanced search regression: combined EUR price boundaries survive deep links, reload and Back", async ({
  page,
}) => {
  await mockAdvancedSearchNetwork(page);
  await page.goto(
    "/search/?transaction=rent&propertyType=apartment&currency=EUR&minPrice=1200&maxPrice=1800&frequency=month",
  );
  const min = page.getByLabel("Minimum price", { exact: true });
  const max = page.getByLabel("Maximum price", { exact: true });
  const period = page.getByRole("combobox", { name: "Price period" });
  await expect(min).toHaveValue("1200");
  await expect(max).toHaveValue("1800");
  await expect(period).toHaveValue("month");
  await expect(page.getByLabel("Currency", { exact: true })).toHaveValue("EUR");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Courtyard studio",
    "Harbour apartment",
  ]);
  await min.fill("1800");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
  await page.reload();
  await expect(min).toHaveValue("1800");
  await expect(max).toHaveValue("1800");
  await expect(period).toHaveValue("month");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
  await min.fill("1801");
  await max.fill("2000");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator(".property-card")).toHaveCount(0);
  await page.goBack();
  await expect(min).toHaveValue("1800");
  await expect(max).toHaveValue("1800");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
  await page.goto(
    "/search/?transaction=sale&propertyType=apartment&currency=EUR&minPrice=425000&maxPrice=425000&frequency=once",
  );
  await expect(period).toHaveValue("once");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Canal townhouse",
  ]);
  await max.fill("424999");
  await min.fill("0");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator(".property-card")).toHaveCount(0);
});

test("Advanced search regression: inverted ranges and missing rental period show validation instead of matches", async ({
  page,
}) => {
  await mockAdvancedSearchNetwork(page);
  await page.goto("/search/?transaction=rent&propertyType=apartment");
  const titles = page.locator(".property-card h3");
  const expected = ["Courtyard studio", "Harbour apartment"];
  await expect(titles).toHaveText(expected);
  await page.getByLabel("Currency", { exact: true }).fill("EUR");
  await page.getByLabel("Minimum price", { exact: true }).fill("2000");
  await page.getByLabel("Maximum price", { exact: true }).fill("1000");
  await page
    .getByRole("combobox", { name: "Price period" })
    .selectOption("month");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator("#search-validation")).toContainText(
    "Minimum price must not be higher than maximum price.",
  );
  await expect(titles).toHaveCount(0);
  await page.getByLabel("Minimum price", { exact: true }).fill("1000");
  await page.getByLabel("Maximum price", { exact: true }).fill("2000");
  await page.getByRole("combobox", { name: "Price period" }).selectOption("");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator("#search-validation")).toContainText(
    "Choose a price period",
  );
  await expect(titles).toHaveCount(0);
});

test("Advanced search regression: rooms and country hashtags do not fill missing bedrooms or country", async ({
  page,
}) => {
  const network = await mockAdvancedSearchNetwork(page);
  const original = network.fixtures[1];
  network.fixtures[1] = finalizeEvent(
    {
      kind: original.kind,
      created_at: original.created_at,
      content: original.content,
      tags: [
        ...original.tags.filter(
          ([name]) => !["bedrooms", "country"].includes(name),
        ),
        ["rooms", "5"],
        ["t", "bulgaria"],
      ],
    },
    network.secret,
  );
  await page.goto("/search/?transaction=rent&propertyType=apartment");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Courtyard studio",
    "Harbour apartment",
  ]);
  await page.getByLabel("Minimum bedrooms", { exact: true }).fill("1");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator(".property-card h3")).toHaveText([
    "Courtyard studio",
  ]);
  await expect(page.locator("#search-data-feedback")).toContainText(
    "Total rooms are not treated as bedrooms",
  );
  await page.getByLabel("Minimum bedrooms", { exact: true }).fill("");
  await page
    .getByRole("combobox", { name: "Country", exact: true })
    .selectOption("BG");
  await page
    .getByRole("button", { name: "Apply filters", exact: true })
    .click();
  await expect(page.locator(".property-card")).toHaveCount(0);
  await expect(page.locator("[data-loaded-count]")).toHaveText("5");
  await expect(page.locator("#search-data-feedback")).toContainText(
    "without a published country code",
  );
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.locator("#search-data-feedback")).toBeHidden();
});

test("advanced currency, price, period and country filters stay local and reset", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  await page.goto("/search/");
  await populated(page);
  const requestCount = network.requests.length;
  await expect(page.locator("#toggle-filters")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  for (const label of [
    "Currency",
    "Minimum price",
    "Maximum price",
    "Minimum bedrooms",
  ])
    await expect(page.getByLabel(label, { exact: true })).toBeVisible();
  await expect(
    page.getByRole("combobox", { name: "Price period" }),
  ).toBeVisible();
  await page.getByLabel("Minimum price", { exact: true }).fill("1000");
  await page.getByLabel("Maximum price", { exact: true }).fill("2000");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.locator("#search-validation")).toContainText(
    "Choose a currency",
  );
  await page.getByLabel("Currency", { exact: true }).fill("EUR");
  await page
    .getByRole("combobox", { name: "Country", exact: true })
    .selectOption("NL");
  await page.getByLabel("Minimum bedrooms").fill("2");
  await page
    .getByRole("combobox", { name: "Price period" })
    .selectOption("month");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.locator("#search-validation")).toBeHidden();
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
  await expect(page.locator("[data-match-count]")).toHaveText("1");
  await expect(page.locator("[data-loaded-count]")).toHaveText("5");
  await expect(page.locator("[data-mapped-count]")).toHaveText("1");
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await populated(page);
  await page
    .getByRole("combobox", { name: "Price period" })
    .selectOption("week");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.locator(".property-card h3")).toHaveText(["Dune cottage"]);
  await page
    .getByRole("combobox", { name: "Price period" })
    .selectOption("once");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.locator(".property-card h3")).toHaveText([
    "Garden residence",
    "Canal townhouse",
  ]);
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await populated(page);
  expect(network.requests.length).toBe(requestCount);
  expect(network.publications).toEqual([]);
});

test("Search offers all ISO countries and filters BG and FR with unchanged code queries", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  for (const [index, country] of ["BG", "FR"].entries()) {
    const original = network.fixtures[index];
    network.fixtures[index] = finalizeEvent(
      {
        kind: original.kind,
        created_at: original.created_at,
        content: original.content,
        tags: original.tags.map((tag) =>
          tag[0] === "country" ? ["country", country] : tag,
        ),
      },
      network.secret,
    );
  }
  await page.goto("/search/");
  await populated(page);
  const country = page.getByRole("combobox", { name: "Country", exact: true });
  await expect(country.locator("option")).toHaveCount(250);
  await expect(country.locator('option[value=""]')).toHaveText("All countries");
  for (const code of ["BG", "FR"]) {
    await expect(country.locator(`option[value="${code}"]`)).toHaveText(
      new Intl.DisplayNames(["en"], { type: "region" }).of(code)!,
    );
    await country.selectOption(code);
    await page
      .getByRole("button", { name: "Apply filters", exact: true })
      .click();
    await expect(page).toHaveURL(
      (url) => url.searchParams.get("country") === code,
    );
    await expect(page.locator(".property-card h3")).toHaveText([
      code === "BG" ? "Canal townhouse" : "Harbour apartment",
    ]);
  }
  await page.reload();
  await expect(country).toHaveValue("FR");
  await expect(page.locator(".property-card h3")).toHaveText([
    "Harbour apartment",
  ]);
  await page.locator("#reset-search").click();
  await populated(page);
  await expect(country).toHaveValue("");
});

test("sort reverses signed fixture dates without querying relays", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  await page.goto("/search/");
  await populated(page);
  const requests = network.requests.length;
  const newest = [...network.fixtures]
    .sort((a, b) => b.created_at - a.created_at)
    .map((event) => event.tags.find(([name]) => name === "title")![1]);
  await expect(page.locator(".property-card h3")).toHaveText(newest);
  await page.getByLabel("Sort", { exact: true }).selectOption("oldest");
  await expect(page.locator(".property-card h3")).toHaveText(
    [...newest].reverse(),
  );
  await page.getByLabel("Sort", { exact: true }).selectOption("newest");
  await expect(page.locator(".property-card h3")).toHaveText(newest);
  expect(network.requests.length).toBe(requests);
});

test("390px search defaults to filters and opts into map above cards without overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const network = await mockPublicNetwork(page);
  await page.goto("/search/");
  await populated(page);
  await expect(page.locator(".search-layout")).toHaveAttribute(
    "data-view",
    "list",
  );
  await expect(page.locator('[data-search-view="list"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator(".results-panel")).toBeVisible();
  await expect(page.locator(".map-panel")).toBeHidden();
  await expect(page.locator("#advanced-filters")).toBeVisible();
  await expect(page.locator("#property-map canvas")).toHaveCount(0);
  expect(network.styleRequests).toBe(0);
  expect(
    network.httpRequests.filter(({ url }) =>
      /tiles\.openfreemap\.org|maplibre.*worker|\/src\/map\.ts/.test(url),
    ),
  ).toEqual([]);
  await noOverflow(page);
  await screenshot(page, "public-mobile.png");
  await page.locator('[data-search-view="map"]').click();
  await expect(page.locator(".search-layout")).toHaveAttribute(
    "data-view",
    "map",
  );
  await expect(page.locator(".results-panel")).toBeVisible();
  await expect(page.locator("#property-map canvas")).toBeVisible();
  await expect(page.locator(".property-price-pin")).toHaveCount(4);
  await expect(page.locator("#search-area")).toHaveText("Apply this area");
  await expect(page.locator("#search-area")).toBeEnabled();
  await page.locator("#search-area").click();
  await expect(page.locator(".search-layout")).toHaveAttribute(
    "data-view",
    "list",
  );
  await expect(page.locator(".property-card")).toHaveCount(4);
  await expect(page.locator(".property-card h3")).not.toContainText([
    "Courtyard studio",
  ]);
  await expect(page.locator("#area-filter-status")).toBeVisible();
  await expect(page.locator("#remove-area")).toBeVisible();
  await expect(
    page.locator(".map-panel #area-filter-status, .map-panel #remove-area"),
  ).toHaveCount(0);
  await page.locator("#remove-area").click();
  await populated(page);
  await expect(page.locator("#area-filter-status")).toBeHidden();
  await page.locator('[data-search-view="map"]').click();
  await page.locator("#search-area").click();
  await page.locator('[data-search-view="map"]').click();
  await page.locator(".map-panel #clear-area").click();
  await populated(page);
  await expect(page.locator("#area-filter-status")).toBeHidden();
  await noOverflow(page);
  await page.locator('[data-search-view="list"]').click();
  await expect(page.locator(".search-layout")).toHaveAttribute(
    "data-view",
    "list",
  );
  await expect(page.locator(".results-panel")).toBeVisible();
  await expect(page.locator(".map-panel")).toBeHidden();
});

test("free publishing links open the guest editor without an account gate", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  await page.goto("/");
  await expect(page.locator("#listing-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  const links = page.locator('a[href="/dashboard/#editor"]');
  await expect(links).toHaveCount(4);
  for (const link of await links.all()) {
    await expect(link).toBeVisible();
  }
  await expect(
    page.locator('#site-navigation a[href="/dashboard/#editor"]'),
  ).toHaveText("Place listing");
  const editorial = page.locator(".publish-editorial");
  await expect(editorial).toBeVisible();
  const graphic = editorial.locator(
    'img[src="/assets/images/publish-network.svg"]',
  );
  await expect(graphic).toBeVisible();
  await graphic.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      graphic.evaluate((image: HTMLImageElement) => image.naturalWidth),
    )
    .toBeGreaterThan(0);
  const primary = editorial.getByRole("link", {
    name: "Place your listing",
    exact: true,
  });
  await expect(primary).toHaveClass("button");
  await expect(primary).toHaveAttribute("href", "/dashboard/#editor");
  await expect(page.locator("#newsletter")).toBeHidden();
  await primary.click();
  await expect(page).toHaveURL(`${origin}/dashboard/#editor`);
  await expect(page.locator("body")).toHaveClass(/dashboard-client/);
  await expect(
    page.getByRole("complementary", { name: "Client sidebar" }),
  ).toBeAttached();
  await expect(page.locator("#listing-form")).toBeVisible();
  await expect(page.locator("#npub-login")).toBeHidden();
  await expect(page.locator("#dashboard-connect")).toBeHidden();
  await expect(
    page.locator(
      '#listing-form input[type="email"], #listing-form input[name="npub"]',
    ),
  ).toHaveCount(0);
  await expect(page.locator('[data-composer-step="0"]')).toBeVisible();
  await expect(page.locator("#publication-context-next")).toBeVisible();
  await expect(page.locator("[data-context-category]")).toHaveCount(4);
  await expect(page.locator("[data-context-transaction]")).toHaveCount(2);
  await expect(page.locator("#composer-next")).toBeHidden();
  for (const name of [
    "title",
    "description",
    "country",
    "bedrooms",
    "area",
    "images",
  ])
    await expect(page.locator(`#listing-form [name="${name}"]`)).toBeHidden();
  await expect(page.locator("#choose-extension")).toBeHidden();
  await expect(page.locator("#generate-listing-key")).toBeHidden();
  await expect(page.locator('[data-composer-go="3"]')).toBeDisabled();
  expect(network.publications).toEqual([]);
});

test("preview email submission creates no subscription and never sends the email", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  await page.goto("/");
  await expect(page.locator("#listing-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.locator("#newsletter")).toBeHidden();
  await page.route(`${origin}/guides/`, async (route) => {
    const response = await route.fetch();
    const html = (await response.text()).replace(
      "</body>",
      `<script>window.__newsletter=document.getElementById('newsletter');window.__newsletterForm=window.__newsletter.querySelector('form');window.__newsletterSubmits=0;window.__newsletterForm.addEventListener('submit',function(){window.__newsletterSubmits++;});</script></body>`,
    );
    await route.fulfill({ response, body: html });
  });
  await page.locator('.site-footer a[href*="newsletter"]').click();
  await expect(page).toHaveURL(`${origin}/guides/#newsletter`);
  await expect(page.locator("#app #newsletter")).toBeVisible();
  const form = page.locator("[data-preview-newsletter]");
  const email = "public-preview-only@example.com";
  await expect(
    form.locator('input[type="email"][data-members-email]'),
  ).toHaveAttribute("required", "");
  await form.getByLabel("Email address").fill(email);
  expect(
    await form.evaluate((node: HTMLFormElement) => node.checkValidity()),
  ).toBe(true);
  expect(
    await page.evaluate(
      () =>
        document.querySelector("#app #newsletter") ===
          Reflect.get(window, "__newsletter") &&
        document.querySelector("#app #newsletter form") ===
          Reflect.get(window, "__newsletterForm"),
    ),
  ).toBe(true);
  const before = network.httpRequests.length;
  await form.getByRole("button", { name: "Join the email list" }).click();
  await expect(form.getByRole("status")).toHaveText(
    "Email signup requires the live Vastgoed site. No subscription was created in this local preview.",
  );
  expect(
    await page.evaluate(() => Reflect.get(window, "__newsletterSubmits")),
  ).toBe(1);
  await expect(page).toHaveURL(`${origin}/guides/#newsletter`);
  expect(
    network.httpRequests
      .slice(before)
      .filter((request) => request.body !== null),
  ).toEqual([]);
  expect(
    network.httpRequests.some((request) =>
      `${request.url} ${request.body}`.includes(email),
    ),
  ).toBe(false);
  expect(JSON.stringify(network.requests)).not.toContain(email);
  expect(network.websocketMessages.join(" ")).not.toContain(email);
  expect(network.publications).toEqual([]);
});

test("legacy newsletter anchors redirect to guides with the language preserved", async ({
  page,
}) => {
  await mockPublicNetwork(page);
  await page.goto("/?lang=nl#newsletter");
  await expect(page).toHaveURL(`${origin}/guides/?lang=nl#newsletter`);
  await expect(page.locator("html")).toHaveAttribute("lang", "nl");
  await expect(page.locator("#app #newsletter")).toBeVisible();
});

test("signed titles remain text, signatures do not imply verified ownership, and broken images fall back", async ({
  page,
}) => {
  const network = await mockPublicNetwork(page);
  const title = '<img src=x onerror="window.__publicXss=true"> Canal townhouse';
  const original = network.fixtures[0];
  network.fixtures[0] = finalizeEvent(
    {
      kind: original.kind,
      created_at: original.created_at,
      content: original.content,
      tags: original.tags.map((tag) =>
        tag[0] === "title" ? ["title", title] : tag,
      ),
    },
    network.secret,
  );
  await page.route(`${imageOrigin}/0.svg`, (route) => route.abort());
  await page.goto("/search/");
  await populated(page);
  await page.getByLabel("Keywords", { exact: true }).fill("Utrecht");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.locator(".property-card h3")).toHaveText(title);
  await expect(page.locator(".property-card h3 img")).toHaveCount(0);
  expect(
    await page.evaluate(() => Reflect.get(window, "__publicXss")),
  ).toBeUndefined();
  await expect(page.locator(".property-card .image-placeholder")).toHaveText(
    "Photograph unavailable",
  );
  await expect(
    page.locator(".search-disclaimer, .coverage-details, #relay-reports"),
  ).toHaveCount(0);
  await expect(page.locator(".property-card")).not.toContainText(
    /verified|ownership confirmed/i,
  );
  expect(network.publications).toEqual([]);
});
