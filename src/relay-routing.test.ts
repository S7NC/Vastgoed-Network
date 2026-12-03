import { beforeEach, expect, it, vi } from "vitest";
import {
  finalizeEvent,
  getPublicKey,
  matchFilter,
  verifyEvent,
  type Event,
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

beforeEach(() => {
  vi.clearAllMocks();
  fixtures.clear();
  publications.length = 0;
  rejectAcknowledgements = false;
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
  expect(vi.mocked(pool.querySync).mock.calls).toEqual([
    [[OWN_RELAY], { kinds: [30402, 5] }, { maxWait: 9000 }],
    [[metadataRelay], { kinds: [0] }, { maxWait: 9000 }],
    [
      [OWN_RELAY],
      {
        kinds: [30402],
        "#t": DISCOVERY_TAGS,
        until: 1800000000,
        limit: PAGE_SIZE,
      },
      { maxWait: 9000 },
    ],
    [
      [OWN_RELAY],
      { kinds: [30402], authors: [pubkey], "#d": ["own-home"], limit: 200 },
      { maxWait: 9000 },
    ],
  ]);
});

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
