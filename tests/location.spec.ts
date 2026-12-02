import { expect, test, type Page } from "@playwright/test";

async function fillPublicationContext(page: Page) {
  const form = page.locator("#listing-form");
  await form.locator('[data-context-transaction="sale"]').click();
  await form.locator('[data-context-category="residential"]').click();
  await form.locator("[data-subtype-picker]").selectOption("house");
  await page.locator("#publication-context-next").click();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
  await form.locator('[name="country"]').selectOption("NL");
  await form.locator('[name="has_building"]').selectOption("true");
  await form.locator("[data-publication-language]").selectOption("en");
  await form.locator('[name="price_mode"]').selectOption("on-request");
  await expect(form.locator("[data-publication-location]")).toBeVisible();
  await expect(form.locator('[name="latitude"]')).toBeVisible();
  await expect(form.locator('[name="longitude"]')).toBeVisible();
  await expect(form.locator('[name="location_precision"]')).toBeHidden();
}

for (const width of [390, 1280]) {
  test(`${width}px address lookup is explicit and requires confirmation before adding public coordinates`, async ({
    page,
  }) => {
    let lookups = 0;
    await page.setViewportSize({ width, height: 900 });
    await page.routeWebSocket(/^wss:/, (socket) =>
      socket.onMessage((raw) => {
        const [type, id] = JSON.parse(String(raw));
        if (type === "REQ") socket.send(JSON.stringify(["EOSE", id]));
      }),
    );
    await page.route(
      "https://nominatim.openstreetmap.org/**",
      async (route) => {
        lookups++;
        expect(new URL(route.request().url()).searchParams.get("q")).toBe(
          "Utrecht, Netherlands",
        );
        await route.fulfill({
          json: [
            {
              lat: "52.0907",
              lon: "5.1214",
              display_name: "Utrecht, Netherlands",
              address: { country_code: "nl" },
            },
          ],
        });
      },
    );
    await page.route("https://tiles.openfreemap.org/**", (route) =>
      route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
    );
    await page.goto("/dashboard/#editor");
    const form = page.locator("#listing-form");
    await fillPublicationContext(page);
    await form.locator('[name="title"]').fill("Canal property");
    await form.locator('[name="description"]').fill("A canal-side home.");
    await form.locator('[name="location"]').fill("Utrecht, Netherlands");
    expect(lookups).toBe(0);
    await page
      .getByRole("button", { name: "Find on map", exact: true })
      .click();
    await page.locator(".location-matches button").click();
    await expect(form.locator('[name="latitude"]')).toHaveValue("");
    await page.locator("#composer-next").click();
    await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
    await page
      .getByRole("button", { name: "Confirm property location", exact: true })
      .click();
    await expect(form.locator('[name="latitude"]')).toHaveValue("52.090700");
    await expect(form.locator('[name="longitude"]')).toHaveValue("5.121400");
    await expect(form.locator('[name="location_precision"]')).toHaveValue("exact");
    await expect(form.locator('[name="country"]')).toHaveValue("NL");
    await expect(page.locator(".location-status")).toContainText(
      "will be public",
    );
    await page.locator("#composer-next").click();
    await expect(page.locator("[data-publication-review]")).toBeVisible();
    expect(lookups).toBe(1);
    await page.locator("#composer-back").click();
    await form.locator('[name="location"]').fill("Another property");
    await expect(form.locator('[name="latitude"]')).toHaveValue("");
    await expect(form.locator('[name="longitude"]')).toHaveValue("");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
}

test("lookup failure leaves manual coordinates available", async ({ page }) => {
  await page.routeWebSocket(/^wss:/, (socket) =>
    socket.onMessage((raw) => {
      const [type, id] = JSON.parse(String(raw));
      if (type === "REQ") socket.send(JSON.stringify(["EOSE", id]));
    }),
  );
  await page.route("https://nominatim.openstreetmap.org/**", (route) =>
    route.fulfill({ status: 503 }),
  );
  await page.goto("/dashboard/#editor");
  await fillPublicationContext(page);
  await page
    .locator('#listing-form [name="location"]')
    .fill("Utrecht, Netherlands");
  await page.getByRole("button", { name: "Find on map", exact: true }).click();
  await expect(page.locator(".location-status")).toContainText(
    "enter coordinates manually",
  );
  await page.locator('#listing-form [name="latitude"]').fill("52.09");
  await page.locator('#listing-form [name="longitude"]').fill("5.12");
  await expect(page.locator('#listing-form [name="location_precision"]')).toHaveValue("exact");
  await expect(page.locator('#listing-form [name="latitude"]')).toHaveValue(
    "52.09",
  );
});
