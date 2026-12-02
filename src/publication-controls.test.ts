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

// Match the existing opt-in real-DOM test pattern without adding a DOM emulator.
describe.runIf(process.env.PUBLICATION_BROWSER_TESTS === "1")(
  "publication context mount",
  () => {
    let server: ViteDevServer;
    let browser: Browser;
    let page: Page;
    let origin: string;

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
        if (!request.url?.startsWith("/publication-test")) return next();
        response.setHeader("Content-Type", "text/html");
        response.end(
          '<!doctype html><html><head><link rel="stylesheet" href="/assets/css/publication-profile.css"></head><body class="dashboard-client"><form id="listing-form"><div class="form-grid"><label>Transaction<select name="transaction"><option value="sale">Sale</option></select></label><label>Type<select name="propertyType"><option value="house">House</option></select></label><label>Currency<input name="currency" required></label><label>Recurrence<select name="frequency"><option value="month">Monthly</option></select></label></div></form></body></html>',
        );
      });
      await server.listen();
      const address = server.httpServer!.address();
      if (!address || typeof address === "string")
        throw new Error("Missing test port");
      origin = `http://127.0.0.1:${address.port}`;
      browser = await chromium.launch({ headless: true });
    }, 30000);
    beforeEach(async () => {
      page = await browser.newPage();
      await page.goto(`${origin}/publication-test`);
    });
    afterEach(async () => {
      await page?.close();
    });
    afterAll(async () => {
      await browser?.close();
      await server?.close();
    });

    it("returns the exact API, keeps canonical fields enabled, and safely validates unanswered choices", async () => {
      const result = await page.evaluate(async () => {
        const { mountPublicationControls, PUBLICATION_FIELDS } =
          await new Function("return import('/src/publication-profile.ts')")();
        const form = document.querySelector("form")!;
        const api = mountPublicationControls(form, null);
        Reflect.set(window, "publicationControls", api);
        const valid = api.validateContext();
        return {
          api: Object.keys(api).sort(),
          context: api.context.matches(
            "section.publication-context[data-publication-context]",
          ),
          valid,
          focused: (document.activeElement as HTMLElement).dataset
            .contextTransaction,
          values: ["category", "transaction", "propertyType"].map((name) =>
            new FormData(form).get(name),
          ),
          unique: PUBLICATION_FIELDS.every((field: { key: string }) => {
            const name =
              field.key === "subtype"
                ? "propertyType"
                : field.key === "living_area"
                  ? "area"
                  : field.key;
            return form.querySelectorAll(`[name="${name}"]`).length === 1;
          }),
          disabledCanonical: form.querySelectorAll("[name]:disabled").length,
          pickerDisabled: form.querySelector<HTMLSelectElement>(
            "[data-subtype-picker]",
          )!.disabled,
          pickerOptions: [
            ...form.querySelector<HTMLSelectElement>("[data-subtype-picker]")!
              .options,
          ].map((option) => option.value),
          groups: form.querySelectorAll(".publication-fact-group:not([hidden])")
            .length,
        };
      });
      expect(result).toEqual({
        api: ["context", "refresh", "validateContext"],
        context: true,
        valid: false,
        focused: "sale",
        values: ["", "", ""],
        unique: true,
        disabledCanonical: 0,
        pickerDisabled: true,
        pickerOptions: [""],
        groups: 0,
      });
      expect(
        await page.locator("[data-context-error]").getAttribute("role"),
      ).toBe("alert");
      expect(await page.locator("[data-context-category] svg").count()).toBe(4);
      expect(
        await page.locator("#publication-context-next").getAttribute("type"),
      ).toBe("button");
      expect(
        await page.evaluate(() => {
          const api = Reflect.get(window, "publicationControls");
          (
            document.querySelector(
              '[data-context-transaction="rent"]',
            ) as HTMLElement
          ).click();
          api.validateContext();
          const categoryFocused =
            (document.activeElement as HTMLElement).dataset.contextCategory ===
            "land";
          (
            document.querySelector(
              '[data-context-category="land"]',
            ) as HTMLElement
          ).click();
          const picker = document.querySelector<HTMLSelectElement>(
            "[data-subtype-picker]",
          )!;
          api.validateContext();
          const pickerFocused =
            document.activeElement === picker && !picker.disabled;
          picker.value = "__custom__";
          picker.dispatchEvent(new Event("change", { bubbles: true }));
          api.validateContext();
          return {
            categoryFocused,
            pickerFocused,
            customFocused:
              document.activeElement ===
              document.querySelector("[data-custom-subtype]"),
          };
        }),
      ).toEqual({
        categoryFocused: true,
        pickerFocused: true,
        customFocused: true,
      });
    });

    it("commits native subtype selections before refresh and supports empty custom validation", async () => {
      await page.evaluate(async () => {
        const { mountPublicationControls } = await new Function(
          "return import('/src/publication-profile.ts')",
        )();
        const api = mountPublicationControls(
          document.querySelector("form")!,
          null,
        );
        Reflect.set(window, "publicationControls", api);
        document
          .querySelector("#publication-context-next")!
          .addEventListener("click", () => api.validateContext());
      });
      await page.locator('[data-context-transaction="sale"]').click();
      await page.locator('[data-context-category="land"]').click();
      await page.locator("[data-subtype-picker]").selectOption("building-land");
      expect(await page.locator('[name="propertyType"]').inputValue()).toBe(
        "building-land",
      );
      expect(
        await page.evaluate(() =>
          Reflect.get(window, "publicationControls").validateContext(),
        ),
      ).toBe(true);
      await page.locator("[data-subtype-picker]").selectOption("__custom__");
      const custom = page.locator("[data-custom-subtype]");
      expect(await custom.isVisible()).toBe(true);
      expect(
        await custom.evaluate((input) => document.activeElement === input),
      ).toBe(true);
      await page.locator("#publication-context-next").click();
      expect(
        await custom.evaluate((input) => document.activeElement === input),
      ).toBe(true);
      expect(await page.locator("[data-context-error]").isVisible()).toBe(true);
      await custom.fill("House");
      expect(
        await page.evaluate(() =>
          Reflect.get(window, "publicationControls").validateContext(),
        ),
      ).toBe(true);
      expect(await page.locator('[name="propertyType"]').inputValue()).toBe(
        "House",
      );
    });

    it("translates fixed copy and refreshed groups without translating publisher values", async () => {
      await page.evaluate(async () => {
        const { setLanguage } = await new Function(
          "return import('/src/i18n.ts')",
        )();
        const { mountPublicationControls } = await new Function(
          "return import('/src/publication-profile.ts')",
        )();
        setLanguage("nl");
        const api = mountPublicationControls(document.querySelector("form")!, {
          tags: [
            ["vastgoed-schema", "0.2.0-draft"],
            ["vastgoed", "transaction", "sale"],
            ["vastgoed", "category", "land"],
            ["vastgoed", "subtype", "House"],
            ["vastgoed", "availability", "For sale"],
          ],
          content: "",
        });
        Reflect.set(window, "publicationControls", api);
      });
      expect(
        await page.locator("#publication-context-title").textContent(),
      ).toBe("Wat wil je aanbieden?");
      expect(
        await page
          .locator('[data-subtype-picker] option[value="building-land"]')
          .textContent(),
      ).toBe("Bouwgrond");
      expect(await page.locator("[data-custom-subtype]").inputValue()).toBe(
        "House",
      );
      await page.locator("[data-subtype-picker]").selectOption("building-land");
      const groups = await page.evaluate(async () => {
        const { setLanguage, t, translate } = await new Function(
          "return import('/src/i18n.ts')",
        )();
        const api = Reflect.get(window, "publicationControls");
        api.refresh();
        const group = document.querySelector(
          '[data-publication-group="Identity"]',
        )!;
        const count = group.querySelectorAll(
          "[data-publication-field]:not([hidden])",
        ).length;
        const dutch = group.querySelector("summary")!.textContent;
        const description = group.querySelector(
          ".publication-group-description",
        )!.textContent;
        setLanguage("fr");
        api.refresh();
        translate(document.querySelector("form")!);
        return {
          dutch,
          expectedDutch: `Beschikbaarheid en referentie (${count})`,
          description,
          french: group.querySelector("summary")!.textContent,
          expectedFrench: `${t("Availability and reference")} (${count})`,
          importedOption: document.querySelector(
            '[name="availability"] option[data-user-content]',
          )!.textContent,
        };
      });
      expect(groups.dutch).toBe(groups.expectedDutch);
      expect(groups.description).toBe(
        "Voeg waar mogelijk relevante gegevens over Beschikbaarheid en referentie toe. Onbeantwoorde gegevens worden niet gepubliceerd.",
      );
      expect(groups.french).toBe(groups.expectedFrench);
      expect(groups.importedOption).toBe("For sale");
      await page.locator("[data-subtype-picker]").selectOption("__custom__");
      expect(await page.locator("[data-custom-subtype]").inputValue()).toBe(
        "House",
      );
      expect(await page.locator('[name="propertyType"]').inputValue()).toBe(
        "House",
      );
    });

    it("reads draft hydration, preserves custom/raw values, and blocks cross-category subtypes", async () => {
      const result = await page.evaluate(async () => {
        const { mountPublicationControls } = await new Function(
          "return import('/src/publication-profile.ts')",
        )();
        const form = document.querySelector("form")!;
        const api = mountPublicationControls(form, null);
        const set = (name: string, value: string) => {
          (form.elements.namedItem(name) as HTMLInputElement).value = value;
          (form.elements.namedItem(name) as HTMLElement).dispatchEvent(
            new Event("change", { bubbles: true }),
          );
        };
        set("transaction", "rent");
        set("category", "industrial");
        set("propertyType", "cold-storage");
        set("temperature_min", "-02.00");
        const picker = form.querySelector<HTMLSelectElement>(
          "[data-subtype-picker]",
        )!;
        const hydrated = picker.value;
        (
          form.querySelector(
            '[data-context-category="residential"]',
          ) as HTMLElement
        ).click();
        const review =
          !api.validateContext() &&
          !form.querySelector<HTMLElement>("[data-context-review]")!.hidden;
        const preserved = new FormData(form).get("propertyType");
        picker.value = "house";
        picker.dispatchEvent(new Event("change", { bubbles: true }));
        const resolved = api.validateContext();
        set("propertyType", "Bespoke dwelling");
        const custom = form.querySelector<HTMLInputElement>(
          "[data-custom-subtype]",
        )!;
        const customHydrated =
          picker.value === "__custom__" &&
          custom.value === "Bespoke dwelling" &&
          !custom.name;
        (
          form.querySelector('[data-context-category="land"]') as HTMLElement
        ).click();
        api.refresh();
        return {
          hydrated,
          review,
          preserved,
          resolved,
          customHydrated,
          customValid: api.validateContext(),
          customValue: new FormData(form).get("propertyType"),
          raw: new FormData(form).get("temperature_min"),
          enabled: !(
            form.elements.namedItem("temperature_min") as HTMLInputElement
          ).disabled,
          pressed: form
            .querySelector('[data-context-category="land"]')!
            .getAttribute("aria-pressed"),
        };
      });
      expect(result).toEqual({
        hydrated: "cold-storage",
        review: true,
        preserved: "cold-storage",
        resolved: true,
        customHydrated: true,
        customValid: true,
        customValue: "Bespoke dwelling",
        raw: "-02.00",
        enabled: true,
        pressed: "true",
      });
    });

    it("moves original controls only when needed and preserves typing focus and hydrated drafts", async () => {
      await page.evaluate(async () => {
        const { mountPublicationControls } = await new Function(
          "return import('/src/publication-profile.ts')",
        )();
        const form = document.querySelector("form")!;
        const api = mountPublicationControls(form, null);
        Reflect.set(window, "publicationControls", api);
        Reflect.set(window, "originalArea", form.elements.namedItem("area"));
        Reflect.set(
          window,
          "originalPlot",
          form.elements.namedItem("plot_area"),
        );
      });
      expect(
        await page.locator(".publication-recommended-fields").isVisible(),
      ).toBe(false);
      await page.locator('[data-context-transaction="rent"]').click();
      await page.locator('[data-context-category="residential"]').click();
      await page.locator("[data-subtype-picker]").selectOption("house");
      const area = page.locator('[name="area"]');
      await area.focus();
      await area.pressSequentially("0120.50");
      expect(await area.inputValue()).toBe("0120.50");
      expect(
        await area.evaluate((input) => document.activeElement === input),
      ).toBe(true);
      await page.locator('[name="plot_area"]').fill("0500.00");
      await page.locator('[name="furnishing"]').selectOption("furnished");
      await page.locator("[data-subtype-picker]").selectOption("apartment");
      expect(
        await page
          .locator('.publication-recommended-fields [name="plot_area"]')
          .count(),
      ).toBe(0);
      expect(
        await page
          .locator('[data-publication-group="Areas"] [name="plot_area"]')
          .count(),
      ).toBe(1);
      await page.locator('[data-context-transaction="sale"]').click();
      expect(
        await page
          .locator('.publication-recommended-fields [name="deposit"]')
          .count(),
      ).toBe(0);
      await page.locator('[data-context-category="industrial"]').click();
      await page.locator("[data-subtype-picker]").selectOption("cold-storage");
      expect(
        await page
          .locator('.publication-recommended-fields [name="temperature_min"]')
          .isVisible(),
      ).toBe(true);
      await page.locator("[data-subtype-picker]").selectOption("warehouse");
      expect(
        await page
          .locator('[data-publication-field="temperature_min"]')
          .isVisible(),
      ).toBe(false);
      await page.locator('[data-context-category="land"]').click();
      await page.locator("[data-subtype-picker]").selectOption("garage-box");
      expect(
        await page
          .locator('.publication-recommended-fields [name="parking_width"]')
          .isVisible(),
      ).toBe(true);
      expect(
        await page
          .locator('.publication-recommended-fields [name="utilities"]')
          .count(),
      ).toBe(0);
      // Draft restoration writes into the same mounted controls, then refreshes.
      const result = await page.evaluate(() => {
        const form = document.querySelector("form")!;
        const draft = {
          category: "residential",
          transaction: "rent",
          propertyType: "house",
          area: "0120.50",
          plot_area: "0500.00",
        };
        for (const [name, value] of Object.entries(draft))
          (form.elements.namedItem(name) as HTMLInputElement).value = value;
        Reflect.get(window, "publicationControls").refresh();
        const area = form.elements.namedItem("area") as HTMLInputElement;
        const plot = form.elements.namedItem("plot_area") as HTMLInputElement;
        const master = form.querySelector<HTMLDetailsElement>(
          ".publication-optional-sections",
        )!;
        return {
          sameArea: area === Reflect.get(window, "originalArea"),
          samePlot: plot === Reflect.get(window, "originalPlot"),
          recommended: !!plot.closest(".publication-recommended-fields"),
          values: [
            area.value,
            plot.value,
            new FormData(form).get("furnishing"),
          ],
          unique: [...form.querySelectorAll<HTMLInputElement>("[name]")].every(
            (input) =>
              form.querySelectorAll(`[name="${input.name}"]`).length === 1,
          ),
          masterOpen: master.open,
          counts: [...master.querySelectorAll("details")].every((group) =>
            group
              .querySelector("summary")!
              .textContent!.endsWith(
                `(${group.querySelectorAll("[data-publication-field]:not([hidden])").length})`,
              ),
          ),
        };
      });
      expect(result).toEqual({
        sameArea: true,
        samePlot: true,
        recommended: true,
        values: ["0120.50", "0500.00", "furnished"],
        unique: true,
        masterOpen: false,
        counts: true,
      });
    });

    it("keeps legacy editing outside context validation", async () => {
      expect(
        await page.evaluate(async () => {
          const { mountPublicationControls } = await new Function(
            "return import('/src/publication-profile.ts')",
          )();
          const form = document.querySelector("form")!;
          const api = mountPublicationControls(form, {
            tags: [
              ["vastgoed_schema", "0.1"],
              ["property_type", "unlisted-type"],
            ],
            content: "",
          });
          api.refresh();
          return {
            context: api.context,
            valid: api.validateContext(),
            type: new FormData(form).get("propertyType"),
            sections: form.querySelectorAll("[data-publication-context]")
              .length,
          };
        }),
      ).toEqual({
        context: null,
        valid: true,
        type: "unlisted-type",
        sections: 0,
      });
    });

    it.each([390, 1280])(
      "keeps optional details compact and values intact at %ipx",
      async (width) => {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(async () => {
          const { mountPublicationControls } = await new Function(
            "return import('/src/publication-profile.ts')",
          )();
          mountPublicationControls(document.querySelector("form")!, {
            tags: [
              ["vastgoed-schema", "0.2.0-draft"],
              ["vastgoed", "category", "industrial"],
              ["vastgoed", "transaction", "sale"],
              ["vastgoed", "subtype", "warehouse"],
              ["vastgoed", "clear_height", "08.50"],
            ],
            content: "",
          });
        });
        const master = page.locator("details.publication-optional-sections");
        const industrial = page.locator(
          '[data-publication-group="Industrial"]',
        );
        expect(await master.getAttribute("open")).toBeNull();
        expect(await industrial.getAttribute("open")).toBeNull();
        expect(await master.locator(":scope > summary").textContent()).toBe(
          "Add optional property details",
        );
        expect(
          await page
            .locator('[data-publication-field="country"]')
            .evaluate(
              (field) => !field.closest(".publication-optional-sections"),
            ),
        ).toBe(true);
        expect(await master.locator(":scope > p").last().isVisible()).toBe(
          false,
        );
        expect(await page.locator('[name="clear_height"]').inputValue()).toBe(
          "08.50",
        );
        await master.locator(":scope > summary").click();
        const layout = await page
          .locator(".publication-fact-groups")
          .evaluate((grid) => ({
            columns:
              getComputedStyle(grid).gridTemplateColumns.split(" ").length,
            counts: [...grid.querySelectorAll("details")].every((group) =>
              group
                .querySelector("summary")!
                .textContent!.endsWith(
                  `(${group.querySelectorAll("[data-publication-field]:not([hidden])").length})`,
                ),
            ),
          }));
        expect(layout).toEqual({
          columns: width === 390 ? 1 : 2,
          counts: true,
        });
        await industrial.locator(":scope > summary").click();
        expect(
          await industrial.evaluate(
            (group) => getComputedStyle(group).gridColumn,
          ),
        ).toBe("1 / -1");
        await page.locator('[name="clear_height"]').fill("9.50");
        await master.locator(":scope > summary").click();
        await page.locator('[data-context-category="residential"]').click();
        expect(
          await page.locator("form").evaluate((form) => ({
            value: new FormData(form as HTMLFormElement).get("clear_height"),
            disabled: form.querySelectorAll("[name]:disabled").length,
            inapplicable: form.querySelector<HTMLElement>(
              '[data-publication-group="Industrial"]',
            )!.hidden,
          })),
        ).toEqual({ value: "9.50", disabled: 0, inapplicable: true });
        expect(
          await page
            .locator('[name="has_building"] option[value="true"]')
            .textContent(),
        ).toBe("Yes");
        expect(
          await page
            .locator('[name="has_building"] option[value="false"]')
            .textContent(),
        ).toBe("No");
        expect(
          await page
            .locator('[name="jurisdiction"] option[value="NL"]')
            .textContent(),
        ).toBe("Netherlands");
        expect(
          await page
            .locator('[name="jurisdiction"] option[value="BE-VLG"]')
            .textContent(),
        ).toBe("Flanders");
        expect(
          await page
            .locator('[name="jurisdiction"] option[value="BE-BRU"]')
            .textContent(),
        ).toBe("Brussels");
        expect(
          await page
            .locator('[name="jurisdiction"] option[value="BE-WAL"]')
            .textContent(),
        ).toBe("Wallonia");
        expect(
          await page
            .locator('[name="price_mode"] option[value="on-request"]')
            .textContent(),
        ).toBe("On request");
        expect(
          await page
            .locator('[data-context-category="residential"]')
            .evaluate((card) => getComputedStyle(card).transitionDuration),
        ).toBe("0s");
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
      },
    );

    it("retains native invalid-group reveal and fits mobile category cards", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      const result = await page.evaluate(async () => {
        const { mountPublicationControls } = await new Function(
          "return import('/src/publication-profile.ts')",
        )();
        const form = document.querySelector("form")!;
        mountPublicationControls(form, null);
        (
          form.querySelector(
            '[data-context-category="industrial"]',
          ) as HTMLElement
        ).click();
        const input = form.elements.namedItem(
          "crane_capacity",
        ) as HTMLInputElement;
        const group = input.closest("details")!;
        input.setCustomValidity("Review height");
        input.reportValidity();
        const category = form.querySelector(".publication-context-categories")!;
        return {
          open: group.open,
          masterOpen: input
            .closest(".publication-optional-sections")!
            .hasAttribute("open"),
          focused: document.activeElement === input,
          overflow: document.documentElement.scrollWidth > innerWidth,
          columns:
            getComputedStyle(category).gridTemplateColumns.split(" ").length,
          height: form
            .querySelector('[data-context-category="land"]')!
            .getBoundingClientRect().height,
        };
      });
      expect(result.open).toBe(true);
      expect(result.masterOpen).toBe(true);
      expect(result.focused).toBe(true);
      expect(result.overflow).toBe(false);
      expect(result.columns).toBe(2);
      expect(result.height).toBeGreaterThanOrEqual(44);
    });
  },
);
