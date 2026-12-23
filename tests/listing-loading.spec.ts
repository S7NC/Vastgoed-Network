import { expect, test, type Page } from "@playwright/test";
import { finalizeEvent, matchFilter, nip19, type Filter } from "nostr-tools";
import { createThemeRenderer } from "./helpers/render-theme";

const origin = "http://127.0.0.1:5173";
const loadingMessage = "Loading property from the relay. Please wait.";
const listing = finalizeEvent(
  {
    kind: 30402,
    created_at: 1700000000,
    content: "An offline loading fixture without photos or map coordinates.",
    tags: [
      ["d", "loading-fixture"],
      ["t", "real-estate"],
      ["title", "Ostrich loading fixture"],
      ["location", "Utrecht, Netherlands"],
      ["transaction", "sale"],
      ["property_type", "house"],
      ["price", "350000", "EUR"],
    ],
  },
  new Uint8Array(32).fill(32),
);
const address = nip19.naddrEncode({
  kind: listing.kind,
  pubkey: listing.pubkey,
  identifier: "loading-fixture",
});

async function offlineListing(page: Page, surface: "preview" | "production") {
  const renderer = createThemeRenderer();
  const external: string[] = [];
  const images: string[] = [];
  const writes: string[] = [];
  const pending: (() => void)[] = [];
  const deletions: ((fail?: boolean) => void)[] = [];
  let released = false;
  let includeListing = true;
  let deletionsReleased = false;
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.resourceType() === "image" || /\.gif(?:\?|$)/i.test(url.href))
      images.push(url.href);
    if (url.origin !== origin) {
      external.push(url.href);
      return route.abort();
    }
    if (!["GET", "HEAD"].includes(request.method())) {
      writes.push(request.method());
      return route.abort();
    }
    if (surface === "production" && request.isNavigationRequest()) {
      return route.fulfill({
        contentType: "text/html",
        body: renderer
          .render(
            "listing",
            { requestBase: "", canonical: `${origin}/listing/` },
            { site: { url: origin, title: "Vastgoed.net", locale: "en" } },
          )
          .replace(
            'href="/assets/built/app.css"',
            'href="/assets/css/client.css"',
          )
          .replace('src="/assets/built/app.js"', 'src="/src/app.ts"'),
      });
    }
    if (surface === "production" && url.pathname === "/src/app.ts") {
      // Exercise the production page-selection branch without rebuilding artifacts.
      const response = await route.fetch();
      const source = await response.text();
      expect(source).toContain("import.meta.env.DEV");
      return route.fulfill({
        response,
        body: source.replaceAll("import.meta.env.DEV", "false"),
      });
    }
    return route.continue();
  });
  await page.routeWebSocket(/.*/, (socket) => {
    socket.onMessage((raw) => {
      const frame = JSON.parse(String(raw));
      if (!Array.isArray(frame)) return; // Local Vite HMR is also intercepted.
      const [type, id, ...filters] = frame;
      if (type !== "REQ") {
        if (type !== "CLOSE") writes.push(String(raw));
        return;
      }
      const listingRead = (filters as Filter[]).some(
        (filter) =>
          filter.authors?.includes(listing.pubkey) &&
          filter.kinds?.some((kind) => [0, 5, 30402].includes(kind)),
      );
      const respond = (fail = false) => {
        if (fail) {
          socket.send(
            JSON.stringify(["CLOSED", id, "Offline fixture failure"]),
          );
          return;
        }
        if (
          includeListing &&
          new URL(socket.url()).hostname === "relay.vastgoed.net" &&
          (filters as Filter[]).some((filter) => matchFilter(filter, listing))
        )
          socket.send(JSON.stringify(["EVENT", id, listing]));
        socket.send(JSON.stringify(["EOSE", id]));
      };
      const deletionRead = (filters as Filter[]).some((filter) =>
        filter.kinds?.includes(5),
      );
      if (listingRead && deletionRead && !deletionsReleased)
        deletions.push(respond);
      else if (listingRead && !released) pending.push(respond);
      else respond();
    });
  });
  return {
    url: `${surface === "preview" ? "/?page=listing&" : "/listing/?"}address=${address}&lang=en`,
    pending,
    deletions,
    release(found = true) {
      includeListing = found;
      released = true;
      pending.splice(0).forEach((respond) => respond());
    },
    releaseDeletions() {
      deletionsReleased = true;
      deletions.splice(0).forEach((respond) => respond());
    },
    rejectDeletions() {
      deletions.splice(0).forEach((respond) => respond(true));
    },
    assertOffline() {
      expect(external).toEqual([]);
      expect(images.filter((url) => new URL(url).origin !== origin)).toEqual(
        [],
      );
      expect(images.filter((url) => /\.gif(?:\?|$)/i.test(url))).toEqual([]);
      expect(writes).toEqual([]);
    },
  };
}

for (const surface of ["preview", "production"] as const) {
  test(`${surface}: ostrich runs until listing and deletion reads finish, then disappears`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const fixture = await offlineListing(page, surface);
    await page.goto(fixture.url);
    const loader = page.locator(".listing-loading");
    await expect(loader).toBeVisible();
    await expect(loader).toHaveAttribute("role", "status");
    await expect(loader).toHaveText(loadingMessage);
    await expect(loader.locator("svg")).toHaveAttribute("aria-hidden", "true");
    await expect(loader.locator("svg")).toHaveAttribute("focusable", "false");
    await expect.poll(() => fixture.pending.length).toBe(2);
    expect(
      await loader.locator("p").evaluate((node) => node.getAnimations()),
    ).toEqual([]);
    const leg = loader.locator(".listing-loading-leg-front");
    await expect
      .poll(() => leg.evaluate((node) => node.getAnimations().length))
      .toBe(1);
    const transform = await leg.evaluate(
      (node) => getComputedStyle(node).transform,
    );
    await expect
      .poll(() => leg.evaluate((node) => getComputedStyle(node).transform))
      .not.toBe(transform);
    await expect(
      page.locator(".listing-detail, #app-message.error"),
    ).toHaveCount(0);
    fixture.release();
    await expect.poll(() => fixture.deletions.length).toBeGreaterThan(0);
    await expect(loader).toBeVisible();
    fixture.releaseDeletions();
    await expect(page.locator(".listing-heading h1")).toHaveText(
      "Ostrich loading fixture",
    );
    await expect(loader).toHaveCount(0);
    fixture.assertOffline();
  });

  test(`${surface}: reduced motion is static on mobile and empty results replace the loader with the real error`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const fixture = await offlineListing(page, surface);
    await page.goto(fixture.url);
    const loader = page.locator(".listing-loading");
    await expect(loader).toBeVisible();
    expect(
      await loader.evaluate(
        (node) => node.getAnimations({ subtree: true }).length,
      ),
    ).toBe(0);
    expect(
      await loader.evaluate(
        (node) => node.getBoundingClientRect().right <= innerWidth,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect.poll(() => fixture.pending.length).toBe(2);
    fixture.release(false);
    await expect(page.locator("#app-message.error")).toHaveText(
      "Listing unavailable, removed, or not found on relay.vastgoed.net.",
    );
    await expect(loader).toHaveCount(0);
    fixture.assertOffline();
  });
}

test("a rejected listing query removes the loader without hiding its error", async ({
  page,
}) => {
  const fixture = await offlineListing(page, "preview");
  await page.goto(fixture.url);
  await expect(page.locator(".listing-loading")).toBeVisible();
  await expect.poll(() => fixture.pending.length).toBe(2);
  fixture.release();
  await expect.poll(() => fixture.deletions.length).toBe(2);
  fixture.rejectDeletions();
  await expect(page.locator("#app-message.error")).toHaveText(
    "Strict relay query was CLOSED before EOSE.",
  );
  await expect(page.locator(".listing-loading")).toHaveCount(0);
  fixture.assertOffline();
});

test("a rejected address removes the loader and preserves address validation", async ({
  page,
}) => {
  const fixture = await offlineListing(page, "production");
  await page.goto(
    fixture.url.replace(address, nip19.npubEncode(listing.pubkey)),
  );
  await expect(page.locator("#app-message.error")).toHaveText(
    "This is not a valid NIP-99 listing address.",
  );
  await expect(page.locator(".listing-loading")).toHaveCount(0);
  expect(fixture.pending).toHaveLength(0);
  fixture.assertOffline();
});

for (const [language, message] of [
  ["nl", "De woning wordt geladen via de relay. Even geduld."],
  ["fr", "Chargement du bien depuis le relais. Veuillez patienter."],
  ["de", "Die Immobilie wird vom Relay geladen. Bitte warten."],
]) {
  test(`${language}: pending status is localized`, async ({ page }) => {
    const fixture = await offlineListing(page, "preview");
    await page.goto(fixture.url.replace("lang=en", `lang=${language}`));
    await expect(page.locator('.listing-loading[role="status"]')).toHaveText(
      message,
    );
    fixture.release();
    fixture.releaseDeletions();
    await expect(page.locator(".listing-heading h1")).toHaveText(
      "Ostrich loading fixture",
    );
    await expect(page.locator(".listing-loading")).toHaveCount(0);
    fixture.assertOffline();
  });
}
