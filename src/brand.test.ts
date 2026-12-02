import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { brandMarkup } from "./brand";

describe("supplied copperplate artwork", () => {
  it("keeps dark and light ink geometry identical", () => {
    const geometry = (ink: string) => {
      const svg = readFileSync(
        new URL(
          `../assets/images/copperplate/vastgoed-net-${ink}-ink.svg`,
          import.meta.url,
        ),
        "utf8",
      );
      return [...svg.matchAll(/\sd="([^"]+)"/g)].map((match) => match[1]);
    };
    expect(geometry("dark")).toEqual(geometry("light"));
  });
  for (const [ink, hash] of [
    ["dark", "2f09082a4ab96f726f6ae9a812f7db21fd1b0a65"],
    ["light", "efc073de25cb5f2f53514cc96260ee4606d12534"],
  ]) {
    it(`preserves the complete ${ink} drawing and original viewBox`, () => {
      const svg = readFileSync(
        new URL(
          `../assets/images/copperplate/vastgoed-net-${ink}-ink.svg`,
          import.meta.url,
        ),
        "utf8",
      );
      expect(svg).toMatch(/\bviewBox="33 17 1580 544"/);
      expect(svg).toMatch(/<path\b[^>]*\bd="[^"]+"/);
      expect(svg).not.toMatch(/<(?:text|image|script|foreignObject)\b/i);
      expect(svg).not.toMatch(
        /@font-face|font-family|@import|\b(?:href|src)\s*=|url\s*\(/i,
      );
      expect(svg.replace('xmlns="http://www.w3.org/2000/svg"', "")).not.toMatch(
        /https?:\/\/|\/\//i,
      );
      // apply_patch may append one final LF; neither form changes the drawing.
      const original = Buffer.from(svg.replace(/\n$/, ""));
      const blob = createHash("sha1")
        .update(`blob ${original.length}\0`)
        .update(original)
        .digest("hex");
      expect(blob).toBe(hash);
    });
  }
});

describe("brandMarkup", () => {
  it("renders both intrinsic-size local image variants without a font or mask wordmark", () => {
    const markup = brandMarkup();
    const images = markup.match(/<img\b[^>]*>/g) ?? [];
    expect(images).toHaveLength(2);
    for (const ink of ["dark", "light"]) {
      const image = images.find((tag) => tag.includes(`brand-ink-${ink}`));
      expect(image).toContain("brand-wordmark");
      expect(image).toContain(
        `src="/assets/images/copperplate/vastgoed-net-${ink}-ink.svg"`,
      );
      expect(image).toContain('width="1580"');
      expect(image).toContain('height="544"');
      expect(image).toContain('alt=""');
    }
    expect(markup).not.toMatch(
      /<span\b|brand-symbol|brand-name|brand-suffix|mask|<a\b/,
    );
  });

  it("supports a deployment root without changing artwork or intrinsic dimensions", () => {
    const markup = brandMarkup({ rootPath: "/network/" });
    for (const ink of ["dark", "light"]) {
      expect(markup).toContain(
        `src="/network/assets/images/copperplate/vastgoed-net-${ink}-ink.svg"`,
      );
    }
    expect(markup.match(/width="1580"/g)).toHaveLength(2);
    expect(markup.match(/height="544"/g)).toHaveLength(2);
  });
});
