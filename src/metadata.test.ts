import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import Handlebars from "handlebars";
import { BOOST_OPTIONS, boostPlan } from "./boost-protocol";
import {
  createThemeRenderer,
  integration,
  nativeMetadata,
  themeSource,
} from "../tests/helpers/render-theme";

const headOf = (html: string) => html.match(/<head>([\s\S]*?)<\/head>/)![1];
const tags = (head: string, name: string) =>
  [...head.matchAll(new RegExp(`<${name}\\b[^>]*>`, "g"))].map(([tag]) => tag);
const meta = (head: string, key: string) =>
  tags(head, "meta").filter((tag) => tag.includes(`="${key}"`));
const content = (head: string, key: string) => {
  const matches = meta(head, key);
  expect(matches).toHaveLength(1);
  return matches[0].match(/content="([^"]*)"/)![1];
};
const image =
  "https://preview.example/network/assets/images/social-preview.png";
const alt =
  "Vastgoed.net | Property, without borders. Explore properties. Publish your property for free.";

describe("server-rendered app metadata ownership", () => {
  it("leaves listing back navigation to the client except for the noscript fallback", () => {
    const source = themeSource("listing.hbs");
    const fallback = source.match(/<noscript>([\s\S]*?)<\/noscript>/)![1];
    expect(source.replace(/<noscript>[\s\S]*?<\/noscript>/g, "")).not.toMatch(
      /<a\b[^>]*class="[^"]*\bback-link\b/,
    );
    expect(fallback).toMatch(
      /<a class="back-link" href="\/search\/">[^<]*Back to property search<\/a>/,
    );
  });

  it("serves distinct Home and Search shells with publishing only on Home", () => {
    const { render } = createThemeRenderer();
    const home = render("home");
    const search = render("search");
    expect(themeSource("routes.yaml")).toContain(
      "  /search/:\n    template: search",
    );
    expect(home).toContain(
      'class="app-shell property-search home-search" data-page="home" aria-label="Home"',
    );
    expect(home).toContain('id="publish-title"');
    expect(search).toContain(
      'class="app-shell property-search" data-page="search" aria-label="Property search"',
    );
    expect(search).not.toContain('id="publish-title"');
    expect(search).toMatch(
      /<noscript>[\s\S]*href="\/guides\/"[\s\S]*<\/noscript>/,
    );
  });

  it("shows five primary navigation links and public sign in, with Home on the wordmark", () => {
    const html = createThemeRenderer().render("home");
    const header = html.match(/<header\b[\s\S]*?<\/header>/)![0];
    const links = [
      ...header.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g),
    ].map(([, href, label]) => [href, label]);
    expect(links).toEqual([
      ["/search/", "Search"],
      ["/dashboard/#editor", "Place listing"],
      ["/guides/", "How it works"],
      ["/advertising/", "Advertising"],
      ["/blog/", "Library"],
    ]);
    expect(header).toMatch(
      /<a class="wordmark" href="[^"]+" aria-label="Vastgoed.net - Home"/,
    );
    expect(header).toMatch(
      /id="site-navigation"[\s\S]*<button[^>]*data-connect>Sign In<\/button>[\s\S]*<\/div>/,
    );
    for (const markup of [header, themeSource("index.html")]) {
      const toggle = markup.match(
        /<button id="site-menu-toggle"[\s\S]*?<\/button>/,
      )![0];
      expect(toggle).toContain('aria-label="Menu"');
      expect(toggle).not.toContain("<span>Menu</span>");
    }
  });

  it("serves About with the contact layout, network explanation and FAQ link", () => {
    const html = createThemeRenderer().render("about");
    expect(themeSource("routes.yaml")).toContain(
      "  /about/:\n    template: about",
    );
    expect(html).toContain('class="page-shell contact-page"');
    expect(html).toContain('aria-labelledby="about-title"');
    expect(html).toContain('id="about-title">Property, without borders.</h1>');
    expect(html).toContain("independent real estate network");
    expect(html).toContain("search for property for free");
    expect(html).toContain("Connect directly with the publisher");
    expect(html).toContain("public, digitally signed events on Nostr");
    expect(html).toContain("it does not verify the publisher's identity");
    expect(html).toContain('href="/guides/#how-faq-title">FAQ</a>');
  });

  it("keeps the editorial footer synchronized between Ghost and local preview", () => {
    const footer = (markup: string) =>
      markup.match(/<footer class="site-footer"[\s\S]*?<\/footer>/)![0];
    const normalize = (markup: string) => markup.replace(/>\s+</g, "><").trim();
    const server = footer(
      createThemeRenderer().render(
        "home",
        { requestBase: "" },
        { site: { url: "/", title: "Vastgoed.net", locale: "en" } },
      ),
    );
    expect(normalize(server)).toBe(
      normalize(footer(themeSource("index.html"))),
    );
    expect(server).toContain(
      'class="footer-statement-main">Property without borders.</span>',
    );
    expect(server).toContain(
      'class="footer-statement-note">Connections without gatekeepers.</span>',
    );
    expect(server).toContain('aria-labelledby="footer-preferences-title"');
    expect(server).toContain('id="footer-preferences-title"');
    expect(server).toContain('data-language-presentation="select"');
    expect(server).toContain("data-currency-slot");
    expect(server).toContain('href="#main-content"');
    expect(server).toContain('href="/blog/">Library ');
  });

  it("serves the presskit with original SVG previews, native downloads and mission", () => {
    const html = createThemeRenderer().render("presskit");
    expect(themeSource("routes.yaml")).toContain(
      "  /presskit/:\n    template: presskit",
    );
    expect(html).toContain(
      'class="page-shell presskit-page" aria-label="Presskit"',
    );
    expect(html).toContain('href="/network/assets/css/presskit.css"');
    const file = "Vastgoed.net.svg";
    const path = `/network/assets/images/${file}`;
    expect(
      html.split(`<img src="${path}" width="2058" height="362"`),
    ).toHaveLength(3);
    expect(html.split(`href="${path}" download="${file}"`)).toHaveLength(3);
    expect(themeSource(`assets/images/${file}`)).toContain(
      'viewBox="65 223 2058 362"',
    );
    expect(html).toContain('class="brand-ink-light"');
    expect(html).toContain(
      "white preview uses CSS filter: brightness(0) invert(1)",
    );
    expect(html).not.toMatch(/copperplate|diamond/i);
    for (const file of ["vastgoed-net-presskit.zip", "MISSION.md"]) {
      expect(html).toContain(
        `href="/network/assets/presskit/${file}" download="${file}"`,
      );
    }
    const mission = themeSource("assets/presskit/MISSION.md");
    for (const paragraph of mission
      .split("\n\n")
      .filter(
        (text) => text && !text.startsWith("#") && !text.startsWith("https:"),
      )) {
      expect(html).toContain(paragraph);
    }
    expect(html).toContain("including the .net domain");
    expect(html).not.toContain('id="publish-title"');
    const zip = readFileSync(
      new URL("../assets/presskit/vastgoed-net-presskit.zip", import.meta.url),
    );
    expect(zip.subarray(0, 4).toString("hex")).toBe("504b0304");
    expect(zip.includes(Buffer.from("Vastgoed.net.svg"))).toBe(true);
    expect(zip.includes(Buffer.from("copperplate/"))).toBe(false);
  });

  it("keeps the presskit preview markup aligned with the server-rendered page", () => {
    const html = createThemeRenderer().render("presskit");
    const server = html.match(
      /<main class="page-shell presskit-page"[^>]*>([\s\S]*?)<\/main>/,
    )![1];
    const preview = themeSource("src/presskit.ts").match(
      /root\.innerHTML = `([\s\S]*?)`;/,
    )![1];
    const normalize = (markup: string) =>
      markup
        .replaceAll("/network/assets/", "/assets/")
        .replace(/>\s+</g, "><")
        .trim();
    expect(normalize(preview)).toBe(normalize(server));
    expect(themeSource("src/presskit.ts")).toContain(
      'root.setAttribute("aria-label", "Presskit")',
    );
    expect(themeSource("src/presskit.ts")).toContain(
      '.querySelector<HTMLElement>(".publish-section")',
    );
  });

  it("keeps the public signup after the FAQ on guides, separate from the library", () => {
    const { render } = createThemeRenderer();
    const data = { site: { members_enabled: true } };
    const home = render("home", {}, data);
    const guides = render("guides", {}, data);
    const blog = render("index", {}, data);
    expect(home).not.toMatch(/id="newsletter"/);
    expect(guides.match(/id="newsletter"/g)).toHaveLength(1);
    const newsletter = guides.match(
      /<section\b[^>]*id="newsletter"[^>]*>[\s\S]*?<\/section>/,
    )![0];
    expect(newsletter.match(/data-members-form="subscribe"/g)).toHaveLength(1);
    expect(guides.indexOf('class="how-faq"')).toBeLessThan(
      guides.indexOf('id="newsletter"'),
    );
    expect(guides).not.toContain('class="guide-grid"');
    expect(guides).not.toContain("There are no journal articles");
    expect(themeSource("guides.hbs")).not.toContain("{{pagination}}");
    expect(blog).not.toContain('id="newsletter"');
    expect(blog).not.toContain('class="how-faq"');
    expect(blog).toContain("There are no journal articles published yet.");
  });

  it("keeps Advertising preview aligned with Ghost, with free publishing and email-only paid interest", () => {
    const html = createThemeRenderer().render("advertising");
    const server = html.match(
      /<main class="page-shell advertising-page"[^>]*>([\s\S]*?)<\/main>/,
    )![1];
    const preview = themeSource("src/advertising.ts").match(
      /root\.innerHTML = `([\s\S]*?)`;/,
    )![1];
    const normalize = (markup: string) => markup.replace(/>\s+</g, "><").trim();
    expect(
      normalize(
        preview.replace(
          "${advertisingBoosts}",
          themeSource("partials/advertising-boosts.hbs"),
        ),
      ),
    ).toBe(normalize(server));
    expect(html).toContain('href="/network/assets/css/advertising.css"');
    expect(server).toContain(
      "current publishing and retention behavior is unchanged",
    );
    expect(server).not.toMatch(/data-portal|data-members-plan|<form/);
    const hrefs = [...server.matchAll(/href="([^"]+)"/g)].map(
      ([, href]) => href,
    );
    expect(hrefs).toHaveLength(7);
    expect(hrefs).toContain("/dashboard/#editor");
    expect(hrefs).toContain("/search/");
    expect(server.indexOf('id="listing-boosts"')).toBeLessThan(
      server.indexOf('id="advertising-status"'),
    );
    expect(server).toContain('class="advertising-boost-live">Live now</span>');
    expect(server).toContain("Monthly plans coming soon");
    expect(
      hrefs.filter((href) => href.startsWith("mailto:support@vastgoed.net")),
    ).toHaveLength(5);
    expect(server).toContain(
      'data-advertising-tier="free" data-planned-persistence="false"',
    );
    expect(server).toContain(
      'data-advertising-tier="starter" data-planned-listing-limit="5"',
    );
    expect(server.match(/data-planned-persistence="true"/g)).toHaveLength(3);
    expect(hrefs).toContain(
      "mailto:support@vastgoed.net?subject=Custom%20promotional%20campaign",
    );
  });

  it("keeps the advertised Lightning boost durations and prices aligned with checkout", () => {
    const markup = themeSource("partials/advertising-boosts.hbs");
    const prices = [
      ...markup.matchAll(
        /data-boost-hours="(\d+)" data-boost-sats="(\d+)">[\s\S]*?<dt>([^<]+)<\/dt>[\s\S]*?<strong>([\d,]+)<\/strong>/g,
      ),
    ];
    expect(prices).toHaveLength(BOOST_OPTIONS.length);
    for (const [index, option] of BOOST_OPTIONS.entries()) {
      const plan = boostPlan(option.hours)!;
      const [, hours, sats, label, displayed] = prices[index];
      expect(Number(hours)).toBe(option.hours);
      expect(Number(sats)).toBe(plan.amount_msat / 1000);
      expect(Number(displayed.replaceAll(",", ""))).toBe(
        plan.amount_msat / 1000,
      );
      expect(label).toBe(option.label);
    }
    expect(markup).toContain(
      "Payments during an active boost are donations, not extensions.",
    );
    expect(markup).toContain(
      "One-off boosts are separate from monthly plans and featured credits.",
    );
    expect(markup).not.toMatch(/<button|<form|data-boost-address|data-portal/);
    expect(themeSource("src/advertising.ts")).toContain(
      'import advertisingBoosts from "../partials/advertising-boosts.hbs?raw"',
    );
  });

  it("shares the conceptual publishing comparison between Ghost and preview above infrastructure", () => {
    const guide = createThemeRenderer().render("guides");
    const comparison = guide.match(
      /<section class="how-models"[\s\S]*?<\/section>/,
    )![0];
    const normalize = (markup: string) => markup.replace(/>\s+</g, "><").trim();
    expect(normalize(comparison)).toBe(
      normalize(themeSource("partials/publishing-models.hbs")),
    );
    expect(themeSource("src/guides.ts")).toContain(
      'import publishingModels from "../partials/publishing-models.hbs?raw"',
    );
    expect(themeSource("src/guides.ts")).toContain("${publishingModels}");
    expect(guide.indexOf('id="publishing-models"')).toBeLessThan(
      guide.indexOf('class="how-steps"'),
    );
    expect(guide.indexOf('class="how-steps"')).toBeLessThan(
      guide.indexOf('id="infrastructure"'),
    );
    expect(
      comparison.match(/aria-hidden="true" focusable="false"/g),
    ).toHaveLength(2);
    expect(comparison).toContain("Pay to publish");
    expect(comparison).toContain("Free basic publishing");
    expect(comparison).toContain("Open relays. No blockchain.");
    expect(comparison).toContain(
      "Publishing uses signed messages on Nostr relays, not blockchain transactions.",
    );
    expect(comparison).toContain(
      "Optional Bitcoin Lightning boosts are a separate paid promotion feature.",
    );
    expect(comparison).toContain("Conceptual comparison.");
    expect(comparison).toContain("through its own relay");
    expect(comparison).toContain(
      "Persistent listings are planned for paid plans only.",
    );
    expect(comparison).toContain("may have fees");
    expect(comparison).not.toMatch(
      /<script|<iframe|<img|<text\b|<foreignObject|on\w+=/,
    );
  });

  it("keeps the Library collection at /blog/ without changing article URLs or redirecting the guide", () => {
    const routes = themeSource("routes.yaml");
    expect(routes).toContain("  /guides/:\n    template: guides");
    expect(routes).toContain("  /advertising/:\n    template: advertising");
    expect(routes).toContain(
      "collections:\n  /blog/:\n    permalink: /guides/{slug}/\n    template: index",
    );
    expect(themeSource("post.hbs")).not.toContain('href="/guides/"');
    expect(themeSource("post.hbs")).toContain('href="/blog/"');
    const [, pattern, target] =
      themeSource("redirects.yaml").match(/'([^']+)': (\S+)/)!;
    const redirect = new RegExp(pattern);
    expect("/guides/page/12/".replace(redirect, target)).toBe("/blog/page/12/");
    for (const path of [
      "/guides/",
      "/guides/my-article/",
      "/guides/page/invalid/",
    ])
      expect(redirect.test(path)).toBe(false);
  });

  it("renders Ghost article cards and pagination in Library, including an empty collection", () => {
    const { hbs, render } = createThemeRenderer();
    hbs.registerHelper("url", function (this: { url: string }) {
      return this.url;
    });
    hbs.registerHelper("excerpt", function (this: { excerpt: string }) {
      return this.excerpt;
    });
    hbs.registerHelper("post_class", () => "post");
    hbs.registerHelper("primary_tag", function (this: unknown, options) {
      return options.inverse(this);
    });
    // Ghost owns pagination; this fixture verifies only where its output appears.
    const pagination = '<nav class="pagination">Page 1 of 1</nav>';
    hbs.registerHelper("pagination", () => new hbs.SafeString(pagination));
    const empty = render("index", { posts: [] });
    expect(empty).toContain("<h1>Library</h1>");
    expect(empty).toContain(
      'class="page-shell guides-page blog-page" aria-label="Library"',
    );
    expect(empty).toContain(pagination);
    expect(empty).not.toContain('class="guide-grid"');
    const populated = render("index", {
      posts: [
        {
          title: "A field report",
          excerpt: "Editorial copy",
          url: "/guides/field-report/",
        },
      ],
    });
    expect(populated).toContain(
      '<h2><a href="/guides/field-report/">A field report</a></h2>',
    );
    expect(populated).toContain("Editorial copy");
    expect(populated).toContain(pagination);
    expect(populated).not.toContain(
      "There are no journal articles published yet.",
    );
    expect(populated).not.toContain('class="how-faq"');
  });

  it.each([
    ["home", "/", "Vastgoed.net | Find and publish property for free"],
    ["search", "/search/", "Search property | Vastgoed.net"],
    ["contact", "/contact/", "Contact | Vastgoed.net"],
    ["about", "/about/", "About Vastgoed | Vastgoed.net"],
    ["presskit", "/presskit/", "Presskit | Vastgoed.net"],
    [
      "dashboard",
      "/dashboard/",
      "Publish and manage your property | Vastgoed.net",
    ],
    [
      "listing",
      "/listing/",
      "Property on the open real estate network | Vastgoed.net",
    ],
    ["profile", "/profile/", "Property publishers on Nostr | Vastgoed.net"],
    ["guides", "/guides/", "How open real estate works | Vastgoed.net"],
    ["index", "/blog/", "Library | Vastgoed.net"],
    ["advertising", "/advertising/", "Advertising | Vastgoed.net"],
  ])(
    "%s owns exactly one metadata set with request-aware URLs",
    (template, route, title) => {
      const canonical = `https://preview.example/network${route}`;
      const head = headOf(
        createThemeRenderer().render(template, { canonical }),
      );
      expect(head.match(/<title>/g)).toHaveLength(1);
      expect(head).toContain(`<title>${title}</title>`);
      expect(content(head, "description")).not.toBe("");
      expect(content(head, "og:title")).toBe(title);
      expect(content(head, "twitter:title")).toBe(title);
      expect(content(head, "og:description")).toBe(
        content(head, "description"),
      );
      expect(content(head, "twitter:description")).toBe(
        content(head, "description"),
      );
      expect(
        tags(head, "link").filter((tag) => tag.includes('rel="canonical"')),
      ).toEqual([`<link rel="canonical" href="${canonical}">`]);
      expect(content(head, "og:url")).toBe(canonical);
      expect(content(head, "twitter:url")).toBe(canonical);
      expect(content(head, "og:image")).toBe(image);
      expect(content(head, "twitter:image")).toBe(image);
      expect(content(head, "og:image:type")).toBe("image/png");
      expect(content(head, "og:image:width")).toBe("1200");
      expect(content(head, "og:image:height")).toBe("630");
      expect(content(head, "og:image:alt")).toBe(alt);
      expect(content(head, "twitter:image:alt")).toBe(alt);
      expect(content(head, "twitter:card")).toBe("summary_large_image");
      expect(content(head, "robots")).toBe(
        template === "dashboard"
          ? "noindex,nofollow"
          : "max-image-preview:large",
      );
      expect(head).toContain(integration);
      expect(head).not.toMatch(
        /Thoughts|stories and ideas|default[-_]?(?:stock|image)|@ghost|editorial\.example/i,
      );
      expect(head.match(/type="application\/ld\+json"/g) ?? []).toHaveLength(
        template === "home" ? 1 : 0,
      );
    },
  );

  it("home emits branded WebSite and publisher schema using the shared local assets", () => {
    const head = headOf(createThemeRenderer().render("home"));
    const schema = JSON.parse(
      head.match(
        /<script type="application\/ld\+json">([\s\S]*?)<\/script>/,
      )![1],
    );
    expect(schema).toMatchObject({
      "@context": "https://schema.org",
      "@type": "WebSite",
      name: "Vastgoed.net",
      url: "https://preview.example/network/",
      image,
      publisher: {
        "@type": "Organization",
        name: "Vastgoed.net",
        sameAs: ["https://vastgoed.org/"],
        logo: {
          "@type": "ImageObject",
          url: "https://preview.example/network/assets/images/apple-touch-icon.png",
          width: 180,
          height: 180,
        },
      },
    });
    expect(head).toContain(
      '<link rel="icon" type="image/svg+xml" href="/network/assets/images/favicon.svg">',
    );
    expect(head).toContain(
      '<link rel="apple-touch-icon" sizes="180x180" href="/network/assets/images/apple-touch-icon.png">',
    );
  });

  it.each([
    "home",
    "search",
    "dashboard",
    "listing",
    "profile",
    "index",
    "contact",
    "about",
    "presskit",
    "guides",
    "advertising",
  ])("%s preview is noindex without losing native integrations", (template) => {
    const head = headOf(
      createThemeRenderer().render(template, {
        context: [template, "preview"],
      }),
    );
    expect(content(head, "robots")).toBe("noindex,nofollow");
    expect(head).toContain(integration);
  });

  it.each([
    ["post", "post"],
    ["page", "page"],
    ["index", "tag"],
    ["index", "author"],
  ])(
    "%s in %s context leaves native editorial metadata unchanged, even after home",
    (template, context) => {
      const renderer = createThemeRenderer();
      renderer.render("home");
      const head = headOf(renderer.render(template, { context: [context] }));
      expect(head.match(/<title>/g)).toHaveLength(1);
      expect(head).toContain("<title>Native editorial title</title>");
      expect(head).toContain(nativeMetadata);
      expect(head).toContain(integration);
      expect(content(head, "description")).toBe("Native editorial description");
      expect(content(head, "og:image")).toBe(
        "https://editorial.example/editorial.png",
      );
      expect(content(head, "twitter:image")).toBe(
        "https://editorial.example/editorial.png",
      );
      expect(head).not.toContain("social-preview.png");
      expect(head).not.toContain('"@type": "WebSite"');
    },
  );

  it("matches express-hbs append, missing block, fallback and repeated-read semantics", () => {
    const { hbs } = createThemeRenderer();
    const locals = { blockCache: {} as Record<string, string[]> };
    const html = hbs.compile(
      '{{#contentFor "x"}}<b>one</b>{{/contentFor}}{{#contentFor "x"}}two{{/contentFor}}{{#if (block "x")}}yes{{/if}}|{{block "x"}}|{{{block "x"}}}|{{{block "x"}}}|{{#block "missing"}}fallback{{/block}}',
    )(locals);
    expect(locals.blockCache.x).toEqual(["<b>one</b>", "two"]);
    expect(html).toBe(
      "yes|&lt;b&gt;one&lt;/b&gt;\ntwo|<b>one</b>\ntwo|<b>one</b>\ntwo|fallback",
    );
    expect(
      hbs.helpers.block.call(locals, "missing", {
        data: { root: locals },
        hash: {},
      } as Handlebars.HelperOptions),
    ).toBeUndefined();
    expect(
      hbs.helpers.block.call(locals, "x", {
        data: { root: locals },
        hash: {},
      } as Handlebars.HelperOptions),
    ).toBe("<b>one</b>\ntwo");
  });

  it("escapes custom title and description as attribute/text content, not markup", () => {
    const { hbs } = createThemeRenderer();
    const attack = '\" onload=\"alert(1)\"><script>alert(1)</script>&\' end';
    const html = hbs.compile(
      '{{> "app-metadata" pageTitle=title description=description}}',
    )({
      title: attack,
      description: attack,
      context: [],
      origin: "https://preview.example",
      requestBase: "",
      canonical: "https://preview.example/",
    });
    const escaped = Handlebars.escapeExpression(attack);
    expect(html).toContain(`<title>${escaped}</title>`);
    expect(content(html, "description")).toBe(escaped);
    expect(content(html, "og:title")).toBe(escaped);
    expect(content(html, "twitter:description")).toBe(escaped);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('" onload="');
  });
});

describe("shared brand assets", () => {
  it.each([
    ["social-preview.png", 1200, 630],
    ["apple-touch-icon.png", 180, 180],
  ])(
    "%s has a real PNG signature and the promised dimensions",
    (file, width, height) => {
      const png = readFileSync(
        new URL(`../assets/images/${file}`, import.meta.url),
      );
      expect([...png.subarray(0, 8)]).toEqual([
        137, 80, 78, 71, 13, 10, 26, 10,
      ]);
      expect(png.toString("ascii", 12, 16)).toBe("IHDR");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([
        width,
        height,
      ]);
    },
  );

  it("keeps the icon local and reuses the supplied wordmark with CSS ink inversion", () => {
    const svg = themeSource("assets/images/vastgoed-mark.svg");
    expect(svg).toContain('viewBox="0 0 36 40"');
    expect(
      [...svg.matchAll(/<path d="([^"]+)"/g)].map((match) => match[1]),
    ).toEqual(["M3 34V15L18 4l15 11v19H22V21l-8 6v10H3", "m9 19 9-6.5 9 6.5"]);
    expect(svg).toContain('stroke="currentColor"');
    expect(svg).not.toMatch(/(?:href|src)="https?:|<image|<script/);
    const css = themeSource("assets/css/brand.css");
    expect(css).toContain("--brand-logo-width: 190px");
    expect(css).toContain("--brand-logo-width: 155px");
    expect(css).toContain("aspect-ratio: 2058 / 362");
    expect(css).toContain("filter: brightness(0) invert(1)");
    expect(css).not.toContain("mask:");
    expect(css).not.toMatch(/https?:\/\//);
    const { hbs, render } = createThemeRenderer();
    const markup = hbs.compile('{{> "brand"}}')({});
    expect(markup.match(/<img /g)).toHaveLength(2);
    expect(markup.match(/images\/Vastgoed\.net\.svg/g)).toHaveLength(2);
    expect(markup.match(/width="2058" height="362"/g)).toHaveLength(2);
    expect(markup).not.toContain("copperplate");
    const html = render("home");
    expect(html.match(/aria-label="Vastgoed.net - Home"/g)).toHaveLength(2);
    expect(html).not.toContain('class="domain-switch"');
    expect(html).not.toMatch(
      /<a class="wordmark"[^>]+href="https?:\/\/vastgoed\.org/,
    );
  });
});
