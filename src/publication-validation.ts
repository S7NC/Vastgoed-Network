import { t } from "./i18n";
import { controlName, PUBLICATION_FIELDS } from "./publication-fields";

export type PublicationError = { field: string | null; message: string };
const messages = {
  required: "Choose or enter {field}.",
  value: "Review {field}: enter a valid value.",
  price: "Enter a price, including zero, or choose Price on request.",
  currency: "Choose a valid currency for the price.",
  recurrence: "Choose a rental period.",
  sale: "Review the rental period and use a one-time price for a sale.",
  request: "Review and clear the retained amounts to use Price on request.",
  rate: "Review the area rates and total price; they must agree exactly after currency rounding.",
  global: "This listing needs review before publishing. Check the original data and resolve conflicting or unsupported information.",
  summary: "Review the listing",
};
function message(key: keyof typeof messages, field = "") {
  return t(messages[key], { field });
}

const standardFields: Record<string, string> = {
  title: "Title",
  description: "Description",
  summary: "Summary",
  location: "Location",
  price: "Price",
  currency: "Currency",
  frequency: "Rental period",
  status: "Status",
  publicationLanguage: "Listing language",
  images: "Images",
};
const fields = new Map([
  ...Object.entries(standardFields),
  ...PUBLICATION_FIELDS.map(
    (field) => [field.key, field.label] as [string, string],
  ),
]);
for (const [key, label] of Object.entries({ country: "Country", jurisdiction: "Region", price_mode: "Price display", charges_frequency: "Charges frequency", location_precision: "Map accuracy" })) fields.set(key, label);
const exact: Record<string, [string | null, keyof typeof messages]> = {
  "Supply a total price, or explicitly select on-request": ["price", "price"],
  "A supplied price requires price_basis=total": ["price", "price"],
  "Currency must be an uppercase three-letter code": ["currency", "currency"],
  "Rent requires an explicit recurrence": ["frequency", "recurrence"],
  "Review rental recurrence before switching to sale": ["frequency", "sale"],
  "On-request mode must omit price and price basis": ["price_mode", "request"],
  "On-request mode must omit price basis and rates": ["price_mode", "request"],
  "Area rates require both rate_amount and rate_area and a total price": [
    "rate_amount",
    "rate",
  ],
  "Area rate times priced area must equal the total after currency round-half-up":
    ["rate_amount", "rate"],
  "rate_area must be positive": ["rate_area", "value"],
  "This currency has no supported rate precision policy; review it or omit structured rates":
    ["rate_amount", "rate"],
  "A valid default BCP 47 publication language is required": [
    "publicationLanguage",
    "value",
  ],
  "Recurring charges require charges_frequency": [
    "charges_frequency",
    "required",
  ],
  "Public coordinates require explicit location_precision": [
    "location_precision",
    "required",
  ],
  "Latitude and longitude must both be provided": ["latitude", "value"],
  "temperature_min must not exceed temperature_max": [
    "temperature_min",
    "value",
  ],
  "Project/portfolio authoring is unavailable: scoped components require a dedicated editor":
    ["offered_scope", "value"],
  "Country and supported jurisdiction must agree; other countries are unavailable for this profile":
    ["jurisdiction", "value"],
};

/** Only complete encoder patterns are recognized. Conflicts never get guessed from substrings. */
export function resolvePublicationError(error: unknown): PublicationError {
  const source =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  const known = Object.hasOwn(exact, source) ? exact[source] : undefined;
  if (known)
    return {
      field: known[0],
      message: message(known[1], t(fields.get(known[0] ?? "") ?? "")),
    };
  const match =
    /^([a-z][a-z0-9_]*) (requires an explicit answer|must not be blank|requires canonical exact (?:decimal|integer) text|is outside its registered range|must be explicitly true or false|has an unsupported value|requires an absolute HTTPS URL without credentials|requires a real Gregorian date|must contain distinct values)$/.exec(
      source,
    );
  if (match && match[0] === source && fields.has(match[1]))
    return {
      field: match[1],
      message: message(
        ["requires an explicit answer", "must not be blank"].includes(match[2])
          ? "required"
          : "value",
        t(fields.get(match[1])!),
      ),
    };
  return { field: null, message: message("global") };
}

const revealers = new WeakMap<
  HTMLFormElement,
  (field: string) => HTMLElement | null | void
>();
let sequence = 0;

export function clearPublicationErrors(form: HTMLFormElement): void {
  for (const error of form.querySelectorAll<HTMLElement>(
    "[data-publication-error]",
  )) {
    if (error.id)
      for (const control of form.querySelectorAll<HTMLElement>(
        "[aria-describedby]",
      )) {
        const ids = (control.getAttribute("aria-describedby") ?? "")
          .split(/\s+/)
          .filter((id) => id && id !== error.id);
        if (ids.length) control.setAttribute("aria-describedby", ids.join(" "));
        else control.removeAttribute("aria-describedby");
      }
    error.remove();
  }
  for (const control of form.querySelectorAll<HTMLElement>(
    "[data-publication-invalid]",
  )) {
    const previous = control.dataset.publicationInvalid;
    if (previous) control.setAttribute("aria-invalid", previous);
    else control.removeAttribute("aria-invalid");
    delete control.dataset.publicationInvalid;
  }
}

function show(
  form: HTMLFormElement,
  result: PublicationError,
): PublicationError {
  let target: HTMLElement | null = null;
  if (result.field) {
    const canonical = form.elements.namedItem(controlName(result.field));
    target = canonical instanceof HTMLElement ? canonical : null;
    const alternate = revealers.get(form)?.(result.field);
    if (alternate) target = alternate;
    if (target instanceof HTMLInputElement && target.type === "hidden")
      target = null;
  }
  if (target) {
    let parent: HTMLElement | null = target;
    while (parent && parent !== form) {
      parent.hidden = false;
      if (parent instanceof HTMLDetailsElement) parent.open = true;
      parent = parent.parentElement;
    }
    if (!("publicationInvalid" in target.dataset))
      target.dataset.publicationInvalid =
        target.getAttribute("aria-invalid") ?? "";
    target.setAttribute("aria-invalid", "true");
    const error = document.createElement("p");
    error.dataset.publicationError = "";
    error.className = "publication-field-error";
    error.id = `publication-error-${++sequence}`;
    error.textContent = result.message;
    target.after(error);
    target.setAttribute(
      "aria-describedby",
      [target.getAttribute("aria-describedby"), error.id]
        .filter(Boolean)
        .join(" "),
    );
  }
  const summary = document.createElement("div");
  summary.dataset.publicationError = "";
  summary.className = "publication-error-summary";
  summary.setAttribute("role", "alert");
  const heading = document.createElement("strong");
  heading.textContent = message("summary");
  const item = document.createElement(target ? "a" : "p");
  item.textContent = result.message;
  if (target && item instanceof HTMLAnchorElement) {
    target.id ||= `publication-field-${++sequence}`;
    item.href = `#${target.id}`;
    item.addEventListener("click", (event) => {
      event.preventDefault();
      target!.focus();
    });
  }
  summary.append(heading, item);
  // Place directly above the outer current details so it is never inside a closed section.
  let details = target?.closest("details");
  while (details?.parentElement?.closest("details"))
    details = details.parentElement.closest("details");
  if (details) details.before(summary);
  else
    (
      target?.closest(
        "[data-publication-pricing], [data-publication-context]",
      ) ?? form.firstElementChild
    )?.before(summary);
  if (!summary.isConnected) form.prepend(summary);
  target?.focus();
  return result;
}

export function revealPublicationError(
  form: HTMLFormElement,
  error: unknown,
): PublicationError {
  return show(form, resolvePublicationError(error));
}

/** Optional callback redirects hidden context controls to the main context UI. */
export function mountPublicationValidation(
  form: HTMLFormElement,
  options: {
    revealContext?: (field: string) => HTMLElement | null | void;
  } = {},
): { destroy(): void } {
  if (options.revealContext) revealers.set(form, options.revealContext);
  const invalid = (event: Event) => {
    const target = event.target;
    if (!(
      target instanceof HTMLInputElement ||
      target instanceof HTMLSelectElement ||
      target instanceof HTMLTextAreaElement
    ))
      return;
    if (
      !fields.has(target.name) &&
      !PUBLICATION_FIELDS.some(
        (field) => controlName(field.key) === target.name,
      )
    )
      return;
    event.preventDefault();
    const label =
      fields.get(target.name) ??
      PUBLICATION_FIELDS.find((field) => controlName(field.key) === target.name)
        ?.label ??
      target.name;
    show(form, {
      field: target.name,
      message: message(
        target.validity.valueMissing ? "required" : "value",
        t(label),
      ),
    });
  };
  form.addEventListener("invalid", invalid, true);
  return {
    destroy() {
      form.removeEventListener("invalid", invalid, true);
      revealers.delete(form);
      clearPublicationErrors(form);
    },
  };
}
