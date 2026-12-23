import { translate } from "./i18n";
import { initBoostFiat } from "./boost-fiat";
import "../assets/css/advertising.css";
import advertisingBoosts from "../partials/advertising-boosts.hbs?raw";

export function renderAdvertising(root: HTMLElement): void {
  root.className = "page-shell advertising-page";
  root.setAttribute("aria-label", "Advertising");
  root.innerHTML = `<header class="advertising-heading">
    <div>
      <p class="eyebrow">Vastgoed.net / Advertising</p>
      <h1>A little more spotlight.</h1>
    </div>
    <p class="advertising-intro">Publish for free. Boost your listing today, or explore upcoming plans for persistent listings.</p>
  </header>
  ${advertisingBoosts}
  <aside class="advertising-notice" aria-labelledby="advertising-status">
    <strong id="advertising-status">Monthly plans coming soon</strong>
    <p>Free publishing is available today. Paid subscriptions, billing, and persistent-listing benefits are not active yet. Registering interest only opens an email; current publishing and retention behavior is unchanged.</p>
  </aside>
  <section class="advertising-plans" aria-labelledby="advertising-plans-title">
    <div class="advertising-section-heading">
      <p class="eyebrow">02 / Monthly plans</p>
      <h2 id="advertising-plans-title">Choose your scale.</h2>
    </div>
    <article class="advertising-plan advertising-free-plan" aria-labelledby="advertising-free-title" data-advertising-tier="free" data-planned-persistence="false" data-planned-featured-credits="0">
      <header>
        <h3 id="advertising-free-title">Free</h3>
        <p class="advertising-price"><strong>&#8364;0</strong> <span>EUR / month</span></p>
      </header>
      <ul class="advertising-free-features">
        <li>Free basic publishing</li>
        <li>No subscription required</li>
        <li>Persistent listings not included</li>
      </ul>
      <a class="button button-secondary advertising-plan-link" href="/dashboard/#editor">Publish for free</a>
    </article>
    <div class="advertising-plan-grid">
      <article class="advertising-plan" aria-labelledby="advertising-starter-title" data-advertising-tier="starter" data-planned-listing-limit="5" data-planned-persistence="true" data-planned-featured-credits="1" data-planned-relay-access="true">
        <header class="advertising-plan-heading">
          <h3 id="advertising-starter-title">Starter</h3>
        </header>
        <p class="advertising-price"><strong>&#8364;5</strong> <span>EUR / month</span></p>
        <ul class="advertising-features">
          <li>5 listings</li>
          <li>Persistent listings</li>
          <li>1 featured credit per month</li>
          <li>Publisher profile</li>
          <li>Standard support</li>
          <li>Relay allowlist access</li>
        </ul>
        <a class="button advertising-plan-link" href="mailto:support@vastgoed.net?subject=Starter%20plan%20interest">Register interest</a>
      </article>
      <article class="advertising-plan advertising-plan-popular" aria-labelledby="advertising-professional-title" data-advertising-tier="professional" data-planned-listing-limit="50" data-planned-persistence="true" data-planned-featured-credits="5" data-planned-relay-access="true">
        <header class="advertising-plan-heading">
          <h3 id="advertising-professional-title">Professional</h3>
          <span class="advertising-popular-label">Most popular</span>
        </header>
        <p class="advertising-price"><strong>&#8364;25</strong> <span>EUR / month</span></p>
        <ul class="advertising-features">
          <li>50 listings</li>
          <li>Persistent listings</li>
          <li>5 featured credits per month</li>
          <li>Enhanced agency branding</li>
          <li>Priority support</li>
          <li>Relay allowlist access</li>
        </ul>
        <a class="button advertising-plan-link" href="mailto:support@vastgoed.net?subject=Professional%20plan%20interest">Register interest</a>
      </article>
      <article class="advertising-plan" aria-labelledby="advertising-premium-title" data-advertising-tier="premium" data-planned-listing-limit="unlimited" data-planned-persistence="true" data-planned-featured-credits="20" data-planned-relay-access="true">
        <header class="advertising-plan-heading">
          <h3 id="advertising-premium-title">Premium</h3>
        </header>
        <p class="advertising-price"><strong>&#8364;100</strong> <span>EUR / month</span></p>
        <ul class="advertising-features">
          <li>Unlimited listings</li>
          <li>Persistent listings</li>
          <li>20 featured credits per month</li>
          <li>Premium agency branding</li>
          <li>Priority support + campaign onboarding</li>
          <li>Relay allowlist access</li>
        </ul>
        <a class="button advertising-plan-link" href="mailto:support@vastgoed.net?subject=Premium%20plan%20interest">Register interest</a>
      </article>
    </div>
    <div class="advertising-plan-notes">
      <div>
        <h3>Seven days in the spotlight.</h3>
        <p>One featured credit promotes one listing for seven days. Eligible listings rotate through available promotional placements; a fixed position is not guaranteed.</p>
      </div>
      <div>
        <h3>Persistence for paid plans.</h3>
        <p>Publish for free, or choose a paid plan for persistent listing storage and relay allowlist access for your publishing identity. These benefits are planned, not active yet. No expiry period for free listings has been set.</p>
      </div>
    </div>
  </section>
  <section class="advertising-campaign" aria-labelledby="advertising-campaign-title">
    <div class="advertising-campaign-copy">
      <p class="eyebrow">03 / Tailored campaigns</p>
      <h2 id="advertising-campaign-title">A bigger project deserves a bigger spotlight.</h2>
      <p>Looking for a custom promotional campaign for your project? Let's create a tailored package for your development, portfolio, or launch.</p>
    </div>
    <div class="advertising-campaign-contact">
      <a class="button" href="mailto:support@vastgoed.net?subject=Custom%20promotional%20campaign">Contact us</a>
      <a class="advertising-email" href="mailto:support@vastgoed.net">support@vastgoed.net</a>
    </div>
  </section>`;
  document
    .querySelector<HTMLElement>(".publish-section")
    ?.setAttribute("hidden", "");
  translate(root);
  initBoostFiat();
}
