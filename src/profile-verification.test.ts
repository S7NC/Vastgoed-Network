import { afterEach, describe, expect, it, vi } from "vitest";
import { profileChecks, verifyNip05 } from "./profile-verification";

const pubkey = "ab".repeat(32);
const profile = {
  name: "owner",
  display_name: "Property Owner",
  about: "About the publisher",
  website: "https://example.com/",
  picture: "https://example.com/avatar.jpg",
};

afterEach(() => vi.unstubAllGlobals());

describe("profile completeness", () => {
  // Predicate variants live here; browser tests cover rendered states at both widths.
  it("keeps information and picture independent", () => {
    expect(profileChecks(profile)).toEqual({
      information: true,
      picture: true,
    });
    expect(profileChecks({})).toEqual({ information: false, picture: false });
    expect(profileChecks({ picture: profile.picture })).toEqual({
      information: false,
      picture: true,
    });
    expect(profileChecks({ ...profile, picture: "" })).toEqual({
      information: true,
      picture: false,
    });
  });

  it.each(["name", "display_name", "about", "website"])(
    "requires %s for complete information",
    (key) => {
      expect(profileChecks({ ...profile, [key]: "  " }).information).toBe(
        false,
      );
      expect(profileChecks({ ...profile, [key]: {} }).information).toBe(false);
    },
  );

  it.each([undefined, ""])(
    "accepts legacy displayName with display_name %s",
    (display_name) => {
      expect(
        profileChecks({
          ...profile,
          display_name,
          displayName: "Owner",
        }).information,
      ).toBe(true);
    },
  );

  it.each([
    "",
    "http://example.com/",
    "javascript:alert(1)",
    "https://user:password@example.com/",
    "not a URL",
  ])("rejects unsafe URLs: %s", (url) => {
    expect(profileChecks({ ...profile, website: url, picture: url })).toEqual({
      information: false,
      picture: false,
    });
    expect(profileChecks({ ...profile, website: url })).toEqual({
      information: false,
      picture: true,
    });
    expect(profileChecks({ ...profile, picture: url })).toEqual({
      information: true,
      picture: false,
    });
  });
});

describe("NIP-05 verification", () => {
  // Failure variants stay at this boundary; browsers exercise network failure UI.
  it("requires a domain mapping to the exact account key", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(
          JSON.stringify({ names: { owner: pubkey.toUpperCase() } }),
        ),
      );
    vi.stubGlobal("fetch", fetch);
    expect(await verifyNip05(" Owner@Example.COM ", pubkey)).toBe(true);
    expect(fetch).toHaveBeenCalledWith(
      "https://example.com/.well-known/nostr.json?name=owner",
      {
        signal: expect.any(AbortSignal),
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
      },
    );
    expect(await verifyNip05("other@example.com", pubkey)).toBe(false);
    expect(await verifyNip05("owner@example.com", "cd".repeat(32))).toBe(false);
  });

  it.each([
    null,
    {},
    "owner",
    "owner@",
    "owner@localhost",
    "owner@127.0.0.1",
    "owner@example.com/path",
    "owner@example.com:443",
    "owner@user@example.com",
  ])(
    "rejects malformed identifiers without a lookup: %s",
    async (identifier) => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      expect(await verifyNip05(identifier, pubkey)).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    null,
    [],
    {},
    { names: [] },
    { names: { owner: true } },
    { names: { owner: { pubkey } } },
  ])("rejects malformed responses: %j", async (body) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify(body))),
    );
    expect(await verifyNip05("owner@example.com", pubkey)).toBe(false);
  });

  it("fails closed on HTTP, JSON, network and timeout errors", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(new Response("Forbidden", { status: 403 }))
      .mockResolvedValueOnce(new Response("Not found", { status: 404 }))
      .mockResolvedValueOnce(new Response("not JSON"))
      .mockRejectedValueOnce(new Error("Offline"))
      .mockRejectedValueOnce(new DOMException("Timed out", "TimeoutError"));
    vi.stubGlobal("fetch", fetch);
    for (let i = 0; i < 5; i++)
      expect(await verifyNip05("owner@example.com", pubkey)).toBe(false);
  });
});
