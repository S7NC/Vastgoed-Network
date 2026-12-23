import { describe, expect, it } from "vitest";
import {
  integration,
  nativeMetadata,
  themeSource,
  createThemeRenderer,
} from "../tests/helpers/render-theme";
import {
  authored,
  nativeAuthors,
  nativeContent,
  renderArticle,
} from "../tests/helpers/render-article";

const mainOf = (html: string) =>
  html.match(/<main\b[^>]*>[\s\S]*?<\/main>/)![0];
const newsletterOf = (html: string) =>
  html.match(/<section\b[^>]*id="newsletter"[^>]*>[\s\S]*?<\/section>/)![0];

describe("native Ghost journal article", () => {
  it("keeps navigation outside the authored header and includes the real CTA inside the article", () => {
    const source = themeSource("post.hbs");
    const html = renderArticle();
    const main = mainOf(html);
    expect(main).toContain('<main class="article-shell journal-article">');
    const toolbar = main.match(
      /<nav\b[^>]*class="article-toolbar"[^>]*>[\s\S]*?<\/nav>/,
    )![0];
    expect(toolbar).toContain('aria-label="Article navigation"');
    expect(toolbar).toMatch(/href="\/blog\/"[^>]*>[\s\S]*?All articles/);
    expect(toolbar).toMatch(/href="#newsletter"[^>]*>The Vastgoed edit<\/a>/);
    const header = main.match(
      /<header class="article-header">[\s\S]*?<\/header>/,
    )![0];
    expect(header).not.toContain("article-toolbar");
    expect(header).not.toContain('href="/blog/"');
    expect(main.indexOf(toolbar)).toBeLessThan(main.indexOf(header));
    expect(header).toContain(`<h1>${authored.title}</h1>`);
    expect(header).toContain(
      `<p class="article-deck">${authored.custom_excerpt}</p>`,
    );
    expect(header).toContain(
      `<p class="eyebrow">${authored.primary_tag.name}</p>`,
    );
    expect(header).toContain(nativeAuthors);
    expect(header).toContain('<time datetime="2026-12-23">23 Dec 2026</time>');
    expect(header).toContain("3 min read");
    expect(source.match(/{{>\s*"newsletter"\s*}}/g)).toHaveLength(1);
    expect(source).toContain('<div class="gh-content">{{content}}</div>');
    expect(main).toContain(`<div class="gh-content">${nativeContent}</div>`);
    expect(main).toMatch(
      /<figcaption\b[^>]*data-user-content[^>]*>All articles<\/figcaption>/,
    );
    const newsletter = newsletterOf(html);
    expect(main).toContain(newsletter);
    expect(main.indexOf(newsletter)).toBeGreaterThan(
      main.indexOf(nativeContent) + nativeContent.length,
    );
    expect(main.indexOf(newsletter)).toBeLessThan(
      main.indexOf('<footer class="article-footer"'),
    );
    expect(main.indexOf(newsletter)).toBeLessThan(main.indexOf("</article>"));
    expect(html.match(/id="newsletter"/g)).toHaveLength(1);
    const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("preserves Ghost metadata and integrations rather than installing app metadata", () => {
    const html = renderArticle();
    const head = html.match(/<head>([\s\S]*?)<\/head>/)![1];
    expect(head).toContain(nativeMetadata);
    expect(head).toContain(integration);
    expect(head.match(/<title>/g)).toHaveLength(1);
    expect(head.match(/rel="canonical"/g)).toHaveLength(1);
    expect(head.match(/type="application\/ld\+json"/g)).toHaveLength(1);
    expect(head).not.toContain("social-preview.png");
    expect(head).not.toContain('"@type": "WebSite"');
    expect(html.match(/href="\/assets\/css\/article.css"/g)).toHaveLength(1);
    expect(createThemeRenderer().render("home")).not.toContain(
      "css/article.css",
    );
    expect(createThemeRenderer().render("page")).not.toContain(
      "css/article.css",
    );
  });

  it("matches hero srcset descriptors to the configured native image sizes", () => {
    const config = JSON.parse(themeSource("package.json")).config.image_sizes;
    expect(config).toMatchObject({
      s: { width: 400 },
      m: { width: 800 },
      l: { width: 1600 },
    });
    const hero = mainOf(renderArticle()).match(
      /<img\b[^>]*fetchpriority="high"[^>]*>/,
    )![0];
    expect(hero).toContain('src="/content/images/size/l/article.svg"');
    const srcset = hero.match(/srcset="([^"]+)"/)![1];
    expect(srcset.split(",").map((candidate) => candidate.trim())).toEqual(
      ["s", "m", "l"].map(
        (size) =>
          `/content/images/size/${size}/article.svg ${config[size].width}w`,
      ),
    );
    expect(hero).toContain(`alt="${authored.feature_image_alt}"`);
    expect(themeSource("post.hbs")).not.toMatch(
      /size="xl"|\b1200w\b|\b2000w\b/,
    );
  });

  it("supports an article without an image, excerpt or primary tag", () => {
    const main = mainOf(
      renderArticle({
        post: {
          feature_image: null,
          custom_excerpt: null,
          primary_tag: null,
        },
      }),
    );
    expect(main).not.toContain('class="article-feature"');
    expect(main).not.toContain('class="article-deck"');
    expect(main).toContain('<p class="eyebrow">Field notes</p>');
    expect(main).toContain(`<h1>${authored.title}</h1>`);
    expect(main).toContain(nativeContent);
    expect(main.match(/id="newsletter"/g)).toHaveLength(1);
  });

  it.each([
    {
      name: "anonymous",
      membersEnabled: true,
      member: false,
      inviteOnly: false,
      form: true,
      copy: "Join the email list",
    },
    {
      name: "member",
      membersEnabled: true,
      member: true,
      inviteOnly: false,
      form: false,
      copy: "Manage email preferences",
    },
    {
      name: "invitation only",
      membersEnabled: true,
      member: false,
      inviteOnly: true,
      form: false,
      copy: "Member account",
    },
    {
      name: "disabled",
      membersEnabled: false,
      member: false,
      inviteOnly: false,
      form: false,
      copy: "The email list is not open at the moment.",
    },
  ])("uses native newsletter output for $name", (state) => {
    const html = renderArticle(state);
    const newsletter = newsletterOf(html);
    expect(newsletter).toContain(state.copy);
    expect(
      mainOf(html).match(/data-members-form="subscribe"/g) ?? [],
    ).toHaveLength(state.form ? 1 : 0);
    if (state.form) {
      expect(newsletter).toContain('class="newsletter-form"');
      expect(newsletter).toContain('data-members-autoredirect="false"');
      expect(newsletter).toMatch(
        /<input\b[^>]*data-members-email[^>]*type="email"[^>]*required/,
      );
      expect(newsletter).toContain('aria-describedby="newsletter-consent"');
      expect(newsletter).toContain(
        '<label for="newsletter-email">Email address</label>',
      );
      expect(newsletter).toContain('data-members-error role="alert"');
      expect(newsletter).toContain('class="message-success" role="status"');
    } else {
      expect(newsletter).not.toMatch(/<form\b|<input\b|data-members-email/);
      if (state.membersEnabled)
        expect(newsletter).toContain('href="#/portal/account"');
    }
  });
});
