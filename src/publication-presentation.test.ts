import { describe, expect, it } from "vitest";
import {
  applicablePublicationFields,
  PUBLICATION_FIELDS,
  PUBLICATION_PRESETS,
  PUBLICATION_REGISTRY,
} from "./publication-profile";
import {
  applicablePublicationFields as sharedApplicability,
  PUBLICATION_FIELDS as sharedFields,
} from "./publication-fields";
import {
  presentedPublicationFields,
  recommendedPublicationFields,
  subtypeChoices,
  validatePublicationContext,
} from "./publication-presentation";

const context = {
  transaction: "sale",
  category: "residential",
  propertyType: "house",
};
const keys = (values: Record<string, string>) =>
  presentedPublicationFields(values).map((field) => field.key);

describe("context-first publication presentation", () => {
  const recommendedKeys = (values: Record<string, string>) =>
    recommendedPublicationFields(values).map((field) => field.key);

  it.each(PUBLICATION_PRESETS)(
    "recommends bounded optional defaults for $id",
    (preset) => {
      const propertyType = {
        land: "building-land",
        residential: "house",
        commercial: "office",
        industrial: "warehouse",
      }[preset.category];
      const values = { ...preset, propertyType };
      const primary = {
        land: ["plot_area", "frontage", "road_access", "utilities", "zoning"],
        residential: [
          "living_area",
          "bedrooms",
          "bathrooms",
          "condition",
          "plot_area",
        ],
        commercial: [
          "lettable_area",
          "usable_area",
          "frontage",
          "parking_spaces",
          "occupancy",
          "condition",
        ],
        industrial: [
          "warehouse_area",
          "office_area",
          "clear_height",
          "floor_load",
          "overhead_doors",
          "power_capacity",
        ],
      }[preset.category];
      const rental =
        preset.transaction === "rent"
          ? [
              "deposit",
              "minimum_lease_months",
              "service_charges",
              "charges_frequency",
              ...(preset.category === "residential" ? ["furnishing"] : []),
            ]
          : [];
      expect(recommendedKeys(values).sort()).toEqual(
        [...primary, ...rental].sort(),
      );
      expect(
        recommendedPublicationFields(values).every(
          (field) => !field.requiredByProfile,
        ),
      ).toBe(true);
      expect(
        recommendedKeys(values).every((key) => keys(values).includes(key)),
      ).toBe(true);
    },
  );

  it("narrows recommendations by subtype and never bypasses presented applicability", () => {
    expect(recommendedKeys({})).toEqual([]);
    const apartment = recommendedKeys({
      ...context,
      propertyType: "apartment",
    });
    expect(apartment).toEqual(
      expect.arrayContaining(["living_area", "floor", "lift"]),
    );
    expect(apartment).not.toContain("plot_area");
    const cold = {
      ...context,
      category: "industrial",
      propertyType: "cold-storage",
    };
    expect(recommendedKeys(cold)).toEqual(
      expect.arrayContaining(["temperature_min", "temperature_max"]),
    );
    expect(
      recommendedKeys({ ...cold, propertyType: "warehouse" }),
    ).not.toContain("temperature_min");
    expect(recommendedKeys(cold)).toHaveLength(8);
    for (const propertyType of [
      "garage-box",
      "indoor-space",
      "outdoor-space",
      "parking-building",
    ]) {
      const parking = recommendedKeys({
        ...context,
        category: "land",
        propertyType,
      });
      expect(parking.sort()).toEqual(
        [
          "usable_area",
          "parking_spaces",
          "parking_width",
          "parking_length",
          "parking_clearance",
          "parking_access",
        ].sort(),
      );
      expect(parking).not.toContain("buildable_area");
      expect(parking).not.toContain("agricultural_tenancy");
    }
    for (const category of ["land", "residential", "commercial", "industrial"])
      for (const transaction of ["", "sale", "rent"])
        for (const { value: propertyType } of subtypeChoices(category)) {
          const values = { category, transaction, propertyType };
          expect(
            recommendedKeys(values).every((key) => keys(values).includes(key)),
          ).toBe(true);
          expect(recommendedKeys(values).includes("deposit")).toBe(
            transaction === "rent",
          );
          expect(recommendedKeys(values).includes("furnishing")).toBe(
            transaction === "rent" && category === "residential",
          );
        }
  });

  it("reexports the single shared registry and applicability implementation", () => {
    expect(applicablePublicationFields).toBe(sharedApplicability);
    expect(PUBLICATION_FIELDS).toBe(sharedFields);
    expect(sharedFields).toBe(PUBLICATION_REGISTRY.fields);
  });
  it.each(PUBLICATION_PRESETS)(
    "offers only $category subtypes for $transaction",
    (preset) => {
      const expected = PUBLICATION_REGISTRY.subtypeCatalogue.categories.find(
        (entry) => entry.category === preset.category,
      )!.subtypes;
      expect(
        subtypeChoices(preset.category).map((choice) => choice.value),
      ).toEqual(expected);
      for (const propertyType of expected)
        expect(
          validatePublicationContext({ ...preset, propertyType }).valid,
        ).toBe(true);
      expect(
        subtypeChoices(preset.category).every(
          (choice) => !choice.label.includes("-"),
        ),
      ).toBe(true);
    },
  );

  it("keeps new context unanswered and requires explicit choices", () => {
    expect(subtypeChoices("")).toEqual([]);
    expect(
      validatePublicationContext({ ...context, transaction: "" }).field,
    ).toBe("transaction");
    expect(
      validatePublicationContext({ ...context, transaction: "lease" }).valid,
    ).toBe(false);
    expect(validatePublicationContext({ ...context, category: "" }).field).toBe(
      "category",
    );
    expect(
      validatePublicationContext({ ...context, category: "unknown" }).valid,
    ).toBe(false);
    expect(
      validatePublicationContext({ ...context, propertyType: " " }).field,
    ).toBe("propertyType");
  });

  it("preserves unknown imported custom text across category switches", () => {
    const values = {
      ...context,
      propertyType: "  A bespoke live/work place  ",
    };
    for (const preset of PUBLICATION_PRESETS) {
      expect(
        validatePublicationContext({ ...values, ...preset }),
      ).toMatchObject({ valid: true, review: false });
    }
    expect(values.propertyType).toBe("  A bespoke live/work place  ");
  });

  it("requires review of a known cross-category subtype without changing it", () => {
    const values = { ...context, category: "industrial" };
    expect(validatePublicationContext(values)).toMatchObject({
      valid: false,
      review: true,
      field: "propertyType",
    });
    expect(values.propertyType).toBe("house");
    expect(
      validatePublicationContext({ ...values, propertyType: "warehouse" })
        .valid,
    ).toBe(true);
    expect(
      validatePublicationContext({ ...values, category: "residential" }).valid,
    ).toBe(true);
  });

  it("shows no optional fields before category and hides undecided conditions", () => {
    expect(keys({})).toEqual([]);
    expect(keys({ category: "industrial" })).not.toContain("temperature_min");
    expect(keys(context)).not.toContain("shared_facilities");
    expect(keys(context)).not.toContain("deposit");
    for (const field of presentedPublicationFields(context))
      expect(field.jurisdictions).toBeUndefined();
    // The encoder's open applicability contract is deliberately unchanged.
    expect(
      applicablePublicationFields({ category: "industrial" }).map(
        (field) => field.key,
      ),
    ).toContain("temperature_min");
  });

  it("uses registered cold-storage and agricultural applicability", () => {
    const industrial = {
      ...context,
      category: "industrial",
      propertyType: "cold-storage",
    };
    expect(keys(industrial)).toContain("temperature_min");
    expect(keys({ ...industrial, propertyType: "warehouse" })).not.toContain(
      "temperature_min",
    );
    const land = { ...context, category: "land", propertyType: "agricultural" };
    expect(keys(land)).toContain("agricultural_tenancy");
    expect(keys(land)).not.toContain("buildable_area");
    expect(keys({ ...land, propertyType: "building-land" })).toContain(
      "buildable_area",
    );
    expect(keys({ ...land, propertyType: "building-land" })).not.toContain(
      "agricultural_tenancy",
    );
  });

  it("requires an explicit dwelling answer even for a student room", () => {
    const room = {
      ...context,
      transaction: "rent",
      propertyType: "student-room",
      jurisdiction: "NL",
    };
    expect(keys(room)).toContain("independent_dwelling");
    expect(keys(room)).not.toContain("shared_facilities");
    expect(keys({ ...room, independent_dwelling: "false" })).toContain(
      "shared_facilities",
    );
    expect(keys({ ...room, independent_dwelling: "true" })).not.toContain(
      "shared_facilities",
    );
    expect(keys(room)).toContain("deposit");
  });
});
