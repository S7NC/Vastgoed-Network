import { translate } from "./i18n";

/** Local preview only; Ghost supplies articles and pagination in production. */
export function renderBlog(root: HTMLElement): void {
  root.className = "page-shell guides-page blog-page";
  root.setAttribute("aria-label", "Library");
  document.title = "Library | Vastgoed.net";
  root.innerHTML = `
    <header class="page-heading guides-heading">
      <p class="eyebrow">Stories from the open property network.</p>
      <h1>Library</h1>
      <p class="muted">Guides, ideas, and perspectives on open real estate.</p>
    </header>
    <p class="muted">There are no journal articles published yet.</p>
    <a class="text-link" href="/guides/">Explore our getting-started guide.</a>`;
  document
    .querySelector<HTMLElement>(".publish-section")
    ?.setAttribute("hidden", "");
  translate(root);
}
