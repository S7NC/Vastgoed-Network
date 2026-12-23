import { expect, test, type Page } from "@playwright/test";
import nl from "../src/locales/nl";
import fr from "../src/locales/fr";
import de from "../src/locales/de";
import {
  articleImage,
  authored,
  renderArticle,
  type ArticleOptions,
} from "./helpers/render-article";

const origin = "http://127.0.0.1:5173";
const articlePath = "/guides/article-fixture/";
const catalogs = { nl, fr, de };
type Language = "en" | keyof typeof catalogs;
const text = (language: Language, source: string) => {
  if (language === "en") return source;
  const catalog: Record<string, string> = catalogs[language];
  expect(Object.hasOwn(catalog, source), `${language}: ${source}`).toBe(true);
  return catalog[source];
};

test.use({ serviceWorkers: "block" });

async function isolate(page: Page, options: ArticleOptions = {}) {
  const writes: string[] = [];
  const socketMessages: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Install before application code. Even an unexpected native submit cannot navigate.
  await page.addInitScript(() => {
    document.addEventListener(
      "submit",
      (event) => event.preventDefault(),
      true,
    );
  });
  await page.context().route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (!["GET", "HEAD"].includes(request.method())) {
      writes.push(`${request.method()} ${url.href}`);
      return route.abort();
    }
    if (url.origin !== origin) return route.abort();
    if (request.isNavigationRequest()) {
      if (url.pathname !== articlePath) return route.abort();
      return route.fulfill({
        contentType: "text/html",
        // Only substitute build entrypoints; all article/UI markup is real HBS output.
        body: renderArticle(options)
          .replace(
            'href="/assets/built/app.css"',
            'href="/assets/css/client.css"',
          )
          .replace('src="/assets/built/app.js"', 'src="/src/app.ts"'),
      });
    }
    if (/^\/content\/images\//.test(url.pathname))
      return route.fulfill({
        contentType: "image/svg+xml",
        body: articleImage,
      });
    return route.continue();
  });
  await page.context().routeWebSocket(/.*/, (socket) => {
    // Neither external relays nor local Vite HMR ever connect to a real server.
    socket.onMessage((raw) => socketMessages.push(String(raw)));
  });
  return () => {
    expect(writes, "No email, analytics or other HTTP writes").toEqual([]);
    expect(
      socketMessages,
      "An editorial page must not publish relay events",
    ).toEqual([]);
    expect(errors).toEqual([]);
  };
}

async function ready(page: Page) {
  await page.goto(`${articlePath}?lang=en`);
  await expect(page.locator(".site-header")).toHaveClass(/navigation-ready/);
  await expect(page.locator("#app")).toHaveCount(0);
  await expect(page.locator("main.article-shell.journal-article")).toHaveCount(
    1,
  );
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  const shell = (await page.locator(".journal-article").boundingBox())!;
  for (const selector of [
    ".article-header",
    ".gh-content",
    ".kg-bookmark-card",
    ".kg-gallery-card",
    ".kg-width-wide",
    ".kg-width-full",
    "#newsletter",
  ]) {
    for (const node of await page
      .locator(`.journal-article ${selector}`)
      .all()) {
      const box = (await node.boundingBox())!;
      expect(box.x, selector).toBeGreaterThanOrEqual(shell.x - 1);
      expect(box.x + box.width, selector).toBeLessThanOrEqual(
        shell.x + shell.width + 1,
      );
    }
  }
}

for (const width of [320, 768, 1280]) {
  test(`${width}px native article handles rich cards, natural hero and responsive newsletter`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const noDelivery = await isolate(page);
    await ready(page);
    const shell = (await page.locator(".journal-article").boundingBox())!;
    expect(shell.width).toBeCloseTo(
      Math.min(1160, width - (width <= 600 ? 32 : 64)),
      0,
    );
    expect(shell.x).toBeCloseTo((width - shell.width) / 2, 0);
    const header = (await page.locator(".article-header").boundingBox())!;
    expect(header.width).toBeCloseTo(Math.min(940, shell.width), 0);
    const reading = (await page
      .locator(".gh-content > p")
      .first()
      .boundingBox())!;
    expect(reading.width).toBeCloseTo(Math.min(700, shell.width), 0);
    for (const wide of await page.locator(".gh-content > .kg-width-wide").all())
      expect((await wide.boundingBox())!.width).toBeCloseTo(
        Math.min(1000, shell.width),
        0,
      );
    expect(
      (await page.locator(".kg-width-full").boundingBox())!.width,
    ).toBeCloseTo(shell.width, 0);
    for (const selector of [".gh-content table", ".gh-content pre"]) {
      const scroll = await page.locator(selector).evaluate((node) => ({
        overflow: getComputedStyle(node).overflowX,
        client: node.clientWidth,
        scroll: node.scrollWidth,
      }));
      expect(["auto", "scroll"]).toContain(scroll.overflow);
      if (selector.endsWith("pre"))
        expect(scroll.scroll).toBeGreaterThan(scroll.client);
    }
    const hero = page.locator(".article-feature > img");
    await expect
      .poll(() =>
        hero.evaluate(
          (node: HTMLImageElement) => node.complete && node.naturalWidth > 0,
        ),
      )
      .toBe(true);
    const image = (await hero.boundingBox())!;
    expect(image.height / image.width).toBeCloseTo(1200 / 1600, 2);
    expect(
      await hero.evaluate((node) => getComputedStyle(node).maxHeight),
    ).toBe("none");
    const newsletter = page.locator("#newsletter");
    expect((await newsletter.boundingBox())!.width).toBeCloseTo(shell.width, 0);
    expect(
      await newsletter.evaluate(
        (node) => getComputedStyle(node).backgroundColor,
      ),
    ).toBe(
      await page.evaluate(() => {
        const probe = document.createElement("span");
        probe.style.color = "var(--sage)";
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      }),
    );
    const copy = (await newsletter.locator(".newsletter-copy").boundingBox())!;
    const signup = (await newsletter
      .locator(".newsletter-signup")
      .boundingBox())!;
    if (width <= 900)
      expect(signup.y).toBeGreaterThanOrEqual(copy.y + copy.height - 1);
    else expect(signup.x).toBeGreaterThanOrEqual(copy.x + copy.width - 1);
    const input = (await newsletter.locator("input").boundingBox())!;
    const submit = (await newsletter.locator('[type="submit"]').boundingBox())!;
    if (width <= 600)
      expect(submit.y).toBeGreaterThanOrEqual(input.y + input.height - 1);
    else expect(submit.x).toBeGreaterThanOrEqual(input.x + input.width - 1);
    await page.locator('.article-toolbar a[href="#newsletter"]').click();
    await expect(page).toHaveURL(
      (url) => url.hash === "#newsletter" && url.pathname === articlePath,
    );
    await expect(newsletter.locator("input")).toBeInViewport();
    await noOverflow(page);
    await newsletter.screenshot({
      path: test.info().outputPath(`article-newsletter-${width}.png`),
    });
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    await page.screenshot({
      path: test.info().outputPath(`article-${width}.png`),
      fullPage: true,
    });
    noDelivery();
  });
}

test("no-image, no-excerpt article wraps an exceptionally long authored title", async ({
  page,
}) => {
  const title = `${"An independent editorial perspective ".repeat(7)}${"LongTitle".repeat(30)}`;
  const noDelivery = await isolate(page, {
    post: { title, feature_image: null, custom_excerpt: null },
  });
  await ready(page);
  await expect(page.locator(".article-feature, .article-deck")).toHaveCount(0);
  await expect(page.locator(".article-header h1")).toHaveText(title);
  for (const width of [320, 768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await noOverflow(page);
  }
  noDelivery();
});

test("locale controls preserve authored content and the actual native form, value and listeners", async ({
  page,
}) => {
  const noDelivery = await isolate(page);
  await ready(page);
  const header = await page.locator(".article-header").innerHTML();
  const body = await page.locator(".gh-content").innerHTML();
  // Editorial controls bearing application-like attributes must remain inert to i18n.
  await page
    .locator(".authored-controls [data-language-select]")
    .selectOption("de");
  await page.locator(".authored-controls [data-language-button]").click();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  const form = page.locator("#newsletter form");
  const email = form.locator("[data-members-email]");
  const submit = form.locator('[type="submit"]');
  const state = await form.evaluateHandle((node) => {
    const form = node as HTMLFormElement;
    const input = form.querySelector<HTMLInputElement>("[data-members-email]")!;
    const state = { form, input, submits: 0, invalids: 0 };
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      state.submits++;
    });
    input.addEventListener("invalid", () => state.invalids++);
    return state;
  });
  await submit.click();
  expect(await state.evaluate((s) => s.submits)).toBe(0);
  expect(
    await email.evaluate(
      (node: HTMLInputElement) => node.validity.valueMissing,
    ),
  ).toBe(true);
  await email.fill("not-an-email");
  await submit.click();
  expect(await state.evaluate((s) => s.submits)).toBe(0);
  expect(
    await email.evaluate(
      (node: HTMLInputElement) => node.validity.typeMismatch,
    ),
  ).toBe(true);
  expect(await state.evaluate((s) => s.invalids)).toBeGreaterThanOrEqual(2);
  await email.fill("reader@example.test");
  await expect(form.locator(".message-success")).toBeHidden();
  await expect(form.locator(".message-error")).toBeHidden();
  for (const language of ["nl", "fr", "de", "en"] as const) {
    await page
      .locator(".site-footer [data-language-select]")
      .selectOption(language);
    await expect(page.locator("html")).toHaveAttribute("lang", language);
    const toolbar = page.locator(".article-toolbar");
    await expect(toolbar).toHaveAttribute(
      "aria-label",
      text(language, "Article navigation"),
    );
    await expect(toolbar.locator('a[href^="/blog/"]')).toContainText(
      text(language, "All articles"),
    );
    await expect(toolbar.locator('a[href^="/blog/"]')).toHaveAttribute(
      "href",
      `/blog/?lang=${language}`,
    );
    await expect(toolbar.locator('a[href="#newsletter"]')).toHaveText(
      text(language, "The Vastgoed edit"),
    );
    await expect(page.locator("#newsletter h2")).toHaveText(
      text(language, "Good places. Fresh perspectives."),
    );
    await expect(
      page.locator("#newsletter .newsletter-copy > p").last(),
    ).toHaveText(
      text(
        language,
        "Property stories, ideas for your next move and what is new at Vastgoed. A fresh perspective, delivered by email.",
      ),
    );
    await expect(form.locator("label")).toHaveText(
      text(language, "Email address"),
    );
    await expect(submit).toHaveText(text(language, "Join the email list"));
    await expect(form.locator(".newsletter-consent")).toHaveText(
      text(
        language,
        "By joining, you agree to receive emails from Vastgoed. Unsubscribe at any time using the link in each email.",
      ),
    );
    expect(await page.locator(".article-header").innerHTML()).toBe(header);
    expect(await page.locator(".gh-content").innerHTML()).toBe(body);
    await expect(page.locator(".article-feature figcaption")).toHaveText(
      authored.feature_image_caption,
    );
    await expect(page.locator(".article-feature img")).toHaveAttribute(
      "alt",
      authored.feature_image_alt,
    );
    expect(
      await state.evaluate(
        (s) =>
          s.form === document.querySelector("#newsletter form") &&
          s.input ===
            document.querySelector("#newsletter [data-members-email]"),
      ),
    ).toBe(true);
    await expect(email).toHaveValue("reader@example.test");
    expect(
      await email.evaluate((node: HTMLInputElement) => node.checkValidity()),
    ).toBe(true);
    await submit.click();
    expect(await state.evaluate((s) => s.submits)).toBe(
      ["nl", "fr", "de", "en"].indexOf(language) + 1,
    );
    await noOverflow(page);
  }
  // Presentation only: Ghost normally owns these classes. No delivery is simulated.
  await state.evaluate((s) => s.form.classList.add("loading"));
  expect(
    await submit.evaluate((node) => Number(getComputedStyle(node).opacity)),
  ).toBeLessThan(1);
  expect(
    await submit.evaluate((node) => getComputedStyle(node).pointerEvents),
  ).toBe("none");
  await state.evaluate((s) => {
    s.form.classList.remove("loading");
    s.form.classList.add("success");
  });
  await expect(form.locator(".message-success")).toBeVisible();
  await expect(form.locator(".message-success")).toHaveText(
    "Check your inbox for an email to confirm your subscription.",
  );
  await expect(form.locator(".message-error")).toBeHidden();
  await state.evaluate((s) => {
    s.form.classList.remove("success");
    s.form.classList.add("error");
    s.form.querySelector("[data-members-error]")!.textContent =
      "Fixture service unavailable";
  });
  await expect(form.locator(".message-error")).toBeVisible();
  await expect(form.locator(".message-error")).toHaveText(
    "Fixture service unavailable",
  );
  await expect(form.locator(".message-success")).toBeHidden();
  await state.dispose();
  noDelivery();
});

for (const state of [
  { name: "member", member: true, copy: "Manage email preferences" },
  { name: "invitation only", inviteOnly: true, copy: "Member account" },
  {
    name: "disabled",
    membersEnabled: false,
    copy: "The email list is not open at the moment. Explore our",
  },
]) {
  test(`${state.name} native membership state remains form-free across locales`, async ({
    page,
  }) => {
    const noDelivery = await isolate(page, state);
    await ready(page);
    const newsletter = page.locator("#newsletter");
    for (const language of ["en", "nl", "fr", "de"] as const) {
      await page
        .locator(".site-footer [data-language-select]")
        .selectOption(language);
      await expect(newsletter).toContainText(text(language, state.copy));
      await expect(
        newsletter.locator("form, input, [data-members-form]"),
      ).toHaveCount(0);
      if (state.name !== "disabled")
        await expect(
          newsletter.locator('a[href="#/portal/account"]'),
        ).toHaveText(text(language, state.copy));
      await noOverflow(page);
    }
    noDelivery();
  });
}
