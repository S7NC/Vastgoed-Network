import { translate } from "./i18n";

export function renderAbout(root: HTMLElement): void {
  root.className = "page-shell contact-page";
  root.setAttribute("aria-label", "About Vastgoed");
  root.innerHTML = `<section class="contact-panel" aria-labelledby="about-title">
    <p class="eyebrow">About Vastgoed</p>
    <h1 id="about-title">Property, without borders.</h1>
    <p class="contact-description">Vastgoed is an independent real estate network where anyone can publish property listings and search for property for free.</p>
    <p class="contact-description">Connect directly with the publisher of a listing to ask questions, arrange a viewing, or discuss the next steps.</p>
    <p class="contact-description">Listings are public, digitally signed events on Nostr, an open communication protocol. A signature links a listing to its publishing key; it does not verify the publisher's identity, property ownership, or the accuracy of the listing. Always make your own checks before making a commitment.</p>
    <a class="text-link" href="/guides/#how-faq-title">FAQ</a>
    <a class="text-link" href="/search/">Back to property search</a>
  </section>`;
  document
    .querySelector<HTMLElement>(".publish-section")
    ?.setAttribute("hidden", "");
  translate(root);
}
