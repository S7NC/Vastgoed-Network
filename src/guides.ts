import { translate } from "./i18n";
import publishingModels from "../partials/publishing-models.hbs?raw";

/** Local preview only; Ghost renders its own static guide template. */
export function renderGuides(root: HTMLElement): void {
  const newsletter = document.querySelector<HTMLElement>("#newsletter");
  root.classList.remove("property-search");
  root.classList.add("guides-page", "how-it-works");
  root.setAttribute("aria-label", "How Vastgoed works");
  root.innerHTML = `
    <header class="page-heading guides-heading">
      <p class="eyebrow">An open property network</p>
      <h1>How Vastgoed works</h1>
      <p class="muted">Find your next place. Share your property for free. Keep control of your publishing identity.</p>
      <div class="actions"><a class="button" href="/dashboard/#editor">Publish for free</a><a class="text-link" href="/">Explore properties</a></div>
    </header>
    ${publishingModels}
    <ol class="how-steps" aria-label="Getting started">
      <li><span class="eyebrow">01 / Property</span><h2>Start with your property</h2><p>Enter your property information without an email signup. Review the address and public contact details. Drafts and previews are local, not published to the network.</p></li>
      <li><span class="eyebrow">02 / Identity</span><h2>Back up, then publish</h2><p>Generate a new key or connect a Nostr signer. For a generated key, download and confirm the recovery file containing 24 recovery words and your nsec before signing your initial public listing. Keep it private: Vastgoed cannot recover it.</p></li>
      <li><span class="eyebrow">03 / Photos</span><h2>Add photos and update</h2><p>After the initial listing, upload your photographs to Blossom, then sign an update with the same identity. Uploads are public even if the listing update fails. Local photo previews are not uploads or backups.</p></li>
    </ol>
    <section class="how-network" id="infrastructure" aria-labelledby="how-network-title">
      <p class="eyebrow">Built on Nostr and Blossom</p><h2 id="how-network-title">Vastgoed infrastructure</h2>
      <p>Your keys, our infrastructure. Vastgoed operates the default listing relay and photo host. Your key signs your listings; the relay distributes them and Blossom stores public photographs.</p>
      <dl class="how-endpoints">
        <div><dt>Vastgoed Nostr relay</dt><dd><code>wss://relay.vastgoed.net</code></dd><dd>Public listing discovery and signed publishing.</dd></div>
        <div><dt>Vastgoed Blossom photo host</dt><dd><a href="https://blossom.vastgoed.net">https://blossom.vastgoed.net</a></dd><dd>Public photo uploads with signer authorization.</dd></div>
      </dl>
      <p>Listings are read and published only through the Vastgoed relay. Other relays may supply profile metadata, and you can choose another photo host. Keep the same identity to manage your listings. Provider availability, retention and fees depend on their policies; deletion cannot guarantee removal of public copies everywhere.</p>
      <div class="actions"><a class="text-link" href="/dashboard/#relays">Relay settings</a><a class="text-link" href="/dashboard/#media">Photo hosting settings</a></div>
    </section>
    <section class="how-faq" aria-labelledby="how-faq-title"><h2 id="how-faq-title">Before you publish</h2>
      <details><summary>Do I need an email account to publish?</summary><p>No. Publishing uses a Nostr identity, not an email membership. The email list is optional and cannot sign or manage your listings.</p></details>
      <details><summary>Who controls my listings?</summary><p>The publishing key is your authority to sign updates. Protect it and keep a secure backup. Vastgoed cannot recover a lost private key, and removing a listing does not guarantee that every relay or third party removes its copies.</p></details>
      <details><summary>What happens to my photographs?</summary><p>Staging a photograph locally is not the same as uploading it. Published media is public. Review photographs for visible personal information before uploading to your chosen media host.</p></details>
      <details><summary>How can I receive the Vastgoed edit?</summary><p>Subscribe to the optional email list on the live Vastgoed site. Local preview does not create a subscription. Your membership is separate from your Nostr identity.</p><a class="text-link" href="/guides/#newsletter">Email list</a></details>
    </section>`;
  if (newsletter) {
    root.append(newsletter);
    newsletter.hidden = false;
    if (location.hash === "#newsletter")
      requestAnimationFrame(() => newsletter.scrollIntoView());
  }
  const publishing = document.querySelector<HTMLElement>(".publish-section");
  if (publishing) publishing.hidden = true;
  translate(root);
}
