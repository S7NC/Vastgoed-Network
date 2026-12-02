import pinned from "./publication-registry.json";
import { applicablePublicationFields, valueOf } from "./publication-fields";

type ContextValues = Record<string, string>;

export const humanizePublicationValue = (value: string) => {
  const friendly: Record<string, string> = {
    true: "Yes",
    false: "No",
    NL: "Netherlands",
    BE: "Belgium",
    "BE-VLG": "Flanders",
    "BE-BRU": "Brussels",
    "BE-WAL": "Wallonia",
    "garage-box": "Enclosed garage",
    "indoor-space": "Indoor parking space",
    "outdoor-space": "Outdoor parking space",
    "cold-storage": "Refrigerated storage",
    "student-room": "Student room",
    agricultural: "Agricultural land",
    practice: "Professional practice",
    care: "Care facility",
  };
  const text = friendly[value] ?? value.replace(/[-_]/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

export function subtypeChoices(category: string) {
  return (
    pinned.subtypeCatalogue.categories.find(
      (entry) => entry.category === category,
    )?.subtypes ?? []
  ).map((value) => ({ value, label: humanizePublicationValue(value) }));
}

/** A known subtype from another category needs review; open vocabulary stays intact. */
export function validatePublicationContext(values: ContextValues): {
  valid: boolean;
  field: "transaction" | "category" | "propertyType" | null;
  message: string;
  review: boolean;
} {
  const known = pinned.subtypeCatalogue.categories.some((entry) =>
    entry.subtypes.includes(values.propertyType),
  );
  const review =
    known &&
    !subtypeChoices(values.category).some(
      (choice) => choice.value === values.propertyType,
    );
  let field: "transaction" | "category" | "propertyType" | null = null;
  let message = "";
  if (!["sale", "rent"].includes(values.transaction)) {
    field = "transaction";
    message = "Choose whether this property is for sale or for rent.";
  } else if (
    !pinned.subtypeCatalogue.categories.some(
      (entry) => entry.category === values.category,
    )
  ) {
    field = "category";
    message = "Choose a property category.";
  } else if (review || !values.propertyType?.trim()) {
    field = "propertyType";
    message = review
      ? "Review the property type: choose a type for the new category. Your previous value is preserved."
      : "Choose a property type, or enter a custom type.";
  }
  return { valid: field === null, field, message, review };
}

/** UI policy only. The encoder deliberately keeps undecided applicability open. */
export function presentedPublicationFields(values: ContextValues) {
  if (
    !pinned.subtypeCatalogue.categories.some(
      (entry) => entry.category === values.category,
    )
  )
    return [];
  return applicablePublicationFields(values).filter((field) => {
    if (field.transaction && !values.transaction) return false;
    if (field.jurisdictions && !values.jurisdiction) return false;
    const deciding = field.appliesWhen?.field;
    return !deciding || !!valueOf(values, deciding);
  });
}

const parkingSubtypes = [
  "garage-box",
  "indoor-space",
  "outdoor-space",
  "parking-building",
];

// Presentation recommendations, not requirements or a second applicability registry.
const recommendationRules: {
  category?: string;
  transaction?: string;
  subtypes?: string[];
  exceptSubtypes?: string[];
  fields: string[];
}[] = [
  {
    category: "land",
    exceptSubtypes: parkingSubtypes,
    fields: ["plot_area", "frontage", "road_access", "utilities", "zoning"],
  },
  {
    category: "land",
    subtypes: parkingSubtypes,
    fields: [
      "usable_area",
      "parking_spaces",
      "parking_width",
      "parking_length",
      "parking_clearance",
      "parking_access",
    ],
  },
  {
    category: "residential",
    fields: ["living_area", "bedrooms", "bathrooms", "condition"],
  },
  {
    category: "residential",
    subtypes: ["house", "villa"],
    fields: ["plot_area"],
  },
  {
    category: "residential",
    subtypes: ["apartment", "studio", "penthouse", "duplex", "service-flat"],
    fields: ["floor", "lift"],
  },
  {
    category: "commercial",
    fields: [
      "lettable_area",
      "usable_area",
      "frontage",
      "parking_spaces",
      "occupancy",
      "condition",
    ],
  },
  {
    category: "industrial",
    fields: [
      "warehouse_area",
      "office_area",
      "clear_height",
      "floor_load",
      "overhead_doors",
      "power_capacity",
    ],
  },
  {
    category: "industrial",
    subtypes: ["cold-storage"],
    fields: ["temperature_min", "temperature_max"],
  },
  {
    transaction: "rent",
    fields: [
      "deposit",
      "minimum_lease_months",
      "service_charges",
      "charges_frequency",
      "furnishing",
    ],
  },
];

export function recommendedPublicationFields(values: ContextValues) {
  const recommended = new Set(
    recommendationRules
      .filter(
        (rule) =>
          (!rule.category || rule.category === values.category) &&
          (!rule.transaction || rule.transaction === values.transaction) &&
          (!rule.subtypes || rule.subtypes.includes(values.propertyType)) &&
          !rule.exceptSubtypes?.includes(values.propertyType),
      )
      .flatMap((rule) => rule.fields),
  );
  return presentedPublicationFields(values).filter((field) =>
    recommended.has(field.key),
  );
}
