import { describe, expect, it } from "vitest";
import { nip19 } from "nostr-tools";
import {
  accountBoostPayments,
  BOOST_DURATION,
  BOOST_OPTIONS,
  boostPlan,
  boostRequestPlan,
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
  duration_seconds = BOOST_DURATION,
): BoostPayment => ({
  address: target,
  paid_at,
  duration_seconds,
  payment_hash: hex(id),
  receipt_id: hex(id + 100),
  zap_id: hex(id + 200),
  listing_event_id: hex(id + 300),
});

describe("receipt-based boost accounting", () => {
  it("offers only one hour, one day and one week at 100 sats per hour", () => {
    expect(BOOST_OPTIONS.map((option) => option.label)).toEqual([
      "1 hour",
      "1 day",
      "1 week",
    ]);
    expect([1, 24, 168].map(boostPlan)).toEqual([
      {
        hours: 1,
        label: "1 hour",
        amount_msat: 100000,
        duration_seconds: 3600,
      },
      {
        hours: 24,
        label: "1 day",
        amount_msat: 2400000,
        duration_seconds: 86400,
      },
      {
        hours: 168,
        label: "1 week",
        amount_msat: 16800000,
        duration_seconds: 604800,
      },
    ]);
    for (const invalid of [
      0,
      -1,
      2,
      12,
      169,
      1.5,
      "24",
      null,
      undefined,
      Infinity,
    ]) {
      expect(boostPlan(invalid)).toBeNull();
    }
  });

  it("preserves published v1 hours and reads only canonical signed v2 durations", () => {
    expect(boostRequestPlan([["vastgoed-boost", "v1"]])).toEqual(boostPlan(1));
    for (const hours of [1, 24, 168])
      expect(
        boostRequestPlan([["vastgoed-boost", "v2", String(hours)]]),
      ).toEqual(boostPlan(hours));
    for (const tags of [
      null,
      [],
      [["vastgoed-boost", "v1", "168"]],
      [["vastgoed-boost", "v2"]],
      [["vastgoed-boost", "v3", "168"]],
      [["vastgoed-boost", "v2", "024"]],
      [["vastgoed-boost", "v2", "24.0"]],
      [["vastgoed-boost", "v2", "169"]],
      [["vastgoed-boost", "v2", {}]],
      [
        ["vastgoed-boost", "v1"],
        ["vastgoed-boost", "v2", "168"],
      ],
    ])
      expect(boostRequestPlan(tags)).toBeNull();
  });

  it.each([1, 24, 168])(
    "grants exactly the verified %i-hour duration",
    (hours) => {
      const plan = boostPlan(hours)!;
      const paid = payment(1, 1000, address, plan.duration_seconds);
      const end = 1000 + plan.duration_seconds;
      expect(accountBoostPayments([paid], end - 1).placements).toMatchObject([
        { starts_at: 1000, ends_at: end },
      ]);
      expect(accountBoostPayments([paid], end).placements).toEqual([]);
    },
  );

  it("does not extend or queue an active day when a week is paid during it", () => {
    const day = payment(1, 1000, address, 86400);
    const donatedWeek = payment(2, 2000, address, 604800);
    const next = payment(3, 87400);
    const first = accountBoostPayments([donatedWeek, day], 3000);
    expect(first.placements).toMatchObject([{ ends_at: 87400 }]);
    expect(first.results.get(donatedWeek.payment_hash)?.donation).toBe(true);
    expect(accountBoostPayments([day, donatedWeek], 87400).placements).toEqual(
      [],
    );
    expect(
      accountBoostPayments([day, donatedWeek, next], 87400).placements,
    ).toMatchObject([{ starts_at: 87400, ends_at: 91000 }]);
  });

  it("rejects unsupported, fractional, missing, or overflowing durations", () => {
    for (const duration_seconds of [
      0,
      -1,
      7200,
      3600.5,
      604801,
      undefined,
      "604800",
      Infinity,
    ])
      expect(
        accountBoostPayments(
          [{ ...payment(1, 1000), duration_seconds } as BoostPayment],
          2000,
        ).placements,
      ).toEqual([]);
    expect(
      accountBoostPayments(
        [payment(1, Number.MAX_SAFE_INTEGER - 100, address, 604800)],
        Number.MAX_SAFE_INTEGER,
      ).placements,
    ).toEqual([]);
  });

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
