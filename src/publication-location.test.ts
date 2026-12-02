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

describe.runIf(process.env.PUBLICATION_BROWSER_TESTS === "1")(
  "public location controls",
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
        if (!request.url?.startsWith("/location-test")) return next();
        response.setHeader("Content-Type", "text/html");
        response.end(
          '<!doctype html><html><body><form><div class="form-grid"><label>Transaction<select name="transaction"><option value="sale">Sale</option></select></label><label>Type<select name="propertyType"><option value="house">House</option></select></label><label>Price<input name="price"></label><label>Currency<input name="currency"></label><label>Location<input name="location"></label><label>Country<input name="country"></label><label>Latitude<input name="latitude"></label><label>Longitude<input name="longitude"></label></div><label>Description<textarea name="description"></textarea></label></form></body></html>',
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
      await page.goto(`${origin}/location-test`);
    });
    afterEach(async () => {
      await page?.close();
    });
    afterAll(async () => {
      await browser?.close();
      await server?.close();
    });

    async function mount(tags: string[][] | null = null) {
      return page.evaluate(async (tags) => {
        const { mountPublicationControls } = await new Function(
          "return import('/src/publication-profile.ts')",
        )();
        const { mountPublicationLocation } = await new Function(
          "return import('/src/publication-location.ts')",
        )();
        const form = document.querySelector("form")!;
        const event =
          tags === null
            ? null
            : {
                tags,
                content: "",
                id: "",
                pubkey: "",
                sig: "",
                kind: 30402,
                created_at: 1,
              };
        const controls = mountPublicationControls(form, event);
        const api = mountPublicationLocation(form, event);
        Reflect.set(window, "locationApi", api);
        Reflect.set(window, "profileApi", controls);
        return Object.keys(api).sort();
      }, tags);
    }
    async function values() {
      return page.evaluate(() =>
        Object.fromEntries(new FormData(document.querySelector("form")!)),
      );
    }
    it("groups canonical controls once, keeps names, and survives profile refresh", async () => {
      expect(await mount()).toEqual(["mapHost", "refresh", "section"]);
      await page.selectOption('[name="country"]', "NL");
      expect((await values()).jurisdiction).toBe("NL");
      expect(await page.locator('[name="jurisdiction"]').isVisible()).toBe(
        false,
      );
      await page.evaluate(() => Reflect.get(window, "profileApi").refresh());
      await page.waitForFunction(() =>
        document.querySelector('[data-publication-location] [name="street"]'),
      );
      for (const name of [
        "country",
        "jurisdiction",
        "location",
        "street",
        "house_number",
        "unit",
        "postal_code",
        "municipality",
        "latitude",
        "longitude",
      ]) {
        expect(await page.locator(`[name="${name}"]`).count()).toBe(1);
        expect(
          await page
            .locator(`[data-publication-location] [name="${name}"]`)
            .count(),
        ).toBe(1);
      }
      expect((await values()).full_address_public).toBe("");
      expect(
        await page.locator('[name="full_address_public"]').isVisible(),
      ).toBe(false);
    });
    it("requires a Belgian region and commits country/region coherently", async () => {
      await mount();
      await page.selectOption('[name="country"]', "NL");
      await page.selectOption('[name="country"]', "BE");
      expect((await values()).jurisdiction).toBe("");
      expect(await page.locator('[name="jurisdiction"]').isVisible()).toBe(
        true,
      );
      await page.selectOption('[name="jurisdiction"]', "BE-BRU");
      expect((await values()).country).toBe("BE");
      await page.selectOption('[name="country"]', "NL");
      expect((await values()).jurisdiction).toBe("NL");
    });
    it("preserves unknown imported country, region, exact address facts and coarse precision", async () => {
      const facts = {
        country: "ZZ",
        jurisdiction: "old-region",
        street: "Raw street",
        house_number: "001B",
        unit: "04",
        postal_code: "00123",
        municipality: "Original town",
        latitude: "50.123400",
        longitude: "4.567800",
        location_precision: "municipality",
      };
      await mount([
        ["vastgoed-schema", "0.2.0-draft"],
        ["location", "My unchanged public address"],
        ...Object.entries(facts).map(([key, value]) => [
          "vastgoed",
          key,
          value,
        ]),
      ]);
      expect(await values()).toMatchObject({
        ...facts,
        location: "My unchanged public address",
      });
      await page.fill('[name="unit"]', "05");
      expect((await values()).location_precision).toBe("municipality");
      await page.fill('[name="latitude"]', "51.000001");
      expect((await values()).location_precision).toBe("exact");
    });
    it("keeps legacy raw values and does not invent profile facts", async () => {
      await mount([
        ["country", "xx"],
        ["location", "Historic location"],
        ["latitude", "050.1000"],
        ["longitude", "004.2000"],
      ]);
      expect(await values()).toMatchObject({
        country: "xx",
        location: "Historic location",
        latitude: "050.1000",
        longitude: "004.2000",
      });
      expect(await page.locator('[name="location_precision"]').count()).toBe(0);
    });
    it("sets fresh manual coordinate precision only once both coordinates are present", async () => {
      await mount();
      await page.fill('[name="latitude"]', "50.123456789");
      expect((await values()).location_precision).toBe("");
      await page.fill('[name="longitude"]', "4.123456789");
      expect(await values()).toMatchObject({
        latitude: "50.123456789",
        longitude: "4.123456789",
        location_precision: "exact",
        full_address_public: "",
      });
    });
    it("preserves restored draft precision on mount without claiming a public full address", async () => {
      await page.evaluate(async () => {
        const { mountPublicationControls } = await new Function(
          "return import('/src/publication-profile.ts')",
        )();
        const { mountPublicationLocation } = await new Function(
          "return import('/src/publication-location.ts')",
        )();
        const form = document.querySelector("form")!;
        mountPublicationControls(form, null);
        for (const [name, value] of Object.entries({
          latitude: "50.1234",
          longitude: "4.1234",
          location_precision: "municipality",
          country: "NL",
          jurisdiction: "old-region",
          location: "Draft public text",
          street: "Draft street",
        })) {
          const control = form.elements.namedItem(name) as
            HTMLInputElement | HTMLSelectElement;
          if (
            control instanceof HTMLSelectElement &&
            ![...control.options].some((option) => option.value === value)
          )
            control.add(new Option(value, value));
          control.value = value;
        }
        mountPublicationLocation(form, null);
      });
      expect(await values()).toMatchObject({
        location_precision: "municipality",
        jurisdiction: "old-region",
        location: "Draft public text",
        street: "Draft street",
        full_address_public: "",
      });
    });
    it("handles post-mount draft restoration without losing its public text or inferring full-address consent", async () => {
      await mount();
      await page.evaluate(() => {
        const form = document.querySelector("form")!;
        for (const [name, value] of Object.entries({
          country: "NL",
          latitude: "51.123456789",
          longitude: "4.123456789",
          location: "Draft address, exactly as entered",
        }))
          (form.elements.namedItem(name) as HTMLInputElement).value = value;
        form.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(await values()).toMatchObject({
        country: "NL",
        jurisdiction: "NL",
        latitude: "51.123456789",
        longitude: "4.123456789",
        location_precision: "exact",
        location: "Draft address, exactly as entered",
        full_address_public: "",
      });
    });
    it("localizes native authoring and worldwide search options while preserving unknown selections", async () => {
      await mount();
      const result = await page.evaluate(async () => {
        const { setLanguage } = await new Function(
          "return import('/src/i18n.ts')",
        )();
        const { populateCountrySelect } = await new Function(
          "return import('/src/countries.ts')",
        )();
        const select = document.createElement("select");
        document.body.append(select);
        populateCountrySelect(select, "en", "All countries", "zz");
        const results = [];
        for (const language of ["nl", "fr", "de", "en"]) {
          setLanguage(language);
          populateCountrySelect(select, language, "All countries");
          const names = new Intl.DisplayNames([language], { type: "region" });
          results.push({
            value: select.value,
            count: select.options.length,
            nl:
              select.querySelector('option[value="NL"]')!.textContent ===
              names.of("NL"),
            authoring:
              document.querySelector('[name="country"] option[value="NL"]')!
                .textContent === names.of("NL"),
            protected: [...select.options].every((option) =>
              option.hasAttribute("data-user-content"),
            ),
          });
        }
        return results;
      });
      expect(result).toEqual(
        Array.from({ length: 4 }, () => ({
          value: "ZZ",
          count: 251,
          nl: true,
          authoring: true,
          protected: true,
        })),
      );
    });
    it("looks up only on request, mounts visibly and confirms exact coordinates without country-change clearing", async () => {
      await mount();
      let lookups = 0;
      await page.route(
        "https://nominatim.openstreetmap.org/**",
        async (route) => {
          lookups++;
          await route.fulfill({
            json: [
              {
                lat: "50.850346",
                lon: "4.351721",
                display_name: "Exact public address",
                address: { country_code: "be" },
              },
            ],
          });
        },
      );
      await page.evaluate(async () => {
        const { mountLocationPicker } = await new Function(
          "return import('/src/location-picker.ts')",
        )();
        mountLocationPicker(document.querySelector("form")!);
      });
      await page.fill('[name="location"]', "Exact public address");
      expect(lookups).toBe(0);
      expect(
        await page
          .locator("[data-publication-location] #find-property-location")
          .isVisible(),
      ).toBe(true);
      await page.click("#find-property-location");
      await page.locator(".location-matches button").click();
      await page.click("#confirm-property-location");
      expect(await values()).toMatchObject({
        country: "BE",
        jurisdiction: "",
        latitude: "50.850346",
        longitude: "4.351721",
        location_precision: "exact",
        location: "Exact public address",
        full_address_public: "",
      });
      expect(lookups).toBe(1);
    });
  },
);
