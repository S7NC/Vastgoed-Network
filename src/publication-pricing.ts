import type { Event as NostrEvent } from "nostr-tools";
import { getLanguage, t } from "./i18n";

const text = t;

/** Intl currency formatting accepts invented codes too; use the actual currency list. */
export function isPublicationCurrency(value: string): boolean {
  return value === "BTC" || Intl.supportedValuesOf("currency").includes(value);
}

/** Call after profile mount. Refresh reads canonical values, including hydrated drafts. */
export function mountPublicationPricing(
  form: HTMLFormElement,
  original: NostrEvent | null,
): { refresh(): void } {
  type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const get = (name: string) => {
    const item = form.elements.namedItem(name);
    return item instanceof HTMLInputElement ||
      item instanceof HTMLSelectElement ||
      item instanceof HTMLTextAreaElement
      ? item
      : null;
  };
  const amount = get("price"),
    mode = get("price_mode"),
    basis = get("price_basis");
  // Legacy editors do not have profile price controls.
  if (!amount || !(mode instanceof HTMLSelectElement) || !basis)
    return { refresh() {} };
  const currency = get("currency"),
    frequency = get("frequency");
  if (currency instanceof HTMLSelectElement) {
    if (![...currency.options].some((option) => option.value === ""))
      currency.add(new Option(t("Choose currency"), ""), 0);
    const names = new Intl.DisplayNames([getLanguage()], { type: "currency" });
    for (const option of currency.options) {
      option.value = option.value;
      if (isPublicationCurrency(option.value))
        option.textContent =
          option.value === "BTC"
            ? "Bitcoin (BTC)"
            : `${names.of(option.value)} (${option.value})`;
      else if (option.value) option.disabled = option.value !== currency.value;
    }
  }
  const section = document.createElement("section");
  section.className = "publication-pricing";
  section.dataset.publicationPricing = "";
  const title = document.createElement("h3");
  title.textContent = t("Price");
  section.append(title);
  (amount.closest("label") ?? amount).before(section);
  const caption = (control: Control | null, labelText: string) => {
    const label = control?.closest("label");
    if (!label) return;
    // Replace caption text only, not the canonical control or any error/hint nodes.
    for (const node of [...label.childNodes])
      if (node.nodeType === Node.TEXT_NODE) node.remove();
    label.prepend(document.createTextNode(labelText));
  };
  const modeLabel = mode.closest<HTMLElement>("label") ?? mode;
  section.append(modeLabel);
  const hint = document.createElement("p");
  hint.className = "publication-pricing-hint";
  section.append(hint);
  const row = document.createElement("div");
  row.className = "publication-pricing-amount";
  section.append(row);
  for (const control of [amount, currency, frequency])
    if (control) row.append(control.closest("label") ?? control);
  section.append(basis.closest("label") ?? basis);
  const review = document.createElement("div");
  review.className = "publication-pricing-review";
  const reviewText = document.createElement("p");
  const action = document.createElement("button");
  action.type = "button";
  review.append(reviewText, action);
  section.append(review);
  const storedNames = [
    "price",
    "currency",
    "frequency",
    "price_basis",
    "rate_amount",
    "rate_area",
  ];
  let saved: Record<string, string> | null = null;
  let previousMode = mode.value;
  let previousPrice = amount.value;
  let previousCurrency = currency?.value ?? "";
  let previousRates = ["frequency", "rate_amount", "rate_area"]
    .map((name) => get(name)?.value ?? "")
    .join("\n");
  let currencyEdited = !original;
  const hasAmounts = () =>
    ["price", "frequency", "price_basis", "rate_amount", "rate_area"].some(
      (name) => !!get(name)?.value,
    );
  const clearAmounts = () => {
    saved = Object.fromEntries(
      storedNames.map((name) => [name, get(name)?.value ?? ""]),
    );
    for (const name of storedNames) {
      const control = get(name);
      if (control) control.value = "";
    }
  };
  const scope = get("offered_scope");
  const scopeHint = document.createElement("p");
  scopeHint.className = "publication-pricing-hint";
  if (scope instanceof HTMLSelectElement)
    (scope.closest("label") ?? scope).after(scopeHint);
  const refresh = () => {
    const switched = mode.value !== previousMode;
    const rates = ["frequency", "rate_amount", "rate_area"]
      .map((name) => get(name)?.value ?? "")
      .join("\n");
    if (switched && mode.value !== "on-request") saved = null;
    if (mode.value === "on-request" && hasAmounts() && (switched || !original))
      clearAmounts();
    // A draft hydration is not a request to restore this session's saved amounts.
    if (
      (amount.value !== previousPrice ||
        (currency?.value ?? "") !== previousCurrency ||
        switched ||
        rates !== previousRates) &&
      mode.value !== "on-request"
    )
      basis.value = amount.value !== "" ? "total" : "";
    if (!original && mode.value !== "on-request")
      basis.value = amount.value !== "" ? "total" : "";
    currencyEdited ||=
      (currency?.value ?? "") !== previousCurrency ||
      amount.value !== previousPrice;
    const request = mode.value === "on-request";
    const retained = request && hasAmounts();
    const saleRecurrence =
      !request && get("transaction")?.value === "sale" && !!frequency?.value;
    title.textContent = t("Price");
    caption(mode, text("Price display"));
    caption(amount, t("Price"));
    caption(currency, t("Currency"));
    caption(frequency, text("Rental period"));
    const labels: Record<string, string> = {
      "": "Choose how to show the price",
      fixed: "Show price",
      "on-request": "Price on request",
      from: "From",
      "offers-from": "Offers from",
      auction: "Auction",
    };
    for (const option of mode.options)
      if (Object.hasOwn(labels, option.value))
        option.textContent = text(labels[option.value]);
    modeLabel.hidden = false;
    (basis.closest<HTMLElement>("label") ?? basis).hidden = true;
    row.hidden = request && !retained;
    if (frequency)
      (frequency.closest<HTMLElement>("label") ?? frequency).hidden =
        !retained &&
        !saleRecurrence &&
        (request || get("transaction")?.value !== "rent");
    hint.textContent = text(
      "Choosing price on request clears the amount, rental period and area rates. Switching back restores them during this session.",
    );
    review.hidden = !retained && !saleRecurrence;
    reviewText.textContent = text(
      retained
        ? "Review the retained amounts before using price on request."
        : "Review the rental period before selling.",
    );
    action.textContent = text(
      retained
        ? "Clear amounts and use price on request"
        : "Use a one-time price",
    );
    if (currency)
      currency.setCustomValidity(
        !request &&
          currencyEdited &&
          (amount.value !== "" || currency.value !== "") &&
          !isPublicationCurrency(currency.value)
          ? text("Choose a valid ISO currency or Bitcoin (BTC).")
          : "",
      );
    if (scope instanceof HTMLSelectElement) {
      for (const option of scope.options)
        if (["project", "portfolio"].includes(option.value))
          option.disabled = option.value !== scope.value;
      scopeHint.textContent = text(
        "Project and portfolio editing requires a dedicated editor. Existing imported values are preserved.",
      );
    }
    previousMode = mode.value;
    previousPrice = amount.value;
    previousCurrency = currency?.value ?? "";
    previousRates = ["frequency", "rate_amount", "rate_area"]
      .map((name) => get(name)?.value ?? "")
      .join("\n");
  };
  mode.addEventListener("change", () => {
    if (previousMode === "on-request" && mode.value !== "on-request" && saved) {
      for (const [name, value] of Object.entries(saved)) {
        const control = get(name);
        if (control) control.value = value;
      }
      saved = null;
    }
  });
  action.addEventListener("click", () => {
    if (mode.value === "on-request") clearAmounts();
    else if (frequency) frequency.value = "";
    refresh();
    form.dispatchEvent(new window.Event("change", { bubbles: true }));
  });
  form.addEventListener("input", (event) => {
    if (event.target !== mode) refresh();
  });
  form.addEventListener("change", refresh);
  // Mounting must not rewrite any imported pricing, even inconsistent future data.
  if (!original && mode.value === "" && amount.value !== "")
    basis.value = "total";
  refresh();
  return { refresh };
}
