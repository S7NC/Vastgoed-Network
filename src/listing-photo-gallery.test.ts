import { describe, expect, it } from "vitest";
import { finalizeEvent, generateSecretKey, verifyEvent } from "nostr-tools";
import { type ListingInput } from "./model";
import {
  buildPublicationTags,
  publicationFormValues,
} from "./publication-profile";

const first = "https://photos.example/first.jpg";
const second = "https://photos.example/second.jpg";
const added = "https://photos.example/new.jpg";
function fixture(images: string[][]) {
  return finalizeEvent(
    {
      kind: 30402,
      created_at: 42,
      content: "An example listing.",
      tags: [
        ["d", "photos"],
        ["title", "Example"],
        ["status", "active"],
        ["vastgoed-schema", "0.2.0-draft"],
        ["vastgoed-language", "en"],
        ["vastgoed", "country", "NL"],
        ["vastgoed", "jurisdiction", "NL"],
        ["vastgoed", "category", "residential"],
        ["vastgoed", "transaction", "sale"],
        ["vastgoed", "has_building", "true"],
        ...images,
      ],
    },
    generateSecretKey(),
  );
}
function edit(original: ReturnType<typeof fixture>, images: string[]) {
  return buildPublicationTags(
    {
      ...publicationFormValues(original),
      images,
    } as unknown as ListingInput,
    "photos",
    42,
    original,
  ).filter((tag) => tag[0] === "image");
}

describe("photo edits preserve original image tag metadata", () => {
  it("removes one photo without losing the remaining dimensions or unknown extras", () => {
    const retained = ["image", second, "1200x800", "", "future-field"];
    const original = fixture([["image", first, "640x480"], retained]);
    const before = JSON.stringify(original);
    expect(edit(original, [second])).toEqual([retained]);
    expect(JSON.stringify(original)).toBe(before);
    expect(verifyEvent(original)).toBe(true);
  });

  it("adds only the supplied URL and keeps matching original tags verbatim", () => {
    const retained = [
      "image",
      "https://PHOTOS.example:443/first.jpg",
      "900x600",
      "extra",
    ];
    const original = fixture([retained]);
    expect(edit(original, [first, added])).toEqual([
      retained,
      ["image", added],
    ]);
  });

  it("retains all original repeated URL shapes deterministically", () => {
    const shapes = [
      ["image", first, "640x480"],
      ["image", first, "1200x800", "extra"],
    ];
    const original = fixture([...shapes, ["image", second]]);
    expect(edit(original, [first])).toEqual(shapes);
    expect(edit(original, [first, first])).toEqual(shapes);
    expect(edit(original, [first, first, first])).toEqual([
      ...shapes,
      ["image", first],
    ]);
  });

  it("does not invent a URL when all photos are removed", () => {
    expect(edit(fixture([["image", first, "640x480"]]), [])).toEqual([]);
  });

  it("rejects unsafe newly supplied URLs", () => {
    const original = fixture([["image", first]]);
    for (const url of [
      "javascript:alert(1)",
      "http://photos.example/a.jpg",
      "https://user:pass@photos.example/a.jpg",
    ])
      expect(() => edit(original, [url])).toThrow(
        "Images require safe HTTPS URLs",
      );
  });
});
