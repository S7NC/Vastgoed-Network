import { expect, test, type Locator, type Page } from "@playwright/test";

const origin = "http://127.0.0.1:5173";
const artwork = "/assets/images/Vastgoed.net.svg";

async function offline(page: Page) {
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    if (url.href === "https://tiles.openfreemap.org/styles/positron") {
      return route.fulfill({
        json: { version: 8, sources: {}, layers: [] },
      });
    }
    return route.abort();
  });
  await page.routeWebSocket(/^wss?:\/\//, (socket) => {
    socket.onMessage((raw) => {
      const [type, id] = JSON.parse(String(raw));
      if (type === "REQ") socket.send(JSON.stringify(["EOSE", id]));
    });
  });
}

async function brand(link: Locator, width: number, ink = "dark") {
  await expect(link).toBeVisible();
  await link.scrollIntoViewIfNeeded();
  await expect(link).toHaveAttribute("href", "/");
  await expect(link).toHaveAccessibleName("Vastgoed.net - Home");
  await expect(
    link.locator(".brand-symbol, .brand-name, .brand-suffix, span"),
  ).toHaveCount(0);
  await expect(link.locator("img.brand-wordmark")).toHaveCount(2);
  for (const variant of ["dark", "light"]) {
    const image = link.locator(`img.brand-wordmark.brand-ink-${variant}`);
    await expect(image).toHaveAttribute("src", artwork);
    await expect(image).toHaveAttribute("width", "2058");
    await expect(image).toHaveAttribute("height", "362");
    await expect(image).toHaveCSS(
      "filter",
      variant === "light" ? "brightness(0) invert(1)" : "none",
    );
    await expect
      .poll(() =>
        image.evaluate(
          (img: HTMLImageElement) =>
            img.complete && img.naturalWidth > 0 && img.naturalHeight > 0,
        ),
      )
      .toBe(true);
    if (variant === ink) await expect(image).toBeVisible();
    else await expect(image).toBeHidden();
  }
  const image = link.locator(`.brand-ink-${ink}`);
  const box = (await image.boundingBox())!;
  expect(box.width).toBeCloseTo(width, 1);
  expect(box.height).toBeCloseTo((width * 362) / 2058, 1);
  const linkBox = (await link.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(linkBox.x - 1);
  expect(box.y).toBeGreaterThanOrEqual(linkBox.y - 1);
  expect(box.x + box.width).toBeLessThanOrEqual(linkBox.x + linkBox.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(
    linkBox.y + linkBox.height + 1,
  );
  expect(
    await image.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      for (
        let parent = element.parentElement;
        parent;
        parent = parent.parentElement
      ) {
        const style = getComputedStyle(parent);
        const bounds = parent.getBoundingClientRect();
        if (
          /(hidden|clip|auto|scroll)/.test(style.overflowX) &&
          (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)
        )
          return true;
        if (
          /(hidden|clip|auto|scroll)/.test(style.overflowY) &&
          (rect.top < bounds.top - 1 || rect.bottom > bounds.bottom + 1)
        )
          return true;
      }
      return false;
    }),
  ).toBe(false);
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
}

for (const viewport of [390, 1280]) {
  const logoWidth = viewport <= 800 ? 155 : 190;
  test(`${viewport}px local artwork, home destinations and theme-stable geometry`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport, height: 900 });
    await offline(page);
    await page.goto("/");
    const header = page.locator(".site-header .wordmark");
    await brand(header, logoWidth);
    await expect(
      page.locator('.site-header a[href*="vastgoed.org"]'),
    ).toHaveCount(0);
    await expect(page.locator(".site-header .domain-switch")).toHaveCount(0);
    await expect(page.locator('a.wordmark[href*="vastgoed.org"]')).toHaveCount(
      0,
    );
    const initialLink = await header.boundingBox();
    const initialImage = await header.locator(".brand-ink-dark").boundingBox();
    expect(initialImage!.x).toBeCloseTo(viewport <= 800 ? 16 : 32, 0);
    await brand(page.locator(".site-footer .wordmark"), logoWidth, "light");
    await page.locator(".site-footer").evaluate((element) => {
      element.setAttribute("data-brand-theme", "light");
    });
    await brand(page.locator(".site-footer .wordmark"), logoWidth);
    await expect(
      page.locator(".site-footer select[data-language-select]"),
    ).toHaveCSS("color", "rgb(23, 62, 53)");
    await expect(
      page.locator(".site-footer select[data-language-select]"),
    ).toHaveCSS("color-scheme", "light");
    await page.locator(".site-footer").evaluate((element) => {
      element.removeAttribute("data-brand-theme");
    });
    expect(
      (await page
        .locator(".site-footer .wordmark .brand-ink-light")
        .boundingBox())!.x,
    ).toBeCloseTo(initialImage!.x, 0);
    await noOverflow(page);

    // Preview only the logo's ink override, not a whole-application dark theme.
    for (const target of ["body", ".site-header"]) {
      await page.locator(target).evaluate((element) => {
        element.setAttribute("data-brand-theme", "dark");
        (element as HTMLElement).style.backgroundColor = "#1f211d";
      });
      await brand(header, logoWidth, "light");
      expect(await header.boundingBox()).toEqual(initialLink);
      expect(await header.locator(".brand-ink-light").boundingBox()).toEqual(
        initialImage,
      );
      await page.locator(target).evaluate((element) => {
        element.removeAttribute("data-brand-theme");
        (element as HTMLElement).style.removeProperty("background-color");
      });
      await brand(header, logoWidth);
    }

    await page.goto("/search/");
    await expect(page.locator('a.wordmark:not([href="/"])')).toHaveCount(0);
    await page.locator(".site-header .wordmark").click();
    await expect(page).toHaveURL(`${origin}/`);
    await page.goto("/dashboard/#editor");
    await expect(page.locator("#listing-form")).toBeVisible();
    const dashboard = page.locator(
      viewport <= 800
        ? ".client-mobile-bar .wordmark"
        : ".client-sidebar .wordmark",
    );
    await brand(dashboard, logoWidth);
    await dashboard.evaluate((element) => {
      element.parentElement!.setAttribute("data-brand-theme", "dark");
    });
    await brand(dashboard, logoWidth, "light");
    await dashboard.evaluate((element) => {
      element.parentElement!.removeAttribute("data-brand-theme");
    });
    await expect(page.locator('a.wordmark:not([href="/"])')).toHaveCount(0);
    if (viewport <= 800) {
      await page.locator("#client-menu").click();
      await brand(page.locator(".client-sidebar .wordmark"), logoWidth);
      await page.locator("#client-close").click();
    }
    await noOverflow(page);
    await dashboard.click();
    await expect(page).toHaveURL(`${origin}/`);
  });
}

test("wordmark has visible keyboard focus and localized home names", async ({
  page,
}) => {
  await offline(page);
  await page.goto("/");
  const header = page.locator(".site-header .wordmark");
  for (let attempt = 0; attempt < 20; attempt++) {
    await page.keyboard.press("Tab");
    if (await header.evaluate((element) => element === document.activeElement))
      break;
  }
  await expect(header).toBeFocused();
  expect(
    await header.evaluate((element) => {
      const style = getComputedStyle(element);
      return (
        element.matches(":focus-visible") &&
        ((style.outlineStyle !== "none" &&
          parseFloat(style.outlineWidth) > 0 &&
          style.outlineColor !== "transparent") ||
          style.boxShadow !== "none")
      );
    }),
  ).toBe(true);
  for (const [language, home] of [
    ["nl", "Startpagina"],
    ["fr", "Accueil"],
    ["de", "Startseite"],
    ["en", "Home"],
  ]) {
    await page
      .locator(".site-footer [data-language-select]")
      .selectOption(language);
    await expect(header).toHaveAccessibleName(`Vastgoed.net - ${home}`);
    await expect(page.locator(".site-footer .wordmark")).toHaveAccessibleName(
      `Vastgoed.net - ${home}`,
    );
    const destination = new URL(
      (await header.getAttribute("href"))!,
      page.url(),
    );
    expect(destination.origin).toBe(origin);
    expect(destination.pathname).toBe("/");
  }
});

for (const width of [800, 801]) {
  test(`${width}px header wordmark honors the 800px breakpoint`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await offline(page);
    await page.goto("/");
    await brand(
      page.locator(".site-header .wordmark"),
      width <= 800 ? 155 : 190,
    );
    await noOverflow(page);
  });
}

test.describe("static preview without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("ships local header/footer artwork and social metadata before startup", async ({
    page,
  }) => {
    await offline(page);
    const response = await page.goto("/");
    const head = (await response!.text()).split("</head>")[0];
    expect(head.match(/<title>/g)).toHaveLength(1);
    expect(head).toContain(
      "<title>Vastgoed.net | Find and publish property for free</title>",
    );
    expect(head.match(/name="description"/g)).toHaveLength(1);
    expect(head).not.toMatch(/Thoughts|@ghost|default[-_]image/i);
    await brand(page.locator(".site-header .wordmark"), 190);
    await brand(page.locator(".site-footer .wordmark"), 190, "light");
    for (const key of ["og:image", "twitter:image"]) {
      const selector = key.startsWith("og:")
        ? `meta[property="${key}"]`
        : `meta[name="${key}"]`;
      await expect(page.locator(selector)).toHaveCount(1);
      await expect(page.locator(selector)).toHaveAttribute(
        "content",
        "https://vastgoed.net/assets/images/social-preview.png",
      );
    }
    await expect(
      page.locator('meta[property="og:image:width"]'),
    ).toHaveAttribute("content", "1200");
    await expect(
      page.locator('meta[property="og:image:height"]'),
    ).toHaveAttribute("content", "630");
    await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
      "href",
      "/assets/images/favicon.svg",
    );
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
      "href",
      "/assets/images/apple-touch-icon.png",
    );
    await expect(page.locator("#app")).toContainText("Loading property search");
  });
});
