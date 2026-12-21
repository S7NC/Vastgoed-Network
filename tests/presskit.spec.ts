import { expect, test } from "@playwright/test";

for (const width of [390, 1280]) {
  test(`${width}px presskit previews, usable downloads and footer navigation`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/*", (route) => {
      if (new URL(route.request().url()).origin === "http://127.0.0.1:5173")
        return route.continue();
      return route.abort();
    });
    const response = await page.goto("/presskit/");
    expect(response?.status()).toBe(200);
    await expect(
      page.getByRole("heading", { level: 1, name: "Presskit", exact: true }),
    ).toBeVisible();
    const main = page.getByRole("main");
    await expect(main).toContainText(/mission/i);
    for (const surface of ["light", "dark"]) {
      const specimen = main.locator(`.presskit-specimen-${surface}`);
      const preview = specimen.locator('img[src$="Vastgoed.net.svg"]');
      await expect(preview).toBeVisible();
      await expect(preview).toHaveCSS(
        "filter",
        surface === "dark" ? "brightness(0) invert(1)" : "none",
      );
      await expect
        .poll(() =>
          preview.evaluate(
            (img: HTMLImageElement) => img.complete && img.naturalWidth > 0,
          ),
        )
        .toBe(true);
      const box = (await preview.boundingBox())!;
      expect(box.width / box.height).toBeCloseTo(2058 / 362, 2);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      const download = specimen.locator(
        'a[download="Vastgoed.net.svg"][href$="Vastgoed.net.svg"]',
      );
      await expect(download).toBeVisible();
      await expect(download).toHaveAccessibleName(/\S/);
      const asset = await request.get((await download.getAttribute("href"))!);
      expect(asset.ok()).toBe(true);
      expect(asset.headers()["content-type"]).toMatch(/image\/svg\+xml/);
      const svg = await asset.text();
      expect(svg).toMatch(/<svg\b/);
      expect(svg).toContain('viewBox="65 223 2058 362"');
      expect(svg).toMatch(/<path\b/);
    }
    const zip = main.locator('a[download][href$=".zip"]');
    await expect(zip).toBeVisible();
    await expect(zip).toHaveAccessibleName(/\S/);
    const archive = await request.get((await zip.getAttribute("href"))!);
    expect(archive.ok()).toBe(true);
    const bytes = await archive.body();
    expect(bytes.length).toBeGreaterThan(22);
    expect([...bytes.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
    expect(bytes.includes(Buffer.from("Vastgoed.net.svg"))).toBe(true);
    expect(bytes.includes(Buffer.from("copperplate/"))).toBe(false);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    const footerLink = page.locator('.site-footer a[href="/presskit/"]');
    await expect(footerLink).toHaveAccessibleName(/presskit/i);
    await footerLink.click();
    await expect(page).toHaveURL("http://127.0.0.1:5173/presskit/");
    await expect(
      page.getByRole("heading", { level: 1, name: "Presskit", exact: true }),
    ).toBeVisible();
  });
}
