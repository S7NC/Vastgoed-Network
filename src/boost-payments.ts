import * as bolt11 from "@atomiqlabs/bolt11";
import { finalizeEvent, generateSecretKey, type Event } from "nostr-tools";
import { encodeBytes } from "nostr-tools/nip19";
import {
  BOOST_LNURL_URL,
  BOOST_PROVIDER_PUBKEY,
  BOOST_RECIPIENT,
  BOOST_RECIPIENT_PUBKEY,
  BoostPaymentError,
  boostAddress,
  boostPlan,
  boostRequestPlan,
  verifiedBoostEvent,
  type BoostHours,
  type BoostPayment,
} from "./boost-protocol";
import type { Listing } from "./model";

export interface BoostInvoice {
  hours: BoostHours;
  amount_msat: number;
  duration_seconds: number;
  bolt11: string;
  binding: "invoice-hash" | "provider-receipt";
  payment_hash: string;
  expires_at: number;
  raw_zap: string;
  zap_id: string;
  address: string;
  listing_event_id: string;
}

const hex = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
const lnurl = encodeBytes("lnurl", encoder.encode(BOOST_LNURL_URL));
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const hash = async (bytes: Uint8Array): Promise<string> =>
  Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");

function checkedRelays(relays: string[]): string[] {
  try {
    if (!Array.isArray(relays) || relays.length < 1 || relays.length > 8)
      throw new Error("Invalid boost relays");
    return relays.map((value) => {
      if (typeof value !== "string" || value.length > 512)
        throw new Error("Invalid boost relay");
      const url = new URL(value);
      if (
        url.protocol !== "wss:" ||
        !url.hostname ||
        url.username ||
        url.password ||
        url.hash ||
        url.hostname.toLowerCase().replace(/\.$/, "") === "relay.vastgoed.net"
      )
        throw new Error("Invalid boost relay");
      return url.href.replace(/\/$/, "");
    });
  } catch {
    throw new BoostPaymentError("invoice-invalid");
  }
}

async function boundedJSON(
  url: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) controller.abort();
  signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 10000);
  try {
    if (controller.signal.aborted)
      throw new BoostPaymentError("provider-unavailable");
    const response = await fetch(url, {
      signal: controller.signal,
      redirect: "error",
      credentials: "omit",
      headers: { accept: "application/json" },
    });
    if (
      response.redirected ||
      !response.body ||
      Number(response.headers.get("content-length")) > 32768
    )
      throw new BoostPaymentError("provider-unavailable");
    const reader = response.body.getReader();
    const bytes = new Uint8Array(32768);
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (size + value.byteLength > bytes.length)
          throw new BoostPaymentError("provider-unavailable");
        bytes.set(value, size);
        size += value.byteLength;
      }
    } finally {
      await reader.cancel().catch(() => undefined);
    }
    let data: unknown;
    try {
      data = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(0, size),
        ),
      );
    } catch {
      throw new BoostPaymentError(
        response.ok ? "provider-incompatible" : "provider-unavailable",
      );
    }
    if (record(data) && (data.status === "ERROR" || "error" in data))
      throw new BoostPaymentError("provider-rejected");
    if (!response.ok) throw new BoostPaymentError("provider-unavailable");
    return data;
  } catch (error) {
    if (error instanceof BoostPaymentError) throw error;
    throw new BoostPaymentError("provider-unavailable");
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export async function validateBoostInvoice(
  invoice: string,
  rawZap: string,
  now: number,
  issuing = true,
  bindingPolicy: "invoice-hash" | "minibits-receipt" = "invoice-hash",
) {
  try {
    if (
      typeof invoice !== "string" ||
      invoice.length > 12000 ||
      !/^lnbc[0-9]/.test(invoice) ||
      typeof rawZap !== "string" ||
      encoder.encode(rawZap).length > 16384 ||
      !Number.isSafeInteger(now) ||
      now < 0
    )
      throw new Error("Invalid mainnet invoice");
    const request: unknown = JSON.parse(rawZap);
    if (
      !record(request) ||
      !Array.isArray(request.tags) ||
      request.tags.some(
        (tag) =>
          !Array.isArray(tag) || tag.some((value) => typeof value !== "string"),
      )
    )
      throw new Error("Invalid boost request");
    const plan = boostRequestPlan(request.tags);
    const amounts = request.tags.filter((tag) => tag[0] === "amount");
    if (
      !plan ||
      amounts.length !== 1 ||
      amounts[0].length !== 2 ||
      amounts[0][1] !== String(plan.amount_msat)
    )
      throw new Error("Invalid boost amount or duration");
    // The maintained decoder recovers the signer and checks an explicit payee key, if present.
    const decoded = bolt11.decode(invoice);
    const unique = (name: string) => {
      const tags = decoded.tags.filter((tag) => tag.tagName === name);
      if (tags.length !== 1)
        throw new Error("Missing or duplicate invoice commitment");
      return tags[0].data;
    };
    const paymentHash = unique("payment_hash");
    const commitments = decoded.tags.filter(
      (tag) => tag.tagName === "purpose_commit_hash",
    );
    const descriptions = decoded.tags.filter(
      (tag) => tag.tagName === "description",
    );
    let binding: BoostInvoice["binding"];
    if (commitments.length) {
      if (
        commitments.length !== 1 ||
        descriptions.length !== 0 ||
        commitments[0].data !== (await hash(encoder.encode(rawZap)))
      )
        throw new Error("Invalid invoice commitment");
      binding = "invoice-hash";
    } else if (
      bindingPolicy === "minibits-receipt" &&
      descriptions.length === 1 &&
      descriptions[0].data === ""
    ) {
      // This profile needs a pinned provider's paid receipt, not an invoice-hash commitment.
      binding = "provider-receipt";
    } else {
      throw new Error("Missing invoice commitment");
    }
    const expiryTags = decoded.tags.filter(
      (tag) => tag.tagName === "expire_time",
    );
    const lifetime = expiryTags.length ? expiryTags[0].data : 3600;
    const issued = decoded.timestamp;
    if (
      expiryTags.length > 1 ||
      decoded.tags.filter((tag) => tag.tagName === "payee_node_key").length >
        1 ||
      decoded.network?.bech32 !== "bc" ||
      decoded.millisatoshis !== String(plan.amount_msat) ||
      typeof paymentHash !== "string" ||
      !hex.test(paymentHash) ||
      !/^[a-f0-9]{128}$/.test(decoded.signature ?? "") ||
      !/^(02|03)[a-f0-9]{64}$/.test(decoded.payeeNodeKey ?? "") ||
      !Number.isSafeInteger(issued) ||
      issued! < 0 ||
      issued! > now + 30 ||
      typeof lifetime !== "number" ||
      !Number.isSafeInteger(lifetime) ||
      lifetime <= 0 ||
      lifetime > 86400
    )
      throw new Error(
        "Invoice failed payment/description commitment validation",
      );
    const expires = issued! + lifetime;
    if (
      !Number.isSafeInteger(expires) ||
      (issuing &&
        ((binding === "invoice-hash" && issued! < now - 30) ||
          expires < now + 30 ||
          expires > now + 86400))
    )
      throw new Error("Invalid invoice expiry");
    return {
      hours: plan.hours,
      amount_msat: plan.amount_msat,
      duration_seconds: plan.duration_seconds,
      bolt11: invoice,
      binding,
      payment_hash: paymentHash,
      expires_at: expires,
      issued_at: issued!,
    };
  } catch {
    throw new BoostPaymentError("invoice-invalid");
  }
}

export async function requestBoostInvoice(
  listing: Listing,
  relays: string[],
  hours: BoostHours = 1,
  signal?: AbortSignal,
): Promise<BoostInvoice> {
  const plan = boostPlan(hours);
  if (!plan) throw new BoostPaymentError("invoice-invalid");
  const address = boostAddress(listing.address);
  if (
    !address ||
    address.author !== listing.pubkey ||
    address.identifier !== listing.identifier ||
    !hex.test(listing.id)
  )
    throw new BoostPaymentError("invoice-invalid");
  const routes = checkedRelays(relays);
  const data = await boundedJSON(BOOST_LNURL_URL, signal);
  if (
    !record(data) ||
    data.tag !== "payRequest" ||
    data.allowsNostr !== true ||
    data.nostrPubkey !== BOOST_PROVIDER_PUBKEY ||
    !Number.isSafeInteger(data.minSendable) ||
    !Number.isSafeInteger(data.maxSendable) ||
    Number(data.minSendable) < 1 ||
    Number(data.minSendable) > plan.amount_msat ||
    Number(data.maxSendable) < plan.amount_msat ||
    typeof data.callback !== "string" ||
    typeof data.metadata !== "string" ||
    data.metadata.length > 16000
  )
    throw new BoostPaymentError("provider-incompatible");
  const endpoint = new URL(BOOST_LNURL_URL);
  let callback: URL;
  let metadata: unknown;
  try {
    callback = new URL(data.callback);
    metadata = JSON.parse(data.metadata);
  } catch {
    throw new BoostPaymentError("provider-incompatible");
  }
  if (
    callback.origin !== endpoint.origin ||
    callback.pathname !== endpoint.pathname ||
    callback.username ||
    callback.password ||
    callback.hash ||
    callback.search
  )
    throw new BoostPaymentError("provider-incompatible");
  if (
    !Array.isArray(metadata) ||
    metadata.some(
      (entry) =>
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        entry.some((v) => typeof v !== "string"),
    ) ||
    metadata.filter((entry) => entry[0] === "text/identifier").length !== 1 ||
    !metadata.some(
      (entry) => entry[0] === "text/identifier" && entry[1] === BOOST_RECIPIENT,
    )
  )
    throw new BoostPaymentError("provider-incompatible");
  const secret = generateSecretKey();
  let zap: Event;
  try {
    zap = finalizeEvent(
      {
        kind: 9734,
        created_at: Math.floor(Date.now() / 1000),
        content: "",
        tags: [
          ["p", BOOST_RECIPIENT_PUBKEY],
          ["a", listing.address],
          ["e", listing.id],
          ["k", "30402"],
          ["amount", String(plan.amount_msat)],
          ["lnurl", lnurl],
          ["relays", ...routes],
          ["vastgoed-boost", "v2", String(plan.hours)],
        ],
      },
      secret,
    );
  } finally {
    secret.fill(0);
  }
  const { id, pubkey, created_at, kind, tags, content, sig } = zap;
  const rawZap = JSON.stringify({
    id,
    pubkey,
    created_at,
    kind,
    tags,
    content,
    sig,
  });
  callback.searchParams.set("amount", String(plan.amount_msat));
  callback.searchParams.set("nostr", rawZap);
  callback.searchParams.set("lnurl", lnurl);
  const response = await boundedJSON(callback.href, signal);
  if (!record(response) || typeof response.pr !== "string")
    throw new BoostPaymentError("provider-incompatible");
  // The metadata pins authorize the native invoice profile, not a paid entitlement.
  const invoice = await validateBoostInvoice(
    response.pr,
    rawZap,
    Math.floor(Date.now() / 1000),
    true,
    "minibits-receipt",
  );
  return {
    hours: invoice.hours,
    amount_msat: invoice.amount_msat,
    duration_seconds: invoice.duration_seconds,
    bolt11: invoice.bolt11,
    binding: invoice.binding,
    payment_hash: invoice.payment_hash,
    expires_at: invoice.expires_at,
    raw_zap: rawZap,
    zap_id: id,
    address: listing.address,
    listing_event_id: listing.id,
  };
}

function boundedEvent(value: unknown): value is Event {
  if (
    !record(value) ||
    typeof value.id !== "string" ||
    !hex.test(value.id) ||
    typeof value.pubkey !== "string" ||
    !hex.test(value.pubkey) ||
    typeof value.sig !== "string" ||
    !/^[a-f0-9]{128}$/.test(value.sig) ||
    !Number.isSafeInteger(value.created_at) ||
    Number(value.created_at) < 0 ||
    !Number.isSafeInteger(value.kind) ||
    typeof value.content !== "string" ||
    value.content.length > 1024 ||
    !Array.isArray(value.tags) ||
    value.tags.length > 32 ||
    value.tags.some(
      (tag) =>
        !Array.isArray(tag) ||
        tag.length < 1 ||
        tag.length > 9 ||
        tag.some((s) => typeof s !== "string" || s.length > 16384),
    )
  )
    return false;
  return encoder.encode(JSON.stringify(value)).length <= 32768;
}

export async function validateBoostReceipt(
  event: Event,
  now: number,
): Promise<BoostPayment | null> {
  try {
    if (
      !boundedEvent(event) ||
      event.kind !== 9735 ||
      event.pubkey !== BOOST_PROVIDER_PUBKEY ||
      event.created_at > now + 30 ||
      !verifiedBoostEvent(event)
    )
      return null;
    const tag = (
      source: Event,
      name: string,
      required = true,
    ): string | undefined => {
      const entries = source.tags.filter((entry) => entry[0] === name);
      if (
        (!entries.length && required) ||
        entries.length > 1 ||
        (entries.length && entries[0].length !== 2)
      )
        throw new Error("Missing or conflicting zap tag");
      return entries[0]?.[1];
    };
    const raw = tag(event, "description")!;
    const inner: unknown = JSON.parse(raw);
    if (
      !boundedEvent(inner) ||
      inner.kind !== 9734 ||
      inner.content !== "" ||
      inner.created_at > now + 30 ||
      inner.tags.length !== 8 ||
      !verifiedBoostEvent(inner)
    )
      return null;
    const plan = boostRequestPlan(inner.tags);
    if (!plan) return null;
    const address = tag(inner, "a")!;
    const revision = tag(inner, "e")!;
    if (
      !boostAddress(address) ||
      !hex.test(revision) ||
      tag(inner, "p") !== BOOST_RECIPIENT_PUBKEY ||
      tag(inner, "k") !== "30402" ||
      tag(inner, "amount") !== String(plan.amount_msat) ||
      tag(inner, "lnurl") !== lnurl ||
      tag(event, "p") !== BOOST_RECIPIENT_PUBKEY
    )
      return null;
    const relayTags = inner.tags.filter((entry) => entry[0] === "relays");
    if (relayTags.length !== 1) return null;
    checkedRelays(relayTags[0].slice(1));
    for (const [name, expected] of [
      ["P", inner.pubkey],
      ["amount", String(plan.amount_msat)],
      ["k", "30402"],
      ["lnurl", lnurl],
    ]) {
      const value = tag(event, name, false);
      if (value !== undefined && value !== expected) return null;
    }
    const innerMarker = inner.tags.find(
      (entry) => entry[0] === "vastgoed-boost",
    )!;
    const outerMarkers = event.tags.filter(
      (entry) => entry[0] === "vastgoed-boost",
    );
    if (
      outerMarkers.length > 1 ||
      (outerMarkers.length === 1 &&
        (outerMarkers[0].length !== innerMarker.length ||
          outerMarkers[0].some((value, index) => value !== innerMarker[index])))
    )
      return null;
    const outerAddress = tag(event, "a", false);
    const outerRevision = tag(event, "e", false);
    if (
      (outerAddress !== undefined && outerAddress !== address) ||
      (outerRevision !== undefined && outerRevision !== revision)
    )
      return null;
    // The verified provider signature covers both this exact description and invoice.
    const invoice = await validateBoostInvoice(
      tag(event, "bolt11")!,
      raw,
      now,
      false,
      "minibits-receipt",
    );
    if (
      (invoice.binding === "invoice-hash" &&
        (outerAddress !== address || outerRevision !== revision)) ||
      event.created_at < invoice.issued_at - 30 ||
      event.created_at > invoice.expires_at + 30 ||
      event.created_at < inner.created_at - 30 ||
      (invoice.binding === "invoice-hash" &&
        (invoice.issued_at < inner.created_at - 30 ||
          invoice.issued_at > inner.created_at + 30))
    )
      return null;
    const preimage = tag(event, "preimage", false);
    if (
      preimage !== undefined &&
      (!hex.test(preimage) ||
        (await hash(
          Uint8Array.from(preimage.match(/../g)!, (byte) => parseInt(byte, 16)),
        )) !== invoice.payment_hash)
    )
      return null;
    return {
      address,
      listing_event_id: revision,
      payment_hash: invoice.payment_hash,
      receipt_id: event.id,
      zap_id: inner.id,
      paid_at: event.created_at,
      duration_seconds: invoice.duration_seconds,
    };
  } catch {
    return null;
  }
}
