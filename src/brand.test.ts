import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { brandMarkup } from "./brand";

describe("supplied Vastgoed.net artwork", () => {
  it("preserves the uploaded drawing, dimensions and original close-cropped viewBox", () => {
    const svg = readFileSync(
      new URL("../assets/images/Vastgoed.net.svg", import.meta.url),
      "utf8",
    );
    expect(svg).toContain('viewBox="65 223 2058 362"');
    expect(svg).toContain('width="2058" height="362"');
    expect(svg).toContain('fill="#000"');
    expect([...svg.matchAll(/<path\b/g)]).toHaveLength(9);
    expect(svg).toContain('<circle cx="1584" cy="463" r="28"/>');
    expect(svg).not.toMatch(/<(?!\/?(?:svg|title|g|path|circle)\b)/i);
    expect(svg).not.toMatch(
      /@font-face|font-family|@import|\b(?:href|src|on\w+)\s*=|url\s*\(/i,
    );
    expect(svg.replace('xmlns="http://www.w3.org/2000/svg"', "")).not.toMatch(
      /https?:\/\/|\/\//i,
    );
    const original = Buffer.from(svg);
    const blob = createHash("sha1")
      .update(`blob ${original.length}\0`)
      .update(original)
      .digest("hex");
    expect(blob).toBe("1764f062ecd36b89569c940a34764cf2fe06156a");
  });
});

describe("brandMarkup", () => {
  it("reuses one intrinsic-size local image for both CSS ink variants", () => {
    const markup = brandMarkup();
    const images = markup.match(/<img\b[^>]*>/g) ?? [];
    expect(images).toHaveLength(2);
    for (const ink of ["dark", "light"]) {
      const image = images.find((tag) => tag.includes(`brand-ink-${ink}`));
      expect(image).toContain("brand-wordmark");
      expect(image).toContain('src="/assets/images/Vastgoed.net.svg"');
      expect(image).toContain('width="2058"');
      expect(image).toContain('height="362"');
      expect(image).toContain('alt=""');
    }
    expect(markup).not.toMatch(
      /<span\b|brand-symbol|brand-name|brand-suffix|mask|<a\b/,
    );
  });

  it("supports a deployment root without changing artwork or intrinsic dimensions", () => {
    const markup = brandMarkup({ rootPath: "/network/" });
    expect(
      markup.match(/src="\/network\/assets\/images\/Vastgoed\.net\.svg"/g),
    ).toHaveLength(2);
    expect(markup.match(/width="2058"/g)).toHaveLength(2);
    expect(markup.match(/height="362"/g)).toHaveLength(2);
  });
});
