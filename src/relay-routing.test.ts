import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  finalizeEvent,
  getPublicKey,
  matchFilter,
  verifyEvent,
  type Event,
  type Filter,
} from "nostr-tools";
import { DISCOVERY_TAGS } from "./model";
import {
  discover,
  OWN_RELAY,
  PAGE_SIZE,
  pool,
  publish,
  query,
} from "./network";

vi.mock("nostr-tools", async (importOriginal) => ({
  ...(await importOriginal<typeof import("nostr-tools")>()),
  SimplePool: class {
    ensureRelay = vi.fn().mockResolvedValue(undefined);
    querySync = vi.fn();
    publish = vi.fn();
  },
}));

const secret = new Uint8Array(32).fill(1);
const pubkey = getPublicKey(secret);
const metadataRelay = "wss://owner.example";
const fixtures = new Map<string, Event[]>();
const publications: { relay: string; event: Event; accepted: boolean }[] = [];
let rejectAcknowledgements = false;

class FakeWebSocket extends EventTarget {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  subid = "";
  filter!: Filter;
  constructor(readonly url: string) {
    super();
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.dispatchEvent(new globalThis.Event("open"));
    });
  }
  send(data: string) {
    const [type, subid, filter] = JSON.parse(data);
    if (type !== "REQ") return;
    this.subid = subid;
    this.filter = filter;
    queueMicrotask(() => respond(this));
  }
  message(type: string, value?: unknown) {
    this.dispatchEvent(
      new MessageEvent("message", {
        data: JSON.stringify(
          value === undefined ? [type, this.subid] : [type, this.subid, value],
        ),
      }),
    );
  }
  close() {
    this.readyState = 3;
  }
}

const respond = vi.fn<(socket: FakeWebSocket) => void>();
const requests = () => FakeWebSocket.instances.map(({ filter }) => filter);

beforeEach(() => {
  vi.clearAllMocks();
  fixtures.clear();
  publications.length = 0;
  rejectAcknowledgements = false;
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  respond.mockReset().mockImplementation((socket) => {
    if (
      Object.values(socket.filter).some(
        (value) => Array.isArray(value) && value.length > 10,
      )
    ) {
      socket.message("CLOSED", "invalid: unsupported or oversized filter");
      return;
    }
    for (const event of (fixtures.get(socket.url) ?? [])
      .filter((event) => matchFilter(socket.filter, event))
      .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
      .slice(0, Math.min(socket.filter.limit ?? 50, 100))) {
      socket.message("EVENT", event);
    }
    socket.message("EOSE");
  });
  vi.mocked(pool.querySync).mockImplementation(async (relays, filter) =>
    relays.flatMap((relay) =>
      (fixtures.get(relay) ?? [])
        .filter((event) => matchFilter(filter, event))
        .sort((a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id))
        .slice(0, filter.limit ?? Infinity),
    ),
  );
  vi.mocked(pool.publish).mockImplementation((relays, event) =>
    relays.map((relay) => {
      // Metadata relays would accept even while the own relay rejects.
      const accepted =
        verifyEvent(event) && !(relay === OWN_RELAY && rejectAcknowledgements);
      publications.push({ relay, event: structuredClone(event), accepted });
      return accepted
        ? Promise.resolve("")
        : Promise.reject(new Error("simulated lost acknowledgement"));
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("mixed queries and discovery isolate listings and deletions from metadata relays", async () => {
  const metadata = finalizeEvent(
    {
      kind: 0,
      created_at: 1700000000,
      tags: [],
      content: JSON.stringify({ name: "Metadata relay publisher" }),
    },
    secret,
  );
  const ownMetadata = finalizeEvent(
    { ...metadata, content: JSON.stringify({ name: "Wrong metadata source" }) },
    secret,
  );
  const external = finalizeEvent(
    {
      kind: 30402,
      created_at: 1700000000,
      tags: [
        ["d", "external-home"],
        ["t", "real-estate"],
      ],
      content: "External property must not be discovered",
    },
    secret,
  );
  const own = finalizeEvent(
    {
      ...external,
      created_at: 1700000001,
      tags: [
        ["d", "own-home"],
        ["t", "real-estate"],
      ],
      content: "Own relay property",
    },
    secret,
  );
  const externalDeletion = finalizeEvent(
    {
      kind: 5,
      created_at: 1700000002,
      tags: [["a", `30402:${pubkey}:own-home`]],
      content: "External deletion must not hide an own-relay listing",
    },
    secret,
  );
  fixtures.set(metadataRelay, [metadata, external, externalDeletion]);
  fixtures.set(OWN_RELAY, [ownMetadata, own]);

  const mixed = await query([metadataRelay], { kinds: [0, 30402, 5] });
  const discovery = await discover([metadataRelay], 1800000000);
  const ids = mixed.map((event) => event.id);
  const discoveredIds = discovery.events.map((event) => event.id);

  expect(ids).toContain(own.id);
  expect(ids).not.toContain(external.id);
  expect(ids).not.toContain(externalDeletion.id);
  expect(ids).toContain(metadata.id);
  expect(ids).not.toContain(ownMetadata.id);
  expect(discoveredIds).toContain(own.id);
  expect(discoveredIds).not.toContain(external.id);
  expect(discoveredIds).not.toContain(externalDeletion.id);
  expect(new Set(discoveredIds)).toEqual(new Set([own.id]));
  expect(discovery.reports).toEqual(["relay.vastgoed.net: 1 events returned"]);
  expect(discovery.nextUntil).toBe(own.created_at - 1);
  expect(discovery.failed).toBe(false);
  expect(vi.mocked(pool.querySync).mock.calls).toEqual([
    [[OWN_RELAY], { kinds: [30402, 5] }, { maxWait: 9000 }],
    [[metadataRelay], { kinds: [0] }, { maxWait: 9000 }],
  ]);
  expect(
    FakeWebSocket.instances.every((socket) => socket.url === OWN_RELAY),
  ).toBe(true);
  expect(requests()).toEqual([
    {
      kinds: [30402],
      "#t": DISCOVERY_TAGS,
      until: 1800000000,
      limit: PAGE_SIZE,
    },
    { kinds: [30402], authors: [pubkey], "#d": ["own-home"], limit: 100 },
  ]);
});

// Wire-valid synthetic events: signature verification remains the caller's job.
function listing(index: number, created_at = 100, author = pubkey): Event {
  return {
    id: index.toString(16).padStart(64, "0"),
    pubkey: author,
    kind: 30402,
    created_at,
    tags: [
      ["d", `home-${index}`],
      ["t", "real-estate"],
    ],
    content: "",
    sig: "0".repeat(128),
  };
}

it("refreshes cached addresses without tags or time bounds and keeps the discovery cursor", async () => {
  const known = listing(1, 50);
  const update = { ...listing(2, 200), tags: [["d", "home-1"]] };
  const discovered = listing(3, 100);
  fixtures.set(OWN_RELAY, [update, discovered]);

  const result = await discover([metadataRelay], 150, [known]);

  expect(result.events).toEqual(expect.arrayContaining([discovered, update]));
  expect(result.nextUntil).toBe(99);
  expect(result.failed).toBe(false);
  expect(requests()[1]).toEqual({
    kinds: [30402],
    authors: [pubkey],
    "#d": ["home-3", "home-1"],
    limit: 100,
  });
});

it("refreshes more than ten known addresses through relay-compatible chunks", async () => {
  const known = Array.from({ length: 25 }, (_, i) => listing(i, 50));
  const updates = known.map((event, i) => ({
    ...listing(100 + i, 200),
    tags: [["d", event.tags[0][1]]],
  }));
  fixtures.set(OWN_RELAY, updates);

  const result = await discover([], 150, known);
  const refreshes = requests().slice(1);

  expect(result.events).toEqual(updates);
  expect(result.reports).toEqual(["relay.vastgoed.net: 0 events returned"]);
  expect(result.nextUntil).toBeNull();
  expect(refreshes.map((filter) => filter["#d"]!.length)).toEqual([10, 10, 5]);
  expect(refreshes.every((filter) => filter.limit === 100)).toBe(true);
  expect(refreshes.flatMap((filter) => filter["#d"]!)).toEqual(
    known.map((event) => event.tags[0][1]),
  );
});

it("refreshes every author and chunks large address sets with at most eight requests in flight", async () => {
  const known = Array.from({ length: 301 }, (_, i) => listing(i));
  known.push(
    ...Array.from({ length: 90 }, (_, i) =>
      listing(1000 + i, 100, (i + 1).toString(16).padStart(64, "0")),
    ),
  );
  let active = 0;
  let peak = 0;
  respond.mockImplementation((socket) => {
    if (socket.filter["#t"]) {
      socket.message("EOSE");
      return;
    }
    peak = Math.max(peak, ++active);
    queueMicrotask(() => {
      active--;
      socket.message("EOSE");
    });
  });

  const result = await discover([metadataRelay], 150, known);
  const refreshes = requests().slice(1);

  expect(refreshes).toHaveLength(121);
  expect(peak).toBe(8);
  expect(
    refreshes.every(
      (filter) =>
        filter["#d"]!.length <= 10 &&
        filter.limit === 100 &&
        !filter["#t"] &&
        filter.until === undefined,
    ),
  ).toBe(true);
  expect(new Set(refreshes.map((filter) => filter.authors![0])).size).toBe(91);
  expect(result.nextUntil).toBeNull();
});

it("preserves discovery and successful refresh batches when one address request fails", async () => {
  const discovered = listing(1);
  const known = Array.from({ length: 10 }, (_, i) =>
    listing(i + 10, 50, (i + 10).toString(16).padStart(64, "0")),
  );
  const update = {
    ...listing(500, 300, known[9].pubkey),
    tags: [["d", "home-19"]],
  };
  const queryFixtures = respond.getMockImplementation()!;
  fixtures.set(OWN_RELAY, [discovered, update]);
  respond.mockImplementation((socket) => {
    if (socket.filter.authors?.[0] === known[0].pubkey) {
      socket.message("EVENT", known[0]);
      socket.message("CLOSED", "restricted");
      return;
    }
    queryFixtures(socket);
  });

  const result = await discover([], 150, known);

  expect(result.events).toEqual(expect.arrayContaining([discovered, update]));
  expect(result.nextUntil).toBe(99);
  expect(result.failed).toBe(false);
  expect(result.reports).toContain(
    `relay.vastgoed.net: address refresh failed for ${known[0].pubkey}`,
  );
  expect(requests()).toHaveLength(12);
});

it("reports true discovery failure without losing successful known-address refreshes", async () => {
  const known = listing(1);
  const update = { ...listing(2, 200), tags: [["d", "home-1"]] };
  fixtures.set(OWN_RELAY, [update]);
  respond.mockImplementationOnce((socket) => {
    socket.message("EVENT", listing(99));
    socket.message("CLOSED", "restricted");
  });

  const result = await discover([], 150, [known]);

  expect(result).toEqual({
    events: [update],
    reports: ["relay.vastgoed.net: request failed"],
    nextUntil: 150,
    failed: true,
  });
});

it("delivers refreshed batches without waiting for unrelated address requests", async () => {
  const ready = listing(1);
  const delayed = listing(2, 101, "2".repeat(64));
  const update = {
    ...listing(3, 200),
    tags: [
      ["d", "home-1"],
      ["status", "withdrawn"],
    ],
  };
  fixtures.set(OWN_RELAY, [ready, delayed, update]);
  const queryFixtures = respond.getMockImplementation()!;
  let held: FakeWebSocket | undefined;
  respond.mockImplementation((socket) => {
    if (socket.filter.authors?.includes(delayed.pubkey)) held = socket;
    else queryFixtures(socket);
  });
  const onBatch = vi.fn(async (_events: Event[]) => {});
  let complete = false;
  const pending = discover([], 150, [], onBatch).then((result) => {
    complete = true;
    return result;
  });

  await vi.waitFor(() => expect(onBatch).toHaveBeenCalledWith([ready, update]));
  expect(complete).toBe(false);
  expect(onBatch).toHaveBeenCalledTimes(1);
  expect(held).toBeDefined();
  queryFixtures(held!);
  const result = await pending;
  expect(onBatch).toHaveBeenCalledWith([delayed]);
  expect(result.nextUntil).toBe(99);
  expect(result.events).toEqual(
    expect.arrayContaining([ready, delayed, update]),
  );
});

it("shows fresh batches before cache restoration and reconciles late cached addresses", async () => {
  const fresh = listing(1);
  const cached = listing(2, 50);
  const update = { ...listing(3, 200), tags: [["d", "home-2"]] };
  fixtures.set(OWN_RELAY, [fresh, update]);
  let restore!: (events: Event[]) => void;
  const cache = new Promise<Event[]>((resolve) => {
    restore = resolve;
  });
  const onBatch = vi.fn(async (_events: Event[]) => {});
  const pending = discover([], 150, cache, onBatch);

  await vi.waitFor(() => expect(onBatch).toHaveBeenCalledWith([fresh]));
  expect(requests()).toHaveLength(2);
  restore([cached, fresh]);
  const result = await pending;
  expect(onBatch).toHaveBeenCalledTimes(2);
  expect(onBatch).toHaveBeenLastCalledWith([cached, update]);
  expect(requests()).toHaveLength(3);
  expect(result.events).toEqual([fresh, update]);
  expect(result.nextUntil).toBe(99);
});

it("waits for batch consumers to finish their checks before completing discovery", async () => {
  const event = listing(1);
  fixtures.set(OWN_RELAY, [event]);
  let release!: () => void;
  const checked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const onBatch = vi.fn(() => checked);
  let complete = false;
  const pending = discover([], 150, [], onBatch).then(() => {
    complete = true;
  });

  await vi.waitFor(() => expect(onBatch).toHaveBeenCalledWith([event]));
  expect(complete).toBe(false);
  release();
  await pending;
  expect(complete).toBe(true);
});

it("completes mixed timestamp pages before advancing, independently of refresh timestamps", async () => {
  const newer = Array.from({ length: 75 }, (_, i) => listing(i, 101));
  const bucket = Array.from({ length: 50 }, (_, i) => listing(100 + i, 100));
  const older = listing(1000, 99);
  const update = { ...listing(1001, 500), tags: [["d", "home-0"]] };
  fixtures.set(OWN_RELAY, [...newer, ...bucket, older, update]);

  const result = await discover([], 150);

  expect(result.events).toEqual(
    expect.arrayContaining([...newer, ...bucket, update]),
  );
  expect(result.events).toHaveLength(126);
  expect(result.events).not.toContainEqual(older);
  expect(result.nextUntil).toBe(99);
  expect(result.failed).toBe(false);
  const queries = requests().filter((filter) => filter["#t"]);
  expect(queries.map((filter) => filter.limit)).toEqual([100, 100]);
  expect(
    queries
      .slice(1)
      .every((filter) => filter.since === 100 && filter.until === 100),
  ).toBe(true);
  const next = await discover([], result.nextUntil!);
  expect(next.events).toEqual([older]);
  expect(next.nextUntil).toBe(98);
});

it("keeps the cursor retryable on relay connection errors", async () => {
  respond.mockImplementationOnce((socket) => {
    socket.dispatchEvent(new globalThis.Event("error"));
  });

  const result = await discover([metadataRelay], 150);

  expect(result.failed).toBe(true);
  expect(result.nextUntil).toBe(150);
  expect(result.events).toEqual([]);
  expect(result.reports.join(" ")).toContain("request failed");
  expect(pool.querySync).not.toHaveBeenCalled();
  expect(pool.ensureRelay).not.toHaveBeenCalled();
});

it("retains the boundary cursor and initial page after a boundary CLOSED", async () => {
  const page = Array.from({ length: PAGE_SIZE }, (_, i) => listing(i));
  respond.mockImplementation((socket) => {
    if (socket.filter.since !== undefined) {
      socket.message("EVENT", listing(1000));
      socket.message("CLOSED", "restricted");
      return;
    }
    if (socket.filter["#t"])
      for (const event of page.slice(0, socket.filter.limit))
        socket.message("EVENT", event);
    socket.message("EOSE");
  });

  const result = await discover([], 150);

  expect(result.events).toEqual(page);
  expect(result.nextUntil).toBe(100);
  expect(result.failed).toBe(false);
  expect(result.reports.join(" ")).toContain(
    "boundary request failed; cursor retained",
  );
  expect(
    requests()
      .filter((filter) => filter["#t"])
      .map((filter) => filter.limit),
  ).toEqual([100, 100]);
});

it.each(["initial", "boundary", "address"])(
  "requires EOSE and reports a %s timeout without accepting partial events",
  async (phase) => {
    vi.useFakeTimers();
    const page = Array.from({ length: PAGE_SIZE }, (_, i) => listing(i));
    const partial = {
      ...listing(1000, 100),
      tags: [
        ["d", "home-0"],
        ["t", "real-estate"],
      ],
    };
    const queryFixtures = respond.getMockImplementation()!;
    fixtures.set(OWN_RELAY, phase === "boundary" ? page : [page[0]]);
    respond.mockImplementation((socket) => {
      const filter = socket.filter;
      const stall =
        phase === "initial"
          ? !!filter["#t"]
          : phase === "boundary"
            ? filter.since !== undefined
            : !!filter.authors;
      if (stall) socket.message("EVENT", partial);
      else queryFixtures(socket);
    });

    const pending = discover([], 150);
    await vi.advanceTimersByTimeAsync(8999);
    expect(
      FakeWebSocket.instances.some((socket) => socket.readyState === 1),
    ).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;

    expect(result.events).not.toContainEqual(partial);
    expect(result.events).toEqual(
      phase === "initial" ? [] : phase === "boundary" ? page : [page[0]],
    );
    expect(result.failed).toBe(phase === "initial");
    expect(result.nextUntil).toBe(
      phase === "initial" ? 150 : phase === "boundary" ? 100 : 99,
    );
    expect(result.reports.join(" ")).toContain(
      phase === "initial"
        ? "request failed"
        : phase === "boundary"
          ? "boundary request failed; cursor retained"
          : "address refresh failed",
    );
    expect(vi.getTimerCount()).toBe(0);
    expect(
      FakeWebSocket.instances.every((socket) => socket.readyState === 3),
    ).toBe(true);
  },
);

it.each([100, 101])(
  "retains a saturated %i-event timestamp bucket instead of silently skipping it",
  async (size) => {
    const bucket = Array.from({ length: size }, (_, i) => listing(i));
    const older = listing(1000, 99);
    fixtures.set(OWN_RELAY, [...bucket, older]);

    const result = await discover([], 150);

    expect(result.nextUntil).toBe(100);
    expect(result.failed).toBe(false);
    expect(result.events).toEqual(bucket.slice(0, 100));
    expect(result.reports.join(" ")).toContain(
      "100-event boundary limit; cursor retained",
    );
    const limits = requests()
      .filter((filter) => filter["#t"])
      .map((filter) => filter.limit);
    expect(limits).toEqual([100, 100]);
    const retry = await discover([], result.nextUntil!);
    expect(retry.nextUntil).toBe(100);
    expect(retry.events).not.toContainEqual(older);
  },
);

it("listing and deletion publication require own-relay acknowledgement and allow signed retries", async () => {
  for (const kind of [30402, 5]) {
    const signed = finalizeEvent(
      {
        kind,
        created_at: 1700000000,
        tags: [["d", "retry"]],
        content: "Retry fixture",
      },
      secret,
    );
    rejectAcknowledgements = true;
    await expect(publish(signed, [metadataRelay])).rejects.toThrow(
      "No relay acknowledged",
    );
    rejectAcknowledgements = false;
    await expect(publish(signed, [metadataRelay])).resolves.toBe(
      "1/1 relays acknowledged. wss://relay.vastgoed.net",
    );
    const attempts = publications.slice(-2);
    expect(attempts).toEqual([
      { relay: OWN_RELAY, event: structuredClone(signed), accepted: false },
      { relay: OWN_RELAY, event: structuredClone(signed), accepted: true },
    ]);
    expect(
      attempts.every(({ event }) => verifyEvent(structuredClone(event))),
    ).toBe(true);
  }
  expect(publications.map(({ relay }) => relay)).toEqual(
    Array(4).fill(OWN_RELAY),
  );
  expect(structuredClone(vi.mocked(pool.publish).mock.calls)).toEqual(
    publications.map(({ event }) => [[OWN_RELAY], event, { maxWait: 10000 }]),
  );
});
