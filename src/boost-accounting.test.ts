import { describe, expect, it } from "vitest";
import { nip19 } from "nostr-tools";
import {
  accountBoostPayments,
  BOOST_DURATION,
  BOOST_RECIPIENT,
  BOOST_RECIPIENT_NPUB,
  BOOST_RECIPIENT_PUBKEY,
  BOOST_LNURL_URL,
  type BoostPayment,
} from "./boost-protocol";

const address = `30402:${"a".repeat(64)}:home`;
const hex = (id: number) => id.toString(16).padStart(64, "0");
const payment = (
  id: number,
  paid_at: number,
  target = address,
): BoostPayment => ({
  address: target,
  paid_at,
  payment_hash: hex(id),
  receipt_id: hex(id + 100),
  zap_id: hex(id + 200),
  listing_event_id: hex(id + 300),
});

describe("receipt-based boost accounting", () => {
  it("pins the supplied Vastgoed npub and its updated Lightning address", () => {
    expect(nip19.decode(BOOST_RECIPIENT_NPUB)).toEqual({
      type: "npub",
      data: BOOST_RECIPIENT_PUBKEY,
    });
    expect(BOOST_RECIPIENT).toBe("vastgoed@minibits.cash");
    expect(BOOST_LNURL_URL).toBe(
      "https://minibits.cash/.well-known/lnurlp/vastgoed",
    );
  });

  it("grants one hour, counts overlap only as a donation, and renews only at the end", () => {
    const first = payment(1, 1000),
      donation = payment(2, 2000),
      renewal = payment(3, 4600);
    const initial = accountBoostPayments([donation, first], 2500);
    expect(initial.placements).toMatchObject([
      { starts_at: 1000, ends_at: 4600, payment_hash: first.payment_hash },
    ]);
    expect(initial.results.get(donation.payment_hash)).toMatchObject({
      donation: true,
    });
    expect(accountBoostPayments([first, donation], 4600).placements).toEqual(
      [],
    );
    expect(
      accountBoostPayments([renewal, donation, first], 4600).placements,
    ).toMatchObject([{ starts_at: 4600, ends_at: 8200 }]);
  });

  it("does not queue donated time or start time on receipt arrival", () => {
    const result = accountBoostPayments(
      [payment(1, 0), payment(2, 3599)],
      3601,
    );
    expect(result.placements).toEqual([]);
    expect(result.results.get(hex(2))?.donation).toBe(true);
  });

  it("deduplicates across receipt IDs and listing targets, not just relay event IDs", () => {
    const first = payment(1, 1000);
    const copies = [
      first,
      { ...first, receipt_id: hex(9) },
      { ...first, address: address + "other", receipt_id: hex(999) },
    ];
    const result = accountBoostPayments(copies, 1500);
    expect(result.results.size).toBe(1);
    expect(result.placements).toHaveLength(1);
    expect(result.placements[0].ends_at).toBe(1000 + BOOST_DURATION);
  });

  it("uses deterministic payment-hash ties and independent windows for different listings", () => {
    const inputs = [
      payment(2, 1000),
      payment(1, 1000),
      payment(3, 1000, address + "other"),
    ];
    const forward = accountBoostPayments(inputs, 1500),
      backward = accountBoostPayments([...inputs].reverse(), 1500);
    expect(forward).toEqual(backward);
    expect(forward.placements).toHaveLength(2);
    expect(forward.results.get(hex(2))?.donation).toBe(true);
  });

  it("needs earlier history to classify a recent overlap correctly", () => {
    const inputs = [
      payment(1, 0),
      payment(2, 3500),
      payment(3, 3600),
      payment(4, 7199),
      payment(5, 7200),
    ];
    const result = accountBoostPayments(inputs, 7300);
    expect(result.placements).toMatchObject([
      { starts_at: 7200, ends_at: 10800 },
    ]);
    expect(result.results.get(hex(4))?.donation).toBe(true);
  });

  it("recomputes late backfill chronologically without extending a prior boost", () => {
    expect(
      accountBoostPayments([payment(2, 3550)], 4000).placements,
    ).toHaveLength(1);
    const complete = accountBoostPayments(
      [payment(2, 3550), payment(1, 0)],
      4000,
    );
    expect(complete.placements).toEqual([]);
    expect(complete.results.get(hex(2))?.donation).toBe(true);
  });

  it("rejects malformed or future payment records and never mutates its input", () => {
    const valid = payment(1, 1000);
    const inputs = [
      valid,
      payment(2, 2000),
      { ...payment(3, 1500), address: "bad" },
      { ...payment(4, 1500), receipt_id: "bad" },
    ];
    const before = structuredClone(inputs);
    expect(accountBoostPayments(inputs, 1500).placements).toHaveLength(1);
    expect(inputs).toEqual(before);
  });
});
