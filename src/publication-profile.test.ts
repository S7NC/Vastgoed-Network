import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { finalizeEvent, generateSecretKey, type Event } from "nostr-tools";
import { buildListingTags, parseListing, type ListingInput } from "./model";
import {
  applicablePublicationFields,
  buildPublicationTags,
  comparePublicationDecimals,
  publicationFormValues,
  PUBLICATION_FIELDS,
  PUBLICATION_PRESETS,
  PUBLICATION_REGISTRY,
} from "./publication-profile";

const key = generateSecretKey();
const base = {
  title: "Fictional offer",
  summary: "Example only",
  description: "Not a real offer.",
  location: "Utrecht",
  country: "NL",
  jurisdiction: "NL",
  currency: "EUR",
  price: "1200",
  frequency: "",
  transaction: "sale",
  category: "residential",
  propertyType: "house",
  bedrooms: "",
  bathrooms: "",
  area: "",
  latitude: "",
  longitude: "",
  images: [],
  status: "active",
  has_building: "true",
  publicationLanguage: "en",
  price_basis: "total",
};
const encode = (overrides: Record<string, unknown> = {}) =>
  buildPublicationTags({ ...base, ...overrides } as ListingInput, "stable", 42);
const eventWith = (tags: string[][]): Event =>
  finalizeEvent(
    { kind: 30402, created_at: 100, content: base.description, tags },
    key,
  );
function edit(original: Event, overrides: Record<string, unknown> = {}) {
  const values = publicationFormValues(original);
  return buildPublicationTags(
    {
      ...values,
      images: values.images ? values.images.split("\n") : [],
      ...overrides,
    } as unknown as ListingInput,
    "stable",
    42,
    original,
  );
}
const keys = (values: Record<string, string>) =>
  applicablePublicationFields(values).map((field) => field.key);

describe("pinned publication registry", () => {
  it("pins the authoritative complete 0.2 field list and source digest", () => {
    expect(PUBLICATION_REGISTRY.version).toBe("0.2.0-draft");
    expect(PUBLICATION_REGISTRY.sha256).toBe(
      "de94a1d8efc46aa7d4a5932e05a6b298457ff8e6c4d575bee1348975f6fe8bc6",
    );
    expect(PUBLICATION_FIELDS).toHaveLength(230);
    expect(
      createHash("sha256")
        .update(JSON.stringify(PUBLICATION_FIELDS))
        .digest("hex"),
    ).toBe("abddc4464a6e7093623036b76a5acc996f30d4e249867ff973a5f7d044a80cea");
    expect(
      PUBLICATION_FIELDS.filter((f) => f.requiredByProfile)
        .map((f) => f.key)
        .sort(),
    ).toEqual([
      "category",
      "country",
      "has_building",
      "jurisdiction",
      "transaction",
    ]);
    expect(PUBLICATION_PRESETS).toHaveLength(8);
  });

  it.each(PUBLICATION_PRESETS)(
    "encodes $id using standard metadata and namespaced facts",
    (preset) => {
      const tags = encode({
        ...preset,
        frequency: preset.transaction === "rent" ? "month" : "",
      });
      expect(tags).toContainEqual(["vastgoed-schema", "0.2.0-draft"]);
      expect(tags).toContainEqual(["vastgoed-language", "en"]);
      expect(tags).toContainEqual(["vastgoed", "category", preset.category]);
      expect(tags).toContainEqual(["vastgoed", "subtype", "house"]);
      expect(tags).toContainEqual([
        "vastgoed",
        "transaction",
        preset.transaction,
      ]);
      for (const name of [
        "d",
        "title",
        "summary",
        "published_at",
        "price",
        "location",
        "status",
        "t",
      ])
        expect(tags.some((t) => t[0] === name)).toBe(true);
      expect(
        tags.some((t) =>
          [
            "vastgoed_schema",
            "country",
            "currency",
            "property_type",
            "transaction",
          ].includes(t[0]),
        ),
      ).toBe(false);
      const listing = parseListing(eventWith(tags));
      expect(listing).toMatchObject({
        category: preset.category,
        subtype: "house",
        propertyType: "house",
        transaction: preset.transaction,
        country: "NL",
      });
    },
  );

  it("filters category, transaction, jurisdiction and subtype predicates together", () => {
    const land = keys({
      category: "land",
      transaction: "sale",
      jurisdiction: "BE-VLG",
      propertyType: "building-land",
    });
    for (const field of [
      "plot_area",
      "frontage",
      "plot_depth",
      "utilities",
      "road_access",
      "buildable_area",
      "sale_costs",
    ])
      expect(land).toContain(field);
    for (const field of [
      "bedrooms",
      "deposit",
      "clear_height",
      "parking_width",
    ])
      expect(land).not.toContain(field);
    expect(keys({ category: "land", propertyType: "indoor-space" })).toContain(
      "parking_width",
    );
    const commercial = keys({
      category: "commercial",
      transaction: "rent",
      propertyType: "hospitality",
    });
    for (const field of [
      "lettable_area",
      "business_transfer_included",
      "service_charges",
      "charges_frequency",
      "lease_months",
      "seating_capacity",
    ])
      expect(commercial).toContain(field);
    expect(commercial).not.toContain("furnishing");
    const industrial = keys({
      category: "industrial",
      transaction: "rent",
      propertyType: "cold-storage",
    });
    for (const field of [
      "clear_height",
      "floor_load",
      "power_capacity",
      "contracted_power",
      "loading_docks",
      "temperature_min",
    ])
      expect(industrial).toContain(field);
    expect(
      keys({
        category: "residential",
        transaction: "rent",
        jurisdiction: "BE-BRU",
        independent_dwelling: "true",
      }),
    ).not.toContain("wws_points");
    expect(
      keys({ category: "residential", independent_dwelling: "true" }),
    ).not.toContain("shared_facilities");
    expect(
      keys({ category: "residential", independent_dwelling: "false" }),
    ).toContain("shared_facilities");
    expect(keys({ category: "industrial" })).toContain("temperature_min");
  });

  it("preserves hidden draft values across category/transaction selections without emitting inapplicable new facts", () => {
    const values = { bedrooms: "3", deposit: "900", clear_height: "6.25" };
    expect(encode({ ...values, category: "industrial" })).toContainEqual([
      "vastgoed",
      "clear_height",
      "6.25",
    ]);
    expect(encode({ ...values, category: "industrial" })).not.toContainEqual([
      "vastgoed",
      "bedrooms",
      "3",
    ]);
    expect(
      encode({
        ...values,
        category: "residential",
        transaction: "rent",
        frequency: "month",
      }),
    ).toContainEqual(["vastgoed", "deposit", "900"]);
    expect(values).toEqual({
      bedrooms: "3",
      deposit: "900",
      clear_height: "6.25",
    });
  });
});

describe("profile requirements and exact encodings", () => {
  it.each([
    "category",
    "transaction",
    "country",
    "jurisdiction",
    "has_building",
    "publicationLanguage",
  ])("requires explicit %s in new drafts", (field) => {
    expect(() => encode({ [field]: "" })).toThrow();
  });
  it.each([
    { country: "DE", jurisdiction: "NL" },
    { country: "BE", jurisdiction: "NL" },
    { jurisdiction: "DE" },
    { category: "mixed-use" },
    { has_building: "unknown" },
    { offered_scope: "project" },
    { offered_scope: "portfolio" },
    { transaction: "rent", frequency: "" },
    { price_basis: "" },
    { price: "", price_mode: "" },
    { price_mode: "on-request" },
    { latitude: "52" },
    { latitude: "52", longitude: "4" },
    {
      price: "",
      price_mode: "on-request",
      price_basis: "",
      deposit: "1",
      transaction: "rent",
    },
    { service_charges: "1" },
    { publicationLanguage: "not_a_language" },
  ])("rejects incomplete or unsupported profile input %j", (values) => {
    expect(() => encode(values)).toThrow();
  });
  it("supports on-request without a fake zero or currency-valued supplemental facts", () => {
    const tags = encode({
      price: "",
      price_mode: "on-request",
      price_basis: "",
    });
    expect(tags.some((t) => t[0] === "price")).toBe(false);
    expect(tags).toContainEqual(["vastgoed", "price_mode", "on-request"]);
  });
  it("does not round any authoring decimal through Number", () => {
    const exact = "12345678901234567890.1234567890123456789";
    const tags = encode({ price: exact, area: exact });
    expect(tags).toContainEqual(["price", exact, "EUR"]);
    expect(tags).toContainEqual(["vastgoed", "living_area", exact]);
    expect(
      comparePublicationDecimals(
        exact,
        "12345678901234567890.1234567890123456788",
      ),
    ).toBe(1);
    expect(comparePublicationDecimals("-24", "-18")).toBe(-1);
  });
  it.each(["01", "1e3", "+1", ".5", "1,5", "-0.1.2", "NaN", "Infinity", " 1"])(
    "rejects noncanonical decimal %s",
    (value) => {
      expect(() => encode({ price: value })).toThrow();
    },
  );
  it("canonicalizes authored coordinates and exact decimals without mutating the input", () => {
    const values = {
      ...base,
      latitude: "52.090700",
      longitude: "5.121400",
      location_precision: "exact",
      area: "12345678901234567890.1234567890123456789000",
      price: "1200.00",
    };
    const tags = buildPublicationTags(values, "stable", 42);
    expect(tags).toContainEqual(["vastgoed", "latitude", "52.0907"]);
    expect(tags).toContainEqual(["vastgoed", "longitude", "5.1214"]);
    expect(tags).toContainEqual([
      "vastgoed",
      "living_area",
      "12345678901234567890.1234567890123456789",
    ]);
    expect(tags).toContainEqual(["price", "1200", "EUR"]);
    expect(values.latitude).toBe("52.090700");
    expect(values.price).toBe("1200.00");
    expect(encode({ price: "-0.000" })).toContainEqual(["price", "0", "EUR"]);
    expect(() => encode({ rooms: "2.0" })).toThrow("integer");
  });
  it("enforces integers, exact ranges, real dates, and signed temperature ordering", () => {
    expect(() => encode({ bathrooms: "1.5" })).toThrow("integer");
    expect(() => encode({ available_from: "2025-02-29" })).toThrow("Gregorian");
    expect(() => encode({ available_from: "2024-02-29" })).not.toThrow();
    expect(() =>
      encode({
        latitude: "90.0000000000000000001",
        longitude: "4",
        location_precision: "exact",
      }),
    ).toThrow("range");
    const cold = {
      category: "industrial",
      propertyType: "cold-storage",
      temperature_min: "-24",
      temperature_max: "-18",
    };
    expect(encode(cold)).toContainEqual(["vastgoed", "temperature_min", "-24"]);
    expect(() => encode({ ...cold, temperature_min: "-17" })).toThrow(
      "must not exceed",
    );
    expect(() => encode({ ...cold, temperature_min: "-273.16" })).toThrow(
      "range",
    );
  });
  it.each([
    "http://example.org/a",
    "javascript:alert(1)",
    "https://user:pass@example.org/a",
    "/relative",
  ])("rejects unsafe public resources %s", (url) => {
    expect(() => encode({ brochure: url })).toThrow("HTTPS");
    expect(() => encode({ images: [url] })).toThrow("HTTPS");
  });
  it("emits ordered distinct repeats as multiple facts, never JSON or comma lists", () => {
    const tags = encode({
      heating: "heat-pump\nunderfloor",
      brochure: "https://example.org/a\nhttps://example.org/b",
    });
    expect(
      tags.filter((t) => t[0] === "vastgoed" && t[1] === "heating"),
    ).toEqual([
      ["vastgoed", "heating", "heat-pump"],
      ["vastgoed", "heating", "underfloor"],
    ]);
    expect(() => encode({ heating: "heat-pump\nheat-pump" })).toThrow(
      "distinct",
    );
  });
  it("fails clearly at the relay tag budget without truncation", () => {
    expect(() =>
      encode({
        images: Array.from(
          { length: 60 },
          (_, i) => `https://example.org/${i}.jpg`,
        ),
      }),
    ).toThrow("64-tag");
  });
  it("reconciles supplemental rates exactly with one currency round-half-up", () => {
    expect(() =>
      encode({ rate_amount: "1.005", rate_area: "1", price: "1.01" }),
    ).not.toThrow();
    expect(() =>
      encode({ rate_amount: "46", rate_area: "3800", price: "174800" }),
    ).not.toThrow();
    expect(() =>
      encode({ rate_amount: "1.005", rate_area: "1", price: "1" }),
    ).toThrow("round-half-up");
    expect(() => encode({ rate_amount: "1", rate_area: "0" })).toThrow(
      "positive",
    );
    expect(() => encode({ rate_amount: "1" })).toThrow("both");
    expect(() =>
      encode({ rate_amount: "1", rate_area: "1", currency: "XYZ" }),
    ).toThrow("precision policy");
  });
});

describe("lossless historical and forward-compatible editing", () => {
  it.each([{ extension: [] }, { extension: [["vastgoed_schema", "0.1"]] }])(
    "edits an ordinary historical listing without inventing transaction or missing metadata $extension",
    ({ extension }) => {
      const tags = [
        ["d", "stable"],
        ["title", "Imported"],
        ["custom", "retain"],
        ...extension,
      ];
      const original = eventWith(tags);
      expect(publicationFormValues(original).transaction).toBe("");
      expect(publicationFormValues(original).currency).toBe("");
      expect(
        edit(original, { title: "Renamed", description: "Updated content" }),
      ).toEqual([
        ...tags.filter((tag) => tag[0] !== "title"),
        ["title", "Renamed"],
      ]);
      expect(edit(original, { description: "Updated content" })).toEqual(tags);
      expect(() => edit(original, { price: "10" })).toThrow("currency");
    },
  );
  it("validates explicit legacy changes without revalidating unedited future facts", () => {
    const original = eventWith([
      ["d", "stable"],
      ["title", "Imported"],
      ["price", "unknown", "future-asset"],
      ["transaction", "future-transaction"],
      ["status", "future-status"],
    ]);
    expect(edit(original, { title: "Renamed" })).toContainEqual([
      "transaction",
      "future-transaction",
    ]);
    expect(() => edit(original, { transaction: "swap" })).toThrow(
      "transaction",
    );
    expect(() => edit(original, { area: "bad" })).toThrow("area");
    expect(() =>
      edit(original, { images: ["http://unsafe.example/photo"] }),
    ).toThrow("HTTPS");
  });
  it("preserves imported noncanonical decimals on unrelated edits and normalizes only deliberate changes", () => {
    const tags = encode({
      latitude: "52.0907",
      longitude: "5.1214",
      location_precision: "exact",
    }).map((tag) =>
      tag[0] === "vastgoed" && tag[1] === "latitude"
        ? ["vastgoed", "latitude", "52.090700"]
        : tag[0] === "price"
          ? ["price", "1200.00", "EUR"]
          : tag,
    );
    const original = eventWith(tags);
    expect(edit(original, { description: "Changed content" })).toEqual(tags);
    expect(edit(original, { latitude: "52.090800" })).toContainEqual([
      "vastgoed",
      "latitude",
      "52.0908",
    ]);
    expect(edit(original, { latitude: "52.090800" })).toContainEqual([
      "price",
      "1200.00",
      "EUR",
    ]);
    const legacy = eventWith([
      ["d", "stable"],
      ["title", "Imported"],
      ["latitude", "52.090700"],
      ["longitude", "5.121400"],
      ["area", "12345678901234567890.12345678900", "m2"],
    ]);
    expect(edit(legacy, { description: "Changed content" })).toEqual(
      legacy.tags,
    );
    expect(
      edit(legacy, { area: "12345678901234567890.12345678910" }),
    ).toContainEqual(["area", "12345678901234567890.1234567891", "m2"]);
  });
  it("does not rewrite imported image tags just because form serialization trims URL lines", () => {
    const tags = [
      ["d", "stable"],
      ["title", "Imported"],
      ["image", " https://example.org/a.jpg ", "800x600"],
      ["image", ""],
      ["image", "https://example.org/a.jpg", "640x480"],
    ];
    const result = edit(eventWith(tags), {
      title: "Renamed",
      images: ["https://example.org/a.jpg", "https://example.org/a.jpg"],
    });
    expect(result.filter((tag) => tag[0] !== "title")).toEqual(
      tags.filter((tag) => tag[0] !== "title"),
    );
  });
  it("requires missing root facts in a declared current profile without upgrading older profiles", () => {
    const tags = encode().filter(
      (tag) => !(tag[0] === "vastgoed" && tag[1] === "has_building"),
    );
    expect(() => edit(eventWith(tags), { title: "Renamed" })).toThrow(
      "has_building",
    );
    const historical = eventWith(
      tags.map((tag) =>
        tag[0] === "vastgoed-schema" ? [tag[0], "0.1.0-draft"] : tag,
      ),
    );
    expect(edit(historical, { description: "Updated content" })).toEqual(
      historical.tags,
    );
  });
  it("does not migrate shipped legacy metadata on an unrelated edit", () => {
    const tags = buildListingTags(
      { ...base, bedrooms: "2", bathrooms: "1.5", area: "85" },
      "stable",
      42,
    );
    tags.push(
      ["area", "85", "m2"],
      ["future-root", "x"],
      ["future-root", "x"],
      ["vastgoed", "future_fact", "future-value"],
    );
    const original = eventWith(tags);
    const result = edit(original, { title: "Edited" });
    expect(result.filter((t) => t[0] !== "title")).toEqual(
      tags.filter((t) => t[0] !== "title"),
    );
    expect(result).not.toContainEqual(["vastgoed-schema", "0.2.0-draft"]);
    expect(result).toContainEqual(["vastgoed_schema", "1"]);
  });
  it("keeps unknown namespaces, components, future enums, roots, duplicates and image dimensions verbatim", () => {
    const tags = encode({
      images: ["https://example.org/1.jpg", "https://example.org/2.jpg"],
    });
    tags.find((t) => t[0] === "image")!.push("800x600");
    tags.push(
      ["vastgoed", "future_fact", "x"],
      ["vastgoed", "future_fact", "x"],
      ["vastgoed", "availability", "future-status"],
      ["future-root", "1", "extra"],
      ["vastgoed-component", "a", "future", "y"],
      ["vastgoed-i18n", "nl", "Titel", "", "Tekst"],
      ["vastgoed", "has_building", "true"],
    );
    const result = edit(eventWith(tags), { summary: "Unrelated change" });
    expect(result.filter((t) => t[0] !== "summary")).toEqual(
      tags.filter((t) => t[0] !== "summary"),
    );
    expect(result).toContainEqual(["d", "stable"]);
    expect(result).toContainEqual(["published_at", "42"]);
  });
  it("preserves inapplicable imported values on switches instead of silently deleting them", () => {
    const tags = encode({ bedrooms: "3" });
    expect(edit(eventWith(tags), { category: "industrial" })).toContainEqual([
      "vastgoed",
      "bedrooms",
      "3",
    ]);
  });
  it.each([
    ["vastgoed", "category", "industrial"],
    ["vastgoed-schema", "future"],
    ["price", "99", "EUR"],
    ["vastgoed-language", "nl"],
    ["transaction", "rent"],
    ["vastgoed", "has_building", "true", "extra"],
  ])("blocks unresolved conflicts/malformed known shapes %j", (...tag) => {
    expect(() =>
      edit(eventWith([...encode(), tag]), { title: "Changed" }),
    ).toThrow(/Conflicting|Malformed/);
  });
  it("preserves unsupported versions on unrelated edits, but blocks unreviewed fact changes", () => {
    const tags = encode().map((tag) =>
      tag[0] === "vastgoed-schema" ? [tag[0], "future"] : tag,
    );
    const original = eventWith(tags);
    expect(edit(original, { title: "Changed" })).toContainEqual([
      "vastgoed-schema",
      "future",
    ]);
    expect(() => edit(original, { category: "industrial" })).toThrow(
      "unsupported",
    );
  });
  it("changes only the explicitly edited known field", () => {
    const tags = encode({ bedrooms: "2", heating: "heat-pump\nunderfloor" });
    const result = edit(eventWith(tags), { bedrooms: "3" });
    expect(
      result.filter((t) => !(t[0] === "vastgoed" && t[1] === "bedrooms")),
    ).toEqual(
      tags.filter((t) => !(t[0] === "vastgoed" && t[1] === "bedrooms")),
    );
    expect(result).toContainEqual(["vastgoed", "bedrooms", "3"]);
  });
  it.each([
    ["vastgoed", "heating", "heat-pump", "extra"],
    ["vastgoed-component", "unit", "heating", "heat-pump", "extra"],
    ["currency", "USD"],
  ])(
    "rejects malformed repeats and contradictory price currency %j",
    (...tag) => {
      expect(() =>
        edit(eventWith([...encode(), tag]), { title: "Renamed" }),
      ).toThrow(/Malformed|Conflicting/);
    },
  );
  it("diagnoses known component scalar conflicts without confusing independent component scopes", () => {
    const tags = [
      ...encode(),
      ["vastgoed-component", "a", "category", "residential"],
      ["vastgoed-component", "b", "category", "industrial"],
      ["vastgoed-component", "a", "heating", "heat-pump"],
      ["vastgoed-component", "a", "heating", "underfloor"],
    ];
    expect(edit(eventWith(tags), { description: "Changed" })).toEqual(tags);
    expect(() =>
      edit(
        eventWith([...tags, ["vastgoed-component", "a", "category", "land"]]),
        { title: "Renamed" },
      ),
    ).toThrow("vastgoed-component:a:category");
  });
});
