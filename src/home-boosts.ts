import { getLocale, t, translate } from "./i18n";
import { safeUrl, type Listing } from "./model";

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ]!,
  );

export function homeBoostsMarkup(): string {
  return `<section id="home-boosts" class="home-boosts" hidden aria-labelledby="home-boosts-title">
    <header class="home-boosts-heading">
      <div>
        <h2 id="home-boosts-title" data-i18n="Spotlight listings">${escape(t("Spotlight listings"))}</h2>
      </div>
      <a class="home-browse-link" href="#home-listings"><span data-i18n="Browse all properties">${escape(t("Browse all properties"))}</span><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M4 12h16m-6-6 6 6-6 6"/></svg></a>
    </header>
    <div class="home-boosts-grid" data-home-boosts-grid></div>
  </section>`;
}

type BoostItem = { listing: Listing; active: boolean };
type RenderOptions = {
  addressLink: (listing: Listing) => string;
  priceMarkup: (listing: Listing) => string;
};

export function mountHomeBoosts(section: HTMLElement): {
  render(items: BoostItem[], options: RenderOptions): void;
  dispose(): void;
} {
  const document = section.ownerDocument;
  const window = document.defaultView!;
  const grid = section.querySelector<HTMLElement>("[data-home-boosts-grid]")!;
  const lifetime = new AbortController();
  const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
  type Card = {
    item: BoostItem;
    root: HTMLElement;
    images: string[];
    loaded: Set<number>;
    failed: Set<number>;
    current: number;
    paused: boolean;
    hovered: boolean;
    visible: boolean;
    lifetime: AbortController;
  };
  const cards = new Map<string, Card>();
  let serial = 0;
  let timer: number | undefined;
  let disposed = false;

  const canRotate = (card: Card) =>
    !disposed &&
    !section.hidden &&
    !document.hidden &&
    !motion.matches &&
    card.root.isConnected &&
    card.visible &&
    !card.paused &&
    !card.hovered &&
    !card.root.contains(document.activeElement) &&
    card.loaded.size === 2 &&
    card.failed.size === 0;

  function syncTimer() {
    const needed = [...cards.values()].some(canRotate);
    if (!needed && timer !== undefined) {
      window.clearInterval(timer);
      timer = undefined;
    } else if (needed && timer === undefined) {
      timer = window.setInterval(() => {
        for (const card of cards.values()) {
          if (!canRotate(card)) continue;
          card.current = 1 - card.current;
          syncPhotos(card);
        }
        syncTimer();
      }, 5000);
    }
  }

  function syncPhotos(card: Card) {
    if (card.failed.has(card.current) && card.loaded.size)
      card.current = [...card.loaded][0];
    const available = card.loaded.has(card.current);
    card.root
      .querySelectorAll<HTMLImageElement>(".home-boost-photo")
      .forEach((image, index) => {
        image.classList.toggle(
          "is-current",
          available && index === card.current,
        );
      });
    card.root.querySelector<HTMLElement>(".home-boost-placeholder")!.hidden =
      available;
    card.root.querySelector<HTMLElement>(".home-boost-photo-controls")!.hidden =
      card.images.length < 2 || card.failed.size > 0;
    card.root
      .querySelectorAll<HTMLButtonElement>("[data-photo-index]")
      .forEach((button, index) => {
        button.setAttribute("aria-pressed", String(index === card.current));
        button.setAttribute(
          "aria-label",
          t("Show photo {number}", { number: index + 1 }),
        );
      });
    const pause =
      card.root.querySelector<HTMLButtonElement>("[data-photo-pause]")!;
    const label = card.paused
      ? "Resume photo rotation"
      : "Pause photo rotation";
    pause.dataset.i18n = label;
    pause.textContent = t(label);
    pause.hidden = motion.matches;
    pause.setAttribute("aria-pressed", String(card.paused));
  }

  function localizeCard(card: Card) {
    const { listing, active } = card.item;
    card.root.dataset.boostActive = String(active);
    const facts = [
      [listing.bedrooms, listing.bedrooms === 1 ? "bed" : "beds"],
      [listing.bathrooms, listing.bathrooms === 1 ? "bath" : "baths"],
      [listing.area, "m²"],
    ] as const;
    const markup = facts
      .filter(([value]) => value !== null)
      .map(
        ([value, unit]) =>
          `<li>${escape(new Intl.NumberFormat(getLocale(), { maximumFractionDigits: 20 }).format(value!))} ${escape(t(unit))}</li>`,
      )
      .join("");
    const list = card.root.querySelector<HTMLElement>(".property-facts")!;
    if (list.innerHTML !== markup) list.innerHTML = markup;
    syncPhotos(card);
  }

  const observer =
    typeof IntersectionObserver === "undefined"
      ? undefined
      : new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              const card = [...cards.values()].find(
                (card) => card.root === entry.target,
              );
              if (card) card.visible = entry.isIntersecting;
            }
            syncTimer();
          },
          { threshold: 0 },
        );

  function createCard(
    item: BoostItem,
    images: string[],
    options: RenderOptions,
  ): Card {
    const { listing } = item;
    const root = document.createElement("article");
    const titleId = `home-boost-title-${++serial}`;
    root.className = "home-boost-card";
    root.dataset.listingAddress = listing.address;
    root.dataset.listingId = listing.id;
    root.innerHTML = `<div class="home-boost-media">
      <a class="home-boost-image-link" href="${escape(options.addressLink(listing))}" aria-labelledby="${titleId}">
        <span class="home-boost-placeholder"><svg viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1" aria-hidden="true"><path d="m6 22 18-15 18 15M11 18v23h26V18M20 41V28h8v13"/></svg><span data-i18n="${images.length ? "Photo unavailable" : "No photograph supplied"}">${escape(t(images.length ? "Photo unavailable" : "No photograph supplied"))}</span></span>
      </a>
      <div class="home-boost-photo-controls" role="group" aria-label="Listing photos" hidden>
        <div class="home-boost-photo-dots">${images.length === 2 ? images.map((_, index) => `<button type="button" data-photo-index="${index}" aria-label="${escape(t("Show photo {number}", { number: index + 1 }))}"><span aria-hidden="true">${index + 1}</span></button>`).join("") : ""}</div>
        <button type="button" data-photo-pause></button>
      </div>
    </div>
    <div class="home-boost-details">
      <p class="property-city" data-user-content>${escape(listing.location || t("Location not supplied"))}</p>
      <h3 id="${titleId}" data-user-content><a href="${escape(options.addressLink(listing))}">${escape(listing.title)}</a></h3>
      <p class="price">${options.priceMarkup(listing)}</p>
      <ul class="property-facts" data-user-content></ul>
      <a class="home-boost-view" href="${escape(options.addressLink(listing))}"><span data-i18n="View listing">${escape(t("View listing"))}</span><svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M6 18 18 6M6 6h12v12"/></svg></a>
    </div>`;
    const card: Card = {
      item,
      root,
      images,
      loaded: new Set(),
      failed: new Set(),
      current: 0,
      paused: false,
      hovered: false,
      visible: !observer,
      lifetime: new AbortController(),
    };
    const signal = card.lifetime.signal;
    const link = root.querySelector(".home-boost-image-link")!;
    images.forEach((url, index) => {
      const image = document.createElement("img");
      image.className = "home-boost-photo";
      image.alt = "";
      image.loading = "lazy";
      image.decoding = "async";
      image.referrerPolicy = "no-referrer";
      image.addEventListener(
        "load",
        () => {
          card.loaded.add(index);
          syncPhotos(card);
          syncTimer();
        },
        { signal },
      );
      image.addEventListener(
        "error",
        () => {
          card.failed.add(index);
          card.loaded.delete(index);
          syncPhotos(card);
          syncTimer();
        },
        { signal },
      );
      link.append(image);
      image.src = url;
    });
    root.addEventListener(
      "click",
      (event) => {
        const button = (event.target as Element).closest<HTMLButtonElement>(
          "button",
        );
        if (!button) return;
        if (button.hasAttribute("data-photo-index")) {
          const index = Number(button.dataset.photoIndex);
          if (!card.failed.has(index)) card.current = index;
        } else if (button.hasAttribute("data-photo-pause"))
          card.paused = !card.paused;
        syncPhotos(card);
        syncTimer();
      },
      { signal },
    );
    root.addEventListener(
      "mouseenter",
      () => {
        card.hovered = true;
        syncTimer();
      },
      { signal },
    );
    root.addEventListener(
      "mouseleave",
      () => {
        card.hovered = false;
        syncTimer();
      },
      { signal },
    );
    root.addEventListener("focusin", syncTimer, { signal });
    root.addEventListener("focusout", () => queueMicrotask(syncTimer), {
      signal,
    });
    return card;
  }

  const localize = () => {
    for (const card of cards.values()) {
      localizeCard(card);
      if (!card.item.listing.location)
        card.root.querySelector<HTMLElement>(".property-city")!.textContent = t(
          "Location not supplied",
        );
    }
    translate(section);
  };
  const onMotionChange = () => {
    for (const card of cards.values()) syncPhotos(card);
    syncTimer();
  };
  window.addEventListener("vastgoed:languagechange", localize, {
    signal: lifetime.signal,
  });
  document.addEventListener("visibilitychange", syncTimer, {
    signal: lifetime.signal,
  });
  motion.addEventListener("change", onMotionChange);

  return {
    render(items, options) {
      if (disposed) return;
      const retained = new Set<string>();
      for (const item of items.slice(0, 3)) {
        const { listing } = item;
        if (retained.has(listing.id)) continue;
        retained.add(listing.id);
        const images = [
          ...new Set(
            listing.images
              .map(safeUrl)
              .filter((url): url is string => url !== null),
          ),
        ].slice(0, 2);
        let card = cards.get(listing.id);
        if (card && JSON.stringify(card.images) !== JSON.stringify(images)) {
          observer?.unobserve(card.root);
          card.lifetime.abort();
          card.root.remove();
          cards.delete(listing.id);
          card = undefined;
        }
        if (!card) {
          card = createCard(item, images, options);
          cards.set(listing.id, card);
          observer?.observe(card.root);
        }
        card.item = item;
        const title = card.root.querySelector<HTMLElement>("h3 a")!;
        if (title.textContent !== listing.title)
          title.textContent = listing.title;
        const city = card.root.querySelector<HTMLElement>(".property-city")!;
        const location = listing.location || t("Location not supplied");
        if (city.textContent !== location) city.textContent = location;
        // Keep image, focus and externally managed price nodes on unchanged cards.
        for (const link of card.root.querySelectorAll<HTMLAnchorElement>("a")) {
          const href = options.addressLink(listing);
          if (link.getAttribute("href") !== href)
            link.setAttribute("href", href);
        }
        const position = grid.children[retained.size - 1];
        if (position !== card.root)
          grid.insertBefore(card.root, position ?? null);
        localizeCard(card);
      }
      for (const [id, card] of cards) {
        if (retained.has(id)) continue;
        observer?.unobserve(card.root);
        card.lifetime.abort();
        card.root.remove();
        cards.delete(id);
      }
      grid.dataset.count = String(cards.size);
      section.hidden = cards.size === 0;
      translate(section);
      syncTimer();
    },
    dispose() {
      disposed = true;
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
      lifetime.abort();
      motion.removeEventListener("change", onMotionChange);
      observer?.disconnect();
      for (const card of cards.values()) card.lifetime.abort();
      cards.clear();
    },
  };
}
