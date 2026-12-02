import { afterEach, describe, expect, it } from "vitest";
import { resolvePublicationError } from "./publication-validation";
import { setLanguage } from "./i18n";
import { PUBLICATION_FIELDS } from "./publication-fields";
import { buildPublicationTags } from "./publication-profile";
import type { ListingInput } from "./model";

afterEach(() => setLanguage("en"));

describe("publication validation mapping", () => {
  it.each(PUBLICATION_FIELDS.map((field) => field.key))(
    "maps registered required field %s exactly",
    (field) => {
      expect(
        resolvePublicationError(Error(`${field} requires an explicit answer`))
          .field,
      ).toBe(field);
    },
  );
  it.each([
    ["price requires canonical exact decimal text", "price"],
    ["rate_area must be positive", "rate_area"],
    ["Rent requires an explicit recurrence", "frequency"],
    ["Review rental recurrence before switching to sale", "frequency"],
    ["Currency must be an uppercase three-letter code", "currency"],
    ["On-request mode must omit price basis and rates", "price_mode"],
    [
      "A valid default BCP 47 publication language is required",
      "publicationLanguage",
    ],
  ])("maps exact encoder error %s", (source, field) =>
    expect(resolvePublicationError(Error(source)).field).toBe(field),
  );
  it.each([
    "not_a_field requires an explicit answer",
    "prefix price requires canonical exact decimal text",
    "price requires canonical exact decimal text suffix",
    "price requires canonical exact decimal text\nconflict",
    "price requires canonical exact decimal text\n",
    "Conflicting vastgoed:price_mode declarations require explicit resolution before republishing",
    "Malformed price tag requires explicit resolution",
    "Title and description are required",
    "Currency-valued facts require a standard currency-bearing price",
    "<img src=x onerror=alert(1)>",
  ])("does not guess a field from %s", (source) =>
    expect(resolvePublicationError(source).field).toBeNull(),
  );
  it("localizes actionable copy without exposing raw unknown errors", () => {
    setLanguage("nl");
    expect(
      resolvePublicationError("Rent requires an explicit recurrence").message,
    ).toBe("Kies een huurperiode.");
    setLanguage("fr");
    expect(
      resolvePublicationError("Rent requires an explicit recurrence").message,
    ).toBe("Choisissez une période de location.");
    expect(
      resolvePublicationError({ message: "price requires an explicit answer" })
        .field,
    ).toBeNull();
  });
});

it("leaves exact decimal precision and rate round-half-up enforcement unchanged", () => {
  const input = {
    title: "Example",
    description: "Example",
    summary: "",
    location: "Utrecht",
    country: "NL",
    jurisdiction: "NL",
    category: "residential",
    transaction: "sale",
    propertyType: "house",
    has_building: "true",
    publicationLanguage: "en",
    price: "9007199254740993.01",
    currency: "EUR",
    frequency: "",
    status: "active",
    images: [],
    price_basis: "total",
  } as unknown as ListingInput;
  expect(buildPublicationTags(input, "stable", 42)).toContainEqual([
    "price",
    "9007199254740993.01",
    "EUR",
  ]);
  const encode = (values: Record<string, string>) =>
    buildPublicationTags({ ...input, ...values } as ListingInput, "stable", 42);
  expect(
    encode({ price: "1.01", rate_amount: "0.335", rate_area: "3" }),
  ).toContainEqual(["price", "1.01", "EUR"]);
  expect(() =>
    encode({ price: "1", rate_amount: "0.335", rate_area: "3" }),
  ).toThrow(
    "Area rate times priced area must equal the total after currency round-half-up",
  );
  expect(() =>
    encode({ price: "1", rate_amount: "1", rate_area: "0" }),
  ).toThrow("rate_area must be positive");
});
