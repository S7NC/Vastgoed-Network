import { getLocale, t } from "./i18n";
import { formatPriceParts, type Listing } from "./model";
import "../assets/css/prices.css";

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        character
      ]!,
  );

export function renderPrice(listing: Listing, includeFrequency = true): string {
  const { amount, original } = formatPriceParts(
    { ...listing, frequency: "" },
    getLocale(),
  );
  const period =
    includeFrequency && listing.price !== null && listing.frequency
      ? ` / ${t(listing.frequency)}`
      : "";
  const value = listing.price === null ? t("On request") : amount + period;
  const note = original
    ? t("(estimate; original asking price: {price})", {
        price: original + period,
      })
    : null;
  return `<span class="price-display"${note ? " data-price-converted" : ""} data-user-content><span class="price-value">${escape(value)}</span>${note ? ` <small class="price-conversion-note">${escape(note)}</small>` : ""}</span>`;
}
