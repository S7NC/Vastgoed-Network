import { nip19 } from "nostr-tools";
import { getLocale, t } from "./i18n";
import { PUBLICATION_FIELDS } from "./publication-fields";

export interface PublicationReviewOptions {
  /** Encoded event tags, never raw form values. */
  tags: string[][];
  content: string;
  /** Public hex key only; this module never accesses signer state. */
  pubkey: string;
  /** When true, tags/content/pubkey MUST come from the exact pending signed event. */
  pending: boolean;
  /** Selected local files, not image tags already included in the event. */
  photoCount: number;
  /** True for the first publication, false for an update. */
  initial: boolean;
}

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );

/** Pure HTML rendering. Publisher text is literal and excluded from UI translation. */
export function reviewMarkup(options: PublicationReviewOptions): string {
  const { tags, content, pubkey, pending, photoCount, initial } = options;
  const text = (source: string) => escape(t(source));
  const literal = (value: string) =>
    `<span data-user-content>${escape(value)}</span>`;
  const tag = (name: string) => tags.find((entry) => entry[0] === name)?.[1];
  const aliases: Record<string, string> = {
    subtype: "property_type",
    living_area: "area",
  };
  const facts = (key: string): string[] => {
    const canonical = tags.filter(
      (entry) => entry[0] === "vastgoed" && entry[1] === key,
    );
    // Presence, not truthiness, determines precedence, including empty facts.
    if (canonical.length) return canonical.map((entry) => entry[2] ?? "");
    const legacy = tag(aliases[key] ?? key);
    return legacy === undefined ? [] : [legacy];
  };
  const row = (label: string, values: string[]) =>
    values.length
      ? `<div><dt>${text(label)}</dt><dd>${values.map(literal).join("<br>")}</dd></div>`
      : "";
  const price = tags.find((entry) => entry[0] === "price");
  const currency = price?.[2] ?? tag("currency");
  const frequency = price?.[3] ?? tag("frequency");
  const frequencies: Record<string, string> = {
    hour: "Per hour",
    day: "Per day",
    week: "Per week",
    month: "Per month",
    year: "Per year",
  };
  const priceRow = price
    ? `<div><dt>${text("Price")}</dt><dd>${literal([price[1] ?? "", currency ?? ""].filter(Boolean).join(" "))}${frequency ? ` <span>${frequencies[frequency] ? text(frequencies[frequency]) : literal(frequency)}</span>` : ""}</dd></div>`
    : "";
  let identity = text("Not selected yet");
  if (/^[a-f0-9]{64}$/i.test(pubkey)) {
    const npub = nip19.npubEncode(pubkey.toLowerCase());
    identity = `<span data-user-content title="${npub}">${npub.slice(0, 12)}...${npub.slice(-8)}</span>`;
  }
  const primaryKeys = new Set([
    "transaction",
    "category",
    "subtype",
    "country",
    "street",
    "house_number",
    "unit",
    "postal_code",
    "municipality",
    "latitude",
    "longitude",
  ]);
  const primary = PUBLICATION_FIELDS.filter((field) =>
    primaryKeys.has(field.key),
  )
    .map((field) => row(field.label, facts(field.key)))
    .join("");
  const additional = PUBLICATION_FIELDS.filter(
    (field) => !primaryKeys.has(field.key),
  )
    .map((field) =>
      row(
        field.unit ? `${field.label} (${field.unit})` : field.label,
        facts(field.key),
      ),
    )
    .join("");
  const count = (value: number) =>
    new Intl.NumberFormat(getLocale()).format(value);
  const includedImages = tags.filter(
    (entry) => entry[0] === "image" && entry[1],
  ).length;
  const selectedPhotos =
    Number.isSafeInteger(photoCount) && photoCount > 0 ? photoCount : 0;

  return `<section class="publication-review" aria-labelledby="publication-review-title">
    <header><h3 id="publication-review-title">${text(initial ? "Review public listing" : "Review public update")}</h3><button type="button" data-review-edit>${text("Edit details")}</button></header>
    ${pending ? `<p class="publication-review-pending" role="status">${text("Retry the exact signed version. This summary shows the pending signed listing, not unsaved form changes.")}</p>` : ""}
    <dl class="publication-review-grid">
      ${row("Title", tag("title") === undefined ? [] : [tag("title")!])}
      ${row("Public location", tag("location") === undefined ? [] : [tag("location")!])}
      ${priceRow}${primary}
      <div><dt>${text("Publishing identity")}</dt><dd>${identity}</dd></div>
      <div><dt>${text("Images included in this version")}</dt><dd data-user-content>${count(includedImages)}</dd></div>
      <div><dt>${text("Selected local photos (not yet included)")}</dt><dd data-user-content>${count(selectedPhotos)}</dd></div>
    </dl>
    <p class="publication-review-warning">${text("Your address and confirmed map location will be public.")}</p>
    <p class="publication-review-note">${text("Publishing makes the listing public immediately. Selected photos are added after publication is acknowledged.")}</p>
    <details><summary>${text("Public description and additional facts")}</summary>
      ${tag("summary") === undefined ? "" : `<h4>${text("Summary")}</h4><p class="publication-review-literal" data-user-content>${escape(tag("summary")!)}</p>`}
      <h4>${text("Description")}</h4><p class="publication-review-literal" data-user-content>${escape(content)}</p>
      ${additional ? `<h4>${text("Additional public facts")}</h4><dl class="publication-review-grid">${additional}</dl>` : ""}
    </details>
  </section>`;
}

/** Replaces the review only; the caller attaches data-review-edit after rendering. */
export function renderPublicationReview(
  root: HTMLElement,
  options: PublicationReviewOptions,
): void {
  root.innerHTML = reviewMarkup(options);
}
