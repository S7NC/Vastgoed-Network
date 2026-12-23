import { expect, test, type Page } from "@playwright/test";
import { createThemeRenderer } from "./helpers/render-theme";

const origin = "http://127.0.0.1:5173";
const endpoint = "https://api.coinbase.com/v2/exchange-rates?currency=EUR";
const rates = (btc = "0.00002") => ({
  data: {
    currency: "EUR",
    rates: { EUR: "1", USD: "1.2", GBP: "0.8", CHF: "0.9", BTC: btc },
  },
});

async function isolate(
  page: Page,
  options: {
    ghost?: boolean;
    offline?: boolean;
    btc?: string;
    delayed?: boolean;
  } = {},
) {
  const requests: { url: string; method: string }[] = [];
  const errors: string[] = [];
  let release: (() => void) | undefined;
  let offline = options.offline ?? false;
  const gate = options.delayed
    ? new Promise<void>((resolve) => {
        release = resolve;
      })
    : Promise.resolve();
  const renderer = createThemeRenderer();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    requests.push({ url: url.href, method: request.method() });
    if (url.href === endpoint) {
      await gate;
      if (offline) return route.abort("failed");
      return route.fulfill({ json: rates(options.btc) });
    }
    if (url.origin !== origin || request.method() !== "GET")
      return route.abort();
    if (options.ghost && request.isNavigationRequest()) {
      const html = renderer.render(
        "advertising",
        { requestBase: "", canonical: `${origin}/advertising/` },
        {
          site: { url: origin, title: "Vastgoed.net", locale: "en" },
        },
      );
      return route.fulfill({
        contentType: "text/html",
        body: html
          .replace(
            'href="/assets/built/app.css"',
            'href="/assets/css/client.css"',
          )
          .replace('src="/assets/built/app.js"', 'src="/src/app.ts"'),
      });
    }
    return route.continue();
  });
  await page.routeWebSocket(/.*/, (socket) => {
    socket.onMessage((raw) => {
      const message = JSON.parse(String(raw));
      if (!Array.isArray(message)) {
        expect(message.type).toBe("ping");
        return;
      }
      expect(["REQ", "CLOSE"]).toContain(message[0]);
      if (message[0] === "REQ")
        socket.send(JSON.stringify(["EOSE", message[1]]));
    });
  });
  return {
    requests,
    release: () => release?.(),
    goOffline: () => {
      offline = true;
    },
    goOnline: () => {
      offline = false;
    },
    check: () => {
      expect(requests.filter(({ method }) => method !== "GET")).toEqual([]);
      expect(
        requests.filter(({ url }) =>
          /minibits|lnurl|invoice|checkout|stripe|billing|boost-payments|\/src\/boosts\.ts/i.test(
            url,
          ),
        ),
      ).toEqual([]);
      expect(
        requests
          .filter(({ url }) => new URL(url).origin !== origin)
          .map(({ url }) => url),
      ).toEqual(
        requests.filter(({ url }) => url === endpoint).map(() => endpoint),
      );
      expect(errors).toEqual([]);
    },
  };
}

async function choose(page: Page, currency: string) {
  // Use the existing footer control without forcing open the navigation menu.
  await page
    .locator("[data-currency-slot] select")
    .selectOption(currency, { force: true });
}

test("preview shows the 100-sat EUR estimate by default, shares one request and preserves prices", async ({
  page,
}) => {
  const network = await isolate(page, { delayed: true });
  await page.goto("/advertising/?lang=en");
  await expect(page.locator("[data-boost-fiat]")).toHaveText(
    Array(3).fill("Loading fiat estimate..."),
  );
  network.release();
  await expect(page.locator("[data-boost-fiat]")).toHaveText([
    "Approximately €0.05",
    "Approximately €1.20",
    "Approximately €8.40",
  ]);
  await expect(page.locator(".advertising-boost-prices dd strong")).toHaveText([
    "100",
    "2,400",
    "16,800",
  ]);
  await expect(page.locator(".advertising-boost-prices dd span")).toHaveText([
    "sats",
    "sats",
    "sats",
  ]);
  await expect(page.locator(".advertising-price strong")).toHaveText([
    "€0",
    "€5",
    "€25",
    "€100",
  ]);
  await expect(
    page.getByText(
      "Fiat estimates use Coinbase exchange rates. Boosts are charged in sats.",
      { exact: true },
    ),
  ).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem("vastgoed:currency")),
  ).toBeNull();
  expect(network.requests.filter(({ url }) => url === endpoint)).toHaveLength(
    1,
  );
  network.check();
});

test("Ghost markup without #app updates currencies and locale while retaining the fixed subscriptions", async ({
  page,
}) => {
  const network = await isolate(page, { ghost: true });
  await page.goto("/advertising/?lang=en");
  await expect(page.locator("#app")).toHaveCount(0);
  const first = page.locator("[data-boost-fiat]").first();
  await expect(first).toHaveText("Approximately €0.05");
  for (const [currency, expected] of [
    ["USD", "US$0.06"],
    ["GBP", "£0.04"],
    ["CHF", "CHF 0.05"],
    ["BTC", "€0.05"],
    ["", "€0.05"],
  ]) {
    await choose(page, currency);
    await expect(first).toHaveText(`Approximately ${expected}`);
    expect(
      await page.evaluate(() => localStorage.getItem("vastgoed:currency")),
    ).toBe(currency || null);
  }
  await choose(page, "USD");
  await page.locator("[data-language-select]").selectOption("nl");
  await expect(first).toHaveText("Ongeveer US$ 0,06");
  await page.locator("[data-language-select]").selectOption("fr");
  await expect(first).toHaveText("Environ 0,06 $US");
  await page.locator("[data-language-select]").selectOption("de");
  await expect(first).toHaveText("Ungefähr 0,06 $");
  await expect(page.locator(".advertising-price strong")).toHaveText([
    "€0",
    "€5",
    "€25",
    "€100",
  ]);
  expect(
    await page.evaluate(() => localStorage.getItem("vastgoed:currency")),
  ).toBe("USD");
  expect(network.requests.filter(({ url }) => url === endpoint)).toHaveLength(
    1,
  );
  network.check();
});

test("superseded asynchronous results use the latest currency and locale", async ({
  page,
}) => {
  const network = await isolate(page, { delayed: true });
  await page.goto("/advertising/?lang=en");
  await expect(page.locator("[data-boost-fiat]").first()).toHaveText(
    "Loading fiat estimate...",
  );
  await choose(page, "USD");
  await choose(page, "GBP");
  await page.locator("[data-language-select]").selectOption("nl");
  network.release();
  await expect(page.locator("[data-boost-fiat]").first()).toHaveText(
    "Ongeveer £ 0,04",
  );
  expect(network.requests.filter(({ url }) => url === endpoint)).toHaveLength(
    1,
  );
  network.check();
});

test("offline rates become unavailable rather than staying in loading", async ({
  page,
}) => {
  const network = await isolate(page, { offline: true });
  await page.goto("/advertising/?lang=en");
  await expect(page.locator("[data-boost-fiat]")).toHaveText(
    Array(3).fill("Fiat estimate unavailable"),
  );
  await expect(page.locator(".advertising-boost-prices dd strong")).toHaveText([
    "100",
    "2,400",
    "16,800",
  ]);
  network.check();
});

test("restored BTC preference stays BTC without extra storage writes, while fiat defaults to EUR", async ({
  page,
}) => {
  await page.addInitScript(() => {
    localStorage.setItem("vastgoed:currency", "BTC");
    localStorage.setItem("unrelated-preference", "keep");
    const writes: string[][] = [];
    Object.defineProperty(window, "currencyStorageWrites", { value: writes });
    const set = Storage.prototype.setItem;
    const remove = Storage.prototype.removeItem;
    Storage.prototype.setItem = function (key, value) {
      writes.push(["set", key, value]);
      set.call(this, key, value);
    };
    Storage.prototype.removeItem = function (key) {
      writes.push(["remove", key]);
      remove.call(this, key);
    };
  });
  const network = await isolate(page, { delayed: true });
  await page.goto("/advertising/?lang=en");
  await expect(page.locator("[data-boost-fiat]").first()).toHaveText(
    "Loading fiat estimate...",
  );
  network.release();
  await expect(page.locator("[data-boost-fiat]").first()).toHaveText(
    "Approximately €0.05",
  );
  await expect(page.locator("[data-currency-slot] select")).toHaveValue("BTC");
  expect(
    await page.evaluate(() => ({
      currency: localStorage.getItem("vastgoed:currency"),
      unrelated: localStorage.getItem("unrelated-preference"),
      writes: (window as unknown as { currencyStorageWrites: string[][] })
        .currencyStorageWrites,
    })),
  ).toEqual({
    currency: "BTC",
    unrelated: "keep",
    // The existing initCurrency restores/persists its selection once; estimation adds no writes.
    writes: [["set", "vastgoed:currency", "BTC"]],
  });
  expect(network.requests.filter(({ url }) => url === endpoint)).toHaveLength(
    1,
  );
  network.check();
});

test("language changes localize unavailable text and an online event can recover", async ({
  page,
}) => {
  const network = await isolate(page);
  await page.clock.install();
  await page.goto("/advertising/?lang=en");
  await expect(page.locator("[data-boost-fiat]").first()).toHaveText(
    "Approximately €0.05",
  );
  // Expire the shared cache before failing its next lookup.
  network.goOffline();
  await page.clock.fastForward(15 * 60 * 1000);
  await expect(page.locator("[data-boost-fiat]").first()).toHaveText(
    "Fiat estimate unavailable",
  );
  await page.locator("[data-language-select]").selectOption("nl");
  await expect(page.locator("[data-boost-fiat]")).toHaveText(
    Array(3).fill("Fiatschatting niet beschikbaar"),
  );
  network.goOnline();
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator("[data-boost-fiat]").first()).toHaveText(
    "Ongeveer € 0,05",
  );
  network.check();
});

test("expired rates are cleared and failed refreshes never leave stale estimates", async ({
  page,
}) => {
  const network = await isolate(page);
  await page.clock.install();
  await page.goto("/advertising/?lang=en");
  await expect(page.locator("[data-boost-fiat]").first()).toHaveText(
    "Approximately €0.05",
  );
  network.goOffline();
  await page.clock.fastForward(15 * 60 * 1000);
  await expect(page.locator("[data-boost-fiat]")).toHaveText(
    Array(3).fill("Fiat estimate unavailable"),
  );
  expect(network.requests.filter(({ url }) => url === endpoint)).toHaveLength(
    2,
  );
  network.check();
});

test("sub-cent estimates remain positive and mobile fiat lines sit below the sats prices", async ({
  page,
}) => {
  const network = await isolate(page, { btc: "0.2" });
  await page.setViewportSize({ width: 320, height: 900 });
  await page.goto("/advertising/?lang=fr");
  await expect(page.locator("[data-boost-fiat]").first()).toHaveText(
    "Environ 0,000005 €",
  );
  for (const tier of await page
    .locator(".advertising-boost-prices > div")
    .all()) {
    const primary = (await tier.locator("dd").first().boundingBox())!;
    const fiat = (await tier.locator("[data-boost-fiat]").boundingBox())!;
    expect(fiat.y).toBeGreaterThanOrEqual(primary.y + primary.height);
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  network.check();
});

test("without JavaScript Ghost prices have an unavailable fallback, not endless loading", async ({
  browser,
}) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const network = await isolate(page, { ghost: true });
  await page.goto(`${origin}/advertising/`);
  await expect(page.locator("[data-boost-fiat]")).toHaveText(
    Array(3).fill("Fiat estimate unavailable"),
  );
  expect(network.requests.filter(({ url }) => url === endpoint)).toHaveLength(
    0,
  );
  network.check();
  await context.close();
});

test("other pages retain no default rate request even when currency events fire", async ({
  page,
}) => {
  const network = await isolate(page);
  await page.goto("/contact/?lang=en");
  await expect(page.locator("main h1")).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent("vastgoed:currencychange"));
    window.dispatchEvent(new CustomEvent("vastgoed:languagechange"));
  });
  expect(network.requests.filter(({ url }) => url === endpoint)).toHaveLength(
    0,
  );
  network.check();
});

test("authored price hooks outside Advertising remain literal and never request rates", async ({
  page,
}) => {
  const network = await isolate(page);
  const renderer = createThemeRenderer();
  const html = renderer.render("post", {
    requestBase: "",
    post: {
      title: "Authored price hooks",
      content: new renderer.hbs.SafeString(
        '<dl><div data-boost-sats="100"><dt>Authored price</dt><dd data-boost-fiat>Authored price text</dd></div></dl>',
      ),
    },
  });
  await page.route("**/guides/fiat-attribute-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: html
        .replace(
          'href="/assets/built/app.css"',
          'href="/assets/css/client.css"',
        )
        .replace('src="/assets/built/app.js"', 'src="/src/app.ts"'),
    }),
  );
  await page.goto("/guides/fiat-attribute-fixture/");
  await expect(page.locator(".site-header")).toHaveClass(/navigation-ready/);
  await expect(page.locator(".gh-content [data-boost-fiat]")).toHaveText(
    "Authored price text",
  );
  expect(network.requests.filter(({ url }) => url === endpoint)).toHaveLength(
    0,
  );
  network.check();
});
