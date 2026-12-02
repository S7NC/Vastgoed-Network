// ISO 3166-1 alpha-2, independent of the countries supported for authoring.
export const COUNTRY_CODES =
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW".split(
    " ",
  );

export function normalizeCountry(value: string): string {
  return value.trim().toUpperCase();
}

export function countryChoices(language = "en"): [string, string][] {
  const names = new Intl.DisplayNames([language], { type: "region" });
  return COUNTRY_CODES.map((code): [string, string] => [
    code,
    names.of(code) ?? code,
  ]).sort((a, b) => a[1].localeCompare(b[1], language));
}

/** Native labels are protected from the page's general text translator. */
export function populateCountrySelect(
  select: HTMLSelectElement,
  language: string,
  emptyLabel: string,
  value = select.value,
  codes = COUNTRY_CODES,
) {
  const selected = normalizeCountry(value);
  const choices = countryChoices(language).filter(([code]) =>
    codes.includes(code),
  );
  if (selected && !choices.some(([code]) => code === selected))
    choices.push([selected, selected]);
  select.replaceChildren(
    ...[["", emptyLabel], ...choices].map(([code, label]) => {
      const option = new Option(label, code, false, code === selected);
      option.dataset.userContent = "";
      return option;
    }),
  );
  select.value = selected;
}
