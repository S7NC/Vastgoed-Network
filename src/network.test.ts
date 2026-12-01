import { createHash, webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  finalizeEvent,
  getPublicKey,
  verifyEvent,
  type Event,
  type EventTemplate,
} from "nostr-tools";
import {
  prepareImage,
  uploadPreparedImage,
  type PreparedImage,
} from "./network";

const secret = new Uint8Array(32).fill(1);
const pubkey = getPublicKey(secret);
const server = "https://blossom.example:8443/path";
const hashBytes = (data: Uint8Array) =>
  createHash("sha256").update(data).digest("hex");
let image: PreparedImage;
let signer: ReturnType<
  typeof vi.fn<(template: EventTemplate) => Promise<Event>>
>;
let request: ReturnType<typeof vi.fn<typeof fetch>>;
let bitmap: { width: number; height: number; close: ReturnType<typeof vi.fn> };
let canvas: {
  width: number;
  height: number;
  getContext: ReturnType<
    typeof vi.fn<
      () => { drawImage: ReturnType<typeof vi.fn<() => void>> } | null
    >
  >;
  toBlob: ReturnType<typeof vi.fn>;
};

function descriptor(overrides: Record<string, unknown> = {}) {
  return Response.json({
    sha256: image.hash,
    size: image.blob.size,
    type: image.blob.type,
    url: `https://cdn.example/${image.hash}.webp`,
    ...overrides,
  });
}

beforeEach(() => {
  vi.stubGlobal("crypto", {
    getRandomValues: webcrypto.getRandomValues.bind(webcrypto),
    subtle: {
      digest: vi.fn(
        async (_algorithm: string, data: ArrayBuffer) =>
          Uint8Array.from(
            createHash("sha256").update(new Uint8Array(data)).digest(),
          ).buffer,
      ),
    },
  });
  const bytes = new TextEncoder().encode("retained WebP bytes");
  image = {
    blob: new Blob([bytes], { type: "image/webp" }),
    hash: hashBytes(bytes),
  };
  signer = vi.fn(async (template) => finalizeEvent(template, secret));
  request = vi.fn<typeof fetch>().mockImplementation(async () => descriptor());
  vi.stubGlobal("fetch", request);
  bitmap = { width: 4000, height: 3000, close: vi.fn() };
  vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(bitmap));
  canvas = {
    width: 0,
    height: 0,
    getContext: vi.fn().mockReturnValue({ drawImage: vi.fn() }),
    toBlob: vi.fn((callback: BlobCallback) => callback(image.blob)),
  };
  vi.stubGlobal("document", { createElement: vi.fn().mockReturnValue(canvas) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("prepareImage", () => {
  it("resizes and re-encodes once to strip EXIF, hashes retained bytes, and closes the bitmap", async () => {
    const file = new File(["original with EXIF"], "photo.jpg", {
      type: "image/jpeg",
    });
    const prepared = await prepareImage(file);
    expect(prepared).toEqual(image);
    expect(createImageBitmap).toHaveBeenCalledExactlyOnceWith(file);
    expect(canvas.width).toBe(2000);
    expect(canvas.height).toBe(1500);
    expect(canvas.getContext()!.drawImage).toHaveBeenCalledExactlyOnceWith(
      bitmap,
      0,
      0,
      2000,
      1500,
    );
    expect(canvas.toBlob).toHaveBeenCalledExactlyOnceWith(
      expect.any(Function),
      "image/webp",
      0.85,
    );
    expect(bitmap.close).toHaveBeenCalledOnce();
    await uploadPreparedImage(prepared, server, pubkey, signer);
    expect(createImageBitmap).toHaveBeenCalledOnce();
    expect(canvas.toBlob).toHaveBeenCalledOnce();
  });

  it("does not upscale small images", async () => {
    bitmap.width = 100;
    bitmap.height = 50;
    await prepareImage(new File(["png"], "photo.png", { type: "image/png" }));
    expect([canvas.width, canvas.height]).toEqual([100, 50]);
  });

  it.each(["context", "draw", "encoding", "digest"])(
    "closes the bitmap on %s failure",
    async (failure) => {
      if (failure === "context") canvas.getContext.mockReturnValue(null);
      if (failure === "draw")
        canvas.getContext()!.drawImage.mockImplementation(() => {
          throw new Error("draw failed");
        });
      if (failure === "encoding")
        canvas.toBlob.mockImplementation((callback: BlobCallback) =>
          callback(null),
        );
      if (failure === "digest")
        vi.mocked(crypto.subtle.digest).mockRejectedValue(
          new Error("digest failed"),
        );
      await expect(
        prepareImage(new File(["jpeg"], "photo.jpg", { type: "image/jpeg" })),
      ).rejects.toThrow();
      expect(bitmap.close).toHaveBeenCalledOnce();
    },
  );

  it.each([
    new File([], "empty.png", { type: "image/png" }),
    new File(["gif"], "photo.gif", { type: "image/gif" }),
    new File([new Uint8Array(20 * 1024 * 1024 + 1)], "large.png", {
      type: "image/png",
    }),
  ])("rejects invalid input before decoding ($name)", async (file) => {
    await expect(prepareImage(file)).rejects.toThrow(/nonempty JPEG/);
    expect(createImageBitmap).not.toHaveBeenCalled();
  });
});

describe("uploadPreparedImage", () => {
  it("uploads a raw retained blob with isolated credentials and valid scoped auth", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    // Unknown JSON fields can contain Unicode without changing the signed event.
    signer.mockImplementation(async (template) => ({
      ...finalizeEvent(template, secret),
      description: "Huis \u2013 caf\u00e9 \ud83c\udfe1",
    }));
    const before = vi.fn(async () => {
      expect(signer).toHaveBeenCalledOnce();
    });
    expect(
      await uploadPreparedImage(image, server, pubkey, signer, before),
    ).toBe(`https://cdn.example/${image.hash}.webp`);
    const [url, options] = request.mock.calls[0];
    expect(String(url)).toBe("https://blossom.example:8443/upload");
    expect(options).toMatchObject({
      method: "PUT",
      credentials: "omit",
      body: image.blob,
    });
    expect(options!.body).toBe(image.blob);
    const headers = new Headers(options!.headers);
    expect(headers.get("Content-Type")).toBe(image.blob.type);
    expect(headers.get("X-SHA-256")).toBe(image.hash);
    const encoded = headers.get("Authorization")!.slice(6);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    const auth = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    expect(auth.description).toBe("Huis \u2013 caf\u00e9 \ud83c\udfe1");
    expect(verifyEvent(auth)).toBe(true);
    expect(auth).toMatchObject({ kind: 24242, pubkey, created_at: 1767225600 });
    expect(auth.tags).toEqual([
      ["t", "upload"],
      ["x", image.hash],
      ["expiration", "1767225900"],
      ["server", "blossom.example:8443"],
    ]);
    expect(before).toHaveBeenCalledOnce();
    expect(options!.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    "http://example.com",
    "https://user@example.com",
    "https://user:pass@example.com",
    "https://example.com/#fragment",
  ])("rejects unsafe server %s", async (host) => {
    await expect(
      uploadPreparedImage(image, host, pubkey, signer),
    ).rejects.toThrow(/HTTPS/);
    expect(signer).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["uppercase", "short", "mismatch", "empty", "large", "mime"])(
    "rejects unsafe retained draft: %s",
    async (failure) => {
      if (failure === "uppercase") image.hash = image.hash.toUpperCase();
      if (failure === "short") image.hash = "abc";
      if (failure === "mismatch") image.hash = "0".repeat(64);
      if (failure === "empty")
        image.blob = new Blob([], { type: "image/webp" });
      if (failure === "large")
        image.blob = new Blob([new Uint8Array(20 * 1024 * 1024 + 1)], {
          type: "image/png",
        });
      if (failure === "mime")
        image.blob = new Blob(["gif"], { type: "image/gif" });
      await expect(
        uploadPreparedImage(image, server, pubkey, signer),
      ).rejects.toThrow();
      expect(signer).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    },
  );

  it.each(["image/jpeg", "image/png", "image/webp"])(
    "accepts valid retained %s blobs at the size boundary",
    async (type) => {
      const bytes = new Uint8Array(20 * 1024 * 1024);
      image = { blob: new Blob([bytes], { type }), hash: hashBytes(bytes) };
      await expect(
        uploadPreparedImage(image, server, pubkey, signer),
      ).resolves.toMatch(/^https:/);
    },
  );

  it.each([
    { sha256: "0".repeat(64) },
    { size: 1 },
    { size: "19" },
    { type: "image/jpeg" },
    { url: "http://cdn.example/image" },
    { url: "https://user:pass@cdn.example/image" },
    { url: "https://cdn.example/image#fragment" },
    { url: "/relative" },
    { url: null },
  ])("does not retry invalid descriptors: %j", async (overrides) => {
    request.mockResolvedValue(descriptor(overrides));
    await expect(
      uploadPreparedImage(image, server, pubkey, signer),
    ).rejects.toThrow(/invalid image descriptor/);
    expect(request).toHaveBeenCalledOnce();
  });

  it("does not retry malformed descriptor JSON", async () => {
    request.mockResolvedValue(new Response("not json"));
    await expect(
      uploadPreparedImage(image, server, pubkey, signer),
    ).rejects.toThrow(/invalid image descriptor/);
    expect(request).toHaveBeenCalledOnce();
  });

  it.each([
    [403, /listing\/version.*signer/],
    [409, /hash conflict/],
    [413, /supported JPEG/],
    [415, /supported JPEG/],
    [500, /provider access/],
  ] as const)(
    "reports actionable HTTP %s errors without retries",
    async (status, message) => {
      request.mockResolvedValue(
        new Response("ignored body", {
          status,
          headers: { "X-Reason": "specific rejection" },
        }),
      );
      await expect(
        uploadPreparedImage(image, server, pubkey, signer),
      ).rejects.toThrow(message);
      expect(request).toHaveBeenCalledOnce();
    },
  );

  it("uses X-Reason before body and bounds the response body fallback", async () => {
    request.mockResolvedValueOnce(
      new Response("ignored body", {
        status: 403,
        headers: { "X-Reason": "specific rejection" },
      }),
    );
    await expect(
      uploadPreparedImage(image, server, pubkey, signer),
    ).rejects.toThrow(/Server: specific rejection/);
    const cancel = vi.fn();
    request.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode("x".repeat(1024) + "SECRET_SUFFIX"),
            );
          },
          cancel,
        }),
        { status: 400 },
      ),
    );
    const failure = await uploadPreparedImage(
      image,
      server,
      pubkey,
      signer,
    ).catch((error: Error) => error);
    expect(String(failure)).toContain("Server: " + "x".repeat(1024));
    expect(String(failure)).not.toContain("SECRET_SUFFIX");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("refreshes rejected authorization only once and rechecks the grant", async () => {
    request.mockResolvedValue(new Response(null, { status: 401 }));
    const before = vi.fn(async () => {});
    await expect(
      uploadPreparedImage(image, server, pubkey, signer, before),
    ).rejects.toThrow(/401/);
    expect(request).toHaveBeenCalledTimes(2);
    expect(signer).toHaveBeenCalledTimes(2);
    expect(before).toHaveBeenCalledTimes(2);
  });

  it("can succeed after one 401 with newly signed auth", async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(
      uploadPreparedImage(image, server, pubkey, signer),
    ).resolves.toMatch(/^https:/);
    expect(signer).toHaveBeenCalledTimes(2);
  });

  it.each([429, 503, "network", "timeout"])(
    "bounds %s retries to three freshly signed and checked attempts with backoff",
    async (failure) => {
      vi.useFakeTimers();
      if (typeof failure === "number")
        request.mockImplementation(
          async () => new Response(null, { status: failure }),
        );
      else
        request.mockRejectedValue(
          failure === "network"
            ? new TypeError("network unavailable")
            : new DOMException("timeout", "TimeoutError"),
        );
      const times: number[] = [];
      const before = vi.fn(async () => {
        times.push(Date.now());
      });
      const upload = uploadPreparedImage(image, server, pubkey, signer, before);
      const rejected = expect(upload).rejects.toThrow();
      await vi.runAllTimersAsync();
      await rejected;
      expect(request).toHaveBeenCalledTimes(3);
      expect(signer).toHaveBeenCalledTimes(3);
      expect(before).toHaveBeenCalledTimes(3);
      expect(times.map((time) => time - times[0])).toEqual([0, 1000, 3000]);
      expect(
        signer.mock.calls.map(([template]) => template.created_at),
      ).toEqual(times.map((time) => Math.floor(time / 1000)));
    },
  );

  it.each(["5", "date"])(
    "respects bounded Retry-After %s",
    async (retryAfter) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
      request.mockResolvedValueOnce(
        new Response(null, {
          status: 429,
          headers: {
            "Retry-After":
              retryAfter === "date"
                ? new Date(Date.now() + 5000).toUTCString()
                : retryAfter,
          },
        }),
      );
      const before = vi.fn(async () => {});
      const upload = uploadPreparedImage(image, server, pubkey, signer, before);
      await vi.advanceTimersByTimeAsync(4999);
      expect(request).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      await expect(upload).resolves.toMatch(/^https:/);
      expect(before).toHaveBeenCalledTimes(2);
    },
  );

  it.each(["31", "date"])(
    "refuses Retry-After beyond 30 seconds (%s) instead of retrying early",
    async (retryAfter) => {
      request.mockResolvedValue(
        new Response(null, {
          status: 503,
          headers: {
            "Retry-After":
              retryAfter === "date"
                ? new Date(Date.now() + 60000).toUTCString()
                : retryAfter,
          },
        }),
      );
      await expect(
        uploadPreparedImage(image, server, pubkey, signer),
      ).rejects.toThrow(/retry later/);
      expect(request).toHaveBeenCalledOnce();
    },
  );

  it("stops a retry when the current relay grant check fails", async () => {
    request.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const before = vi
      .fn(async () => {})
      .mockRejectedValueOnce(new Error("grant revoked"));
    await expect(
      uploadPreparedImage(image, server, pubkey, signer, before),
    ).rejects.toThrow(/grant revoked/);
    expect(request).not.toHaveBeenCalled();
    before
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("version changed"));
    await expect(
      uploadPreparedImage(image, server, pubkey, signer, before),
    ).rejects.toThrow(/version changed/);
    expect(request).toHaveBeenCalledOnce();
  });

  it("never retries rejected or invalid signatures", async () => {
    signer.mockRejectedValueOnce(new Error("User rejected signing"));
    await expect(
      uploadPreparedImage(image, server, pubkey, signer),
    ).rejects.toThrow(/User rejected/);
    expect(signer).toHaveBeenCalledOnce();
    signer.mockImplementation(async (template) => ({
      ...finalizeEvent(template, secret),
      pubkey: "0".repeat(64),
    }));
    await expect(
      uploadPreparedImage(image, server, pubkey, signer),
    ).rejects.toThrow(/invalid signed event/);
    expect(request).not.toHaveBeenCalled();
  });
});
