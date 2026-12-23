import { createThemeRenderer } from "./render-theme";

export const authored = {
  title: "How it works",
  custom_excerpt: "Property, without borders.",
  feature_image: "/content/images/article.svg",
  feature_image_alt: "Property, without borders.",
  feature_image_caption: "All articles",
  primary_tag: { name: "Advertising" },
};
export const nativeAuthors = '<a href="/author/editor/">Contact us</a>';
export const articleImage =
  '<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200" viewBox="0 0 1600 1200"><path fill="#dce6db" d="M0 0h1600v1200H0z"/><path fill="#163e32" d="M200 1000V400l600-250 600 250v600H950V650H650v350z"/></svg>';

// Native-output fixtures, not a second article template or a Ghost service mock.
export const nativeContent = `
<h2>How it works</h2>
<p>All articles</p>
<p>Authored prose with a long URL: https://editorial.example/${"property".repeat(35)}</p>
<blockquote>Property, without borders.</blockquote>
<table><thead><tr>${["Property", "Location", "Notes"].map((s) => `<th>${s}</th>`).join("")}</tr></thead><tbody><tr>${Array.from({ length: 3 }, () => `<td>${"editorial_".repeat(35)}</td>`).join("")}</tr></tbody></table>
<pre><code>${"const property = 'native content'; ".repeat(30)}</code></pre>
<figure class="kg-card kg-bookmark-card"><a class="kg-bookmark-container" href="https://editorial.example/" target="_blank" rel="noopener"><div class="kg-bookmark-content"><div class="kg-bookmark-title">${"LongBookmarkTitle".repeat(18)}</div><div class="kg-bookmark-description">How it works</div><div class="kg-bookmark-metadata"><span>Native publisher</span></div></div><div class="kg-bookmark-thumbnail"><img src="/content/images/article.svg" alt="Authored thumbnail" width="1600" height="1200"></div></a></figure>
<figure class="kg-card kg-gallery-card kg-width-wide"><div class="kg-gallery-container"><div class="kg-gallery-row">${[1, 2, 3].map((n) => `<div class="kg-gallery-image"><img src="/content/images/article.svg" alt="Gallery ${n}" width="1600" height="1200"></div>`).join("")}</div></div><figcaption>All articles</figcaption></figure>
<figure class="kg-card kg-image-card kg-width-wide"><img class="kg-image" src="/content/images/article.svg" alt="Wide authored image" width="1600" height="1200"><figcaption>How it works</figcaption></figure>
<figure class="kg-card kg-image-card kg-width-full"><img class="kg-image" src="/content/images/article.svg" alt="Full authored image" width="1600" height="1200"><figcaption>Advertising</figcaption></figure>
<div class="authored-controls"><label>Language <select data-language-select><option value="en">How it works</option><option value="de">All articles</option></select></label><button type="button" data-language-button="de">All articles</button></div>`;

export type ArticleOptions = {
  post?: Record<string, unknown>;
  membersEnabled?: boolean;
  inviteOnly?: boolean;
  member?: boolean;
};

export function renderArticle(options: ArticleOptions = {}) {
  const { hbs, render } = createThemeRenderer();
  hbs.registerHelper("post_class", () => "post tag-advertising");
  hbs.registerHelper("body_class", () => "post-template");
  hbs.registerHelper("authors", () => new hbs.SafeString(nativeAuthors));
  hbs.registerHelper("reading_time", () => "3 min read");
  hbs.registerHelper(
    "primary_tag",
    function (
      this: { primary_tag?: { name: string } },
      helper: Handlebars.HelperOptions,
    ) {
      return this.primary_tag
        ? helper.fn(this.primary_tag)
        : helper.inverse(this);
    },
  );
  hbs.registerHelper("date", (helper) =>
    helper.hash.format === "YYYY-MM-DD" ? "2026-12-23" : "23 Dec 2026",
  );
  hbs.registerHelper("img_url", (image, helper) =>
    image.replace("/images/", `/images/size/${helper.hash.size}/`),
  );
  hbs.registerHelper("content", function (this: { content: string }) {
    return new hbs.SafeString(this.content);
  });
  return render(
    "post",
    {
      requestBase: "",
      canonical: "http://127.0.0.1:5173/guides/article-fixture/",
      post: { ...authored, content: nativeContent, ...options.post },
    },
    {
      site: {
        url: "http://127.0.0.1:5173",
        title: "Vastgoed.net",
        locale: "en",
        members_enabled: options.membersEnabled ?? true,
        members_invite_only: options.inviteOnly ?? false,
      },
      member: options.member ? { email: "member@example.test" } : null,
    },
  );
}
