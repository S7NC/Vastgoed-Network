import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import type { Browser, Page } from "@playwright/test";
import type { ViteDevServer } from "vite";
import { homeBoostsMarkup, type mountHomeBoosts } from "./home-boosts";
import { setLanguage, t } from "./i18n";
import type { Listing } from "./model";

afterEach(() => setLanguage("en"));

describe("homeBoostsMarkup", () => {
  it("starts hidden with a clean heading and no promotional explanations or badges", () => {
    const markup = homeBoostsMarkup();
    expect(markup).toMatch(/<section[^>]*id="home-boosts"[^>]* hidden /);
    expect(markup).toContain('aria-labelledby="home-boosts-title"');
    expect(markup).toContain("Spotlight listings");
    expect(markup).not.toContain("Boosted listings");
    expect(markup).not.toContain("Paid spotlight");
    expect(markup).not.toContain("previous paid placements");
    expect(markup).not.toContain("home-boosts-disclosure");
    expect(markup).not.toContain("home-boost-badge");
    expect(markup).toContain("data-home-boosts-grid");
    expect(markup).not.toContain("property-card");
    expect(markup).not.toContain("<img");
  });

  it.each(["nl", "fr", "de"] as const)(
    "localizes the complete showcase in %s",
    (language) => {
      setLanguage(language);
      for (const key of [
        "Spotlight listings",
        "Show photo {number}",
        "Pause photo rotation",
        "Resume photo rotation",
        "View listing",
      ])
        expect(t(key), key).not.toBe(key);
      expect(homeBoostsMarkup()).toContain(t("Spotlight listings"));
    },
  );
});

type Fixture = {
  mounted: ReturnType<typeof mountHomeBoosts>;
  items: { listing: Listing; active: boolean }[];
  options: Parameters<ReturnType<typeof mountHomeBoosts>["render"]>[1];
  timers: Set<number>;
  references?: Element[];
};
declare global {
  interface Window {
    homeBoostFixture: Fixture;
  }
}

// Match the existing i18n browser-fixture pattern without adding a DOM dependency.
describe.runIf(process.env.HOME_BOOSTS_BROWSER_TESTS === "1")(
  "homepage boost cards in a browser",
  () => {
    let server: ViteDevServer;
    let browser: Browser;
    let page: Page;
    let origin: string;

    beforeAll(async () => {
      const { createServer } = await import("vite");
      const { chromium } = await import("@playwright/test");
      server = await createServer({
        configFile: false,
        server: { host: "127.0.0.1", port: 0 },
        optimizeDeps: { noDiscovery: true },
      });
      server.middlewares.use((request, response, next) => {
        if (!request.url?.startsWith("/home-boosts-fixture")) return next();
        response.setHeader("Content-Type", "text/html");
        response.end(
          '<!doctype html><html lang="en"><head><link rel="stylesheet" href="/assets/css/screen.css"><link rel="stylesheet" href="/assets/css/property.css"><link rel="stylesheet" href="/assets/css/home.css"></head><body></body></html>',
        );
      });
      await server.listen();
      const address = server.httpServer!.address();
      if (!address || typeof address === "string")
        throw new Error("Missing test port");
      origin = `http://127.0.0.1:${address.port}`;
      browser = await chromium.launch({ headless: true });
    }, 30000);

    beforeEach(async () => {
      page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
      await page.route("https://photos.example/**", (route) =>
        route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><path fill="#788b76" d="M0 0h800v600H0z"/></svg>',
        }),
      );
      await page.goto(`${origin}/home-boosts-fixture`);
      await page.clock.install();
      await page.evaluate(async () => {
        const m = (await new Function(
          "return import('/src/home-boosts.ts')",
        )()) as typeof import("./home-boosts");
        const i18n = (await new Function(
          "return import('/src/i18n.ts')",
        )()) as typeof import("./i18n");
        document.body.innerHTML = `<main class="home-search app-shell"><div class="home-intro" style="min-height:80px">Hero</div>${m.homeBoostsMarkup()}<div id="home-listings"></div></main>`;
        const timers = new Set<number>();
        const setInterval = window.setInterval.bind(window);
        const clearInterval = window.clearInterval.bind(window);
        window.setInterval = ((callback: TimerHandler, delay?: number) => {
          const timer = setInterval(callback, delay);
          timers.add(timer);
          return timer;
        }) as typeof window.setInterval;
        window.clearInterval = (timer) => {
          timers.delete(Number(timer));
          clearInterval(timer);
        };
        const listing = {
          id: "one",
          address: "30402:publisher:one",
          title: "<b>Contact</b>",
          location: "Contact",
          images: [
            "https://photos.example/1.svg",
            "https://photos.example/1.svg",
            "https://photos.example/2.svg",
            "https://photos.example/3.svg",
          ],
          price: 500000,
          currency: "EUR",
          bedrooms: 2,
          bathrooms: 1,
          area: 1234.5,
        } as Listing;
        window.homeBoostFixture = {
          timers,
          mounted: m.mountHomeBoosts(
            document.querySelector<HTMLElement>("#home-boosts")!,
          ),
          items: [{ listing, active: true }],
          options: {
            addressLink: (listing) =>
              `/listing/?id=${encodeURIComponent(listing.id)}`,
            priceMarkup: (listing) =>
              `<span data-price-address="${listing.address}">EUR 500,000</span>`,
          },
        };
        i18n.initI18n();
        const f = window.homeBoostFixture;
        f.mounted.render(f.items, f.options);
      });
      await page.waitForFunction(
        () => window.homeBoostFixture.timers.size === 1,
      );
    });

    afterEach(async () => {
      await page?.close();
    });
    afterAll(async () => {
      await browser?.close();
      await server?.close();
    });

    const currentPhoto = () =>
      page.locator(".home-boost-photo.is-current").getAttribute("src");

    it("preserves image and externally updated price nodes on repeat renders and locale/status changes", async () => {
      expect(await page.locator(".home-boost-photo").count()).toBe(2);
      expect(await page.locator("h3").textContent()).toBe("<b>Contact</b>");
      expect(await page.locator("h3 b").count()).toBe(0);
      await page.clock.fastForward(5000);
      expect(await currentPhoto()).toContain("/2.svg");
      await page.evaluate(async () => {
        const f = window.homeBoostFixture;
        f.references = [
          ...document.querySelectorAll(
            ".home-boost-card, .home-boost-photo, [data-price-address]",
          ),
        ];
        document.querySelector("[data-price-address]")!.textContent =
          "BTC 5.00";
        for (let n = 0; n < 5; n++) f.mounted.render(f.items, f.options);
        f.items[0].active = false;
        f.mounted.render(f.items, f.options);
        const i18n = await new Function("return import('/src/i18n.ts')")();
        i18n.setLanguage("de");
      });
      expect(
        await page.evaluate(() =>
          window.homeBoostFixture.references!.every(
            (node, index) =>
              node ===
              document.querySelectorAll(
                ".home-boost-card, .home-boost-photo, [data-price-address]",
              )[index],
          ),
        ),
      ).toBe(true);
      expect(await currentPhoto()).toContain("/2.svg");
      expect(await page.locator("[data-price-address]").textContent()).toBe(
        "BTC 5.00",
      );
      expect(await page.locator(".property-city").textContent()).toBe(
        "Contact",
      );
      expect(await page.locator("h3").textContent()).toBe("<b>Contact</b>");
      expect(await page.locator(".home-boost-badge").count()).toBe(0);
      expect(await page.locator(".property-facts").textContent()).toContain(
        "1.234,5 m²",
      );
      expect(
        await page.evaluate(() => window.homeBoostFixture.timers.size),
      ).toBe(1);
      await page.clock.fastForward(5000);
      expect(await currentPhoto()).toContain("/1.svg");
    });

    it("pauses for hover, focus, manual pause, hidden documents and offscreen cards", async () => {
      for (const reason of ["hover", "focus", "manual", "hidden"] as const) {
        await page.evaluate((reason) => {
          const root = document.querySelector<HTMLElement>(".home-boost-card")!;
          if (reason === "hover")
            root.dispatchEvent(new MouseEvent("mouseenter"));
          if (reason === "focus")
            root.querySelector<HTMLAnchorElement>("a")!.focus();
          if (reason === "manual")
            root
              .querySelector<HTMLButtonElement>("[data-photo-pause]")!
              .click();
          if (reason === "hidden") {
            Object.defineProperty(document, "hidden", {
              configurable: true,
              value: true,
            });
            document.dispatchEvent(new Event("visibilitychange"));
          }
        }, reason);
        expect(
          await page.evaluate(() => window.homeBoostFixture.timers.size),
          reason,
        ).toBe(0);
        await page.clock.fastForward(10000);
        expect(await currentPhoto(), reason).toContain("/1.svg");
        await page.evaluate((reason) => {
          const root = document.querySelector<HTMLElement>(".home-boost-card")!;
          if (reason === "hover")
            root.dispatchEvent(new MouseEvent("mouseleave"));
          if (reason === "focus")
            (document.activeElement as HTMLElement).blur();
          if (reason === "manual")
            root
              .querySelector<HTMLButtonElement>("[data-photo-pause]")!
              .click();
          if (reason === "hidden") {
            Object.defineProperty(document, "hidden", {
              configurable: true,
              value: false,
            });
            document.dispatchEvent(new Event("visibilitychange"));
          }
        }, reason);
        await page.waitForFunction(
          () => window.homeBoostFixture.timers.size === 1,
        );
      }
      await page.evaluate(() => {
        document.querySelector<HTMLElement>("#home-boosts")!.style.marginTop =
          "2000px";
      });
      await page.waitForFunction(
        () => window.homeBoostFixture.timers.size === 0,
      );
      await page.clock.fastForward(10000);
      expect(await currentPhoto()).toContain("/1.svg");
    });

    it("keeps manual photo controls usable with reduced motion and disposes all interaction", async () => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await page.waitForFunction(
        () => window.homeBoostFixture.timers.size === 0,
      );
      await page
        .getByRole("button", { name: "Show photo 2", exact: true })
        .click();
      expect(await currentPhoto()).toContain("/2.svg");
      await page.clock.fastForward(15000);
      expect(await currentPhoto()).toContain("/2.svg");
      expect(await page.locator("[data-photo-pause]").isVisible()).toBe(false);
      await page.evaluate(() => window.homeBoostFixture.mounted.dispose());
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.evaluate(() => {
        document
          .querySelector<HTMLButtonElement>('[data-photo-index="0"]')!
          .click();
        window.dispatchEvent(new CustomEvent("vastgoed:languagechange"));
        document.dispatchEvent(new Event("visibilitychange"));
      });
      expect(await currentPhoto()).toContain("/2.svg");
      expect(
        await page.evaluate(() => window.homeBoostFixture.timers.size),
      ).toBe(0);
    });

    it("handles broken, missing and single photos honestly, caps the grid and fits mobile", async () => {
      await page.route("https://photos.example/broken.svg", (route) =>
        route.abort(),
      );
      await page.evaluate(() => {
        const f = window.homeBoostFixture;
        const listing = f.items[0].listing;
        f.items = [
          {
            listing: {
              ...listing,
              id: "broken",
              images: [
                "https://photos.example/broken.svg",
                "https://photos.example/2.svg",
              ],
            },
            active: false,
          },
          {
            listing: {
              ...listing,
              id: "missing",
              images: ["javascript:alert(1)"],
            },
            active: true,
          },
          {
            listing: {
              ...listing,
              id: "single",
              images: ["https://photos.example/1.svg"],
            },
            active: true,
          },
          { listing: { ...listing, id: "omitted" }, active: true },
        ];
        f.mounted.render(f.items, f.options);
      });
      await page.waitForFunction(() =>
        document
          .querySelector(
            "[data-listing-id=broken] .home-boost-photo.is-current",
          )
          ?.getAttribute("src")
          ?.endsWith("/2.svg"),
      );
      expect(await page.locator(".home-boost-card").count()).toBe(3);
      expect(
        await page
          .locator("[data-listing-id=missing] .home-boost-placeholder")
          .textContent(),
      ).toBe("No photograph supplied");
      await page.evaluate(() => {
        document
          .querySelectorAll("[data-listing-id=broken] img")[1]
          .dispatchEvent(new Event("error"));
      });
      expect(
        await page
          .locator("[data-listing-id=broken] .home-boost-placeholder")
          .isVisible(),
      ).toBe(true);
      expect(
        await page
          .locator("[data-listing-id=broken] .home-boost-placeholder")
          .textContent(),
      ).toBe("Photo unavailable");
      expect(
        await page.locator(".home-boost-photo-controls:visible").count(),
      ).toBe(0);
      expect(
        await page.evaluate(() => window.homeBoostFixture.timers.size),
      ).toBe(0);
      await page.setViewportSize({ width: 375, height: 900 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
      await page.evaluate(() => {
        const f = window.homeBoostFixture;
        f.mounted.render(f.items.slice(1, 3), f.options);
      });
      expect(
        await page
          .locator("[data-home-boosts-grid]")
          .getAttribute("data-count"),
      ).toBe("2");
      await page.evaluate(() => {
        const f = window.homeBoostFixture;
        f.mounted.render(f.items.slice(1, 2), f.options);
      });
      await page.setViewportSize({ width: 1440, height: 1000 });
      expect(
        await page
          .locator(".home-boost-card")
          .evaluate((root) => getComputedStyle(root).display),
      ).toBe("grid");
      await page.evaluate(() => {
        const f = window.homeBoostFixture;
        f.mounted.render([], f.options);
      });
      expect(await page.locator("#home-boosts").isVisible()).toBe(false);
      expect(await page.locator(".home-boost-card").count()).toBe(0);
    });

    it("shares one timer across reordered cards and clears it on active disposal", async () => {
      await page.evaluate(() => {
        const f = window.homeBoostFixture;
        f.items.push({
          listing: { ...f.items[0].listing, id: "two" },
          active: false,
        });
        f.mounted.render(f.items, f.options);
        f.references = [...document.querySelectorAll(".home-boost-card")];
      });
      await page.waitForFunction(() =>
        [
          ...document.querySelectorAll<HTMLImageElement>(".home-boost-photo"),
        ].every((image) => image.complete && image.naturalWidth > 0),
      );
      await page.locator("[data-listing-id=two]").evaluate(
        (root) =>
          new Promise<void>((resolve) => {
            const observer = new IntersectionObserver(([entry]) => {
              if (!entry.isIntersecting) return;
              observer.disconnect();
              resolve();
            });
            observer.observe(root);
          }),
      );
      await page.clock.fastForward(5000);
      expect(
        await page
          .locator(".home-boost-photo.is-current")
          .evaluateAll((images) =>
            images.map((image) => image.getAttribute("src")),
          ),
      ).toEqual([
        "https://photos.example/2.svg",
        "https://photos.example/2.svg",
      ]);
      expect(
        await page.evaluate(() => {
          const f = window.homeBoostFixture;
          f.items.reverse();
          f.mounted.render(f.items, f.options);
          return [...document.querySelectorAll(".home-boost-card")].every(
            (root, index) => root === f.references![1 - index],
          );
        }),
      ).toBe(true);
      expect(
        await page.evaluate(() => window.homeBoostFixture.timers.size),
      ).toBe(1);
      await page.evaluate(() => {
        const f = window.homeBoostFixture;
        f.mounted.dispose();
        f.mounted.render([], f.options);
      });
      expect(
        await page.evaluate(() => window.homeBoostFixture.timers.size),
      ).toBe(0);
      expect(await page.locator(".home-boost-card").count()).toBe(2);
      await page.clock.fastForward(15000);
      expect(
        await page
          .locator(".home-boost-photo.is-current")
          .first()
          .getAttribute("src"),
      ).toContain("/2.svg");
    });
  },
);
