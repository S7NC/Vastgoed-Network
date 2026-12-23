import {
  nip19,
  verifyEvent,
  type Event,
  type EventTemplate,
} from "nostr-tools";
import type * as MapLibre from "maplibre-gl";
import "../assets/css/client.css";
import "../assets/css/composer.css";
import "../assets/css/publication-profile.css";
import {
  DISCOVERY_TAGS,
  filterListings,
  formatPrice as rawFormatPrice,
  formatPriceParts,
  latestListings,
  parseListing,
  safeUrl,
  type Listing,
  type ListingInput,
  type ListingFilters,
} from "./model";
import {
  buildPublicationTags,
  mountPublicationControls,
} from "./publication-profile";
import {
  DEFAULT_BLOSSOM,
  DEFAULT_RELAYS,
  OWN_RELAY,
  discover,
  publish,
  query,
  relayUrls,
  sign,
  strictQuery,
  prepareImage,
  uploadPreparedImage,
  type PreparedImage,
} from "./network";
import { PENDING_MEDIA_ENABLED } from "./media-config";
import {
  PENDING_MEDIA_TAG,
  pendingMediaTags,
  assertMediaGrant,
  currentListing,
} from "./pending-media";
import { clearCache, readLocal, writeLocal } from "./storage";
import {
  getLanguage,
  getLocale,
  initI18n,
  mountLanguageSelector,
  setLanguage,
  t,
  translate,
} from "./i18n";
import { renderListingDetail, bindListingGallery } from "./listing-view";
import { renderListingLoading } from "./listing-loading";
import { createEmailView } from "./email-view";
import { createPublishingIdentity } from "./publishing-identity";
import { showSignIn, type SignerSession } from "./signer-session";
import { discoverProfile, parseProfileMetadata } from "./profile-discovery";
import { mountProfileVerification } from "./profile-verification";
import { initNavigation } from "./navigation";
import { renderGuides } from "./guides";
import { renderBlog } from "./blog";
import { renderAdvertising } from "./advertising";
import { renderContact } from "./contact";
import { renderAbout } from "./about";
import { renderPresskit } from "./presskit";
import { homeHeroMarkup, renderHomeCount } from "./home";
import { homeBoostsMarkup, mountHomeBoosts } from "./home-boosts";
import { renderPrice } from "./price-view";
import {
  validatePublicationContext,
  humanizePublicationValue,
} from "./publication-presentation";
import { initCurrency } from "./currency";
import { initBoostFiat } from "./boost-fiat";
import { mountLocationPicker } from "./location-picker";
import { mountPublicationLocation } from "./publication-location";
import { mountPublicationPricing } from "./publication-pricing";
import { mountPublicationDetails } from "./publication-details";
import {
  clearPublicationErrors,
  mountPublicationValidation,
  revealPublicationError,
} from "./publication-validation";
import { renderPublicationReview } from "./publication-review";
import { mountExistingPhotos } from "./listing-photo-gallery";
import { normalizeCountry, populateCountrySelect } from "./countries";
import "../assets/css/publication-pricing.css";
import "../assets/css/publication-review.css";
import "../assets/css/publication-details.css";
import "../assets/css/listing-photo-gallery.css";
import { brandMarkup } from "./brand";
import { readResultsPage } from "./pagination";
import type { BoostClient } from "./boosts";
import { BOOST_HISTORY_TTL, boostAddress } from "./boost-protocol";

const app = document.querySelector<HTMLElement>("#app");
const params = new URLSearchParams(location.search);
const RESULTS_PER_PAGE = 24;
let resultsPage = readResultsPage(params);
const preview = import.meta.env.DEV;
const pathPage = location.pathname.split("/")[1];
const page = preview
  ? (params.get("page") ??
    ([
      "dashboard",
      "listing",
      "profile",
      "guides",
      "blog",
      "advertising",
      "contact",
      "about",
      "search",
      "presskit",
    ].includes(pathPage)
      ? pathPage
      : "home"))
  : app?.dataset.page;
if (page === "dashboard") document.body.classList.add("dashboard-client");
let pubkey = "";
let relays = DEFAULT_RELAYS;
let blossom = DEFAULT_BLOSSOM;
let events: Event[] = [];
let pending: Event | null = null;
let pendingUnresolved = false;
let editing: Event | null = null;
let profileEvent: Event | undefined;
let relayEvent: Event | undefined;
let until = Math.floor(Date.now() / 1000);
let maplibregl: typeof MapLibre | undefined;
let map: MapLibre.Map | undefined;
const markers = new Map<string, MapLibre.Marker>();
let bounds: MapLibre.LngLatBounds | undefined;
let searchBusy = false;
let searchExhausted = false;
let searchReports: string[] = [];
let searchCache: Promise<void> = Promise.resolve();
let publishing = false;
let identityGeneration = 0;
let restoreAttempt = 0;
let profileReady = false;
let profileDiscoveryStatus = "";
let profileDiscoveryIncomplete = false;
let dashboardLoading = false;
let dashboardReports: string[] = [];
let dashboardLoad = 0;
let accountWriteRelays: string[] = [];
let composerIdentityAdopted = false;
let uploadingPhotos = false;
let composerStep = 0;
let composerContextConfirmed = false;
let composerAcknowledged = false;
let composerComplete = false;
let composerPendingId = "";
let composerPublication: "initial" | "media" | "photos" | null = null;
let composerValues: Record<string, FormDataEntryValue> | null = null;
let composerDraftBaseline: string | null = null;
let composerDraftSavedAt: number | null = null;
let resetComposer = false;
let retryingPublication = false;
const queuedPhotos: {
  id: string;
  file: File;
  url: string;
  uploaded?: string;
  prepared?: PreparedImage;
}[] = [];
let detailContext:
  { listing: Listing; publisher: Record<string, unknown> } | undefined;
let previewDialog: HTMLDialogElement | undefined;
let previewListing: Listing | undefined;
const priceListings = new Map<string, Listing>();
let boostListings = new Map<string, Listing>();
let boostedAddresses = new Set<string>();
let boostLoading = false;
let boostRenderFrame = 0;
const boostAttempts = new Map<string, number>();
const boostChecks = new Map<string, { id: string; at: number }>();
const boostListingReads = new Map<string, Promise<Listing | null>>();
let boosts: BoostClient | undefined;
let homeBoosts: ReturnType<typeof mountHomeBoosts> | undefined;
const boostFeatureEnabled =
  (import.meta as ImportMeta & { env: Record<string, string | undefined> }).env
    .VITE_BOOSTS_ENABLED !== "false";
const formatPrice = (listing: Listing, compact = false) => {
  if (listing.price === null) return t("On request");
  const parts = compact
    ? formatPriceParts({ ...listing, frequency: "" }, getLocale())
    : null;
  const amount = parts
    ? `${parts.original ? "~ " : ""}${parts.amount}`
    : rawFormatPrice({ ...listing, frequency: "" }, getLocale());
  return listing.frequency ? `${amount} / ${t(listing.frequency)}` : amount;
};
const priceMarkup = (listing: Listing) => {
  priceListings.set(listing.address, listing);
  return `<span data-price-address="${escape(listing.address)}">${renderPrice(listing)}</span>`;
};

const escape = (value: unknown) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );
const now = () => Math.floor(Date.now() / 1000);
const npub = (key: string) => nip19.npubEncode(key);
const route = (name: string, values: Record<string, string> = {}) => {
  const query = new URLSearchParams(values);
  if (
    getLanguage() !== "en" ||
    new URLSearchParams(location.search).has("lang")
  )
    query.set("lang", getLanguage());
  if (preview && name !== "home" && name !== "search") {
    query.set("page", name);
    return `/?${query}`;
  }
  return `/${name === "home" ? "" : `${name}/`}${query.size ? `?${query}` : ""}`;
};
const addressLink = (listing: Listing) =>
  route("listing", {
    address: nip19.naddrEncode({
      kind: 30402,
      pubkey: listing.pubkey,
      identifier: listing.identifier,
      relays: [OWN_RELAY],
    }),
  });
const message = (text: string, error = false) => {
  let node = document.querySelector<HTMLElement>("#app-message");
  if (!node) {
    node = document.createElement("p");
    node.id = "app-message";
    node.setAttribute("role", "status");
    (app?.querySelector(".client-main") ?? app)?.prepend(node);
  }
  node.className = `notice ${error ? "error" : "success"}`;
  node.textContent = text;
};
const run = (action: () => Promise<void>) => {
  void action().catch((error) =>
    message(
      error instanceof Error ? error.message : "Something went wrong.",
      true,
    ),
  );
};
const field = (
  name: string,
  label: string,
  value = "",
  type = "text",
  extra = "",
) =>
  `<label class="field">${label}<input name="${name}" type="${type}" value="${escape(value)}" ${extra}></label>`;
const select = (
  name: string,
  label: string,
  choices: string[][],
  value = "",
) => {
  if (value && !choices.some(([key]) => key === value))
    choices = [...choices, [value, value]];
  return `<label class="field">${label}<select name="${name}">${choices.map(([key, text]) => `<option value="${escape(key)}" ${key === value ? "selected" : ""}>${escape(text)}</option>`).join("")}</select></label>`;
};
const types = [
  ["", "All property types"],
  ["apartment", "Apartment"],
  ["house", "House"],
  ["land", "Land"],
  ["commercial", "Commercial"],
  ["residential", "Residential"],
  ["industrial", "Industrial"],
  ["other", "Other"],
];
const categories = [
  ["", "All property types"],
  ["land", "Land"],
  ["residential", "Residential"],
  ["commercial", "Commercial"],
  ["industrial", "Industrial"],
];
const publishingIdentity = createPublishingIdentity({
  getPubkey: () => pubkey,
  isEditing: () => !!editing,
  adopt: adoptPublishingIdentity,
  notify: message,
  changed: updateComposerControls,
});

function merge(incoming: Event[]) {
  if (!Array.isArray(incoming) || !incoming.length) return;
  const unique = new Map(events.map((event) => [event.id, event]));
  for (const event of incoming) {
    try {
      if (verifyEvent(event) && event.created_at <= now() + 60)
        unique.set(event.id, event);
    } catch {
      /* Untrusted relay data. */
    }
  }
  const values = [...unique.values()];
  // Deletion requests must outlive ordinary cache eviction to suppress old copies.
  events = [
    ...values.filter((event) => event.kind !== 5).slice(-5000),
    ...values.filter((event) => event.kind === 5),
  ];
}

function deleted(event: Event) {
  const address = `${event.kind}:${event.pubkey}:${event.tags.find((t) => t[0] === "d")?.[1] ?? ""}`;
  return events.some(
    (deletion) =>
      deletion.kind === 5 &&
      deletion.pubkey === event.pubkey &&
      deletion.tags.some(
        (tag) =>
          (tag[0] === "e" && tag[1] === event.id) ||
          (tag[0] === "a" &&
            tag[1] === address &&
            deletion.created_at >= event.created_at),
      ),
  );
}

function listings() {
  const removed = new Set(events.filter(deleted).map((event) => event.id));
  return latestListings(events).filter((listing) => !removed.has(listing.id));
}

async function loadDeletions(authors: string[], source = events) {
  if (!authors.length) return;
  const authorSet = new Set(authors);
  const candidates = source.filter(
    (event) => event.kind === 30402 && authorSet.has(event.pubkey),
  );
  for (let i = 0; i < candidates.length; i += 10) {
    const batch = candidates.slice(i, i + 10);
    const filter = {
      kinds: [5],
      authors: [...new Set(batch.map((event) => event.pubkey))],
      limit: 100,
    };
    const results = await Promise.all([
      strictQuery({
        ...filter,
        "#a": [
          ...new Set(
            batch.map(
              (event) =>
                `30402:${event.pubkey}:${event.tags.find((tag) => tag[0] === "d")?.[1] ?? ""}`,
            ),
          ),
        ],
      }),
      strictQuery({ ...filter, "#e": batch.map((event) => event.id) }),
    ]);
    merge(results.flat());
  }
}

function card(listing: Listing) {
  const fact = (path: string, text: string) =>
    `<li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="${path}"/></svg>${escape(text)}</li>`;
  const photoCount = new Set(listing.images.map(safeUrl).filter(Boolean)).size;
  const transaction =
    listing.transaction === "sale"
      ? "For sale"
      : listing.transaction === "rent"
        ? "For rent"
        : "";
  const customType =
    listing.propertyType &&
    !types.some(
      ([value, label]) =>
        value && [value, label].includes(listing.propertyType),
    );
  const facts = `${listing.bedrooms !== null ? fact("M3 18v3 M21 18v3 M3 18h18V9H3z M3 13h18 M7 9V6h10v3", `${listing.bedrooms} ${listing.bedrooms === 1 ? "bed" : "beds"}`) : ""}${listing.bathrooms !== null ? fact("M3 12h18 M5 12V5a2 2 0 0 1 4 0 M4 12l1 7h14l1-7 M7 19v2 M17 19v2", `${listing.bathrooms} ${listing.bathrooms === 1 ? "bath" : "baths"}`) : ""}${listing.area !== null ? fact("M4 4h16v16H4z M8 16l8-8 M8 8h8v8", `${listing.area} m²`) : ""}`;
  return `<article class="property-card" data-listing-address="${escape(listing.address)}">
    <a href="${addressLink(listing)}" class="property-image" aria-label="View ${escape(listing.title)}">
      ${listing.images[0] ? `<img src="${escape(listing.images[0])}" alt="${escape(listing.title)}" loading="lazy" decoding="async" referrerpolicy="no-referrer">` : '<span class="image-placeholder"><span class="placeholder-line"></span>No photograph supplied</span>'}
      <span class="card-open" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 18L18 6 M6 6h12v12"/></svg></span>
    </a>
    <div class="property-body">
      ${(page === "home" || page === "search") && boostedAddresses.has(listing.address) ? '<span class="boost-advertising" data-i18n="Boosted" title="Paid placement">Boosted</span>' : ""}
      <p class="property-city">${escape(listing.location || "Location not supplied")}</p>
      <p class="price">${priceMarkup(listing)}</p>
      <h3><a href="${addressLink(listing)}">${escape(listing.title)}</a></h3>
      ${facts ? `<ul class="property-facts">${facts}</ul>` : ""}
      <p class="property-footnote"><span class="property-footnote-classification"><span class="property-footnote-type"${customType ? " data-user-content" : ""}>${escape(listing.propertyType || "Real estate")}</span>${transaction ? `<span class="property-footnote-transaction" data-i18n="${transaction}">${transaction}</span>` : ""}</span>${photoCount ? `<span class="property-footnote-photos" data-photo-count="${photoCount}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><path d="M4 6h4l2-3h4l2 3h4a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1Z"/><circle cx="12" cy="13" r="4"/></svg><span class="property-footnote-label" data-i18n="Photos">Photos</span> <span>${photoCount}</span></span>` : ""}</p>
    </div>
  </article>`;
}

function initSearch() {
  if (!app) return;
  const home = page === "home";
  app.classList.toggle("home-search", home);
  app.setAttribute("aria-label", home ? "Home" : "Property search");
  if (!home)
    document
      .querySelector<HTMLElement>(".publish-section")
      ?.setAttribute("hidden", "");
  const get = (key: string) => params.get(key) ?? "";
  const icon = (path: string) =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="${path}"/></svg>`;
  app.innerHTML = `
    ${home ? homeHeroMarkup() : ""}
    ${
      home
        ? `<section class="home-professional-cta" aria-labelledby="home-professional-title">
      <div class="home-professional-brand" data-user-content>
        <svg viewBox="0 0 48 48" width="48" height="48" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true" focusable="false"><rect x="5" y="7" width="38" height="28" rx="2"/><path d="M17 42h14M24 35v7M15 29V19a9 9 0 0 1 18 0v10H15ZM24 10v19M15 21h18"/></svg>
        <span>ScreenEstate<span class="home-professional-domain">screenestate.com</span></span>
      </div>
      <div>
        <h2 id="home-professional-title">Are you a real estate professional?</h2>
        <p>Bring your agency online with ScreenEstate.</p>
      </div>
      <a class="button" href="https://ScreenEstate.com" target="_blank" rel="noopener noreferrer"><span>Discover ScreenEstate</span>${icon("M7 17 17 7 M7 7h10v10")}</a>
    </section>`
        : ""
    }
    ${home && boostFeatureEnabled ? homeBoostsMarkup() : ""}
    ${
      home
        ? ""
        : `
    <div class="search-heading">
      <div class="search-title"><p class="eyebrow">Property, without borders</p><h1>Find your next place.</h1></div>
      <div class="search-network-stat"><span class="network-live" aria-hidden="true"></span><strong data-loaded-count>0</strong><span>active listings loaded</span></div>
    </div>`
    }
    <form id="search-form" class="search-form">
      <div class="property-searchbar ${home ? "home-searchbar" : ""}">
        ${home ? `<fieldset class="transaction-toggle"><legend>Looking to</legend><label><input type="radio" name="transaction" value="sale" ${get("transaction") !== "rent" ? "checked" : ""}><span>For sale</span></label><label><input type="radio" name="transaction" value="rent" ${get("transaction") === "rent" ? "checked" : ""}><span>For rent</span></label></fieldset>` : ""}
        <div class="search-primary">
          ${field("location", "Place or region", get("location"), "search", 'placeholder="City or region"')}
          ${home ? "" : field("query", "Keywords", get("query"), "search", 'placeholder="Search listing text"')}
          ${
            home
              ? ""
              : select(
                  "transaction",
                  "Looking to",
                  [
                    ["", "Buy or rent"],
                    ["sale", "Buy"],
                    ["rent", "Rent"],
                  ],
                  get("transaction"),
                )
          }
          ${select("propertyType", "Property type", home ? categories : types, get("propertyType"))}
          <button class="button" type="submit">${icon("M21 21l-5-5 M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15")}${home ? "Search" : "Apply filters"}</button>
        </div>
        <div class="search-secondary">
          ${
            home
              ? `<a class="text-link" id="advanced-search-link" href="${escape(route("search"))}">Advanced search</a>`
              : `
          <button type="button" id="toggle-filters" aria-expanded="true" aria-controls="advanced-filters">${icon("M4 7h16 M4 17h16 M8 4v6 M16 14v6")}Hide filters <span data-filter-count hidden>0</span></button>
          <button type="button" id="reset-search">Reset</button>
          <p class="search-hint">An open property network. No login to explore.</p>`
          }
        </div>
        ${
          home
            ? ""
            : `<div class="advanced-filters" id="advanced-filters">
          ${select("country", "Country", [["", "All countries"]], "")}
          ${field("currency", "Currency", get("currency"), "text", 'placeholder="EUR, USD" maxlength="3"')}
          ${field("minPrice", "Minimum price", get("minPrice"), "number", 'min="0" step="any"')}
          ${field("maxPrice", "Maximum price", get("maxPrice"), "number", 'min="0" step="any"')}
          ${field("bedrooms", "Minimum bedrooms", get("bedrooms"), "number", 'min="0"')}
          ${select(
            "frequency",
            "Price period",
            [
              ["", "Any period"],
              ["once", "One-time price"],
              ["month", "Per month"],
              ["week", "Per week"],
              ["year", "Per year"],
              ["day", "Per day"],
            ],
            get("frequency"),
          )}
        </div>`
        }
      </div>
      <p class="search-validation" id="search-validation" role="status" hidden></p>
      <p class="search-hint" id="search-data-feedback" role="status" hidden></p>
    </form>
    ${home ? `<section class="home-collection-heading" id="home-listings" aria-labelledby="home-collection-title"><div><p class="eyebrow">Explore the collection</p><h2 id="home-collection-title">A little closer to your next place.</h2><p>Recent listings from the network. Sale, rent, and listings awaiting classification.</p></div><a class="home-browse-link" href="${escape(route("search"))}">Browse all properties <span aria-hidden="true">&#8599;</span></a></section>` : ""}
    <div class="search-overview">
      <div class="search-result-heading"><h2><span data-match-count>0</span> properties to explore</h2><p id="result-count" role="status" aria-live="polite"></p></div>
      <div class="search-tools">
        <div class="sort-field"><label for="sort-order">Sort</label><select id="sort-order"><option value="newest">Newest first</option><option value="oldest" ${get("sort") === "oldest" ? "selected" : ""}>Oldest first</option></select></div>
        <div class="listing-presentation" role="group" aria-label="Listing presentation">
          <button type="button" data-listing-view="grid" aria-pressed="true">Grid</button>
          <button type="button" data-listing-view="list" aria-pressed="false">List</button>
        </div>
        ${
          home
            ? ""
            : `<div class="view-switch" role="group" aria-label="Search layout">
          <button type="button" id="view-list" data-search-view="list" aria-pressed="true">${icon("M3 6h18 M3 12h18 M3 18h18")}Filters</button>
          <button type="button" id="view-map" data-search-view="map" aria-pressed="false">${icon("M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2z M9 3v16 M15 5v16")}Define search area on map</button>
        </div>`
        }
      </div>
    </div>
    ${home ? "" : '<div id="area-filter-status" class="area-filter-status" role="status" hidden><span>Search area applied</span><button type="button" id="remove-area" class="button-secondary button-small">Remove area</button></div>'}
    <div class="search-layout" data-view="list">
      <section class="results-panel" aria-label="Property results" tabindex="-1"><div id="listing-grid" class="listing-grid" data-presentation="grid" aria-busy="true"></div><nav id="listing-pagination" class="listing-pagination" aria-label="Listing pagination" hidden></nav></section>
      ${
        home
          ? ""
          : `
      <aside class="map-panel" aria-label="Property map">
        <p class="map-area-instructions">Position the map to choose your search area, then apply it to your filters.</p>
        <div class="map-toolbar"><button id="search-area" class="button-secondary button-small" disabled>Apply this area</button><button id="clear-area" class="button-secondary button-small" hidden>Clear area</button></div>
        <div id="property-map"></div>
        <div class="map-caption"><span class="map-status"><span data-mapped-count>0</span> properties on the map</span><span>Map shows loaded matches, not just this page.</span><span>Locations may be approximate</span></div>
        <p id="map-feedback" class="map-feedback" role="status" hidden></p>
      </aside>`
      }
    </div>
    <div class="search-load-actions"><button id="load-more" class="button">Load more from relays</button><button id="refresh" class="button-secondary">Refresh latest</button></div>
    <p id="search-network-feedback" role="status" hidden></p>`;
  const boostSection = document.querySelector<HTMLElement>("#home-boosts");
  if (boostSection) {
    homeBoosts = mountHomeBoosts(boostSection);
  }
  const searchCountry = document.querySelector<HTMLSelectElement>(
    '#search-form [name="country"]',
  );
  if (searchCountry) {
    const localizeCountry = () =>
      populateCountrySelect(searchCountry, getLanguage(), t("All countries"));
    populateCountrySelect(
      searchCountry,
      getLanguage(),
      t("All countries"),
      get("country"),
    );
    window.addEventListener("vastgoed:languagechange", localizeCountry);
    const code = get("country");
    if (code && code !== normalizeCountry(code)) {
      const url = new URL(location.href);
      url.searchParams.set("country", normalizeCountry(code));
      history.replaceState(null, "", url);
    }
  }
  if (home)
    document
      .querySelector("#home-search-slot")!
      .append(document.querySelector("#search-form")!);
  document
    .querySelector("#search-form")
    ?.addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget as HTMLFormElement);
      if (home) {
        location.assign(
          route(
            "search",
            Object.fromEntries(
              [...data].filter(([, value]) => String(value).trim()),
            ) as Record<string, string>,
          ),
        );
        return;
      }
      const next = new URLSearchParams(location.search);
      for (const [key, value] of data) {
        if (String(value).trim()) next.set(key, String(value));
        else next.delete(key);
      }
      resultsPage = 1;
      next.delete("p");
      history.pushState(null, "", `${location.pathname}?${next}`);
      renderResults();
    });
  const advancedLink = document.querySelector<HTMLAnchorElement>(
    "#advanced-search-link",
  );
  if (advancedLink) {
    const updateAdvancedLink = () => {
      const form = document.querySelector<HTMLFormElement>("#search-form")!;
      const values = Object.fromEntries(
        [...new FormData(form)].filter(([, value]) => String(value).trim()),
      ) as Record<string, string>;
      advancedLink.href = route("search", values);
    };
    updateAdvancedLink();
    document
      .querySelector("#search-form")!
      .addEventListener("input", updateAdvancedLink);
    document
      .querySelector("#search-form")!
      .addEventListener("change", updateAdvancedLink);
    advancedLink.addEventListener("click", updateAdvancedLink);
    window.addEventListener("vastgoed:languagechange", updateAdvancedLink);
    window.addEventListener("popstate", updateAdvancedLink);
  }
  document
    .querySelectorAll<HTMLButtonElement>("[data-listing-view]")
    .forEach((button) => {
      button.addEventListener("click", () => {
        document.querySelector<HTMLElement>(
          "#listing-grid",
        )!.dataset.presentation = button.dataset.listingView;
        document
          .querySelectorAll<HTMLButtonElement>("[data-listing-view]")
          .forEach((control) => {
            control.setAttribute("aria-pressed", String(control === button));
          });
      });
    });
  document.querySelector("#reset-search")?.addEventListener("click", () => {
    (document.querySelector("#search-form") as HTMLFormElement).reset();
    document
      .querySelectorAll<HTMLInputElement>("#search-form input")
      .forEach((input) => (input.value = ""));
    document
      .querySelectorAll<HTMLSelectElement>("#search-form select")
      .forEach((input) => (input.value = ""));
    bounds = undefined;
    resultsPage = 1;
    document.querySelector<HTMLSelectElement>("#sort-order")!.value = "newest";
    history.pushState(null, "", route("search"));
    renderResults();
  });
  document
    .querySelector("#toggle-filters")
    ?.addEventListener("click", (event) => {
      const filters = document.querySelector<HTMLElement>("#advanced-filters")!;
      filters.hidden = !filters.hidden;
      (event.currentTarget as HTMLElement).setAttribute(
        "aria-expanded",
        String(!filters.hidden),
      );
      const label = (event.currentTarget as HTMLElement).childNodes;
      for (const node of label)
        if (node.nodeType === Node.TEXT_NODE)
          node.textContent = t(
            filters.hidden ? "Show filters" : "Hide filters",
          );
    });
  let mapLoading = false;
  const setSearchView = (view: string) => {
    document.querySelector<HTMLElement>(".search-layout")!.dataset.view = view;
    document
      .querySelectorAll<HTMLElement>("[data-search-view]")
      .forEach((button) =>
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.searchView === view),
        ),
      );
    requestAnimationFrame(() => map?.resize());
    if (view === "map" && !map && !mapLoading) {
      mapLoading = true;
      run(async () => {
        try {
          await createMap();
          const button =
            document.querySelector<HTMLButtonElement>("#search-area");
          if (button) button.disabled = !map;
          renderResults();
        } finally {
          mapLoading = false;
        }
      });
    }
  };
  setSearchView("list");
  document
    .querySelectorAll<HTMLElement>("[data-search-view]")
    .forEach((button) =>
      button.addEventListener("click", () =>
        setSearchView(button.dataset.searchView!),
      ),
    );
  document.querySelector("#sort-order")?.addEventListener("change", () => {
    resultsPage = 1;
    const url = new URL(location.href);
    url.searchParams.delete("p");
    if (
      document.querySelector<HTMLSelectElement>("#sort-order")!.value ===
      "oldest"
    )
      url.searchParams.set("sort", "oldest");
    else url.searchParams.delete("sort");
    history.pushState(null, "", url);
    renderResults();
  });
  document
    .querySelector("#load-more")
    ?.addEventListener("click", () => run(loadSearch));
  document.querySelector("#refresh")?.addEventListener("click", () => {
    until = now();
    searchExhausted = false;
    run(loadSearch);
  });
  document.querySelector("#search-area")?.addEventListener("click", () => {
    if (!map) return;
    bounds = map?.getBounds();
    resultsPage = 1;
    const url = new URL(location.href);
    url.searchParams.delete("p");
    history.replaceState(null, "", url);
    setSearchView("list");
    renderResults();
  });
  const clearArea = () => {
    bounds = undefined;
    resultsPage = 1;
    const url = new URL(location.href);
    url.searchParams.delete("p");
    history.replaceState(null, "", url);
    renderResults();
  };
  document.querySelector("#clear-area")?.addEventListener("click", clearArea);
  document.querySelector("#remove-area")?.addEventListener("click", clearArea);
  renderResults();
  run(loadSearch);
}

async function createMap() {
  try {
    ({ maplibregl } = await import("./map"));
    map = new maplibregl.Map({
      container: "property-map",
      style: "https://tiles.openfreemap.org/styles/positron",
      bounds: [
        [-25, 34],
        [45, 71],
      ],
      fitBoundsOptions: { padding: 24, maxZoom: 3.5 },
      renderWorldCopies: false,
      minZoom: 1,
      maxZoom: 18,
      attributionControl: { compact: true },
    });
    map.addControl(new maplibregl.NavigationControl(), "top-right");
    const currentMap = map;
    currentMap.on("style.load", () =>
      currentMap.setProjection({ type: "mercator" }),
    );
    let resizeFrame = 0;
    const resizeObserver = new ResizeObserver(() => {
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => {
        const container = currentMap.getContainer();
        if (container.clientWidth && container.clientHeight)
          currentMap.resize();
      });
    });
    resizeObserver.observe(currentMap.getContainer());
    currentMap.once("remove", () => {
      resizeObserver.disconnect();
      cancelAnimationFrame(resizeFrame);
    });
    let warned = false;
    map.on("error", () => {
      if (!warned) {
        warned = true;
        const feedback = document.querySelector<HTMLElement>("#map-feedback");
        if (feedback) {
          feedback.hidden = false;
          feedback.textContent =
            "Map tiles could not be loaded. Property results are still available.";
        } else
          message(
            "Map tiles could not be loaded. Property details are still available.",
            true,
          );
      }
    });
  } catch {
    message("The map needs WebGL. Listing search is still available.", true);
  }
}

function renderResults() {
  const form = document.querySelector<HTMLFormElement>("#search-form");
  if (!form) return;
  const filters = Object.fromEntries(
    new URLSearchParams(location.search),
  ) as ListingFilters;
  const current = listings();
  boostListings = new Map(current.map((listing) => [listing.address, listing]));
  boostedAddresses = new Set(
    (boosts?.placements() ?? [])
      .filter((placement) => !!boosts?.placement(placement.address))
      .map((placement) => placement.address),
  );
  homeBoosts?.render(
    (boosts?.recentPlacements() ?? [])
      .map((placement) => boostListings.get(placement.address))
      .filter(
        (listing): listing is Listing =>
          !!listing && isBoostListingVerified(listing),
      )
      .slice(0, 3)
      .map((listing) => ({
        listing,
        active: boostedAddresses.has(listing.address),
      })),
    { addressLink, priceMarkup },
  );
  const all = current.filter((listing) =>
    listing.rawEvent.tags.some(
      (tag) => tag[0] === "t" && DISCOVERY_TAGS.includes(tag[1]),
    ),
  );
  const filtered = (
    page === "home" ? all : filterListings(all, filters)
  ).filter(
    (listing) =>
      !bounds ||
      (listing.latitude !== null &&
        listing.longitude !== null &&
        bounds.contains([listing.longitude, listing.latitude])),
  );
  if (
    document.querySelector<HTMLSelectElement>("#sort-order")?.value === "oldest"
  )
    filtered.reverse();
  filtered.sort(
    (a, b) =>
      Number(boostedAddresses.has(b.address)) -
      Number(boostedAddresses.has(a.address)),
  );
  const pageCount = Math.max(1, Math.ceil(filtered.length / RESULTS_PER_PAGE));
  const currentPage = Math.min(resultsPage, pageCount);
  const pageStart = (currentPage - 1) * RESULTS_PER_PAGE;
  const pageListings = filtered.slice(pageStart, pageStart + RESULTS_PER_PAGE);
  const advancedCount = [
    "country",
    "currency",
    "minPrice",
    "maxPrice",
    "bedrooms",
    "frequency",
  ].filter((key) =>
    String(filters[key as keyof ListingFilters] ?? "").trim(),
  ).length;
  const countBadge = document.querySelector<HTMLElement>("[data-filter-count]");
  if (countBadge) {
    countBadge.textContent = String(advancedCount);
    countBadge.hidden = !advancedCount;
  }
  const loadedCount = document.querySelector<HTMLElement>(
    "[data-loaded-count]",
  )!;
  if (page === "home") renderHomeCount(loadedCount, all.length, getLocale());
  else loadedCount.textContent = all.length.toLocaleString(getLocale());
  const homeCountLabel = document.querySelector<HTMLElement>(
    "[data-home-listing-label]",
  );
  if (homeCountLabel) {
    const key = all.length === 1 ? "property," : "properties,";
    homeCountLabel.dataset.i18n = key;
    homeCountLabel.textContent = t(key);
  }
  document.querySelector("[data-match-count]")!.textContent =
    filtered.length.toLocaleString(getLocale());
  document
    .querySelector("#listing-grid")!
    .setAttribute("aria-busy", String(searchBusy));
  const validation = document.querySelector<HTMLElement>("#search-validation")!;
  const needsCurrency =
    !!(filters.minPrice || filters.maxPrice) && !filters.currency?.trim();
  const needsPeriod =
    !!(filters.minPrice || filters.maxPrice) &&
    !filters.frequency &&
    filters.transaction !== "sale";
  const invalidRange =
    !!filters.minPrice &&
    !!filters.maxPrice &&
    Number(filters.minPrice) > Number(filters.maxPrice);
  validation.hidden = !needsCurrency && !invalidRange && !needsPeriod;
  validation.textContent = needsCurrency
    ? "Choose a currency in More filters before applying a price range. Different currencies cannot be compared directly."
    : invalidRange
      ? "Minimum price must not be higher than maximum price."
      : needsPeriod
        ? "Choose a price period in More filters, or select Buy for one-time prices. Weekly and monthly rents cannot be compared directly."
        : "";
  const missingFacts = [
    filters.country && all.some((listing) => !listing.country)
      ? "Listings without a published country code are excluded by the country filter."
      : "",
    filters.bedrooms && all.some((listing) => listing.bedrooms === null)
      ? "Listings without published bedroom counts are excluded by the bedroom filter. Total rooms are not treated as bedrooms."
      : "",
  ].filter(Boolean);
  const dataFeedback = document.querySelector<HTMLElement>(
    "#search-data-feedback",
  )!;
  dataFeedback.hidden = !missingFacts.length;
  dataFeedback.textContent = missingFacts.join(" ");
  document.querySelector("#listing-grid")!.innerHTML = filtered.length
    ? pageListings.map(card).join("")
    : `<div class="empty-state"><div class="empty-illustration" aria-hidden="true"></div><p class="eyebrow">An open door to something new</p><h3>${searchBusy ? "Exploring the property network..." : "Your next place is out there."}</h3><p>${searchBusy ? "Searching connected relays for property listings. Results will appear as they arrive." : "No matching properties loaded yet. Try a broader search or load more from the network."}</p><a class="button" href="${route("dashboard")}#editor">Have a place to share? Publish for free</a><p class="empty-caption">Your property. Your identity. No listing fee from Vastgoed.</p><a class="text-link" href="/guides/#newsletter">Get a fresh perspective. Join the email list</a></div>`;
  const pagination = document.querySelector<HTMLElement>(
    "#listing-pagination",
  )!;
  pagination.hidden = !filtered.length;
  const number = (value: number) => value.toLocaleString(getLocale());
  const pages = [
    ...new Set([1, pageCount, currentPage - 1, currentPage, currentPage + 1]),
  ]
    .filter((value) => value >= 1 && value <= pageCount)
    .sort((a, b) => a - b);
  let previous = 0;
  const pageButtons = pages
    .map((value) => {
      const gap =
        previous && value - previous > 1
          ? '<span aria-hidden="true">…</span>'
          : "";
      previous = value;
      return `${gap}<button type="button" data-results-page="${value}" aria-label="${escape(t("Go to page {page}", { page: number(value) }))}" ${value === currentPage ? 'aria-current="page"' : ""}>${number(value)}</button>`;
    })
    .join("");
  pagination.innerHTML = `<div class="pagination-summary" role="status" aria-live="polite"><span>${escape(t("Showing {from} to {to} of {total} loaded matches", { from: number(filtered.length ? pageStart + 1 : 0), to: number(pageStart + pageListings.length), total: number(filtered.length) }))}</span><span>${escape(t("Page {current} of {total}", { current: number(currentPage), total: number(pageCount) }))}</span></div><div class="pagination-controls"><button type="button" data-results-page="${currentPage - 1}" ${currentPage === 1 ? "disabled" : ""}>${escape(t("Previous page"))}</button>${pageButtons}<button type="button" data-results-page="${currentPage + 1}" ${currentPage === pageCount ? "disabled" : ""}>${escape(t("Next page"))}</button></div>`;
  pagination
    .querySelectorAll<HTMLButtonElement>("[data-results-page]")
    .forEach((button) =>
      button.addEventListener("click", () => {
        const next = Number(button.dataset.resultsPage);
        if (
          !Number.isSafeInteger(next) ||
          next < 1 ||
          next > pageCount ||
          next === currentPage
        )
          return;
        resultsPage = next;
        const url = new URL(location.href);
        if (next === 1) url.searchParams.delete("p");
        else url.searchParams.set("p", String(next));
        history.pushState(null, "", url);
        renderResults();
        const panel = document.querySelector<HTMLElement>(".results-panel")!;
        panel.focus({ preventScroll: true });
        panel.scrollIntoView({ block: "start" });
      }),
    );
  document.querySelector("#result-count")!.textContent =
    `${filtered.length} matching properties / ${all.length} active properties loaded${searchBusy ? " · Loading…" : ""}${bounds ? " · Map area applied" : ""}`;
  const clearArea = document.querySelector<HTMLButtonElement>("#clear-area");
  if (clearArea) clearArea.hidden = !bounds;
  const areaStatus = document.querySelector<HTMLElement>("#area-filter-status");
  if (areaStatus) areaStatus.hidden = !bounds;
  const mappable = filtered
    .filter(
      (listing) => listing.latitude !== null && listing.longitude !== null,
    )
    .slice(0, 300);
  const mappedCount = document.querySelector("[data-mapped-count]");
  if (mappedCount) mappedCount.textContent = String(mappable.length);
  const mappedAddresses = new Set(mappable.map((listing) => listing.address));
  for (const [address, marker] of markers) {
    if (!mappedAddresses.has(address)) {
      marker.remove();
      markers.delete(address);
    }
  }
  if (map && maplibregl) {
    for (const listing of mappable) {
      if (listing.latitude === null || listing.longitude === null) continue;
      const link = document.createElement("a");
      link.href = addressLink(listing);
      link.textContent = `${listing.title} · ${formatPrice(listing)}`;
      const existing = markers.get(listing.address);
      const pin = existing?.getElement() ?? document.createElement("button");
      pin.setAttribute("type", "button");
      pin.classList.add("property-price-pin");
      pin.textContent = formatPrice(listing, true);
      pin.setAttribute(
        "aria-label",
        `${listing.title}, ${formatPrice(listing)}`,
      );
      if (existing) {
        existing.setLngLat([listing.longitude, listing.latitude]);
        existing.getPopup()?.setDOMContent(link);
      } else {
        markers.set(
          listing.address,
          new maplibregl.Marker({ element: pin, anchor: "bottom" })
            .setLngLat([listing.longitude, listing.latitude])
            .setPopup(new maplibregl.Popup().setDOMContent(link))
            .addTo(map),
        );
      }
    }
  }
}

async function startBoosts() {
  if (
    !boostFeatureEnabled ||
    !["home", "search", "listing"].includes(page ?? "")
  )
    return;
  try {
    const { createBoosts } = await import("./boosts");
    boosts?.dispose();
    boosts = createBoosts({
      findListing: (address) => boostListings.get(address),
      checkListing: checkBoostListing,
      isListingVerified: isBoostListingVerified,
      onChange: refreshBoosts,
    });
    boosts.start();
    refreshBoosts();
  } catch {
    /* Optional advertising must not block property discovery. */
  }
}

function boostButton(listing: Listing) {
  if (
    page !== "listing" ||
    listing.status !== "active" ||
    listing.rawEvent.tags.some(
      (tag) =>
        tag[0] === "expiration" &&
        (!Number.isSafeInteger(Number(tag[1])) || Number(tag[1]) <= now()),
    )
  )
    return "";
  return boostFeatureEnabled
    ? `<span class="boost-slot" data-boost-slot="${escape(listing.address)}">${boosts?.button(listing) ?? `<button type="button" class="boost-button" data-boost-address="${escape(listing.address)}" disabled title="${escape(`${t("Boost Listing")}: ${t("Boost payments are not enabled yet.")}`)}"><svg class="boost-button-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="m13 2-9 12h7l-1 8 10-13h-8z"/></svg><span data-boost-label>${escape(t("Boost Listing"))}</span></button>`}</span>`
    : "";
}

function isBoostListingVerified(listing: Listing) {
  const checked = boostChecks.get(listing.address);
  return (
    checked?.id === listing.id &&
    checked.at >= now() - BOOST_HISTORY_TTL &&
    !listing.rawEvent.tags.some(
      (tag) =>
        tag[0] === "expiration" &&
        (!Number.isSafeInteger(Number(tag[1])) || Number(tag[1]) <= now()),
    )
  );
}

function checkBoostListing(address: string): Promise<Listing | null> {
  const target = boostAddress(address);
  if (!target) return Promise.resolve(null);
  const pending = boostListingReads.get(address);
  if (pending) return pending;
  const work = (async () => {
    boostChecks.delete(address);
    try {
      const batch = await strictQuery({
        kinds: [30402],
        authors: [target.author],
        "#d": [target.identifier],
        limit: 100,
      });
      merge(batch.filter((event) => parseListing(event)?.status !== "active"));
      await loadDeletions([target.author], batch);
      merge(batch);
      const listing = latestListings(
        batch.filter((event) => event.created_at <= now() + 60),
      ).find((item) => item.address === address);
      if (
        !listing ||
        deleted(listing.rawEvent) ||
        !listing.rawEvent.tags.some(
          (tag) => tag[0] === "t" && DISCOVERY_TAGS.includes(tag[1]),
        )
      ) {
        boostListings.delete(address);
        return null;
      }
      boostListings.set(address, listing);
      boostChecks.set(address, { id: listing.id, at: now() });
      return listing;
    } finally {
      boostListingReads.delete(address);
      refreshBoosts();
    }
  })();
  boostListingReads.set(address, work);
  return work;
}

function refreshBoosts() {
  document
    .querySelectorAll<HTMLElement>("[data-boost-slot]")
    .forEach((slot) => {
      if (slot.querySelector("button")) return;
      const listing = boostListings.get(slot.dataset.boostSlot ?? "");
      if (listing) slot.innerHTML = boosts?.button(listing) ?? "";
    });
  boosts?.refreshButtons();
  if (page !== "home" && page !== "search") return;
  if (!boostRenderFrame)
    boostRenderFrame = requestAnimationFrame(() => {
      boostRenderFrame = 0;
      renderResults();
    });
  void loadBoostListings();
}

async function loadBoostListings() {
  if (!boosts || boostLoading || (page !== "home" && page !== "search")) return;
  boostLoading = true;
  try {
    for (const [key, attempted] of boostAttempts)
      if (attempted < now() - 300) boostAttempts.delete(key);
    for (const [address, checked] of boostChecks)
      if (checked.at < now() - 300) boostChecks.delete(address);
    const batches = [boosts.placements()];
    if (page === "home") batches.push(boosts.recentPlacements());
    for (const [index, targets] of batches.entries()) {
      const missing = targets.filter((placement) => {
        const key = `${placement.address}:${placement.listing_event_id}`;
        return (
          (!boostListings.has(placement.address) ||
            !isBoostListingVerified(boostListings.get(placement.address)!) ||
            boostChecks.get(placement.address)!.at <= now() - 30) &&
          (boostAttempts.get(key) ?? 0) <= now() - 30
        );
      });
      for (let offset = 0; offset < missing.length; offset += 8) {
        if (index === 1) {
          // Backfill older boosts only until three newer available properties are verified.
          const firstUnchecked = targets.findIndex(
            (target) => target.address === missing[offset].address,
          );
          const verified = targets.slice(0, firstUnchecked).filter((target) => {
            const listing = boostListings.get(target.address);
            return listing && isBoostListingVerified(listing);
          });
          if (verified.length >= 3) break;
        }
        await Promise.all(
          missing.slice(offset, offset + 8).map(async (placement) => {
            boostAttempts.set(
              `${placement.address}:${placement.listing_event_id}`,
              now(),
            );
            try {
              await checkBoostListing(placement.address);
            } catch {
              // An unverified or unresolved paid target never receives placement.
            }
          }),
        );
      }
    }
  } finally {
    boostLoading = false;
  }
}

async function loadSearch() {
  if (searchBusy) return;
  searchBusy = true;
  renderResults();
  const button = document.querySelector<HTMLButtonElement>("#load-more");
  if (button) button.disabled = true;
  const refresh = document.querySelector<HTMLButtonElement>("#refresh");
  if (refresh) refresh.disabled = true;
  let renderFrame = 0;
  try {
    const batchReports = new Set<string>();
    const result = await discover(
      relays,
      until,
      searchCache.then(() => events.filter((event) => event.kind === 30402)),
      async (batch) => {
        // Suppressing replacements are safe even if deletion checks are unavailable.
        merge(
          batch.filter(
            (event) =>
              parseListing(event)?.status !== "active" ||
              !event.tags.some(
                (tag) => tag[0] === "t" && DISCOVERY_TAGS.includes(tag[1]),
              ),
          ),
        );
        try {
          // Keep unchecked listings out of shared state, including filter/price renders.
          await loadDeletions(
            batch.map((event) => event.pubkey),
            batch,
          );
          merge(batch);
        } catch {
          batchReports.add("Deletion checks failed for some listings");
        }
        if (!renderFrame)
          renderFrame = requestAnimationFrame(() => {
            renderFrame = 0;
            renderResults();
          });
      },
    );
    searchReports = [
      ...result.reports.filter((report) => /failed|limit/.test(report)),
      ...batchReports,
    ];
    searchExhausted = result.nextUntil === null;
    if (result.nextUntil !== null) until = result.nextUntil;
    void writeLocal("events", events).catch((error) =>
      message(
        error instanceof Error ? error.message : "Could not cache listings.",
        true,
      ),
    );
  } catch (error) {
    searchReports.push(
      "Could not finish refreshing listings. Results may be incomplete. Try Refresh latest.",
    );
    throw error;
  } finally {
    cancelAnimationFrame(renderFrame);
    searchBusy = false;
    if (button) button.disabled = searchExhausted;
    if (refresh) refresh.disabled = false;
    const feedback = document.querySelector<HTMLElement>(
      "#search-network-feedback",
    );
    if (feedback) {
      feedback.hidden = !searchReports.length;
      feedback.textContent = searchReports.length
        ? `Results may be incomplete. Try Refresh latest. ${searchReports.join(". ")}`
        : "";
    }
    renderResults();
  }
}

function composerLocked() {
  if (
    publishing ||
    retryingPublication ||
    uploadingPhotos ||
    pendingUnresolved
  ) {
    message(
      "Finish the current publication or retry the pending signed event before changing listings or identities.",
      true,
    );
    return true;
  }
  return false;
}

async function connect() {
  if (composerLocked()) return;
  const attempt = ++identityGeneration;
  if (pubkey) {
    composerIdentityAdopted = false;
    publishingIdentity.reset();
    clearQueuedPhotos();
    closeLocalPreview();
    try {
      sessionStorage.removeItem("vastgoed-pubkey");
      sessionStorage.removeItem("vastgoed-auth-mode");
    } catch {
      /* Storage may be disabled. */
    }
    pubkey = "";
    resetComposer = true;
    editing = null;
    pending = null;
    profileEvent = undefined;
    relayEvent = undefined;
    profileReady = false;
    accountWriteRelays = [];
    dashboardLoading = false;
    if (page === "dashboard")
      history.replaceState(null, "", `${location.pathname}${location.search}`);
    updateIdentity();
    if (page === "dashboard") renderDashboard();
    return;
  }
  if (!window.nostr) {
    openSignIn();
    return;
  }
  let key: string;
  try {
    key = await window.nostr.getPublicKey();
  } catch (error) {
    if (attempt !== identityGeneration) return;
    throw error;
  }
  if (attempt !== identityGeneration) return;
  if (typeof key !== "string" || !/^[a-f0-9]{64}$/i.test(key))
    throw new Error("The extension returned an invalid public key.");
  await useIdentity(key.toLowerCase(), "extension");
}

function openSignIn() {
  if (composerLocked()) return;
  if (page !== "dashboard") {
    location.assign(`${route("dashboard")}#signin`);
    return;
  }
  if (location.hash !== "#signin") history.pushState(null, "", "#signin");
  showSignIn({
    adopt: async (key, signer, signal) => {
      await useIdentity(
        key,
        signer ? "imported" : "publiclookup",
        signer,
        signal,
      );
    },
    extension: async (signal) => {
      if (!window.nostr)
        throw new Error("No Nostr browser extension is installed.");
      const attempt = ++identityGeneration;
      const key = await window.nostr.getPublicKey();
      if (signal.aborted || attempt !== identityGeneration) return;
      if (typeof key !== "string" || !/^[a-f0-9]{64}$/i.test(key))
        throw new Error("The extension returned an invalid public key.");
      await useIdentity(key.toLowerCase(), "extension", undefined, signal);
    },
  });
}

async function useIdentity(
  key: string,
  mode: "extension" | "publiclookup" | "imported" = "publiclookup",
  signer?: SignerSession,
  signal?: AbortSignal,
) {
  if (signal?.aborted) {
    signer?.destroy();
    return;
  }
  if (composerLocked()) {
    signer?.destroy();
    throw new Error("Finish the current publication before changing identity.");
  }
  resetComposer = true;
  composerIdentityAdopted = false;
  publishingIdentity.adopt(mode, signer);
  clearQueuedPhotos();
  const generation = ++identityGeneration;
  dashboardLoad++;
  pubkey = key;
  editing = null;
  pending = null;
  profileEvent = undefined;
  profileReady = false;
  relayEvent = undefined;
  dashboardReports = [];
  accountWriteRelays = [];
  relays = DEFAULT_RELAYS;
  blossom = DEFAULT_BLOSSOM;
  try {
    sessionStorage.setItem("vastgoed-pubkey", key);
    sessionStorage.setItem(
      "vastgoed-auth-mode",
      mode === "extension" ? "extension" : "publiclookup",
    );
  } catch {
    /* Signing still works without session storage. */
  }
  // A modal cancellation must invalidate both the adopted signer and discovery.
  const cancel = () => {
    if (key !== pubkey || generation !== identityGeneration) return;
    dashboardLoad++;
    void connect();
  };
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    const saved = await readLocal<{ relays: string[]; blossom: string } | null>(
      `settings:${key}`,
      null,
    );
    if (key !== pubkey || generation !== identityGeneration) return;
    if (saved) {
      try {
        relays = relayUrls(saved.relays.join(","));
      } catch {
        relays = DEFAULT_RELAYS;
      }
      blossom = safeUrl(saved.blossom) ?? DEFAULT_BLOSSOM;
    }
    updateIdentity();
    if (page === "dashboard") {
      if (location.hash === "#signin")
        history.replaceState(null, "", "#listings");
      await loadDashboard();
    } else location.assign(route("dashboard"));
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

function updateIdentity() {
  document
    .querySelectorAll("[data-identity]")
    .forEach(
      (node) =>
        (node.textContent = pubkey
          ? `${npub(pubkey).slice(0, 15)}…`
          : "Not connected"),
    );
  document
    .querySelectorAll("[data-connect]")
    .forEach((node) => (node.textContent = pubkey ? "Dashboard" : "Sign In"));
}

async function signedPublish(
  template: EventTemplate,
  key: string,
  mediaRegistration = false,
) {
  if (pendingUnresolved)
    throw new Error(
      "Retry the pending signed event before publishing another event.",
    );
  if (
    publishing ||
    retryingPublication ||
    (uploadingPhotos && !mediaRegistration)
  )
    throw new Error(
      "Wait for the current signing or publication request to finish.",
    );
  publishing = true;
  const generation = identityGeneration;
  const baseline = editing;
  try {
    publishingIdentity.assertReady(key);
    updateComposerControls();
    const event = await sign(template, key, publishingIdentity.signer(key));
    if (key !== pubkey || generation !== identityGeneration)
      throw new Error(
        "Identity changed during signing. Reconnect and try again.",
      );
    pending = event;
    pendingUnresolved = true;
    if (event.kind === 30402 && composerPublication)
      composerPendingId = event.id;
    // Retain the address even if a relay stores the event but loses its acknowledgement.
    if (event.kind === 30402 && editing === baseline) editing = event;
    await sendPending();
  } finally {
    publishing = false;
    updateComposerControls();
    if (
      !pendingUnresolved &&
      composerAcknowledged &&
      composerStep === 3 &&
      !uploadingPhotos
    )
      focusComposerStep();
  }
}

async function sendPending() {
  if (!pending) return;
  if (retryingPublication) return;
  retryingPublication = true;
  updateComposerControls();
  try {
    const event = pending;
    const generation = identityGeneration;
    if (event.pubkey !== pubkey)
      throw new Error(
        "Connect the identity that signed this event before retrying.",
      );
    const retry = document.querySelector<HTMLButtonElement>("#retry-publish");
    if (retry) retry.hidden = false;
    const destinations =
      event.kind === 30402 || event.kind === 5
        ? [OWN_RELAY]
        : [...new Set([...accountWriteRelays, ...relays])].slice(0, 12);
    const result = await publish(event, destinations);
    if (event.kind === 30402) {
      const identifier = event.tags.find((tag) => tag[0] === "d")?.[1];
      if (!identifier)
        throw new Error("The listing is missing its address identifier.");
      const accepted = await currentListing(event.pubkey, identifier);
      if (accepted.id !== event.id) {
        // A duplicate OK can acknowledge an obsolete version, not the current address.
        adoptCurrentListing(accepted);
        throw new Error(
          "The current relay listing differs from the signed update. Review the current listing before publishing again.",
        );
      }
    }
    merge([event]);
    if (event.pubkey !== pubkey || generation !== identityGeneration) return;
    pendingUnresolved = false;
    if (event.kind === 0) profileEvent = event;
    if (event.kind === 10002) relayEvent = event;
    if (event.id === composerPendingId) {
      composerAcknowledged = true;
      composerStep = 3;
      composerComplete = composerPublication === "photos";
      composerPendingId = "";
      composerPublication = null;
      publishingIdentity.refresh();
    }
    if (
      !uploadingPhotos &&
      page === "dashboard" &&
      ((event.kind === 30402 && editing?.id === event.id) ||
        event.kind === 5 ||
        event.kind === 0 ||
        event.kind === 10002)
    )
      renderDashboard();
    let storageWarning = "";
    try {
      await writeLocal("events", events);
    } catch {
      storageWarning = ` ${t("Local storage warning: the acknowledged event could not be cached on this browser.")}`;
    }
    message(
      `${result} ${result.startsWith(`${destinations.length}/${destinations.length}`) ? "" : "Partial success: retry to reach the remaining relays."}${storageWarning}`,
    );
  } finally {
    retryingPublication = false;
    updateComposerControls();
    if (
      !pendingUnresolved &&
      composerAcknowledged &&
      composerStep === 3 &&
      !publishing &&
      !uploadingPhotos
    )
      focusComposerStep();
  }
}

function adoptCurrentListing(accepted: Event) {
  pendingUnresolved = false;
  pending = null;
  composerPendingId = "";
  composerPublication = null;
  editing = accepted;
  resetComposer = true;
  merge([accepted]);
  renderDashboard();
}

function ownListings() {
  const latest = new Map<string, Event>();
  for (const event of events.filter(
    (e) => e.kind === 30402 && e.pubkey === pubkey,
  )) {
    const identifier = event.tags.find((t) => t[0] === "d")?.[1] ?? "";
    const old = latest.get(identifier);
    if (
      !old ||
      old.created_at < event.created_at ||
      (old.created_at === event.created_at && old.id > event.id)
    )
      latest.set(identifier, event);
  }
  return [...latest.values()]
    .filter((event) => !deleted(event))
    .sort((a, b) => b.created_at - a.created_at);
}

async function loadDashboard() {
  const load = ++dashboardLoad;
  const generation = identityGeneration;
  const key = pubkey;
  dashboardLoading = true;
  profileReady = false;
  profileDiscoveryStatus = "Loading your Nostr profile…";
  profileDiscoveryIncomplete = false;
  dashboardReports = ["Discovering your profile and advertised relays…"];
  const current = () =>
    key === pubkey &&
    generation === identityGeneration &&
    load === dashboardLoad;
  const newest = (kind: number) =>
    events
      .filter((e) => e.pubkey === key && e.kind === kind)
      .sort(
        (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
      )[0];
  profileEvent = newest(0);
  relayEvent = newest(10002);
  renderDashboard();
  const metadata = discoverProfile(key, relays, events, (incoming) => {
    if (!current()) return;
    const previousProfile = profileEvent?.id;
    const previousRelays = relayEvent?.id;
    merge(incoming);
    profileEvent = newest(0);
    relayEvent = newest(10002);
    if (
      profileEvent?.id !== previousProfile ||
      relayEvent?.id !== previousRelays
    )
      renderDashboard();
  })
    .then((result) => {
      if (!current()) return;
      merge(
        [result.profile, result.relayList].filter(
          (event): event is Event => !!event,
        ),
      );
      accountWriteRelays = result.writeRelays;
      profileDiscoveryIncomplete = result.failedRelays.length > 0;
    })
    .catch(() => {
      if (current()) profileDiscoveryIncomplete = true;
    });
  // Profile metadata may use external relays; properties and deletions never do.
  const properties = (async () => {
    try {
      const [listings, deletions] = await Promise.all([
        query([OWN_RELAY], { authors: [key], kinds: [30402], limit: 300 }),
        query([OWN_RELAY], { authors: [key], kinds: [5], limit: 300 }),
      ]);
      if (current()) {
        merge([...listings, ...deletions]);
        dashboardReports = [
          `${new URL(OWN_RELAY).host}: ${listings.length} listing events returned`,
        ];
        updateDashboardCoverage();
      }
    } catch {
      if (current())
        dashboardReports = [`${new URL(OWN_RELAY).host}: request failed`];
    }
  })();
  await Promise.all([metadata, properties]);
  if (!current()) return;
  profileEvent = newest(0);
  relayEvent = newest(10002);
  profileReady = parseProfileMetadata(profileEvent) !== null;
  profileDiscoveryStatus = !profileReady
    ? "The latest profile contains invalid metadata. Editing is disabled to avoid replacing it."
    : profileDiscoveryIncomplete
      ? "Some profile relays could not be reached. Loaded metadata may be incomplete."
      : profileEvent
        ? "Your Nostr profile is loaded."
        : "No profile was found on the queried relays. You can create one, but an existing profile may be stored elsewhere.";
  dashboardLoading = false;
  renderDashboard();
  await writeLocal("events", events);
}

function profileData(event?: Event): Record<string, unknown> {
  return parseProfileMetadata(event) ?? {};
}

const clientViews = [
  [
    "listings",
    "My Listings",
    "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  ],
  [
    "profile",
    "Profile",
    "M20 21v-2a7 7 0 0 0-14 0v2 M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8",
  ],
  ["relays", "Relays", "M4 6h16v5H4z M4 15h16v5H4z M8 8h1 M8 17h1"],
  ["media", "Media & Storage", "M3 3h18v18H3z M3 17l6-6 4 4 3-3 5 5 M16 7h1"],
  ["email", "Newsletter", "M3 5h18v14H3z M3 5l9 8 9-8"],
  ["editor", "New Listing", "M12 4v16 M4 12h16"],
];

function dashboardView() {
  const value = location.hash.slice(1);
  return clientViews.some(([key]) => key === value) ? value : "listings";
}

function setDashboardView(view: string) {
  if (location.hash === `#${view}`) showDashboardView();
  else location.hash = view;
}

function updateDashboardCoverage() {
  const status = app?.querySelector<HTMLElement>(".client-status");
  const count = ownListings().length;
  if (status)
    status.textContent = !pubkey
      ? "No private key required"
      : dashboardLoading
        ? "Searching relay.vastgoed.net…"
        : `${count} ${count === 1 ? "listing" : "listings"} loaded`;
  const reports = app?.querySelector<HTMLElement>("#dashboard-coverage");
  if (reports) reports.textContent = dashboardReports.join(" · ");
}

function showDashboardView() {
  if (!app || page !== "dashboard") return;
  const view = dashboardView();
  const verification = app.querySelector<HTMLElement>("#profile-verification");
  if (verification) verification.hidden = view !== "listings";
  app
    .querySelectorAll<HTMLElement>("[data-client-view]")
    .forEach(
      (node) =>
        (node.hidden =
          node.dataset.clientView !==
          (!pubkey && view !== "email" && view !== "editor"
            ? "listings"
            : view)),
    );
  app
    .querySelectorAll<HTMLAnchorElement>("[data-client-nav]")
    .forEach((node) => {
      if (node.dataset.clientNav === view)
        node.setAttribute("aria-current", "page");
      else node.removeAttribute("aria-current");
    });
  const title = app.querySelector<HTMLElement>("#client-view-title");
  if (title)
    title.textContent = pubkey
      ? view === "editor" && editing
        ? "Edit Listing"
        : (clientViews.find(([key]) => key === view)?.[1] ?? "My Listings")
      : view === "email"
        ? "Newsletter & membership"
        : view === "editor"
          ? "Create your free listing"
          : "Your Nostr workspace";
  const wasOpen = app
    .querySelector(".client-shell")
    ?.classList.contains("menu-open");
  app.querySelector(".client-shell")?.classList.remove("menu-open");
  if (wasOpen && title) {
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }
  app.querySelector("#client-menu")?.setAttribute("aria-expanded", "false");
  const active = app.querySelector<HTMLElement>(`[data-client-view="${view}"]`);
  if (active)
    active.setAttribute(
      "aria-label",
      clientViews.find(([key]) => key === view)?.[1] ?? view,
    );
}

window.addEventListener("hashchange", showDashboardView);

function mountClientShell(views: Record<string, HTMLElement>) {
  if (!app) return;
  // Keep the fixed listing policy distinct from editable Nostr metadata settings.
  const relayPanel = views.relays;
  const settings = relayPanel?.querySelector("#settings-form");
  const relayLabel = settings
    ?.querySelector('[name="relays"]')
    ?.closest("label");
  if (relayLabel?.firstChild)
    relayLabel.firstChild.textContent =
      "Profile / NIP-65 metadata relays (maximum 8)";
  relayPanel?.querySelectorAll("p.muted").forEach((node) => {
    if (node.closest(".client-advertised-relays")) {
      node.textContent = "No advertised metadata relay list found.";
    } else {
      node.textContent =
        "Listings and deletion requests are read and published only on wss://relay.vastgoed.net. Browser settings and NIP-65 relays apply to metadata only. Publishing a NIP-65 list replaces your global read/write relay list.";
    }
  });
  const empty = views.listings?.querySelector("div > p.muted");
  if (empty && !ownListings().length)
    empty.textContent = dashboardLoading
      ? "Searching relay.vastgoed.net for existing listings…"
      : "No listings found on relay.vastgoed.net. Listings stored only on other relays are not shown.";
  const profile = profileData(profileEvent);
  const avatar = safeUrl(String(profile.picture ?? ""));
  const name =
    [profile.display_name, profile.displayName, profile.name].find(
      (value): value is string => typeof value === "string" && !!value.trim(),
    ) ?? (pubkey ? "Nostr account" : "Not connected");
  const icon = (path: string) =>
    `<svg class="client-nav-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="${path}"/></svg>`;
  const retry = app.querySelector<HTMLElement>("#retry-publish");
  app.innerHTML = `<div class="client-shell"><header class="client-mobile-bar"><a class="wordmark" href="${route("search")}">${brandMarkup()}</a><button id="client-menu" aria-expanded="false" aria-controls="client-sidebar" aria-label="Open navigation">${icon("M3 6h18 M3 12h18 M3 18h18")}</button></header><button class="client-backdrop" aria-label="Close navigation" tabindex="-1"></button><aside class="client-sidebar" id="client-sidebar" aria-label="Client sidebar"><a class="client-brand wordmark" href="${route("search")}">${brandMarkup()}</a><div class="client-account">${avatar ? `<img class="client-avatar" src="${escape(avatar)}" alt="" referrerpolicy="no-referrer">` : `<span class="client-avatar" aria-hidden="true">${escape(name.slice(0, 1).toUpperCase())}</span>`}<div><strong class="client-account-name">${escape(name)}</strong><span class="client-account-key" title="${pubkey ? npub(pubkey) : ""}">${pubkey ? `${npub(pubkey).slice(0, 13)}…${npub(pubkey).slice(-5)}` : "Extension or public npub"}</span></div></div><nav class="client-nav" aria-label="Dashboard navigation">${clientViews.map(([key, label, path]) => `<a href="#${key}" data-client-nav="${key}">${icon(path)}<span>${label}</span></a>`).join("")}</nav><div class="client-sidebar-footer"><a href="${route("search")}" class="client-browse">${icon("M3 11l9-8 9 8 M5 10v11h14V10 M10 21v-7h4v7")}Browse Properties</a><button class="client-account-switch button-secondary" id="switch-account">${pubkey ? "Switch account / Disconnect" : "Connect an account"}</button><p class="client-status" role="status" aria-live="polite">${pubkey ? "Loading account…" : "No private key required"}</p></div></aside><div class="client-workspace"><div class="client-view-heading"><div><p class="eyebrow">Vastgoed / Nostr client</p><h1 id="client-view-title">My Listings</h1></div>${pubkey ? '<button id="reload-dashboard" class="button-secondary button-small">Refresh from relays</button>' : ""}</div><div class="client-main"></div>${pubkey ? '<details class="client-coverage"><summary>Discovery coverage</summary><p id="dashboard-coverage" class="muted"></p><p class="muted">Results depend on the relays queried and may be incomplete. Empty replies can mean no matches, access restrictions, or a timeout.</p></details>' : ""}</div></div>`;
  app.querySelectorAll<HTMLAnchorElement>("a.wordmark").forEach((link) => {
    link.href = route("home");
    link.setAttribute("aria-label", "Vastgoed.net - Home");
  });
  const main = app.querySelector(".client-main")!;
  app
    .querySelector(".client-sidebar")
    ?.insertAdjacentHTML(
      "afterbegin",
      '<button id="client-close" class="button-secondary client-close">Close navigation</button>',
    );
  for (const [key, node] of Object.entries(views)) {
    node.dataset.clientView = key;
    node.classList.add("client-view");
    node.inert = dashboardLoading && key !== "listings" && key !== "email";
    main.append(node);
  }
  if (retry) {
    retry.classList.add("client-retry");
    main.append(retry);
  }
  const refresh = app.querySelector<HTMLButtonElement>("#reload-dashboard");
  const sidebarFooter = app.querySelector(".client-sidebar-footer");
  if (sidebarFooter) mountLanguageSelector(sidebarFooter);
  if (refresh) refresh.disabled = dashboardLoading;
  if (dashboardLoading)
    main.insertAdjacentHTML(
      "afterbegin",
      '<p class="client-notice" role="status">Loading your account from its relays. Editing becomes available when discovery finishes.</p>',
    );
  app.querySelectorAll<HTMLAnchorElement>("[data-client-nav]").forEach((link) =>
    link.addEventListener("click", (event) => {
      if (link.dataset.clientNav === "editor" && editing) {
        event.preventDefault();
        if (composerLocked()) return;
        if (!confirmDiscardComposer()) return;
        resetComposer = true;
        editing = null;
        clearQueuedPhotos();
        setDashboardView("editor");
        renderDashboard();
      }
    }),
  );
  const accountAction = app.querySelector<HTMLButtonElement>("#switch-account");
  if (accountAction) {
    accountAction.dataset.i18n = pubkey ? "Log out" : "Connect an account";
    accountAction.textContent = t(accountAction.dataset.i18n);
  }
  app.querySelector("#switch-account")?.addEventListener("click", () => {
    run(connect);
  });
  const closeMenu = () => {
    app?.querySelector(".client-shell")?.classList.remove("menu-open");
    app?.querySelector("#client-menu")?.setAttribute("aria-expanded", "false");
    app?.querySelector<HTMLButtonElement>("#client-menu")?.focus();
  };
  app.querySelector("#client-menu")?.addEventListener("click", () => {
    const open = app
      ?.querySelector(".client-shell")
      ?.classList.toggle("menu-open");
    app
      ?.querySelector("#client-menu")
      ?.setAttribute("aria-expanded", String(!!open));
    if (open) app?.querySelector<HTMLAnchorElement>(".client-nav a")?.focus();
  });
  app.querySelector(".client-backdrop")?.addEventListener("click", closeMenu);
  app.querySelector("#client-close")?.addEventListener("click", closeMenu);
  app.querySelector(".client-shell")?.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key === "Escape") {
      closeMenu();
      app?.querySelector<HTMLButtonElement>("#client-menu")?.focus();
    }
    if (
      (event as KeyboardEvent).key === "Tab" &&
      app?.querySelector(".menu-open")
    ) {
      const controls = [
        ...app.querySelectorAll<HTMLElement>(
          ".client-sidebar a, .client-sidebar button",
        ),
      ].filter((node) => node.getClientRects().length > 0);
      const first = controls[0],
        last = controls.at(-1);
      if (
        (event as KeyboardEvent).shiftKey &&
        document.activeElement === first
      ) {
        event.preventDefault();
        last?.focus();
      } else if (
        !(event as KeyboardEvent).shiftKey &&
        document.activeElement === last
      ) {
        event.preventDefault();
        first?.focus();
      }
    }
  });
  updateDashboardCoverage();
  mountProfileVerification(app, pubkey, profile, () => {
    setDashboardView("listings");
    showDashboardView();
  });
  showDashboardView();
}

function renderDashboard() {
  if (!app) return;
  const previousForm = app.querySelector<HTMLFormElement>("#listing-form");
  if (resetComposer) {
    composerValues = null;
    composerStep = editing ? 1 : 0;
    composerContextConfirmed = !!editing;
    composerDraftBaseline = null;
    composerDraftSavedAt = null;
    composerAcknowledged = false;
    composerComplete = false;
    composerPendingId = "";
    composerPublication = null;
    resetComposer = false;
  } else if (previousForm) {
    composerValues = Object.fromEntries(new FormData(previousForm));
  }
  if (!pubkey || (!editing && composerAcknowledged)) {
    composerAcknowledged = false;
    composerComplete = false;
    if (composerStep > 1) composerStep = 1;
  }
  if (!pending) composerPendingId = "";
  let anonymousLogin: HTMLElement | undefined;
  if (!pubkey) {
    app.innerHTML =
      '<section class="panel empty-state"><p class="eyebrow">Your property workspace</p><h1>Open doors. Keep your keys.</h1><p>A NIP-07 browser extension is preferred. Without one, sign in with a private nsec for this memory-only session, or use a public npub for read-only access.</p><button id="dashboard-connect" class="button">Sign In</button><button type="button" id="dashboard-signin-options" class="button-secondary">Private key or read-only sign in</button></section>';
    const login = app.querySelector<HTMLElement>("section")!;
    login.classList.add("client-empty");
    const signupDivider = login.querySelector("hr");
    if (signupDivider) {
      while (signupDivider.nextSibling) signupDivider.nextSibling.remove();
      signupDivider.remove();
    }
    login.insertAdjacentHTML(
      "beforeend",
      '<div class="client-signup-prompt"><h3>Newsletter &amp; membership</h3><p>Stay in the loop.</p><a class="button button-secondary" href="#email">Sign up for the newsletter</a></div>',
    );
    login.querySelector("h1")!.textContent = "Your listings. Your identity.";
    login
      .querySelector("h1")!
      .insertAdjacentHTML(
        "afterend",
        '<p>Load existing listings with your public npub, or connect your browser extension. Signing is only needed to publish changes.</p><form id="npub-login" class="client-login-form"><label class="field">Your npub<input name="npub" placeholder="npub1…" autocomplete="off" required spellcheck="false"></label><button class="button">Load my listings</button></form><p class="muted">This public-key form is read-only. Never enter an nsec or private key in this field.</p>',
      );
    anonymousLogin = login;
    document
      .querySelector("#npub-login")
      ?.addEventListener("submit", (event) => {
        event.preventDefault();
        const value = String(
          new FormData(event.currentTarget as HTMLFormElement).get("npub"),
        ).trim();
        (event.currentTarget as HTMLFormElement).reset();
        run(async () => {
          let decoded;
          try {
            decoded = nip19.decode(value);
          } catch {
            throw new Error(
              "Enter a valid public npub. Never enter a private key.",
            );
          }
          if (decoded.type !== "npub") {
            if (decoded.type === "nsec") decoded.data.fill(0);
            throw new Error(
              "Enter a public npub, not an nsec or another Nostr identifier.",
            );
          }
          await useIdentity(decoded.data);
        });
      });
    document
      .querySelector("#dashboard-connect")
      ?.addEventListener("click", () => run(connect));
    login
      .querySelector("#dashboard-signin-options")
      ?.addEventListener("click", openSignIn);
  }
  const tag = (name: string) =>
    editing?.tags.find((t) => t[0] === name)?.[1] ?? "";
  const buildListingTags = (
    input: ListingInput,
    identifier: string,
    publishedAt: number,
  ) => buildPublicationTags(input, identifier, publishedAt, editing);
  const price = editing?.tags.find((t) => t[0] === "price");
  const profile = profileData(profileEvent);
  app.innerHTML = `<div class="dashboard-grid"><section class="panel"><div class="results-header"><h2>Your listings</h2><button id="new-listing" class="button-secondary button-small">New listing</button></div><div>${
    ownListings()
      .map((event) => {
        const item = parseListing({
          ...event,
          tags: [...event.tags, ["t", "real-estate"]],
        });
        return `<div class="relay-row"><div><strong>${escape(item?.title ?? "Unsupported listing")}</strong><p class="muted">${escape(item?.status ?? "Unknown status")}</p></div><div class="actions"><button class="button-secondary button-small" data-edit="${event.id}">Edit</button><button class="button-secondary button-small" data-delete="${event.id}">Delete</button></div></div>`;
      })
      .join("") ||
    '<p class="muted">No listings loaded from these relays yet.</p>'
  }</div></section><section class="panel"><h2>${editing ? "Edit property" : "List a property"}</h2><form id="listing-form"><div class="form-grid">${field("title", "Title", tag("title"), "text", 'required maxlength="160"')}${field("summary", "Short summary", tag("summary"))}${field("location", "Location", tag("location"), "text", 'required placeholder="City, region, country"')}${field("country", "Country code", tag("country"), "text", 'maxlength="2" placeholder="NL"')}${select(
    "transaction",
    "Transaction",
    [
      ["sale", "For sale"],
      ["rent", "For rent"],
    ],
    tag("transaction") || "sale",
  )}${select("propertyType", "Property type", types.slice(1), tag("property_type") || "house")}${field("price", "Price (blank = on request)", price?.[1] ?? "", "number", 'min="0" step="any"')}${field("currency", "Currency code", (price?.[2] ?? tag("currency")) || "EUR", "text", 'required minlength="3" maxlength="3"')}${select(
    "frequency",
    "Rental period",
    [
      ["", "One-time / not supplied"],
      ["month", "Per month"],
      ["week", "Per week"],
      ["year", "Per year"],
      ["day", "Per day"],
    ],
    price?.[3] ?? tag("frequency"),
  )}${field("bedrooms", "Bedrooms", tag("bedrooms"), "number", 'min="0" step="1"')}${field("bathrooms", "Bathrooms", tag("bathrooms"), "number", 'min="0" step="0.5"')}${field("area", "Area in m²", tag("area"), "number", 'min="0" step="any"')}${field("latitude", "Latitude (optional)", tag("latitude"), "number", 'min="-90" max="90" step="any"')}${field("longitude", "Longitude (optional)", tag("longitude"), "number", 'min="-180" max="180" step="any"')}${select(
    "status",
    "Availability",
    [
      ["active", "Active"],
      ["sold", "Sold"],
      ["rented", "Rented"],
      ["withdrawn", "Withdrawn"],
    ],
    tag("status") || "active",
  )}</div><label class="field">Description / public contact details<textarea name="description" rows="7" required>${escape(editing?.content ?? "")}</textarea></label><label class="field">Image URLs (HTTPS, one per line)<textarea name="images" rows="3">${escape(
    editing?.tags
      .filter((t) => t[0] === "image")
      .map((t) => t[1])
      .join("\n") ?? "",
  )}</textarea></label><label class="field">Upload a photograph<input type="file" id="image-upload" accept="image/jpeg,image/png,image/webp"></label><p class="muted">Uploads are public. Images are resized and re-encoded to strip EXIF. Review photos for visible private information.</p><div class="actions"><button class="button" id="publish-listing">Sign and publish</button><button type="button" id="save-draft" class="button-secondary">Save local draft</button><button type="button" id="restore-draft" class="button-secondary">Restore local draft</button></div></form></section><section class="panel"><h2>Your public profile</h2><form id="profile-form">${field("name", "Name", String(profile.name ?? ""))}${field("display_name", "Display name", String(profile.display_name ?? ""))}<label class="field">About<textarea name="about">${escape(profile.about ?? "")}</textarea></label>${field("picture", "Picture URL", String(profile.picture ?? ""), "url")}${field("website", "Website", String(profile.website ?? ""), "url")}<button class="button">Sign profile update</button></form><p class="muted">Other profile fields are preserved. Changes affect your identity across Nostr clients.</p></section><section class="panel"><h2>Relays and media</h2><form id="settings-form">${field("relays", "Session publishing / read relays", relays.join(", "))}${field("blossom", "Blossom upload server", blossom, "url", "required")}<button class="button">Save browser settings</button></form><button class="button-secondary" id="publish-relays">Publish these as my NIP-65 relay list</button><p class="muted">Publishing replaces your global relay list with these relays as read/write relays. It does not change the public discovery settings.</p><button id="retry-publish" class="button-secondary" ${pending ? "" : "hidden"}>Retry last signed event</button><button id="clear-cache" class="button-secondary">Clear listing cache</button><hr><h3>Email membership</h3><p class="muted">Email signup is separate from Nostr. Verified npub pairing is deferred.</p>${preview ? "" : '<a href="#/portal/account" class="button-secondary">Email account / newsletter</a>'}</section></div>`;
  const listingPanel = app.querySelector<HTMLElement>(
    ".dashboard-grid > section",
  )!;
  listingPanel.querySelector("h2")!.textContent = "My Listings";
  const list = ownListings();
  listingPanel.classList.add("client-listings");
  listingPanel.querySelectorAll<HTMLElement>(".relay-row").forEach((row) => {
    const id =
      row.querySelector<HTMLButtonElement>("[data-edit]")?.dataset.edit;
    const event = list.find((event) => event.id === id);
    if (!event) return;
    const item = parseListing({
      ...event,
      tags: [...event.tags, ["t", "real-estate"]],
    });
    row.classList.add("client-property-row");
    row.dataset.availability = item?.status || "active";
    row.querySelector("div")?.classList.add("client-property-info");
    row.querySelector(".actions")?.classList.add("client-property-actions");
    row.insertAdjacentHTML(
      "afterbegin",
      item?.images[0]
        ? `<img class="client-property-thumb" src="${escape(item.images[0])}" alt="" loading="lazy" referrerpolicy="no-referrer">`
        : '<span class="client-property-thumb client-property-placeholder" aria-hidden="true">N99</span>',
    );
    const info = row.querySelector(".client-property-info");
    if (item && info) {
      const priceLine = info.querySelector("p")!;
      priceLine.innerHTML = `<span data-user-content>${escape(item.location || t("Location not supplied"))}</span> · ${priceMarkup(item)}`;
      info.insertAdjacentHTML(
        "beforeend",
        `<span class="badge">${escape(item.status)}</span>`,
      );
      row
        .querySelector(".actions")
        ?.insertAdjacentHTML(
          "afterbegin",
          `<a class="button-secondary button-small" href="${addressLink(item)}">View</a>`,
        );
    }
  });
  listingPanel
    .querySelector(".results-header")
    ?.insertAdjacentHTML(
      "afterend",
      '<div class="client-list-filters" role="group" aria-label="Listing status"><button class="button-secondary button-small" data-listing-filter="all" aria-pressed="true">All listings</button><button class="button-secondary button-small" data-listing-filter="active" aria-pressed="false">Active</button><button class="button-secondary button-small" data-listing-filter="unavailable" aria-pressed="false">Sold / Rented / Withdrawn</button><button class="button-secondary button-small" id="resume-local-draft">Resume local draft</button></div><p id="client-filter-count" class="muted" role="status"></p>',
    );
  listingPanel.insertAdjacentHTML(
    "afterbegin",
    `<div class="client-list-summary"><div><strong>${list.length}</strong><span>Loaded listings</span></div><div><strong>${list.filter((event) => (event.tags.find((t) => t[0] === "status")?.[1] || "active") === "active").length}</strong><span>Active</span></div><div><strong>${dashboardLoading ? "Searching" : "Updated"}</strong><span>Relay discovery</span></div></div>`,
  );
  const empty = listingPanel.querySelector<HTMLElement>("div > p.muted");
  if (!list.length && empty)
    empty.textContent = dashboardLoading
      ? "Searching relay.vastgoed.net for existing listings…"
      : "No listings found on relay.vastgoed.net. Listings stored only on other relays are not shown.";
  const editorPanel = app
    .querySelector("#listing-form")!
    .closest<HTMLElement>("section")!;
  if (!pubkey)
    editorPanel.insertAdjacentHTML(
      "afterbegin",
      '<div class="guest-composer-intro"><p class="eyebrow">Publish for free</p><p>Choose your property type. We will take it from there.</p></div>',
    );
  editorPanel
    .querySelector("#listing-form .actions")
    ?.before(publishingIdentity.element);
  publishingIdentity.refresh();
  editorPanel.querySelector("#image-upload")?.setAttribute("multiple", "");
  editorPanel
    .querySelector("#image-upload")
    ?.closest("label")
    ?.insertAdjacentHTML(
      "afterend",
      '<div class="composer-photo-queue" id="composer-photo-queue"></div><button class="button-secondary" type="button" id="upload-queued-photos">Upload selected photos</button><p class="muted">Selection never uploads automatically. Uploads are public and are only available after the listing is acknowledged.</p>',
    );
  const composerForm =
    editorPanel.querySelector<HTMLFormElement>("#listing-form")!;
  const publicationControls = mountPublicationControls(composerForm, editing);
  const locationControls = mountPublicationLocation(composerForm, editing);
  const pricingControls = mountPublicationPricing(composerForm, editing);
  const detailControls = mountPublicationDetails(composerForm, editing);
  mountLocationPicker(composerForm);
  mountExistingPhotos(composerForm);
  composerForm.noValidate = true;
  if (composerValues)
    for (const [name, value] of Object.entries(composerValues)) {
      const control = composerForm.elements.namedItem(name);
      if (
        typeof value === "string" &&
        control instanceof HTMLElement &&
        "value" in control
      )
        (control as HTMLInputElement).value = value;
    }
  composerForm.dispatchEvent(new Event("change"));
  const contextStep = publicationControls.context;
  if (!contextStep && composerStep === 0) composerStep = 1;
  if (contextStep) {
    editorPanel.querySelector(":scope > h2")?.setAttribute("hidden", "");
    const optional = composerForm.querySelector(
      ".publication-optional-sections",
    );
    const description = composerForm
      .querySelector('[name="description"]')
      ?.closest("label");
    if (optional && description) optional.before(description);
  }
  locationControls.refresh();
  pricingControls.refresh();
  detailControls.refresh();
  contextStep?.remove();
  const infoStep = document.createElement("div");
  infoStep.dataset.composerStep = "1";
  const photoStep = document.createElement("div");
  photoStep.dataset.composerStep = "3";
  const imageLabel = composerForm
    .querySelector('[name="images"]')!
    .closest("label")!;
  while (composerForm.firstElementChild !== imageLabel)
    infoStep.append(composerForm.firstElementChild!);
  while (
    composerForm.firstElementChild &&
    !composerForm.firstElementChild.classList.contains("publishing-identity")
  )
    photoStep.append(composerForm.firstElementChild);
  publishingIdentity.element.dataset.composerStep = "2";
  composerForm.prepend(infoStep);
  if (contextStep) {
    contextStep.dataset.composerStep = "0";
    infoStep.before(contextStep);
    infoStep.insertAdjacentHTML(
      "afterbegin",
      '<div class="publication-details-intro"><h3>Tell us about the property</h3><p>Only the details that fit your property are shown. Optional information can be added below.</p><div class="publication-selection-summary"><span data-context-summary data-user-content></span><button type="button" class="button-secondary button-small" id="change-publication-context">Change property type</button></div></div>',
    );
  }
  publishingIdentity.element.after(photoStep);
  const review = document.createElement("div");
  review.dataset.composerStep = "2";
  review.dataset.publicationReview = "";
  publishingIdentity.element.before(review);
  composerForm.dataset.reviewTime = String(now());
  const localPhotos = document.createElement("details");
  localPhotos.className = "composer-photo-preparation";
  localPhotos.innerHTML =
    "<summary>Prepare photos (optional)</summary><p>You publish the listing first. Selected files stay local until the listing is acknowledged and you choose to upload them.</p><div data-photo-preparation-host></div>";
  infoStep.append(localPhotos);
  const photoSelection = document.createElement("div");
  photoSelection.dataset.photoSelection = "";
  const photoInputLabel = photoStep
    .querySelector("#image-upload")
    ?.closest("label");
  const photoQueue = photoStep.querySelector("#composer-photo-queue");
  if (photoInputLabel) photoSelection.append(photoInputLabel);
  if (photoQueue) photoSelection.append(photoQueue);
  photoStep.append(photoSelection);
  photoStep.insertAdjacentHTML(
    "afterbegin",
    '<h3>Add photographs</h3><p>Your listing has been acknowledged. Register public pending photo hashes, upload photographs, then publish the image update at the same listing address. Pending hashes expire within one hour and do not appear in the gallery.</p><p id="pending-media-rollout" class="client-notice" hidden>Photo uploads are paused until the relay and Blossom pending-media checks are confirmed. You can still publish listing information or finish without photos.</p>',
  );
  if (!publishingIdentity.element.querySelector(".composer-publication-note"))
    publishingIdentity.element.insertAdjacentHTML(
      "beforeend",
      '<p class="composer-publication-note">Publishing makes your listing public immediately. New listings are published without photos first. Existing listing photos are kept.</p>',
    );
  composerForm.insertAdjacentHTML(
    "afterbegin",
    `<nav class="composer-progress" aria-label="Publishing progress"><ol>${contextStep ? '<li><button type="button" data-composer-go="0"><span>1</span>Property type</button></li>' : ""}<li><button type="button" data-composer-go="1"><span>${contextStep ? 2 : 1}</span>Property details</button></li><li><button type="button" data-composer-go="2"><span>${contextStep ? 3 : 2}</span>Sign &amp; publish</button></li><li><button type="button" data-composer-go="3"><span>${contextStep ? 4 : 3}</span>Photos</button></li></ol></nav><p id="composer-status" role="status" aria-live="polite"></p>`,
  );
  composerForm
    .querySelector(".actions")!
    .insertAdjacentHTML(
      "afterbegin",
      '<button type="button" id="composer-back" class="button-secondary">Back to info</button><button type="button" id="composer-next" class="button">Next: choose signer</button><button type="button" id="finish-listing" class="button-secondary">Finish without adding photos</button><button type="button" id="reconcile-pending-media" class="button-secondary" hidden>Reconcile expired photo registration</button>',
    );
  const draftStatus = document.createElement("p");
  draftStatus.id = "composer-draft-status";
  draftStatus.className = "composer-draft-status";
  draftStatus.setAttribute("role", "status");
  draftStatus.setAttribute("aria-live", "polite");
  composerForm.querySelector(".actions")!.after(draftStatus);
  mountPublicationValidation(composerForm, {
    revealContext(field) {
      if (
        contextStep &&
        ["category", "transaction", "subtype", "propertyType"].includes(field)
      ) {
        composerStep = 0;
        updateComposerControls();
        return contextStep.querySelector<HTMLElement>(
          field === "subtype" || field === "propertyType"
            ? "[data-subtype-picker]"
            : `[data-context-${field}]`,
        );
      }
      if (field === "publicationLanguage")
        return composerForm.querySelector<HTMLElement>(
          "[data-publication-language]",
        );
      if (field === "status" || field === "availability")
        return composerForm.querySelector<HTMLElement>(
          "[data-publication-availability]",
        );
      if (field === "location_precision")
        return composerForm.querySelector<HTMLElement>('[name="latitude"]');
    },
  });
  composerForm.addEventListener("input", updateComposerControls);
  composerForm.addEventListener("change", updateComposerControls);
  composerForm.addEventListener("click", (event) => {
    if ((event.target as Element).closest("[data-review-edit]")) {
      if (publishing || retryingPublication || uploadingPhotos) return;
      composerStep = 1;
      updateComposerControls();
      focusComposerStep();
    }
  });
  composerForm
    .querySelector("#reconcile-pending-media")!
    .addEventListener("click", () =>
      run(async () => {
        if (
          publishing ||
          retryingPublication ||
          uploadingPhotos ||
          !pendingUnresolved ||
          !pending ||
          composerPublication !== "media" ||
          pending.id !== composerPendingId
        )
          return;
        const unresolved = pending;
        const grants = unresolved.tags.filter(
          (tag) => tag[0] === PENDING_MEDIA_TAG,
        );
        if (!grants.some((tag) => Number(tag[3]) <= now()))
          throw new Error(
            "This photo registration is still valid. Retry the identical signed event before continuing.",
          );
        const identifier = unresolved.tags.find((tag) => tag[0] === "d")?.[1];
        if (!identifier || unresolved.pubkey !== pubkey)
          throw new Error(
            "Connect the identity that signed this registration before reconciling it.",
          );
        const key = pubkey;
        const generation = identityGeneration;
        uploadingPhotos = true;
        updateComposerControls();
        try {
          const accepted = await currentListing(key, identifier);
          if (
            key !== pubkey ||
            generation !== identityGeneration ||
            pending !== unresolved
          )
            return;
          // Expired references cannot grant uploads; adopt the authoritative address for review.
          adoptCurrentListing(accepted);
          message(
            "Expired photo registration reconciled. Review the current listing and renew the photo references before uploading.",
          );
        } finally {
          uploadingPhotos = false;
          updateComposerControls();
        }
      }),
    );
  const goToDetails = () => {
    if (publishing || retryingPublication || uploadingPhotos) return false;
    if (contextStep) {
      composerStep = 0;
      updateComposerControls();
    }
    if (contextStep && !publicationControls.validateContext()) {
      composerStep = 0;
      updateComposerControls();
      return false;
    }
    composerContextConfirmed = true;
    composerStep = 1;
    updateComposerControls();
    infoStep
      .querySelector<HTMLElement>(
        'input:not([type="hidden"]), select, textarea',
      )
      ?.focus();
    return true;
  };
  contextStep
    ?.querySelector("#publication-context-next")
    ?.addEventListener("click", goToDetails);
  composerForm.addEventListener("change", (event) => {
    const target = event.target;
    if (
      contextStep &&
      target instanceof HTMLElement &&
      contextStep.contains(target)
    ) {
      composerContextConfirmed = false;
      updateComposerControls();
    }
  });
  composerForm
    .querySelector("#change-publication-context")
    ?.addEventListener("click", () => {
      composerStep = 0;
      updateComposerControls();
      contextStep
        ?.querySelector<HTMLElement>("[data-context-transaction]")
        ?.focus();
    });
  const validateInfo = () => {
    clearPublicationErrors(composerForm);
    const previousStep = composerStep;
    if (contextStep && !composerContextConfirmed) {
      composerStep = 0;
      updateComposerControls();
      if (!publicationControls.validateContext()) return false;
      composerContextConfirmed = true;
    }
    composerStep = 1;
    updateComposerControls();
    infoStep.hidden = false;
    const controls = infoStep.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    >("input, textarea, select");
    if (![...controls].every((control) => control.reportValidity())) {
      composerStep = 1;
      updateComposerControls();
      return false;
    }
    try {
      buildListingTags(
        { ...listingInput(composerForm), images: [] },
        "validation",
        now(),
      );
      composerStep = previousStep;
      updateComposerControls();
      return true;
    } catch (error) {
      composerStep = 1;
      updateComposerControls();
      revealPublicationError(composerForm, error);
      return false;
    }
  };
  const goToSigner = () => {
    if (!composerPendingId && !validateInfo()) return;
    composerStep = 2;
    updateComposerControls();
    focusComposerStep();
  };
  composerForm
    .querySelector("#composer-next")!
    .addEventListener("click", goToSigner);
  composerForm
    .querySelectorAll<HTMLButtonElement>("[data-composer-go]")
    .forEach((button) =>
      button.addEventListener("click", () => {
        if (publishing || retryingPublication || uploadingPhotos) return;
        const step = Number(button.dataset.composerGo);
        if (step === 0) {
          composerStep = 0;
          updateComposerControls();
          focusComposerStep();
        } else if (step === 2) goToSigner();
        else if (step === 1) {
          if (contextStep && !composerContextConfirmed) goToDetails();
          else {
            composerStep = 1;
            updateComposerControls();
          }
        } else if (composerAcknowledged) {
          composerStep = step;
          updateComposerControls();
          focusComposerStep();
        }
      }),
    );
  composerForm
    .querySelector("#composer-back")!
    .addEventListener("click", () => {
      composerStep = composerStep === 1 && contextStep ? 0 : 1;
      updateComposerControls();
      focusComposerStep();
    });
  composerForm
    .querySelector("#finish-listing")!
    .addEventListener("click", () => {
      if (!composerAcknowledged || composerPendingId) return;
      composerComplete = true;
      updateComposerControls();
      message(
        "Listing published. You can add photographs later with the same publishing identity.",
      );
    });
  editorPanel
    .querySelector("#save-draft")
    ?.insertAdjacentHTML(
      "beforebegin",
      '<button type="button" id="preview-listing" class="button-secondary">Preview listing</button>',
    );
  publishingIdentity.element.insertAdjacentHTML(
    "beforeend",
    '<p class="client-notice">Published descriptions, contact details, images and coordinates are public. Choose an extension or a new key pair to sign and publish. Keep your backup safe.</p>',
  );
  const profilePanel = app
    .querySelector("#profile-form")!
    .closest<HTMLElement>("section")!;
  const profileStatus = document.createElement("p");
  profileStatus.id = "profile-discovery-status";
  profileStatus.className = "muted";
  profileStatus.setAttribute("role", "status");
  profileStatus.setAttribute("aria-live", "polite");
  profileStatus.dataset.i18n = profileDiscoveryStatus;
  profileStatus.textContent = t(profileDiscoveryStatus);
  profileStatus.hidden = !pubkey || !profileDiscoveryStatus;
  profilePanel.querySelector("#profile-form")!.before(profileStatus);
  profilePanel
    .querySelector("#profile-form button")!
    .insertAdjacentHTML(
      "beforebegin",
      `${field("nip05", "NIP-05 identifier", typeof profile.nip05 === "string" ? profile.nip05 : "", "text", 'placeholder="name@domain.com" aria-describedby="profile-nip05-help"')}<p class="muted" id="profile-nip05-help">Use name@domain.com. Your domain must publish a matching /.well-known/nostr.json entry.</p>`,
    );
  if (
    typeof profile.display_name !== "string" &&
    typeof profile.displayName === "string"
  )
    profilePanel.querySelector<HTMLInputElement>(
      '[name="display_name"]',
    )!.value = profile.displayName;
  const relayPanel = app
    .querySelector("#settings-form")!
    .closest<HTMLElement>("section")!;
  const mediaPanel = document.createElement("section");
  mediaPanel.className = "panel";
  mediaPanel.innerHTML = `<h2>Media & Storage</h2><p class="muted">Images upload directly to blossom.vastgoed.net by default. You may optionally configure a custom HTTPS Blossom server. Listings and deletions always use relay.vastgoed.net.</p><form id="media-settings">${field("blossom", "Blossom upload server", blossom, "url", "required")}<button class="button">Save media settings</button></form><p class="muted">Upload property photographs from the listing editor. Files are public and are re-encoded to strip EXIF metadata.</p>`;
  app
    .querySelector<HTMLInputElement>('#settings-form [name="blossom"]')
    ?.closest("label")
    ?.remove();
  relayPanel.querySelector("h2")!.textContent = "Relays";
  relayPanel.querySelector("h2")!.insertAdjacentHTML(
    "afterend",
    `<p class="muted">Listings and deletion requests use only relay.vastgoed.net. Advertised NIP-65 relays and browser relay settings apply to profile and relay-list metadata only.</p><div class="client-advertised-relays">${
      (relayEvent?.tags ?? [])
        .filter((tag) => tag[0] === "r")
        .map(
          (tag) =>
            `<div class="relay-row"><span class="identity-key">${escape(tag[1])}</span><span class="badge">${escape(tag[2] === "read" ? "Read" : tag[2] === "write" ? "Write" : "Read / Write")}</span></div>`,
        )
        .join("") ||
      '<p class="muted">No advertised metadata relay list found.</p>'
    }</div>`,
  );
  const emailPanel = createEmailView(preview);
  const emailDivider = relayPanel.querySelector("hr");
  if (emailDivider) {
    while (emailDivider.nextSibling) emailDivider.nextSibling.remove();
    emailDivider.remove();
  }
  mountClientShell({
    listings: anonymousLogin ?? listingPanel,
    editor: editorPanel,
    profile: profilePanel,
    relays: relayPanel,
    media: mediaPanel,
    email: emailPanel,
  });
  renderQueuedPhotos();
  composerDraftBaseline ??= composerDraftSignature();
  updateComposerControls();
  document
    .querySelector("#upload-queued-photos")
    ?.addEventListener("click", () =>
      run(async () => {
        await uploadQueuedPhotos(
          document.querySelector<HTMLFormElement>("#listing-form")!,
        );
      }),
    );
  document
    .querySelector("#media-settings")
    ?.addEventListener("submit", (event) => {
      event.preventDefault();
      const value = String(
        new FormData(event.currentTarget as HTMLFormElement).get("blossom"),
      );
      run(async () => {
        const url = safeUrl(value);
        if (!url) throw new Error("Blossom must use HTTPS.");
        await writeLocal(`settings:${pubkey}`, { relays, blossom: url });
        blossom = url;
        message("Media settings saved on this browser.");
      });
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-listing-filter]")
    .forEach((button) =>
      button.addEventListener("click", () => {
        const filter = button.dataset.listingFilter;
        let count = 0;
        document
          .querySelectorAll<HTMLElement>(".client-property-row")
          .forEach((row) => {
            row.hidden =
              filter === "active"
                ? row.dataset.availability !== "active"
                : filter === "unavailable"
                  ? row.dataset.availability === "active"
                  : false;
            if (!row.hidden) count++;
          });
        document
          .querySelectorAll("[data-listing-filter]")
          .forEach((node) =>
            node.setAttribute("aria-pressed", String(node === button)),
          );
        document.querySelector("#client-filter-count")!.textContent =
          `${count} ${count === 1 ? "listing" : "listings"} in this view`;
      }),
    );
  document
    .querySelector("#resume-local-draft")
    ?.addEventListener("click", () => {
      setDashboardView("editor");
      document.querySelector<HTMLButtonElement>("#restore-draft")?.click();
    });
  document.querySelector("#reload-dashboard")?.addEventListener("click", () => {
    if (!composerLocked()) run(loadDashboard);
  });
  document
    .querySelectorAll<
      HTMLInputElement | HTMLButtonElement | HTMLTextAreaElement
    >("#profile-form input, #profile-form textarea, #profile-form button")
    .forEach((control) => (control.disabled = !profileReady));
  document.querySelector("#new-listing")?.addEventListener("click", () => {
    if (composerLocked()) return;
    if (!confirmDiscardComposer()) return;
    resetComposer = true;
    editing = null;
    clearQueuedPhotos();
    renderDashboard();
    setDashboardView("editor");
  });
  document.querySelector("#preview-listing")?.addEventListener("click", () =>
    run(async () => {
      const form = document.querySelector<HTMLFormElement>("#listing-form")!;
      if (!validateInfo()) return;
      if (!form.reportValidity()) return;
      const input = listingInput(form);
      const tags = buildListingTags(input, "local-preview", now());
      const listing = parseListing({
        kind: 30402,
        created_at: now(),
        pubkey,
        content: input.description,
        tags,
        id: "",
        sig: "",
      });
      if (!listing)
        throw new Error(
          "Review the listing fields before opening the preview.",
        );
      previewListing = listing;
      const dialog = document.createElement("dialog");
      dialog.className = "listing-preview-dialog";
      dialog.setAttribute("aria-label", t("Listing preview"));
      const previousOverflow = document.body.style.overflow;
      previewDialog = dialog;
      document.body.append(dialog);
      renderLocalPreview();
      dialog.showModal();
      document.body.style.overflow = "hidden";
      dialog.addEventListener(
        "close",
        () => {
          document.body.style.overflow = previousOverflow;
          dialog.remove();
          if (previewDialog === dialog) {
            previewDialog = undefined;
            previewListing = undefined;
          }
          document
            .querySelector<HTMLButtonElement>("#preview-listing")
            ?.focus();
        },
        { once: true },
      );
    }),
  );
  document
    .querySelectorAll<HTMLButtonElement>("[data-edit]")
    .forEach((button) =>
      button.addEventListener("click", () => {
        if (composerLocked()) return;
        if (!confirmDiscardComposer()) return;
        resetComposer = true;
        clearQueuedPhotos();
        editing =
          events.find((event) => event.id === button.dataset.edit) ?? null;
        renderDashboard();
        setDashboardView("editor");
        document
          .querySelector("#listing-form")
          ?.scrollIntoView({ behavior: "smooth" });
      }),
    );
  document
    .querySelectorAll<HTMLButtonElement>("[data-delete]")
    .forEach((button) =>
      button.addEventListener("click", () =>
        run(async () => {
          const event = events.find(
            (event) => event.id === button.dataset.delete,
          );
          if (!event) return;
          if (
            !confirm(
              t(
                "Request deletion? Copies may remain on other relays and clients.",
              ),
            )
          )
            return;
          await signedPublish(
            {
              kind: 5,
              created_at: Math.max(now(), event.created_at + 1),
              tags: [
                ["e", event.id],
                [
                  "a",
                  `30402:${pubkey}:${event.tags.find((t) => t[0] === "d")?.[1]}`,
                ],
                ["k", "30402"],
              ],
              content: "Listing removed by author",
            },
            pubkey,
          );
          editing = null;
          renderDashboard();
          message(
            "Deletion request acknowledged. Network-wide removal is not guaranteed.",
          );
        }),
      ),
    );
  document
    .querySelector("#listing-form")
    ?.addEventListener("submit", (event) => {
      event.preventDefault();
      const form = event.currentTarget as HTMLFormElement;
      run(async () => {
        if (composerStep === 0) {
          goToDetails();
          return;
        }
        if (composerStep === 1) {
          goToSigner();
          return;
        }
        if (composerPendingId) {
          await sendPending();
          return;
        }
        if (!validateInfo()) return;
        updateComposerControls();
        try {
          publishingIdentity.assertReady(pubkey);
          let input = listingInput(form);
          if (composerStep === 2) {
            input = {
              ...input,
              images:
                editing?.tags
                  .filter((tag) => tag[0] === "image")
                  .map((tag) => tag[1].trim()) ?? [],
            };
          }
          const key = pubkey;
          const identifier =
            editing?.tags.find((t) => t[0] === "d")?.[1] ?? crypto.randomUUID();
          const publishedAt =
            editing?.tags.find((t) => t[0] === "published_at")?.[1] ??
            String(now());
          let tags = buildListingTags(input, identifier, Number(publishedAt));
          if (composerStep === 3) {
            if (!composerAcknowledged)
              throw new Error("Publish the listing before uploading photos.");
            await uploadQueuedPhotos(form);
            // Even previously uploaded photos must not overwrite a newer remote revision.
            uploadingPhotos = true;
            updateComposerControls();
            try {
              const accepted = await currentListing(key, identifier);
              if (!form.isConnected || key !== pubkey)
                throw new Error(
                  "The publishing identity has changed. Please try again.",
                );
              if (accepted.id !== editing?.id) {
                adoptCurrentListing(accepted);
                throw new Error(
                  "The current relay listing changed before the final photo update. Reload it and review the current details before publishing.",
                );
              }
            } finally {
              uploadingPhotos = false;
              updateComposerControls();
            }
            input = listingInput(form);
            tags = buildListingTags(input, identifier, Number(publishedAt));
          }
          tags = tags.map((tag) =>
            tag[0] === "image"
              ? (editing?.tags.find(
                  (existing) =>
                    existing[0] === "image" && existing[1] === tag[1],
                ) ?? tag)
              : tag,
          );
          // The profile encoder preserves untouched metadata, including unknown tags.
          // Pending media has its own lifecycle and is reconciled below.
          tags = tags.filter((tag) => tag[0] !== PENDING_MEDIA_TAG);
          if (composerStep === 3)
            tags.push(
              ...(editing?.tags.filter(
                (tag) =>
                  tag[0] === PENDING_MEDIA_TAG &&
                  Number(tag[3]) > now() &&
                  queuedPhotos.some(
                    (photo) =>
                      !photo.uploaded && photo.prepared?.hash === tag[1],
                  ),
              ) ?? []),
            );
          if (tags.length > 64)
            throw new Error(
              "This listing exceeds the relay's 64-tag limit. Remove some photographs or optional metadata.",
            );
          composerPublication = composerStep === 2 ? "initial" : "photos";
          composerComplete = false;
          await signedPublish(
            {
              kind: 30402,
              created_at: Math.max(now(), (editing?.created_at ?? 0) + 1),
              tags,
              content: input.description,
            },
            key,
          );
        } finally {
          updateComposerControls();
        }
      });
    });
  document.querySelector("#save-draft")?.addEventListener("click", () =>
    run(async () => {
      if (publishing || retryingPublication || uploadingPhotos) return;
      const savedForm =
        document.querySelector<HTMLFormElement>("#listing-form")!;
      const savedOwner = pubkey;
      const savedSignature = composerDraftSignature();
      const savedAt = Date.now();
      await writeLocal(`draft:${pubkey || "guest"}`, {
        input: listingInput(savedForm),
        savedAt,
        editing,
        pending: composerPendingId ? pending : null,
        publication: composerPendingId ? composerPublication : null,
        photos: queuedPhotos.map((photo) => ({
          file: photo.file,
          uploaded: photo.uploaded,
          prepared: photo.prepared,
        })),
      });
      if (pubkey === savedOwner && savedForm.isConnected) {
        composerDraftBaseline = savedSignature;
        composerDraftSavedAt = savedAt;
        updateComposerControls();
      }
      message("Draft saved on this browser only.");
    }),
  );
  document.querySelector("#restore-draft")?.addEventListener("click", () =>
    run(async () => {
      const attempt = ++restoreAttempt;
      if (composerLocked()) return;
      const key = pubkey;
      const generation = identityGeneration;
      const expectedEditing = editing;
      const expectedForm =
        document.querySelector<HTMLFormElement>("#listing-form");
      const current = () =>
        attempt === restoreAttempt &&
        key === pubkey &&
        generation === identityGeneration &&
        !!expectedForm?.isConnected &&
        document.querySelector("#listing-form") === expectedForm &&
        !composerLocked() &&
        editing === expectedEditing;
      const draft = await readLocal<{
        savedAt?: number;
        input: ListingInput;
        editing: Event | null;
        pending?: Event | null;
        publication?: "initial" | "media" | "photos" | null;
        photos?: {
          file: File | Blob;
          uploaded?: string;
          prepared?: PreparedImage;
        }[];
      } | null>(`draft:${key || "guest"}`, null);
      if (!current()) return;
      if (!draft)
        throw new Error("No draft saved for this identity on this browser.");
      const validListing = (event: Event) => {
        try {
          return (
            !!key &&
            event.pubkey === key &&
            event.kind === 30402 &&
            Number.isSafeInteger(event.created_at) &&
            event.created_at >= 0 &&
            !!event.tags.find((tag) => tag[0] === "d" && tag[1]?.trim()) &&
            verifyEvent(event)
          );
        } catch {
          return false;
        }
      };
      if (
        (draft.editing && !validListing(draft.editing)) ||
        (draft.pending &&
          (!validListing(draft.pending) ||
            draft.pending.id !== draft.editing?.id ||
            !["initial", "media", "photos"].includes(draft.publication ?? "")))
      )
        throw new Error(
          "Draft signed listing is invalid or belongs to another publishing identity.",
        );
      const photos: Omit<(typeof queuedPhotos)[number], "id" | "url">[] = [];
      for (const photo of (draft.photos ?? []).slice(0, 12)) {
        if (
          photo.file instanceof Blob &&
          photo.file.size <= 20 * 1024 * 1024 &&
          ["image/jpeg", "image/png", "image/webp"].includes(photo.file.type)
        ) {
          const file =
            photo.file instanceof File
              ? photo.file
              : new File([photo.file], "property-photo", {
                  type: photo.file.type,
                });
          let prepared: PreparedImage | undefined;
          if (photo.prepared) {
            const { blob, hash } = photo.prepared;
            if (
              !(blob instanceof Blob) ||
              !blob.size ||
              blob.size > 20 * 1024 * 1024 ||
              !["image/jpeg", "image/png", "image/webp"].includes(blob.type) ||
              typeof hash !== "string" ||
              !/^[0-9a-f]{64}$/.test(hash)
            )
              throw new Error(
                "The saved processed photograph is invalid. Restore a valid draft or select the photograph again.",
              );
            const bytes = await blob.arrayBuffer();
            if (!current()) return;
            const hashed = await crypto.subtle.digest("SHA-256", bytes);
            if (!current()) return;
            const digest = [...new Uint8Array(hashed)]
              .map((byte) => byte.toString(16).padStart(2, "0"))
              .join("");
            if (digest !== hash)
              throw new Error(
                "The saved processed photograph does not match its hash. Select the photograph again.",
              );
            prepared = { blob, hash };
          }
          photos.push({
            file,
            uploaded: photo.uploaded,
            prepared,
          });
        }
      }
      if (!current()) return;
      if (!confirmDiscardComposer()) return;
      editing = draft.editing;
      resetComposer = true;
      clearQueuedPhotos();
      queuedPhotos.push(
        ...photos.map((photo) => ({
          ...photo,
          id: crypto.randomUUID(),
          url: URL.createObjectURL(photo.file),
        })),
      );
      renderDashboard();
      if (draft.pending) {
        pending = draft.pending;
        editing = draft.pending;
        pendingUnresolved = true;
        composerPendingId = pending.id;
        composerPublication = draft.publication!;
        composerStep = 2;
        updateComposerControls();
      }
      const form = document.querySelector<HTMLFormElement>("#listing-form")!;
      for (const [name, value] of Object.entries(draft.input)) {
        const control = form.elements.namedItem(
          name,
        ) as HTMLInputElement | null;
        if (control)
          control.value = Array.isArray(value) ? value.join("\n") : value;
      }
      form.dispatchEvent(new Event("change"));
      composerDraftBaseline = composerDraftSignature();
      composerDraftSavedAt = Number.isFinite(draft.savedAt)
        ? draft.savedAt!
        : null;
      if (!draft.pending) {
        composerContextConfirmed =
          !!draft.editing ||
          validatePublicationContext(
            Object.fromEntries(new FormData(form)) as Record<string, string>,
          ).valid;
        composerStep = composerContextConfirmed ? 1 : 0;
        updateComposerControls();
      }
      message("Local draft restored. Review before publishing.");
      updateComposerControls();
    }),
  );
  document
    .querySelector("#image-upload")
    ?.addEventListener("change", (event) => {
      const input = event.currentTarget as HTMLInputElement;
      const files = [...(input.files ?? [])];
      if (!files.length) return;
      run(async () => {
        try {
          if (queuedPhotos.length + files.length > 12)
            throw new Error("Choose at most 12 photographs per listing.");
          for (const file of files)
            if (
              !["image/jpeg", "image/png", "image/webp"].includes(file.type) ||
              file.size > 20 * 1024 * 1024
            )
              throw new Error("Choose a JPEG, PNG, or WebP image below 20 MB.");
          for (const file of files)
            queuedPhotos.push({
              id: crypto.randomUUID(),
              file,
              url: URL.createObjectURL(file),
            });
          renderQueuedPhotos();
          updateComposerControls();
          message(
            "Photographs selected locally. Nothing is uploaded until you choose to upload or publish the photo update.",
          );
        } finally {
          input.value = "";
        }
      });
    });
  document
    .querySelector("#profile-form")
    ?.addEventListener("submit", (event) => {
      event.preventDefault();
      const data = Object.fromEntries(
        new FormData(event.currentTarget as HTMLFormElement),
      );
      run(async () => {
        if (parseProfileMetadata(profileEvent) === null)
          throw new Error(
            "The latest profile contains invalid metadata. Editing is disabled to avoid replacing it.",
          );
        if (!profileReady)
          throw new Error("Wait for the existing profile to finish loading.");
        if (
          (!profileEvent || profileDiscoveryIncomplete) &&
          !confirm(
            t(
              "No existing profile was found on these relays. Publishing could replace a profile stored elsewhere and remove fields not shown here. Continue?",
            ),
          )
        )
          return;
        for (const key of ["picture", "website"])
          if (data[key] && !safeUrl(String(data[key])))
            throw new Error("Profile image and website must use HTTPS.");
        await signedPublish(
          {
            kind: 0,
            created_at: Math.max(now(), (profileEvent?.created_at ?? 0) + 1),
            tags: profileEvent?.tags ?? [],
            content: JSON.stringify({ ...profileData(profileEvent), ...data }),
          },
          pubkey,
        );
      });
    });
  document
    .querySelector("#settings-form")
    ?.addEventListener("submit", (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget as HTMLFormElement);
      run(async () => {
        const next = relayUrls(String(data.get("relays")));
        const url = blossom;
        if (!url) throw new Error("Blossom must use HTTPS.");
        await writeLocal(`settings:${pubkey}`, { relays: next, blossom: url });
        relays = next;
        blossom = url;
        message(
          "Metadata relay settings saved. Listings and deletions always use relay.vastgoed.net.",
        );
      });
    });
  document.querySelector("#publish-relays")?.addEventListener("click", () =>
    run(async () => {
      if (
        !confirm(
          t(
            "Replace your global NIP-65 relay list with the saved browser relay settings, all marked read/write?",
          ),
        )
      )
        return;
      await signedPublish(
        {
          kind: 10002,
          created_at: Math.max(now(), (relayEvent?.created_at ?? 0) + 1),
          tags: relays.map((url) => ["r", url]),
          content: "",
        },
        pubkey,
      );
    }),
  );
  document
    .querySelector("#retry-publish")
    ?.addEventListener("click", () => run(sendPending));
  document.querySelector("#clear-cache")?.addEventListener("click", () =>
    run(async () => {
      await clearCache();
      events = [];
      message("Listing cache cleared. Local drafts have not been removed.");
    }),
  );
}

function closeLocalPreview() {
  previewDialog?.querySelector<HTMLDialogElement>("dialog[open]")?.close();
  previewDialog?.close();
}

function renderLocalPreview() {
  if (!previewDialog || !previewListing) return;
  previewDialog.querySelector<HTMLDialogElement>("dialog[open]")?.close();
  previewDialog.innerHTML =
    `<div class="preview-toolbar"><button type="button" class="button-secondary" data-close-preview data-i18n="Close preview">${t("Close preview")}</button></div>` +
    renderListingDetail(previewListing, profileData(profileEvent), {
      back: "#editor",
      profile: "#profile",
      report: "#editor",
      preview: true,
      localImages: queuedPhotos
        .filter((photo) => !photo.uploaded)
        .map((photo) => photo.url),
    });
  previewDialog
    .querySelector("[data-close-preview]")
    ?.addEventListener("click", closeLocalPreview);
  previewDialog
    .querySelector(".listing-back")
    ?.addEventListener("click", (event) => {
      event.preventDefault();
      closeLocalPreview();
    });
  previewDialog
    .querySelector(".publisher-profile-link")
    ?.addEventListener("click", closeLocalPreview);
  bindListingGallery(previewDialog);
  translate(previewDialog);
}

function adoptPublishingIdentity(key: string) {
  if (composerLocked())
    throw new Error(
      "Retry the pending signed event before changing publishing identity.",
    );
  if (editing && editing.pubkey !== key)
    throw new Error(
      "An existing listing must keep its original publishing identity.",
    );
  if (key !== pubkey) {
    composerIdentityAdopted = true;
    try {
      sessionStorage.removeItem("vastgoed-pubkey");
    } catch {
      /* Composer identities are memory-only. */
    }
    identityGeneration++;
    dashboardLoad++;
    pubkey = key;
    pending = null;
    profileEvent = undefined;
    relayEvent = undefined;
    accountWriteRelays = [];
    relays = DEFAULT_RELAYS;
    profileReady = false;
    dashboardLoading = false;
  }
  updateIdentity();
  const name = app?.querySelector<HTMLElement>(".client-account-name");
  if (name)
    name.textContent = String(
      profileData(profileEvent).name || t("Nostr account"),
    );
  const identity = app?.querySelector<HTMLElement>(".client-account-key");
  if (identity) {
    identity.textContent = `${npub(key).slice(0, 13)}…${npub(key).slice(-5)}`;
    identity.title = npub(key);
  }
  const accountButton = app?.querySelector("#switch-account");
  if (accountButton) {
    accountButton.setAttribute("data-i18n", "Log out");
    accountButton.textContent = t("Log out");
  }
  showDashboardView();
}

function clearQueuedPhotos() {
  queuedPhotos.forEach((photo) => URL.revokeObjectURL(photo.url));
  queuedPhotos.length = 0;
}

function composerDraftSignature(): string {
  const form = document.querySelector<HTMLFormElement>("#listing-form");
  if (!form) return "";
  return JSON.stringify({
    input: [...new FormData(form)]
      .map(([key, value]) => [key, String(value)])
      .sort(([a], [b]) => a.localeCompare(b)),
    photos: queuedPhotos.map((photo) => [
      photo.file.name,
      photo.file.size,
      photo.file.lastModified,
      photo.uploaded ?? "",
      photo.prepared?.hash ?? "",
    ]),
  });
}

function confirmDiscardComposer(): boolean {
  return (
    composerDraftBaseline === null ||
    composerDraftSignature() === composerDraftBaseline ||
    window.confirm(
      t(
        "Discard unsaved listing changes? Your saved local draft and published listings will not be deleted.",
      ),
    )
  );
}

function focusComposerStep() {
  const section = document.querySelector<HTMLElement>(
    `[data-composer-step="${composerStep}"]`,
  );
  const target = section?.querySelector<HTMLElement>(
    'h3, h2, input:not([type="hidden"]), select, button',
  );
  if (!target) return;
  if (target.matches("h2, h3")) target.tabIndex = -1;
  target.focus();
}

function updateComposerControls() {
  const busy = uploadingPhotos || publishing || retryingPublication;
  const awaitingAck = !!composerPendingId;
  publishingIdentity.element.inert = busy || awaitingAck;
  const context = document.querySelector<HTMLElement>(
    "[data-publication-context]",
  );
  if (context) {
    context.inert = busy;
    context.querySelectorAll<HTMLButtonElement>("button").forEach((button) => {
      button.disabled = busy;
    });
  }
  const changeContext = document.querySelector<HTMLButtonElement>(
    "#change-publication-context",
  );
  if (changeContext) changeContext.disabled = busy;
  const summary = document.querySelector<HTMLElement>("[data-context-summary]");
  const form = document.querySelector<HTMLFormElement>("#listing-form");
  if (form) {
    const selection = form.querySelector<HTMLElement>("[data-photo-selection]");
    const destination =
      composerStep === 1
        ? form.querySelector<HTMLElement>("[data-photo-preparation-host]")
        : form.querySelector<HTMLElement>('[data-composer-step="3"]');
    if (selection && destination && selection.parentElement !== destination)
      destination.append(selection);
    const status = form.querySelector<HTMLElement>("#composer-draft-status");
    if (status) {
      status.textContent =
        composerDraftBaseline !== null &&
        composerDraftSignature() !== composerDraftBaseline
          ? t("Unsaved changes. Save a local draft before leaving.")
          : composerDraftSavedAt
            ? t(
                "Saved locally at {time}. One draft per identity in this browser.",
                {
                  time: new Intl.DateTimeFormat(getLocale(), {
                    dateStyle: "short",
                    timeStyle: "short",
                  }).format(composerDraftSavedAt),
                },
              )
            : t(
                "No local draft saved yet. Drafts are stored only in this browser.",
              );
    }
    const review = form.querySelector<HTMLElement>("[data-publication-review]");
    if (review && composerStep === 2) {
      try {
        const signed =
          pendingUnresolved && pending?.kind === 30402 ? pending : undefined;
        const input = listingInput(form);
        const tags =
          signed?.tags ??
          buildPublicationTags(
            {
              ...input,
              images:
                editing?.tags
                  .filter((tag) => tag[0] === "image")
                  .map((tag) => tag[1].trim()) ?? [],
            },
            editing?.tags.find((tag) => tag[0] === "d")?.[1] ??
              "new-listing-preview",
            Number(
              editing?.tags.find((tag) => tag[0] === "published_at")?.[1] ??
                form.dataset.reviewTime ??
                now(),
            ),
            editing,
          );
        renderPublicationReview(review, {
          tags,
          content: signed?.content ?? input.description,
          pubkey: signed?.pubkey ?? pubkey,
          pending: !!signed,
          photoCount: queuedPhotos.filter((photo) => !photo.uploaded).length,
          initial: composerPublication === "initial" || !editing,
        });
      } catch {
        review.replaceChildren();
      }
    }
  }
  if (summary && form) {
    const values = Object.fromEntries(new FormData(form));
    summary.textContent = [
      values.transaction === "rent" ? t("For rent") : t("For sale"),
      t(humanizePublicationValue(String(values.category ?? ""))),
      humanizePublicationValue(String(values.propertyType ?? "")),
    ]
      .filter(Boolean)
      .join(" / ");
  }
  document
    .querySelectorAll<HTMLElement>("[data-composer-step]")
    .forEach((section) => {
      section.hidden = Number(section.dataset.composerStep) !== composerStep;
      if (section !== publishingIdentity.element) section.inert = busy;
    });
  document
    .querySelectorAll<HTMLButtonElement>("[data-composer-go]")
    .forEach((button) => {
      const step = Number(button.dataset.composerGo);
      button.disabled = busy || (step === 3 && !composerAcknowledged);
      if (step === composerStep) button.setAttribute("aria-current", "step");
      else button.removeAttribute("aria-current");
    });
  const status = document.querySelector("#composer-status");
  if (status)
    status.textContent = awaitingAck
      ? "Awaiting relay acknowledgement. Retry the same signed event before continuing."
      : composerComplete
        ? "Listing published. Your changes are acknowledged."
        : context
          ? composerStep === 0
            ? t(
                "Step 1 of 4: Choose sale or rent, a category, and a property type.",
              )
            : composerStep === 1
              ? t("Step 2 of 4: Add the details relevant to your property.")
              : composerStep === 2
                ? t("Step 3 of 4: Choose your signer and publish the listing.")
                : t(
                    "Step 4 of 4: Your listing is public. Photographs are optional.",
                  )
          : composerStep === 1
            ? "Step 1 of 3: Add and review your listing information."
            : composerStep === 2
              ? "Step 2 of 3: Choose your signer and publish the listing."
              : "Step 3 of 3: Your listing is public. Photographs are optional.";
  const next = document.querySelector<HTMLButtonElement>("#composer-next");
  if (next) {
    next.hidden = composerStep !== 1;
    next.disabled = busy;
  }
  const back = document.querySelector<HTMLButtonElement>("#composer-back");
  if (back) {
    back.hidden = composerStep === 0 || (!context && composerStep === 1);
    back.textContent =
      composerStep === 1 && context
        ? t("Back to property type")
        : t("Back to info");
    back.disabled = busy;
  }
  const finish = document.querySelector<HTMLButtonElement>("#finish-listing");
  if (finish) {
    finish.hidden = composerStep !== 3;
    finish.disabled = busy || awaitingAck;
  }
  const reconcile = document.querySelector<HTMLButtonElement>(
    "#reconcile-pending-media",
  );
  if (reconcile) {
    reconcile.hidden = !awaitingAck || composerPublication !== "media";
    reconcile.disabled = busy;
  }
  const publishButton =
    document.querySelector<HTMLButtonElement>("#publish-listing");
  if (publishButton) {
    publishButton.hidden = composerStep <= 1;
    publishButton.disabled =
      busy ||
      (composerStep === 3 &&
        !awaitingAck &&
        (!composerAcknowledged ||
          (!PENDING_MEDIA_ENABLED &&
            queuedPhotos.some((photo) => !photo.uploaded))));
    publishButton.textContent = awaitingAck
      ? "Retry signed listing"
      : composerStep === 3
        ? "Upload photos and publish update"
        : t("Publish listing publicly");
  }
  const retry = document.querySelector<HTMLButtonElement>("#retry-publish");
  const previewButton =
    document.querySelector<HTMLButtonElement>("#preview-listing");
  if (previewButton) previewButton.hidden = composerStep === 0;
  if (retry) retry.disabled = busy;
  const uploadButton = document.querySelector<HTMLButtonElement>(
    "#upload-queued-photos",
  );
  const rollout = document.querySelector<HTMLElement>("#pending-media-rollout");
  if (rollout) rollout.hidden = PENDING_MEDIA_ENABLED;
  let ready = false;
  try {
    publishingIdentity.assertReady(pubkey);
    ready = true;
  } catch {
    /* Show the choices without opening a signing prompt. */
  }
  if (uploadButton)
    uploadButton.disabled =
      !PENDING_MEDIA_ENABLED ||
      !ready ||
      !composerAcknowledged ||
      composerStep !== 3 ||
      awaitingAck ||
      busy ||
      !queuedPhotos.some((photo) => !photo.uploaded);
  document
    .querySelectorAll<HTMLButtonElement>("[data-remove-photo]")
    .forEach((button) => (button.disabled = busy || awaitingAck));
}

function renderQueuedPhotos() {
  const queue = document.querySelector("#composer-photo-queue");
  if (!queue) return;
  queue.innerHTML = queuedPhotos
    .map(
      (photo) =>
        `<div class="composer-photo-item"><img src="${escape(photo.url)}" alt="" decoding="async"><div><span data-user-content>${escape(photo.file.name)}</span><p>${photo.uploaded ? "Uploaded" : "Local photo, not uploaded"}</p></div><button type="button" class="button-secondary button-small" aria-label="${escape(t("Remove photo {name}", { name: photo.file.name }))}" data-remove-photo="${photo.id}">Remove photo</button></div>`,
    )
    .join("");
  queue
    .querySelectorAll<HTMLButtonElement>("[data-remove-photo]")
    .forEach((button) =>
      button.addEventListener("click", () => {
        if (
          uploadingPhotos ||
          publishing ||
          retryingPublication ||
          composerPendingId
        )
          return;
        const index = queuedPhotos.findIndex(
          (photo) => photo.id === button.dataset.removePhoto,
        );
        const photo = queuedPhotos[index];
        if (!photo) return;
        if (photo.uploaded) {
          const field = document.querySelector<HTMLTextAreaElement>(
            '#listing-form [name="images"]',
          );
          if (field)
            field.value = field.value
              .split("\n")
              .filter((value) => value.trim() !== photo.uploaded)
              .join("\n");
        }
        URL.revokeObjectURL(photo.url);
        queuedPhotos.splice(index, 1);
        renderQueuedPhotos();
        updateComposerControls();
      }),
    );
  translate(queue);
}

async function uploadQueuedPhotos(form: HTMLFormElement) {
  if (!composerAcknowledged || composerStep !== 3 || composerPendingId)
    throw new Error(
      "Wait for the initial listing acknowledgement before uploading photographs.",
    );
  const images = form.elements.namedItem("images") as HTMLTextAreaElement;
  images.value = [
    ...new Set([
      ...images.value.split("\n").filter(Boolean),
      ...queuedPhotos.flatMap((photo) =>
        photo.uploaded ? [photo.uploaded] : [],
      ),
    ]),
  ].join("\n");
  if (!queuedPhotos.some((photo) => !photo.uploaded)) return;
  if (!PENDING_MEDIA_ENABLED)
    throw new Error(
      "Photo uploads are paused until the relay and Blossom pending-media checks are confirmed.",
    );
  if (uploadingPhotos)
    throw new Error("Wait for the current photo upload to finish.");
  const key = pubkey;
  const generation = identityGeneration;
  publishingIdentity.assertReady(key);
  uploadingPhotos = true;
  updateComposerControls();
  try {
    const ensureIdentity = () => {
      if (
        key !== pubkey ||
        generation !== identityGeneration ||
        !form.isConnected
      )
        throw new Error(
          "The publishing identity has changed. Please try again.",
        );
    };
    const identifier = editing?.tags.find((tag) => tag[0] === "d")?.[1];
    if (!editing || !identifier || editing.pubkey !== key)
      throw new Error(
        "Publish the listing with this identity before registering photographs.",
      );
    for (const photo of queuedPhotos.filter((photo) => !photo.uploaded)) {
      message(
        "Preparing photographs and calculating their public pending hashes.",
      );
      photo.prepared ??= await prepareImage(photo.file);
      ensureIdentity();
    }
    const prepared = queuedPhotos
      .filter((photo) => !photo.uploaded)
      .map((photo) => photo.prepared!);
    let accepted = await currentListing(key, identifier);
    ensureIdentity();
    if (accepted.id !== editing.id) {
      adoptCurrentListing(accepted);
      throw new Error(
        "The current relay listing differs from this editor. Reload the listing and review it before registering photographs.",
      );
    }
    if (accepted.tags.find((tag) => tag[0] === "status")?.[1] !== "active")
      throw new Error(
        "Only an active accepted listing can authorize photo uploads.",
      );
    const listingExpiry = accepted.tags.find(
      (tag) => tag[0] === "expiration",
    )?.[1];
    if (
      listingExpiry !== undefined &&
      (!/^\d+$/.test(listingExpiry) || Number(listingExpiry) <= now())
    )
      throw new Error(
        "This listing has expired and cannot authorize photo uploads.",
      );
    const hashes = new Set(prepared.map((image) => image.hash));
    let needsRegistration = accepted.tags.some(
      (tag) => tag[0] === PENDING_MEDIA_TAG && !hashes.has(tag[1]),
    );
    for (const image of prepared) {
      try {
        assertMediaGrant(accepted, image);
      } catch {
        needsRegistration = true;
      }
    }
    if (needsRegistration) {
      const createdAt = Math.max(now(), accepted.created_at + 1);
      const tags = [
        ...accepted.tags.filter((tag) => tag[0] !== PENDING_MEDIA_TAG),
        ...pendingMediaTags(
          prepared,
          createdAt,
          listingExpiry === undefined ? undefined : Number(listingExpiry),
        ),
      ];
      if (tags.length > 64)
        throw new Error(
          "This listing exceeds the relay's 64-tag limit. Remove some photographs or optional metadata.",
        );
      composerPublication = "media";
      composerComplete = false;
      message("Signing public pending photo references before uploading.");
      await signedPublish(
        { kind: 30402, created_at: createdAt, tags, content: accepted.content },
        key,
        true,
      );
      ensureIdentity();
    }
    for (const photo of queuedPhotos.filter((photo) => !photo.uploaded)) {
      // Duplicate selections share one retained image and one successful upload.
      const duplicate = queuedPhotos.find(
        (other) =>
          other.uploaded && other.prepared?.hash === photo.prepared!.hash,
      );
      const url =
        duplicate?.uploaded ??
        (await uploadPreparedImage(
          photo.prepared!,
          blossom,
          key,
          publishingIdentity.signer(key),
          async () => {
            ensureIdentity();
            accepted = await currentListing(key, identifier);
            ensureIdentity();
            if (accepted.id !== editing?.id)
              throw new Error(
                "The current relay listing changed before upload. Review its latest version and signer instead of retrying blindly.",
              );
            assertMediaGrant(accepted, photo.prepared!);
          },
        ));
      ensureIdentity();
      photo.uploaded = url;
      const images = form.elements.namedItem("images") as HTMLTextAreaElement;
      images.value = [
        ...new Set([...images.value.split("\n").filter(Boolean), url]),
      ].join("\n");
      renderQueuedPhotos();
    }
    message("Photograph uploaded. Publish the listing to share its URL.");
  } finally {
    uploadingPhotos = false;
    updateComposerControls();
  }
}

function listingInput(form: HTMLFormElement): ListingInput {
  const data = Object.fromEntries(new FormData(form));
  return {
    ...data,
    images: String(data.images ?? "")
      .split("\n")
      .map((value) => value.trim())
      .filter(Boolean),
  } as unknown as ListingInput;
}

async function showListing() {
  if (!app) return;
  app.innerHTML = renderListingLoading();
  const value = params.get("address") ?? "";
  const decoded = nip19.decode(value);
  if (decoded.type !== "naddr" || decoded.data.kind !== 30402)
    throw new Error("This is not a valid NIP-99 listing address.");
  const { pubkey: author, identifier } = decoded.data;
  const hints = (decoded.data.relays ?? []).slice(0, 8).flatMap((value) => {
    try {
      return relayUrls(value);
    } catch {
      return [];
    }
  });
  const sources = [...new Set([...hints, ...relays])].slice(0, 12);
  const loaded = await Promise.all([
    query(sources, {
      kinds: [30402],
      authors: [author],
      "#d": [identifier],
      limit: 20,
    }),
    query(sources, { kinds: [0], authors: [author], limit: 10 }),
  ]);
  merge(loaded.flat());
  await loadDeletions([author]);
  const latest = events
    .filter(
      (event) =>
        event.kind === 30402 &&
        event.pubkey === author &&
        event.tags.some((tag) => tag[0] === "d" && tag[1] === identifier),
    )
    .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0];
  const listing =
    latest && !deleted(latest)
      ? parseListing({
          ...latest,
          tags: [...latest.tags, ["t", "real-estate"]],
        })
      : null;
  if (!listing)
    throw new Error(
      "Listing unavailable, removed, or not found on relay.vastgoed.net.",
    );
  const profile = events
    .filter((event) => event.kind === 0 && event.pubkey === author)
    .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0];
  detailContext = { listing, publisher: profileData(profile) };
  renderCurrentDetail();
}

function renderCurrentDetail() {
  if (!app || !detailContext) return;
  const { listing, publisher } = detailContext;
  boostListings.set(listing.address, listing);
  const existingMap = app.querySelector("#property-map");
  app.querySelector<HTMLDialogElement>("dialog[open]")?.close();
  app.innerHTML = renderListingDetail(listing, publisher, {
    back: route("search"),
    profile: route("profile", { pubkey: npub(listing.pubkey) }),
    report: `mailto:hello@vastgoed.net?subject=${encodeURIComponent(`Listing report: ${listing.address}`)}`,
  });
  bindListingGallery(app);
  app
    .querySelector(".listing-footer-actions")
    ?.insertAdjacentHTML("afterbegin", boostButton(listing));
  if (existingMap && app.querySelector("#property-map")) {
    app.querySelector("#property-map")!.replaceWith(existingMap);
    requestAnimationFrame(() => map?.resize());
  }
  document.querySelector("#copy-link")?.addEventListener("click", () =>
    run(async () => {
      await navigator.clipboard.writeText(location.href);
      message("Listing link copied.");
    }),
  );
  document.querySelector("#copy-npub")?.addEventListener("click", () =>
    run(async () => {
      await navigator.clipboard.writeText(npub(listing.pubkey));
      message("Public key copied.");
    }),
  );
  translate(app);
  if (!existingMap && listing.latitude !== null && listing.longitude !== null)
    run(async () => {
      await createMap();
      map?.jumpTo({
        center: [listing.longitude!, listing.latitude!],
        zoom: 12,
      });
      if (map && maplibregl)
        new maplibregl.Marker({ color: "#163e32" })
          .setLngLat([listing.longitude!, listing.latitude!])
          .addTo(map);
    });
}

async function showProfile() {
  if (!app) return;
  const decoded = nip19.decode(params.get("pubkey") ?? "");
  if (decoded.type !== "npub")
    throw new Error("Provide a valid npub to view a profile.");
  const author = decoded.data;
  merge(
    await query(relays, {
      authors: [author],
      kinds: [0, 30402, 5],
      limit: 200,
    }),
  );
  const event = events
    .filter((e) => e.pubkey === author && e.kind === 0)
    .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))[0];
  const profile = profileData(event);
  const image = safeUrl(String(profile.picture ?? ""));
  app.innerHTML = `<section class="panel profile-header">${image ? `<img class="profile-avatar" src="${escape(image)}" alt="" referrerpolicy="no-referrer">` : ""}<div><p class="eyebrow">Public Nostr profile</p><h1>${escape(profile.display_name ?? profile.name ?? "Property publisher")}</h1><p class="identity-key">${npub(author)}</p><p class="description-text">${escape(profile.about ?? "")}</p></div></section><h2>Active listings loaded</h2><div class="listing-grid">${
    listings()
      .filter((listing) => listing.pubkey === author)
      .map(card)
      .join("") ||
    '<p class="empty-state">No active real estate listings found on relay.vastgoed.net.</p>'
  }</div>`;
}

async function boot() {
  initI18n();
  initCurrency();
  initBoostFiat();
  initNavigation();
  if (
    (page === "home" || page === "search") &&
    location.hash === "#newsletter"
  ) {
    const destination = new URL("/guides/", location.href);
    if (getLanguage() !== "en" || params.has("lang"))
      destination.searchParams.set("lang", getLanguage());
    destination.hash = "newsletter";
    location.replace(destination);
    return;
  }
  document
    .querySelectorAll<HTMLFormElement>("[data-preview-newsletter]")
    .forEach((form) =>
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const feedback = form.querySelector<HTMLElement>(
          ".newsletter-feedback",
        );
        if (feedback)
          feedback.textContent =
            "Email signup requires the live Vastgoed site. No subscription was created in this local preview.";
      }),
    );
  app?.addEventListener(
    "error",
    (event) => {
      const image = event.target;
      if (
        image instanceof HTMLImageElement &&
        image.matches(".client-avatar")
      ) {
        const fallback = document.createElement("span");
        fallback.className = "client-avatar";
        fallback.setAttribute("aria-hidden", "true");
        const name =
          image
            .closest(".client-account")
            ?.querySelector(".client-account-name")?.textContent ?? "N";
        fallback.textContent =
          Array.from(name.trim()).slice(0, 1).join("").toUpperCase() || "N";
        image.replaceWith(fallback);
        return;
      }
      if (
        !(image instanceof HTMLImageElement) ||
        !image.closest(".property-image")
      )
        return;
      const placeholder = document.createElement("span");
      placeholder.className = "image-placeholder";
      placeholder.textContent = "Photograph unavailable";
      image.replaceWith(placeholder);
    },
    true,
  );
  document.querySelectorAll("[data-connect]").forEach((button) =>
    button.addEventListener("click", () => {
      if (pubkey) {
        if (page === "dashboard") setDashboardView("listings");
        else location.assign(route("dashboard"));
        return;
      }
      void connect().catch((error) => {
        let feedback = document.querySelector<HTMLElement>("#auth-feedback");
        if (!feedback) {
          feedback = document.createElement("p");
          feedback.id = "auth-feedback";
          feedback.setAttribute("role", "alert");
          (document.querySelector(".site-header") ?? document.body).append(
            feedback,
          );
        }
        feedback.textContent =
          error instanceof Error ? error.message : "Could not sign in.";
      });
    }),
  );
  try {
    const key = sessionStorage.getItem("vastgoed-pubkey") ?? "";
    if (/^[a-f0-9]{64}$/i.test(key)) {
      pubkey = key.toLowerCase();
      publishingIdentity.adopt(
        sessionStorage.getItem("vastgoed-auth-mode") === "extension"
          ? "extension"
          : "publiclookup",
      );
    }
  } catch {
    /* Connecting remains available when session storage is disabled. */
  }
  updateIdentity();
  if (page !== "dashboard" && location.hash === "#signin") {
    openSignIn();
    return;
  }
  if (!app) return;
  void startBoosts();
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    const boostSection = document.querySelector<HTMLElement>("#home-boosts");
    if (boostSection) {
      boostSection.querySelector("[data-home-boosts-grid]")!.replaceChildren();
      homeBoosts = mountHomeBoosts(boostSection);
      renderResults();
    }
    void startBoosts();
  });
  events = [];
  if (page === "home" || page === "search") {
    searchCache = readLocal<Event[]>("events", []).then((cached) => {
      // Late cache entries must not evict fresh network results from the bounded store.
      const fresh = events;
      const freshIds = new Set(fresh.map((event) => event.id));
      events = [];
      merge(cached);
      events = events.filter((event) => !freshIds.has(event.id));
      merge(fresh);
      renderResults();
    });
    initSearch();
    return;
  }
  merge(await readLocal<Event[]>("events", []));
  if (pubkey && page === "dashboard") {
    const key = pubkey;
    const saved = await readLocal<{ relays: string[]; blossom: string } | null>(
      `settings:${key}`,
      null,
    );
    if (key === pubkey && saved) {
      try {
        relays = relayUrls(saved.relays.join(","));
      } catch {
        relays = DEFAULT_RELAYS;
      }
      blossom = safeUrl(saved.blossom) ?? DEFAULT_BLOSSOM;
    }
  }
  updateIdentity();
  if (page === "dashboard") {
    if (pubkey) await loadDashboard();
    else renderDashboard();
    if (location.hash === "#signin") openSignIn();
    window.addEventListener("hashchange", () => {
      if (location.hash === "#signin") openSignIn();
    });
  } else if (page === "contact") renderContact(app);
  else if (page === "about") renderAbout(app);
  else if (page === "presskit") renderPresskit(app);
  else if (page === "guides") renderGuides(app);
  else if (page === "blog") renderBlog(app);
  else if (page === "advertising") renderAdvertising(app);
  else if (page === "listing") {
    try {
      await showListing();
    } finally {
      app.querySelector(".listing-loading")?.remove();
    }
  } else if (page === "profile") await showProfile();
}

function refreshPrices() {
  if (
    (page === "home" || page === "search") &&
    document.querySelector("#search-form")
  )
    renderResults();
  else if (page === "listing" && detailContext) renderCurrentDetail();
  else if (page === "dashboard") {
    showDashboardView();
    document
      .querySelector("#listing-form")
      ?.dispatchEvent(new window.Event("change"));
    updateComposerControls();
  }
  document
    .querySelectorAll<HTMLElement>("[data-price-address]")
    .forEach((node) => {
      const listing = priceListings.get(node.dataset.priceAddress!);
      if (listing) node.innerHTML = renderPrice(listing);
    });
  if (previewDialog) renderLocalPreview();
}
window.addEventListener("vastgoed:languagechange", refreshPrices);
window.addEventListener("vastgoed:currencychange", refreshPrices);

window.addEventListener("popstate", () => {
  const form = document.querySelector<HTMLFormElement>("#search-form");
  if ((page !== "search" && page !== "home") || !form) return;
  const query = new URLSearchParams(location.search);
  resultsPage = readResultsPage(query);
  bounds = undefined;
  for (const element of form.elements) {
    if (
      element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement
    )
      if (element instanceof HTMLInputElement && element.type === "radio")
        element.checked = element.value === (query.get(element.name) ?? "sale");
      else if (
        element.name === "country" &&
        element instanceof HTMLSelectElement
      ) {
        const code = normalizeCountry(query.get("country") ?? "");
        populateCountrySelect(element, getLanguage(), t("All countries"), code);
        if (query.has("country") && query.get("country") !== code) {
          query.set("country", code);
          history.replaceState(
            null,
            "",
            `${location.pathname}?${query}${location.hash}`,
          );
        }
      } else {
        const value = query.get(element.name) ?? "";
        if (
          element instanceof HTMLSelectElement &&
          value &&
          ![...element.options].some((option) => option.value === value)
        )
          element.add(new Option(value, value));
        element.value = value;
      }
  }
  document.querySelector<HTMLSelectElement>("#sort-order")!.value =
    query.get("sort") === "oldest" ? "oldest" : "newest";
  const language = query.get("lang");
  if (
    language === "en" ||
    language === "nl" ||
    language === "fr" ||
    language === "de"
  )
    setLanguage(language);
  renderResults();
});

run(boot);
window.addEventListener("pagehide", () => {
  homeBoosts?.dispose();
  homeBoosts = undefined;
  ++identityGeneration;
  const authDialog = document.querySelector<HTMLDialogElement>("#auth-dialog");
  if (authDialog) {
    authDialog.querySelectorAll<HTMLInputElement>("input").forEach((input) => {
      input.value = "";
    });
    authDialog.close();
    authDialog.remove();
  }
  // Keep unresolved signed events retryable on back/forward-cache restoration.
  if (composerIdentityAdopted && !pendingUnresolved) {
    identityGeneration++;
    pubkey = "";
    pending = null;
    editing = null;
    composerIdentityAdopted = false;
    profileEvent = undefined;
    relayEvent = undefined;
    const name = app?.querySelector(".client-account-name");
    if (name) name.textContent = "Not connected";
    const key = app?.querySelector(".client-account-key");
    if (key) {
      key.textContent = "Extension or public npub";
      key.removeAttribute("title");
    }
    const accountButton = app?.querySelector("#switch-account");
    if (accountButton) {
      accountButton.setAttribute("data-i18n", "Connect an account");
      accountButton.textContent = t("Connect an account");
    }
    updateIdentity();
    showDashboardView();
  }
  publishingIdentity.reset();
  updateComposerControls();
});
