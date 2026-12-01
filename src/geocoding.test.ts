import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("property address lookup", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.unstubAllGlobals());

  it("looks up only on request, restricts country and reuses cached results", async () => {
    const fetcher = vi
      .fn()
      .mockResolvedValue({
        ok: true,
        json: async () => [
          {
            lat: "52.09",
            lon: "5.12",
            display_name: "Utrecht, Netherlands",
            address: { country_code: "nl" },
          },
        ],
      });
    vi.stubGlobal("fetch", fetcher);
    const { findLocations } = await import("./geocoding");
    expect(fetcher).not.toHaveBeenCalled();
    const matches = await findLocations(" Utrecht ", "NL");
    expect(matches).toEqual([
      {
        latitude: 52.09,
        longitude: 5.12,
        label: "Utrecht, Netherlands",
        country: "NL",
      },
    ]);
    const url = fetcher.mock.calls[0][0] as URL;
    expect(url.origin).toBe("https://nominatim.openstreetmap.org");
    expect(url.searchParams.get("q")).toBe("Utrecht");
    expect(url.searchParams.get("countrycodes")).toBe("nl");
    expect(await findLocations("utrecht", "nl")).toEqual(matches);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(findLocations("Amsterdam")).rejects.toThrow("wait a moment");
  });

  it("rejects invalid coordinates and unsafe country codes", async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => [
        { lat: "91", lon: "5", display_name: "Out of range" },
        { lat: null, lon: "5", display_name: "Missing" },
        { lat: "NaN", lon: "5", display_name: "Not a number" },
        {
          lat: "0",
          lon: "0",
          display_name: "Zero is valid",
          address: { country_code: "unexpected" },
        },
      ],
    });
    vi.stubGlobal("fetch", fetcher);
    const { findLocations } = await import("./geocoding");
    expect(await findLocations("Somewhere", "nl,be")).toEqual([
      { latitude: 0, longitude: 0, label: "Zero is valid", country: "" },
    ]);
    expect(
      (fetcher.mock.calls[0][0] as URL).searchParams.has("countrycodes"),
    ).toBe(false);
  });

  it("handles unavailable services and empty addresses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false }));
    const { findLocations } = await import("./geocoding");
    await expect(findLocations("  ")).rejects.toThrow("address or city");
    await expect(findLocations("Utrecht")).rejects.toThrow(
      "enter coordinates manually",
    );
  });
});
