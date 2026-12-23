import { getCurrency, lookupConversion } from "./currency";
import { getLocale, t } from "./i18n";

const selector =
  "#main-content > main.advertising-page > #listing-boosts [data-boost-fiat]";
let mounted = false;
let generation = 0;
let selection = "";
let expiry: ReturnType<typeof setTimeout> | undefined;

async function refresh(force = false): Promise<void> {
  const outputs = [...document.querySelectorAll<HTMLElement>(selector)];
  if (!outputs.length) return;
  const preference = getCurrency();
  const locale = getLocale();
  const next = `${preference}:${locale}`;
  if (!force && selection === next) return;
  selection = next;
  const current = ++generation;
  clearTimeout(expiry);
  const currency = !preference || preference === "BTC" ? "EUR" : preference;
  const estimates = await Promise.all(
    outputs.map(async (output) => {
      output.textContent = t("Loading fiat estimate...");
      const sats = Number(
        output.closest<HTMLElement>("[data-boost-sats]")?.dataset.boostSats,
      );
      const estimate =
        Number.isFinite(sats) && sats > 0
          ? await lookupConversion(sats / 100_000_000, "BTC", currency)
          : null;
      return { output, estimate };
    }),
  );
  if (generation !== current) return;
  let expiresAt = Infinity;
  for (const { output, estimate } of estimates) {
    if (!output.isConnected) continue;
    if (!estimate || estimate.expiresAt <= Date.now()) {
      output.textContent = t("Fiat estimate unavailable");
      continue;
    }
    const price = new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      // Significant digits keep even sub-cent positive estimates visibly nonzero.
      ...(estimate.value < 0.01
        ? { maximumSignificantDigits: 2 }
        : { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
    }).format(estimate.value);
    output.textContent = t("Approximately {price}", { price });
    expiresAt = Math.min(expiresAt, estimate.expiresAt);
  }
  if (Number.isFinite(expiresAt)) {
    expiry = setTimeout(
      () => void refresh(true),
      Math.max(0, expiresAt - Date.now()),
    );
  }
}

/** Explicit mounts for Ghost and preview markup; no observer or requests elsewhere. */
export function initBoostFiat(): void {
  if (!document.querySelector(selector)) return;
  if (!mounted) {
    mounted = true;
    window.addEventListener("vastgoed:currencychange", () => void refresh());
    window.addEventListener("vastgoed:languagechange", () => void refresh());
    window.addEventListener("online", () => void refresh(true));
  }
  void refresh(true);
}
