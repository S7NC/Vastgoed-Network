import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import type { Browser, Page } from "@playwright/test";
import type { ViteDevServer } from "vite";
import { PUBLICATION_DETAILS_STRINGS } from "./publication-details";

it("exports English translation sources without duplicates", () => {
  expect(new Set(PUBLICATION_DETAILS_STRINGS).size).toBe(
    PUBLICATION_DETAILS_STRINGS.length,
  );
  expect(PUBLICATION_DETAILS_STRINGS).toContain(
    "Review conflicting availability values before changing them.",
  );
});

describe.runIf(process.env.PUBLICATION_BROWSER_TESTS === "1")(
  "publication details real DOM",
  () => {
    let server: ViteDevServer, browser: Browser, page: Page, origin: string;
    beforeAll(async () => {
      const { createServer } = await import("vite");
      const { chromium } = await import("@playwright/test");
      server = await createServer({
        configFile: false,
        appType: "custom",
        server: { host: "127.0.0.1", port: 0 },
        optimizeDeps: { noDiscovery: true },
      });
      server.middlewares.use((request, response, next) => {
        if (!request.url?.startsWith("/details-test")) return next();
        response.setHeader("Content-Type", "text/html");
        response.end(
          '<!doctype html><html><head><link rel="stylesheet" href="/assets/css/publication-details.css"></head><body><form><div class="form-grid"><label>Status<select name="status"><option>active</option><option>sold</option><option>rented</option><option>withdrawn</option></select></label><label>Transaction<select name="transaction"><option>sale</option></select></label><label>Type<select name="propertyType"><option>house</option></select></label></div></form></body></html>',
        );
      });
      await server.listen();
      const address = server.httpServer!.address();
      if (!address || typeof address === "string")
        throw Error("Missing test port");
      origin = `http://127.0.0.1:${address.port}`;
      browser = await chromium.launch({ headless: true });
    }, 30000);
    beforeEach(async () => {
      page = await browser.newPage();
      await page.goto(`${origin}/details-test`);
    });
    afterEach(async () => {
      await page?.close();
    });
    afterAll(async () => {
      await browser?.close();
      await server?.close();
    });

    async function mount(tags: string[][] | null = null) {
      await page.evaluate(async (tags) => {
        const { mountPublicationControls } = await new Function(
          "return import('/src/publication-profile.ts')",
        )();
        const { mountPublicationDetails } = await new Function(
          "return import('/src/publication-details.ts')",
        )();
        let form = document.querySelector("form")!;
        const original = tags ? { tags, content: "Untouched" } : null;
        mountPublicationControls(form, original);
        // Isolate this module from profile listeners. The app/profile integration
        // must skip labels owned by [data-publication-details].
        const hydrated = [...new FormData(form)];
        const isolated = form.cloneNode(true) as HTMLFormElement;
        form.replaceWith(isolated);
        form = isolated;
        for (const [name, value] of hydrated)
          (form.elements.namedItem(name) as HTMLInputElement).value =
            String(value);
        Reflect.set(window, "beforeDetails", [...new FormData(form)]);
        Reflect.set(window, "details", mountPublicationDetails(form, original));
        // Reproduce an ancestor controller refreshing on native input before change.
        form.addEventListener("input", () =>
          Reflect.get(window, "details").refresh(),
        );
      }, tags);
    }
    const values = () =>
      page.locator("form").evaluate((form) => {
        const data = new FormData(form as HTMLFormElement);
        return [
          data.get("status"),
          data.get("availability"),
          data.get("publicationLanguage"),
        ];
      });

    it("preserves a new blank optional availability and syncs each explicit native choice", async () => {
      await mount();
      expect(await values()).toEqual(["active", "", "en"]);
      expect(
        await page.locator("[data-publication-availability]").inputValue(),
      ).toBe("available");
      for (const [choice, status] of [
        ["under-offer", "active"],
        ["reserved", "active"],
        ["sold", "sold"],
        ["let", "rented"],
        ["withdrawn", "withdrawn"],
        ["available", "active"],
      ]) {
        await page
          .locator("[data-publication-availability]")
          .selectOption(choice);
        expect((await values()).slice(0, 2)).toEqual([status, choice]);
      }
      expect(
        await page.evaluate(() => {
          const form = document.querySelector("form")!;
          return {
            api: Object.keys(Reflect.get(window, "details")),
            hidden: ["status", "availability", "publicationLanguage"].every(
              (name) => {
                const controls = form.querySelectorAll<HTMLInputElement>(
                  `[name="${name}"]`,
                );
                return (
                  controls.length === 1 &&
                  controls[0].hidden &&
                  !controls[0].disabled &&
                  !!controls[0].closest("[data-publication-details]")
                );
              },
            ),
            unnamed: [
              ...form.querySelectorAll<HTMLSelectElement>(
                "[data-publication-availability], [data-publication-language], [data-custom-publication-language]",
              ),
            ].every((control) => !control.name),
            owned: !!form.querySelector(
              '.publication-availability [data-publication-field="availability"]',
            ),
          };
        }),
      ).toEqual({ api: ["refresh"], hidden: true, unnamed: true, owned: true });
    });

    it.each([
      ["sold", "available"],
      ["future-status", "future-availability"],
    ])(
      "preserves conflicting or future imports %s/%s through refresh and unrelated edits",
      async (status, availability) => {
        await mount([
          ["vastgoed-schema", "0.2.0-draft"],
          ["status", status],
          ["vastgoed", "availability", availability],
          ["vastgoed-language", "es-AR"],
        ]);
        expect(
          await page
            .locator("[data-publication-availability-review]")
            .textContent(),
        ).toBe("Review conflicting availability values before changing them.");
        expect(
          await page
            .locator("[data-publication-availability-review]")
            .isVisible(),
        ).toBe(true);
        expect(
          await page.evaluate(() => {
            const form = document.querySelector("form")!;
            form.dispatchEvent(new Event("change", { bubbles: true }));
            Reflect.get(window, "details").refresh();
            return (
              JSON.stringify([...new FormData(form)].sort()) ===
              JSON.stringify(Reflect.get(window, "beforeDetails").sort())
            );
          }),
        ).toBe(true);
        expect(await values()).toEqual([status, availability, "es-AR"]);
        await page
          .locator("[data-publication-availability]")
          .selectOption("let");
        expect(await values()).toEqual(["rented", "let", "es-AR"]);
      },
    );

    it("reflects canonical hydration without forcing status and availability to agree", async () => {
      await mount();
      await page.evaluate(() => {
        const form = document.querySelector("form")!;
        (form.elements.namedItem("status") as HTMLSelectElement).value = "sold";
        (form.elements.namedItem("availability") as HTMLSelectElement).value =
          "reserved";
        (
          form.elements.namedItem("publicationLanguage") as HTMLInputElement
        ).value = "de-AT";
        form.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(await values()).toEqual(["sold", "reserved", "de-AT"]);
      expect(
        await page.locator("[data-publication-availability]").inputValue(),
      ).toBe("");
      expect(
        await page.locator("[data-custom-publication-language]").inputValue(),
      ).toBe("de-AT");
    });

    it("uses native catalog labels, commits input before change, and retains exact custom language text", async () => {
      await mount();
      expect(
        await page
          .locator('[data-publication-language] option[value="nl"]')
          .textContent(),
      ).toBe("Nederlands");
      expect(
        await page
          .locator('[data-publication-language] option[value="es"]')
          .textContent(),
      ).toBe("Español");
      expect(
        await page.locator("[data-publication-language] option").count(),
      ).toBe(58);
      await page.locator("[data-publication-language]").selectOption("nl");
      expect((await values())[2]).toBe("nl");
      await page
        .locator("[data-publication-language]")
        .selectOption("__custom__");
      expect(
        await page.locator("[data-custom-publication-language]").isVisible(),
      ).toBe(true);
      for (const value of ["es-AR", "de-AT", "x-future", " invalid_text "]) {
        await page.locator("[data-custom-publication-language]").fill(value);
        expect((await values())[2]).toBe(value);
      }
      await page.evaluate(async () => {
        const { setLanguage } = await new Function(
          "return import('/src/i18n.ts')",
        )();
        setLanguage("nl");
        Reflect.get(window, "details").refresh();
      });
      expect((await values())[2]).toBe(" invalid_text ");
      await page.locator("[data-publication-language]").selectOption("en");
      expect((await values())[2]).toBe("en");
    });

    it("leaves legacy forms without language or availability controls unchanged", async () => {
      await mount([
        ["vastgoed_schema", "0.1"],
        ["status", "sold"],
      ]);
      expect(await page.locator("[data-publication-details]").count()).toBe(0);
      expect(await page.locator('[name="status"]').isVisible()).toBe(true);
      expect(await values()).toEqual(["sold", null, null]);
    });

    it.each([390, 1280])("fits a compact grid at %ipx", async (width) => {
      await page.setViewportSize({ width, height: 900 });
      await mount();
      expect(
        await page.locator(".publication-details").evaluate((root) => ({
          columns: getComputedStyle(root).gridTemplateColumns.split(" ").length,
          overflow: document.documentElement.scrollWidth > innerWidth,
        })),
      ).toEqual({ columns: width === 390 ? 1 : 2, overflow: false });
    });
  },
);
