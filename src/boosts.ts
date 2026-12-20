import {
  BOOST_AMOUNT_MSAT,
  BOOST_DEFAULT_RELAYS,
  BOOST_DURATION,
  BOOST_RECIPIENT,
  boostAddress,
  type BoostPlacement,
} from "./boost-protocol";
import { createBoostHistory, type BoostHistory } from "./boost-history";
import type { BoostInvoice } from "./boost-payments";
import type { Listing } from "./model";
import { t, translate } from "./i18n";
import "../assets/css/boosts.css";

export type { BoostPlacement } from "./boost-protocol";
export type BoostConfig = {
  enabled: boolean;
  paymentsEnabled: boolean;
  relays: string[];
};
export interface BoostClient {
  readonly enabled: boolean;
  start(): void;
  dispose(): void;
  placement(address: string): BoostPlacement | null;
  placements(): BoostPlacement[];
  button(listing: Listing): string;
  refreshButtons(): void;
}

const unix = () => Math.floor(Date.now() / 1000);
const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );
const label = (source: string) =>
  `<span data-i18n="${escape(source)}">${escape(t(source))}</span>`;

function relayURL(value: string): string {
  const url = new URL(value);
  if (
    value.length > 512 ||
    url.protocol !== "wss:" ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.hash ||
    url.hostname.toLowerCase().replace(/\.$/, "") === "relay.vastgoed.net"
  )
    throw new Error("Invalid boost relay");
  return url.href.replace(/\/$/, "");
}

function checkedConfig(config: BoostConfig): BoostConfig {
  const enabled = config.enabled === true;
  try {
    if (
      !Array.isArray(config.relays) ||
      !config.relays.length ||
      config.relays.length > 8 ||
      config.relays.some((relay) => typeof relay !== "string")
    )
      throw new Error();
    return {
      enabled,
      paymentsEnabled: config.paymentsEnabled === true,
      relays: [...new Set(config.relays.map(relayURL))],
    };
  } catch {
    return { enabled, paymentsEnabled: false, relays: [] };
  }
}

export function getBoostConfig(
  env: Record<string, unknown> = (
    import.meta as ImportMeta & { env?: Record<string, unknown> }
  ).env ?? {},
): BoostConfig {
  return checkedConfig({
    enabled: env.VITE_BOOSTS_ENABLED !== "false",
    paymentsEnabled: env.VITE_BOOST_PAYMENTS_ENABLED === "true",
    relays:
      env.VITE_BOOST_RELAYS === undefined
        ? [...BOOST_DEFAULT_RELAYS]
        : typeof env.VITE_BOOST_RELAYS === "string"
          ? env.VITE_BOOST_RELAYS.split(/[\s,]+/).filter(Boolean)
          : [],
  });
}

// The payment module validates BOLT11; this is an additional DOM/URI boundary.
const invoiceShape = (value: string) =>
  typeof value === "string" &&
  value.length >= 40 &&
  value.length <= 12000 &&
  /^lnbc[0-9]+[munp]?1[02-9ac-hj-np-z]+$/.test(value);

export function createBoosts(options: {
  onChange: () => void;
  findListing: (address: string) => Listing | undefined;
  checkListing: (address: string) => Promise<Listing | null>;
  isListingVerified: (listing: Listing) => boolean;
  config?: BoostConfig;
}): BoostClient {
  const config = checkedConfig(options.config ?? getBoostConfig());
  const invoices = new Map<string, BoostInvoice>();
  let history: BoostHistory | undefined;
  let started = false;
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let request: AbortController | undefined;
  let refreshing:
    | {
        dialog: HTMLDialogElement;
        address: string;
        invoice: BoostInvoice;
      }
    | undefined;
  let listingStatus: "checking" | "ineligible" | undefined;
  let refreshAt = 0;
  let dialog: HTMLDialogElement | undefined;
  let dialogAddress = "";
  let error = "";
  let returnFocus: HTMLElement | null = null;
  let lastRotation = 0;
  let lastView = JSON.stringify([false, [], []]);
  let generation = 0;
  let snapshot = {
    generation: -1,
    second: NaN,
    ready: false,
    windows: new Map<string, BoostPlacement>(),
  };

  const ready = () =>
    !disposed && config.enabled && started && history?.ready() === true;
  const activeListing = (listing: Listing) =>
    listing.status === "active" &&
    !!boostAddress(listing.address) &&
    !listing.rawEvent.tags.some(
      (tag) =>
        tag[0] === "expiration" &&
        (!Number.isSafeInteger(Number(tag[1])) || Number(tag[1]) <= unix()),
    );
  function activeWindows(): Map<string, BoostPlacement> {
    const second = unix();
    const available = ready();
    if (
      snapshot.generation !== generation ||
      snapshot.second !== second ||
      snapshot.ready !== available
    ) {
      const windows = new Map<string, BoostPlacement>();
      if (available) {
        for (const item of history!.placements()) {
          if (item.starts_at <= second && second < item.ends_at)
            windows.set(item.address, { ...item });
        }
      }
      snapshot = { generation, second, ready: available, windows };
    }
    return snapshot.windows;
  }
  const placements = (): BoostPlacement[] =>
    [...activeWindows().values()].map((item) => ({ ...item }));
  const activeWindow = (address: string) => activeWindows().get(address);
  const payment = (invoice?: BoostInvoice) =>
    ready() && invoice ? history!.payment(invoice.payment_hash) : undefined;
  function payable(address: string, invoice?: BoostInvoice): boolean {
    const listing = options.findListing(address);
    return (
      config.paymentsEnabled &&
      ready() &&
      listingStatus === undefined &&
      !!invoice &&
      invoice.expires_at > unix() &&
      !payment(invoice) &&
      !activeWindow(address) &&
      invoiceShape(invoice.bolt11) &&
      !!listing &&
      listing.address === address &&
      activeListing(listing) &&
      options.isListingVerified(listing)
    );
  }

  function buttonState(
    address: string,
    listing = options.findListing(address),
  ) {
    const hidden = disposed || !listing || !activeListing(listing);
    const active = activeWindow(address);
    if (active)
      return {
        text: t("Boost active · {minutes}m remaining", {
          minutes: Math.ceil((active.ends_at - unix()) / 60),
        }),
        disabled: true,
        title: "",
        hidden,
      };
    if (!config.paymentsEnabled)
      return {
        text: t("Boost · 100 sats / hour"),
        disabled: true,
        title: t("Boost payments are not enabled yet."),
        hidden,
      };
    if (!ready())
      return {
        text: t("Checking boost history..."),
        disabled: true,
        title: "",
        hidden,
      };
    const invoice = invoices.get(address);
    return {
      text: t(
        invoice && invoice.expires_at > unix() && !payment(invoice)
          ? "Resume boost payment"
          : "Boost · 100 sats / hour",
      ),
      disabled: disposed,
      title: "",
      hidden,
    };
  }

  function refreshButtons(): void {
    if (!config.enabled || typeof document === "undefined") return;
    document
      .querySelectorAll<HTMLButtonElement>("button[data-boost-address]")
      .forEach((button) => {
        const state = buttonState(button.dataset.boostAddress ?? "");
        if (button.textContent !== state.text) button.textContent = state.text;
        button.disabled = state.disabled;
        button.hidden = state.hidden;
        if (state.title) button.title = state.title;
        else button.removeAttribute("title");
      });
  }

  function changed(): void {
    if (disposed) return;
    const items = placements();
    const visible = items
      .filter((item) => {
        const listing = options.findListing(item.address);
        return (
          listing &&
          listing.address === item.address &&
          activeListing(listing) &&
          options.isListingVerified(listing)
        );
      })
      .map((item) => item.address);
    const view = JSON.stringify([ready(), items, visible]);
    const rotate = items.length > 0 && Date.now() - lastRotation >= 30000;
    if (view !== lastView || rotate) {
      lastView = view;
      lastRotation = Date.now();
      options.onChange();
    }
    refreshButtons();
    renderDialog();
  }

  async function refreshHistory(revalidateListing = false): Promise<void> {
    const invoice = invoices.get(dialogAddress);
    if (!history || refreshing || request || disposed || !dialog || !invoice)
      return;
    const refresh = { dialog, address: dialogAddress, invoice };
    refreshing = refresh;
    const current = () =>
      !disposed &&
      refreshing === refresh &&
      dialog === refresh.dialog &&
      dialogAddress === refresh.address &&
      invoices.get(refresh.address) === invoice;
    refreshAt = Date.now() + 15000;
    if (revalidateListing) listingStatus = "checking";
    renderDialog();
    try {
      try {
        await history.refresh();
      } catch {
        // Missing receipts never establish nonpayment.
      }
      if (!current()) return;
      const listing = options.findListing(refresh.address);
      if (
        revalidateListing ||
        listingStatus !== undefined ||
        !listing ||
        !options.isListingVerified(listing)
      ) {
        listingStatus = "checking";
        renderDialog();
        try {
          const fresh = await options.checkListing(refresh.address);
          if (!current()) return;
          listingStatus =
            fresh &&
            fresh.address === refresh.address &&
            activeListing(fresh) &&
            options.isListingVerified(fresh)
              ? undefined
              : "ineligible";
        } catch {
          if (current()) listingStatus = "ineligible";
        }
      }
    } finally {
      if (current()) {
        refreshing = undefined;
        changed();
      }
    }
  }

  function statusText(invoice?: BoostInvoice): string {
    if (!ready())
      return t("Boost history is incomplete. Payment is unconfirmed.");
    const result = payment(invoice);
    if (result?.donation)
      return t("Payment confirmed as a donation. Boost time was not extended.");
    if (result)
      return t("Payment confirmed. Boost: {start} to {end}.", {
        start: new Date(result.starts_at! * 1000).toLocaleString(),
        end: new Date(result.ends_at! * 1000).toLocaleString(),
      });
    if (activeWindow(dialogAddress))
      return t(
        "This listing is already boosted. No early renewal is available.",
      );
    if (listingStatus === "checking")
      return t("Checking the current listing...");
    if (listingStatus === "ineligible")
      return t(
        "This listing is not eligible for payment until its current active status is verified.",
      );
    const listing = options.findListing(dialogAddress);
    if (!listing || !activeListing(listing))
      return t("This listing is no longer active.");
    if (invoice && invoice.expires_at <= unix())
      return t(
        "Invoice expired. Payment is unconfirmed. You may explicitly request a new invoice after checking history.",
      );
    if (invoice)
      return t(
        "Waiting for provider confirmation. Opening a wallet or copying an invoice does not confirm payment.",
      );
    return t(
      "Choose Get Lightning invoice to begin. No payment is made automatically.",
    );
  }

  function renderDialog(): void {
    if (!dialog || disposed) return;
    const invoice = invoices.get(dialogAddress);
    const result = payment(invoice);
    const listing = options.findListing(dialogAddress);
    const active = activeWindow(dialogAddress);
    const setText = (selector: string, text: string) => {
      const element = dialog!.querySelector<HTMLElement>(selector)!;
      if (element.textContent !== text) element.textContent = text;
    };
    setText("[data-boost-status]", statusText(invoice));
    setText("[data-boost-error]", t(error));
    setText(
      "[data-boost-price]",
      t("{sats} sats / {hours} hour · Recipient: {recipient}", {
        sats: BOOST_AMOUNT_MSAT / 1000,
        hours: BOOST_DURATION / 3600,
        recipient: BOOST_RECIPIENT,
      }),
    );
    const get = dialog.querySelector<HTMLButtonElement>("[data-boost-get]")!;
    get.hidden =
      !!active || !!(invoice && !result && invoice.expires_at > unix());
    get.disabled =
      !!request ||
      !!refreshing ||
      !config.paymentsEnabled ||
      !ready() ||
      !listing ||
      !activeListing(listing);
    const box = dialog.querySelector<HTMLElement>("[data-boost-invoice]")!;
    box.hidden = !payable(dialogAddress, invoice);
    const input = box.querySelector<HTMLTextAreaElement>("textarea")!;
    const link = box.querySelector<HTMLAnchorElement>("a")!;
    const canvas = box.querySelector<HTMLCanvasElement>("canvas")!;
    if (box.hidden) {
      input.value = "";
      link.removeAttribute("href");
      canvas.hidden = true;
    } else if (input.value !== invoice!.bolt11) {
      const bolt11 = invoice!.bolt11;
      input.value = bolt11;
      link.href = "lightning:" + bolt11;
      const current = dialog;
      void import("qrcode")
        .then((qr) => {
          if (
            disposed ||
            dialog !== current ||
            box.hidden ||
            input.value !== bolt11
          )
            return;
          canvas.hidden = false;
          return qr.toCanvas(canvas, bolt11, {
            width: 256,
            margin: 4,
            errorCorrectionLevel: "L",
          });
        })
        .catch(() => {
          canvas.hidden = true;
        });
    }
    setText(
      "[data-boost-countdown]",
      !box.hidden && invoice
        ? t("Invoice expires in {seconds}s.", {
            seconds: invoice.expires_at - unix(),
          })
        : "",
    );
  }

  async function getInvoice(): Promise<void> {
    if (
      !dialog ||
      request ||
      refreshing ||
      !config.paymentsEnabled ||
      !history ||
      !ready()
    )
      return;
    const address = dialogAddress;
    const current = dialog;
    const known = invoices.get(address);
    if (
      activeWindow(address) ||
      (known && !payment(known) && known.expires_at > unix())
    )
      return;
    const controller = new AbortController();
    request = controller;
    error = "";
    renderDialog();
    try {
      if (!(await history.refresh()) || !ready()) throw new Error();
      if (
        disposed ||
        controller.signal.aborted ||
        dialog !== current ||
        activeWindow(address)
      )
        return;
      const listing = await options.checkListing(address);
      if (disposed || controller.signal.aborted || dialog !== current) return;
      if (
        !listing ||
        listing.address !== address ||
        !activeListing(listing) ||
        !options.isListingVerified(listing)
      ) {
        error = "This listing is no longer active.";
        return;
      }
      listingStatus = undefined;
      if (!ready() || activeWindow(address)) return;
      const { requestBoostInvoice } = await import("./boost-payments");
      if (
        disposed ||
        controller.signal.aborted ||
        dialog !== current ||
        !ready() ||
        activeWindow(address)
      )
        return;
      const invoice = await requestBoostInvoice(
        listing,
        config.relays,
        controller.signal,
      );
      if (disposed || controller.signal.aborted) return;
      if (
        invoice.address !== address ||
        invoice.listing_event_id !== listing.id ||
        !invoiceShape(invoice.bolt11) ||
        !/^[a-f0-9]{64}$/.test(invoice.payment_hash) ||
        !Number.isSafeInteger(invoice.expires_at) ||
        invoice.expires_at <= unix()
      )
        throw new Error();
      invoices.set(address, invoice);
      refreshAt = Date.now() + 5000;
    } catch {
      if (!disposed && !controller.signal.aborted && dialog === current)
        error =
          "Unable to get a verified Lightning invoice. No invoice is shown. You may try again explicitly.";
    } finally {
      if (request === controller) request = undefined;
      if (!disposed) changed();
    }
  }

  function closeDialog(): void {
    const current = dialog;
    dialog = undefined;
    dialogAddress = "";
    refreshing = undefined;
    listingStatus = undefined;
    error = "";
    current?.remove();
    returnFocus?.focus();
    returnFocus = null;
    refreshButtons();
  }

  function openDialog(listing: Listing, opener: HTMLElement): void {
    closeDialog();
    dialogAddress = listing.address;
    returnFocus = opener;
    dialog = document.createElement("dialog");
    dialog.className = "boost-dialog";
    dialog.setAttribute("aria-labelledby", "boost-dialog-title");
    dialog.innerHTML = `<h2 id="boost-dialog-title">${label("Boost this listing")}</h2>
      <p data-boost-title data-user-content></p><p data-boost-price></p>
      <p class="boost-fine-print">${label("If this listing is already boosted when your payment settles, your payment is a donation and adds no boost time.")}</p>
      <p class="boost-fine-print">${label("Shared advertising, not exclusive placement. No guaranteed impressions. Zap receipts and listing references are public. Closing does not cancel a Lightning invoice. Invoices stay in this tab only; paid boosts are restored from receipt history after reload.")}</p>
      <p data-boost-status role="status" aria-live="polite"></p>
      <p data-boost-countdown></p><p data-boost-error role="alert"></p>
      <button type="button" data-boost-get>${label("Get Lightning invoice")}</button>
      <div data-boost-invoice hidden>
        <canvas role="img" aria-label="${escape(t("Lightning invoice QR code"))}" hidden></canvas>
        <label>${label("Lightning invoice")}<textarea readonly spellcheck="false" rows="3"></textarea></label>
        <div class="boost-actions"><button type="button" data-boost-copy>${label("Copy invoice")}</button>
        <a>${label("Open wallet")}</a></div>
      </div>
      <button type="button" data-boost-close>${label("Close")}</button>`;
    dialog.querySelector<HTMLElement>("[data-boost-title]")!.textContent =
      listing.title;
    dialog.querySelector("[data-boost-get]")!.addEventListener("click", () => {
      void getInvoice();
    });
    dialog
      .querySelector("[data-boost-close]")!
      .addEventListener("click", closeDialog);
    dialog
      .querySelector("[data-boost-copy]")!
      .addEventListener("click", async () => {
        const invoice = invoices.get(listing.address);
        if (!payable(listing.address, invoice)) return;
        const current = dialog;
        try {
          await navigator.clipboard.writeText(invoice!.bolt11);
        } catch {
          if (dialog === current) {
            error =
              "Could not copy the invoice. Select and copy the invoice text.";
            renderDialog();
          }
        }
      });
    dialog
      .querySelector("[data-boost-invoice] a")!
      .addEventListener("click", (event) => {
        if (!payable(listing.address, invoices.get(listing.address)))
          event.preventDefault();
      });
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeDialog();
    });
    dialog.addEventListener("close", closeDialog);
    document.body.append(dialog);
    if (invoices.has(listing.address)) listingStatus = "checking";
    translate(dialog);
    renderDialog();
    dialog.showModal();
    if (invoices.has(listing.address)) void refreshHistory(true);
  }

  function click(event: MouseEvent): void {
    if (disposed || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>(
      "button[data-boost-address]",
    );
    if (!button || button.disabled) return;
    event.preventDefault();
    const address = button.dataset.boostAddress ?? "";
    const listing = options.findListing(address);
    if (!listing || !activeListing(listing) || buttonState(address).disabled)
      return;
    openDialog(listing, button);
  }

  function languageChange(): void {
    if (dialog) {
      translate(dialog);
      dialog
        .querySelector("canvas")!
        .setAttribute("aria-label", t("Lightning invoice QR code"));
    }
    refreshButtons();
    renderDialog();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    clearInterval(timer);
    request?.abort();
    request = undefined;
    history?.dispose();
    history = undefined;
    snapshot.windows.clear();
    closeDialog();
    invoices.clear();
    if (typeof document !== "undefined")
      document.removeEventListener("click", click);
    if (typeof window !== "undefined") {
      window.removeEventListener("pagehide", dispose);
      window.removeEventListener("vastgoed:languagechange", languageChange);
    }
  }

  return {
    enabled: config.enabled,
    start() {
      if (!config.enabled || started || disposed) return;
      started = true;
      if (config.relays.length) {
        history = createBoostHistory({
          relays: config.relays,
          onChange() {
            generation++;
            changed();
          },
        });
        history.start();
      }
      if (typeof document !== "undefined")
        document.addEventListener("click", click);
      if (typeof window !== "undefined") {
        window.addEventListener("pagehide", dispose);
        window.addEventListener("vastgoed:languagechange", languageChange);
      }
      timer = setInterval(() => {
        changed();
        const invoice = invoices.get(dialogAddress);
        if (dialog && invoice && !payment(invoice) && Date.now() >= refreshAt)
          void refreshHistory();
      }, 1000);
      changed();
    },
    dispose,
    placement(address) {
      const listing = options.findListing(address);
      const placement =
        listing &&
        listing.address === address &&
        activeListing(listing) &&
        options.isListingVerified(listing)
          ? activeWindow(address)
          : null;
      return placement ? { ...placement } : null;
    },
    placements,
    button(listing) {
      if (!config.enabled || disposed || !activeListing(listing)) return "";
      const state = buttonState(listing.address, listing);
      return `<button type="button" class="boost-button" data-boost-address="${escape(listing.address)}"${state.disabled ? " disabled" : ""}${state.title ? ` title="${escape(state.title)}"` : ""}>${escape(state.text)}</button>`;
    },
    refreshButtons,
  };
}
