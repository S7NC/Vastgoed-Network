import pinned from "./publication-registry.json";

export type Condition = {
  field: string;
  op: string;
  value?: string | string[];
};

export interface PublicationField {
  key: string;
  label: string;
  group: string;
  type: string;
  options?: string[];
  categories?: string[];
  transaction?: string;
  jurisdictions?: string[];
  appliesWhen?: Condition;
  repeat?: boolean;
  requiredByProfile: boolean;
  minimum?: string;
  maximum?: string;
  unit?: string;
}

export const PUBLICATION_FIELDS = pinned.fields as PublicationField[];

const aliases: Record<string, string> = {
  subtype: "propertyType",
  living_area: "area",
};
export const controlName = (key: string) => aliases[key] ?? key;
export const valueOf = (values: Record<string, string>, key: string) =>
  values[controlName(key)] ?? "";

export function applicablePublicationFields(
  values: Record<string, string>,
): PublicationField[] {
  return PUBLICATION_FIELDS.filter((field) => {
    if (
      field.categories &&
      values.category &&
      !field.categories.includes(values.category)
    )
      return false;
    if (
      field.transaction &&
      values.transaction &&
      field.transaction !== values.transaction
    )
      return false;
    if (
      field.jurisdictions &&
      values.jurisdiction &&
      !field.jurisdictions.includes(values.jurisdiction)
    )
      return false;
    const condition = field.appliesWhen;
    if (!condition) return true;
    const deciding = valueOf(values, condition.field);
    // Undecided applicability is visible, never treated as an exemption.
    if (!deciding) return true;
    return condition.op === "eq"
      ? deciding === condition.value
      : condition.op === "in"
        ? (condition.value as string[]).includes(deciding)
        : true;
  });
}
