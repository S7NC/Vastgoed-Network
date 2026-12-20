import { afterEach, describe, expect, it, vi } from "vitest";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  verifyEvent,
  type Event,
  type EventTemplate,
} from "nostr-tools";
import { encodeBytes } from "nostr-tools/nip19";
import * as bolt11 from "@atomiqlabs/bolt11";
import {
  BOOST_AMOUNT_MSAT,
  BOOST_LNURL_URL,
  BOOST_PROVIDER_PUBKEY,
  BOOST_RECIPIENT,
  BOOST_RECIPIENT_PUBKEY,
} from "./boost-protocol";
import {
  requestBoostInvoice,
  validateBoostInvoice,
  validateBoostReceipt,
} from "./boost-payments";
import type { Listing } from "./model";

vi.mock("nostr-tools", async (original) => {
  const actual = await original<typeof import("nostr-tools")>();
  return { ...actual, generateSecretKey: vi.fn(actual.generateSecretKey) };
});

vi.mock("./boost-protocol", async (original) => ({
  ...(await original<typeof import("./boost-protocol")>()),
  BOOST_PROVIDER_PUBKEY: (await import("nostr-tools")).getPublicKey(
    new Uint8Array(32).fill(4),
  ),
}));

const provider = new Uint8Array(32).fill(4);
const payer = new Uint8Array(32).fill(2);
const author = getPublicKey(new Uint8Array(32).fill(5));
const address = `30402:${author}:home`;
const revision = "ab".repeat(32);
const time = 1800000000;
const encoder = new TextEncoder();
const lnurl = encodeBytes("lnurl", encoder.encode(BOOST_LNURL_URL));
const preimage = "12".repeat(32);
async function digest(bytes: Uint8Array) {
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
}
const hash = (raw: string) => digest(encoder.encode(raw));
const paymentHash = await digest(new Uint8Array(32).fill(0x12));

function zap(extra: Partial<EventTemplate> = {}): Event {
  return finalizeEvent(
    {
      kind: 9734,
      created_at: time,
      content: "",
      tags: [
        ["p", BOOST_RECIPIENT_PUBKEY],
        ["a", address],
        ["e", revision],
        ["k", "30402"],
        ["amount", String(BOOST_AMOUNT_MSAT)],
        ["lnurl", lnurl],
        ["relays", "wss://general.example"],
        ["vastgoed-boost", "v1"],
      ],
      ...extra,
    },
    payer,
  );
}
type InvoiceOptions = {
  h?: boolean;
  amount?: number;
  commitment?: string;
  expiry?: number;
  timestamp?: number;
  network?: "bc" | "tb";
  tags?: { tagName: string; data: string | number }[];
};
async function invoice(raw: string, opts: InvoiceOptions = {}) {
  const encoded = bolt11.encode({
    network: {
      bech32: opts.network ?? "bc",
      pubKeyHash: opts.network === "tb" ? 0x6f : 0,
      scriptHash: opts.network === "tb" ? 0xc4 : 5,
      wif: opts.network === "tb" ? 0xef : 0x80,
      validWitnessVersions: [0, 1],
    },
    millisatoshis: String(opts.amount ?? BOOST_AMOUNT_MSAT),
    timestamp: opts.timestamp ?? time,
    tags: [
      { tagName: "payment_hash", data: paymentHash },
      opts.h === false
        ? { tagName: "description", data: "ordinary invoice" }
        : {
            tagName: "purpose_commit_hash",
            data: opts.commitment ?? (await hash(raw)),
          },
      { tagName: "expire_time", data: opts.expiry ?? 600 },
      ...(opts.tags ?? []),
    ],
  });
  return bolt11.sign(encoded, "06".repeat(32)).paymentRequest!;
}
async function receipt(
  inner = zap(),
  opts: InvoiceOptions = {},
  extra: Partial<EventTemplate> = {},
  key = provider,
) {
  const raw = JSON.stringify(inner);
  return finalizeEvent(
    {
      kind: 9735,
      created_at: time + 1,
      content: "",
      tags: [
        ["p", BOOST_RECIPIENT_PUBKEY],
        ["a", address],
        ["e", revision],
        ["description", raw],
        ["bolt11", await invoice(raw, opts)],
      ],
      ...extra,
    },
    key,
  );
}
function retag(
  event: Event,
  name: string,
  value: string,
  key = provider,
): Event {
  return finalizeEvent(
    {
      ...event,
      tags: event.tags.map((tag) => (tag[0] === name ? [name, value] : tag)),
    },
    key,
  );
}
const listing = {
  address,
  pubkey: author,
  identifier: "home",
  id: revision,
} as Listing;
function metadata(extra: Record<string, unknown> = {}) {
  return {
    tag: "payRequest",
    allowsNostr: true,
    nostrPubkey: BOOST_PROVIDER_PUBKEY,
    minSendable: 1000,
    maxSendable: 100000000,
    callback: BOOST_LNURL_URL,
    metadata: JSON.stringify([
      ["text/plain", "Vastgoed"],
      ["text/identifier", BOOST_RECIPIENT],
    ]),
    ...extra,
  };
}
const json = (value: unknown) =>
  new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" },
  });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("direct invoice request", () => {
  it("uses the fixed recipient, guest signature, exact raw JSON commitment and callback parameters without publishing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(time * 1000);
    let raw = "";
    const fetcher = vi.fn(async (url: string, options: RequestInit) => {
      expect(options.redirect).toBe("error");
      expect(options.credentials).toBe("omit");
      if (fetcher.mock.calls.length === 1) {
        expect(url).toBe(BOOST_LNURL_URL);
        return json(metadata());
      }
      const callback = new URL(url);
      expect(callback.origin + callback.pathname).toBe(BOOST_LNURL_URL);
      expect(callback.searchParams.get("amount")).toBe("100000");
      expect(callback.searchParams.get("lnurl")).toBe(lnurl);
      raw = callback.searchParams.get("nostr")!;
      expect(vi.mocked(generateSecretKey).mock.results.at(-1)!.value).toEqual(
        new Uint8Array(32),
      );
      const inner = JSON.parse(raw);
      expect(verifyEvent(inner)).toBe(true);
      expect(inner.pubkey).not.toBe(author);
      expect(inner.pubkey).not.toBe(BOOST_RECIPIENT_PUBKEY);
      expect(Object.keys(inner)).toEqual([
        "id",
        "pubkey",
        "created_at",
        "kind",
        "tags",
        "content",
        "sig",
      ]);
      expect(inner.tags).toEqual(zap().tags);
      expect(BOOST_RECIPIENT_PUBKEY).toBe(
        "6760b43f2d80eb2fd7bd94a2bd0bcc8bb67169fec8f119b841952015d49194ee",
      );
      expect(BOOST_RECIPIENT).toBe("vastgoed@minibits.cash");
      return json({ pr: await invoice(raw) });
    });
    vi.stubGlobal("fetch", fetcher);
    const result = await requestBoostInvoice(listing, [
      "wss://general.example",
    ]);
    expect(result).toMatchObject({
      payment_hash: paymentHash,
      raw_zap: raw,
      address,
      listing_event_id: revision,
      expires_at: time + 600,
    });
    expect(result.zap_id).toBe(JSON.parse(raw).id);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([
    { nostrPubkey: "ff".repeat(32) },
    { allowsNostr: false },
    { minSendable: 100001 },
    { maxSendable: 99999 },
    { callback: "https://evil.example/.well-known/lnurlp/vastgoed" },
    { callback: "https://minibits.cash/callback" },
    { callback: BOOST_LNURL_URL + "?a=1" },
    { callback: BOOST_LNURL_URL + "#x" },
    {
      metadata: JSON.stringify([
        ["text/identifier", "vastgoednet@minibits.cash"],
      ]),
    },
    {
      metadata: JSON.stringify([
        ["text/identifier", BOOST_RECIPIENT],
        ["text/identifier", BOOST_RECIPIENT],
      ]),
    },
  ])(
    "rejects unsafe metadata before requesting an invoice: %j",
    async (extra) => {
      const fetcher = vi.fn(async () => json(metadata(extra)));
      vi.stubGlobal("fetch", fetcher);
      await expect(
        requestBoostInvoice(listing, ["wss://general.example"]),
      ).rejects.toThrow();
      expect(fetcher).toHaveBeenCalledTimes(1);
    },
  );
  it.each(
    [
      [],
      ["ws://general.example"],
      ["wss://relay.vastgoed.net/path"],
      ["wss://relay.vastgoed.net.:443/path"],
      Array(9).fill("wss://general.example"),
    ].map((relays) => ({ relays })),
  )(
    "rejects invalid/listing relay configuration $relays",
    async ({ relays }) => {
      const fetcher = vi.fn();
      vi.stubGlobal("fetch", fetcher);
      await expect(requestBoostInvoice(listing, relays)).rejects.toThrow();
      expect(fetcher).not.toHaveBeenCalled();
    },
  );
  it("rejects oversized streamed responses and does not retry", async () => {
    const fetcher = vi.fn(async () => new Response("x".repeat(32769)));
    vi.stubGlobal("fetch", fetcher);
    await expect(
      requestBoostInvoice(listing, ["wss://general.example"]),
    ).rejects.toThrow("too large");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("bounds HTTP to ten seconds and forwards cancellation", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn(
      (_url: string, options: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          options.signal!.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );
    vi.stubGlobal("fetch", fetcher);
    const result = requestBoostInvoice(listing, ["wss://general.example"]);
    const check = expect(result).rejects.toThrow("Aborted");
    await vi.advanceTimersByTimeAsync(10000);
    await check;
    const controller = new AbortController();
    const aborted = requestBoostInvoice(
      listing,
      ["wss://general.example"],
      controller.signal,
    );
    const checkAbort = expect(aborted).rejects.toThrow("Aborted");
    controller.abort();
    await checkAbort;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("fails a callback invoice with no h commitment before exposing it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(time * 1000);
    const fetcher = vi.fn(async (url: string) =>
      fetcher.mock.calls.length === 1
        ? json(metadata())
        : json({
            pr: await invoice(new URL(url).searchParams.get("nostr")!, {
              h: false,
            }),
          }),
    );
    vi.stubGlobal("fetch", fetcher);
    await expect(
      requestBoostInvoice(listing, ["wss://general.example"]),
    ).rejects.toThrow("commitment");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

describe("invoice validation", () => {
  it.each([
    { h: false },
    { amount: 99000 },
    { commitment: "00".repeat(32) },
    { network: "tb" as const },
    { timestamp: time + 31 },
    { timestamp: time - 31 },
    { expiry: 29 },
    { expiry: 86401 },
    { tags: [{ tagName: "purpose_commit_hash", data: "11".repeat(32) }] },
    { tags: [{ tagName: "description", data: "conflicting description" }] },
    { tags: [{ tagName: "expire_time", data: 601 }] },
    { tags: [{ tagName: "payment_hash", data: "22".repeat(32) }] },
  ])("rejects invalid invoice %j", async (options) => {
    const raw = JSON.stringify(zap());
    await expect(
      validateBoostInvoice(await invoice(raw, options), raw, time),
    ).rejects.toThrow();
  });
  it("hashes exact UTF-8 bytes, not a parsed/re-serialized request", async () => {
    const raw = JSON.stringify(zap());
    await expect(
      validateBoostInvoice(await invoice(raw), raw + " ", time),
    ).rejects.toThrow();
    await expect(
      validateBoostInvoice(await invoice(raw), raw, time + 90000, false),
    ).resolves.toMatchObject({ payment_hash: paymentHash });
  });
  it("allows thirty seconds remaining and rejects a corrupt invoice signature/checksum", async () => {
    const raw = JSON.stringify(zap());
    const pr = await invoice(raw, { expiry: 30 });
    await expect(validateBoostInvoice(pr, raw, time)).resolves.toBeDefined();
    await expect(
      validateBoostInvoice(
        pr.slice(0, -1) + (pr.endsWith("q") ? "p" : "q"),
        raw,
        time,
      ),
    ).rejects.toThrow();
  });
});

describe("receipt verification", () => {
  it("accepts a pinned, committed receipt from an unrelated payer without requiring a preimage", async () => {
    const inner = zap();
    const event = await receipt(inner);
    expect(await validateBoostReceipt(event, time + 1)).toEqual({
      address,
      listing_event_id: revision,
      payment_hash: paymentHash,
      receipt_id: event.id,
      zap_id: inner.id,
      paid_at: time + 1,
    });
    expect(await validateBoostReceipt(event, time + 90000)).not.toBeNull();
  });
  it("does not trust nostr-tools' cached verified symbol on modified outer or inner events", async () => {
    const event = await receipt();
    expect(verifyEvent(event)).toBe(true);
    event.created_at++;
    expect(await validateBoostReceipt(event, time + 2)).toBeNull();
    const inner = zap();
    inner.content = "forged";
    expect(
      await validateBoostReceipt(await receipt(inner), time + 1),
    ).toBeNull();
    const forged = zap();
    forged.tags[0][1] = "aa".repeat(32);
    expect(
      await validateBoostReceipt(await receipt(forged), time + 1),
    ).toBeNull();
  });
  it.each(["p", "a", "e", "description", "bolt11"])(
    "rejects missing and duplicate outer %s",
    async (name) => {
      const good = await receipt();
      for (const tags of [
        good.tags.filter((t) => t[0] !== name),
        [...good.tags, good.tags.find((t) => t[0] === name)!],
      ]) {
        expect(
          await validateBoostReceipt(
            finalizeEvent({ ...good, tags }, provider),
            time + 1,
          ),
        ).toBeNull();
      }
    },
  );
  it.each([
    ["p", "aa".repeat(32)],
    ["a", `30402:${author}:other`],
    ["e", "cc".repeat(32)],
    ["P", author],
    ["amount", "99999"],
    ["k", "1"],
    ["lnurl", "wrong"],
  ])("rejects wrong/conflicting outer %s", async (name, value) => {
    const good = await receipt();
    const tags = good.tags.some((t) => t[0] === name)
      ? good.tags.map((t) => (t[0] === name ? [name, value] : t))
      : [...good.tags, [name, value]];
    expect(
      await validateBoostReceipt(
        finalizeEvent({ ...good, tags }, provider),
        time + 1,
      ),
    ).toBeNull();
  });
  it.each([
    ["p", "aa".repeat(32)],
    ["a", "bad-address"],
    ["e", "not-an-id"],
    ["amount", "99999"],
    ["k", "1"],
    ["lnurl", "wrong"],
    ["vastgoed-boost", "v2"],
    ["relays", "wss://relay.vastgoed.net/path"],
  ])("rejects invalid signed inner %s", async (name, value) => {
    const inner = retag(zap(), name, value, payer);
    expect(
      await validateBoostReceipt(await receipt(inner), time + 1),
    ).toBeNull();
  });
  it.each(["p", "a", "e", "k", "amount", "lnurl", "vastgoed-boost", "relays"])(
    "rejects missing or duplicate inner %s",
    async (name) => {
      const inner = zap();
      for (const tags of [
        inner.tags.filter((t) => t[0] !== name),
        [...inner.tags, inner.tags.find((t) => t[0] === name)!],
      ])
        expect(
          await validateBoostReceipt(await receipt(zap({ tags })), time + 1),
        ).toBeNull();
    },
  );
  it("requires an exact two-field marker, empty request content, and provider signature", async () => {
    const tags = zap().tags.map((t) =>
      t[0] === "vastgoed-boost" ? [...t, "extra"] : t,
    );
    expect(
      await validateBoostReceipt(await receipt(zap({ tags })), time + 1),
    ).toBeNull();
    expect(
      await validateBoostReceipt(
        await receipt(zap({ content: "tip" })),
        time + 1,
      ),
    ).toBeNull();
    expect(
      await validateBoostReceipt(await receipt(zap(), {}, {}, payer), time + 1),
    ).toBeNull();
  });
  it("checks preimages only when supplied and does not return them", async () => {
    const good = await receipt();
    const withPreimage = finalizeEvent(
      {
        ...good,
        tags: [
          ...good.tags,
          ["preimage", preimage],
          ["P", getPublicKey(payer)],
        ],
      },
      provider,
    );
    const payment = await validateBoostReceipt(withPreimage, time + 1);
    expect(payment).not.toBeNull();
    expect(payment).not.toHaveProperty("preimage");
    expect(
      await validateBoostReceipt(
        retag(withPreimage, "preimage", "13".repeat(32)),
        time + 1,
      ),
    ).toBeNull();
  });
  it("requires the paid timestamp inside the invoice/request window with at most thirty seconds skew", async () => {
    expect(
      await validateBoostReceipt(
        await receipt(zap(), {}, { created_at: time + 630 }),
        time + 630,
      ),
    ).not.toBeNull();
    expect(
      await validateBoostReceipt(
        await receipt(zap(), {}, { created_at: time + 631 }),
        time + 631,
      ),
    ).toBeNull();
    expect(
      await validateBoostReceipt(
        await receipt(zap(), {}, { created_at: time - 31 }),
        time,
      ),
    ).toBeNull();
    expect(
      await validateBoostReceipt(
        await receipt(zap(), {}, { created_at: time + 31 }),
        time,
      ),
    ).toBeNull();
    expect(
      await validateBoostReceipt(
        await receipt(zap({ created_at: time + 32 })),
        time + 32,
      ),
    ).toBeNull();
  });
  it("rejects wrong amount, missing h and a replay against a different listing", async () => {
    expect(
      await validateBoostReceipt(await receipt(zap(), { h: false }), time + 1),
    ).toBeNull();
    expect(
      await validateBoostReceipt(
        await receipt(zap(), { amount: 200000 }),
        time + 1,
      ),
    ).toBeNull();
    const original = await receipt();
    expect(
      await validateBoostReceipt(
        retag(original, "a", `30402:${author}:replay`),
        time + 1,
      ),
    ).toBeNull();
  });
  it("bounds receipt content, tags and wire sizes", async () => {
    const good = await receipt();
    for (const extra of [
      { content: "x".repeat(1025) },
      {
        tags: [
          ...good.tags,
          ...Array.from({ length: 28 }, () => ["extra", "tag"]),
        ],
      },
      { tags: [...good.tags, ["extra", "x".repeat(16385)]] },
    ])
      expect(
        await validateBoostReceipt(
          finalizeEvent({ ...good, ...extra }, provider),
          time + 1,
        ),
      ).toBeNull();
  });
});
