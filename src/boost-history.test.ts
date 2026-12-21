import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  finalizeEvent,
  getPublicKey,
  matchFilter,
  type Event,
  type Filter,
} from "nostr-tools";
import {
  BOOST_LNURL_URL,
  BOOST_DURATION,
  BOOST_PROVIDER_PUBKEY,
  BOOST_RECIPIENT_PUBKEY,
  accountBoostPayments,
  boostPlan,
  verifiedBoostEvent,
  type BoostPayment,
  type BoostHours,
} from "./boost-protocol";
import { createBoostHistory, type BoostHistory } from "./boost-history";
import { validateBoostReceipt } from "./boost-payments";

vi.mock("./boost-protocol", async (original) => {
  const actual = await original<typeof import("./boost-protocol")>();
  return {
    ...actual,
    accountBoostPayments: vi.fn(actual.accountBoostPayments),
    BOOST_PROVIDER_PUBKEY: (await import("nostr-tools")).getPublicKey(
      new Uint8Array(32).fill(4),
    ),
  };
});
// Transport tests isolate the expensive invoice validator, covered with real BOLT11 fixtures in boost-payments.test.ts.
vi.mock("./boost-payments", () => ({ validateBoostReceipt: vi.fn() }));

const provider = new Uint8Array(32).fill(4);
const author = getPublicKey(new Uint8Array(32).fill(5));
const address = `30402:${author}:home`;
const time = 1800000000;
const relay = "wss://general.example";
const otherRelay = "wss://backup.example";
const hash = (n: number) => n.toString(16).padStart(64, "0");
let clock = time;
let sequence = 0;
const fixtures = new Map<string, Event[]>();
const histories: BoostHistory[] = [];
type Request = { socket: FakeWebSocket; id: string; filter: Filter };
const requests: Request[] = [];
let respond: (request: Request) => void;

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  live = "";
  sent: unknown[][] = [];
  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.readyState === 3) return;
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(raw: string) {
    const frame = JSON.parse(raw);
    this.sent.push(frame);
    if (frame[0] !== "REQ") return;
    const request = { socket: this, id: frame[1], filter: frame[2] };
    if (request.id.includes("live")) this.live = request.id;
    requests.push(request);
    queueMicrotask(() => {
      if (this.readyState === 1) respond(request);
    });
  }
  message(frame: unknown[]) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  close() {
    this.readyState = 3;
  }
  remoteClose() {
    this.readyState = 3;
    this.onclose?.();
  }
}
function normal({ socket, id, filter }: Request) {
  for (const event of (fixtures.get(socket.url) ?? [])
    .filter((event) => matchFilter(filter, event))
    .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
    .slice(0, filter.limit ?? 100))
    socket.message(["EVENT", id, event]);
  socket.message(["EOSE", id]);
}
function receipt(
  paid = time - 5,
  payment = ++sequence,
  target = address,
  content = "",
  duration = BOOST_DURATION,
): Event {
  return finalizeEvent(
    {
      kind: 9735,
      created_at: paid,
      content,
      tags: [
        ["p", BOOST_RECIPIENT_PUBKEY],
        ["a", target],
        ["e", hash(700)],
        ["payment-hash", hash(payment)],
        ...(duration === BOOST_DURATION
          ? []
          : [["test-duration", String(duration)]]),
      ],
    },
    provider,
  );
}
async function committedReceipt({
  paidAt = time - 4,
  requestAt = paidAt - 1,
  issuedAt = requestAt,
  payment = 1,
  boost = true,
  hours,
}: {
  paidAt?: number;
  requestAt?: number;
  issuedAt?: number;
  payment?: number;
  boost?: boolean;
  hours?: BoostHours;
} = {}): Promise<Event> {
  const plan = boostPlan(hours ?? 1)!;
  const bolt11 = await import("@atomiqlabs/bolt11");
  const { encodeBytes } = await import("nostr-tools/nip19");
  const inner = finalizeEvent(
    {
      kind: 9734,
      created_at: requestAt,
      content: "",
      tags: [
        ["p", BOOST_RECIPIENT_PUBKEY],
        ["a", address],
        ["e", hash(700)],
        ["k", "30402"],
        ["amount", String(plan.amount_msat)],
        [
          "lnurl",
          encodeBytes("lnurl", new TextEncoder().encode(BOOST_LNURL_URL)),
        ],
        ["relays", relay],
        ...(boost
          ? [
              hours === undefined
                ? ["vastgoed-boost", "v1"]
                : ["vastgoed-boost", "v2", String(hours)],
            ]
          : []),
      ],
    },
    new Uint8Array(32).fill(2),
  );
  const raw = JSON.stringify(inner);
  const commitment = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw)),
    ),
    (byte) => byte.toString(16).padStart(2, "0"),
  ).join("");
  const pr = bolt11.sign(
    bolt11.encode({
      network: {
        bech32: "bc",
        pubKeyHash: 0,
        scriptHash: 5,
        wif: 128,
        validWitnessVersions: [0, 1],
      },
      timestamp: issuedAt,
      millisatoshis: String(plan.amount_msat),
      tags: [
        { tagName: "payment_hash", data: hash(payment) },
        { tagName: "purpose_commit_hash", data: commitment },
        { tagName: "expire_time", data: 600 },
      ],
    }),
    "06".repeat(32),
  ).paymentRequest!;
  return finalizeEvent(
    {
      kind: 9735,
      created_at: paidAt,
      content: "",
      tags: [
        ["p", BOOST_RECIPIENT_PUBKEY],
        ["a", address],
        ["e", hash(700)],
        ["description", raw],
        ["bolt11", pr],
      ],
    },
    provider,
  );
}
function result(event: Event): BoostPayment | null {
  if (!verifiedBoostEvent(event) || event.content === "invalid") return null;
  const tag = (name: string) =>
    event.tags.find((entry) => entry[0] === name)![1];
  return {
    address: tag("a"),
    listing_event_id: tag("e"),
    payment_hash: tag("payment-hash"),
    receipt_id: event.id,
    zap_id: hash(701),
    paid_at: event.created_at,
    duration_seconds: Number(
      event.tags.find((entry) => entry[0] === "test-duration")?.[1] ??
        BOOST_DURATION,
    ),
  };
}
function make(relays = [relay]) {
  const onChange = vi.fn();
  const history = createBoostHistory({ relays, onChange, now: () => clock });
  histories.push(history);
  return { history, onChange };
}
async function settled() {
  await vi.dynamicImportSettled();
  await Promise.resolve();
}
const historical = () =>
  requests.filter((request) => request.id.includes("history"));

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(time * 1000);
  vi.stubGlobal("WebSocket", FakeWebSocket);
  FakeWebSocket.instances = [];
  requests.length = 0;
  fixtures.clear();
  sequence = 0;
  clock = time;
  respond = normal;
  vi.mocked(accountBoostPayments).mockClear();
  vi.mocked(validateBoostReceipt)
    .mockReset()
    .mockImplementation(async (event) => result(event));
});
afterEach(() => {
  for (const history of histories) history.dispose();
  histories.length = 0;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("bounded receipt transport", () => {
  it("starts live subscriptions on every source before any full since-zero read; never publishes", async () => {
    const { history } = make([relay, otherRelay]);
    history.start();
    history.start();
    expect(await history.refresh()).toBe(true);
    expect(
      requests.slice(0, 2).every((request) => request.id.includes("live")),
    ).toBe(true);
    expect(requests.slice(0, 2).map((request) => request.filter)).toEqual(
      Array(2).fill({
        kinds: [9735],
        authors: [BOOST_PROVIDER_PUBKEY],
        "#p": [BOOST_RECIPIENT_PUBKEY],
        since: 0,
        limit: 1,
      }),
    );
    expect(historical().map((request) => request.filter)).toEqual(
      Array(2).fill({
        kinds: [9735],
        authors: [BOOST_PROVIDER_PUBKEY],
        "#p": [BOOST_RECIPIENT_PUBKEY],
        since: 0,
        until: time,
        limit: 100,
      }),
    );
    expect(history.placements()).toEqual([]);
    expect(validateBoostReceipt).not.toHaveBeenCalled();
    expect(
      FakeWebSocket.instances
        .flatMap((socket) => socket.sent)
        .every(
          (frame) =>
            typeof frame[0] === "string" && ["REQ", "CLOSE"].includes(frame[0]),
        ),
    ).toBe(true);
  });
  it.each(["live", "history"])(
    "requires actual matching %s EOSE, not a timeout or unrelated EOSE",
    async (phase) => {
      respond = (request) => {
        if (request.id.includes(phase))
          request.socket.message(["EOSE", "unrelated-subscription"]);
        else normal(request);
      };
      const { history } = make();
      const completion = history.refresh();
      await vi.advanceTimersByTimeAsync(10000);
      expect(await completion).toBe(false);
      expect(history.ready()).toBe(false);
      expect(history.placements()).toEqual([]);
    },
  );
  it.each(["live", "history"])("fails closed on %s CLOSED", async (phase) => {
    respond = (request) =>
      request.id.includes(phase)
        ? request.socket.message(["CLOSED", request.id, "restricted"])
        : normal(request);
    const { history } = make();
    expect(await history.refresh()).toBe(false);
    expect(history.ready()).toBe(false);
  });
  it("requires all configured sources, including an empty source, to complete", async () => {
    fixtures.set(relay, [receipt()]);
    respond = (request) => {
      if (request.socket.url === relay) normal(request);
    };
    const { history } = make([relay, otherRelay]);
    const completion = history.refresh();
    await settled();
    expect(history.ready()).toBe(false);
    expect(history.placements()).toEqual([]);
    await vi.advanceTimersByTimeAsync(10000);
    expect(await completion).toBe(false);
  });
  it("does not skip an inclusive timestamp boundary and re-reads the entire oldest second", async () => {
    const newest = Array.from({ length: 99 }, (_, i) =>
      receipt(time - i, i + 1, `30402:${author}:home-${i}`),
    );
    const bucket = [
      receipt(time - 99, 200),
      receipt(time - 99, 201),
      receipt(time - 99, 202),
    ];
    const oldest = receipt(time - 100, 203, `30402:${author}:old`);
    fixtures.set(relay, [...newest, ...bucket, oldest]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    expect(
      historical().map((request) => [
        request.filter.since,
        request.filter.until,
      ]),
    ).toEqual([
      [0, time],
      [time - 99, time - 99],
      [0, time - 100],
    ]);
    for (const n of [200, 201, 202, 203])
      expect(history.payment(hash(n))).toBeDefined();
  });
  it("rejects saturated same-second buckets even if a relay might have returned exactly all 100", async () => {
    const base = receipt(time - 1);
    fixtures.set(
      relay,
      Array.from({ length: 100 }, (_, i) => ({ ...base, id: hash(i + 1) })),
    );
    const { history } = make();
    expect(await history.refresh()).toBe(false);
    expect(history.ready()).toBe(false);
    expect(history.placements()).toEqual([]);
    expect(historical()).toHaveLength(2);
  });
  it("rejects a boundary bucket that omits an event already present in the full page", async () => {
    const base = receipt();
    fixtures.set(
      relay,
      Array.from({ length: 100 }, (_, i) => ({
        ...base,
        id: hash(i + 1),
        created_at: time - i,
      })),
    );
    respond = (request) =>
      request.filter.since === request.filter.until
        ? request.socket.message(["EOSE", request.id])
        : normal(request);
    const { history } = make();
    expect(await history.refresh()).toBe(false);
  });
  it("bounds pagination to 100 total requests rather than guessing completion", async () => {
    const base = receipt();
    respond = (request) => {
      if (request.id.includes("live")) {
        request.socket.message(["EOSE", request.id]);
        return;
      }
      const end = request.filter.until!;
      const count = request.filter.since === end ? 1 : 100;
      for (let i = 0; i < count; i++)
        request.socket.message([
          "EVENT",
          request.id,
          { ...base, id: hash(end - i), created_at: end - i },
        ]);
      request.socket.message(["EOSE", request.id]);
    };
    vi.mocked(validateBoostReceipt).mockResolvedValue(null);
    const { history } = make();
    expect(await history.refresh()).toBe(false);
    expect(historical()).toHaveLength(100);
    expect(history.placements()).toEqual([]);
  });
  it("bounds total history bytes to 32 MiB before reaching the page limit", async () => {
    const base = { ...receipt(), content: "x".repeat(16000) };
    vi.mocked(validateBoostReceipt).mockResolvedValue(null);
    respond = (request) => {
      if (request.id.includes("live")) {
        request.socket.message(["EOSE", request.id]);
        return;
      }
      const end = request.filter.until!;
      for (let i = 0; i < (request.filter.since === end ? 1 : 100); i++)
        request.socket.message([
          "EVENT",
          request.id,
          { ...base, id: hash(end - i), created_at: end - i },
        ]);
      request.socket.message(["EOSE", request.id]);
    };
    const { history } = make();
    expect(await history.refresh()).toBe(false);
    expect(historical().length).toBeLessThan(100);
    expect(history.placements()).toEqual([]);
  });
  it("bounds live traffic, including unrelated frames that do not contain receipts", async () => {
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    const socket = FakeWebSocket.instances[0];
    for (let i = 0; i < 20001; i++) socket.message(["NOTICE", "traffic"]);
    expect(history.ready()).toBe(false);
    expect(socket.readyState).toBe(3);
  });
  it("fails a query whose returned events violate its filter rather than mistaking a short matching subset for completion", async () => {
    respond = (request) => {
      if (request.id.includes("live")) return normal(request);
      request.socket.message([
        "EVENT",
        request.id,
        { ...receipt(), created_at: request.filter.until! + 1 },
      ]);
      request.socket.message(["EOSE", request.id]);
    };
    const { history } = make();
    expect(await history.refresh()).toBe(false);
  });
  it("rejects oversized frames, event wires, and more than a page of events", async () => {
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    FakeWebSocket.instances[0].onmessage?.({ data: "x".repeat(65537) });
    expect(history.ready()).toBe(false);
    respond = (request) => {
      if (request.id.includes("live")) return normal(request);
      request.socket.message([
        "EVENT",
        request.id,
        { ...receipt(), content: "x".repeat(32768) },
      ]);
    };
    expect(await history.refresh()).toBe(false);
    respond = (request) => {
      if (request.id.includes("live")) return normal(request);
      for (let i = 0; i < 101; i++)
        request.socket.message([
          "EVENT",
          request.id,
          { ...receipt(), id: hash(i) },
        ]);
    };
    expect(await history.refresh()).toBe(false);
  });
  it("does not let invalid receipts poison a completed history or cache a forged ID as verified", async () => {
    const good = receipt();
    const invalid = { ...good, content: "invalid" };
    fixtures.set(relay, [invalid]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    expect(history.placements()).toEqual([]);
    fixtures.set(relay, [good]);
    expect(await history.refresh()).toBe(true);
    expect(history.placements()).toHaveLength(1);
    expect(validateBoostReceipt).toHaveBeenCalledTimes(2);
  });
  it("reuses validation only for identical event ID and exact fields across thirty-second full reads", async () => {
    fixtures.set(relay, [receipt()]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    expect(validateBoostReceipt).toHaveBeenCalledTimes(1);
    clock += 30;
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() => expect(history.ready()).toBe(true));
    expect(validateBoostReceipt).toHaveBeenCalledTimes(1);
    expect(historical()).toHaveLength(2);
  });
  it("fails closed if the validator cannot load or complete, rather than calling an incomplete baseline ready", async () => {
    fixtures.set(relay, [receipt()]);
    vi.mocked(validateBoostReceipt).mockRejectedValue(
      new Error("chunk unavailable"),
    );
    const { history } = make();
    expect(await history.refresh()).toBe(false);
    expect(history.ready()).toBe(false);
  });
  it("waits for receipt validation before refresh resolves or placements can be exposed", async () => {
    fixtures.set(relay, [receipt()]);
    let release!: (value: BoostPayment | null) => void;
    vi.mocked(validateBoostReceipt).mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const { history } = make();
    const completion = history.refresh();
    await settled();
    expect(history.ready()).toBe(false);
    expect(history.placements()).toEqual([]);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release(result(fixtures.get(relay)![0]));
    expect(await completion).toBe(true);
    expect(history.placements()).toHaveLength(1);
  });
  it("bounds stalled validation and cancels pending refreshes on disposal", async () => {
    fixtures.set(relay, [receipt()]);
    vi.mocked(validateBoostReceipt).mockImplementation(
      () => new Promise(() => undefined),
    );
    const first = make().history;
    const completion = first.refresh();
    await vi.waitFor(() => expect(validateBoostReceipt).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(10000);
    expect(await completion).toBe(false);
    expect(first.ready()).toBe(false);
    first.dispose();
    vi.mocked(validateBoostReceipt).mockClear();
    const second = make().history;
    const disposed = second.refresh();
    await vi.waitFor(() => expect(validateBoostReceipt).toHaveBeenCalled());
    second.dispose();
    expect(await disposed).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("time-dependent validation cache", () => {
  beforeEach(async () => {
    const actual =
      await vi.importActual<typeof import("./boost-payments")>(
        "./boost-payments",
      );
    vi.mocked(validateBoostReceipt).mockImplementation(
      actual.validateBoostReceipt,
    );
  });
  it.each([
    {
      field: "outer",
      paidAt: time + 31,
      requestAt: time,
      issuedAt: time,
      acceptedAt: time + 31,
    },
    {
      field: "inner",
      paidAt: time + 1,
      requestAt: time + 31,
      issuedAt: time + 1,
      acceptedAt: time + 1,
    },
    {
      field: "invoice",
      paidAt: time + 1,
      requestAt: time + 1,
      issuedAt: time + 31,
      acceptedAt: time + 1,
    },
  ])(
    "retries a rejected future $field timestamp on backfill, but not repeated reads at the same clock",
    async ({ paidAt, requestAt, issuedAt, acceptedAt }) => {
      const event = await committedReceipt({ paidAt, requestAt, issuedAt });
      fixtures.set(relay, [event]);
      const { history } = make();
      expect(await history.refresh()).toBe(true);
      expect(
        await vi.mocked(validateBoostReceipt).mock.results[0].value,
      ).toBeNull();
      expect(history.placements()).toEqual([]);
      expect(history.payment(hash(1))).toBeUndefined();
      const socket = FakeWebSocket.instances[0];
      for (let i = 0; i < 3; i++) socket.message(["EVENT", socket.live, event]);
      expect(await history.refresh()).toBe(true);
      expect(validateBoostReceipt).toHaveBeenCalledTimes(1);
      clock = acceptedAt;
      expect(await history.refresh()).toBe(true);
      expect(history.placements()).toMatchObject([
        { payment_hash: hash(1), starts_at: paidAt },
      ]);
      expect(history.payment(hash(1))?.donation).toBe(false);
      expect(validateBoostReceipt).toHaveBeenCalledTimes(2);
      expect(accountBoostPayments).toHaveBeenCalledTimes(2);
      clock++;
      expect(await history.refresh()).toBe(true);
      for (let i = 0; i < 100; i++) {
        expect(history.placements()).toHaveLength(1);
        expect(history.payment(hash(1))?.donation).toBe(false);
      }
      expect(validateBoostReceipt).toHaveBeenCalledTimes(2);
      expect(accountBoostPayments).toHaveBeenCalledTimes(2);
      const fresh = make().history;
      expect(await fresh.refresh()).toBe(true);
      expect(history.placements()).toEqual(fresh.placements());
      expect(history.payment(hash(1))).toEqual(fresh.payment(hash(1)));
    },
  );
  it("keeps null retries bounded through clock rollback and recovers without discarding positive validation", async () => {
    const event = await committedReceipt({
      paidAt: time + 31,
      requestAt: time,
    });
    fixtures.set(relay, [event]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    const socket = FakeWebSocket.instances[0];
    for (const rolledBack of [time - 5, time]) {
      clock = rolledBack;
      socket.message(["EVENT", socket.live, event]);
      expect(await history.refresh()).toBe(true);
      expect(history.placements()).toEqual([]);
      expect(history.payment(hash(1))).toBeUndefined();
      expect(validateBoostReceipt).toHaveBeenCalledTimes(1);
    }
    clock = time + 31;
    expect(await history.refresh()).toBe(true);
    expect(history.placements()).toHaveLength(1);
    expect(validateBoostReceipt).toHaveBeenCalledTimes(2);
    clock = time;
    expect(history.ready()).toBe(false);
    expect(history.placements()).toEqual([]);
    expect(await history.refresh()).toBe(true);
    expect(history.placements()).toEqual([]);
    expect(history.payment(hash(1))).toBeUndefined();
    clock = time + 31;
    expect(await history.refresh()).toBe(true);
    expect(history.placements()).toHaveLength(1);
    expect(validateBoostReceipt).toHaveBeenCalledTimes(2);
  });
  it.each(["inner", "invoice"])(
    "retries an old future-%s rejection before classifying a later overlapping payment",
    async (field) => {
      const early = await committedReceipt({
        paidAt: time + 1,
        requestAt: field === "inner" ? time + 31 : time + 1,
        issuedAt: field === "invoice" ? time + 31 : time + 1,
      });
      fixtures.set(relay, [early]);
      const { history } = make();
      expect(await history.refresh()).toBe(true);
      expect(history.placements()).toEqual([]);
      expect(validateBoostReceipt).toHaveBeenCalledTimes(1);
      const later = await committedReceipt({ paidAt: time + 3501, payment: 2 });
      fixtures.set(relay, [early, later]);
      clock = time + 4000;
      expect(await history.refresh()).toBe(true);
      expect(history.payment(hash(1))).toMatchObject({
        donation: false,
        ends_at: time + 3601,
      });
      expect(history.payment(hash(2))?.donation).toBe(true);
      expect(history.placements()).toEqual([]);
      expect(validateBoostReceipt).toHaveBeenCalledTimes(3);
      expect(await history.refresh()).toBe(true);
      expect(validateBoostReceipt).toHaveBeenCalledTimes(3);
      const fresh = make().history;
      expect(await fresh.refresh()).toBe(true);
      expect(history.payment(hash(1))).toEqual(fresh.payment(hash(1)));
      expect(history.payment(hash(2))).toEqual(fresh.payment(hash(2)));
      expect(fresh.placements()).toEqual([]);
    },
  );
  it.each(["ordinary", "forged"])(
    "never promotes a permanently invalid %s receipt when retrying null",
    async (type) => {
      const event = await committedReceipt({
        paidAt: time - 1,
        boost: type !== "ordinary",
      });
      const invalid =
        type === "forged" ? { ...event, sig: "00".repeat(64) } : event;
      fixtures.set(relay, [invalid]);
      const { history } = make();
      expect(await history.refresh()).toBe(true);
      expect(await history.refresh()).toBe(true);
      expect(validateBoostReceipt).toHaveBeenCalledTimes(1);
      for (let second = 1; second <= 2; second++) {
        clock = time + second;
        const socket = FakeWebSocket.instances[0];
        for (let i = 0; i < 3; i++)
          socket.message(["EVENT", socket.live, invalid]);
        expect(await history.refresh()).toBe(true);
        expect(await history.refresh()).toBe(true);
        expect(history.placements()).toEqual([]);
        expect(history.payment(hash(1))).toBeUndefined();
        expect(validateBoostReceipt).toHaveBeenCalledTimes(second + 1);
      }
    },
  );
});

describe("receipt accounting and health", () => {
  it.each([1, 24, 168] as const)(
    "keeps a verified %i-hour receipt until its actual expiry",
    async (hours) => {
      const actual =
        await vi.importActual<typeof import("./boost-payments")>(
          "./boost-payments",
        );
      vi.mocked(validateBoostReceipt).mockImplementation(
        actual.validateBoostReceipt,
      );
      const paidAt = time - 4;
      const end = paidAt + boostPlan(hours)!.duration_seconds;
      fixtures.set(relay, [await committedReceipt({ hours, paidAt })]);
      const { history } = make();
      expect(await history.refresh()).toBe(true);
      expect(history.placements()).toMatchObject([
        { starts_at: paidAt, ends_at: end },
      ]);
      clock = end - 1;
      expect(await history.refresh()).toBe(true);
      expect(history.placements()).toHaveLength(1);
      clock = end;
      expect(history.placements()).toEqual([]);
    },
  );

  it("shares accounting across repeated lookups and identical full-history re-reads", async () => {
    fixtures.set(relay, [
      ...Array.from({ length: 20 }, (_, i) =>
        receipt(time - 7200 - i, i + 10, `30402:${author}:old-${i}`),
      ),
      receipt(time - 1, 1),
      receipt(time - 2, 2, `30402:${author}:other`),
    ]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 500; i++) {
      expect(history.placements()).toHaveLength(2);
      expect(history.payment(hash(1))?.donation).toBe(false);
      expect(history.payment(hash(10))?.ends_at).toBe(time - 3600);
      expect(history.payment(hash(999))).toBeUndefined();
    }
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
    expect(await history.refresh()).toBe(true);
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
  });
  it("does not account or notify on each tick, but recomputes exactly at expiry and future paid time", async () => {
    fixtures.set(relay, [
      receipt(time - 3590, 1),
      receipt(time + 20, 2, `30402:${author}:future`),
    ]);
    const { history, onChange } = make();
    expect(await history.refresh()).toBe(true);
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
    const notifications = onChange.mock.calls.length;
    for (let second = 1; second <= 9; second++) {
      clock = time + second;
      await vi.advanceTimersByTimeAsync(1000);
      expect(history.placements()).toHaveLength(1);
      expect(history.payment(hash(2))).toBeUndefined();
    }
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(notifications);
    clock = time + 10;
    // A lookup can reach the boundary before the tick; the tick must still notify, without sorting again.
    expect(history.placements()).toEqual([]);
    expect(accountBoostPayments).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(accountBoostPayments).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledTimes(notifications + 1);
    clock = time + 19;
    await vi.advanceTimersByTimeAsync(9000);
    expect(accountBoostPayments).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledTimes(notifications + 1);
    clock = time + 20;
    await vi.advanceTimersByTimeAsync(1000);
    expect(history.placements()).toMatchObject([
      { payment_hash: hash(2), starts_at: time + 20 },
    ]);
    expect(history.payment(hash(1))?.ends_at).toBe(time + 10);
    expect(accountBoostPayments).toHaveBeenCalledTimes(3);
    expect(onChange).toHaveBeenCalledTimes(notifications + 2);
  });
  it("invalidates on clock rollback, even between forward-time boundaries", async () => {
    fixtures.set(relay, [receipt(time - 3590, 1)]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    clock = time + 9;
    expect(history.placements()).toHaveLength(1);
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
    clock = time + 8;
    expect(history.payment(hash(1))?.donation).toBe(false);
    expect(history.placements()).toHaveLength(1);
    expect(accountBoostPayments).toHaveBeenCalledTimes(2);
    clock = time + 10;
    expect(history.placements()).toEqual([]);
    expect(accountBoostPayments).toHaveBeenCalledTimes(3);
    clock = time + 9;
    expect(history.placements()).toHaveLength(1);
    expect(accountBoostPayments).toHaveBeenCalledTimes(4);
    clock = time + 100;
    expect(history.placements()).toEqual([]);
    expect(history.payment(hash(1))).toBeUndefined();
    expect(accountBoostPayments).toHaveBeenCalledTimes(4);
    clock = time + 8;
    expect(history.placements()).toHaveLength(1);
    expect(accountBoostPayments).toHaveBeenCalledTimes(5);
  });
  it("ignores future hash replays as boundaries but activates future donation outcomes", async () => {
    fixtures.set(relay, [receipt(time - 5, 1), receipt(time + 5, 1)]);
    fixtures.set(otherRelay, [receipt(time + 10, 2)]);
    const { history, onChange } = make([relay, otherRelay]);
    expect(await history.refresh()).toBe(true);
    const notifications = onChange.mock.calls.length;
    clock = time + 5;
    await vi.advanceTimersByTimeAsync(1000);
    expect(history.payment(hash(1))?.payment.paid_at).toBe(time - 5);
    expect(history.payment(hash(2))).toBeUndefined();
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(notifications);
    clock = time + 10;
    await vi.advanceTimersByTimeAsync(1000);
    expect(history.payment(hash(2))?.donation).toBe(true);
    expect(history.placements()).toMatchObject([{ payment_hash: hash(1) }]);
    expect(accountBoostPayments).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledTimes(notifications + 1);
  });
  it("keeps cached data while unavailable and only re-accounts on restoration if a boundary passed", async () => {
    fixtures.set(relay, [receipt(time - 3590, 1)]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    FakeWebSocket.instances.at(-1)!.remoteClose();
    expect(history.placements()).toEqual([]);
    expect(history.payment(hash(1))).toBeUndefined();
    expect(await history.refresh()).toBe(true);
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
    FakeWebSocket.instances.at(-1)!.remoteClose();
    clock = time + 10;
    expect(history.placements()).toEqual([]);
    expect(history.payment(hash(1))).toBeUndefined();
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
    expect(await history.refresh()).toBe(true);
    expect(history.placements()).toEqual([]);
    expect(history.payment(hash(1))?.ends_at).toBe(time + 10);
    expect(accountBoostPayments).toHaveBeenCalledTimes(2);
  });
  it("rebuilds once for a late backfill batch and corrects donation outcomes", async () => {
    const recent = receipt(time - 500, 2);
    fixtures.set(relay, [recent]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    expect(history.payment(hash(2))?.donation).toBe(false);
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
    fixtures.set(relay, [
      receipt(time - 4000, 1),
      recent,
      receipt(time - 450, 3, `30402:${author}:other`),
    ]);
    expect(await history.refresh()).toBe(true);
    expect(history.payment(hash(2))?.donation).toBe(true);
    expect(history.placements()).toMatchObject([{ payment_hash: hash(3) }]);
    expect(accountBoostPayments).toHaveBeenCalledTimes(2);
    expect(await history.refresh()).toBe(true);
    expect(history.payment(hash(2))?.donation).toBe(true);
    expect(accountBoostPayments).toHaveBeenCalledTimes(2);
  });
  it("runs a synthetic signed BOLT11 zap through the real validator and history without network access", async () => {
    const actual =
      await vi.importActual<typeof import("./boost-payments")>(
        "./boost-payments",
      );
    vi.mocked(validateBoostReceipt).mockImplementation(
      actual.validateBoostReceipt,
    );
    const event = await committedReceipt();
    fixtures.set(relay, [event]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    expect(history.placements()).toMatchObject([
      { address, payment_hash: hash(1), starts_at: time - 4 },
    ]);
  });
  it("reads before the last hour so an older paid window can make a recent payment a donation", async () => {
    fixtures.set(relay, [receipt(time - 4000, 1), receipt(time - 500, 2)]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    expect(history.placements()).toEqual([]);
    expect(history.payment(hash(2))).toMatchObject({ donation: true });
    expect(history.payment(hash(1))).toMatchObject({
      donation: false,
      ends_at: time - 400,
    });
    expect(history.recentPlacements()).toMatchObject([
      {
        address,
        payment_hash: hash(1),
        starts_at: time - 4000,
        ends_at: time - 400,
      },
    ]);
  });
  it("orders the latest window per listing by boost time, including expired windows but not donations", async () => {
    const other = `30402:${author}:other`;
    const newest = `30402:${author}:newest`;
    fixtures.set(relay, [
      receipt(time - 9000, 1),
      receipt(time - 4500, 2),
      receipt(time - 600, 3, other),
      receipt(time - 100, 4),
      receipt(time - 50, 5, newest),
      receipt(time - 10, 6, other),
    ]);
    const { history } = make();
    expect(history.recentPlacements()).toEqual([]);
    expect(await history.refresh()).toBe(true);
    expect(history.recentPlacements()).toMatchObject([
      { address: newest, starts_at: time - 50 },
      { address, starts_at: time - 100 },
      { address: other, starts_at: time - 600 },
    ]);
    expect(history.payment(hash(6))?.donation).toBe(true);
    const recent = history.recentPlacements();
    recent[0].address = "changed";
    expect(history.recentPlacements()[0].address).toBe(newest);
    clock += 3600;
    expect(await history.refresh()).toBe(true);
    expect(history.placements()).toEqual([]);
    expect(history.recentPlacements()).toHaveLength(3);
    FakeWebSocket.instances[0].remoteClose();
    expect(history.recentPlacements()).toEqual([]);
  });
  it("recomputes late old-timestamp arrivals and corrects an already displayed payment to donation", async () => {
    fixtures.set(relay, [receipt(time - 500, 2)]);
    const { history, onChange } = make();
    expect(await history.refresh()).toBe(true);
    expect(history.payment(hash(2))?.donation).toBe(false);
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
    const socket = FakeWebSocket.instances[0];
    socket.message(["EVENT", socket.live, receipt(time - 4000, 1)]);
    expect(history.placements()).toEqual([]);
    await settled();
    await vi.waitFor(() => expect(history.ready()).toBe(true));
    expect(history.placements()).toEqual([]);
    expect(history.payment(hash(2))?.donation).toBe(true);
    expect(accountBoostPayments).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalled();
  });
  it("accepts pay-at-end renewals, deduplicates replayed hashes, and exposes expired outcomes", async () => {
    const original = receipt(time - 3600, 1);
    fixtures.set(relay, [original, receipt(time - 3599, 1), receipt(time, 2)]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    expect(history.placements()).toMatchObject([
      { payment_hash: hash(2), starts_at: time, ends_at: time + 3600 },
    ]);
    expect(history.payment(hash(1))).toMatchObject({
      donation: false,
      starts_at: time - 3600,
      ends_at: time,
    });
  });
  it("uses paid time and hash, not relay arrival order, to resolve equal-time overlap", async () => {
    fixtures.set(relay, [receipt(time - 1, 2)]);
    fixtures.set(otherRelay, [receipt(time - 1, 1)]);
    const { history } = make([relay, otherRelay]);
    expect(await history.refresh()).toBe(true);
    expect(history.placements()[0].payment_hash).toBe(hash(1));
    expect(history.payment(hash(2))?.donation).toBe(true);
  });
  it("does not expose mutable references to verified payment records", async () => {
    fixtures.set(relay, [receipt(time - 1, 1)]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    const placement = history.placements();
    placement[0].address = `30402:${author}:forged`;
    placement.length = 0;
    const payment = history.payment(hash(1))!;
    payment.payment.address = `30402:${author}:forged`;
    payment.donation = true;
    payment.ends_at = time;
    expect(history.placements()[0].address).toBe(address);
    expect(history.payment(hash(1))).toMatchObject({
      donation: false,
      ends_at: time + 3599,
      payment: { address },
    });
    expect(accountBoostPayments).toHaveBeenCalledTimes(1);
  });
  it("captures events during backfill, but never grants from live events without a completed baseline", async () => {
    const old = receipt(time - 4000, 1),
      recent = receipt(time - 500, 2);
    fixtures.set(relay, [old]);
    let held: Request | undefined;
    respond = (request) =>
      request.id.includes("history") ? (held = request) : normal(request);
    const { history } = make();
    const completion = history.refresh();
    await settled();
    const socket = FakeWebSocket.instances[0];
    socket.message(["EVENT", socket.live, recent]);
    await settled();
    expect(history.ready()).toBe(false);
    expect(history.payment(hash(2))).toBeUndefined();
    normal(held!);
    expect(await completion).toBe(true);
    expect(history.payment(hash(2))?.donation).toBe(true);
  });
  it("does not grant a future receipt early; the tick activates it when its paid timestamp arrives", async () => {
    fixtures.set(relay, [receipt(time + 10, 1)]);
    const { history, onChange } = make();
    expect(await history.refresh()).toBe(true);
    expect(history.placements()).toEqual([]);
    expect(history.payment(hash(1))).toBeUndefined();
    expect(history.recentPlacements()).toEqual([]);
    const calls = onChange.mock.calls.length;
    clock += 10;
    await vi.advanceTimersByTimeAsync(1000);
    expect(history.placements()).toHaveLength(1);
    expect(onChange.mock.calls.length).toBeGreaterThan(calls);
  });
  it("invalidates immediately on disconnect and does a full backfill after five seconds, closing the gap", async () => {
    fixtures.set(relay, [receipt(time - 500, 2)]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    FakeWebSocket.instances[0].remoteClose();
    expect(history.ready()).toBe(false);
    expect(history.placements()).toEqual([]);
    expect(history.payment(hash(2))).toBeUndefined();
    fixtures.set(relay, [receipt(time - 4000, 1), receipt(time - 500, 2)]);
    await vi.advanceTimersByTimeAsync(4999);
    expect(FakeWebSocket.instances).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await history.refresh()).toBe(true);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(history.payment(hash(2))?.donation).toBe(true);
    expect(historical().at(-1)?.filter.since).toBe(0);
  });
  it("expires readiness after ninety seconds even before the next timer callback", async () => {
    fixtures.set(relay, [receipt()]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    clock += 91;
    expect(history.ready()).toBe(false);
    expect(history.placements()).toEqual([]);
    expect(history.payment(hash(1))).toBeUndefined();
  });
  it("a failed health refresh removes previously granted placements", async () => {
    fixtures.set(relay, [receipt()]);
    const { history } = make();
    expect(await history.refresh()).toBe(true);
    respond = () => undefined;
    clock += 30;
    await vi.advanceTimersByTimeAsync(1000);
    const completion = history.refresh();
    await vi.advanceTimersByTimeAsync(10000);
    expect(await completion).toBe(false);
    expect(history.ready()).toBe(false);
    expect(history.placements()).toEqual([]);
  });
  it("deduplicates concurrent refreshes and cleans up sockets, timers and pending reads", async () => {
    const { history, onChange } = make();
    const first = history.refresh();
    expect(history.refresh()).toBe(first);
    expect(await first).toBe(true);
    respond = () => undefined;
    const completion = history.refresh();
    const calls = onChange.mock.calls.length;
    history.dispose();
    history.dispose();
    expect(await completion).toBe(false);
    await vi.advanceTimersByTimeAsync(60000);
    expect(
      FakeWebSocket.instances.every((socket) => socket.readyState === 3),
    ).toBe(true);
    expect(history.ready()).toBe(false);
    expect(await history.refresh()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(onChange).toHaveBeenCalledTimes(calls);
  });
  it.each(
    [
      [],
      ["wss://relay.vastgoed.net/path"],
      ["ws://general.example"],
      Array(9).fill(relay),
    ].map((relays) => ({ relays })),
  )("disables invalid relay configuration $relays", async ({ relays }) => {
    const { history } = make(relays);
    history.start();
    expect(await history.refresh()).toBe(false);
    expect(history.ready()).toBe(false);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});
