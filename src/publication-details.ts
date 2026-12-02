import type { Event as NostrEvent } from "nostr-tools";
import { t } from "./i18n";
import { languageCatalog } from "./languages";

/** English source strings for the application's translation dictionaries. */
export const PUBLICATION_DETAILS_STRINGS = [
  "Availability",
  "Available",
  "Under offer",
  "Reserved",
  "Sold",
  "Let",
  "Withdrawn",
  "Choose availability",
  "Review conflicting availability values before changing them.",
  "Publication language",
  "Choose a language",
  "Other language or regional variant",
  "Custom publication language",
  "The language used in your listing, not the language of this page.",
  "Enter your language or regional variant, for example es-AR.",
] as const;

const statuses: Record<string, string> = {
  available: "active",
  "under-offer": "active",
  reserved: "active",
  sold: "sold",
  let: "rented",
  withdrawn: "withdrawn",
};
const availabilityLabels = [
  "Available",
  "Under offer",
  "Reserved",
  "Sold",
  "Let",
  "Withdrawn",
];

/** Mount after publication controls. Refresh only reads canonical hydrated values. */
export function mountPublicationDetails(
  form: HTMLFormElement,
  original: NostrEvent | null,
): { refresh(): void } {
  const status = form.elements.namedItem("status");
  const availability = form.elements.namedItem("availability");
  const language = form.elements.namedItem("publicationLanguage");
  const refreshers: (() => void)[] = [];
  const root = document.createElement("section");
  root.className = "publication-details";
  root.dataset.publicationDetails = "";
  const own = (control: HTMLElement, parent: HTMLElement) => {
    const wrapper = control.closest<HTMLElement>("label") ?? control;
    if (!root.isConnected) wrapper.before(root);
    parent.append(wrapper);
    wrapper.hidden = true;
    control.hidden = true;
  };
  const field = (parent: HTMLElement, control: HTMLElement) => {
    const label = document.createElement("label");
    label.className = "field";
    const caption = document.createElement("span");
    label.append(caption, control);
    parent.append(label);
    return { label, caption };
  };

  if (
    status instanceof HTMLSelectElement &&
    availability instanceof HTMLSelectElement
  ) {
    const group = document.createElement("div");
    group.className = "publication-availability";
    own(status, group);
    own(availability, group);
    root.append(group);
    // Normally the profile mount has already retained unknown imported options.
    for (const [control, raw] of [
      [status, original?.tags.find((tag) => tag[0] === "status")?.[1]],
      [
        availability,
        original?.tags.find(
          (tag) => tag[0] === "vastgoed" && tag[1] === "availability",
        )?.[2],
      ],
    ] as const) {
      if (
        raw !== undefined &&
        ![...control.options].some((option) => option.value === raw)
      ) {
        const option = new Option(raw, raw);
        option.dataset.userContent = "";
        control.add(option);
        control.value = raw;
      }
    }
    const picker = document.createElement("select");
    picker.dataset.publicationAvailability = "";
    picker.add(new Option("", ""));
    for (const value of Object.keys(statuses))
      picker.add(new Option("", value));
    const { caption } = field(group, picker);
    const review = document.createElement("p");
    review.className = "publication-details-hint";
    review.dataset.publicationAvailabilityReview = "";
    review.setAttribute("role", "status");
    group.append(review);
    const refreshAvailability = () => {
      const detailed = availability.value;
      const fallback: Record<string, string> = {
        active: "available",
        sold: "sold",
        rented: "let",
        withdrawn: "withdrawn",
      };
      const conflict = detailed
        ? !Object.hasOwn(statuses, detailed) ||
          statuses[detailed] !== status.value
        : !Object.hasOwn(fallback, status.value);
      picker.value = conflict ? "" : detailed || fallback[status.value];
      caption.textContent = t("Availability");
      picker.options[0].textContent = t("Choose availability");
      availabilityLabels.forEach((label, index) => {
        picker.options[index + 1].textContent = t(label);
      });
      review.textContent = t(
        "Review conflicting availability values before changing them.",
      );
      review.hidden = !conflict;
    };
    const commit = () => {
      if (!Object.hasOwn(statuses, picker.value)) return;
      availability.value = picker.value;
      status.value = statuses[picker.value];
    };
    // Native selects emit input before change; commit before ancestor refreshes.
    picker.addEventListener("input", commit);
    picker.addEventListener("change", () => {
      commit();
      status.dispatchEvent(new window.Event("change", { bubbles: true }));
      refreshAvailability();
    });
    refreshers.push(refreshAvailability);
  }

  if (language instanceof HTMLInputElement) {
    const group = document.createElement("div");
    group.className = "publication-language";
    own(language, group);
    root.append(group);
    const picker = document.createElement("select");
    picker.dataset.publicationLanguage = "";
    picker.add(new Option("", ""));
    for (const [value, metadata] of Object.entries(languageCatalog)) {
      const option = new Option(metadata.nativeName, value);
      option.dataset.userContent = "";
      option.dir = metadata.dir;
      picker.add(option);
    }
    picker.add(new Option("", "__custom__"));
    const { caption } = field(group, picker);
    const hint = document.createElement("p");
    hint.className = "publication-details-hint";
    group.append(hint);
    const custom = document.createElement("input");
    custom.type = "text";
    custom.dataset.customPublicationLanguage = "";
    custom.autocomplete = "off";
    custom.spellcheck = false;
    const customField = field(group, custom);
    let customMode =
      !Object.hasOwn(languageCatalog, language.value) && language.value !== "";
    let previous = language.value;
    const refreshLanguage = () => {
      if (language.value !== previous) {
        customMode =
          language.value !== "" &&
          !Object.hasOwn(languageCatalog, language.value);
        previous = language.value;
      }
      picker.value = customMode ? "__custom__" : language.value;
      if (customMode) custom.value = language.value;
      customField.label.hidden = !customMode;
      caption.textContent = t("Publication language");
      picker.options[0].textContent = t("Choose a language");
      picker.options[picker.options.length - 1].textContent = t(
        "Other language or regional variant",
      );
      customField.caption.textContent = t("Custom publication language");
      custom.placeholder = t(
        "Enter your language or regional variant, for example es-AR.",
      );
      hint.textContent = t(
        "The language used in your listing, not the language of this page.",
      );
    };
    const commit = () => {
      customMode = picker.value === "__custom__";
      language.value = customMode ? custom.value : picker.value;
      previous = language.value;
    };
    picker.addEventListener("input", commit);
    picker.addEventListener("change", () => {
      commit();
      language.dispatchEvent(new window.Event("change", { bubbles: true }));
      refreshLanguage();
      if (customMode) custom.focus();
    });
    custom.addEventListener("input", () => {
      language.value = custom.value;
      previous = language.value;
      language.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
    refreshers.push(refreshLanguage);
  }
  const refresh = () => refreshers.forEach((read) => read());
  form.addEventListener("change", (event) => {
    if (
      event.target === form ||
      event.target === status ||
      event.target === availability ||
      event.target === language
    )
      refresh();
  });
  refresh();
  return { refresh };
}
