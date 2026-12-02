# Vastgoed

A Ghost theme and browser-only real estate client powered by Nostr. Ghost hosts the site and editorial guides; listings are signed Nostr events, not Ghost posts. Node.js 22+ and Ghost 5.130+ or 6+ are required.

## Shared Branding And Link Previews

- The house/key mark and favicon are shared with Vastgoed.org, while the wordmark remains `vastgoed.net`. Assets are served locally from `assets/images/`, including the dark/light current-color logo mask, SVG favicon, and 180px touch icon. No logo or font request depends on the other domain.
- The public application templates render their own title, description, canonical, Open Graph and Twitter tags on the server. A 1200 x 630 PNG preview card replaces the stock publication cover and generic tagline. This works for crawlers without JavaScript and contains no invented listing counts or properties.
- Application metadata uses `ghost_head` exclusions for `metadata,social_data,schema`, preserving native integration scripts without competing metadata. This requires a recent helper implementation; the declared minimum is Ghost 5.130. Earlier Ghost 5 releases are not supported by this override.
- Editorial posts, pages and author/tag archives retain their native CMS metadata so per-article SEO and feature images are not overwritten. Set the publication title, description, logo, icon, and social accounts in site settings to match Vastgoed.net as well, particularly for RSS and editorial fallbacks. Remove default social-account handles and avoid injecting a second metadata set through code injection.
- Listing and profile links receive branded application-shell previews, not property-specific server-rendered previews: Nostr content is still fetched in the browser. Individual listing social cards require server-visible listing data in a future integration.
- After deployment, verify the raw page source and `https://vastgoed.net/assets/images/social-preview.png`. Social platforms may retain earlier previews until their cache is refreshed or the URL is re-scraped.
- To regenerate the checked-in PNG assets from the authored SVG and shared favicon, install Playwright Chromium and run `npm run generate:brand`. Normal builds reuse the committed assets and do not require this image-generation step.

## Public Property Search

- Home (`/`) integrates a For sale / For rent toggle, location, and property categories into the hero. Submitting or following Advanced search carries the current selections to `/search/`. The Home showcase independently shows all loaded active properties, including historical listings without transaction/category declarations; these remain neutrally labeled, not guessed to be for sale. Location matches the published location and country, not descriptions.
- Search (`/search/`) opens with expanded filters and results. The map and its tiles are loaded only after choosing **Define search area on map**. Position the map, apply its visible bounds, and return to filters/results with an applied-area indicator and removal control. There is no default map or Split mode. Live counts describe loaded listings, not market-wide inventory.
- Home and Search have independent Grid / List presentation controls. Full-width grids show five columns above 1200px, three up to 1200px, two up to 999px, and one up to 600px. List presentation shows one property per row.
- Results are paginated at a maximum of 24 property cards per page. Page numbers, Previous/Next, and the displayed result range refer to the filtered loaded dataset; fetching more relay data is a separate action. The `p` query parameter supports direct links and browser history, and changing filters or sorting starts at page one. The map continues to show geographically mappable loaded matches, not only the current card page.
- Advanced filters include country, currency, price, bedrooms, and price period. Price ranges require a currency and period; selecting Buy implies one-time pricing. Weekly and monthly rents are never converted or compared as equivalent amounts.
- Free-publishing calls to action open the editor immediately, without an email signup, npub lookup, or extension connection. Vastgoed charges no listing fee; independent relay and media providers may charge for their services.
- The public newsletter signup is on How it works at `/guides/#newsletter`, before the articles, rather than below homepage results. It uses the native confirmed-email membership form. Signed-in members see account preferences, invitation-only/disabled memberships have appropriate alternate states, and local preview explicitly does not create subscriptions. Previous `/#newsletter` links redirect to the new location; dashboard membership access remains available separately.
- Map code is loaded only for views that need it. Broken property photographs fall back to a clearly labeled placeholder rather than substituted sample properties.

## Local Preview

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:5173/` for Home, `/search/` for filters, `/guides/` for how it works, or `/dashboard/#editor` to start a free listing. Vite also supports `?page=dashboard`, `?page=listing&address=...`, and `?page=profile&pubkey=...`. Local preview does not create memberships. Public-key lookup is read-only. Publishing uses a matching extension, an explicitly imported session nsec, or a generated temporary key. Prefer an isolated browser extension over importing a private key into a webpage.

## Sign-In And Dashboard Sessions

- The header Sign In action requests the public key from an installed NIP-07 extension. Refusal remains an error with no automatic private-key fallback. Without an extension, navigation enters `/dashboard/#signin` before presenting a native login dialog with separate private nsec and public npub fields.
- The dashboard is a single-document workspace: listing, editor, profile, settings, and preview navigation do not reload the page. A private-key login is reused for signing listings, changes, deletion requests, profiles, relay metadata, and upload authorizations within that session. Public-key login cannot silently use an installed extension; explicitly select a signer to upgrade.
- Imported secret bytes remain in a private closure, never in URLs, local/session storage, IndexedDB drafts, logs, or network payloads. Logout, identity replacement, leaving the document, or reload destroys the signer. Only public identity restoration data is stored; an imported-key session restores read-only after reload. JavaScript cannot guarantee erasure of immutable strings or protection from compromised same-origin scripts. Avoid shared or untrusted devices and session-recording integrations around the login dialog.

## Property Publication Profile

- New authoring follows the Vastgoed.org `0.2.0-draft` root-listing profile, not an accepted NIP or legal certification. `src/publication-registry.json` pins all 230 field definitions with source, version, and SHA-256 provenance. Sale/rent times land/residential/commercial/industrial produces eight form contexts from that single registry. Specialist fields are grouped into expandable sections; switching contexts retains hidden values locally for review.
- Category and subtype are separate. New profile facts use `['vastgoed', key, value]`, with `vastgoed-schema` and `vastgoed-language` declarations. Standard NIP-99 title, Markdown content, price, location, image, publication time, and lifecycle tags remain standard. Money and fact decimals are serialized as exact canonical strings, with explicit recurrence and area-rate checks.
- Historical ordinary NIP-99 and the shipped legacy schema remain readable. Unrelated edits retain original schema declarations, unknown/future tags, repeated values, and unedited image dimensions; conflicts block republishing rather than silently selecting a value. Imports are not silently upgraded.
- Profile-required facts and supported country/jurisdiction combinations are validated for new authoring. Regional legal duties still require manual review; the registry is not a full legal-rule engine or a compliance certificate. New projects and portfolios are explicitly unavailable until a scoped component editor exists. Imported component/translation data is preserved, not re-authored by the root form.
- The own relay's 64-tag budget includes facts, photographs, preserved data, and pending-media grants. Overflow stops publication with an error; fields are never silently truncated. Photo upload rollout remains independently gated as described below.

## Free Publishing And Keys

1. Enter the property information first, without an email signup. Review which address and contact details will be public. Local drafts and unsigned previews are not network publication.
2. Connect a NIP-07 signer, sign in with an nsec for this dashboard session, or generate a new key. For generated keys, download the recovery `.txt` file and acknowledge that it has been saved before signing the initial public listing. Identity choices preserve the composed listing; existing listings cannot be reassigned to a new key.
3. Wait for the initial listing acknowledgement and read back the current signed version from the Vastgoed relay. New listings start without photographs; information updates preserve existing image tags. Photo selection never uploads automatically. With the pending-media rollout enabled only after backend acceptance, prepare the selected photographs locally, register their public pending hashes in a signed update at the same listing address, wait for acknowledgement and current-version read-back, upload the retained files to Blossom, then sign the final update with validated image references using the same identity. You can finish without photos.

Selected JPEG, PNG, and WebP files are staged locally, with a maximum of twelve photographs of up to 20 MiB each. Preparation resizes and re-encodes images to strip EXIF, then calculates SHA-256 over the exact processed bytes. Those processed Blobs and hashes are retained for registration and upload retries, not re-encoded between attempts. Local drafts can explicitly save the fields, original and processed photo Blobs, hashes, and unresolved signed listing in IndexedDB. Staging is not uploading or backing up to the network.

- Generated keys use `@scure/bip39` with 256 bits of cryptographically random entropy to produce 24 checksum-valid English BIP39 words. `nostr-tools/nip06` derives the Nostr key at `m/44'/1237'/0'/0/0`, account 0, with an empty BIP39 passphrase. The unencrypted recovery file includes the words, derivation information, npub and nsec. Both the words and nsec grant full control; keep the file private and offline. A membership cannot recover it.
- Generated mnemonic/private keys stay in a closure in memory, never in application storage, HTML, relay events, upload requests, or logs. Only the explicit recovery download exports them. Composer signing capability is not restored after reload. To manage listings later, recover using a trusted BIP39/NIP-06 compatible signer with the documented path and empty passphrase, connect an external Nostr extension, or explicitly import the nsec for a new dashboard session.
- Reloading, navigating away, or disconnecting clears the active generated signer. Download URLs are revoked, the key buffer is overwritten, mnemonic references are released, and further signing with that instance is blocked. JavaScript cannot guarantee erasure of immutable strings, internal derivation copies, or downloaded files. Browser-memory signing is more exposed to compromised site scripts than an isolated extension; use a trusted extension for ongoing management.
- Public Blossom uploads require signing authorization and, for generated keys, the confirmed recovery backup. Anonymous photo selection is local, not an unauthenticated public upload. Uploaded photos are public even if the listing update fails or is cancelled. Re-encoding strips EXIF metadata; review visible image content for private information.

### Pending-Media Contract

This documents the frontend integration contract, not a claim that the backend is ready. Keep photo uploads disabled until the deployed relay and Blossom implementation passes staging acceptance.

- An accepted, current, active kind `30402` listing authorizes pending uploads with tags of exactly four fields: `["vastgoed-pending-media", "<lowercase SHA-256 hex>", "<MIME>", "<Unix expiry seconds>"]`. The hash is 64 lowercase hexadecimal characters over the retained processed Blob. MIME must be `image/jpeg`, `image/png`, or `image/webp` and match the actual upload. Hashes must be unique; the contract permits at most 16 pending tags, while the app limits selection to 12 photographs. The relay's total 64-tag limit still applies.
- Pending expiry must be in the future, no later than one hour after the registration event's `created_at`, and no later than the listing's `expiration`, if present. Pending hashes and MIME types are public authorization metadata, not image URLs or gallery entries. The registration update retains the listing address, content, and existing image tags; it does not guess future image URLs.
- Require the Vastgoed relay's `OK` acknowledgement and read back the exact current signed listing version before uploads. Read-back requires actual matching `EOSE` responses for the listing and deletion checks, including kind `5` references to the listing address and selected event ID; timeout, closure, or invalid/bounded-response failures do not count as successful reads. A duplicate `OK` for an obsolete version is insufficient. Re-check the current version and active, unexpired grant before every upload attempt. A changed listing, different signer, expired/revoked grant, or deletion requires review rather than blind retry.
- Still-valid signed events with ambiguous publication outcomes must be retried identically before continuing. For an unresolved photo registration whose pending grants have expired, use **Reconcile expired photo registration** to strictly read back and adopt the current listing for review. Review it before renewing references and uploading; reconciliation retains the prepared bytes/hashes and does not itself renew grants or upload files.
- Blossom receives a raw processed Blob as the `PUT /upload` body, not multipart data, with its MIME in `Content-Type`, its hash in `X-SHA-256`, and `Authorization: Nostr <base64url>` containing the unpadded base64url-encoded UTF-8 JSON signed kind `24242` event. Authorization tags scope it to `t=upload`, `x=<hash>`, `server=<configured host including port if present>`, and a five-minute `expiration`. The signing pubkey must match the listing author. Never send a private key or recovery words.
- Only use an HTTPS URL returned in a successful descriptor whose `sha256`, `size`, and `type` match the retained Blob. Do not construct or guess a URL from a hash. Before signing the final photo update, strictly check the current listing version and deletions again, even if the photos were already uploaded; a newer version is adopted for review rather than overwritten. Publish the final signed update at the same `30402:<author>:<d>` address with validated `image` references and remove completed pending grants; require acknowledgement and current-version read-back again. Uploading alone does not publish the gallery update.
- Upload retries are bounded to three total attempts with a 30-second request timeout. One rejected `401` authorization may be refreshed; network/timeouts and `429`/`503` use bounded backoff. `Retry-After` above 30 seconds stops automatic retry. Error details are capped at 1,024 bytes from the body or 1,024 characters from `X-Reason`. A `403` requires checking the current listing/version grant and signer; `409` requires checking retained bytes/hash; `413`/`415` require a supported size/MIME. Invalid descriptors are rejected, not retried as successful uploads.
- Removing a queued photo, abandoning a draft, or failing the final update does not automatically delete uploaded blobs. Server-side handling of sold/rented/withdrawn listings and kind `5` deletion requests is known not yet implemented and must be tested in staging before rollout. The intended 24-hour cleanup is a server responsibility, not implemented by this frontend; do not promise automatic cleanup or network-wide removal.

## Infrastructure And Privacy

- **Vastgoed Nostr relay:** `wss://relay.vastgoed.net`. The own-relay policy restricts listing and deletion reads and publication to the Vastgoed-operated relay, including public search, author dashboards, listing details and address updates. Publishing requires its acknowledgement; an external relay cannot substitute for it. Custom relays, NIP-65 metadata and relay hints do not broaden listing discovery. Other relays may still supply profile metadata. A valid signature proves key control, not property ownership.
- **Vastgoed Blossom photo host:** `https://blossom.vastgoed.net`. This is the default HTTPS endpoint for public photographs, with signer-authorized uploads. Relay and media services must be deployed and monitored separately; the theme does not bundle them. Verify live authentication, CORS, retention, quotas and availability before launch. Other providers may charge fees or apply different policies.
- **Maps:** `https://tiles.openfreemap.org/styles/positron` provides the OpenFreeMap/OpenStreetMap map style and associated tile requests. Map providers receive ordinary connection information and requests revealing the viewed area.
- **Address lookup:** Nominatim at `https://nominatim.openstreetmap.org/search` is an explicit address-lookup action, not background geocoding while typing. Requesting a lookup sends the entered address to that external provider along with ordinary connection information such as the visitor's IP address. Review the address before sending it; do not send confidential addresses. A lookup does not itself publish a listing, but coordinates included in a signed listing become public.
- The named relay and photo endpoints are promoted on `/guides/#infrastructure` in both Ghost and local preview. Public listings and photographs can be copied by third parties. Deletion requests cannot guarantee removal from every relay, media host, cache or downloaded copy.

## Languages

- The interface supports Dutch, French, German, and English, covering Belgium's three official languages and Dutch for the Netherlands, with English as an international fallback.
- Small inline SVG flag controls appear in the header menu and client sidebar, with native language names for accessibility, keyboard focus, and selected-state feedback. An explicit `?lang=nl`, `?lang=fr`, `?lang=de`, or `?lang=en` takes precedence over the saved preference, then browser languages are used. Regional codes such as `nl-BE`, `nl-NL`, `fr-BE`, and `de-BE` are recognized.
- Selection persists in local storage where available. Internal interface links preserve the chosen language; switching does not reload the page or reset form values, filters, or drafts. Currency, dates, and property facts use the selected locale.
- Publisher-authored titles, descriptions, locations, profiles, and Ghost editorial content are not automatically translated. Original listing text is deliberately preserved. The interface uses local translation catalogs, not a third-party translation service.
- Ghost Portal, confirmation emails, and newsletter content retain Ghost's own language/content configuration. Translating the theme is not automatic translation of Ghost-hosted emails or separately authored publications.

## Dashboard Client

- The dashboard is a dedicated sidebar application, without the public site's marketing hero. Desktop navigation stays on the left; mobile uses a slide-out drawer.
- Enter an npub or connect your extension to open My Listings. Account switching clears the active identity and opens the account selector again.
- Profile and NIP-65 metadata may be fetched from configured metadata relays. Existing kind `30402` listings are fetched by author only from the Vastgoed relay, without requiring a Vastgoed tag or origin. Public search remains restricted to real estate-tagged events on that relay.
- Author lookup requests up to 300 listing events from the own relay. Coverage reports distinguish returned events and failed requests, but empty responses can also represent timeouts or access restrictions; they do not prove complete coverage.
- Select an existing property to open its populated editor. Signed edits keep the author and `d` identifier and require acknowledgement from the Vastgoed relay. Merely entering someone else's npub cannot authorize publishing.
- Preview listing opens a local, unsigned property preview with the same gallery and detail layout as the public page. It does not sign or publish an event, and closing it preserves the editor. Published listing pages show actual event provenance separately from publisher identity and do not claim verified property ownership.
- The Newsletter section at `/dashboard/#email` is accessible without a Nostr identity. It offers membership/newsletter signup, sign-in, or preferences according to the site's enabled, invitation-only, and signed-in states. The original server-rendered form is moved, not cloned, so CMS-bound listeners and form state survive navigation. Public wording is branded Vastgoed/membership, not the underlying CMS. The local preview never sends signup data or pretends to create an account.
- Sidebar sections are directly addressable: `/dashboard/#listings`, `#profile`, `#relays`, `#media`, `#email`, and `#editor`. Drafts remain device-local. Navigating between sections keeps the current form mounted; refresh/account switching reloads it.

## Build And Deploy

```sh
npm run build
npm run check:theme
npm run package
```

`build` type-checks and builds browser assets. `package` also builds and creates `dist/vastgoed.zip`.

Photo uploads default to **OFF** when `VITE_PENDING_MEDIA_ENABLED` is unset or anything other than the exact string `true`. The upload UI is paused, but initial listing publication and listing-information updates remain available. Do not enable production uploads yet: first confirm backend acceptance of the pending-media contract, CORS/authentication, current-version enforcement, and lifecycle/cleanup requirements in staging.

Only after that acceptance is confirmed, explicitly opt in for the relevant environment:

```sh
VITE_PENDING_MEDIA_ENABLED=true npm run dev
VITE_PENDING_MEDIA_ENABLED=true npm run build
VITE_PENDING_MEDIA_ENABLED=true npm run package
```

This is a static Vite build flag, not a runtime Ghost/server toggle. Enabling a deployed theme requires rebuilding and repackaging with the flag and uploading the new ZIP; setting a variable on Ghost after deployment cannot change existing JavaScript. Since `package` rebuilds, pass the flag to that command even if an earlier build used it. Leave it unset for normal production builds until acceptance is complete.

1. Upload and activate `dist/vastgoed.zip` in Ghost Admin's theme settings.
2. Upload the repository's `routes.yaml` separately in Ghost Admin's routing settings. Back up and reconcile existing routes before replacing them.
3. Verify `/` (Home), `/search/`, `/dashboard/`, `/listing/?address=...`, `/profile/?pubkey=...`, and `/guides/` on the deployed site. The updated routing file is required for `/search/`.
   The contact page is at `/contact/` and links to `info@vastgoed.org`; the About page is at `/about/`. Both are linked from the footer. Upload the updated `routes.yaml` to activate these routes on an existing installation; theme deployments alone do not update routes.
4. Configure Ghost Portal and membership separately if offering email signup. Publisher+ uploads require a Ghost hosting plan that permits custom themes; verify current plan capabilities with your host.
5. Configure and monitor the report mailbox `hello@vastgoed.net`, or change the report destination before launching your own deployment. The current report action opens the visitor's email client; there is no server-side report queue.

The public footer contains language and display-currency preferences, saved locally in the browser. Display currencies include EUR, USD, GBP, CHF, and Bitcoin (BTC). Choosing a currency requests public Coinbase exchange rates directly from the browser (no request is made for the default original-currency setting). Rates are cached in memory for up to 15 minutes. Converted prices are estimates shown alongside the original asking price; unavailable conversions fall back to the original. This preference does not change published prices, search currency filters, or payment terms.

### Production Acceptance

The generated theme ZIP is a deployable build, not proof that a hosted installation and third-party providers are configured correctly. Before public launch:

- Confirm the custom domain, HTTPS, theme ZIP, routing file, Ghost publication metadata, and social sharing image on Ghost(Pro).
- Enable and configure Ghost memberships, newsletter sending, consent/privacy information, and unsubscribe behavior. Test a real signup and confirmation email, existing-member preferences, invalid addresses, and error states. Do not describe the newsletter as automated listing alerts; those are not implemented.
- Test real NIP-07 approve/reject flows, listing updates and deletion acknowledgements on the Vastgoed relay, and Blossom authentication, CORS, retention, and quotas. Test map-provider and explicit address-lookup availability from supported browsers and regions.
- The last reported endpoint state was public reachability with a server-side upload `403` gate, not the earlier historical `exe.dev` HTTP Basic-auth `401` blocker. Endpoints were not retested and no live writes were performed during this documentation update. Pending-media support still needs deployment verification and explicit server signoff; public reachability is not acceptance. Permit the relay WebSocket upgrade and Blossom `OPTIONS`/`PUT` requests with `Authorization`, `Content-Type`, and `X-SHA-256` headers from the site's origin; Blossom uses signed Nostr upload authorization, not a VM login prompt.
- In staging, verify pending hash registration, acknowledgement/current-version read-back, exact-byte uploads, descriptor validation, final image references, and rejection of obsolete, expired, inactive, deleted, or wrong-author grants. Sold/rented/withdrawn and kind `5` server lifecycle handling is not yet implemented; require acceptance tests for it and server-owned 24-hour cleanup before enabling uploads. Frontend tests do not establish that these backend requirements are deployed.
- Publish the policies and contact details appropriate to the business, including the privacy implications of public Nostr data, image hosts, relays, and map requests. Confirm the reporting mailbox is monitored.
- Review listings for scams and ownership claims. Neither a valid Nostr signature nor a real estate tag verifies property ownership. There is no central moderation backend in this browser-only release.
- Accept the documented browser-only discovery and listing SEO limitations. Dynamic Nostr listings do not get dedicated server-rendered Ghost metadata, social previews, or a property sitemap automatically.

GitHub Actions runs unit/browser tests, builds the upload ZIP, validates Ghost 5/6 compatibility, and saves the theme artifact. After validation succeeds on `main`, the deployment job downloads that exact artifact and uploads `dist/vastgoed.zip` using the repository Actions secrets `GHOST_ADMIN_API_URL` and `GHOST_ADMIN_API_KEY`. Pull requests and other branches cannot deploy. Manual workflow runs on `main` can also deploy.

The deployment action uploads the theme but does not activate it. Activate `vastgoed` in the site's theme settings after the first successful deployment. Upload `routes.yaml` separately; theme deployment does not change routing. Never commit the Admin API Key. Live email and provider acceptance checks remain manual.

## Browser Tests

```sh
npx playwright install chromium
npx playwright test
```

`I18N_BROWSER_TESTS=1 npm test` additionally runs the translation engine's opt-in real-DOM regressions. CI enables these after installing Chromium. Full browser coverage also includes language precedence, original-content preservation, localized prices, gallery dialogs, unsigned previews, and Ghost-form listener preservation; mocked forms are not a substitute for hosted Ghost acceptance testing.

Playwright starts its own Vite server on port 5173 without reusing an existing server, explicitly setting `VITE_PENDING_MEDIA_ENABLED=true` to exercise the gated upload flow against mocks. This test-only opt-in is not a recommendation to enable production uploads or proof of backend acceptance. The Chromium tests intercept every `wss://` connection, answer Nostr `REQ` messages with matching signed fixtures and `EOSE`, and acknowledge valid published events with `OK`. A mocked NIP-07 bridge signs using real ephemeral keys in Node, never in page storage. External HTTP requests, including map tiles, are aborted for deterministic runs; a map warning is expected and does not prevent listing search.

Coverage includes npub-only discovery from the own relay, importing an existing own-relay listing without Vastgoed tags, excluding external-only listings despite metadata and hints, signed edits preserving their address, sidebar/hash navigation, account switching, mobile drawer behavior, anonymous access, lost-acknowledgement recovery, profile metadata preservation, local drafts, public search and HTML escaping, and mocked Blossom uploads. Failure traces are retained. These tests do not establish live provider availability, hosted Ghost behavior, real extension permissions, or live upload compatibility.

Run `npm test -- src` for the existing unit tests, restricting Vitest to `src` so it does not collect the Playwright specs. Before release, manually validate a real NIP-07 extension's connect, approve, reject, edit and publish flows; real relay acknowledgements and retrieval; Blossom uploads and CORS; Ghost routes and Portal; and report email delivery.

## Scope And Limits

- The app is browser-only. There is no backend index, server-side identity verification, or verified email-to-npub pairing. Membership cannot sign or manage Nostr listings.
- Drafts are saved only in this browser/device, including guest drafts and explicitly saved photographs. They are not synced and can disappear when browser storage is cleared. Disconnecting does not remove local drafts. Private signing keys are never included in drafts.
- Dashboard lookup public keys may be remembered in tab session storage, not as proof of ownership. Guest-composer signing identities are memory-only; published events still contain their public author key in the ordinary public-event cache. Mutations require a matching explicitly connected extension, imported session signer, or backed-up active generated signer.
- Search is limited discovery, not a global property index. Filters operate only on loaded listings. Public relay retention, access policies, limits, and timeouts can omit properties; an empty response does not prove that none exist.
- The in-memory/browser cache retains up to 5,000 ordinary events; observed deletion requests are retained separately from that cap so old listing copies stay suppressed. Deletions not returned by the own relay can still be missed. Discovery requests up to 150 events per batch and follows at most 80 authors for address updates on that relay. Configured metadata relays do not expand listing discovery. Load more or refresh for additional discovery, without a completeness guarantee.
- The map uses supplied coordinates or supported geohashes and displays up to 300 geographically mappable filtered listings. Map-area filtering applies only to loaded listings, not a geographic relay query.
- Standard NIP-99 `g` geohashes are supported as approximate map locations when explicit coordinates are absent. Pins for these listings represent the geohash cell center, not an exact property address. Profile authoring requires an explicit location-precision declaration when supplying public coordinates; do not treat an approximate published location as an exact address.
- The default relay and Blossom endpoints, map provider, and explicit Nominatim lookup privacy are documented in Infrastructure And Privacy above. Provider availability, fees, compatibility and retention are not guaranteed. Custom session relays affect metadata only; listing discovery and publication always use the Vastgoed relay. No relay, media server or discovery backend is bundled with this theme.
- Listings use NIP-99 kind `30402` with stable `d` identifiers and a `t=real-estate` discovery tag; discovery also recognizes `realestate` and `property`. `location` and active/sold status are NIP-99 fields. Namespaced Vastgoed profile facts and schema/language declarations are optional application extensions. The older `vastgoed_schema`, `transaction`, and `property_type` conventions remain readable for shipped historical listings. Other clients may interpret or omit extensions differently.
- Descriptions, including Markdown, are currently rendered as plain text intentionally for safety. Arbitrary HTML is not rendered.
- Listings, profiles, contact details, images, and exact coordinates are public. A signature proves control of a key, not property ownership or a trustworthy seller. Deletion requests cannot guarantee network-wide removal. Verify publishers and properties independently.
