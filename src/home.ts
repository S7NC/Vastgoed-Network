import { translate } from "./i18n";
import { safeUrl, type Listing } from "./model";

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
      <h1 id="home-title">A place for<br> <em>what comes next.</em></h1>
      <p class="home-intro-description">Find your next place, anywhere. Explore international property listings for free and connect directly with their publishers.</p>
      <div id="home-search-slot" class="home-intro-search"></div>
      <a class="home-explore-link" href="#home-listings">Explore the listings ${arrow}</a>
      <div class="home-intro-note">An independent, open property network. Free to explore. Free to publish. Always make your own checks.</div>
    </div>
    <div class="home-intro-art">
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
    price: (listing: Listing) => string;
  },
): void {
  const active = listings.filter((listing) => listing.status === "active");
  const listing =
    active.find((item) => item.images.some((image) => safeUrl(image))) ??
    active[0];
  if (!listing) {
    root.hidden = true;
    root.replaceChildren();
    rendered.delete(root);
    return;
  }

  const href = options.href(listing).trim();
  // Resolve relative app routes too, but never allow executable URL schemes.
  try {
    const url = new URL(href, "https://vastgoed.invalid/");
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error();
  } catch {
    root.hidden = true;
    root.replaceChildren();
    rendered.delete(root);
    return;
  }

  const image = listing.images.map(safeUrl).find((url) => url !== null);
  const markup = `<a class="home-spotlight-card" href="${escape(href)}" data-listing-id="${escape(listing.id)}">
    ${image ? `<img class="home-spotlight-image" src="${escape(image)}" alt="" referrerpolicy="no-referrer" loading="eager" decoding="async">` : `<svg class="home-spotlight-placeholder" viewBox="0 0 80 80" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><path d="M12 65V31L40 13l28 18v34H12Z M30 65V46a10 10 0 0 1 20 0v19 M8 31 40 9l32 22"/></svg>`}
    <div class="home-spotlight-copy">
      <span class="home-spotlight-kicker">From the network</span>
      <span class="home-spotlight-title" data-user-content>${escape(listing.title)}</span>
      <span class="home-spotlight-location" data-user-content>${escape([listing.location, listing.country].filter(Boolean).join(", "))}</span>
      <span class="home-spotlight-price" data-user-content>${escape(options.price(listing))}</span>
    </div>
    ${arrow}
  </a>`;
  if (rendered.get(root) !== markup) {
    root.innerHTML = markup;
    rendered.set(root, markup);
  }
  root.hidden = false;
  translate(root);
}
