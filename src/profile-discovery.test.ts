import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, getPublicKey, type Event } from "nostr-tools";
import { DEFAULT_RELAYS, OWN_RELAY, query } from "./network";
import {
  discoverProfile,
  METADATA_BOOTSTRAP_RELAYS,
  parseProfileMetadata,
} from "./profile-discovery";

vi.mock("./network", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./network")>()),
  query: vi.fn(),
}));

const secret = new Uint8Array(32).fill(1);
const pubkey = getPublicKey(secret);
const now = Math.floor(Date.now() / 1000);
const external = "wss://purplepag.es";
const write = "wss://write.example";
const mockQuery = vi.mocked(query);

function event(
  kind = 0,
  created_at = now - 10,
  content = '{"name":"Alice"}',
  tags: string[][] = [],
): Event {
  return finalizeEvent({ kind, created_at, content, tags }, secret);
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(now * 1000);
  mockQuery.mockReset().mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("discoverProfile", () => {
  it("finds a fresh profile only on an external bootstrap without changing defaults", async () => {
    const profile = event();
    mockQuery.mockImplementation(async ([relay]) =>
      relay === external ? [profile] : [],
    );
    const result = await discoverProfile(pubkey, []);
    expect(result.profile).toBe(profile);
    expect(result.sources).toEqual(METADATA_BOOTSTRAP_RELAYS);
    expect(DEFAULT_RELAYS).toEqual([OWN_RELAY]);
    for (const [relays, filter] of mockQuery.mock.calls) {
      expect(relays).toHaveLength(1);
      expect(filter).toEqual({
        authors: [pubkey],
        kinds: [0, 10002],
        limit: 10,
      });
    }
  });

  it("replaces older cached metadata with newer external raw metadata", async () => {
    const older = event(0, now - 100);
    const newer = event(0, now - 1, "not json");
    const known = [older];
    const snapshot = structuredClone(older);
    mockQuery.mockImplementation(async ([relay]) =>
      relay === external ? [newer] : [],
    );
    const result = await discoverProfile(pubkey, [], known);
    expect(result.profile).toBe(newer);
    expect(parseProfileMetadata(result.profile)).toBeNull();
    expect(known).toEqual([older]);
    expect(structuredClone(older)).toEqual(snapshot);
  });

  it("uses only the latest NIP-65 writes and queries them only for kind 0", async () => {
    const older = event(10002, now - 100, "", [["r", "wss://stale.example"]]);
    const relayList = event(10002, now - 1, "", [
      ["r", write, "write"],
      ["r", `${write}/`],
      ["r", external],
      ["r", "wss://read.example", "read"],
      ["r", "wss://unknown.example", "other"],
      ["r", "wss://empty.example", ""],
      ["r", "wss://extra.example", "write", "read"],
      ["r", "ws://unsafe.example"],
      ["r", "wss://user:pass@unsafe.example"],
      ["r", "wss://unsafe.example/#fragment"],
      ["r", "wss://a.example wss://b.example"],
      ["r", "wss://a.example,wss://b.example"],
    ]);
    const profile = event();
    const spoofedList = event(10002, now, "", [["r", "wss://spoof.example"]]);
    mockQuery.mockImplementation(async ([relay]) => {
      if (relay === external) return [relayList];
      if (relay === write) return [profile, spoofedList];
      return [];
    });
    const result = await discoverProfile(pubkey, [], [older]);
    expect(result).toMatchObject({
      profile,
      relayList,
      writeRelays: [write, external],
    });
    expect(result.sources).toEqual([...METADATA_BOOTSTRAP_RELAYS, write]);
    expect(mockQuery).toHaveBeenCalledWith([write], {
      authors: [pubkey],
      kinds: [0],
      limit: 10,
    });
    expect(mockQuery).toHaveBeenCalledTimes(5);
  });

  it("uses a known relay list and does not requery configured writes", async () => {
    const relayList = event(10002, now - 1, "", [["r", write]]);
    const result = await discoverProfile(pubkey, [`${write}/`], [relayList]);
    expect(result.writeRelays).toEqual([write]);
    expect(
      mockQuery.mock.calls.filter(([relays]) => relays[0] === write),
    ).toHaveLength(1);
  });

  it("rejects signature-cache spoofing, wrong authors/kinds, malformed and future events", async () => {
    const good = event();
    const mutated = event(0, now - 1);
    mutated.content = "changed after signing";
    const badSignature = { ...event(), sig: "0".repeat(128) };
    const otherAuthor = finalizeEvent(
      { kind: 0, created_at: now, content: "{}", tags: [] },
      new Uint8Array(32).fill(2),
    );
    const invalid = [
      mutated,
      badSignature,
      otherAuthor,
      event(5),
      event(30402),
      event(0, now + 61),
      event(10002, now + 61),
      { ...good, pubkey: "0".repeat(64) },
      null as unknown as Event,
    ];
    const onEvents = vi.fn();
    mockQuery.mockImplementation(async ([relay]) =>
      relay === external ? [...invalid, good] : [],
    );
    const result = await discoverProfile(pubkey, [], invalid, onEvents);
    expect(result.profile).toBe(good);
    expect(result.relayList).toBeUndefined();
    expect(onEvents.mock.calls.flatMap(([events]) => events)).toEqual([good]);
    expect(result.failedRelays).toEqual([]);
  });

  it("accepts the future tolerance boundary and preserves known raw objects", async () => {
    const boundary = event(0, now + 60);
    const raw = JSON.parse(JSON.stringify(boundary)) as Event;
    const symbols = Object.getOwnPropertySymbols(raw);
    const result = await discoverProfile(pubkey, [], [raw]);
    expect(result.profile).toBe(raw);
    expect(Object.getOwnPropertySymbols(raw)).toEqual(symbols);
  });

  it("breaks timestamp ties by ascending id for both metadata kinds", async () => {
    const profiles = [event(0, now - 10, "a"), event(0, now - 10, "b")].sort(
      (a, b) => (a.id < b.id ? -1 : 1),
    );
    const lists = [
      event(10002, now - 10, "a"),
      event(10002, now - 10, "b"),
    ].sort((a, b) => (a.id < b.id ? -1 : 1));
    mockQuery.mockImplementation(async ([relay]) =>
      relay === external ? [profiles[0], lists[0]] : [],
    );
    const result = await discoverProfile(pubkey, [], [profiles[1], lists[1]]);
    expect(result.profile).toBe(profiles[0]);
    expect(result.relayList).toBe(lists[0]);
  });

  it("normalizes, deduplicates, validates and caps stage one at 12 and writes at 8", async () => {
    const configured = Array.from(
      { length: 30 },
      (_, i) => `wss://configured${i}.example`,
    );
    const writes = Array.from(
      { length: 20 },
      (_, i) => `wss://write${i}.example`,
    );
    const relayList = event(
      10002,
      now - 1,
      "",
      writes.map((url) => ["r", url]),
    );
    const result = await discoverProfile(
      pubkey,
      [
        "WSS://PURPLEPAG.ES/",
        "https://bad.example",
        "wss://a.example,wss://b.example",
        "wss://bad.example/#hash",
        ...configured,
      ],
      [relayList],
    );
    expect(result.sources).toEqual([
      ...METADATA_BOOTSTRAP_RELAYS,
      ...configured.slice(0, 8),
      ...writes.slice(0, 8),
    ]);
    expect(result.writeRelays).toEqual(writes.slice(0, 8));
    expect(mockQuery).toHaveBeenCalledTimes(20);
    expect(
      mockQuery.mock.calls.every(([, filter]) =>
        filter.kinds?.every((kind) => kind === 0 || kind === 10002),
      ),
    ).toBe(true);
  });

  it("delivers verified events progressively before slower relays settle", async () => {
    let finish!: (events: Event[]) => void;
    const slow = new Promise<Event[]>((resolve) => {
      finish = resolve;
    });
    const profile = event();
    const onEvents = vi.fn();
    mockQuery.mockImplementation(async ([relay]) => {
      if (relay === OWN_RELAY) return slow;
      return relay === external ? [profile] : [];
    });
    const discovery = discoverProfile(pubkey, [], [], onEvents);
    await vi.waitFor(() => expect(onEvents).toHaveBeenCalledWith([profile]));
    expect(onEvents).toHaveBeenCalledTimes(3);
    finish([]);
    await discovery;
    expect(onEvents).toHaveBeenCalledTimes(4);
  });

  it("records thrown failures in either stage without rejecting or blaming callbacks", async () => {
    const relayList = event(10002, now - 1, "", [["r", write]]);
    const profile = event();
    mockQuery.mockImplementation(async ([relay]) => {
      if (relay === OWN_RELAY || relay === write) throw new Error("offline");
      return relay === external ? [relayList, profile] : [];
    });
    const onEvents = vi.fn(() => {
      throw new Error("UI error");
    });
    const result = await discoverProfile(pubkey, [], [], onEvents);
    expect(result.profile).toBe(profile);
    expect(result.failedRelays).toEqual([OWN_RELAY, write]);
    expect(onEvents).toHaveBeenCalledTimes(5);
    expect(onEvents).toHaveBeenCalledWith([]);
  });
});

describe("parseProfileMetadata", () => {
  it("distinguishes missing metadata from invalid latest metadata", () => {
    expect(parseProfileMetadata()).toEqual({});
    expect(parseProfileMetadata(event())).toEqual({ name: "Alice" });
    for (const content of ["bad JSON", "null", "[]", '"text"', "1", "true"])
      expect(parseProfileMetadata(event(0, now - 1, content))).toBeNull();
    expect(
      parseProfileMetadata(event(0, now - 1, '{"custom":{"a":1}}')),
    ).toEqual({ custom: { a: 1 } });
  });
});
