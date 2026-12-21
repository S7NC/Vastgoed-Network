import { afterEach, describe, expect, it, vi } from "vitest";
import { homeHeroMarkup, renderHomeCount } from "./home";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup() {
  let now = 0;
  let nextFrame = 0;
  const frames = new Map<number, FrameRequestCallback>();
  const motion = { matches: false };
  const matchMedia = vi.fn(() => motion);
  const raf = vi.fn((callback: FrameRequestCallback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  const cancelFrame = vi.fn((id: number) => frames.delete(id));
  const root = {
    textContent: "0",
    dataset: {} as Record<string, string>,
    isConnected: true,
    setAttribute: vi.fn(),
    animate: vi.fn(() => ({ cancel: vi.fn() })),
  };
  vi.stubGlobal("window", { matchMedia });
  vi.stubGlobal("performance", { now: vi.fn(() => now) });
  vi.stubGlobal("requestAnimationFrame", raf);
  vi.stubGlobal("cancelAnimationFrame", cancelFrame);

  return {
    root,
    motion,
    frames,
    raf,
    cancelFrame,
    matchMedia,
    render(total: number, locale = "en-US") {
      renderHomeCount(root as unknown as HTMLElement, total, locale);
    },
    frame(at: number) {
      now = at;
      const callbacks = [...frames.values()];
      frames.clear();
      for (const callback of callbacks) callback(now);
    },
  };
}

describe("renderHomeCount", () => {
  it("interpolates progressively and finishes at the exact grouped total", () => {
    const { root, render, frame, frames } = setup();
    render(1024);
    expect(root.setAttribute).toHaveBeenLastCalledWith("aria-label", "1,024");
    expect(root.textContent).toBe("0");
    expect(root.dataset.countAnimating).toBe("true");
    expect(root.animate).toHaveBeenCalledOnce();

    frame(212.5);
    expect(root.textContent).toBe("592");
    frame(425);
    expect(root.textContent).toBe("896");
    frame(900);
    expect(root.textContent).toBe("1,024");
    expect(frames.size).toBe(0);
    expect(root.dataset.countAnimating).toBeUndefined();
    expect(root.animate.mock.results[0].value.cancel).toHaveBeenCalledOnce();
  });

  it.each([
    [1500, "1,400", "1,500"],
    [100, "175", "100"],
  ])("retargets from the displayed value to %i", (total, midpoint, final) => {
    const { root, render, frame, frames, cancelFrame } = setup();
    render(800);
    frame(425);
    expect(root.textContent).toBe("700");
    const pending = [...frames.keys()][0];
    const pulse = root.animate.mock.results[0].value;

    render(total);
    expect(cancelFrame).toHaveBeenLastCalledWith(pending);
    expect(pulse.cancel).toHaveBeenCalledOnce();
    expect(frames.size).toBe(1);
    frame(425);
    expect(root.textContent).toBe("700");
    frame(850);
    expect(root.textContent).toBe(midpoint);
    frame(1275);
    expect(root.textContent).toBe(final);
    expect(frames.size).toBe(0);
  });

  it("does not restart an unchanged total during or after animation", () => {
    const { root, render, frame, frames, raf, cancelFrame } = setup();
    render(1000);
    frame(425);
    const pending = [...frames.keys()];
    const scheduled = raf.mock.calls.length;
    const cancelled = cancelFrame.mock.calls.length;

    render(1000);
    expect(root.textContent).toBe("875");
    expect([...frames.keys()]).toEqual(pending);
    expect(raf).toHaveBeenCalledTimes(scheduled);
    expect(cancelFrame).toHaveBeenCalledTimes(cancelled);
    expect(root.animate).toHaveBeenCalledOnce();

    frame(850);
    expect(root.textContent).toBe("1,000");
    render(1000);
    expect(frames.size).toBe(0);
    expect(raf).toHaveBeenCalledTimes(scheduled);
    expect(root.animate).toHaveBeenCalledOnce();
  });

  it("uses a changed locale immediately and on subsequent in-flight frames", () => {
    const { root, render, frame, frames, raf } = setup();
    render(10000);
    frame(425);
    expect(root.textContent).toBe("8,750");
    const pending = [...frames.keys()];
    const scheduled = raf.mock.calls.length;

    render(10000, "de-DE");
    expect(root.textContent).toBe("8.750");
    expect(root.setAttribute).toHaveBeenLastCalledWith("aria-label", "10.000");
    expect([...frames.keys()]).toEqual(pending);
    expect(raf).toHaveBeenCalledTimes(scheduled);
    expect(root.animate).toHaveBeenCalledOnce();
    frame(637.5);
    expect(root.textContent).toBe("9.844");
    frame(850);
    expect(root.textContent).toBe("10.000");
  });

  it("renders immediately without RAF or a pulse under reduced motion", () => {
    const { root, render, motion, frames, raf, matchMedia } = setup();
    motion.matches = true;
    render(12345, "de-DE");
    expect(matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
    expect(root.textContent).toBe("12.345");
    expect(root.setAttribute).toHaveBeenLastCalledWith("aria-label", "12.345");
    expect(root.dataset.countAnimating).toBeUndefined();
    expect(raf).not.toHaveBeenCalled();
    expect(root.animate).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);
  });

  it("snaps to the target when reduced motion is enabled midanimation", () => {
    const { root, render, frame, motion, frames, raf } = setup();
    render(1000);
    frame(425);
    expect(root.textContent).toBe("875");
    const scheduled = raf.mock.calls.length;

    motion.matches = true;
    frame(426);
    expect(root.textContent).toBe("1,000");
    expect(root.dataset.countAnimating).toBeUndefined();
    expect(root.animate.mock.results[0].value.cancel).toHaveBeenCalledOnce();
    expect(raf).toHaveBeenCalledTimes(scheduled);
    expect(frames.size).toBe(0);
  });

  it("stops updating and cancels the pulse when the root is detached", () => {
    const { root, render, frame, frames, raf } = setup();
    render(1000);
    frame(425);
    const displayed = root.textContent;
    const scheduled = raf.mock.calls.length;

    root.isConnected = false;
    frame(850);
    expect(root.textContent).toBe(displayed);
    expect(root.dataset.countAnimating).toBeUndefined();
    expect(root.animate.mock.results[0].value.cancel).toHaveBeenCalledOnce();
    expect(raf).toHaveBeenCalledTimes(scheduled);
    expect(frames.size).toBe(0);
  });
});

describe("homeHeroMarkup", () => {
  it.each([
    [0, "home-residence.jpg", 933],
    [0.5, "home-neighborhood.jpg", 786],
    [0.999, "home-exterior.jpg", 933],
  ])(
    "selects one local hero image on load for random value %s",
    (random, file, height) => {
      const select = vi.spyOn(Math, "random").mockReturnValue(Number(random));
      const markup = homeHeroMarkup();
      expect(select).toHaveBeenCalledOnce();
      expect(markup.match(/<img\b/g)).toHaveLength(1);
      expect(markup).toContain(`src="/assets/images/${file}"`);
      expect(markup).toContain(`width="1400" height="${height}"`);
      expect(markup).not.toContain("Your next chapter starts here.");
      expect(markup).not.toContain('class="eyebrow"');
    },
  );

  it("combines one inventory count and italic suffix in a described heading", () => {
    const markup = homeHeroMarkup();
    const headings = markup.match(/<h1\b[^>]*>[\s\S]*?<\/h1>/gi) ?? [];
    expect(headings).toHaveLength(1);
    const heading = headings[0]!;
    expect(heading).toMatch(/\bid="home-title"/);
    expect(heading).toMatch(/\baria-describedby="home-inventory-note"/);
    expect(markup.match(/\bdata-loaded-count\b/g)).toHaveLength(1);
    expect(heading).toMatch(/\bdata-loaded-count\b/);
    expect(heading).toMatch(/<em\b[^>]*>without borders<\/em>/);
    expect(
      heading
        .replace(/<[^>]*>/g, "")
        .replace(/\s+/g, " ")
        .trim(),
    ).toBe("0 properties, without borders");
    expect(markup).toMatch(
      /<p\b[^>]*\bid="home-inventory-note"[^>]*>Active listings loaded from the network\.<\/p>/,
    );
  });

  it("omits the spotlight while allowing a decorative local image", () => {
    const markup = homeHeroMarkup();
    expect(markup).not.toMatch(/spotlight/i);
    const images = markup.match(/<img\b[^>]*>/gi) ?? [];
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      expect(image).toMatch(/\bsrc="\/assets\/images\/[^"\s]+"/);
      expect(image).toMatch(/\balt=""/);
    }
  });
});
