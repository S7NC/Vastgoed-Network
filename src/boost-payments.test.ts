import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import * as bech32 from "bech32";
import {
  BOOST_AMOUNT_MSAT,
  BOOST_LNURL_URL,
  BOOST_PROVIDER_PUBKEY,
  BOOST_RECIPIENT,
  BOOST_RECIPIENT_PUBKEY,
  BoostPaymentError,
  accountBoostPayments,
  type BoostHours,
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
const plans = [
  { hours: 1, amount_msat: 100000, duration_seconds: 3600 },
  { hours: 24, amount_msat: 2400000, duration_seconds: 86400 },
  { hours: 168, amount_msat: 16800000, duration_seconds: 604800 },
] as const;
function plannedZap(hours: BoostHours): Event {
  return zap({
    tags: zap().tags.map((tag) => {
      if (tag[0] === "amount") return ["amount", String(hours * 100000)];
      if (tag[0] === "vastgoed-boost")
        return ["vastgoed-boost", "v2", String(hours)];
      return tag;
    }),
  });
}
type InvoiceOptions = {
  h?: boolean;
  description?: string;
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
        ? {
            tagName: "description",
            data: opts.description ?? "ordinary invoice",
          }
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
const native: InvoiceOptions = { h: false, description: "" };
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
    maxSendable: 1000000000,
    callback: BOOST_LNURL_URL,
    metadata: JSON.stringify([
      [
        "text/plain",
        "Pay to vastgoed@minibits.cash with Lightning. Receiver will receive ecash into Minibits Wallet.",
      ],
      ["text/identifier", BOOST_RECIPIENT],
    ]),
    commentAllowed: 100,
    ...extra,
  };
}
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("Unexpected HTTP")),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("direct invoice request", () => {
  describe.each(plans)("$hours-hour preset", (plan) => {
    it.each([{}, native])(
      "binds the signed marker, callback and invoice to the selected plan: %j",
      async (options) => {
        vi.useFakeTimers();
        vi.setSystemTime(time * 1000);
        const fetcher = vi.fn(async (url: string) => {
          if (fetcher.mock.calls.length === 1)
            return json(
              metadata({
                minSendable: plan.amount_msat,
                maxSendable: plan.amount_msat,
              }),
            );
          const callback = new URL(url);
          expect(callback.searchParams.get("amount")).toBe(
            String(plan.amount_msat),
          );
          const raw = callback.searchParams.get("nostr")!;
          const inner = JSON.parse(raw);
          expect(verifyEvent(inner)).toBe(true);
          expect(inner.tags).toEqual(plannedZap(plan.hours).tags);
          expect(inner.tags).toHaveLength(8);
          return json({
            pr: await invoice(raw, { ...options, amount: plan.amount_msat }),
            hours: 2,
            amount_msat: 1,
            duration_seconds: 1,
          });
        });
        vi.stubGlobal("fetch", fetcher);
        const result = await requestBoostInvoice(
          listing,
          ["wss://general.example"],
          plan.hours,
        );
        expect(result).toMatchObject({
          ...plan,
          binding: options === native ? "provider-receipt" : "invoice-hash",
          payment_hash: paymentHash,
          expires_at: time + 600,
        });
        expect(bolt11.decode(result.bolt11).millisatoshis).toBe(
          String(plan.amount_msat),
        );
        expect(fetcher).toHaveBeenCalledTimes(2);
      },
    );
    it.each(["minSendable", "maxSendable"])(
      "rejects metadata whose %s excludes the selected price before the callback",
      async (bound) => {
        const fetcher = vi.fn(async () =>
          json(
            metadata({
              [bound]: plan.amount_msat + (bound === "minSendable" ? 1 : -1),
            }),
          ),
        );
        vi.stubGlobal("fetch", fetcher);
        await expect(
          requestBoostInvoice(listing, ["wss://general.example"], plan.hours),
        ).rejects.toMatchObject({ code: "provider-incompatible" });
        expect(fetcher).toHaveBeenCalledTimes(1);
      },
    );
    it.each([{}, native])(
      "rejects callback invoices priced for another duration: %j",
      async (options) => {
        vi.useFakeTimers();
        vi.setSystemTime(time * 1000);
        const fetcher = vi.fn(async (url: string) =>
          fetcher.mock.calls.length === 1
            ? json(metadata())
            : json({
                pr: await invoice(new URL(url).searchParams.get("nostr")!, {
                  ...options,
                  amount: plan.hours === 1 ? 2400000 : 100000,
                }),
              }),
        );
        vi.stubGlobal("fetch", fetcher);
        await expect(
          requestBoostInvoice(listing, ["wss://general.example"], plan.hours),
        ).rejects.toMatchObject({ code: "invoice-invalid" });
        expect(fetcher).toHaveBeenCalledTimes(2);
      },
    );
  });
  it.each([
    0,
    -1,
    2,
    23,
    25,
    167,
    169,
    1.5,
    24.5,
    NaN,
    Infinity,
    "1",
    "24",
    "168",
    null,
    false,
    {},
  ])("rejects unsupported hours before HTTP: %j", async (hours) => {
    await expect(
      requestBoostInvoice(
        listing,
        ["wss://general.example"],
        hours as BoostHours,
      ),
    ).rejects.toMatchObject({ code: "invoice-invalid" });
    expect(fetch).not.toHaveBeenCalled();
  });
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
      expect(inner.tags).toEqual(
        zap().tags.map((tag) =>
          tag[0] === "vastgoed-boost" ? ["vastgoed-boost", "v2", "1"] : tag,
        ),
      );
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
      binding: "invoice-hash",
      payment_hash: paymentHash,
      raw_zap: raw,
      address,
      listing_event_id: revision,
      expires_at: time + 600,
      hours: 1,
      amount_msat: 100000,
      duration_seconds: 3600,
    });
    expect(result.zap_id).toBe(JSON.parse(raw).id);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("uses native empty-description pooled invoices only after all fixed provider pins validate, without granting entitlement", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(time * 1000);
    const fetcher = vi.fn(async (url: string) => {
      if (fetcher.mock.calls.length === 1) return json(metadata());
      const callback = new URL(url);
      expect(callback.origin + callback.pathname).toBe(BOOST_LNURL_URL);
      expect(callback.searchParams.get("amount")).toBe("100000");
      return json({
        pr: await invoice(callback.searchParams.get("nostr")!, {
          ...native,
          timestamp: time - 300,
        }),
        routes: [],
        paid: true,
      });
    });
    vi.stubGlobal("fetch", fetcher);
    const result = await requestBoostInvoice(listing, [
      "wss://general.example",
    ]);
    expect(result).toMatchObject({
      binding: "provider-receipt",
      payment_hash: paymentHash,
      expires_at: time + 300,
      hours: 1,
      amount_msat: 100000,
      duration_seconds: 3600,
      address,
      listing_event_id: revision,
    });
    expect(verifyEvent(JSON.parse(result.raw_zap))).toBe(true);
    expect(result).not.toHaveProperty("paid");
    expect(result).not.toHaveProperty("paid_at");
    expect(result).not.toHaveProperty("receipt_id");
    await expect(
      validateBoostInvoice(result.bolt11, result.raw_zap, time),
    ).rejects.toMatchObject({ code: "invoice-invalid" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([
    { nostrPubkey: "ff".repeat(32) },
    { allowsNostr: false },
    { minSendable: 100001 },
    { minSendable: 0 },
    { minSendable: "1000" },
    { maxSendable: 99999 },
    { callback: "https://evil.example/.well-known/lnurlp/vastgoed" },
    { callback: "https://minibits.cash/callback" },
    { callback: "http://minibits.cash/.well-known/lnurlp/vastgoed" },
    { callback: "https://user@minibits.cash/.well-known/lnurlp/vastgoed" },
    { callback: "not a URL" },
    { callback: BOOST_LNURL_URL + "?a=1" },
    { callback: BOOST_LNURL_URL + "#x" },
    { metadata: "not JSON" },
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
      ).rejects.toMatchObject({ code: "provider-incompatible" });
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
    ).rejects.toMatchObject({ code: "provider-unavailable" });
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
    const check = expect(result).rejects.toMatchObject({
      code: "provider-unavailable",
    });
    await vi.advanceTimersByTimeAsync(10000);
    await check;
    const controller = new AbortController();
    const aborted = requestBoostInvoice(
      listing,
      ["wss://general.example"],
      1,
      controller.signal,
    );
    const checkAbort = expect(aborted).rejects.toMatchObject({
      code: "provider-unavailable",
    });
    controller.abort();
    await checkAbort;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("also bounds the callback to ten seconds after metadata succeeds, without retrying", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn((_url: string, options: RequestInit) => {
      if (fetcher.mock.calls.length === 1)
        return Promise.resolve(json(metadata()));
      return new Promise<Response>((_resolve, reject) => {
        options.signal!.addEventListener("abort", () =>
          reject(new DOMException("private URL", "AbortError")),
        );
      });
    });
    vi.stubGlobal("fetch", fetcher);
    const result = requestBoostInvoice(listing, ["wss://general.example"]);
    const check = expect(result).rejects.toMatchObject({
      code: "provider-unavailable",
      message: "provider-unavailable",
    });
    await vi.advanceTimersByTimeAsync(10000);
    await check;
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it("rejects nonempty plaintext callback descriptions rather than silently accepting arbitrary LNURL invoices", async () => {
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
    ).rejects.toMatchObject({ code: "invoice-invalid" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  for (const phase of ["metadata", "callback"]) {
    it.each([
      {
        status: 200,
        body: {
          status: "ERROR",
          reason: "private https://example.com/?nostr=raw",
        },
      },
      { status: 400, body: { status: "ERROR", reason: "private invoice" } },
      {
        status: 503,
        body: { error: { name: "ERROR", message: "private raw zap" } },
      },
      { status: 200, body: { error: "private error", pr: "private invoice" } },
      {
        status: 400,
        body: { error: { message: "private error" }, pr: "private invoice" },
      },
      {
        status: 200,
        body: {
          status: "ERROR",
          reason: "private error",
          pr: "private invoice",
        },
      },
    ])(
      `reports sanitized ${phase} provider rejections before interpreting pr: %j`,
      async ({ status, body }) => {
        const fetcher = vi.fn(async () =>
          phase === "callback" && fetcher.mock.calls.length === 1
            ? json(metadata())
            : json(body, status),
        );
        vi.stubGlobal("fetch", fetcher);
        await expect(
          requestBoostInvoice(listing, ["wss://general.example"]),
        ).rejects.toMatchObject({
          name: "BoostPaymentError",
          code: "provider-rejected",
          message: "provider-rejected",
        });
        expect(fetcher).toHaveBeenCalledTimes(phase === "metadata" ? 1 : 2);
      },
    );
    it.each(["network", "http", "redirect", "stream", "size"])(
      `reports ${phase} transport failure as unavailable without leaking payloads: %s`,
      async (failure) => {
        const fetcher = vi.fn(async () => {
          if (phase === "callback" && fetcher.mock.calls.length === 1)
            return json(metadata());
          if (failure === "network")
            throw new TypeError("private callback URL");
          if (failure === "http")
            return new Response("private HTML", { status: 502 });
          if (failure === "redirect")
            return new Response(null, { status: 302 });
          if (failure === "size")
            return new Response("x", {
              headers: { "content-length": "32769" },
            });
          return new Response(
            new ReadableStream({
              start(controller) {
                controller.error(new Error("private stream URL"));
              },
            }),
          );
        });
        vi.stubGlobal("fetch", fetcher);
        await expect(
          requestBoostInvoice(listing, ["wss://general.example"]),
        ).rejects.toMatchObject({
          code: "provider-unavailable",
          message: "provider-unavailable",
        });
        expect(fetcher).toHaveBeenCalledTimes(phase === "metadata" ? 1 : 2);
      },
    );
    it(`classifies malformed successful ${phase} JSON as incompatible`, async () => {
      const fetcher = vi.fn(async () =>
        phase === "callback" && fetcher.mock.calls.length === 1
          ? json(metadata())
          : new Response("private invalid JSON"),
      );
      vi.stubGlobal("fetch", fetcher);
      await expect(
        requestBoostInvoice(listing, ["wss://general.example"]),
      ).rejects.toMatchObject({ code: "provider-incompatible" });
    });
  }
  it("classifies a callback with no invoice as incompatible and a malformed invoice as invalid", async () => {
    for (const [body, code] of [
      [{ routes: [] }, "provider-incompatible"],
      [{ pr: "private invalid invoice" }, "invoice-invalid"],
    ] as const) {
      const fetcher = vi.fn(async () =>
        fetcher.mock.calls.length === 1 ? json(metadata()) : json(body),
      );
      vi.stubGlobal("fetch", fetcher);
      await expect(
        requestBoostInvoice(listing, ["wss://general.example"]),
      ).rejects.toMatchObject({ code, message: code });
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
  });
  it("does not start HTTP when cancellation already happened", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      requestBoostInvoice(
        listing,
        ["wss://general.example"],
        1,
        controller.signal,
      ),
    ).rejects.toBeInstanceOf(BoostPaymentError);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("invoice validation", () => {
  it.each(plans)(
    "derives the $hours-hour plan from the raw request for both invoice profiles without requiring a request signature",
    async (plan) => {
      const raw = JSON.stringify({
        ...plannedZap(plan.hours),
        sig: "00".repeat(64),
      });
      for (const options of [{}, native]) {
        await expect(
          validateBoostInvoice(
            await invoice(raw, { ...options, amount: plan.amount_msat }),
            raw,
            time,
            true,
            "minibits-receipt",
          ),
        ).resolves.toMatchObject(plan);
      }
    },
  );
  it.each([{}, native])(
    "keeps the week boost separate from the maximum 24-hour invoice validity: %j",
    async (options) => {
      const raw = JSON.stringify(plannedZap(168));
      await expect(
        validateBoostInvoice(
          await invoice(raw, { ...options, amount: 16800000, expiry: 86400 }),
          raw,
          time,
          true,
          "minibits-receipt",
        ),
      ).resolves.toMatchObject({
        duration_seconds: 604800,
        expires_at: time + 86400,
      });
      for (const expiry of [86401, 604800]) {
        await expect(
          validateBoostInvoice(
            await invoice(raw, { ...options, amount: 16800000, expiry }),
            raw,
            time,
            true,
            "minibits-receipt",
          ),
        ).rejects.toMatchObject({ code: "invoice-invalid" });
      }
    },
  );
  it.each(["not JSON", "null", "[]", "{}", '{"tags":null}', '{"tags":[null]}'])(
    "rejects malformed raw requests: %s",
    async (raw) => {
      await expect(
        validateBoostInvoice(await invoice(raw), raw, time),
      ).rejects.toMatchObject({ code: "invoice-invalid" });
    },
  );
  it("keeps empty-d invoices strict by default and labels native authorization as a receipt dependency", async () => {
    const raw = JSON.stringify(zap());
    const pr = await invoice(raw, native);
    await expect(validateBoostInvoice(pr, raw, time)).rejects.toMatchObject({
      code: "invoice-invalid",
    });
    await expect(
      validateBoostInvoice(pr, raw, time, true, "invoice-hash"),
    ).rejects.toMatchObject({ code: "invoice-invalid" });
    await expect(
      validateBoostInvoice(pr, raw, time, true, "minibits-receipt"),
    ).resolves.toMatchObject({
      binding: "provider-receipt",
      payment_hash: paymentHash,
    });
  });
  it.each(["invoice-hash", "minibits-receipt"] as const)(
    "retains exact UTF-8 hash commitments under %s policy",
    async (policy) => {
      const raw = JSON.stringify({ ...zap(), content: "\u00e9" });
      const pr = await invoice(raw);
      await expect(
        validateBoostInvoice(pr, raw, time, true, policy),
      ).resolves.toMatchObject({ binding: "invoice-hash" });
      for (const changed of [raw + " ", raw.replace("\u00e9", "\\u00e9")]) {
        await expect(
          validateBoostInvoice(pr, changed, time, true, policy),
        ).rejects.toMatchObject({ code: "invoice-invalid" });
      }
    },
  );
  it.each([
    { h: false },
    { commitment: "00".repeat(32) },
    { tags: [{ tagName: "purpose_commit_hash", data: "11".repeat(32) }] },
    { tags: [{ tagName: "description", data: "" }] },
    { ...native, tags: [{ tagName: "description", data: "" }] },
    {
      ...native,
      tags: [{ tagName: "purpose_commit_hash", data: "11".repeat(32) }],
    },
    { ...native, amount: 99000 },
    { ...native, network: "tb" as const },
    { ...native, timestamp: time + 31 },
    { ...native, timestamp: time - 600 },
    { ...native, expiry: 29 },
    { ...native, expiry: 86401 },
    { ...native, tags: [{ tagName: "expire_time", data: 601 }] },
    { ...native, tags: [{ tagName: "payment_hash", data: "22".repeat(32) }] },
  ])(
    "never downgrades bad commitments or payment constraints under native policy: %j",
    async (options) => {
      const raw = JSON.stringify(zap());
      await expect(
        validateBoostInvoice(
          await invoice(raw, options),
          raw,
          time,
          true,
          "minibits-receipt",
        ),
      ).rejects.toMatchObject({ code: "invoice-invalid" });
    },
  );
  it("allows an active pooled invoice before the request only for the native binding, not for h invoices under native policy", async () => {
    const raw = JSON.stringify(zap());
    await expect(
      validateBoostInvoice(
        await invoice(raw, { ...native, timestamp: time - 300 }),
        raw,
        time,
        true,
        "minibits-receipt",
      ),
    ).resolves.toMatchObject({
      binding: "provider-receipt",
      issued_at: time - 300,
      expires_at: time + 300,
    });
    await expect(
      validateBoostInvoice(
        await invoice(raw, { timestamp: time - 300 }),
        raw,
        time,
        true,
        "minibits-receipt",
      ),
    ).rejects.toMatchObject({ code: "invoice-invalid" });
  });
  it.each([{}, native])(
    "rejects checksum corruption and invalid signatures even with a recomputed checksum: %j",
    async (options) => {
      const raw = JSON.stringify(zap());
      const payee = bolt11.decode(await invoice(raw, options)).payeeNodeKey!;
      const pr = await invoice(raw, {
        ...options,
        tags: [{ tagName: "payee_node_key", data: payee }],
      });
      await expect(
        validateBoostInvoice(pr, raw, time, true, "minibits-receipt"),
      ).resolves.toBeDefined();
      const encoded = bech32.decode(pr, 12000);
      encoded.words[encoded.words.length - 10] ^= 1;
      const corruptSignature = bech32.encode(
        encoded.prefix,
        encoded.words,
        12000,
      );
      for (const invalid of [
        pr.slice(0, -1) + (pr.endsWith("q") ? "p" : "q"),
        corruptSignature,
      ]) {
        await expect(
          validateBoostInvoice(invalid, raw, time, true, "minibits-receipt"),
        ).rejects.toMatchObject({ code: "invoice-invalid" });
      }
    },
  );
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

describe.each([{}, native])(
  "strict request plans for invoices and receipts: %j",
  (options) => {
    it.each(
      [
        [],
        ["vastgoed-boost"],
        ["vastgoed-boost", "v1", "1"],
        ["vastgoed-boost", "v0"],
        ["vastgoed-boost", "v3", "1"],
        ["vastgoed-boost", "v2"],
        ["vastgoed-boost", "v2", "1", "extra"],
        ...[
          "",
          "0",
          "2",
          "23",
          "25",
          "167",
          "169",
          "01",
          "024",
          "0168",
          "1.0",
          "24.0",
          "1.5",
          "168.1",
          "1e0",
          "+1",
          " 1",
          "1 ",
          "NaN",
          "Infinity",
        ].map((hours) => ["vastgoed-boost", "v2", hours]),
      ].map((marker) => ({ marker })),
    )(
      "rejects malformed or unsupported markers: $marker",
      async ({ marker }) => {
        const tags = zap().tags.filter(([name]) => name !== "vastgoed-boost");
        if (marker.length) tags.push(marker);
        const inner = zap({ tags });
        const raw = JSON.stringify(inner);
        await expect(
          validateBoostInvoice(
            await invoice(raw, options),
            raw,
            time,
            true,
            "minibits-receipt",
          ),
        ).rejects.toMatchObject({ code: "invoice-invalid" });
        expect(
          await validateBoostReceipt(await receipt(inner, options), time + 1),
        ).toBeNull();
      },
    );
    it.each(
      [
        [
          ["vastgoed-boost", "v1"],
          ["vastgoed-boost", "v1"],
        ],
        [
          ["vastgoed-boost", "v2", "1"],
          ["vastgoed-boost", "v2", "1"],
        ],
        [
          ["vastgoed-boost", "v1"],
          ["vastgoed-boost", "v2", "1"],
        ],
        [
          ["vastgoed-boost", "v2", "1"],
          ["vastgoed-boost", "v2", "168"],
        ],
      ].map((markers) => ({ markers })),
    )(
      "rejects duplicate or conflicting inner markers: $markers",
      async ({ markers }) => {
        const inner = zap({
          tags: [
            ...zap().tags.filter(([name]) => name !== "vastgoed-boost"),
            ...markers,
          ],
        });
        const raw = JSON.stringify(inner);
        await expect(
          validateBoostInvoice(
            await invoice(raw, options),
            raw,
            time,
            true,
            "minibits-receipt",
          ),
        ).rejects.toMatchObject({ code: "invoice-invalid" });
        expect(
          await validateBoostReceipt(await receipt(inner, options), time + 1),
        ).toBeNull();
      },
    );
    it.each(
      [
        [],
        [
          ["amount", "2400000"],
          ["amount", "2400000"],
        ],
        [["amount", "2400000", "extra"]],
        ...[
          "100000",
          "200000",
          "16800000",
          "02400000",
          "2400000.0",
          "2.4e6",
          "+2400000",
          " 2400000",
          "2400000 ",
        ].map((amount) => [["amount", amount]]),
      ].map((amounts) => ({ amounts })),
    )(
      "requires exactly one canonical amount matching the day plan: $amounts",
      async ({ amounts }) => {
        const inner = zap({
          tags: [
            ...plannedZap(24).tags.filter(([name]) => name !== "amount"),
            ...amounts,
          ],
        });
        const raw = JSON.stringify(inner);
        const priced = { ...options, amount: 2400000 };
        await expect(
          validateBoostInvoice(
            await invoice(raw, priced),
            raw,
            time,
            true,
            "minibits-receipt",
          ),
        ).rejects.toMatchObject({ code: "invoice-invalid" });
        expect(
          await validateBoostReceipt(await receipt(inner, priced), time + 1),
        ).toBeNull();
      },
    );
  },
);

describe("receipt verification", () => {
  describe.each(plans)("$hours-hour signed entitlement", (plan) => {
    it.each([{}, native])(
      "uses the verified duration, including after invoice expiry, with optional exact outer tags: %j",
      async (options) => {
        const inner = plannedZap(plan.hours);
        const good = await receipt(inner, {
          ...options,
          amount: plan.amount_msat,
        });
        for (const tags of [
          good.tags,
          [
            ...good.tags,
            ["vastgoed-boost", "v2", String(plan.hours)],
            ["amount", String(plan.amount_msat)],
          ],
          [...good.tags, ["duration_seconds", "1"], ["hours", "2"]],
        ]) {
          const event = finalizeEvent({ ...good, tags }, provider);
          const payment = await validateBoostReceipt(event, time + 90000);
          expect(payment).toEqual({
            address,
            listing_event_id: revision,
            payment_hash: paymentHash,
            receipt_id: event.id,
            zap_id: inner.id,
            paid_at: time + 1,
            duration_seconds: plan.duration_seconds,
          });
          const result = accountBoostPayments([payment!], time + 1);
          expect(result.placements[0]).toMatchObject({
            starts_at: time + 1,
            ends_at: time + 1 + plan.duration_seconds,
          });
          expect(
            accountBoostPayments([payment!], time + 1 + plan.duration_seconds)
              .placements,
          ).toEqual([]);
        }
      },
    );
    it.each([{}, native])(
      "rejects conflicting and duplicate optional outer markers/amounts: %j",
      async (options) => {
        const good = await receipt(plannedZap(plan.hours), {
          ...options,
          amount: plan.amount_msat,
        });
        const marker = ["vastgoed-boost", "v2", String(plan.hours)];
        for (const extra of [
          [["vastgoed-boost", "v1"]],
          [["vastgoed-boost", "v2", String(plan.hours === 24 ? 168 : 24)]],
          [["vastgoed-boost", "v3", String(plan.hours)]],
          [["vastgoed-boost", "v2", String(plan.hours), "extra"]],
          [marker, marker],
          [marker, ["vastgoed-boost", "v1"]],
          [["amount", String(plan.amount_msat + 1)]],
          [
            ["amount", String(plan.amount_msat)],
            ["amount", String(plan.amount_msat)],
          ],
        ]) {
          expect(
            await validateBoostReceipt(
              finalizeEvent(
                { ...good, tags: [...good.tags, ...extra] },
                provider,
              ),
              time + 1,
            ),
          ).toBeNull();
        }
      },
    );
  });
  it.each([{}, native])(
    "does not trust modified signed hours even if the event was previously verified: %j",
    async (options) => {
      const inner = plannedZap(168);
      expect(verifyEvent(inner)).toBe(true);
      inner.tags.find(([name]) => name === "vastgoed-boost")![2] = "24";
      inner.tags.find(([name]) => name === "amount")![1] = "2400000";
      expect(
        await validateBoostReceipt(
          await receipt(inner, { ...options, amount: 2400000 }),
          time + 1,
        ),
      ).toBeNull();
      const good = await receipt(plannedZap(168), {
        ...options,
        amount: 16800000,
      });
      expect(verifyEvent(good)).toBe(true);
      good.tags.push(["vastgoed-boost", "v2", "24"]);
      expect(await validateBoostReceipt(good, time + 1)).toBeNull();
    },
  );
  it.each([{}, native])(
    "rejects a week request paid at the one-hour or one-day price: %j",
    async (options) => {
      for (const amount of [100000, 2400000]) {
        expect(
          await validateBoostReceipt(
            await receipt(plannedZap(168), { ...options, amount }),
            time + 1,
          ),
        ).toBeNull();
      }
      expect(
        await validateBoostReceipt(
          await receipt(plannedZap(24), { ...options, amount: 16800000 }),
          time + 1,
        ),
      ).toBeNull();
    },
  );
  it.each([{}, native])(
    "retains exactly one hour for published v1 receipts and requires an exact optional v1 outer marker: %j",
    async (options) => {
      const good = await receipt(zap(), options);
      const event = finalizeEvent(
        { ...good, tags: [...good.tags, ["vastgoed-boost", "v1"]] },
        provider,
      );
      const payment = await validateBoostReceipt(event, time + 1);
      expect(payment?.duration_seconds).toBe(3600);
      expect(
        accountBoostPayments([payment!], time + 3600).placements[0].ends_at,
      ).toBe(time + 3601);
      expect(accountBoostPayments([payment!], time + 3601).placements).toEqual(
        [],
      );
      for (const extra of [
        [["vastgoed-boost", "v2", "1"]],
        [
          ["vastgoed-boost", "v1"],
          ["vastgoed-boost", "v1"],
        ],
      ]) {
        expect(
          await validateBoostReceipt(
            finalizeEvent(
              { ...good, tags: [...good.tags, ...extra] },
              provider,
            ),
            time + 1,
          ),
        ).toBeNull();
      }
    },
  );
  it.each([{}, native])(
    "never renews or extends a boost for a duplicate payment hash with a later, longer receipt: %j",
    async (options) => {
      const first = await validateBoostReceipt(
        await receipt(zap(), options),
        time + 1,
      );
      const laterInner = zap({
        ...plannedZap(168),
        created_at: time + 3601,
      });
      const later = await validateBoostReceipt(
        await receipt(
          laterInner,
          { ...options, amount: 16800000, timestamp: time + 3601 },
          { created_at: time + 3602 },
        ),
        time + 3602,
      );
      expect(first).not.toBeNull();
      expect(later).not.toBeNull();
      const result = accountBoostPayments([later!, first!], time + 3602);
      expect(result.placements).toEqual([]);
      expect(result.results.size).toBe(1);
      expect(result.results.get(paymentHash)).toMatchObject({
        payment: first,
        ends_at: time + 3601,
      });
    },
  );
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
      duration_seconds: 3600,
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
    for (const options of [{}, native]) {
      const good = await receipt(zap(), options);
      const tags = good.tags.some((t) => t[0] === name)
        ? good.tags.map((t) => (t[0] === name ? [name, value] : t))
        : [...good.tags, [name, value]];
      expect(
        await validateBoostReceipt(
          finalizeEvent({ ...good, tags }, provider),
          time + 1,
        ),
      ).toBeNull();
    }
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
    for (const options of [{}, native]) {
      expect(
        await validateBoostReceipt(await receipt(inner, options), time + 1),
      ).toBeNull();
    }
  });
  it.each(["p", "a", "e", "k", "amount", "lnurl", "vastgoed-boost", "relays"])(
    "rejects missing or duplicate inner %s",
    async (name) => {
      const inner = zap();
      for (const options of [{}, native]) {
        for (const tags of [
          inner.tags.filter((t) => t[0] !== name),
          [...inner.tags, inner.tags.find((t) => t[0] === name)!],
        ])
          expect(
            await validateBoostReceipt(
              await receipt(zap({ tags }), options),
              time + 1,
            ),
          ).toBeNull();
      }
    },
  );
  it("requires an exact legacy marker, empty request content, and provider signature", async () => {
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
    for (const options of [{}, native]) {
      const good = await receipt(zap(), options);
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
    }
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

describe("pinned Minibits native receipts", () => {
  it("requires a provider-signed receipt containing the signed request and exact invoice, but permits omitted redundant outer references", async () => {
    const inner = zap();
    const good = await receipt(inner, native);
    for (const omitted of [[], ["a"], ["e"], ["a", "e"]]) {
      const event = finalizeEvent(
        {
          ...good,
          tags: good.tags.filter(([name]) => !omitted.includes(name)),
        },
        provider,
      );
      expect(await validateBoostReceipt(event, time + 1)).toEqual({
        address,
        listing_event_id: revision,
        payment_hash: paymentHash,
        receipt_id: event.id,
        zap_id: inner.id,
        paid_at: time + 1,
        duration_seconds: 3600,
      });
      expect(await validateBoostReceipt(event, time + 90000)).not.toBeNull();
    }
    expect(await validateBoostReceipt(inner, time + 1)).toBeNull();
  });
  it.each(["p", "a", "e", "description", "bolt11"])(
    "rejects duplicate native outer %s and missing mandatory tags",
    async (name) => {
      const good = await receipt(zap(), native);
      const duplicate = [
        ...good.tags,
        good.tags.find(([tag]) => tag === name)!,
      ];
      expect(
        await validateBoostReceipt(
          finalizeEvent({ ...good, tags: duplicate }, provider),
          time + 1,
        ),
      ).toBeNull();
      if (name !== "a" && name !== "e") {
        expect(
          await validateBoostReceipt(
            finalizeEvent(
              {
                ...good,
                tags: good.tags.filter(([tag]) => tag !== name),
              },
              provider,
            ),
            time + 1,
          ),
        ).toBeNull();
      }
    },
  );
  it("does not let a fake provider or tampered outer/inner signature authorize the native profile", async () => {
    const good = await receipt(zap(), native);
    expect(verifyEvent(good)).toBe(true);
    const changedInner = retag(zap(), "a", `30402:${author}:other`, payer);
    for (const event of [
      await receipt(zap(), native, {}, payer),
      { ...good, sig: "00".repeat(64) },
      {
        ...good,
        tags: good.tags.map((t) =>
          t[0] === "description"
            ? ["description", JSON.stringify(changedInner)]
            : t,
        ),
      },
      {
        ...good,
        tags: good.tags.map((t) =>
          t[0] === "bolt11" ? ["bolt11", "lnbc1000n1invalid"] : t,
        ),
      },
      await receipt({ ...zap(), sig: "00".repeat(64) }, native),
      await receipt(zap({ kind: 1 }), native),
      await receipt(zap({ content: "tip" }), native),
    ]) {
      expect(await validateBoostReceipt(event, time + 1)).toBeNull();
    }
    const changed = zap();
    expect(verifyEvent(changed)).toBe(true);
    changed.tags[0][1] = "aa".repeat(32);
    expect(
      await validateBoostReceipt(await receipt(changed, native), time + 1),
    ).toBeNull();
  });
  it("rejects bad h or conflicting descriptions even inside a valid provider-signed receipt", async () => {
    for (const options of [
      { commitment: "00".repeat(32) },
      { tags: [{ tagName: "purpose_commit_hash", data: "11".repeat(32) }] },
      { tags: [{ tagName: "description", data: "" }] },
      { ...native, tags: [{ tagName: "description", data: "" }] },
      {
        ...native,
        tags: [{ tagName: "purpose_commit_hash", data: "11".repeat(32) }],
      },
    ]) {
      expect(
        await validateBoostReceipt(await receipt(zap(), options), time + 1),
      ).toBeNull();
    }
  });
  it("accepts a pooled invoice before the request but keeps paid_at inside the invoice/request window", async () => {
    const options = { ...native, timestamp: time - 300 };
    for (const [paid, valid] of [
      [time - 331, false],
      [time - 31, false],
      [time - 30, true],
      [time + 1, true],
      [time + 330, true],
      [time + 331, false],
    ] as const) {
      const result = await validateBoostReceipt(
        await receipt(zap(), options, { created_at: paid }),
        Math.max(time, paid),
      );
      expect(result !== null).toBe(valid);
    }
    expect(
      await validateBoostReceipt(
        await receipt(zap(), { timestamp: time - 300 }),
        time + 1,
      ),
    ).toBeNull();
    expect(
      await validateBoostReceipt(
        await receipt(
          zap(),
          { timestamp: time + 32 },
          { created_at: time + 33 },
        ),
        time + 33,
      ),
    ).toBeNull();
  });
  it("still rejects future receipts, future requests and future invoices", async () => {
    for (const event of [
      await receipt(zap(), native, { created_at: time + 31 }),
      await receipt(zap({ created_at: time + 31 }), native),
      await receipt(zap(), { ...native, timestamp: time + 31 }),
    ]) {
      expect(await validateBoostReceipt(event, time)).toBeNull();
    }
  });
  it("never promotes an ordinary LNURL tip without the exact boost marker", async () => {
    for (const tags of [
      zap().tags.filter(([name]) => name !== "vastgoed-boost"),
      zap().tags.map((tag) =>
        tag[0] === "vastgoed-boost" ? [...tag, "extra"] : tag,
      ),
    ]) {
      const good = await receipt(zap({ tags }), native);
      expect(
        await validateBoostReceipt(
          finalizeEvent(
            {
              ...good,
              tags: good.tags.filter(([name]) => name !== "a" && name !== "e"),
            },
            provider,
          ),
          time + 1,
        ),
      ).toBeNull();
    }
  });
  it("retains bounded native receipt validation", async () => {
    const good = await receipt(zap(), native);
    for (const extra of [
      { content: "x".repeat(1025) },
      { tags: [...good.tags, ["extra", "x".repeat(16385)]] },
      {
        tags: [
          ...good.tags,
          ...Array.from({ length: 28 }, () => ["extra", "tag"]),
        ],
      },
    ]) {
      expect(
        await validateBoostReceipt(
          finalizeEvent({ ...good, ...extra }, provider),
          time + 1,
        ),
      ).toBeNull();
    }
  });
  it("globally accounts one payment hash once even if the pinned provider attests to different targets", async () => {
    const first = await receipt(zap(), native);
    const otherAddress = `30402:${author}:other`;
    const other = retag(
      await receipt(retag(zap(), "a", otherAddress, payer), native),
      "a",
      otherAddress,
    );
    const payments = await Promise.all(
      [first, other].map((event) => validateBoostReceipt(event, time + 1)),
    );
    expect(payments.every((payment) => payment !== null)).toBe(true);
    const result = accountBoostPayments(
      payments.filter((payment) => payment !== null),
      time + 1,
    );
    expect(result.placements).toHaveLength(1);
    expect(result.results.size).toBe(1);
    expect(result.results.has(paymentHash)).toBe(true);
  });
});
