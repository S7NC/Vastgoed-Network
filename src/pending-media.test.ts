import {
  finalizeEvent,
  getPublicKey,
  type Event,
  type EventTemplate,
} from "nostr-tools";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { strictQuery, type PreparedImage } from "./network";
import {
  assertMediaGrant,
  currentListing,
  pendingMediaTags,
  PENDING_MEDIA_TAG,
} from "./pending-media";

vi.mock("./network", () => ({
  strictQuery: vi.fn(),
}));

const secret = new Uint8Array(32).fill(1);
const otherSecret = new Uint8Array(32).fill(2);
const author = getPublicKey(secret);
const now = 1_800_000_000;
const address = `30402:${author}:home`;
const image: PreparedImage = {
  hash: "ab".repeat(32),
  blob: new Blob(["retained image"], { type: "image/webp" }),
};
const grant = (hash = image.hash, type = "image/webp", expiry = now + 3600) => [
  PENDING_MEDIA_TAG,
  hash,
  type,
  String(expiry),
];
function signed(overrides: Partial<EventTemplate> = {}, key = secret): Event {
  return finalizeEvent(
    {
      kind: 30402,
      created_at: now,
      content: "",
      tags: [["d", "home"], ["status", "active"], grant()],
      ...overrides,
    },
    key,
  );
}
function listingWith(tags: string[][]): Event {
  return signed({ tags: [["d", "home"], ["status", "active"], ...tags] });
}
function responses(
  events: Event[],
  deletions: Event[] = [],
  eventDeletions: Event[] = [],
) {
  vi.mocked(strictQuery).mockImplementation(async (filter) =>
    filter["#e"]
      ? eventDeletions
      : filter.kinds?.[0] === 5
        ? deletions
        : events,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now * 1000);
  vi.mocked(strictQuery).mockReset();
  responses([]);
});
afterEach(() => vi.useRealTimers());

describe("pendingMediaTags", () => {
  it("exports the exact tag and deduplicates hashes in input order", () => {
    expect(PENDING_MEDIA_TAG).toBe("vastgoed-pending-media");
    expect(pendingMediaTags([image, image], now)).toEqual([grant()]);
    expect(pendingMediaTags([], now)).toEqual([]);
    expect(pendingMediaTags([image], now, now + 100)).toEqual([
      grant(image.hash, "image/webp", now + 100),
    ]);
    expect(pendingMediaTags([image], now, now + 7200)).toEqual([grant()]);
  });

  it("rejects same-hash MIME conflicts even when deduplicating", () => {
    expect(() =>
      pendingMediaTags(
        [image, { ...image, blob: new Blob(["png"], { type: "image/png" }) }],
        now,
      ),
    ).toThrow(/conflicting MIME/i);
  });

  it("allows 16 unique hashes and arbitrary identical repeats, but not 17", () => {
    const images = Array.from({ length: 17 }, (_, i) => ({
      ...image,
      hash: i.toString(16).padStart(64, "0"),
    }));
    expect(pendingMediaTags(images.slice(0, 16), now)).toHaveLength(16);
    expect(pendingMediaTags(Array(20).fill(image), now)).toHaveLength(1);
    expect(() => pendingMediaTags(images, now)).toThrow(/16/);
  });

  it.each(["AB".repeat(32), "a".repeat(63), "g".repeat(64), ""])(
    "rejects invalid hash %s",
    (hash) => {
      expect(() => pendingMediaTags([{ ...image, hash }], now)).toThrow(/hash/);
    },
  );

  it.each(["image/jpeg", "image/png", "image/webp"])(
    "accepts %s at the 20 MiB boundary",
    (type) => {
      const blob = new Blob([new Uint8Array(20 * 1024 * 1024)], { type });
      expect(pendingMediaTags([{ ...image, blob }], now)[0][2]).toBe(type);
    },
  );

  it.each([
    new Blob([], { type: "image/webp" }),
    new Blob(["gif"], { type: "image/gif" }),
    new Blob(["unknown"]),
    new Blob([new Uint8Array(20 * 1024 * 1024 + 1)], { type: "image/png" }),
  ])("rejects invalid blobs", (blob) => {
    expect(() => pendingMediaTags([{ ...image, blob }], now)).toThrow(
      /nonempty.*20 MiB/,
    );
  });

  it.each([
    -1,
    1.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER,
    Number.MAX_SAFE_INTEGER + 1,
  ])("rejects unsafe event createdAt %s", (createdAt) => {
    expect(() => pendingMediaTags([image], createdAt)).toThrow(/createdAt/);
  });

  it.each([-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid listing expiry %s",
    (expiry) => {
      expect(() => pendingMediaTags([image], now, expiry)).toThrow(
        /listing expiry/,
      );
    },
  );

  it("requires expiry strictly after the current floored second", () => {
    vi.setSystemTime(now * 1000 + 999);
    expect(() => pendingMediaTags([image], now - 3600)).toThrow(/expired/);
    expect(() => pendingMediaTags([image], now, now)).toThrow(/expired/);
    expect(pendingMediaTags([image], now, now + 1)).toEqual([
      grant(image.hash, "image/webp", now + 1),
    ]);
  });
});

describe("assertMediaGrant", () => {
  it("accepts signed grants, explicit check time, and all allowed MIME types", () => {
    for (const type of ["image/jpeg", "image/png", "image/webp"]) {
      const prepared = { ...image, blob: new Blob(["bytes"], { type }) };
      expect(() =>
        assertMediaGrant(listingWith([grant(image.hash, type)]), prepared),
      ).not.toThrow();
    }
    expect(() => assertMediaGrant(signed(), image, now + 3599)).not.toThrow();
    expect(() => assertMediaGrant(signed(), image, now + 3600)).toThrow(
      /expired/,
    );
  });

  it("reverifies mutated events despite cached signature verification", () => {
    const event = signed();
    event.tags.push(["expiration", String(now)]);
    expect(() => assertMediaGrant(event, image)).toThrow(/signature/);
    expect(() =>
      assertMediaGrant({ ...signed(), sig: "0".repeat(128) }, image),
    ).toThrow(/signature/);
    expect(() => assertMediaGrant(signed({ kind: 5 }), image)).toThrow(/kind/);
  });

  it.each(["sold", "withdrawn", "rented", "unknown", ""])(
    "rejects inactive status %s",
    (status) => {
      expect(() =>
        assertMediaGrant(
          signed({ tags: [["status", status], grant()] }),
          image,
        ),
      ).toThrow(/revoked.*inactive/);
    },
  );

  it("rejects absent status and absent or mismatched grants", () => {
    expect(() => assertMediaGrant(signed({ tags: [grant()] }), image)).toThrow(
      /inactive/,
    );
    expect(() => assertMediaGrant(listingWith([]), image)).toThrow(/revoked/);
    expect(() =>
      assertMediaGrant(listingWith([grant("0".repeat(64))]), image),
    ).toThrow(/revoked/);
    expect(() =>
      assertMediaGrant(listingWith([grant(image.hash, "image/png")]), image),
    ).toThrow(/MIME/);
  });

  it.each([
    [PENDING_MEDIA_TAG],
    [...grant(), "extra"],
    grant(image.hash.toUpperCase()),
    grant("g".repeat(64)),
    grant(image.hash, "image/gif"),
    grant(image.hash, "image/webp", 0),
    grant(image.hash, "image/webp", -1),
    grant(image.hash, "image/webp", now + 3601),
    [PENDING_MEDIA_TAG, image.hash, "image/webp", "1.5"],
    [PENDING_MEDIA_TAG, image.hash, "image/webp", "1e9"],
    [PENDING_MEDIA_TAG, image.hash, "image/webp", ` ${now + 1}`],
    [PENDING_MEDIA_TAG, image.hash, "image/webp", "9007199254740992"],
  ])("rejects malformed tag anywhere in the event: %j", (...tag) => {
    expect(() => assertMediaGrant(listingWith([grant(), tag]), image)).toThrow(
      /invalid media grant/i,
    );
    expect(() => assertMediaGrant(listingWith([tag]), image)).toThrow(
      /invalid media grant/i,
    );
  });

  it("rejects duplicate hashes and more than 16 grants, including unrelated grants", () => {
    expect(() =>
      assertMediaGrant(listingWith([grant(), grant()]), image),
    ).toThrow(/duplicate/);
    expect(() =>
      assertMediaGrant(
        listingWith([grant(), grant(image.hash, "image/png")]),
        image,
      ),
    ).toThrow(/duplicate/);
    const tags = [
      grant(),
      ...Array.from({ length: 15 }, (_, i) =>
        grant(i.toString(16).padStart(64, "0")),
      ),
    ];
    expect(() => assertMediaGrant(listingWith(tags), image)).not.toThrow();
    expect(() =>
      assertMediaGrant(listingWith([...tags, grant("f".repeat(64))]), image),
    ).toThrow(/16/);
  });

  it("honors valid listing expiration as an additional strict bound", () => {
    const event = listingWith([grant(), ["expiration", String(now + 50)]]);
    expect(() => assertMediaGrant(event, image, now + 49)).not.toThrow();
    expect(() => assertMediaGrant(event, image, now + 50)).toThrow(
      /expired.*listing/,
    );
    expect(() =>
      assertMediaGrant(listingWith([grant(), ["expiration", "0"]]), image),
    ).toThrow(/expired/);
    for (const invalid of ["", "NaN", "1e9", "-1", "1.5", "9007199254740992"]) {
      expect(() =>
        assertMediaGrant(
          listingWith([grant(), ["expiration", invalid]]),
          image,
        ),
      ).toThrow(/invalid.*expiration/i);
    }
  });

  it("rejects missing expiration values and duplicate expiration/status ambiguity", () => {
    expect(() =>
      assertMediaGrant(listingWith([grant(), ["expiration"]]), image),
    ).toThrow(/invalid.*expiration/i);
    for (const tags of [
      [
        ["expiration", String(now + 100)],
        ["expiration", String(now + 100)],
      ],
      [
        ["expiration", String(now + 100)],
        ["expiration", String(now)],
      ],
      [["status", "active"]],
      [["status", "withdrawn"]],
    ]) {
      expect(() =>
        assertMediaGrant(listingWith([grant(), ...tags]), image),
      ).toThrow(/invalid.*(expiration|status)/i);
    }
  });

  it("does not require unrelated grants to be unexpired", () => {
    expect(() =>
      assertMediaGrant(
        listingWith([grant(), grant("0".repeat(64), "image/png", now)]),
        image,
      ),
    ).not.toThrow();
  });

  it("rejects unsafe times and excessive future timestamps", () => {
    expect(() =>
      assertMediaGrant(signed({ created_at: now + 301 }), image),
    ).toThrow(/timestamp/);
    expect(() =>
      assertMediaGrant(signed({ created_at: now + 300 }), image),
    ).not.toThrow();
    for (const at of [-1, NaN, Infinity, 1.5]) {
      expect(() => assertMediaGrant(signed(), image, at)).toThrow(/check time/);
    }
    expect(() => assertMediaGrant(signed({ created_at: -1 }), image)).toThrow(
      /timestamp/,
    );
  });
});

describe("currentListing", () => {
  it("uses strict reads for exact listing, address deletion, and selected event deletion filters", async () => {
    const event = signed();
    responses([event]);
    await expect(currentListing(author, "home")).resolves.toBe(event);
    expect(strictQuery).toHaveBeenCalledTimes(3);
    expect(strictQuery).toHaveBeenCalledWith({
      kinds: [30402],
      authors: [author],
      "#d": ["home"],
      limit: 20,
    });
    expect(strictQuery).toHaveBeenCalledWith({
      kinds: [5],
      authors: [author],
      "#a": [address],
      limit: 20,
    });
    expect(strictQuery).toHaveBeenNthCalledWith(3, {
      kinds: [5],
      authors: [author],
      "#e": [event.id],
      limit: 20,
    });
  });

  it("sorts newest first and equal timestamps by lower lexicographic ID", async () => {
    const older = signed({ created_at: now - 1 });
    const a = signed({ content: "a" });
    const b = signed({ content: "b" });
    const expected = a.id < b.id ? a : b;
    responses([older, b, a]);
    await expect(currentListing(author, "home")).resolves.toBe(expected);
    responses([a, b, older]);
    await expect(currentListing(author, "home")).resolves.toBe(expected);
    expect(strictQuery).toHaveBeenLastCalledWith({
      kinds: [5],
      authors: [author],
      "#e": [expected.id],
      limit: 20,
    });
  });

  it("returns the latest inactive, expired, or grantless version without fallback", async () => {
    const older = signed({ created_at: now - 1 });
    for (const tags of [
      [
        ["d", "home"],
        ["status", "withdrawn"],
      ],
      [
        ["d", "home"],
        ["status", "active"],
        grant(image.hash, "image/webp", now),
        ["expiration", String(now)],
      ],
    ]) {
      const latest = signed({ tags });
      responses([older, latest]);
      await expect(currentListing(author, "home")).resolves.toBe(latest);
      expect(() => assertMediaGrant(latest, image)).toThrow(/inactive|expired/);
    }
  });

  it("ignores unsigned, mutated, wrong author/kind/address, and far future candidates", async () => {
    const valid = signed({ created_at: now - 10 });
    const mutated = signed();
    mutated.content = "tampered";
    responses([
      mutated,
      { ...signed(), sig: "0".repeat(128) },
      signed({}, otherSecret),
      signed({ kind: 1 }),
      signed({
        tags: [
          ["d", "elsewhere"],
          ["d", "home"],
        ],
      }),
      signed({ created_at: now + 301 }),
      signed({ created_at: -1 }),
      valid,
    ]);
    await expect(currentListing(author, "home")).resolves.toBe(valid);
    const boundary = signed({ created_at: now + 300 });
    responses([boundary, valid]);
    await expect(currentListing(author, "home")).resolves.toBe(boundary);
  });

  it.each([0, 1])(
    "rejects signed address deletion at latest timestamp +%s",
    async (offset) => {
      responses(
        [signed()],
        [signed({ kind: 5, created_at: now + offset, tags: [["a", address]] })],
      );
      await expect(currentListing(author, "home")).rejects.toThrow(
        /revoked.*deleted/,
      );
    },
  );

  it("honors deletion with a k tag and permits a newer replacement after deletion", async () => {
    const deletion = signed({
      kind: 5,
      tags: [
        ["a", address],
        ["k", "30402"],
      ],
    });
    responses([signed()], [deletion]);
    await expect(currentListing(author, "home")).rejects.toThrow(/deleted/);
    const newer = signed({ created_at: now + 1 });
    responses([newer], [deletion]);
    await expect(currentListing(author, "home")).resolves.toBe(newer);
  });

  it("ignores invalid, other-author, other-address, old, wrong-kind, and future deletions", async () => {
    const event = signed();
    const deletion = signed({ kind: 5, tags: [["a", address]] });
    const mutated = signed({ kind: 5, tags: [["a", "elsewhere"]] });
    mutated.tags = [["a", address]];
    responses(
      [event],
      [
        { ...deletion, sig: "0".repeat(128) },
        mutated,
        signed({ kind: 5, tags: [["a", address]] }, otherSecret),
        signed({ kind: 5, tags: [["a", `${address}-other`]] }),
        signed({ kind: 5, created_at: now - 1, tags: [["a", address]] }),
        signed({ kind: 1, tags: [["a", address]] }),
        signed({ kind: 5, created_at: now + 301, tags: [["a", address]] }),
      ],
    );
    await expect(currentListing(author, "home")).resolves.toBe(event);
  });

  it("throws when missing and never falls back to a previously fetched event", async () => {
    responses([signed()]);
    await currentListing(author, "home");
    responses([]);
    await expect(currentListing(author, "home")).rejects.toThrow(
      /no current signed listing/i,
    );
    vi.mocked(strictQuery).mockRejectedValue(new Error("relay unavailable"));
    await expect(currentListing(author, "home")).rejects.toThrow(
      /relay unavailable/,
    );
  });

  it.each([-1, 0, 1])(
    "rejects author e-only deletion at timestamp offset %s, matching app semantics",
    async (offset) => {
      const event = signed();
      responses(
        [event],
        [],
        [
          signed({
            kind: 5,
            created_at: now + offset,
            tags: [["e", event.id]],
          }),
        ],
      );
      await expect(currentListing(author, "home")).rejects.toThrow(
        /revoked.*deleted/,
      );
    },
  );

  it("validates e-only deletions and ignores deletion of older listing versions", async () => {
    const event = signed();
    const older = signed({ created_at: now - 1 });
    const deletion = signed({ kind: 5, tags: [["e", event.id]] });
    const mutated = signed({ kind: 5, tags: [["e", older.id]] });
    mutated.tags = [["e", event.id]];
    responses(
      [older, event],
      [],
      [
        { ...deletion, sig: "0".repeat(128) },
        mutated,
        signed({ kind: 5, tags: [["e", event.id]] }, otherSecret),
        signed({ kind: 1, tags: [["e", event.id]] }),
        signed({ kind: 5, tags: [["e", older.id]] }),
        signed({ kind: 5, created_at: now + 301, tags: [["e", event.id]] }),
      ],
    );
    await expect(currentListing(author, "home")).resolves.toBe(event);
  });

  it.each(["listing", "address", "event"])(
    "propagates %s read failures without using partial authority or a cached result",
    async (source) => {
      const event = signed();
      responses([event]);
      await currentListing(author, "home");
      for (const reason of [
        "timeout",
        "CLOSED",
        "close",
        "failed before EOSE",
      ]) {
        const failure = new Error(`${source}: ${reason}`);
        vi.mocked(strictQuery).mockImplementation(async (filter) => {
          const read = filter["#e"]
            ? "event"
            : filter["#a"]
              ? "address"
              : "listing";
          if (read === source) throw failure;
          return read === "listing" ? [event] : [];
        });
        await expect(currentListing(author, "home")).rejects.toBe(failure);
      }
    },
  );

  it("waits for the event deletion read rather than authorizing from earlier successful reads", async () => {
    const event = signed();
    let complete!: (events: Event[]) => void;
    vi.mocked(strictQuery).mockImplementation(async (filter) => {
      if (filter["#e"])
        return new Promise<Event[]>((resolve) => {
          complete = resolve;
        });
      return filter.kinds?.[0] === 30402 ? [event] : [];
    });
    const settled = vi.fn();
    const result = currentListing(author, "home");
    void result.then(settled);
    await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
    expect(settled).not.toHaveBeenCalled();
    complete([]);
    await expect(result).resolves.toBe(event);
  });
});
