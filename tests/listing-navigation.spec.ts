import { expect, test } from "@playwright/test";
import { finalizeEvent, matchFilter, nip19, type Filter } from "nostr-tools";
import { createThemeRenderer } from "./helpers/render-theme";

const origin = "http://127.0.0.1:5173";
const listing = finalizeEvent(
  {
    kind: 30402,
    created_at: 1700000000,
    content: "A signed property without an exact map location.",
    tags: [
      ["d", "navigation-fixture"],
      ["t", "real-estate"],
      ["title", "Utrecht navigation fixture"],
      ["location", "Utrecht, Netherlands"],
      ["transaction", "sale"],
      ["property_type", "house"],
      ["price", "350000", "EUR"],
    ],
  },
  new Uint8Array(32).fill(31),
);
const address = nip19.naddrEncode({
  kind: listing.kind,
  pubkey: listing.pubkey,
  identifier: "navigation-fixture",
});
const backLinks = "#main-content .back-link:visible, .listing-back:visible";

test.beforeEach(async ({ page }) => {
  const renderer = createThemeRenderer();
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (
      url.origin === origin &&
      request.isNavigationRequest() &&
      request.frame() === page.mainFrame() &&
      ["/listing/", "/search/"].includes(url.pathname)
    ) {
      return route.fulfill({
        contentType: "text/html",
        body: renderer.render(
          url.pathname === "/listing/" ? "listing" : "search",
          { requestBase: "", canonical: `${origin}${url.pathname}` },
          { site: { url: origin, title: "Vastgoed.net", locale: "en" } },
        ),
      });
    }
    if (url.origin === origin) return route.continue();
    if (url.href === "https://tiles.openfreemap.org/styles/positron") {
      return route.fulfill({
        json: { version: 8, sources: {}, layers: [] },
      });
    }
    return route.abort();
  });
  await page.routeWebSocket(/^wss:\/\//, (socket) => {
    socket.onMessage((raw) => {
      const [type, id, ...filters] = JSON.parse(String(raw));
      if (type !== "REQ") return;
      if (
        new URL(socket.url()).hostname === "relay.vastgoed.net" &&
        (filters as Filter[]).some((filter) => matchFilter(filter, listing))
      ) {
        socket.send(JSON.stringify(["EVENT", id, listing]));
      }
      socket.send(JSON.stringify(["EOSE", id]));
    });
  });
});

for (const width of [1280, 390]) {
  test(`${width}px production listing has one back link and returns to search`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`/listing/?address=${address}`);

    await expect(page.locator('#app[data-page="listing"]')).toHaveCount(1);
    await expect(page.locator(".listing-heading h1")).toHaveText(
      "Utrecht navigation fixture",
    );
    await expect(page.locator(".listing-address")).toHaveText(
      "Utrecht, Netherlands",
    );
    await expect(page.locator(".listing-price")).toContainText("350,000");
    await expect(page.locator("#property-map")).toHaveCount(0);
    await expect(page.locator(".listing-breadcrumb")).toHaveCount(1);
    await expect(page.locator(backLinks)).toHaveCount(1);
    const back = page.getByRole("link", { name: "Back to property search" });
    await expect(back).toHaveCount(1);
    await expect(back).toHaveAttribute("href", "/search/");
    await expect(
      page.getByRole("link", { name: "Report listing" }),
    ).toHaveCount(1);
    await back.click();

    await expect(page).toHaveURL(`${origin}/search/`);
    await expect(page.locator('#app[data-page="search"]')).toHaveCount(1);
    await expect(page.locator("#search-form")).toBeVisible();
    await expect(page.locator("#main-content, #app")).toHaveCount(2);
    await expect(
      page.locator(".listing-breadcrumb, .listing-detail"),
    ).toHaveCount(0);
    await expect(page.locator(backLinks)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("server-rendered listing retains one usable search fallback", async ({
    page,
  }) => {
    await page.goto(`/listing/?address=${address}`);
    await expect(page.locator(".listing-breadcrumb")).toHaveCount(0);
    await expect(page.locator(backLinks)).toHaveCount(1);
    const back = page.getByRole("link", { name: "Back to property search" });
    await expect(back).toBeVisible();
    await expect(back).toHaveAttribute("href", "/search/");
    await expect(page.locator("noscript .notice")).toBeVisible();
    await expect(page.locator("noscript .notice")).toHaveText(
      "Enable JavaScript to load this property from the network.",
    );
    await back.click();
    await expect(page).toHaveURL(`${origin}/search/`);
    await expect(page.locator('#app[data-page="search"]')).toHaveCount(1);
    await expect(
      page.getByRole("link", { name: "guides", exact: true }),
    ).toBeVisible();
  });
});
