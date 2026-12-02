import { describe, expect, it } from "vitest";
import { COUNTRY_CODES, countryChoices, normalizeCountry } from "./countries";

describe("country catalog", () => {
  it("includes all 249 ISO countries, not just authoring jurisdictions", () => {
    expect(COUNTRY_CODES).toHaveLength(249);
    expect(new Set(COUNTRY_CODES).size).toBe(249);
    for (const code of ["NL", "BE", "US", "JP", "AQ"])
      expect(COUNTRY_CODES).toContain(code);
  });
  it.each(["en", "nl", "fr", "de"])(
    "localizes native labels in %s without changing codes",
    (language) => {
      const choices = countryChoices(language);
      const names = new Intl.DisplayNames([language], { type: "region" });
      expect(choices).toHaveLength(249);
      expect(choices.find(([code]) => code === "NL")?.[1]).toBe(names.of("NL"));
      expect(choices.map(([, label]) => label)).toEqual(
        choices
          .map(([, label]) => label)
          .sort((a, b) => a.localeCompare(b, language)),
      );
    },
  );
  it("canonicalizes URLs without dropping unknown historical codes", () => {
    expect(normalizeCountry(" nl ")).toBe("NL");
    expect(normalizeCountry("zz")).toBe("ZZ");
  });
});
