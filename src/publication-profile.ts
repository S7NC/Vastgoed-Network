import type { Event } from "nostr-tools";
import pinned from "./publication-registry.json";
import { getLanguage, t } from "./i18n";
import {
  applicablePublicationFields,
  controlName,
  PUBLICATION_FIELDS,
  valueOf,
  type PublicationField,
} from "./publication-fields";
export {
  applicablePublicationFields,
  PUBLICATION_FIELDS,
  type Condition,
  type PublicationField,
} from "./publication-fields";
import {
  humanizePublicationValue,
  presentedPublicationFields,
  recommendedPublicationFields,
  subtypeChoices,
  validatePublicationContext,
} from "./publication-presentation";
import {
  buildListingTags,
  canonicalizeDecimal,
  safeUrl,
  type ListingInput,
} from "./model";

export const PUBLICATION_VERSION = "0.2.0-draft";
export const PUBLICATION_REGISTRY = pinned;
export const CATEGORIES = [
  "land",
  "residential",
  "commercial",
  "industrial",
] as const;
export const PUBLICATION_PRESETS = CATEGORIES.flatMap((category) =>
  (["sale", "rent"] as const).map((transaction) => ({
    id: `${category}-${transaction}`,
    category,
    transaction,
  })),
);
// Explicit precision policy for supplemental rates; unknown assets require review.
const rateMinorUnits: Record<string, number> = {
  EUR: 2,
  USD: 2,
  GBP: 2,
  CHF: 2,
  CAD: 2,
  AUD: 2,
  JPY: 0,
  BTC: 8,
  ETH: 18,
};
type Values = Record<string, string>;
export const isLegacyPublication = (event: Event | null) =>
  !!event &&
  !event.tags.some((tag) => tag[0] === "vastgoed-schema") &&
  (event.tags.some((tag) => tag[0] === "vastgoed_schema") ||
    !event.tags.some((tag) => tag[0] === "vastgoed"));

const decimalPattern = /^(?!-0$)-?(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/;
export function comparePublicationDecimals(a: string, b: string): number {
  const scale = Math.max(
    a.split(".")[1]?.length ?? 0,
    b.split(".")[1]?.length ?? 0,
  );
  const integer = (text: string) => {
    const [whole, fraction = ""] = text.split(".");
    return BigInt(`${whole}${fraction.padEnd(scale, "0")}`);
  };
  const left = integer(a),
    right = integer(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

function validateValue(field: PublicationField, value: string) {
  if (!value.trim()) throw new Error(`${field.key} must not be blank`);
  if (field.type === "decimal" || field.type === "integer") {
    if (
      value.length > 100 ||
      !decimalPattern.test(value) ||
      (field.type === "integer" && !/^(?:0|-?[1-9]\d*)$/.test(value))
    )
      throw new Error(
        `${field.key} requires canonical exact ${field.type} text`,
      );
    if (
      comparePublicationDecimals(value, field.minimum ?? "0") < 0 ||
      (field.maximum !== undefined &&
        comparePublicationDecimals(value, field.maximum) > 0)
    )
      throw new Error(`${field.key} is outside its registered range`);
  }
  if (field.type === "boolean" && !["true", "false"].includes(value))
    throw new Error(`${field.key} must be explicitly true or false`);
  if (field.options && !field.options.includes(value))
    throw new Error(`${field.key} has an unsupported value`);
  if (field.type === "url" && (!safeUrl(value) || value !== value.trim()))
    throw new Error(
      `${field.key} requires an absolute HTTPS URL without credentials`,
    );
  if (field.type === "date") {
    if (
      !/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value
    )
      throw new Error(`${field.key} requires a real Gregorian date`);
  }
}

export function publicationFormValues(event: Event | null): Values {
  const tag = (name: string) =>
    event?.tags.find((t) => t[0] === name)?.[1] ?? "";
  const price = event?.tags.find((t) => t[0] === "price");
  const values: Values = {
    title: tag("title"),
    summary: tag("summary"),
    description: event?.content ?? "",
    location: tag("location"),
    price: price?.[1] ?? "",
    currency: price?.[2] ?? (tag("currency") || (event ? "" : "EUR")),
    frequency: price?.[3] ?? tag("frequency"),
    status: tag("status") || "active",
    publicationLanguage: tag("vastgoed-language"),
    images:
      event?.tags
        .filter((t) => t[0] === "image")
        .map((t) => t[1])
        .join("\n") ?? "",
  };
  for (const field of PUBLICATION_FIELDS) {
    const facts =
      event?.tags.filter((t) => t[0] === "vastgoed" && t[1] === field.key) ??
      [];
    const legacy =
      (
        { subtype: "property_type", living_area: "area" } as Record<
          string,
          string
        >
      )[field.key] ?? field.key;
    values[controlName(field.key)] = facts.length
      ? field.repeat
        ? facts.map((t) => t[2]).join("\n")
        : (facts[0][2] ?? "")
      : [
            "country",
            "transaction",
            "subtype",
            "living_area",
            "bedrooms",
            "bathrooms",
            "latitude",
            "longitude",
          ].includes(field.key)
        ? tag(legacy)
        : "";
  }
  return values;
}

function assertUnambiguous(tags: string[][]) {
  const groups = new Map<string, string[]>();
  for (const tag of tags) {
    const component = tag[0] === "vastgoed-component";
    const field =
      tag[0] === "vastgoed" || component
        ? PUBLICATION_FIELDS.find((f) => f.key === tag[component ? 2 : 1])
        : undefined;
    if (
      !field &&
      ![
        "d",
        "title",
        "summary",
        "location",
        "price",
        "currency",
        "frequency",
        "status",
        "country",
        "transaction",
        "property_type",
        "bedrooms",
        "bathrooms",
        "area",
        "latitude",
        "longitude",
        "published_at",
        "vastgoed-schema",
        "vastgoed-language",
      ].includes(tag[0])
    )
      continue;
    if (
      (field && tag.length !== (component ? 4 : 3)) ||
      (["vastgoed-schema", "vastgoed-language"].includes(tag[0]) &&
        tag.length !== 2)
    )
      throw new Error(
        `Malformed ${field?.key ?? tag[0]} tag requires explicit resolution`,
      );
    if (field?.repeat) continue;
    const key = field
      ? component
        ? `vastgoed-component:${tag[1]}:${field.key}`
        : `vastgoed:${field.key}`
      : tag[0];
    const value = JSON.stringify(tag.slice(component ? 3 : field ? 2 : 1));
    const previous = groups.get(key) ?? [];
    if (previous.some((item) => item !== value))
      throw new Error(
        `Conflicting ${key} declarations require explicit resolution before republishing`,
      );
    groups.set(key, [...previous, value]);
  }
  const price = tags.find((tag) => tag[0] === "price");
  for (const [key, value] of [
    ["currency", price?.[2]],
    ["frequency", price?.[3]],
  ]) {
    const legacy = tags.find((tag) => tag[0] === key)?.[1];
    if (legacy && value && legacy !== value)
      throw new Error(
        `Conflicting standard price and legacy ${key} requires explicit resolution`,
      );
  }
  for (const [key, legacy] of Object.entries({
    country: "country",
    transaction: "transaction",
    subtype: "property_type",
    bedrooms: "bedrooms",
    bathrooms: "bathrooms",
    living_area: "area",
    latitude: "latitude",
    longitude: "longitude",
  })) {
    const root = tags.find((t) => t[0] === legacy)?.[1];
    const fact = tags.find((t) => t[0] === "vastgoed" && t[1] === key)?.[2];
    if (root && fact && root !== fact)
      throw new Error(
        `Conflicting legacy and namespaced ${key} requires explicit resolution`,
      );
  }
  const translations = new Map<string, string>();
  for (const tag of tags.filter((t) => t[0] === "vastgoed-i18n")) {
    let language: string;
    try {
      language = Intl.getCanonicalLocales(tag[1])[0].toLowerCase();
    } catch {
      throw new Error(
        "Malformed translation language requires explicit resolution",
      );
    }
    if (tag.length !== 5)
      throw new Error("Malformed translation requires explicit resolution");
    const text = JSON.stringify(tag.slice(2));
    if (translations.has(language) && translations.get(language) !== text)
      throw new Error(
        `Conflicting translation for ${language} requires explicit resolution`,
      );
    translations.set(language, text);
  }
}

/** New authoring is separate from the shipped legacy encoder; edits are field-level patches. */
export function buildPublicationTags(
  input: ListingInput,
  identifier: string,
  publishedAt: number,
  original: Event | null = null,
): string[][] {
  const supplied = input;
  input = { ...input };
  const values = input as unknown as Values;
  const suppliedValues = supplied as unknown as Values;
  const baseline = publicationFormValues(original);
  const baselineImages = baseline.images
    .split("\n")
    .map((value) => value.trim())
    .filter(Boolean)
    .join("\n");
  const legacy = isLegacyPublication(original);
  const changed = (key: string) =>
    !original ||
    (key === "images"
      ? supplied.images.join("\n")
      : String(suppliedValues[key] ?? "")) !==
      (key === "images" ? baselineImages : (baseline[key] ?? ""));
  if (!legacy) {
    for (const field of PUBLICATION_FIELDS) {
      const name = controlName(field.key);
      if (field.type === "decimal" && changed(name) && values[name])
        values[name] = field.repeat
          ? values[name].split("\n").map(canonicalizeDecimal).join("\n")
          : canonicalizeDecimal(values[name]);
    }
    if (changed("price")) input.price = canonicalizeDecimal(input.price);
  }
  const facts = applicablePublicationFields(values);
  const generated: string[][] = [];
  if (original) assertUnambiguous(original.tags);
  if (
    !identifier.trim() ||
    !Number.isSafeInteger(publishedAt) ||
    publishedAt < 0
  )
    throw new Error(
      "A stable identifier and valid original publication time are required",
    );
  if (!legacy) {
    const version = original?.tags.find((t) => t[0] === "vastgoed-schema")?.[1];
    if (
      !original ||
      version === PUBLICATION_VERSION ||
      PUBLICATION_FIELDS.some(
        (f) => f.requiredByProfile && changed(controlName(f.key)),
      )
    ) {
      for (const field of PUBLICATION_FIELDS.filter(
        (f) => f.requiredByProfile,
      )) {
        if (!valueOf(values, field.key))
          throw new Error(`${field.key} requires an explicit answer`);
      }
    }
    if (
      version &&
      version !== PUBLICATION_VERSION &&
      PUBLICATION_FIELDS.some((f) => changed(controlName(f.key)))
    )
      throw new Error(
        "This profile version is unsupported. Profile facts cannot be changed without a reviewed migration.",
      );
    if (!original || changed("country") || changed("jurisdiction")) {
      if (
        !["BE-VLG", "BE-BRU", "BE-WAL", "NL"].includes(values.jurisdiction) ||
        values.country !== (values.jurisdiction === "NL" ? "NL" : "BE")
      )
        throw new Error(
          "Country and supported jurisdiction must agree; other countries are unavailable for this profile",
        );
    }
    if (
      (!original || changed("offered_scope")) &&
      ["project", "portfolio"].includes(values.offered_scope)
    )
      throw new Error(
        "Project/portfolio authoring is unavailable: scoped components require a dedicated editor",
      );
    for (const field of facts) {
      const value = valueOf(values, field.key);
      if (!value || (original && !changed(controlName(field.key)))) continue;
      const entries = field.repeat ? value.split("\n") : [value];
      if (new Set(entries).size !== entries.length)
        throw new Error(`${field.key} must contain distinct values`);
      for (const entry of entries) {
        validateValue(field, entry);
        generated.push(["vastgoed", field.key, entry]);
      }
    }
    if (
      (!original || changed("temperature_min") || changed("temperature_max")) &&
      values.temperature_min &&
      values.temperature_max &&
      comparePublicationDecimals(
        values.temperature_min,
        values.temperature_max,
      ) > 0
    )
      throw new Error("temperature_min must not exceed temperature_max");
    if (!original || changed("publicationLanguage")) {
      try {
        if (
          !values.publicationLanguage ||
          !Intl.getCanonicalLocales(values.publicationLanguage).length
        )
          throw Error();
      } catch {
        throw new Error(
          "A valid default BCP 47 publication language is required",
        );
      }
      generated.push(["vastgoed-language", values.publicationLanguage]);
    }
    if (!original) generated.unshift(["vastgoed-schema", PUBLICATION_VERSION]);
  }
  if (
    ((!original || changed("title")) && !input.title.trim()) ||
    ((!original || changed("description")) && !input.description.trim())
  )
    throw new Error("Title and description are required");
  if (
    !legacy &&
    (!original ||
      changed("price") ||
      changed("currency") ||
      changed("frequency") ||
      changed("transaction") ||
      changed("price_basis") ||
      changed("price_mode"))
  ) {
    if (input.price) {
      validateValue(
        {
          key: "price",
          label: "Price",
          group: "Price",
          type: "decimal",
          requiredByProfile: false,
        },
        input.price,
      );
      if (!/^[A-Z]{3}$/.test(input.currency))
        throw new Error("Currency must be an uppercase three-letter code");
      if (values.price_basis !== "total")
        throw new Error("A supplied price requires price_basis=total");
      if (values.price_mode === "on-request")
        throw new Error("On-request mode must omit price and price basis");
      if (
        input.transaction === "rent" &&
        !["hour", "day", "week", "month", "year"].includes(input.frequency)
      )
        throw new Error("Rent requires an explicit recurrence");
      if (input.transaction === "sale" && input.frequency)
        throw new Error("Review rental recurrence before switching to sale");
    } else if (values.price_mode !== "on-request")
      throw new Error("Supply a total price, or explicitly select on-request");
    else if (values.price_basis || values.rate_amount || values.rate_area)
      throw new Error("On-request mode must omit price basis and rates");
  }
  if (
    !legacy &&
    (values.rate_amount || values.rate_area) &&
    (!original ||
      ["rate_amount", "rate_area", "price", "currency"].some(changed))
  ) {
    if (!values.rate_amount || !values.rate_area || !input.price)
      throw new Error(
        "Area rates require both rate_amount and rate_area and a total price",
      );
    for (const key of ["rate_amount", "rate_area"])
      validateValue(
        PUBLICATION_FIELDS.find((field) => field.key === key)!,
        values[key],
      );
    if (comparePublicationDecimals(values.rate_area, "0") <= 0)
      throw new Error("rate_area must be positive");
    const minorUnits = rateMinorUnits[input.currency];
    if (minorUnits === undefined)
      throw new Error(
        "This currency has no supported rate precision policy; review it or omit structured rates",
      );
    const parts = [values.rate_amount, values.rate_area].map((value) => {
      const [whole, fraction = ""] = value.split(".");
      return { integer: BigInt(whole + fraction), scale: fraction.length };
    });
    const product = parts[0].integer * parts[1].integer;
    const scale = parts[0].scale + parts[1].scale;
    const divisor = 10n ** BigInt(Math.max(0, scale - minorUnits));
    const rounded =
      scale <= minorUnits
        ? product * 10n ** BigInt(minorUnits - scale)
        : (product + divisor / 2n) / divisor;
    const digits = rounded.toString().padStart(minorUnits + 1, "0");
    const total = minorUnits
      ? `${digits.slice(0, -minorUnits)}.${digits.slice(-minorUnits)}`
      : digits;
    if (comparePublicationDecimals(total, input.price) !== 0)
      throw new Error(
        "Area rate times priced area must equal the total after currency round-half-up",
      );
  }
  if (
    !legacy &&
    (!original ||
      changed("latitude") ||
      changed("longitude") ||
      changed("location_precision"))
  ) {
    if (!!values.latitude !== !!values.longitude)
      throw new Error("Latitude and longitude must both be provided");
    if (values.latitude && !values.location_precision)
      throw new Error("Public coordinates require explicit location_precision");
  }
  if (
    !legacy &&
    (!original ||
      [
        "charges_frequency",
        "service_charges",
        "association_fees",
        "common_charges",
        "private_charges",
      ].some(changed))
  ) {
    if (
      [
        "service_charges",
        "association_fees",
        "common_charges",
        "private_charges",
      ].some((key) => values[key]) &&
      !values.charges_frequency
    )
      throw new Error("Recurring charges require charges_frequency");
  }
  if (
    !legacy &&
    !input.price &&
    [
      "deposit",
      "service_charges",
      "association_fees",
      "common_charges",
      "private_charges",
      "annual_rental_income",
      "reference_rent",
      "previous_rent",
      "maximum_base_rent",
      "leasehold_payment",
      "association_reserve",
      "association_extra_contribution",
    ].some(
      (key) => values[key] && (!original || changed(key) || changed("price")),
    )
  )
    throw new Error(
      "Currency-valued facts require a standard currency-bearing price",
    );
  if (
    !legacy &&
    values.full_address_public === "true" &&
    (!original ||
      [
        "full_address_public",
        "street",
        "house_number",
        "postal_code",
        "municipality",
        "unit",
        "location",
      ].some(changed))
  ) {
    const parts = ["street", "house_number", "postal_code", "municipality"];
    if (
      parts.some((key) => !values[key]) ||
      [...parts, ...(values.unit ? ["unit"] : [])].some(
        (key) => !input.location.includes(values[key]),
      )
    )
      throw new Error(
        "full_address_public requires complete address facts and their actual rendering in the public location",
      );
  }
  const standard: string[][] = legacy
    ? buildListingTags(
        input,
        identifier,
        publishedAt,
        new Set((Object.keys(input) as (keyof ListingInput)[]).filter(changed)),
      )
    : [
        ["d", identifier],
        ["title", input.title.trim()],
        ["summary", input.summary.trim()],
        ["published_at", String(publishedAt)],
        ["t", "real-estate"],
        ["location", input.location.trim()],
        ["status", input.status],
        ...(input.price
          ? [
              [
                "price",
                input.price,
                input.currency,
                ...(input.frequency ? [input.frequency] : []),
              ],
            ]
          : []),
        ...input.images.flatMap((url, index) => {
          if (!safeUrl(url) || url !== url.trim())
            throw new Error("Images require safe HTTPS URLs");
          const matches =
            original?.tags.filter(
              (tag) =>
                tag[0] === "image" && safeUrl(tag[1] ?? "") === safeUrl(url),
            ) ?? [];
          const preceding = input.images
            .slice(0, index)
            .filter((value) => safeUrl(value) === safeUrl(url)).length;
          // A retained URL keeps every original shape, including duplicate metadata.
          if (matches.length && preceding === 0)
            return matches.map((tag) => [...tag]);
          return preceding < matches.length ? [] : [["image", url]];
        }),
      ];
  generated.push(...standard);
  if (!original) {
    if (generated.length > 64)
      throw new Error(
        "This listing exceeds the relay's 64-tag limit; remove optional metadata or photographs",
      );
    return generated;
  }
  const standardInputs: Record<string, string[]> = {
    title: ["title"],
    summary: ["summary"],
    location: ["location"],
    status: ["status"],
    price: ["price", "currency", "frequency"],
    image: ["images"],
    country: ["country"],
    currency: ["currency"],
    transaction: ["transaction"],
    property_type: ["propertyType"],
    bedrooms: ["bedrooms"],
    bathrooms: ["bathrooms"],
    area: ["area"],
    latitude: ["latitude"],
    longitude: ["longitude"],
    g: ["latitude", "longitude"],
    frequency: ["frequency"],
    "vastgoed-language": ["publicationLanguage"],
  };
  const edited = (tag: string[]) =>
    tag[0] === "vastgoed"
      ? PUBLICATION_FIELDS.some(
          (f) => f.key === tag[1] && changed(controlName(f.key)),
        )
      : (standardInputs[tag[0]] ?? []).some(changed);
  // Keep original order, shapes, image dimensions, duplicates and unknown facts verbatim.
  const tags = original.tags.filter((tag) => !edited(tag));
  tags.push(...generated.filter(edited));
  if (tags.length > 64)
    throw new Error(
      "This listing exceeds the relay's 64-tag limit; no tags have been truncated",
    );
  return tags;
}

const html = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );

/** Mount once; hiding controls keeps their values in FormData and local drafts. */
export function mountPublicationControls(
  form: HTMLFormElement,
  event: Event | null,
): {
  context: HTMLElement | null;
  validateContext(): boolean;
  refresh(): void;
} {
  const values = publicationFormValues(event);
  if (event) {
    for (const [name, value] of Object.entries(values)) {
      const control = form.elements.namedItem(name);
      if (control instanceof HTMLSelectElement) {
        if (![...control.options].some((option) => option.value === value)) {
          const option = new Option(value || "Unspecified (preserved)", value);
          option.dataset.userContent = "";
          control.add(option);
        }
        control.value = value;
      } else if (
        control instanceof HTMLInputElement ||
        control instanceof HTMLTextAreaElement
      ) {
        if (control instanceof HTMLInputElement && control.type === "number")
          control.type = "text";
        control.value = value;
      }
    }
  }
  // On-request offers have no standard price/currency tag. Validate a currency
  // in the encoder when a price is supplied, not when reopening the editor.
  form.querySelector('[name="currency"]')?.removeAttribute("required");
  if (isLegacyPublication(event))
    return { context: null, validateContext: () => true, refresh: () => {} };
  for (const name of [
    "country",
    "transaction",
    "propertyType",
    "bedrooms",
    "bathrooms",
    "area",
    "latitude",
    "longitude",
  ])
    form.querySelector(`[name="${name}"]`)?.closest("label")?.remove();
  const grid = form.querySelector(".form-grid")!;
  const text = (source: string) => html(t(source));
  const context = document.createElement("section");
  context.dataset.publicationContext = "";
  context.className = "publication-context";
  context.setAttribute("aria-labelledby", "publication-context-title");
  const categoryCards = [
    [
      "land",
      "Land",
      "Plots, farmland and parking",
      "M3 17 9 5l5 8 3-5 4 9H3Zm6-12v12m5-4v4",
    ],
    [
      "residential",
      "Residential",
      "Homes and places to live",
      "m3 11 9-8 9 8M5 9v12h14V9M9 21v-8h6v8",
    ],
    [
      "commercial",
      "Commercial",
      "Offices, shops and hospitality",
      "M4 21V7h16v14M2 7l2-4h16l2 4M8 11h2m4 0h2M8 15h2m4 0h2M10 21v-3h4v3",
    ],
    [
      "industrial",
      "Industrial",
      "Warehouses, workshops and logistics",
      "M3 21V10l6 3V7l6 3V3h4v18H3Zm4-4h2m4 0h2m2 0h2",
    ],
  ];
  context.innerHTML = `<header><h3 id="publication-context-title">${text("What are you listing?")}</h3><p>${text("Start with the essentials. We will show the details that fit your property.")}</p></header>
    <div class="publication-context-choices" role="group" aria-label="${text("Transaction")}">${[
      ["sale", "For sale", "Find a buyer"],
      ["rent", "For rent", "Find a tenant"],
    ]
      .map(
        ([value, label, hint]) =>
          `<button type="button" class="publication-context-card" data-context-transaction="${value}" aria-pressed="false" aria-labelledby="context-${value}-label" aria-describedby="context-${value}-hint"><strong id="context-${value}-label">${text(label)}</strong><span id="context-${value}-hint">${text(hint)}</span></button>`,
      )
      .join("")}</div>
    <div class="publication-context-categories" role="group" aria-label="${text("Property category")}">${categoryCards.map(([value, label, hint, path]) => `<button type="button" class="publication-context-card" data-context-category="${value}" aria-pressed="false" aria-labelledby="context-${value}-label" aria-describedby="context-${value}-hint"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg><strong id="context-${value}-label">${text(label)}</strong><span id="context-${value}-hint">${text(hint)}</span></button>`).join("")}</div>
    <label class="field" data-publication-field="subtype">${text("Property type")}<input type="hidden" name="propertyType" value="${html(values.propertyType)}"><select data-subtype-picker aria-describedby="publication-subtype-hint publication-context-review"></select></label>
    <p id="publication-subtype-hint" class="muted">${text("Choose the closest type, or describe your own.")}</p>
    <label class="field" hidden>${text("Custom property type")}<input type="text" data-custom-subtype placeholder="${text("Describe the property type")}"></label>
    <p id="publication-context-review" data-context-review hidden></p>
    <p data-context-error role="alert" hidden></p>
    <button id="publication-context-next" type="button">${text("Continue to property details")}</button>`;
  grid.before(context);
  const subtype = context.querySelector<HTMLInputElement>(
    '[name="propertyType"]',
  )!;
  const picker = context.querySelector<HTMLSelectElement>(
    "[data-subtype-picker]",
  )!;
  const custom = context.querySelector<HTMLInputElement>(
    "[data-custom-subtype]",
  )!;
  const review = context.querySelector<HTMLElement>("[data-context-review]")!;
  const error = context.querySelector<HTMLElement>("[data-context-error]")!;
  let customMode = false;
  context.addEventListener("click", (click) => {
    const button = (click.target as HTMLElement).closest<HTMLElement>(
      "[data-context-transaction], [data-context-category]",
    );
    if (!button) return;
    const name = button.dataset.contextTransaction ? "transaction" : "category";
    const select = form.elements.namedItem(name) as HTMLSelectElement;
    select.value =
      button.dataset.contextTransaction ?? button.dataset.contextCategory!;
    select.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  picker.addEventListener("change", () => {
    customMode = picker.value === "__custom__";
    subtype.value = customMode ? custom.value : picker.value;
    subtype.dispatchEvent(new window.Event("change", { bubbles: true }));
    if (customMode) custom.focus();
  });
  custom.addEventListener("input", () => {
    subtype.value = custom.value;
    subtype.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  const language = document.createElement("label");
  language.className = "field";
  language.innerHTML = `${text("Default publication language")}<input name="publicationLanguage" value="${html(event ? values.publicationLanguage : getLanguage())}" placeholder="en">`;
  grid.append(language);
  const coreFields = new Set([
    "country",
    "jurisdiction",
    "has_building",
    "price_basis",
    "price_mode",
  ]);
  const groups = new Map<string, HTMLDetailsElement>();
  const optionalHomes = new Map<HTMLElement, HTMLElement>();
  const additionalFacts = document.createElement("div");
  additionalFacts.className = "publication-fact-groups";
  for (const field of PUBLICATION_FIELDS) {
    if (field.key === "subtype") continue;
    const label = document.createElement("label");
    label.className = "field";
    label.dataset.publicationField = field.key;
    const name = controlName(field.key),
      value = values[name];
    const options =
      field.type === "boolean" ? ["true", "false"] : field.options;
    const caption = `${t(field.key === "has_building" ? "Does the property include a building?" : field.key === "offered_scope" ? "What is included?" : field.label)}${field.unit ? ` (${field.unit})` : ""}${field.requiredByProfile ? ` (${t("Required")})` : ""}`;
    label.innerHTML = `${html(caption)}${
      field.repeat
        ? `<textarea name="${name}" rows="2" placeholder="${text("One distinct value per line")}">${html(value)}</textarea>`
        : options
          ? `<select name="${name}"><option value="">${text("Unanswered")}</option>${[...new Set([...options, ...(value && !options.includes(value) ? [value] : [])])].map((option) => `<option value="${html(option)}" ${option === value ? "selected" : ""} ${options.includes(option) ? "" : "data-user-content"}>${options.includes(option) ? text(humanizePublicationValue(option)) : html(option)}</option>`).join("")}</select>`
          : `<input name="${name}" type="${field.type === "date" && (!value || (/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value)) ? "date" : "text"}" ${["integer", "decimal"].includes(field.type) ? 'inputmode="decimal"' : ""} value="${html(value)}">`
    }`;
    if (["category", "transaction"].includes(field.key)) {
      label.hidden = true;
      context.append(label);
    } else if (coreFields.has(field.key)) {
      grid.append(label);
    } else {
      let group = groups.get(field.group);
      if (!group) {
        group = document.createElement("details");
        group.className = "publication-fact-group";
        group.dataset.publicationGroup = field.group;
        const summary = document.createElement("summary");
        summary.textContent = t(field.group);
        const description = document.createElement("p");
        description.className = "publication-group-description muted";
        const fields = document.createElement("div");
        fields.className = "form-grid";
        group.append(summary, description, fields);
        additionalFacts.append(group);
        groups.set(field.group, group);
      }
      const home = group.querySelector<HTMLElement>(".form-grid")!;
      home.append(label);
      optionalHomes.set(label, home);
    }
  }
  form.querySelector('[name="price"]')?.setAttribute("type", "text");
  const frequency = form.querySelector<HTMLSelectElement>('[name="frequency"]');
  if (
    frequency &&
    ![...frequency.options].some((option) => option.value === "hour")
  )
    frequency.add(new Option(t("Per hour"), "hour"));
  const note = document.createElement("p");
  note.className = "muted";
  note.textContent = t(
    "Publication profile 0.2.0-draft (catalogue 2026-12-01). Regional legal-guidance checks require manual review; legal compliance is not certified. Project/portfolio authoring is unavailable without a scoped component editor. Category/transaction switches retain hidden values locally; review terms and recurrence before publishing. Public documents may expose personal information.",
  );
  const optionalSections = document.createElement("details");
  optionalSections.className = "publication-optional-sections";
  optionalSections.innerHTML = `<summary>${text("Add optional property details")}</summary><p class="muted">${text("Choose only the sections you need. Unanswered details are not published.")}</p>`;
  optionalSections.append(additionalFacts, note);
  const recommendedSection = document.createElement("section");
  recommendedSection.className = "publication-recommended-fields";
  recommendedSection.setAttribute(
    "aria-labelledby",
    "publication-recommended-title",
  );
  recommendedSection.innerHTML = `<h3 id="publication-recommended-title">${text("Property essentials")}</h3><p class="muted">${text("Useful details for this property type. Add what you know.")}</p><div class="form-grid"></div>`;
  const recommendedGrid =
    recommendedSection.querySelector<HTMLElement>(".form-grid")!;
  grid.after(recommendedSection, optionalSections);
  const refresh = () => {
    const current = Object.fromEntries(new FormData(form)) as Values;
    const validation = validatePublicationContext(current);
    const choices = subtypeChoices(current.category);
    const listed = choices.some((choice) => choice.value === subtype.value);
    const isCustom = !!subtype.value && !listed && !validation.review;
    if (isCustom) custom.value = subtype.value;
    if (listed || validation.review) customMode = false;
    picker.disabled = choices.length === 0;
    picker.innerHTML = `<option value="">${text(picker.disabled ? "Choose a category first" : "Choose a property type")}</option>${choices.map((choice) => `<option value="${html(choice.value)}">${text(choice.label)}</option>`).join("")}${picker.disabled ? "" : `<option value="__custom__">${text("Custom property type...")}</option>`}`;
    picker.value = picker.disabled
      ? ""
      : listed
        ? subtype.value
        : isCustom || customMode
          ? "__custom__"
          : "";
    custom.closest("label")!.hidden = picker.value !== "__custom__";
    review.hidden = !validation.review;
    review.innerHTML = validation.review
      ? t(
          "{type} is not a type in this category. Choose a new type to continue; the previous value is preserved until you do.",
          {
            type: `<span data-user-content>${text(humanizePublicationValue(subtype.value))}</span>`,
          },
        )
      : "";
    for (const button of context.querySelectorAll<HTMLElement>(
      "[data-context-transaction], [data-context-category]",
    ))
      button.setAttribute(
        "aria-pressed",
        String(
          button.dataset.contextTransaction
            ? button.dataset.contextTransaction === current.transaction
            : button.dataset.contextCategory === current.category,
        ),
      );
    if (!error.hidden) error.textContent = t(validation.message);
    if (validation.valid) {
      error.hidden = true;
      context
        .querySelectorAll('[aria-invalid="true"]')
        .forEach((element) => element.removeAttribute("aria-invalid"));
    }
    const visible = new Set(
      presentedPublicationFields(current).map((field) => field.key),
    );
    const recommended = new Set(
      recommendedPublicationFields(current).map((field) => field.key),
    );
    for (const [label, home] of optionalHomes) {
      if (
        label.closest(
          "[data-publication-location], [data-publication-pricing], [data-publication-details]",
        )
      )
        continue;
      const destination = recommended.has(label.dataset.publicationField!)
        ? recommendedGrid
        : home;
      // Do not detach an already placed control on input: that loses focus.
      if (label.parentElement !== destination) destination.append(label);
    }
    recommendedSection.hidden = recommendedGrid.childElementCount === 0;
    for (const label of form.querySelectorAll<HTMLElement>(
      "[data-publication-field]",
    )) {
      if (context.contains(label)) continue;
      if (
        label.closest(
          "[data-publication-location], [data-publication-pricing], [data-publication-details]",
        )
      )
        continue;
      label.hidden = !visible.has(label.dataset.publicationField!);
    }
    for (const [name, group] of groups) {
      const count = group.querySelectorAll(
        "[data-publication-field]:not([hidden])",
      ).length;
      group.hidden = count === 0;
      group.querySelector("summary")!.textContent =
        `${t(groupLabels[name] ?? name)} (${count})`;
      group.querySelector(".publication-group-description")!.textContent = t(
        "Add relevant {group} details when available. Unanswered details are not published.",
        { group: t(groupLabels[name] ?? name) },
      );
    }
    const frequencyLabel = frequency?.closest<HTMLElement>("label");
    if (frequencyLabel && !frequencyLabel.closest("[data-publication-pricing]"))
      frequencyLabel.hidden = current.transaction !== "rent";
  };
  const groupLabels: Record<string, string> = {
    Identity: "Availability and reference",
    Location: "Address and map location",
    Price: "Additional pricing details",
    Rental: "Rental terms",
    Areas: "Sizes and areas",
    Residential: "Rooms and living spaces",
    Building: "Building and construction",
    Amenities: "Features and amenities",
    Energy: "Energy and sustainability",
    Business: "Business facilities",
    Industrial: "Industrial facilities",
    "Regional disclosures": "Local disclosures",
    Planning: "Planning and permitted use",
  };
  form.addEventListener(
    "invalid",
    (event) => {
      if (event.target instanceof HTMLElement) {
        let ancestor = event.target.parentElement;
        while (ancestor && ancestor !== form) {
          if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
          ancestor = ancestor.parentElement;
        }
      }
    },
    true,
  );
  form.addEventListener("input", (input) => {
    // Native selects emit input before change; let the picker commit first.
    if (input.target !== picker) refresh();
  });
  form.addEventListener("change", refresh);
  refresh();
  return {
    context,
    refresh,
    validateContext: () => {
      refresh();
      const result = validatePublicationContext(
        Object.fromEntries(new FormData(form)) as Values,
      );
      error.hidden = result.valid;
      error.textContent = t(result.message);
      context
        .querySelectorAll('[aria-invalid="true"]')
        .forEach((element) => element.removeAttribute("aria-invalid"));
      if (!result.valid) {
        const target =
          result.field === "propertyType"
            ? picker.value === "__custom__"
              ? custom
              : picker
            : context.querySelector<HTMLElement>(
                `[data-context-${result.field}]`,
              )!;
        target.setAttribute("aria-invalid", "true");
        target.setAttribute("aria-errormessage", "publication-context-error");
        error.id = "publication-context-error";
        target.focus();
      }
      return result.valid;
    },
  };
}
