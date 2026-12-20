import { verifyEvent, type Event } from "nostr-tools";

export const BOOST_AMOUNT_MSAT = 100000;
export const BOOST_DURATION = 3600;
export const BOOST_HISTORY_TTL = 90;
export const BOOST_RECIPIENT = "vastgoed@minibits.cash";
export const BOOST_RECIPIENT_NPUB =
  "npub1vastg0edsr4jl4aajj3t6z7v3wm8z607erc3nwzpj5spt4y3jnhq4zd6g3";
export const BOOST_RECIPIENT_PUBKEY =
  "6760b43f2d80eb2fd7bd94a2bd0bcc8bb67169fec8f119b841952015d49194ee";
export const BOOST_PROVIDER_PUBKEY =
  "beeb48407a6f087ea8f76dc384a5d88c67ced9bd9fb0cdba90930210df3d92e7";
export const BOOST_LNURL_URL =
  "https://minibits.cash/.well-known/lnurlp/vastgoed";
export const BOOST_DEFAULT_RELAYS = ["wss://relay.minibits.cash"];

export type BoostPaymentErrorCode =
  | "provider-unavailable"
  | "provider-rejected"
  | "provider-incompatible"
  | "invoice-invalid";

export class BoostPaymentError extends Error {
  constructor(readonly code: BoostPaymentErrorCode) {
    super(code);
    this.name = "BoostPaymentError";
  }
}

export interface BoostPayment {
  address: string;
  listing_event_id: string;
  payment_hash: string;
  receipt_id: string;
  zap_id: string;
  paid_at: number;
}

export interface BoostPlacement {
  address: string;
  listing_event_id: string;
  payment_hash: string;
  receipt_id: string;
  starts_at: number;
  ends_at: number;
}

export interface BoostPaymentResult {
  payment: BoostPayment;
  donation: boolean;
  starts_at?: number;
  ends_at?: number;
}

export function boostAddress(
  value: unknown,
): { author: string; identifier: string } | null {
  if (typeof value !== "string" || value.length > 600) return null;
  const match = /^30402:([a-f0-9]{64}):(.+)$/.exec(value);
  return match && match[2].trim()
    ? { author: match[1], identifier: match[2] }
    : null;
}

export function verifiedBoostEvent(event: Event): boolean {
  try {
    const { id, pubkey, created_at, kind, tags, content, sig } = event;
    return verifyEvent({ id, pubkey, created_at, kind, tags, content, sig });
  } catch {
    return false;
  }
}

// Rebuild from history, not arrival order: overlapping payments are donations.
export function accountBoostPayments(
  payments: BoostPayment[],
  now: number,
): {
  placements: BoostPlacement[];
  results: Map<string, BoostPaymentResult>;
} {
  const ordered = [...payments]
    .filter(
      (payment) =>
        boostAddress(payment.address) &&
        [
          payment.payment_hash,
          payment.receipt_id,
          payment.zap_id,
          payment.listing_event_id,
        ].every((id) => /^[a-f0-9]{64}$/.test(id)) &&
        Number.isSafeInteger(payment.paid_at) &&
        payment.paid_at >= 0 &&
        payment.paid_at <= now,
    )
    .sort(
      (a, b) =>
        a.paid_at - b.paid_at ||
        a.payment_hash.localeCompare(b.payment_hash) ||
        a.receipt_id.localeCompare(b.receipt_id),
    );
  const results = new Map<string, BoostPaymentResult>();
  const windows = new Map<string, BoostPlacement>();
  for (const payment of ordered) {
    if (results.has(payment.payment_hash)) continue;
    const previous = windows.get(payment.address);
    if (previous && payment.paid_at < previous.ends_at) {
      results.set(payment.payment_hash, { payment, donation: true });
      continue;
    }
    const placement: BoostPlacement = {
      address: payment.address,
      listing_event_id: payment.listing_event_id,
      payment_hash: payment.payment_hash,
      receipt_id: payment.receipt_id,
      starts_at: payment.paid_at,
      ends_at: payment.paid_at + BOOST_DURATION,
    };
    windows.set(payment.address, placement);
    results.set(payment.payment_hash, {
      payment,
      donation: false,
      starts_at: placement.starts_at,
      ends_at: placement.ends_at,
    });
  }
  return {
    placements: [...windows.values()].filter(
      (window) => window.starts_at <= now && now < window.ends_at,
    ),
    results,
  };
}
