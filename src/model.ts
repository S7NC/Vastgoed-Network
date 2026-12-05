import { verifyEvent, type Event } from "nostr-tools";
import { convertPrice } from "./currency";
import publicationRegistry from "./publication-registry.json";

const profileFields = new Map(
  publicationRegistry.fields.map((field) => [field.key, field]),
);

export interface Listing {
  address: string;
  id: string;
  pubkey: string;
  identifier: string;
  createdAt: number;
  title: string;
  summary: string;
  description: string;
  images: string[];
  location: string;
  country: string;
  currency: string;
  price: number | null;
  frequency: string;
  transaction: string;
  category: string;
  subtype: string;
  propertyType: string;
  rawEvent: Event;
  conflicts: string[];
  bedrooms: number | null;
  bathrooms: number | null;
  area: number | null;
  latitude: number | null;
  longitude: number | null;
  status: string;
}

export interface ListingInput {
  title: string;
  summary: string;
  description: string;
  location: string;
  country: string;
  currency: string;
  price: string;
  frequency: string;
  transaction: string;
  propertyType: string;
  bedrooms: string;
  bathrooms: string;
  area: string;
  latitude: string;
  longitude: string;
  images: string[];
  status: string;
}

export interface ListingFilters {
  query?: string;
  location?: string;
  transaction?: string;
  propertyType?: string;
  currency?: string;
  minPrice?: string;
  maxPrice?: string;
  bedrooms?: string;
  country?: string;
  frequency?: string;
}

export const DISCOVERY_TAGS = ["real-estate", "realestate", "property"];
const STATUSES = ["active", "sold", "rented", "withdrawn"];
const GEOHASH_ALPHABET = "0123456789bcdefghjkmnpqrstuvwxyz";

function geohashCenter(hash: string): [number, number] | null {
  if (!/^[0123456789bcdefghjkmnpqrstuvwxyz]{1,12}$/.test(hash)) return null;
  const ranges = [
    [-180, 180],
    [-90, 90],
  ];
  let axis = 0;
  for (const character of hash) {
    const code = GEOHASH_ALPHABET.indexOf(character);
    for (let bit = 4; bit >= 0; bit--) {
      const range = ranges[axis];
      range[(code >> bit) & 1 ? 0 : 1] = (range[0] + range[1]) / 2;
      axis = 1 - axis;
    }
  }
  return [(ranges[1][0] + ranges[1][1]) / 2, (ranges[0][0] + ranges[0][1]) / 2];
}

function encodeGeohash(latitude: number, longitude: number): string {
  const values = [longitude, latitude];
  const ranges = [
    [-180, 180],
    [-90, 90],
  ];
  let hash = "",
    axis = 0,
    code = 0;
  for (let bit = 0; bit < 45; bit++) {
    const range = ranges[axis];
    const middle = (range[0] + range[1]) / 2;
    const upper = values[axis] >= middle;
    code = (code << 1) | Number(upper);
    range[upper ? 0 : 1] = middle;
    axis = 1 - axis;
    if (bit % 5 === 4) {
      hash += GEOHASH_ALPHABET[code];
      code = 0;
    }
  }
  return hash;
}

export function safeUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

// Normalize authored decimal text without rounding or touching imported wire values.
export function canonicalizeDecimal(value: string): string {
  if (!/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return value;
  const canonical = value.includes(".")
    ? value.replace(/0+$/, "").replace(/\.$/, "")
    : value;
  return canonical === "-0" ? "0" : canonical;
}

// Reject partial numbers, non-decimal notation, infinities, and blank-to-zero coercion.
function numeric(
  value: string,
  field: string,
  min = 0,
  max = Infinity,
): number | null {
  const text = value.trim();
  if (!text) return null;
  const number = Number(text);
  if (
    !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text) ||
    !Number.isFinite(number) ||
    number < min ||
    number > max
  ) {
    throw new Error(
      `${field} must be a finite number between ${min} and ${max}`,
    );
  }
  return number;
}

export function parseListing(event: Event): Listing | null {
  if (event.kind !== 30402) return null;
  const tag = (name: string) =>
    event.tags.find((entry) => entry[0] === name)?.[1] ?? "";
  const identifier = tag("d");
  const title = tag("title").trim();
  if (!identifier.trim() || !title) return null;

  const conflicts: string[] = [];
  const scalar = (name: string, namespaced = false): string => {
    const entries = event.tags.filter((entry) =>
      namespaced
        ? entry[0] === "vastgoed" && entry[1] === name
        : entry[0] === name,
    );
    const values = [
      ...new Set(
        entries.map((entry) => JSON.stringify(entry.slice(namespaced ? 2 : 1))),
      ),
    ];
    if (values.length > 1) {
      const key = namespaced ? `vastgoed:${name}` : name;
      if (!conflicts.includes(key)) conflicts.push(key);
      return "";
    }
    return entries[0]?.[namespaced ? 2 : 1] ?? "";
  };
  const fact = (name: string, legacy = "", fallback = "") => {
    const entries = event.tags.filter(
      (entry) => entry[0] === "vastgoed" && entry[1] === name,
    );
    if (!entries.length)
      return legacy && event.tags.some((entry) => entry[0] === legacy)
        ? scalar(legacy)
        : fallback;
    const value = scalar(name, true);
    if (
      entries.some((entry) => entry.length !== 3) ||
      (legacy && tag(legacy) && tag(legacy) !== value)
    ) {
      if (!conflicts.includes(`vastgoed:${name}`))
        conflicts.push(`vastgoed:${name}`);
      return "";
    }
    return value;
  };
  const legacyName = (name: string, alias: string) =>
    event.tags.some((entry) => entry[0] === name) ? name : alias;
  const factNumber = (
    name: string,
    legacy: string,
    min = 0,
    max = Infinity,
  ) => {
    const value = fact(name, legacy);
    if (
      !event.tags.some((entry) => entry[0] === "vastgoed" && entry[1] === name)
    )
      return numeric(value, name, min, max);
    try {
      if (value && !/^(?!-0$)-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/.test(value))
        throw Error();
      return numeric(value, name, min, max);
    } catch {
      conflicts.push(`vastgoed:${name}`);
      return null;
    }
  };
  for (const name of [
    "d",
    "title",
    "summary",
    "price",
    "currency",
    "frequency",
    "location",
    "status",
    "published_at",
    "vastgoed-schema",
    "vastgoed-language",
  ])
    scalar(name);
  const declarations = new Map<string, string>();
  for (const entry of event.tags) {
    const component = entry[0] === "vastgoed-component";
    if (entry[0] !== "vastgoed" && !component) continue;
    const field = profileFields.get(entry[component ? 2 : 1]);
    if (!field) continue;
    const key = component
      ? `vastgoed-component:${entry[1]}:${field.key}`
      : `vastgoed:${field.key}`;
    const value = JSON.stringify(entry.slice(component ? 3 : 2));
    if (
      entry.length !== (component ? 4 : 3) ||
      (!field.repeat &&
        declarations.has(key) &&
        declarations.get(key) !== value)
    ) {
      if (!conflicts.includes(key)) conflicts.push(key);
    }
    if (!field.repeat) declarations.set(key, value);
  }
  const priceTag = conflicts.includes("price")
    ? undefined
    : event.tags.find((entry) => entry[0] === "price");
  for (const [name, value] of [
    ["currency", priceTag?.[2]],
    ["frequency", priceTag?.[3]],
  ] as const) {
    if (value && tag(name) && tag(name) !== value && !conflicts.includes(name))
      conflicts.push(name);
  }
  try {
    let latitude = factNumber(
      "latitude",
      legacyName("latitude", "lat"),
      -90,
      90,
    );
    let longitude = factNumber(
      "longitude",
      legacyName("longitude", "lon"),
      -180,
      180,
    );
    if ((latitude === null) !== (longitude === null)) {
      if (
        !event.tags.some(
          (entry) =>
            entry[0] === "vastgoed" &&
            ["latitude", "longitude"].includes(entry[1]),
        )
      )
        return null;
      conflicts.push("vastgoed:coordinates");
      latitude = longitude = null;
    }
    if (
      latitude === null &&
      longitude === null &&
      !conflicts.some((key) =>
        [
          "vastgoed:latitude",
          "vastgoed:longitude",
          "vastgoed:coordinates",
        ].includes(key),
      )
    ) {
      const center = geohashCenter(tag("g"));
      if (center) [latitude, longitude] = center;
    }
    return {
      address: `30402:${event.pubkey}:${identifier}`,
      id: event.id,
      pubkey: event.pubkey,
      identifier,
      createdAt: event.created_at,
      rawEvent: event,
      conflicts,
      title: scalar("title").trim(),
      summary: scalar("summary").trim(),
      description: event.content,
      images: event.tags
        .filter((entry) => entry[0] === "image")
        .map((entry) => safeUrl(entry[1] ?? ""))
        .filter((url): url is string => url !== null),
      location: scalar("location").trim(),
      country: fact("country", "country").trim().toUpperCase(),
      currency: conflicts.includes("currency")
        ? ""
        : (priceTag?.[2] ?? tag("currency")).trim().toUpperCase(),
      price: numeric(priceTag?.[1] ?? "", "price"),
      frequency: conflicts.includes("frequency")
        ? ""
        : (priceTag?.[3] ?? tag("frequency")).trim(),
      transaction: fact(
        "transaction",
        "transaction",
        ({ sell: "sale", rent_out: "rent" } as Record<string, string>)[
          scalar("type")
        ] ?? "",
      ),
      category: fact("category"),
      subtype: fact("subtype", "property_type", scalar("property")),
      propertyType:
        fact("subtype", "property_type", scalar("property")) ||
        fact("category"),
      bedrooms: factNumber("bedrooms", "bedrooms"),
      bathrooms: factNumber("bathrooms", "bathrooms"),
      area: factNumber("living_area", legacyName("area", "area_m2")),
      latitude,
      longitude,
      // Missing status is active for NIP-99 listings; unknown statuses stay inactive.
      status: conflicts.includes("status")
        ? "unknown"
        : tag("status").trim().toLowerCase() || "active",
    };
  } catch {
    return null;
  }
}

export function latestListings(events: Event[]): Listing[] {
  const latest = new Map<string, Event>();
  for (const event of events) {
    if (event.kind !== 30402) continue;
    try {
      // Do not trust a cached verification symbol copied from a mutated event.
      const { id, pubkey, created_at, kind, tags, content, sig } = event;
      if (!verifyEvent({ id, pubkey, created_at, kind, tags, content, sig }))
        continue;
    } catch {
      continue;
    }
    const identifier = event.tags.find((tag) => tag[0] === "d")?.[1] ?? "";
    const address = `30402:${event.pubkey}:${identifier}`;
    const previous = latest.get(address);
    if (
      !previous ||
      event.created_at > previous.created_at ||
      (event.created_at === previous.created_at && event.id < previous.id)
    ) {
      latest.set(address, event);
    }
  }
  return [...latest.values()]
    .map(parseListing)
    .filter(
      (listing): listing is Listing =>
        listing !== null && listing.status === "active",
    )
    .sort(
      (a, b) =>
        b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
}

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

export function filterListings(
  listings: Listing[],
  filters: ListingFilters,
): Listing[] {
  const propertyType = filters.propertyType?.trim().toLowerCase() ?? "";
  const currency = filters.currency?.trim().toUpperCase() ?? "";
  const hasRange = !!(filters.minPrice?.trim() || filters.maxPrice?.trim());
  if (hasRange && !currency) return [];
  const frequency =
    filters.frequency ||
    (hasRange && filters.transaction === "sale" ? "once" : "");
  if (hasRange && !frequency) return [];
  let min: number | null;
  let max: number | null;
  let bedrooms: number | null;
  try {
    min = numeric(filters.minPrice ?? "", "minPrice");
    max = numeric(filters.maxPrice ?? "", "maxPrice");
    bedrooms = numeric(filters.bedrooms ?? "", "bedrooms");
  } catch {
    return [];
  }
  if (min !== null && max !== null && min > max) return [];
  const words = normalize(filters.query ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const locationWords = normalize(filters.location ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return listings.filter((listing) => {
    const text = normalize(
      [
        listing.title,
        listing.summary,
        listing.description,
        listing.location,
        listing.country,
        listing.category,
        listing.propertyType,
      ].join(" "),
    );
    const locationText = normalize(`${listing.location} ${listing.country}`);
    return (
      words.every((word) => text.includes(word)) &&
      locationWords.every((word) => locationText.includes(word)) &&
      (!filters.transaction?.trim() ||
        listing.transaction === filters.transaction.trim().toLowerCase()) &&
      (!propertyType ||
        listing.category === propertyType ||
        (propertyType === "residential"
          ? [
              "residential",
              "house",
              "apartment",
              "villa",
              "studio",
              "townhouse",
            ].includes(listing.propertyType)
          : listing.propertyType === propertyType)) &&
      (!currency || listing.currency === currency) &&
      (!frequency ||
        (frequency === "once"
          ? !listing.frequency
          : listing.frequency === frequency)) &&
      (!filters.country?.trim() ||
        listing.country === filters.country.trim().toUpperCase()) &&
      (!hasRange ||
        (listing.price !== null &&
          (min === null || listing.price >= min) &&
          (max === null || listing.price <= max))) &&
      (bedrooms === null ||
        (listing.bedrooms !== null && listing.bedrooms >= bedrooms))
    );
  });
}

export function formatPriceParts(
  listing: Listing,
  locale = "en",
): { amount: string; original: string | null } {
  if (listing.price === null) return { amount: "On request", original: null };
  let price: string;
  try {
    const fractionalFiat =
      !Number.isInteger(listing.price) &&
      !["BTC", "ETH"].includes(listing.currency.toUpperCase());
    const minimumFractionDigits = fractionalFiat
      ? new Intl.NumberFormat(locale, {
          style: "currency",
          currency: listing.currency,
        }).resolvedOptions().minimumFractionDigits
      : 0;
    price = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: listing.currency,
      minimumFractionDigits,
      maximumFractionDigits: listing.currency.toUpperCase() === "ETH" ? 18 : 8,
    }).format(listing.price);
  } catch {
    price =
      `${listing.price.toLocaleString(locale)} ${listing.currency}`.trim();
  }
  const original = listing.frequency
    ? `${price} / ${listing.frequency}`
    : price;
  const converted = convertPrice(listing.price, listing.currency);
  if (!converted) return { amount: original, original: null };
  const estimate = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: converted.currency,
    minimumFractionDigits: converted.currency === "BTC" ? 8 : 0,
    maximumFractionDigits: converted.currency === "BTC" ? 8 : 2,
  }).format(converted.value);
  return {
    amount: `${estimate}${listing.frequency ? ` / ${listing.frequency}` : ""}`,
    original,
  };
}

export function formatPrice(listing: Listing, locale = "en"): string {
  const { amount, original } = formatPriceParts(listing, locale);
  return original
    ? `${amount} (estimate; original asking price: ${original})`
    : amount;
}

export function buildListingTags(
  input: ListingInput,
  identifier: string,
  publishedAt: number,
  editedFields?: ReadonlySet<keyof ListingInput>,
): string[][] {
  // Historical edit candidates are merged by the profile encoder. Unchanged
  // imported facts are not subject to the legacy new-authoring requirements.
  const changed = (field: keyof ListingInput) =>
    !editedFields || editedFields.has(field);
  for (const field of [
    "title",
    "description",
    "location",
    "currency",
  ] as const) {
    if (changed(field) && !input[field].trim())
      throw new Error(`${field} is required`);
  }
  if (!identifier.trim()) throw new Error("identifier is required");
  if (!Number.isSafeInteger(publishedAt) || publishedAt < 0) {
    throw new Error("publishedAt must be a non-negative integer");
  }
  const currency = input.currency.trim().toUpperCase();
  const priceChanged = ["price", "currency", "frequency"].some((field) =>
    changed(field as keyof ListingInput),
  );
  if (priceChanged && !/^[A-Z]{3}$/.test(currency))
    throw new Error("currency must be a three-letter code");
  const country = input.country.trim().toUpperCase();
  if (changed("country") && country && !/^[A-Z]{2}$/.test(country))
    throw new Error("country must be a two-letter ISO code");
  const transaction = input.transaction.trim().toLowerCase();
  if (
    changed("transaction") &&
    !(editedFields && !transaction) &&
    !["sale", "rent"].includes(transaction)
  )
    throw new Error("transaction must be sale or rent");
  const status = input.status.trim().toLowerCase();
  if (changed("status") && !STATUSES.includes(status))
    throw new Error("status must be active, sold, rented, or withdrawn");
  const coordinatesChanged = changed("latitude") || changed("longitude");
  const latitude = coordinatesChanged
    ? numeric(input.latitude, "latitude", -90, 90)
    : null;
  const longitude = coordinatesChanged
    ? numeric(input.longitude, "longitude", -180, 180)
    : null;
  if ((latitude === null) !== (longitude === null))
    throw new Error("latitude and longitude must both be provided");
  const price = priceChanged ? numeric(input.price, "price") : null;
  const tags: string[][] = [
    ["d", identifier],
    ["title", input.title.trim()],
    ["summary", input.summary.trim()],
    ["published_at", String(publishedAt)],
    ["t", "real-estate"],
    ["vastgoed_schema", "1"],
    ["location", input.location.trim()],
    ["country", country],
    ["currency", currency],
    ...(transaction ? [["transaction", transaction]] : []),
    ["property_type", input.propertyType.trim().toLowerCase()],
    ["status", status],
  ];
  if (price !== null)
    tags.push([
      "price",
      canonicalizeDecimal(input.price.trim()),
      currency,
      input.frequency.trim(),
    ]);
  else if (input.frequency.trim())
    tags.push(["frequency", input.frequency.trim()]);
  for (const field of ["bedrooms", "bathrooms", "area"] as const) {
    if (!changed(field)) continue;
    const value = numeric(input[field], field);
    if (value !== null)
      tags.push(
        field === "area"
          ? [field, canonicalizeDecimal(input[field].trim()), "m2"]
          : [field, canonicalizeDecimal(input[field].trim())],
      );
  }
  if (latitude !== null && longitude !== null) {
    tags.push(
      ["latitude", canonicalizeDecimal(input.latitude.trim())],
      ["longitude", canonicalizeDecimal(input.longitude.trim())],
    );
    tags.push(["g", encodeGeohash(latitude, longitude)]);
  }
  for (const image of input.images) {
    const url = changed("images") ? safeUrl(image) : image;
    if (!url) throw new Error("images must use safe HTTPS URLs");
    tags.push(["image", url]);
  }
  return tags;
}
