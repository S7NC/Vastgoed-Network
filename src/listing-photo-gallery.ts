import { safeUrl } from "./model";
import { getLanguage, t } from "./i18n";

/** The images textarea remains the only source of truth, including restored drafts. */
export function mountExistingPhotos(form: HTMLFormElement): {
  refresh(): void;
} {
  const images = form.querySelector<HTMLTextAreaElement>(
    'textarea[name="images"]',
  );
  if (!images) return { refresh() {} };

  const section = document.createElement("section");
  section.className = "listing-photo-gallery";
  section.dataset.existingPhotos = "";
  section.setAttribute("aria-label", t("Listing photos"));
  const title = document.createElement("h3");
  title.dataset.i18n = "Listing photos";
  title.textContent = t("Listing photos");
  const note = document.createElement("p");
  note.dataset.i18n =
    "Removing a photo only removes it from this listing. The hosted file is not deleted.";
  note.textContent = t(note.dataset.i18n);
  const list = document.createElement("div");
  list.className = "listing-photo-grid";
  section.append(title, note, list);
  (images.closest("label") ?? images).before(section);

  let previous = "";
  const refresh = () => {
    section.setAttribute("aria-label", t("Listing photos"));
    const entries = images.value
      .split("\n")
      .map((value, line) => ({ value: value.trim(), line }))
      .filter(({ value }) => value);
    const signature = `${getLanguage()}:${JSON.stringify(entries)}`;
    if (signature === previous) return;
    previous = signature;
    section.hidden = entries.length === 0;
    list.replaceChildren();
    entries.forEach(({ value, line }, index) => {
      const card = document.createElement("div");
      card.className = "listing-photo-card";
      const preview = document.createElement("div");
      preview.className = "listing-photo-preview";
      const placeholder = document.createElement("span");
      placeholder.className = "listing-photo-placeholder";
      placeholder.dataset.i18n = "Photo unavailable";
      placeholder.textContent = t("Photo unavailable");
      const url = safeUrl(value);
      if (url) {
        const image = document.createElement("img");
        image.alt = t("Photo {number}", { number: index + 1 });
        image.referrerPolicy = "no-referrer";
        placeholder.hidden = true;
        image.addEventListener(
          "error",
          () => {
            image.hidden = true;
            placeholder.hidden = false;
            placeholder.setAttribute("role", "img");
            placeholder.setAttribute("aria-label", image.alt);
          },
          { once: true },
        );
        image.src = url;
        preview.append(image);
      } else {
        placeholder.setAttribute("role", "img");
        placeholder.setAttribute(
          "aria-label",
          t("Photo {number}", { number: index + 1 }),
        );
      }
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = t("Remove");
      remove.setAttribute(
        "aria-label",
        t("Remove photo {number}", { number: index + 1 }),
      );
      remove.addEventListener("click", () => {
        const lines = images.value.split("\n");
        lines.splice(line, 1);
        images.value = lines.join("\n");
        images.dispatchEvent(new Event("input", { bubbles: true }));
        images.dispatchEvent(new Event("change", { bubbles: true }));
        refresh();
        const buttons = list.querySelectorAll<HTMLButtonElement>("button");
        (buttons[Math.min(index, buttons.length - 1)] ?? images).focus();
      });
      preview.append(placeholder);
      card.append(preview, remove);
      list.append(card);
    });
  };
  const onImagesChanged = (event: Event) => {
    if (event.target === images || event.target === form) refresh();
  };
  form.addEventListener("input", onImagesChanged);
  form.addEventListener("change", onImagesChanged);
  refresh();
  return { refresh };
}
