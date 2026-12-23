import {
  BOOST_DEFAULT_RELAYS,
  BOOST_OPTIONS,
  BOOST_RECIPIENT,
  BoostPaymentError,
  boostAddress,
  boostPlan,
  type BoostHours,
  type BoostPaymentErrorCode,
  type BoostPlacement,
} from "./boost-protocol";
import { createBoostHistory, type BoostHistory } from "./boost-history";
import type { BoostInvoice } from "./boost-payments";
import type { Listing } from "./model";
import { getLocale, t, translate } from "./i18n";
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
  recentPlacements(): BoostPlacement[];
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
const paymentErrors: Record<BoostPaymentErrorCode, string> = {
  "provider-unavailable": "Minibits is unavailable. Try again.",
  "provider-rejected": "Minibits declined this invoice.",
  "provider-incompatible": "Minibits does not support this payment.",
  "invoice-invalid": "This invoice could not be verified.",
};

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
type InvoiceContext = Pick<
  BoostInvoice,
  | "payment_hash"
  | "address"
  | "zap_id"
  | "listing_event_id"
  | "duration_seconds"
>;
const samePaymentContext = (invoice: InvoiceContext, other: InvoiceContext) =>
  invoice.payment_hash === other.payment_hash &&
  invoice.address === other.address &&
  invoice.zap_id === other.zap_id &&
  invoice.listing_event_id === other.listing_event_id &&
  invoice.duration_seconds === other.duration_seconds;

export function createBoosts(options: {
  onChange: () => void;
  findListing: (address: string) => Listing | undefined;
  checkListing: (address: string) => Promise<Listing | null>;
  isListingVerified: (listing: Listing) => boolean;
  config?: BoostConfig;
}): BoostClient {
  const config = checkedConfig(options.config ?? getBoostConfig());
  const invoices = new Map<string, BoostInvoice>();
  const invoiceContexts = new Map<string, InvoiceContext>();
  const unusableInvoices = new WeakSet<BoostInvoice>();
  let history: BoostHistory | undefined;
  let started = false;
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let request: AbortController | undefined;
  let pendingSelection: { address: string; hours: BoostHours } | undefined;
  let selectedHours: BoostHours = 1;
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
  let errorCode: BoostPaymentErrorCode | undefined;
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
  const recentPlacements = () => (ready() ? history!.recentPlacements() : []);
  function conflictingInvoice(invoice: BoostInvoice): boolean {
    if (unusableInvoices.has(invoice)) return true;
    const result = ready() ? history!.payment(invoice.payment_hash) : undefined;
    const local = invoiceContexts.get(invoice.payment_hash);
    if (
      (result && !samePaymentContext(invoice, result.payment)) ||
      (local && !samePaymentContext(invoice, local))
    ) {
      unusableInvoices.add(invoice);
      return true;
    }
    return false;
  }
  const payment = (invoice?: BoostInvoice) =>
    ready() && invoice && !conflictingInvoice(invoice)
      ? history!.payment(invoice.payment_hash)
      : undefined;
  function payable(address: string, invoice?: BoostInvoice): boolean {
    const listing = options.findListing(address);
    return (
      config.paymentsEnabled &&
      ready() &&
      listingStatus === undefined &&
      !!invoice &&
      !conflictingInvoice(invoice) &&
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
    if (active) {
      const seconds = active.ends_at - unix();
      return {
        text:
          seconds >= 86400
            ? t("Boost active · {days}d remaining", {
                days: Math.ceil(seconds / 86400),
              })
            : seconds >= 3600
              ? t("Boost active · {hours}h remaining", {
                  hours: Math.ceil(seconds / 3600),
                })
              : t("Boost active · {minutes}m remaining", {
                  minutes: Math.ceil(seconds / 60),
                }),
        disabled: true,
        title: "",
        hidden,
      };
    }
    if (!config.paymentsEnabled)
      return {
        text: t("Boost Listing"),
        disabled: true,
        title: `${t("Boost Listing")}: ${t("Boost payments are not enabled yet.")}`,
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
    const text = t(
      invoice &&
        !conflictingInvoice(invoice) &&
        invoice.expires_at > unix() &&
        !payment(invoice)
        ? "Resume boost payment"
        : "Boost Listing",
    );
    return {
      text,
      disabled: disposed,
      title: text,
      hidden,
    };
  }

  function refreshButtons(): void {
    if (!config.enabled || typeof document === "undefined") return;
    document
      .querySelectorAll<HTMLButtonElement>("button[data-boost-address]")
      .forEach((button) => {
        const state = buttonState(button.dataset.boostAddress ?? "");
        const label = button.querySelector<HTMLElement>("[data-boost-label]");
        if (label && label.textContent !== state.text)
          label.textContent = state.text;
        button.disabled = state.disabled;
        button.hidden = state.hidden;
        if (state.title) button.title = state.title;
        else button.removeAttribute("title");
      });
  }

  function changed(): void {
    if (disposed) return;
    const items = placements();
    const recent = recentPlacements();
    const visible = [
      ...new Set([...items, ...recent].map((item) => item.address)),
    ].filter((address) => {
      const listing = options.findListing(address);
      return (
        listing &&
        listing.address === address &&
        activeListing(listing) &&
        options.isListingVerified(listing)
      );
    });
    const view = JSON.stringify([ready(), items, visible, recent]);
    const rotate =
      (items.length > 0 || recent.length > 0) &&
      Date.now() - lastRotation >= 30000;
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
    if (!ready()) return t("Checking payments...");
    const result = payment(invoice);
    if (result?.donation) return t("Thanks for your donation");
    if (result)
      return result.ends_at! > unix() ? t("Boost active") : t("Boost ended");
    if (activeWindow(dialogAddress)) return t("Boost active");
    if (invoice && conflictingInvoice(invoice)) return "";
    if (listingStatus === "checking") return t("Checking listing...");
    if (listingStatus === "ineligible")
      return t("Listing could not be verified.");
    const listing = options.findListing(dialogAddress);
    if (!listing || !activeListing(listing))
      return t("This listing is no longer active.");
    if (invoice && invoice.expires_at <= unix()) return t("Invoice expired");
    if (invoice) return t("Waiting for payment");
    return "";
  }

  function durationLocked(): boolean {
    const invoice = invoices.get(dialogAddress);
    return (
      !!request ||
      !!refreshing ||
      !!activeWindow(dialogAddress) ||
      !!(
        invoice &&
        !conflictingInvoice(invoice) &&
        !payment(invoice) &&
        invoice.expires_at > unix()
      )
    );
  }

  function renderDialog(): void {
    if (!dialog || disposed) return;
    const invoice = invoices.get(dialogAddress);
    const conflict = !!invoice && conflictingInvoice(invoice);
    if (conflict && !request) {
      errorCode = "invoice-invalid";
      error = paymentErrors[errorCode];
    }
    const result = payment(invoice);
    const listing = options.findListing(dialogAddress);
    const active = activeWindow(dialogAddress);
    if (
      invoice &&
      !conflict &&
      (active || (!result && invoice.expires_at > unix()))
    )
      selectedHours = invoice.hours;
    const plan = boostPlan(selectedHours)!;
    const setText = (selector: string, text: string) => {
      const element = dialog!.querySelector<HTMLElement>(selector)!;
      if (element.textContent !== text) element.textContent = text;
    };
    setText("[data-boost-status]", statusText(invoice));
    const end =
      ready() && !result?.donation && (result?.ends_at ?? active?.ends_at);
    setText(
      "[data-boost-status-detail]",
      end
        ? t(end > unix() ? "Ends {time}" : "Ended {time}", {
            time: new Date(end * 1000).toLocaleString(getLocale(), {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            }),
          })
        : "",
    );
    setText("[data-boost-error]", t(error));
    setText(
      "[data-boost-price] strong",
      new Intl.NumberFormat(getLocale()).format(plan.amount_msat / 1000),
    );
    setText(".boost-period", t(plan.label));
    dialog
      .querySelector("[data-boost-duration]")!
      .setAttribute("aria-label", t("Boost duration"));
    dialog
      .querySelectorAll<HTMLButtonElement>("[data-boost-hours]")
      .forEach((button) => {
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.boostHours === String(plan.hours)),
        );
        button.disabled = durationLocked();
      });
    const alert = dialog.querySelector<HTMLElement>("[data-boost-error]")!;
    if (errorCode) alert.dataset.errorCode = errorCode;
    else delete alert.dataset.errorCode;
    const get = dialog.querySelector<HTMLButtonElement>("[data-boost-get]")!;
    setText(
      "[data-boost-get-label]",
      request
        ? t("Creating invoice...")
        : invoice && !result && (conflict || invoice.expires_at <= unix())
          ? t("New invoice")
          : t("Create invoice"),
    );
    get.setAttribute("aria-busy", String(!!request));
    get.hidden =
      !!active ||
      !!(invoice && !conflict && !result && invoice.expires_at > unix());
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
    const plan = boostPlan(selectedHours);
    if (!plan) return;
    const address = dialogAddress;
    const current = dialog;
    const known = invoices.get(address);
    if (
      activeWindow(address) ||
      (known &&
        !conflictingInvoice(known) &&
        !payment(known) &&
        known.expires_at > unix())
    )
      return;
    const controller = new AbortController();
    request = controller;
    pendingSelection = { address, hours: plan.hours };
    if (known && conflictingInvoice(known)) invoices.delete(address);
    error = "";
    errorCode = undefined;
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
        plan.hours,
        controller.signal,
      );
      if (disposed || controller.signal.aborted) return;
      if (
        invoice.hours !== plan.hours ||
        invoice.amount_msat !== plan.amount_msat ||
        invoice.duration_seconds !== plan.duration_seconds
      )
        throw new BoostPaymentError("invoice-invalid");
      if (
        invoice.address !== address ||
        invoice.listing_event_id !== listing.id ||
        !invoiceShape(invoice.bolt11) ||
        !/^[a-f0-9]{64}$/.test(invoice.payment_hash) ||
        !Number.isSafeInteger(invoice.expires_at) ||
        invoice.expires_at <= unix()
      )
        throw new Error();
      if (conflictingInvoice(invoice))
        throw new BoostPaymentError("invoice-invalid");
      invoices.set(address, invoice);
      // Retain hash ownership even after expiry: a missing receipt is not nonpayment.
      invoiceContexts.set(invoice.payment_hash, {
        payment_hash: invoice.payment_hash,
        address: invoice.address,
        zap_id: invoice.zap_id,
        listing_event_id: invoice.listing_event_id,
        duration_seconds: invoice.duration_seconds,
      });
      refreshAt = Date.now() + 5000;
    } catch (cause) {
      if (!disposed && !controller.signal.aborted && dialog === current) {
        errorCode = cause instanceof BoostPaymentError ? cause.code : undefined;
        error = errorCode
          ? paymentErrors[errorCode]
          : "Could not create an invoice. Try again.";
      }
    } finally {
      if (request === controller) {
        request = undefined;
        pendingSelection = undefined;
      }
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
    errorCode = undefined;
    current?.remove();
    returnFocus?.focus();
    returnFocus = null;
    refreshButtons();
  }

  function openDialog(listing: Listing, opener: HTMLElement): void {
    closeDialog();
    dialogAddress = listing.address;
    selectedHours =
      (pendingSelection?.address === listing.address
        ? pendingSelection.hours
        : undefined) ??
      invoices.get(listing.address)?.hours ??
      1;
    returnFocus = opener;
    dialog = document.createElement("dialog");
    dialog.className = "boost-dialog";
    dialog.setAttribute("aria-labelledby", "boost-dialog-title");
    dialog.innerHTML = `<header class="boost-header">
        <p class="boost-kicker"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m13 2-9 12h7l-1 8 10-13h-8z"/></svg>Vastgoed</p>
        <button type="button" data-boost-close aria-label="${escape(t("Close"))}"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 6 12 12M6 18 18 6"/></svg></button>
        <h2 id="boost-dialog-title">${label("Boost listing")}</h2>
      </header>
      <p class="boost-listing" data-boost-title data-user-content></p>
      <div class="boost-price" data-boost-price aria-live="polite" aria-atomic="true"><strong></strong> <span>sats</span><span class="boost-period"></span></div>
      <div class="boost-duration" data-boost-duration role="group" aria-label="${escape(t("Boost duration"))}">${BOOST_OPTIONS.map((option) => `<button type="button" data-boost-hours="${option.hours}" aria-pressed="${option.hours === selectedHours}">${label(option.label)}</button>`).join("")}</div>
      <p class="boost-benefit">${label("Featured in search and on the homepage.")}</p>
      <p data-boost-status role="status" aria-live="polite"></p>
      <p data-boost-status-detail></p>
      <p data-boost-error role="alert"></p>
      <button type="button" class="boost-primary" data-boost-get><span class="boost-spinner" aria-hidden="true"></span><span data-boost-get-label></span></button>
      <div data-boost-invoice hidden>
        <canvas role="img" aria-label="${escape(t("Lightning invoice QR code"))}" hidden></canvas>
        <a class="boost-primary">${label("Open wallet")}</a>
        <div class="boost-invoice-tools"><button type="button" data-boost-copy>${label("Copy invoice")}</button><span data-boost-countdown></span></div>
        <details class="boost-details"><summary>${label("Invoice details")}</summary>
          <label>${label("Lightning invoice")}<textarea readonly spellcheck="false" rows="3"></textarea></label>
        </details>
      </div>
      <p class="boost-fine-print">${label("Payments during an active boost are donations, not extensions.")}</p>
      <details class="boost-details"><summary>${label("Payment details")}</summary>
        <p class="boost-recipient">${label("Recipient")} <span data-user-content>${BOOST_RECIPIENT}</span></p>
        <p>${label("Public Nostr receipt.")}</p>
      </details>`;
    dialog.querySelector<HTMLElement>("[data-boost-title]")!.textContent =
      listing.title;
    dialog
      .querySelectorAll<HTMLButtonElement>("[data-boost-hours]")
      .forEach((button) => {
        button.addEventListener("click", () => {
          if (durationLocked()) return;
          const value = button.dataset.boostHours;
          const plan = boostPlan(Number(value));
          if (!plan || String(plan.hours) !== value) return;
          selectedHours = plan.hours;
          renderDialog();
        });
      });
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
            errorCode = undefined;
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
      dialog
        .querySelector("[data-boost-close]")!
        .setAttribute("aria-label", t("Close"));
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
    invoiceContexts.clear();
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
    recentPlacements,
    button(listing) {
      if (!config.enabled || disposed || !activeListing(listing)) return "";
      const state = buttonState(listing.address, listing);
      return `<button type="button" class="boost-button" data-boost-address="${escape(listing.address)}"${state.disabled ? " disabled" : ""}${state.title ? ` title="${escape(state.title)}"` : ""}><svg class="boost-button-icon" aria-hidden="true" focusable="false" viewBox="0 0 24 24"><path d="m13 2-9 12h7l-1 8 10-13h-8z"/></svg><span data-boost-label>${escape(state.text)}</span></button>`;
    },
    refreshButtons,
  };
}
