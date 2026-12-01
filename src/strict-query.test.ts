import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finalizeEvent, getPublicKey } from "nostr-tools";
import { OWN_RELAY, strictQuery } from "./network";

class FakeWebSocket extends EventTarget {
  static OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  send = vi.fn<(data: string) => void>();
  close = vi.fn(() => {
    this.readyState = 3;
  });
  removeEventListener = vi.fn(super.removeEventListener.bind(this));
  constructor(readonly url: string) {
    super();
    FakeWebSocket.instances.push(this);
  }
  open() {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }
  message(frame: unknown) {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(frame) }),
    );
  }
  get subid(): string {
    return JSON.parse(this.send.mock.calls[0][0])[1];
  }
}

const secret = new Uint8Array(32).fill(2);
const pubkey = getPublicKey(secret);
const event = (content = "listing", kind = 30402) =>
  JSON.parse(
    JSON.stringify(
      finalizeEvent(
        {
          kind,
          created_at: 100,
          content,
          tags: [["d", "listing"]],
        },
        secret,
      ),
    ),
  );
const filter = {
  kinds: [30402],
  authors: [pubkey],
  "#d": ["listing"],
  limit: 2,
};

function start() {
  const result = strictQuery(filter);
  const socket = FakeWebSocket.instances.at(-1)!;
  socket.open();
  return { result, socket };
}

function expectClean(socket: FakeWebSocket, open = true) {
  expect(socket.close).toHaveBeenCalledOnce();
  expect(
    socket.removeEventListener.mock.calls.map(([type]) => type).sort(),
  ).toEqual(["close", "error", "message", "open"]);
  expect(vi.getTimerCount()).toBe(0);
  if (open)
    expect(JSON.parse(socket.send.mock.calls.at(-1)![0])).toEqual([
      "CLOSE",
      socket.subid,
    ]);
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("strictQuery", () => {
  it("requests only OWN_RELAY with a random subscription and resolves on actual matching EOSE", async () => {
    const { result, socket } = start();
    expect(socket.url).toBe(OWN_RELAY);
    expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual([
      "REQ",
      expect.any(String),
      filter,
    ]);
    const listing = event();
    socket.message(["EVENT", socket.subid, listing]);
    socket.message(["EOSE", socket.subid]);
    expect(await result).toEqual([listing]);
    expectClean(socket);
    const second = start();
    expect(second.socket.subid).not.toBe(socket.subid);
    second.socket.message(["EOSE", second.socket.subid]);
    expect(await second.result).toEqual([]);
  });

  it("ignores other subscriptions, nonmatching events, and duplicate event IDs", async () => {
    const { result, socket } = start();
    const resolved = vi.fn();
    void result.then(resolved);
    socket.message(["EOSE", "other"]);
    socket.message(["CLOSED", "other", "denied"]);
    socket.message(["EVENT", "other", event("other")]);
    socket.message(["EVENT", socket.subid, event("wrong kind", 1)]);
    const listing = event();
    socket.message(["EVENT", socket.subid, listing]);
    socket.message(["EVENT", socket.subid, listing]);
    await Promise.resolve();
    expect(resolved).not.toHaveBeenCalled();
    socket.message(["EOSE", socket.subid]);
    expect(await result).toEqual([listing]);
    expectClean(socket);
  });

  it("rejects partial EVENT results followed by close rather than resolving partial reads", async () => {
    const { result, socket } = start();
    socket.message(["EVENT", socket.subid, event()]);
    socket.readyState = 3;
    socket.dispatchEvent(new Event("close"));
    await expect(result).rejects.toThrow(/closed before EOSE/);
    expectClean(socket, false);
    expect(socket.send).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "rejects a 9000ms timeout (connected: %s) and cleans up",
    async (connected) => {
      const result = strictQuery(filter);
      const socket = FakeWebSocket.instances[0];
      if (connected) {
        socket.open();
        socket.message(["EVENT", socket.subid, event()]);
      }
      const rejected = expect(result).rejects.toThrow(/timed out before EOSE/);
      await vi.advanceTimersByTimeAsync(8999);
      expect(socket.close).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await rejected;
      expectClean(socket, connected);
    },
  );

  it("rejects a matching CLOSED and cleans up", async () => {
    const { result, socket } = start();
    socket.message(["CLOSED", socket.subid, "restricted"]);
    await expect(result).rejects.toThrow(/CLOSED before EOSE/);
    expectClean(socket);
  });

  it("rejects socket errors and cleans up", async () => {
    const { result, socket } = start();
    socket.dispatchEvent(new Event("error"));
    await expect(result).rejects.toThrow(/failed before EOSE/);
    expectClean(socket);
  });

  it("removes listeners so late frames cannot change settled results", async () => {
    const { result, socket } = start();
    socket.message(["EOSE", socket.subid]);
    socket.message(["EVENT", socket.subid, event()]);
    socket.dispatchEvent(new Event("error"));
    socket.dispatchEvent(new Event("close"));
    await expect(result).resolves.toEqual([]);
    expectClean(socket);
  });

  it("rejects events exceeding the requested cap instead of returning truncated authorization data", async () => {
    const { result, socket } = start();
    for (let i = 0; i < 3; i++)
      socket.message(["EVENT", socket.subid, event(String(i))]);
    await expect(result).rejects.toThrow(/event limit/);
    expectClean(socket);
  });

  it("caps the requested limit to 1000 and snapshots the filter", async () => {
    const mutable = { kinds: [1], limit: 100000 };
    const result = strictQuery(mutable);
    mutable.kinds[0] = 2;
    const socket = FakeWebSocket.instances[0];
    socket.open();
    expect(JSON.parse(socket.send.mock.calls[0][0])[2]).toEqual({
      kinds: [1],
      limit: 1000,
    });
    socket.message(["EOSE", socket.subid]);
    await expect(result).resolves.toEqual([]);
  });

  it.each(["oversized", "traffic", "count", "malformed", "event"])(
    "rejects unsafe relay input: %s",
    async (mode) => {
      const { result, socket } = start();
      if (mode === "oversized") socket.message("x".repeat(1024 * 1024));
      if (mode === "traffic")
        for (let i = 0; i < 9; i++)
          socket.message(["NOTICE", "x".repeat(1024 * 1024 - 20)]);
      if (mode === "count")
        for (let i = 0; i < 10001; i++) socket.message(["NOTICE", "ignored"]);
      if (mode === "malformed")
        socket.dispatchEvent(new MessageEvent("message", { data: "not JSON" }));
      if (mode === "event")
        socket.message(["EVENT", socket.subid, { id: "bad" }]);
      await expect(result).rejects.toThrow(
        /bounds|invalid JSON|malformed event/,
      );
      expectClean(socket);
    },
  );

  it("still closes the transport when sending CLOSE fails", async () => {
    const { result, socket } = start();
    socket.send.mockImplementationOnce(() => {
      throw new Error("gone");
    });
    socket.message(["EOSE", socket.subid]);
    await expect(result).resolves.toEqual([]);
    expectClean(socket);
  });

  it("rejects failure to send REQ", async () => {
    const result = strictQuery(filter);
    const socket = FakeWebSocket.instances[0];
    socket.send.mockImplementationOnce(() => {
      throw new Error("cannot send");
    });
    socket.open();
    await expect(result).rejects.toThrow(/could not send/);
    expectClean(socket);
  });

  it.each(["author", "tag", "since", "until"])(
    "enforces the %s filter locally",
    async (mode) => {
      const result = strictQuery({ ...filter, since: 50, until: 150 });
      const socket = FakeWebSocket.instances[0];
      socket.open();
      const listing = event();
      if (mode === "author") listing.pubkey = "0".repeat(64);
      if (mode === "tag") listing.tags = [["d", "another-listing"]];
      if (mode === "since") listing.created_at = 49;
      if (mode === "until") listing.created_at = 151;
      socket.message(["EVENT", socket.subid, listing]);
      socket.message(["EOSE", socket.subid]);
      await expect(result).resolves.toEqual([]);
      expectClean(socket);
    },
  );

  it("does not treat a malformed EOSE as completion", async () => {
    const { result, socket } = start();
    socket.message(["EOSE", socket.subid, "unexpected"]);
    const rejected = expect(result).rejects.toThrow(/timed out/);
    await vi.advanceTimersByTimeAsync(9000);
    await rejected;
    expectClean(socket);
  });

  it.each([-1, 0.5, Infinity, NaN])(
    "rejects invalid limits before connecting: %s",
    async (limit) => {
      await expect(strictQuery({ limit })).rejects.toThrow(
        /nonnegative integer/,
      );
      expect(FakeWebSocket.instances).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});
