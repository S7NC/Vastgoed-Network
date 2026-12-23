import { expect, test, type Page } from "@playwright/test";
import nl from "../src/locales/nl";
import fr from "../src/locales/fr";
import de from "../src/locales/de";
import { createThemeRenderer } from "./helpers/render-theme";

const origin = "http://127.0.0.1:5173";
const catalogs = { en: {}, nl, fr, de };
type Language = keyof typeof catalogs;
const text = (language: Language, source: string) =>
  (catalogs[language] as Record<string, string>)[source] ?? source;
const emptyBlog = "There are no journal articles published yet.";
const planNotice =
  "Free publishing is available today. Paid subscriptions, billing, and persistent-listing benefits are not active yet. Registering interest only opens an email; current publishing and retention behavior is unchanged.";
const persistenceNotice =
  "Publish for free, or choose a paid plan for persistent listing storage and relay allowlist access for your publishing identity. These benefits are planned, not active yet. No expiry period for free listings has been set.";

async function isolate(page: Page, ghost = false, articles = false) {
  const http: { url: string; method: string }[] = [];
  const messages: string[] = [];
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const renderer = createThemeRenderer();
  renderer.hbs.registerHelper("url", function (this: { url: string }) {
    return this.url;
  });
  renderer.hbs.registerHelper("excerpt", function (this: { excerpt: string }) {
    return this.excerpt;
  });
  renderer.hbs.registerHelper("post_class", () => "post");
  renderer.hbs.registerHelper("primary_tag", function (this: unknown, options) {
    return options.inverse(this);
  });
  // Native Ghost pagination output, with all destinations kept on the local server.
  renderer.hbs.registerHelper(
    "pagination",
    (options) =>
      new renderer.hbs.SafeString(
        options.data.root.secondPage
          ? '<nav class="pagination" aria-label="Pagination"><a class="newer-posts" href="/blog/">Newer posts</a></nav>'
          : '<nav class="pagination" aria-label="Pagination"><a class="older-posts" href="/blog/page/2/">Older posts</a></nav>',
      ),
  );
  await page.route("**/*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    http.push({ url: url.href, method: request.method() });
    if (url.origin !== origin || !["GET", "HEAD"].includes(request.method()))
      return route.abort();
    if (ghost && request.isNavigationRequest()) {
      const template =
        url.pathname === "/advertising/"
          ? "advertising"
          : url.pathname === "/guides/"
            ? "guides"
            : /^\/blog\/(?:page\/2\/)?$/.test(url.pathname)
              ? "index"
              : null;
      if (!template) return route.abort();
      const secondPage = url.pathname === "/blog/page/2/";
      const html = renderer.render(
        template,
        {
          requestBase: "",
          canonical: `${origin}${url.pathname}`,
          secondPage,
          posts: articles
            ? [
                {
                  title: secondPage ? "Earlier field report" : "How it works",
                  excerpt: "An independent publisher's perspective.",
                  url: secondPage ? "/earlier-report/" : "/field-report/",
                },
              ]
            : [],
        },
        { site: { url: origin, title: "Vastgoed.net", locale: "en" } },
      );
      return route.fulfill({
        contentType: "text/html",
        // Exercise the current client on native markup without requiring a build.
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
    // Intercept both ws and wss, including Vite HMR; never connect to a real relay.
    socket.onMessage((raw) => {
      messages.push(String(raw));
      const message = JSON.parse(String(raw));
      if (message[0] === "REQ")
        socket.send(JSON.stringify(["EOSE", message[1]]));
    });
  });
  return () => {
    expect(
      http.filter(({ method }) => !["GET", "HEAD"].includes(method)),
    ).toEqual([]);
    expect(
      http.filter(({ url }) => /checkout|stripe|billing/i.test(url)),
    ).toEqual([]);
    expect(
      http.filter(({ url }) =>
        /minibits\.cash|lnurl|boost-payments|\/src\/boosts\.ts/i.test(url),
      ),
    ).toEqual([]);
    expect(
      messages.filter((message) => {
        const type = JSON.parse(message)[0];
        return type && !["REQ", "CLOSE"].includes(type);
      }),
    ).toEqual([]);
    expect(errors).toEqual([]);
  };
}

async function openMenu(page: Page) {
  await expect(page.locator(".site-header")).toHaveClass(/navigation-ready/);
  const toggle = page.locator("#site-menu-toggle");
  if (
    (await toggle.isVisible()) &&
    (await toggle.getAttribute("aria-expanded")) !== "true"
  )
    await toggle.click();
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
}

async function advertising(page: Page, language: Language) {
  const main = page.locator("main.advertising-page");
  const bounds = (await main.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(bounds.width).toBeLessThanOrEqual(1080);
  expect(
    Math.abs(bounds.x - (viewport.width - bounds.width) / 2),
  ).toBeLessThanOrEqual(1);
  await expect(main.getByRole("heading", { level: 1 })).toHaveText(
    text(language, "A little more spotlight."),
  );
  const heading = main.getByRole("heading", { level: 1 });
  const headingBounds = (await heading.boundingBox())!;
  expect(Math.abs(headingBounds.width - bounds.width)).toBeLessThanOrEqual(1);
  if (viewport.width >= 1280) {
    const lines = await heading.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length;
    });
    expect(lines).toBe(1);
  }
  await expect(main.locator("#advertising-status")).toHaveText(
    text(language, "Monthly plans coming soon"),
  );
  await expect(main.locator(".advertising-notice p")).toHaveText(
    text(language, planNotice),
  );
  const plans = main.locator("[data-advertising-tier]");
  await expect(plans).toHaveCount(4);
  const free = main.locator('[data-advertising-tier="free"]');
  await expect(free).toHaveRole("article");
  await expect(free.getByRole("heading", { level: 3 })).toHaveText(
    text(language, "Free"),
  );
  await expect(free.locator(".advertising-price strong")).toHaveText("\u20ac0");
  await expect(free.locator(".advertising-price span")).toHaveText(
    text(language, "EUR / month"),
  );
  await expect(free).toHaveAttribute("data-planned-persistence", "false");
  await expect(free).toHaveAttribute("data-planned-featured-credits", "0");
  await expect(free.getByRole("listitem")).toHaveText([
    text(language, "Free basic publishing"),
    text(language, "No subscription required"),
    text(language, "Persistent listings not included"),
  ]);
  const publish = free.getByRole("link", {
    name: text(language, "Publish for free"),
    exact: true,
  });
  await expect(publish).toBeVisible();
  const publishURL = new URL((await publish.getAttribute("href"))!, origin);
  expect(publishURL.origin).toBe(origin);
  expect(publishURL.pathname).toBe("/dashboard/");
  expect(publishURL.hash).toBe("#editor");
  expect(publishURL.searchParams.get("lang")).toBe(language);
  for (const [tier, name, price, limit, credits, allowance, creditText] of [
    [
      "starter",
      "Starter",
      "5",
      "5",
      "1",
      "5 listings",
      "1 featured credit per month",
    ],
    [
      "professional",
      "Professional",
      "25",
      "50",
      "5",
      "50 listings",
      "5 featured credits per month",
    ],
    [
      "premium",
      "Premium",
      "100",
      "unlimited",
      "20",
      "Unlimited listings",
      "20 featured credits per month",
    ],
  ]) {
    const plan = main.locator(`[data-advertising-tier="${tier}"]`);
    await expect(plan).toHaveRole("article");
    await expect(plan.getByRole("heading", { level: 3 })).toHaveText(
      text(language, name),
    );
    await expect(plan.locator(".advertising-price")).toBeVisible();
    await expect(plan.locator(".advertising-price strong")).toHaveText(
      `\u20ac${price}`,
    );
    await expect(plan.locator(".advertising-price span")).toHaveText(
      text(language, "EUR / month"),
    );
    await expect(plan).toHaveAttribute("data-planned-listing-limit", limit);
    await expect(plan).toHaveAttribute(
      "data-planned-featured-credits",
      credits,
    );
    await expect(plan).toHaveAttribute("data-planned-relay-access", "true");
    await expect(plan).toHaveAttribute("data-planned-persistence", "true");
    for (const feature of [
      allowance,
      creditText,
      "Relay allowlist access",
      "Persistent listings",
    ])
      await expect(
        plan.getByRole("listitem").filter({ hasText: text(language, feature) }),
      ).toHaveCount(1);
    const interest = plan.getByRole("link", {
      name: text(language, "Register interest"),
      exact: true,
    });
    await expect(interest).toBeVisible();
    const mail = new URL((await interest.getAttribute("href"))!);
    expect(mail.protocol).toBe("mailto:");
    expect(mail.pathname).toBe("support@vastgoed.net");
    expect(mail.searchParams.get("subject")).toBe(`${name} plan interest`);
    await expect(
      plan.locator("form, input, button, [data-members-plan]"),
    ).toHaveCount(0);
  }
  await expect(
    main.getByRole("link", {
      name: text(language, "Register interest"),
      exact: true,
    }),
  ).toHaveCount(3);
  await expect(main.locator(".advertising-plan-notes")).toContainText(
    text(language, persistenceNotice),
  );
  await expect(main.locator(".advertising-plan-notes")).toContainText(
    text(
      language,
      "One featured credit promotes one listing for seven days. Eligible listings rotate through available promotional placements; a fixed position is not guaranteed.",
    ),
  );
  const campaign = main.locator(".advertising-campaign");
  const contact = campaign.getByRole("link", {
    name: text(language, "Contact us"),
    exact: true,
  });
  const mail = new URL((await contact.getAttribute("href"))!);
  expect(mail.protocol).toBe("mailto:");
  expect(mail.pathname).toBe("support@vastgoed.net");
  expect(mail.searchParams.get("subject")).toBe("Custom promotional campaign");
  await expect(
    campaign.getByRole("link", { name: "support@vastgoed.net" }),
  ).toHaveAttribute("href", "mailto:support@vastgoed.net");
  const plansBox = (await main.locator(".advertising-plans").boundingBox())!;
  const boosts = main.getByRole("region", {
    name: text(language, "Give your listing a lift."),
  });
  await expect(boosts).toBeVisible();
  await expect(boosts).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect(boosts).toHaveCSS("border-radius", "0px");
  await expect(boosts.locator(".advertising-boost-live")).toHaveText(
    text(language, "Live now"),
  );
  await expect(boosts.locator(".advertising-boost-intro")).toHaveText(
    text(
      language,
      "Listing boosts are live. Anyone can sponsor an active listing with a one-off Bitcoin Lightning payment. No monthly subscription required.",
    ),
  );
  await expect(boosts.locator("[data-boost-hours]")).toHaveCount(3);
  for (const [hours, sats, duration, display] of [
    ["1", "100", "1 hour", "100"],
    ["24", "2400", "1 day", "2,400"],
    ["168", "16800", "1 week", "16,800"],
  ]) {
    const price = boosts.locator(`[data-boost-hours="${hours}"]`);
    await expect(price).toHaveAttribute("data-boost-sats", sats);
    await expect(price.locator("dt")).toHaveText(text(language, duration));
    await expect(price.locator("dd strong")).toHaveText(display);
    await expect(price.locator("dd span")).toHaveText("sats");
  }
  await expect(boosts.locator(".advertising-boost-overlap")).toHaveText(
    text(
      language,
      "Payments during an active boost are donations, not extensions.",
    ),
  );
  await expect(boosts).toContainText(
    text(
      language,
      "One-off boosts are separate from monthly plans and featured credits. They do not include persistent listing storage or relay allowlist access.",
    ),
  );
  const boostLink = boosts.getByRole("link", {
    name: text(language, "Boost a listing now"),
    exact: true,
  });
  await expect(boostLink).toHaveAttribute("href", `/search/?lang=${language}`);
  await expect(boostLink).not.toHaveClass(/\bbutton\b/);
  await expect(
    boosts.locator("button, form, [data-boost-address]"),
  ).toHaveCount(0);
  const boostsBox = (await boosts.boundingBox())!;
  const noticeBox = (await main.locator(".advertising-notice").boundingBox())!;
  expect(boostsBox.y + boostsBox.height).toBeLessThanOrEqual(noticeBox.y + 1);
  expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(plansBox.y + 1);
  const campaignBox = (await campaign.boundingBox())!;
  expect(campaignBox.y).toBeGreaterThanOrEqual(
    plansBox.y + plansBox.height - 1,
  );
  await expect(
    main.locator(
      'form, [data-members-plan], [href*="checkout"], [href^="#/portal"]',
    ),
  ).toHaveCount(0);

  // Let client handlers run, but do not launch the operating system's mail client.
  await main.evaluate((node) => {
    node.addEventListener("click", (event) => {
      if ((event.target as Element).closest('a[href^="mailto:"]'))
        event.preventDefault();
    });
  });
  for (const link of await main.locator('a[href^="mailto:"]').all())
    await link.click();
  await expect(page).toHaveURL((url) => url.pathname === "/advertising/");
  await noOverflow(page);
}

for (const { width, ghost, language } of [
  { width: 320, ghost: false, language: "en" },
  { width: 390, ghost: false, language: "en" },
  { width: 768, ghost: false, language: "en" },
  { width: 1280, ghost: false, language: "en" },
  { width: 1920, ghost: false, language: "en" },
  { width: 1280, ghost: true, language: "nl" },
  { width: 1920, ghost: true, language: "nl" },
] as const) {
  test(`${width}px ${ghost ? "Ghost" : "preview"} ${language} Advertising has free publishing and planned paid persistence`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const noDelivery = await isolate(page, ghost);
    await page.goto(`/advertising/?lang=${language}`);
    await expect(page.locator("#app")).toHaveCount(ghost ? 0 : 1);
    await expect(page.locator("html")).toHaveAttribute("lang", language);
    await advertising(page, language);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    await page.screenshot({
      path: test.info().outputPath("advertising.png"),
      fullPage: true,
    });
    await openMenu(page);
    await expect(page.locator('.primary-nav [aria-current="page"]')).toHaveText(
      text(language, "Advertising"),
    );
    await expect(
      page.locator('.primary-nav a[href^="/blog/"]'),
    ).toHaveAttribute("href", `/blog/?lang=${language}`);
    noDelivery();
  });
}

test("Free advertising tier opens the publishing editor without a subscription", async ({
  page,
}) => {
  const noDelivery = await isolate(page);
  await page.goto("/advertising/?lang=en");
  await page
    .locator('[data-advertising-tier="free"]')
    .getByRole("link", { name: "Publish for free", exact: true })
    .click();
  await expect(page).toHaveURL(`${origin}/dashboard/?lang=en#editor`);
  await expect(page.locator("#listing-form")).toBeVisible();
  noDelivery();
});

for (const { width, ghost, language } of [
  { width: 390, ghost: false, language: "en" },
  { width: 390, ghost: false, language: "nl" },
  { width: 1280, ghost: true, language: "fr" },
  { width: 1280, ghost: true, language: "de" },
] as const) {
  test(`${width}px ${ghost ? "Ghost" : "preview"} ${language} Library empty state links to the separate guide with FAQ and newsletter`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const noDelivery = await isolate(page, ghost);
    await page.goto(`/blog/?lang=${language}`);
    await expect(page.locator("#app")).toHaveCount(ghost ? 0 : 1);
    const blog = page.locator("main.blog-page");
    await expect(blog.getByRole("heading", { level: 1 })).toHaveText(
      text(language, "Library"),
    );
    await expect(blog).toHaveAccessibleName(text(language, "Library"));
    await expect(page).toHaveTitle("Library | Vastgoed.net");
    const footerLink = page.locator('.site-footer a[href^="/blog/"]');
    await expect(footerLink).toHaveAccessibleName(text(language, "Library"));
    await expect(footerLink).toHaveAttribute("href", `/blog/?lang=${language}`);
    const empty = blog.getByText(text(language, emptyBlog), { exact: true });
    await expect(empty).toBeVisible();
    expect(
      await empty.evaluate((node) => node.closest(".guide-grid")),
    ).toBeNull();
    await expect(
      blog.locator(".guide-grid, .guide-card, #newsletter, .how-faq"),
    ).toHaveCount(0);
    await noOverflow(page);
    await openMenu(page);
    await expect(page.locator('.primary-nav [aria-current="page"]')).toHaveText(
      text(language, "Library"),
    );
    await expect(
      page.locator('.primary-nav a[href^="/advertising/"]'),
    ).toHaveAttribute("href", `/advertising/?lang=${language}`);
    if (width <= 1100) await page.keyboard.press("Escape");
    const guide = blog.getByRole("link", {
      name: text(language, "Explore our getting-started guide."),
      exact: true,
    });
    await expect(guide).toHaveAttribute("href", `/guides/?lang=${language}`);
    await guide.click();
    await expect(page).toHaveURL(`${origin}/guides/?lang=${language}`);
    const how = page.locator("main.how-it-works");
    await expect(how.getByRole("heading", { level: 1 })).toHaveText(
      text(language, "How Vastgoed works"),
    );
    await expect(how.locator(".how-faq details")).toHaveCount(4);
    await how.locator(".how-faq summary").first().click();
    await expect(how.locator(".how-faq details").first()).toHaveAttribute(
      "open",
      "",
    );
    await expect(how.locator("#newsletter")).toBeVisible();
    await expect(how.locator(".guide-grid, .guide-card")).toHaveCount(0);
    await expect(how).not.toContainText(text(language, emptyBlog));
    await expect(page.locator('.primary-nav [aria-current="page"]')).toHaveText(
      text(language, "How it works"),
    );
    await noOverflow(page);
    noDelivery();
  });
}

test("Ghost Library pagination keeps Library active and editorial cards literal while UI switches language", async ({
  page,
}) => {
  const noDelivery = await isolate(page, true, true);
  await page.goto("/blog/?lang=de");
  const cards = page.locator(".guide-grid .guide-card");
  await expect(cards.locator("h2")).toHaveText("How it works");
  await expect(cards.locator("h2 a")).toHaveAttribute("href", "/field-report/");
  await expect(page.locator("main.blog-page")).not.toContainText(emptyBlog);
  const next = page.locator('.pagination a[href^="/blog/page/2/"]');
  await expect(next).toHaveAttribute("href", "/blog/page/2/?lang=de");
  await next.click();
  await expect(page).toHaveURL(`${origin}/blog/page/2/?lang=de`);
  await expect(cards.locator("h2")).toHaveText("Earlier field report");
  await expect(page.locator('.primary-nav [aria-current="page"]')).toHaveText(
    text("de", "Library"),
  );
  const previous = page.locator('.pagination a[href^="/blog/"]');
  await expect(previous).toHaveAttribute("href", "/blog/?lang=de");
  await previous.click();
  await expect(cards.locator("h2")).toHaveText("How it works");
  await page.locator(".site-footer [data-language-select]").selectOption("fr");
  await expect(page.locator("main.blog-page h1")).toHaveText(
    text("fr", "Library"),
  );
  await expect(page.locator('.primary-nav [aria-current="page"]')).toHaveText(
    text("fr", "Library"),
  );
  await expect(cards.locator("h2")).toHaveText("How it works");
  await expect(page.locator("main.blog-page > header .muted")).toHaveText(
    text("fr", "Guides, ideas, and perspectives on open real estate."),
  );
  await noOverflow(page);
  noDelivery();
});

test("mobile preview translates Library empty state and pricing when the language changes", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 900 });
  const noDelivery = await isolate(page);
  await page.goto("/blog/?lang=de");
  for (const language of ["de", "nl"] as const) {
    await page
      .locator(".site-footer [data-language-select]")
      .selectOption(language);
    await expect(page.locator("main.blog-page h1")).toHaveText(
      text(language, "Library"),
    );
    const empty = page
      .locator("main.blog-page")
      .getByText(text(language, emptyBlog), { exact: true });
    await expect(empty).toBeVisible();
    expect(
      await empty.evaluate((node) => node.closest(".guide-grid")),
    ).toBeNull();
  }
  await openMenu(page);
  await page.locator('.primary-nav a[href^="/advertising/"]').click();
  await expect(page).toHaveURL(`${origin}/advertising/?lang=nl`);
  for (const language of ["fr", "de"] as const) {
    await page
      .locator(".site-footer [data-language-select]")
      .selectOption(language);
    await advertising(page, language);
  }
  noDelivery();
});

for (const { width, ghost } of [
  { width: 320, ghost: false },
  { width: 768, ghost: false },
  { width: 1280, ghost: true },
]) {
  test(`${width}px ${ghost ? "Ghost" : "preview"} guide compares publishing models above infrastructure`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const noDelivery = await isolate(page, ghost);
    await page.goto("/guides/?lang=en");
    const comparison = page.locator("#publishing-models");
    await expect(comparison).toBeVisible();
    await expect(comparison).toHaveRole("region");
    await expect(comparison).toHaveAccessibleName(
      "Your property. A different kind of network.",
    );
    await expect(comparison.locator("figure")).toHaveCount(2);
    await expect(comparison.locator("svg")).toHaveCount(2);
    await expect(comparison.getByRole("img")).toHaveCount(0);
    await expect(comparison.locator("figure h3")).toHaveText([
      "A closed platform",
      "An open network",
    ]);
    await expect(comparison.locator(".how-model-benefits strong")).toHaveText([
      "Pay to publish",
      "Free basic publishing",
    ]);
    const note =
      "Conceptual comparison. Vastgoed currently reads and publishes listings through its own relay. Persistent listings are planned for paid plans only. Optional promotion and provider services may have fees.";
    await expect(comparison.locator(".how-model-note")).toHaveText(note);
    const bounds = (await comparison.boundingBox())!;
    const heading = comparison.locator("h2");
    await expect(heading).toHaveCSS("text-align", "center");
    expect((await heading.boundingBox())!.width).toBeCloseTo(bounds.width, 0);
    const steps = (await page.locator(".how-steps").boundingBox())!;
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(steps.y);
    const infrastructure = (await page
      .locator("#infrastructure")
      .boundingBox())!;
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(infrastructure.y);
    const figures = await comparison.locator("figure").all();
    const left = (await figures[0].boundingBox())!;
    const right = (await figures[1].boundingBox())!;
    if (width <= 700)
      expect(right.y).toBeGreaterThanOrEqual(left.y + left.height);
    else {
      expect(right.y).toBe(left.y);
      expect(right.x).toBeGreaterThanOrEqual(left.x + left.width);
    }
    await noOverflow(page);
    await page.screenshot({
      path: test.info().outputPath("publishing-models.png"),
      fullPage: true,
    });
    if (width === 1280) {
      for (const language of ["nl", "fr", "de"] as const) {
        await page
          .locator(".site-footer [data-language-select]")
          .selectOption(language);
        await expect(comparison.locator("h2")).toHaveText(
          text(language, "Your property. A different kind of network."),
        );
        if (language === "nl") {
          expect(
            await heading.evaluate((node) => {
              const range = document.createRange();
              range.selectNodeContents(node);
              return range.getClientRects().length;
            }),
          ).toBe(1);
        }
        await expect(comparison.locator("figure h3")).toHaveText([
          text(language, "A closed platform"),
          text(language, "An open network"),
        ]);
        await expect(
          comparison.locator(".how-model-benefits strong"),
        ).toHaveText([
          text(language, "Pay to publish"),
          text(language, "Free basic publishing"),
        ]);
        await expect(comparison.locator(".how-model-note")).toHaveText(
          text(language, note),
        );
        await expect(comparison.locator("#how-model-no-blockchain")).toHaveText(
          text(language, "Open relays. No blockchain."),
        );
        await expect(comparison.locator(".how-model-explainer p")).toHaveText([
          text(
            language,
            "Publishing uses signed messages on Nostr relays, not blockchain transactions. No cryptocurrency is needed for basic publishing.",
          ),
          text(
            language,
            "Optional Bitcoin Lightning boosts are a separate paid promotion feature.",
          ),
        ]);
        await noOverflow(page);
      }
    }
    await expect(page.locator(".how-faq details")).toHaveCount(4);
    await expect(page.locator("#newsletter")).toBeVisible();
    noDelivery();
  });
}
