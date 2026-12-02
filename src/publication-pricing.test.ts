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
import { isPublicationCurrency } from "./publication-pricing";

it("accepts actual ISO currencies and BTC, not arbitrary three-letter codes", () => {
  for (const code of ["EUR", "USD", "JPY", "BHD", "BTC"])
    expect(isPublicationCurrency(code)).toBe(true);
  for (const code of ["ZZZ", "ABC", "eur", "", " EUR", "ETH"])
    expect(isPublicationCurrency(code)).toBe(false);
});

describe.runIf(process.env.PUBLICATION_BROWSER_TESTS === "1")(
  "publication pricing DOM integration",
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
        if (!request.url?.startsWith("/pricing-test")) return next();
        response.setHeader("Content-Type", "text/html");
        response.end(
          '<!doctype html><html><head><link rel="stylesheet" href="/assets/css/publication-pricing.css"></head><body><form><div class="form-grid"><label>Old price<input name="price"></label><label>Currency<select name="currency"><option>EUR</option><option>BTC</option><option>ZZZ</option></select></label><label>Recurrence<select name="frequency"><option value="">Once</option><option value="month">Monthly</option></select></label></div></form></body></html>',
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
      await page.goto(`${origin}/pricing-test`);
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
        const { mountPublicationPricing } = await new Function(
          "return import('/src/publication-pricing.ts')",
        )();
        const form = document.querySelector("form")!;
        const original = tags
          ? { tags, content: "Original description" }
          : null;
        mountPublicationControls(form, original);
        Reflect.set(window, "originalPrice", form.elements.namedItem("price"));
        Reflect.set(window, "pricing", mountPublicationPricing(form, original));
      }, tags);
    }

    it("keeps canonical nodes, explicit empty mode, zero, mode meanings and responsive layout", async () => {
      await mount();
      await page.locator('[name="price"]').fill("0");
      expect(await page.locator('[name="price_basis"]').inputValue()).toBe(
        "total",
      );
      expect(await page.locator('[name="price_mode"]').inputValue()).toBe("");
      expect(
        await page
          .locator('[name="price_mode"] option[value=""]')
          .textContent(),
      ).toBe("Choose how to show the price");
      expect(
        await page
          .locator('[name="price"]')
          .evaluate((node) => node === Reflect.get(window, "originalPrice")),
      ).toBe(true);
      expect(await page.locator('[name="price_basis"]').isVisible()).toBe(
        false,
      );
      expect(
        await page
          .locator('[name="price_mode"] option[value="offers-from"]')
          .count(),
      ).toBe(1);
      expect(
        await page
          .locator('[name="currency"] option[value="ZZZ"]')
          .isDisabled(),
      ).toBe(true);
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: 900 });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
      }
    });

    it("clears canonical request amounts and restores exact session values only on explicit toggle", async () => {
      await mount();
      await page.locator('[name="price_mode"]').selectOption("offers-from");
      await page.locator('[name="price"]').fill("0012.5000");
      await page.evaluate(() => {
        const form = document.querySelector("form")!;
        for (const [name, value] of Object.entries({
          rate_amount: "2.50",
          rate_area: "5",
          frequency: "month",
        }))
          (form.elements.namedItem(name) as HTMLInputElement).value = value;
      });
      await page.locator('[name="price_mode"]').selectOption("on-request");
      const values = () =>
        page.evaluate(() => {
          const data = new FormData(document.querySelector("form")!);
          return [
            "price",
            "currency",
            "frequency",
            "price_basis",
            "rate_amount",
            "rate_area",
          ].map((name) => data.get(name));
        });
      expect(await values()).toEqual(["", "", "", "", "", ""]);
      await page.evaluate(() => Reflect.get(window, "pricing").refresh());
      expect(await page.locator('[name="price"]').isVisible()).toBe(false);
      await page.locator('[name="price_mode"]').selectOption("from");
      expect(await values()).toEqual([
        "0012.5000",
        "EUR",
        "month",
        "total",
        "2.50",
        "5",
      ]);
      expect(await page.locator('[name="price_mode"]').inputValue()).toBe(
        "from",
      );
      expect(await page.locator('[name="price"]').count()).toBe(1);
    });

    it("reads draft hydration without restoring stale session data and reviews sale recurrence explicitly", async () => {
      await mount();
      await page.evaluate(() => {
        const form = document.querySelector("form")!;
        for (const [name, value] of Object.entries({
          price: "1500",
          price_mode: "fixed",
          transaction: "sale",
          frequency: "month",
        }))
          (form.elements.namedItem(name) as HTMLInputElement).value = value;
        form.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(await page.locator('[name="price_basis"]').inputValue()).toBe(
        "total",
      );
      expect(await page.locator('[name="frequency"]').isVisible()).toBe(true);
      await page.getByRole("button", { name: "Use a one-time price" }).click();
      expect(await page.locator('[name="frequency"]').inputValue()).toBe("");
      expect(await page.locator('[name="frequency"]').isVisible()).toBe(false);
      await page.locator('[name="price_mode"]').selectOption("on-request");
      await page.evaluate(() => {
        const form = document.querySelector("form")!;
        (form.elements.namedItem("price_mode") as HTMLSelectElement).value =
          "fixed";
        (form.elements.namedItem("price") as HTMLInputElement).value = "900";
        form.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(await page.locator('[name="price"]').inputValue()).toBe("900");
    });

    it("does not rewrite imported unknown values or technical basis on unrelated edits", async () => {
      await mount([
        ["vastgoed-schema", "0.2.0-draft"],
        ["price", "0012.500", "ZZZ", "month"],
        ["vastgoed", "price_mode", "future-mode"],
        ["vastgoed", "price_basis", "future-basis"],
        ["vastgoed", "offered_scope", "project"],
      ]);
      await page.evaluate(() => {
        const form = document.querySelector("form")!;
        (form.elements.namedItem("bedrooms") as HTMLInputElement).value = "3";
        form.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(await page.locator('[name="price"]').inputValue()).toBe(
        "0012.500",
      );
      expect(await page.locator('[name="price_basis"]').inputValue()).toBe(
        "future-basis",
      );
      expect(await page.locator('[name="price_mode"]').inputValue()).toBe(
        "future-mode",
      );
      expect(
        await page
          .locator('[name="currency"]')
          .evaluate((node: HTMLSelectElement) => node.validationMessage),
      ).toBe("");
      expect(
        await page
          .locator('[name="offered_scope"] option[value="project"]')
          .isDisabled(),
      ).toBe(false);
      expect(
        await page
          .locator('[name="offered_scope"] option[value="portfolio"]')
          .isDisabled(),
      ).toBe(true);
    });

    it("preserves inconsistent imported request data for review, then clears with explicit action", async () => {
      await mount([
        ["vastgoed-schema", "0.2.0-draft"],
        ["price", "10", "EUR"],
        ["vastgoed", "price_mode", "on-request"],
        ["vastgoed", "price_basis", "total"],
      ]);
      expect(await page.locator('[name="price"]').inputValue()).toBe("10");
      expect(await page.locator('[name="price"]').isVisible()).toBe(true);
      await page
        .getByRole("button", { name: "Clear amounts and use price on request" })
        .click();
      expect(await page.locator('[name="price"]').inputValue()).toBe("");
      await page.locator('[name="price_mode"]').selectOption("fixed");
      expect(await page.locator('[name="price"]').inputValue()).toBe("10");
    });

    it("reveals nested errors, focuses linked fields, preserves descriptions, and uses a global fallback", async () => {
      await mount();
      const result = await page.evaluate(async () => {
        const {
          revealPublicationError,
          clearPublicationErrors,
          mountPublicationValidation,
        } = await new Function(
          "return import('/src/publication-validation.ts')",
        )();
        const form = document.querySelector("form")!;
        const field = form.elements.namedItem("rate_area") as HTMLInputElement;
        field.setAttribute("aria-describedby", "existing-hint");
        const known = revealPublicationError(
          form,
          Error("rate_area must be positive"),
        );
        const opened = [...form.querySelectorAll("details")]
          .filter((details) => details.contains(field))
          .every((details) => details.open);
        const summary = form.querySelector(".publication-error-summary")!;
        const above = summary.nextElementSibling?.contains(field);
        const focus = document.activeElement === field;
        const described = field.getAttribute("aria-describedby");
        (form.elements.namedItem("price") as HTMLInputElement).focus();
        (summary.querySelector("a") as HTMLAnchorElement).click();
        const linkedFocus = document.activeElement === field;
        clearPublicationErrors(form);
        const cleaned =
          field.getAttribute("aria-describedby") === "existing-hint" &&
          !field.hasAttribute("aria-invalid");
        const unknown = revealPublicationError(
          form,
          Error(
            "Conflicting vastgoed:price_mode declarations require explicit resolution before republishing",
          ),
        );
        const noField = !form.querySelector('[aria-invalid="true"]');
        clearPublicationErrors(form);
        const api = mountPublicationValidation(form, {
          revealContext: (key: string) =>
            key === "category"
              ? form.querySelector('[data-context-category="land"]')
              : null,
        });
        revealPublicationError(
          form,
          Error("category requires an explicit answer"),
        );
        const contextFocus =
          (document.activeElement as HTMLElement).dataset.contextCategory ===
          "land";
        clearPublicationErrors(form);
        field.required = true;
        field.value = "";
        field.closest("details")!.open = false;
        field.reportValidity();
        const nativeRevealed =
          field.closest("details")!.open &&
          field.getAttribute("aria-invalid") === "true" &&
          document.activeElement === field;
        api.destroy();
        return {
          known: known.field,
          opened,
          above,
          focus,
          described,
          cleaned,
          unknown: unknown.field,
          noField,
          contextFocus,
          linkedFocus,
          nativeRevealed,
          errors: form.querySelectorAll("[data-publication-error]").length,
        };
      });
      expect(result).toMatchObject({
        known: "rate_area",
        opened: true,
        above: true,
        focus: true,
        cleaned: true,
        unknown: null,
        noField: true,
        contextFocus: true,
        linkedFocus: true,
        nativeRevealed: true,
        errors: 0,
      });
      expect(result.described).toMatch(/^existing-hint publication-error-/);
    });
  },
);
