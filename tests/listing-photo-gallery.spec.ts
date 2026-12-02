import { expect, test, type Page } from "@playwright/test";

const first = "https://photos.example/first.jpg";
const second = "https://photos.example/second.jpg";
async function mount(page: Page, value: string) {
  await page.route("**/gallery-fixture", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><link rel="stylesheet" href="/assets/css/listing-photo-gallery.css"><form><label>Title<input name="title"></label><label>Image URLs<textarea name="images"></textarea></label><button>Publish</button></form>',
    }),
  );
  await page.route("https://photos.example/**", (route) =>
    route.fulfill({ status: 404 }),
  );
  await page.goto("/gallery-fixture");
  return page.evaluate(async (value) => {
    const { mountExistingPhotos } = await new Function(
      "return import('/src/listing-photo-gallery.ts')",
    )();
    const form = document.querySelector("form")!;
    const images = form.querySelector<HTMLTextAreaElement>('[name="images"]')!;
    images.value = value;
    const events: string[] = [];
    for (const name of ["input", "change", "submit"])
      form.addEventListener(name, (event) => {
        event.preventDefault();
        if (event.target === images || name === "submit") events.push(name);
      });
    Reflect.set(window, "photoEvents", events);
    const api = mountExistingPhotos(form);
    Reflect.set(window, "photoApi", api);
    return Object.keys(api);
  }, value);
}

test("removes only the selected duplicate URL line and emits bubbling input/change, not submit", async ({
  page,
}) => {
  expect(await mount(page, `${first}\n\n  ${second}  \n${first}\n`)).toEqual([
    "refresh",
  ]);
  await expect(
    page.getByRole("button", { name: "Remove photo 3", exact: true }),
  ).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "photoEvents"))).toEqual(
    [],
  );
  await page
    .getByRole("button", { name: "Remove photo 3", exact: true })
    .click();
  await expect(page.locator('[name="images"]')).toHaveValue(
    `${first}\n\n  ${second}  \n`,
  );
  expect(await page.evaluate(() => Reflect.get(window, "photoEvents"))).toEqual(
    ["input", "change"],
  );
  await expect(
    page.getByRole("button", { name: "Remove photo 2", exact: true }),
  ).toBeFocused();
  await expect(page.locator('textarea[name="images"]')).toBeVisible();
});

test("refresh reads restored and pending URLs without rebuilding unchanged previews or disturbing typing", async ({
  page,
}) => {
  await mount(page, first);
  await page.locator('[name="title"]').focus();
  expect(
    await page.evaluate(() => {
      const before = document.querySelector(".listing-photo-card");
      Reflect.get(window, "photoApi").refresh();
      return before === document.querySelector(".listing-photo-card");
    }),
  ).toBe(true);
  await page.locator('[name="title"]').pressSequentially("A home");
  await expect(page.locator('[name="title"]')).toBeFocused();
  await page.evaluate((second) => {
    document.querySelector<HTMLTextAreaElement>('[name="images"]')!.value =
      second;
    Reflect.get(window, "photoApi").refresh();
  }, second);
  await expect(page.locator(".listing-photo-preview img")).toHaveAttribute(
    "src",
    second,
  );
  await page.locator('[name="images"]').fill(`${first}\n${second}`);
  await expect(page.locator(".listing-photo-card")).toHaveCount(2);
  await expect(page.locator('[name="images"]')).toBeFocused();
  await page.evaluate(() => {
    const images =
      document.querySelector<HTMLTextAreaElement>('[name="images"]')!;
    images.value = "";
    images.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(page.locator("[data-existing-photos]")).toBeHidden();
});

for (const width of [390, 1280]) {
  test(`${width}px safe previews, broken placeholders and hostile URL text`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const requests: string[] = [];
    page.on("request", (request) => requests.push(request.url()));
    await mount(
      page,
      `${first}\njavascript:alert(1)\nhttp://unsafe.example/photo.jpg\nhttps://user:pass@unsafe.example/photo.jpg\n<img src=x onerror=alert(1)>`,
    );
    await expect(page.locator(".listing-photo-preview img")).toHaveCount(1);
    await expect(
      page.getByRole("img", { name: "Photo 1", exact: true }),
    ).toBeVisible();
    await expect(
      page.locator(".listing-photo-placeholder:visible"),
    ).toHaveCount(5);
    expect(requests.some((url) => url.includes("unsafe.example"))).toBe(false);
    expect(
      await page
        .locator(".listing-photo-gallery")
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    await page
      .getByRole("button", { name: "Remove photo 5", exact: true })
      .click();
    await expect(page.locator(".listing-photo-card")).toHaveCount(4);
  });
}
