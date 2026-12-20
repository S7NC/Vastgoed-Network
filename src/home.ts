import { t, translate } from "./i18n";
import { safeUrl, type Listing } from "./model";
import { renderPrice } from "./price-view";

const escape = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ]!,
  );

const arrow = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>`;
const rendered = new WeakMap<HTMLElement, string>();

export function homeHeroMarkup(): string {
  return `<section class="home-intro" aria-labelledby="home-title">
    <div class="home-intro-copy">
      <p class="eyebrow">Property, without borders</p>
      <h1 id="home-title" class="home-inventory-heading"><span class="home-inventory-total" data-loaded-count data-user-content>0</span> <span class="home-inventory-label" data-home-listing-label data-i18n="listings loaded">listings loaded</span></h1>
      <div id="home-search-slot" class="home-intro-search"></div>
      <a class="home-explore-link" href="#home-listings">Explore the listings ${arrow}</a>
      <div class="home-intro-note">An independent, open property network. Free to explore. Free to publish. Always make your own checks.</div>
    </div>
    <div class="home-intro-art">
      <h2 id="home-latest-title" class="home-latest-heading">Latest listings</h2>
      <div class="home-orbit" aria-hidden="true"><span></span><span></span></div>
      <img class="home-architecture" src="/assets/images/home-architecture.svg" alt="" width="640" height="520" decoding="async" fetchpriority="high">
      <span class="home-art-caption">01 / A different perspective</span>
      <div id="home-spotlight" hidden></div>
    </div>
  </section>`;
}

export function renderHomeSpotlight(
  root: HTMLElement,
  listings: Listing[],
  options: {
    href: (listing: Listing) => string;
    boosted?: (listing: Listing) => boolean;
  },
): void {
  const active = listings
    .filter((listing) => listing.status === "active")
    .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  const promoted = active.filter((listing) => options.boosted?.(listing));
  const offset =
    promoted.length > 3 ? Math.floor(Date.now() / 30000) % promoted.length : 0;
  const ordered = promoted.length
    ? [
        ...promoted.slice(offset),
        ...promoted.slice(0, offset),
        ...active.filter((listing) => !options.boosted?.(listing)),
      ]
    : active;
  const heading = root
    .closest(".home-intro-art")
    ?.querySelector<HTMLElement>("#home-latest-title");
  if (heading) {
    const title = promoted.length ? "Featured listings" : "Latest listings";
    heading.dataset.i18n = title;
    heading.textContent = t(title);
  }
  const cards: string[] = [];
  for (const listing of ordered) {
    if (cards.length === 3) break;
    const href = options.href(listing).trim();
    // Resolve relative app routes too, but never allow executable URL schemes.
    try {
      const url = new URL(href, "https://vastgoed.invalid/");
      if (url.protocol !== "https:" || url.username || url.password) continue;
    } catch {
      continue;
    }
    const image = listing.images.map(safeUrl).find((url) => url !== null);
    const transaction =
      listing.transaction === "sale"
        ? "For sale"
        : listing.transaction === "rent"
          ? "For rent"
          : "Property";
    cards.push(`<li><a class="home-spotlight-card" href="${escape(href)}" data-listing-id="${escape(listing.id)}">
      ${image ? `<img class="home-spotlight-image" src="${escape(image)}" alt="" referrerpolicy="no-referrer" loading="eager" decoding="async">` : `<svg class="home-spotlight-placeholder" viewBox="0 0 80 80" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><path d="M12 65V31L40 13l28 18v34H12Z M30 65V46a10 10 0 0 1 20 0v19 M8 31 40 9l32 22"/></svg>`}
      <div class="home-spotlight-copy">
        ${options.boosted?.(listing) ? '<span class="boost-advertising" data-i18n="Boosted" title="Paid placement">Boosted</span>' : ""}
        <span class="home-spotlight-kicker">${transaction}</span>
        <span class="home-spotlight-title" data-user-content>${escape(listing.title)}</span>
        <span class="home-spotlight-location" data-user-content>${escape([listing.location, listing.country].filter(Boolean).join(", "))}</span>
        <span class="home-spotlight-price" data-user-content>${renderPrice(listing)}</span>
      </div>
      ${arrow}
    </a></li>`);
  }
  if (!cards.length) {
    root.hidden = true;
    root.replaceChildren();
    rendered.delete(root);
    return;
  }

  const markup = `<ol class="home-spotlight-list" aria-labelledby="home-latest-title">${cards.join("")}</ol>`;
  if (rendered.get(root) !== markup) {
    root.innerHTML = markup;
    rendered.set(root, markup);
  }
  root.hidden = false;
  translate(root);
}
