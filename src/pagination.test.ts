import { describe, expect, it } from "vitest";
import { readResultsPage } from "./pagination";

describe("readResultsPage", () => {
  it("defaults to page one when p is absent", () => {
    expect(readResultsPage(new URLSearchParams())).toBe(1);
  });

  it.each([
    "invalid",
    "-2",
    "0",
    "1.5",
    "02",
    "9007199254740992",
    "",
    " 2 ",
    "+2",
    "2e1",
    "Infinity",
  ])("defaults to page one for invalid p=%j", (value) => {
    expect(readResultsPage(new URLSearchParams({ p: value }))).toBe(1);
  });

  it.each(["1", "2", "3", "999999", "9007199254740991"])(
    "preserves valid p=%s without clamping to loaded results",
    (value) => {
      expect(readResultsPage(new URLSearchParams({ p: value }))).toBe(
        Number(value),
      );
    },
  );

  it("does not rewrite page or unrelated parameters", () => {
    const query = new URLSearchParams("p=02&kind=30402&sort=oldest");
    const before = query.toString();
    readResultsPage(query);
    expect(query.toString()).toBe(before);
  });
});
