import { expect, test, type Page } from "@playwright/test";
import {
  finalizeEvent,
  getPublicKey,
  matchFilter,
  nip19,
  verifyEvent,
  type Event,
  type EventTemplate,
  type Filter,
} from "nostr-tools";
import type { PublicationField } from "../src/publication-profile";
import registry from "../src/publication-registry.json" with { type: "json" };

const PUBLICATION_FIELDS = registry.fields as PublicationField[];
const PUBLICATION_VERSION = registry.version;
// Full preset encoding, recommendations and subtype choices are unit-covered in
// publication-profile.test.ts and publication-presentation.test.ts. Keep every
// category here, plus sale and rentals with and without residential furnishing.
const BROWSER_PRESETS = [
  { category: "land", transaction: "sale" },
  { category: "residential", transaction: "rent" },
  { category: "commercial", transaction: "rent" },
  { category: "industrial", transaction: "sale" },
] as const;

const control = (page: Page, name: string) =>
  page.locator(`#listing-form [name="${name}"]`);
const field = (page: Page, key: string) =>
  page.locator(`#listing-form [data-publication-field="${key}"]`);
const defaultSubtype = {
  land: "building-land",
  residential: "house",
  commercial: "office",
  industrial: "warehouse",
};

async function chooseContext(
  page: Page,
  category: string,
  transaction: string,
  subtype = defaultSubtype[category as keyof typeof defaultSubtype],
) {
  if (await page.locator("#change-publication-context").isVisible())
    await page.locator("#change-publication-context").click();
  await expect(page.locator('[data-composer-step="0"]')).toBeVisible();
  await page.locator(`[data-context-category="${category}"]`).click();
  await page.locator(`[data-context-transaction="${transaction}"]`).click();
  await page.locator("[data-subtype-picker]").selectOption(subtype);
  await page.locator("#publication-context-next").click();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
  await expect(page.locator('[data-composer-step="0"]')).toBeHidden();
}

async function openFieldGroup(page: Page, key: string) {
  const group = page
    .locator("details.publication-fact-group")
    .filter({ has: page.locator(`[data-publication-field="${key}"]`) });
  const master = page.locator("details.publication-optional-sections");
  if (
    (await group.count()) &&
    (await master.count()) &&
    !(await master.evaluate((element) => (element as HTMLDetailsElement).open))
  )
    await master.locator(":scope > summary").click();
  if (
    (await group.count()) &&
    !(await group.evaluate((element) => (element as HTMLDetailsElement).open))
  )
    await group.locator("summary").click();
}

// Keep signing in Node; neither real relays nor third-party HTTP are contacted.
async function network(page: Page, fixtures: Event[] = []) {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const published = new Map<string, Event>();
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === origin
      ? route.continue()
      : route.abort(),
  );
  await page.routeWebSocket(/^wss:\/\//, (socket) => {
    socket.onMessage((raw) => {
      const [type, value, ...filters] = JSON.parse(String(raw));
      if (type === "REQ") {
        const sent = new Set<string>();
        for (const filter of filters as Filter[]) {
          for (const event of [...fixtures, ...published.values()]) {
            if (!sent.has(event.id) && matchFilter(filter, event)) {
              socket.send(JSON.stringify(["EVENT", value, event]));
              sent.add(event.id);
            }
          }
        }
        socket.send(JSON.stringify(["EOSE", value]));
      } else if (type === "EVENT") {
        const event = value as Event;
        expect(verifyEvent(event)).toBe(true);
        published.set(event.id, event);
        socket.send(JSON.stringify(["OK", event.id, true, ""]));
      }
    });
  });
  return published;
}

async function fillContext(page: Page, category: string, transaction: string) {
  await chooseContext(page, category, transaction);
  await control(page, "country").selectOption("NL");
  await expect(control(page, "jurisdiction")).toHaveValue("NL");
  await control(page, "has_building").selectOption(
    category === "land" ? "false" : "true",
  );
  await expect(control(page, "publicationLanguage")).toHaveValue("en");
  await control(page, "price_mode").selectOption("on-request");
  await control(page, "title").fill(`${category} ${transaction} browser draft`);
  await control(page, "description").fill(
    "Public description for a local draft.",
  );
  await control(page, "location").fill("Utrecht");
}

for (const { category, transaction } of BROWSER_PRESETS) {
  test(`${category}-${transaction}: guest context visibility and local draft round-trip`, async ({
    page,
  }) => {
    const published = await network(page);
    await page.goto("/dashboard/#editor");
    await expect(page.locator("#listing-form")).toBeVisible();
    await expect(page.locator("#npub-login")).toBeHidden();
    await expect(page.locator('[data-composer-step="0"]')).toBeVisible();
    for (const name of [
      "title",
      "description",
      "country",
      "has_building",
      "bedrooms",
      "area",
      "latitude",
      "images",
    ])
      await expect(control(page, name)).toBeHidden();
    await expect(
      page.locator("details.publication-fact-group:visible"),
    ).toHaveCount(0);
    await expect(page.locator("#composer-next")).toBeHidden();
    await expect(page.locator("[data-subtype-picker]")).toBeDisabled();
    await page.locator(`[data-context-category="${category}"]`).click();
    await page.locator(`[data-context-transaction="${transaction}"]`).click();
    const subtypes = registry.subtypeCatalogue.categories.find(
      (entry) => entry.category === category,
    )!.subtypes;
    expect(
      await page
        .locator("[data-subtype-picker] option")
        .evaluateAll((options) =>
          options.map((option) => (option as HTMLOptionElement).value),
        ),
    ).toEqual(["", ...subtypes, "__custom__"]);
    for (const name of ["category", "transaction", "propertyType"]) {
      await expect(control(page, name)).toHaveCount(1);
      await expect(control(page, name)).toBeHidden();
      await expect(control(page, name)).toBeEnabled();
    }
    await expect(control(page, "propertyType")).toHaveAttribute(
      "type",
      "hidden",
    );
    await expect(page.locator("[data-subtype-picker]")).not.toHaveAttribute(
      "name",
    );
    await fillContext(page, category, transaction);
    await expect
      .soft(page.locator('[data-composer-step="1"]'))
      .not.toContainText(/profile required|ISO 3166|price_basis/, {
        useInnerText: true,
      });
    for (const selector of [
      "[data-publication-location]",
      "[data-publication-pricing]",
      "[data-publication-language]",
      "[data-publication-availability]",
    ])
      await expect(page.locator(selector)).toBeVisible();

    const essentials = page.locator(".publication-recommended-fields");
    await expect(essentials).toBeVisible();
    await expect(essentials.locator("h3")).toHaveText("Property essentials");
    await expect(
      page.locator("details.publication-optional-sections"),
    ).not.toHaveAttribute("open");
    const primary = {
      land: ["plot_area", "frontage", "road_access", "utilities", "zoning"],
      residential: [
        "living_area",
        "bedrooms",
        "bathrooms",
        "condition",
        "plot_area",
      ],
      commercial: [
        "lettable_area",
        "usable_area",
        "frontage",
        "parking_spaces",
        "occupancy",
        "condition",
      ],
      industrial: [
        "warehouse_area",
        "office_area",
        "clear_height",
        "floor_load",
        "overhead_doors",
        "power_capacity",
      ],
    }[category];
    for (const key of [
      ...primary,
      ...(transaction === "rent"
        ? [
            "deposit",
            "minimum_lease_months",
            "service_charges",
            "charges_frequency",
          ]
        : []),
    ]) {
      await expect(
        essentials.locator(`[data-publication-field="${key}"]`),
      ).toBeVisible();
      await expect(field(page, key).locator("[required]")).toHaveCount(0);
    }
    await expect(essentials.locator("[data-publication-field]")).toHaveCount(
      primary.length +
        (transaction === "rent" ? (category === "residential" ? 5 : 4) : 0),
    );
    await expect(control(page, "furnishing")).toBeVisible({
      visible: category === "residential" && transaction === "rent",
    });

    for (const jurisdiction of ["NL", "BE-VLG", "BE-BRU", "BE-WAL"]) {
      await control(page, "country").selectOption(
        jurisdiction === "NL" ? "NL" : "BE",
      );
      if (jurisdiction !== "NL")
        await control(page, "jurisdiction").selectOption(jurisdiction);
      const expected = await page
        .locator("#listing-form")
        .evaluate(async (form) => {
          // Load through Vite so the helper's JSON imports use browser semantics.
          const { presentedPublicationFields } = await new Function(
            "return import('/src/publication-presentation.ts')",
          )();
          return presentedPublicationFields(
            Object.fromEntries(new FormData(form as HTMLFormElement)),
          )
            .map((item: { key: string }) => item.key)
            .filter(
              (key: string) =>
                ![
                  "category",
                  "transaction",
                  "subtype",
                  "availability",
                  "full_address_public",
                  "location_precision",
                  "price_basis",
                ].includes(key) &&
                !(
                  key === "jurisdiction" &&
                  new FormData(form as HTMLFormElement).get("country") === "NL"
                ),
            );
        });
      await expect
        .poll(() =>
          page
            .locator(
              '[data-composer-step="1"] [data-publication-field]:not([hidden])',
            )
            .evaluateAll((labels) =>
              labels
                .map((label) => (label as HTMLElement).dataset.publicationField)
                .sort(),
            ),
        )
        .toEqual(expected.sort());
    }
    await control(page, "country").selectOption("NL");

    // Hide an entered value before saving: hidden controls remain draft data.
    const retained = {
      land: ["plot_depth", "12.5"],
      residential: ["bedrooms", "3"],
      commercial: ["office_area", "120.5"],
      industrial: ["clear_height", "8.5"],
    }[category];
    await openFieldGroup(page, retained[0]);
    await control(page, retained[0]).fill(retained[1]);
    const switchedCategory =
      category === "residential" ? "land" : "residential";
    await chooseContext(page, switchedCategory, transaction);
    await expect(field(page, retained[0])).toBeHidden();
    await page.locator("#save-draft").click();
    await expect(page.locator("#app-message")).toContainText("Draft saved");
    await page.reload();
    await page.locator("#restore-draft").click();
    await expect(page.locator("#app-message")).toContainText(
      "Local draft restored",
    );
    await expect(control(page, "category")).toHaveValue(switchedCategory);
    await expect(control(page, "transaction")).toHaveValue(transaction);
    await expect(control(page, retained[0])).toHaveValue(retained[1]);
    await expect(field(page, retained[0])).toBeHidden();
    await chooseContext(page, category, transaction);
    await openFieldGroup(page, retained[0]);
    await expect(field(page, retained[0])).toBeVisible();
    for (const [name, value] of Object.entries({
      title: `${category} ${transaction} browser draft`,
      country: "NL",
      jurisdiction: "NL",
      publicationLanguage: "en",
      price_mode: "on-request",
      has_building: category === "land" ? "false" : "true",
    }))
      await expect(control(page, name)).toHaveValue(value);
    await page.locator("#composer-next").click();
    await expect(page.locator("#choose-extension")).toBeVisible();
    expect(published.size).toBe(0);
  });
}

test("public review shows exact location, derived pricing and selected publication details before identity", async ({
  page,
}) => {
  const published = await network(page);
  await page.goto("/dashboard/#editor");
  await fillContext(page, "residential", "rent");
  const location = page.locator("[data-publication-location]");
  await expect(location).toContainText("Everything entered here is public");
  await expect(location.getByRole("button", { name: /Find/ })).toBeVisible();
  await expect(control(page, "country")).toHaveJSProperty("tagName", "SELECT");
  await expect(
    control(page, "country").locator('option[value="NL"]'),
  ).toHaveText("Netherlands");
  await expect(
    control(page, "country").locator('option[value="BE"]'),
  ).toHaveText("Belgium");
  for (const [name, value] of Object.entries({
    street: "Oudegracht",
    house_number: "12",
    unit: "A",
    postal_code: "3511 AA",
    municipality: "Utrecht",
    latitude: "52.0907",
    longitude: "5.1214",
  }))
    await control(page, name).fill(value);
  await expect(control(page, "location_precision")).toHaveValue("exact");
  await expect(control(page, "location_precision")).toBeHidden();
  await expect(control(page, "full_address_public")).toBeHidden();
  await control(page, "price_mode").selectOption("fixed");
  await control(page, "price").fill("1800");
  await control(page, "currency").fill("EUR");
  await control(page, "frequency").selectOption("month");
  await expect(control(page, "price_basis")).toHaveValue("total");
  await expect(control(page, "price_basis")).toBeHidden();
  await control(page, "price_mode").selectOption("on-request");
  await expect(control(page, "price")).toBeHidden();
  for (const name of ["price", "currency", "frequency", "price_basis"])
    await expect(control(page, name)).toHaveValue("");
  const language = page.locator("[data-publication-language]");
  await expect(language).toBeVisible();
  await expect(language).not.toHaveAttribute("name");
  await language.selectOption("__custom__");
  await page.locator("[data-custom-publication-language]").fill("es-AR");
  await expect(control(page, "publicationLanguage")).toHaveValue("es-AR");
  await expect(control(page, "publicationLanguage")).toBeHidden();
  await page
    .locator("[data-publication-availability]")
    .selectOption("reserved");
  await expect(control(page, "availability")).toHaveValue("reserved");
  await expect(control(page, "status")).toHaveValue("active");
  await expect(control(page, "status")).toBeHidden();
  await expect(control(page, "availability")).toBeHidden();
  await page.locator("#composer-next").click();
  const review = page.locator("[data-publication-review]");
  await expect(review).toBeVisible();
  for (const value of ["Oudegracht", "12", "3511 AA", "52.0907", "5.1214"])
    await expect(review).toContainText(value);
  await expect(review.locator("input, select, textarea")).toHaveCount(0);
  expect(
    await review.evaluate(
      (node) =>
        !!(
          node.compareDocumentPosition(
            document.querySelector(".publishing-identity")!,
          ) & Node.DOCUMENT_POSITION_FOLLOWING
        ),
    ),
  ).toBe(true);
  await expect(page.locator("#publish-listing")).toHaveText(
    "Publish listing publicly",
  );
  await review.locator("[data-review-edit]").click();
  await expect(control(page, "street")).toHaveValue("Oudegracht");
  expect(published.size).toBe(0);
});

test("dirty restore warns before replacing unsaved work and cancellation keeps the editor intact", async ({
  page,
}) => {
  const published = await network(page);
  await page.goto("/dashboard/#editor");
  await fillContext(page, "residential", "sale");
  await expect(page.locator("#composer-draft-status")).toContainText(
    "Unsaved changes",
  );
  await page.locator("#save-draft").click();
  await expect(page.locator("#composer-draft-status")).toContainText(
    "Saved locally at",
  );
  await control(page, "title").fill("Unsaved replacement");
  const confirmation = page.waitForEvent("dialog").then(async (dialog) => {
    expect(dialog.type()).toBe("confirm");
    expect(dialog.message()).toContain("Discard unsaved listing changes?");
    await dialog.dismiss();
  });
  await Promise.all([confirmation, page.locator("#restore-draft").click()]);
  await expect(control(page, "title")).toHaveValue("Unsaved replacement");
  await expect(page.locator("#composer-draft-status")).toContainText(
    "Unsaved changes",
  );
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#restore-draft").click();
  await expect(control(page, "title")).toHaveValue(
    "residential sale browser draft",
  );
  await expect(page.locator("#composer-draft-status")).toContainText(
    "Saved locally at",
  );
  expect(published.size).toBe(0);
});

test("subtype and explicit boolean answers update conditional controls", async ({
  page,
}) => {
  await network(page);
  await page.goto("/dashboard/#editor");
  await fillContext(page, "land", "sale");
  await openFieldGroup(page, "buildable_area");
  await expect(field(page, "buildable_area")).toBeVisible();
  await expect(field(page, "agricultural_tenancy")).toBeHidden();
  await chooseContext(page, "land", "sale", "agricultural");
  await openFieldGroup(page, "agricultural_tenancy");
  await expect(field(page, "buildable_area")).toBeHidden();
  await expect(field(page, "agricultural_tenancy")).toBeVisible();
  await chooseContext(page, "industrial", "sale", "cold-storage");
  await openFieldGroup(page, "temperature_min");
  await expect(field(page, "temperature_min")).toBeVisible();
  await chooseContext(page, "industrial", "sale", "warehouse");
  await expect(field(page, "temperature_min")).toBeHidden();
  await chooseContext(page, "residential", "sale");
  await openFieldGroup(page, "shared_facilities");
  await expect(field(page, "shared_facilities")).toBeHidden();
  await openFieldGroup(page, "independent_dwelling");
  await control(page, "independent_dwelling").selectOption("true");
  await expect(field(page, "shared_facilities")).toBeHidden();
  await control(page, "independent_dwelling").selectOption("false");
  await expect(field(page, "shared_facilities")).toBeVisible();
});

for (const width of [390, 1280]) {
  test(`${width}px registry keeps core fields visible and optional groups compact and keyboard accessible`, async ({
    page,
  }) => {
    await network(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/dashboard/#editor");
    await expect(page.locator('[data-composer-go="0"]')).toHaveAttribute(
      "aria-current",
      "step",
    );
    await expect(
      page.locator(".composer-progress [data-composer-go] span"),
    ).toHaveText(["1", "2", "3", "4"]);
    await page.locator('[data-context-transaction="sale"]').focus();
    await page.keyboard.press("Enter");
    await expect(control(page, "transaction")).toHaveValue("sale");
    await page.locator('[data-context-category="residential"]').focus();
    await page.keyboard.press("Space");
    await expect(control(page, "category")).toHaveValue("residential");
    await expect(page.locator('[data-composer-step="1"]')).toBeHidden();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight),
    ).toBeLessThan(width === 390 ? 1900 : 1400);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.screenshot({
      path: test.info().outputPath(`publication-context-${width}.png`),
      fullPage: true,
    });
    await page.locator("[data-subtype-picker]").selectOption("house");
    await page.locator("#publication-context-next").focus();
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-composer-go="1"]')).toHaveAttribute(
      "aria-current",
      "step",
    );
    await fillContext(page, "residential", "sale");
    const form = page.locator("#listing-form");
    const groups = form.locator("details.publication-fact-group");
    const master = form.locator("details.publication-optional-sections");
    await expect(master).not.toHaveAttribute("open");
    await expect(master.locator(".publication-fact-groups")).toBeHidden();
    await expect(form.locator("[data-publication-field]")).toHaveCount(
      PUBLICATION_FIELDS.length,
    );
    await expect(groups.locator("[required]")).toHaveCount(0);
    await expect(
      form.locator("details.publication-fact-group[open]"),
    ).toHaveCount(0);
    const core = ["country", "has_building"];
    expect(
      await form
        .locator(".publication-recommended-fields")
        .evaluate((section) => ({
          inDetails: !!section.closest("details"),
          beforeOptional: !!(
            section.compareDocumentPosition(
              document.querySelector(".publication-optional-sections")!,
            ) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
          afterCore: !!(
            section.compareDocumentPosition(
              document.querySelector('[data-publication-field="country"]')!,
            ) & Node.DOCUMENT_POSITION_PRECEDING
          ),
        })),
    ).toEqual({ inDetails: false, beforeOptional: true, afterCore: true });
    expect(
      await form
        .locator('[data-composer-step="1"] [data-publication-field]:visible')
        .evaluateAll((labels) =>
          labels
            .map((label) => (label as HTMLElement).dataset.publicationField)
            .filter((key) =>
              ["country", "has_building"].includes(key!),
            )
            .sort(),
        ),
    ).toEqual(core.sort());
    for (const key of core) await expect(field(page, key)).toBeVisible();
    await expect(control(page, "description")).toBeVisible();
    expect(
      await control(page, "description").evaluate(
        (input) =>
          !!(
            input.compareDocumentPosition(
              document.querySelector(".publication-optional-sections")!,
            ) & Node.DOCUMENT_POSITION_FOLLOWING
          ),
      ),
    ).toBe(true);
    await expect(
      form.locator("[data-publication-location] .location-picker"),
    ).toBeVisible();
    await expect(
      form.locator('[data-publication-group="Location"]'),
    ).toBeHidden();
    for (const key of [
      "living_area",
      "bedrooms",
      "bathrooms",
      "plot_area",
      "condition",
    ])
      await expect(field(page, key)).toBeVisible();
    for (const key of [
      "street",
      "house_number",
      "unit",
      "postal_code",
      "municipality",
      "latitude",
      "longitude",
    ])
      await expect(control(page, key)).toBeVisible();
    for (const key of [
      "jurisdiction",
      "price_basis",
      "location_precision",
      "full_address_public",
    ])
      await expect(control(page, key)).toBeHidden();
    await expect(
      form.locator('[data-publication-group="Industrial"]'),
    ).toBeHidden();
    const energy = form.locator('[data-publication-group="Energy"]');
    await expect(field(page, "energy_label")).toBeHidden();
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollHeight -
          [
            ...document.querySelectorAll(
              "[data-publication-location], [data-publication-pricing], [data-publication-details]",
            ),
          ].reduce(
            (height, section) =>
              height + section.getBoundingClientRect().height,
            0,
          ) -
          document
            .querySelector(".publication-recommended-fields")!
            .getBoundingClientRect().height,
      ),
    ).toBeLessThan(width === 390 ? 3000 : 2100);
    await page.evaluate(() => {
      if (document.activeElement instanceof HTMLElement)
        document.activeElement.blur();
      window.scrollTo({ top: 0, behavior: "instant" });
    });
    await page.screenshot({
      path: test.info().outputPath(`publication-editor-${width}.png`),
      fullPage: true,
    });
    await master.locator(":scope > summary").focus();
    await page.keyboard.press("Enter");
    await expect(master).toHaveAttribute("open");
    await expect(energy.locator("summary")).toBeVisible();
    await energy.locator("summary").focus();
    await page.keyboard.press("Enter");
    await expect(field(page, "energy_label")).toBeVisible();
    await energy.locator("summary").click();
    await expect(field(page, "energy_label")).toBeHidden();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollHeight -
          [
            ...document.querySelectorAll(
              "[data-publication-location], [data-publication-pricing], [data-publication-details]",
            ),
          ].reduce(
            (height, section) =>
              height + section.getBoundingClientRect().height,
            0,
          ) -
          document
            .querySelector(".publication-recommended-fields")!
            .getBoundingClientRect().height,
      ),
    ).toBeLessThan(width === 390 ? 4200 : 3000);
    await page.screenshot({
      path: test.info().outputPath(`publication-optional-${width}.png`),
      fullPage: true,
    });
  });
}

test("closed and inapplicable groups retain all values in FormData", async ({
  page,
}) => {
  await network(page);
  await page.goto("/dashboard/#editor");
  await fillContext(page, "industrial", "rent");
  const group = page.locator('[data-publication-group="Industrial"]');
  await openFieldGroup(page, "crane_capacity");
  await control(page, "crane_capacity").fill("8.5");
  await group.locator("summary").click();
  await chooseContext(page, "residential", "rent");
  await expect(group).toBeHidden();
  expect(
    await page
      .locator("#listing-form")
      .evaluate((form) =>
        new FormData(form as HTMLFormElement).get("crane_capacity"),
      ),
  ).toBe("8.5");
  await expect(control(page, "crane_capacity")).toBeEnabled();
  await chooseContext(page, "industrial", "rent");
  await expect(group).toBeVisible();
  await expect(group).not.toHaveAttribute("open");
  await openFieldGroup(page, "crane_capacity");
  await expect(control(page, "crane_capacity")).toHaveValue("8.5");
});

test("native custom validity opens the containing optional group before focusing its input", async ({
  page,
}) => {
  await network(page);
  await page.goto("/dashboard/#editor");
  await fillContext(page, "industrial", "sale");
  const group = page.locator('[data-publication-group="Industrial"]');
  await openFieldGroup(page, "crane_capacity");
  await control(page, "crane_capacity").fill("8.5");
  await group.locator("summary").click();
  const master = page.locator("details.publication-optional-sections");
  await master.locator(":scope > summary").click();
  await control(page, "crane_capacity").evaluate((input) =>
    (input as HTMLInputElement).setCustomValidity(
      "Review the measured height.",
    ),
  );
  await page.locator("#composer-next").click();
  await expect(master).toHaveAttribute("open");
  await expect(group).toHaveAttribute("open");
  await expect(control(page, "crane_capacity")).toBeVisible();
  await expect(control(page, "crane_capacity")).toBeFocused();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
});

test("required profile answers and tampered project/portfolio failures stay in the info step", async ({
  page,
}) => {
  const published = await network(page);
  await page.goto("/dashboard/#editor");
  await fillContext(page, "residential", "sale");
  for (const item of PUBLICATION_FIELDS.filter(
    (item) =>
      item.requiredByProfile &&
      ["country", "has_building", "price_mode", "offered_scope"].includes(
        item.key,
      ),
  )) {
    const input = control(page, item.key);
    const previous = await input.inputValue();
    await input.selectOption("");
    await page.locator("#composer-next").click();
    await expect(
      page.locator(".publication-error-summary[data-publication-error]"),
    ).toBeVisible();
    await expect(
      page.locator(".publication-error-summary[data-publication-error]"),
    ).not.toContainText("requires an explicit answer");
    await expect(page.locator("#choose-extension")).toBeHidden();
    await input.selectOption(previous);
  }
  for (const scope of ["project", "portfolio"]) {
    await expect(
      control(page, "offered_scope").locator(`option[value="${scope}"]`),
    ).toBeDisabled();
    await control(page, "offered_scope").evaluate((input, value) => {
      (input as HTMLSelectElement).value = value;
      input.dispatchEvent(new window.Event("change", { bubbles: true }));
    }, scope);
    await page.locator("#composer-next").click();
    await expect(
      page.locator(".publication-error-summary[data-publication-error]"),
    ).toBeVisible();
    await expect(page.locator("#choose-extension")).toBeHidden();
  }
  expect(published.size).toBe(0);
});

test("context requires explicit answers, focuses the missing choice, and never invokes a signer", async ({
  page,
}) => {
  const published = await network(page);
  await page.addInitScript(() => {
    Reflect.set(window, "contextSignCalls", 0);
    Reflect.set(window, "nostr", {
      getPublicKey: async () => {
        throw new Error("Context must not connect a signer");
      },
      signEvent: async () => {
        Reflect.set(
          window,
          "contextSignCalls",
          Reflect.get(window, "contextSignCalls") + 1,
        );
        throw new Error("Context must not sign");
      },
    });
  });
  await page.goto("/dashboard/#editor");
  await page.locator("#publication-context-next").click();
  await expect(page.locator('[data-context-transaction="sale"]')).toBeFocused();
  await page.locator('[data-context-transaction="rent"]').click();
  await page.locator("#publication-context-next").click();
  await expect(page.locator('[data-context-category="land"]')).toBeFocused();
  await page.locator('[data-context-category="industrial"]').click();
  await page.locator("#publication-context-next").click();
  await expect(page.locator("[data-subtype-picker]")).toBeFocused();
  await page.locator("[data-subtype-picker]").selectOption("__custom__");
  await page.locator("#publication-context-next").click();
  await expect(page.locator("[data-custom-subtype]")).toBeFocused();
  await expect(page.locator('[data-composer-step="1"]')).toBeHidden();
  await page.locator("[data-custom-subtype]").fill("Bespoke logistics campus");
  await page.locator("#publication-context-next").click();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
  expect(
    await page.evaluate(() => Reflect.get(window, "contextSignCalls")),
  ).toBe(0);
  expect(published.size).toBe(0);
});

for (const partial of ["transaction", "category", "custom"] as const) {
  test(`incomplete ${partial} context draft restores without inventing answers`, async ({
    page,
  }) => {
    const published = await network(page);
    await page.goto("/dashboard/#editor");
    if (partial !== "category")
      await page.locator('[data-context-transaction="rent"]').click();
    if (partial !== "transaction")
      await page.locator('[data-context-category="commercial"]').click();
    if (partial === "custom")
      await page.locator("[data-subtype-picker]").selectOption("__custom__");
    await page.locator("#save-draft").click();
    await expect(page.locator("#app-message")).toContainText("Draft saved");
    await page.reload();
    await page.locator("#restore-draft").click();
    await expect(control(page, "transaction")).toHaveValue(
      partial === "category" ? "" : "rent",
    );
    await expect(control(page, "category")).toHaveValue(
      partial === "transaction" ? "" : "commercial",
    );
    await expect(control(page, "propertyType")).toHaveValue("");
    await expect(page.locator('[data-composer-step="0"]')).toBeVisible();
    await page.locator("#publication-context-next").click();
    await expect(page.locator('[data-composer-step="1"]')).toBeHidden();
    expect(published.size).toBe(0);
  });
}

test("custom open-vocabulary subtype survives draft hydration and category changes", async ({
  page,
}) => {
  const published = await network(page);
  const custom = "Floating atelier / future-type";
  await page.goto("/dashboard/#editor");
  await page.locator('[data-context-category="commercial"]').click();
  await page.locator('[data-context-transaction="rent"]').click();
  await page.locator("[data-subtype-picker]").selectOption("__custom__");
  await page.locator("[data-custom-subtype]").fill(custom);
  await expect(page.locator("[data-custom-subtype]")).not.toHaveAttribute(
    "name",
  );
  await page.locator("#save-draft").click();
  await expect(page.locator("#app-message")).toContainText("Draft saved");
  await page.reload();
  await page.locator("#restore-draft").click();
  await expect(page.locator("#app-message")).toContainText(
    "Local draft restored",
  );
  if (await page.locator("#change-publication-context").isVisible())
    await page.locator("#change-publication-context").click();
  await expect(page.locator("[data-subtype-picker]")).toHaveValue("__custom__");
  await expect(page.locator("[data-custom-subtype]")).toHaveValue(custom);
  await page.locator('[data-context-category="residential"]').click();
  await expect(control(page, "propertyType")).toHaveValue(custom);
  await expect(page.locator("[data-context-review]")).toBeHidden();
  await page.locator("#publication-context-next").click();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
  expect(
    await page
      .locator("#listing-form")
      .evaluate((form) =>
        new FormData(form as HTMLFormElement).getAll("propertyType"),
      ),
  ).toEqual([custom]);
  expect(published.size).toBe(0);
});

test("cross-category context flags and retains the old subtype until explicitly replaced", async ({
  page,
}) => {
  const published = await network(page);
  await page.goto("/dashboard/#editor");
  await fillContext(page, "industrial", "sale");
  await openFieldGroup(page, "clear_height");
  await control(page, "clear_height").fill("8.5");
  await page.locator("#change-publication-context").click();
  await page.locator('[data-context-category="residential"]').click();
  await expect(control(page, "propertyType")).toHaveValue("warehouse");
  await expect(page.locator("[data-context-review]")).toBeVisible();
  await expect(page.locator("[data-context-review]")).toContainText(
    /preserved/i,
  );
  await expect(
    page.locator('[data-subtype-picker] option[value="warehouse"]'),
  ).toHaveCount(0);
  await page.locator("#publication-context-next").click();
  await expect(page.locator('[data-composer-step="0"]')).toBeVisible();
  await expect(page.locator("[data-subtype-picker]")).toBeFocused();
  await expect(control(page, "propertyType")).toHaveValue("warehouse");
  await page.locator("[data-subtype-picker]").selectOption("house");
  await page.locator("#publication-context-next").click();
  await expect(field(page, "clear_height")).toBeHidden();
  await expect(control(page, "clear_height")).toHaveValue("8.5");
  await expect(control(page, "title")).toHaveValue(
    "industrial sale browser draft",
  );
  await page.locator("#composer-next").click();
  await expect(
    page.locator('[data-publication-review][data-composer-step="2"]'),
  ).toBeVisible();
  expect(published.size).toBe(0);
});

test("returning through context retains details and acknowledged photo work", async ({
  page,
}) => {
  const published = await network(page);
  const secret = new Uint8Array(32).fill(29);
  const pubkey = getPublicKey(secret);
  await page.exposeFunction("profileTestSign", (template: EventTemplate) =>
    finalizeEvent(template, secret),
  );
  await page.goto("/dashboard/#editor");
  await fillContext(page, "residential", "sale");
  await openFieldGroup(page, "bedrooms");
  await control(page, "bedrooms").fill("3");
  await page.locator("#composer-next").click();
  await page.evaluate((pubkey) => {
    Reflect.set(window, "nostr", {
      getPublicKey: async () => pubkey,
      signEvent: (template: EventTemplate) =>
        Reflect.get(window, "profileTestSign")(template),
    });
  }, pubkey);
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect.poll(() => published.size).toBe(1);
  await expect(page.locator('[data-composer-step="3"]')).toBeVisible();
  await control(page, "images").fill("https://images.example/retained.webp");
  await page.locator("#composer-back").click();
  await page.locator("#change-publication-context").click();
  await expect(page.locator('[data-composer-step="0"]')).toBeVisible();
  await expect(control(page, "images")).toHaveValue(
    "https://images.example/retained.webp",
  );
  await page.locator("#publication-context-next").click();
  await expect(control(page, "title")).toHaveValue(
    "residential sale browser draft",
  );
  await openFieldGroup(page, "bedrooms");
  await expect(control(page, "bedrooms")).toHaveValue("3");
  await page.locator('[data-composer-go="3"]').click();
  await expect(control(page, "images")).toBeVisible();
  await expect(control(page, "images")).toHaveValue(
    "https://images.example/retained.webp",
  );
  expect(published.size).toBe(1);
});

for (const variant of [
  "legacy",
  "legacy-country",
  "current",
  "custom",
] as const) {
  const legacy = variant === "legacy" || variant === "legacy-country";
  test(`${variant} listing reopens unchanged and preserves original tag shapes`, async ({
    page,
  }) => {
    const secret = new Uint8Array(32).fill(23);
    const pubkey = getPublicKey(secret);
    const original = finalizeEvent(
      {
        kind: 30402,
        created_at: 1700000000,
        content: "An existing public listing.",
        tags: [
          ["d", "profile-edit"],
          ["title", "Existing browser listing"],
          ["location", "Utrecht"],
          ["status", "active"],
          ["published_at", "1690000000"],
          ["t", "real-estate"],
          ["x-future", "unknown", "extra", "shape"],
          ["x-future", "unknown", "extra", "shape"],
          ["image", "https://images.example/home.webp", "640x480"],
          ...(legacy
            ? [
                ["vastgoed_schema", "0.1"],
                ["country", variant === "legacy-country" ? "ZZ" : "NL"],
                ["transaction", "sale"],
                ["area", "0120.00"],
                ["area", "0120.00"],
                ["price", "250000.00", "EUR"],
              ]
            : [
                ["vastgoed-schema", PUBLICATION_VERSION],
                ["vastgoed-language", "en"],
                ["vastgoed", "category", "residential"],
                ["vastgoed", "transaction", "sale"],
                ["vastgoed", "country", "NL"],
                ["vastgoed", "jurisdiction", "NL"],
                ["vastgoed", "has_building", "true"],
                ["vastgoed", "price_mode", "on-request"],
                ...(variant === "custom"
                  ? [["vastgoed", "subtype", "Historical bespoke dwelling"]]
                  : []),
              ]),
        ],
      },
      secret,
    );
    const published = await network(page, [original]);
    await page.goto("/dashboard/");
    await page
      .locator('#npub-login [name="npub"]')
      .fill(nip19.npubEncode(pubkey));
    await page.locator("#npub-login button").click();
    await expect(page.locator(".client-status")).toHaveText("1 listing loaded");
    await page.locator("[data-edit]").click();
    await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
    await expect(page.locator('[data-composer-step="0"]')).toBeHidden();
    if (variant === "custom")
      await expect(control(page, "propertyType")).toHaveValue(
        "Historical bespoke dwelling",
      );
    await expect(control(page, "title")).toHaveValue(
      "Existing browser listing",
    );
    await expect(control(page, "country")).toHaveJSProperty(
      "tagName",
      "SELECT",
    );
    await expect(control(page, "country")).toHaveValue(
      variant === "legacy-country" ? "ZZ" : "NL",
    );
    if (variant === "legacy-country")
      await expect(
        control(page, "country").locator('option[value="ZZ"]'),
      ).toHaveText("ZZ");
    if (!legacy) {
      await expect(control(page, "currency")).toHaveValue("");
      await expect(control(page, "currency")).not.toHaveAttribute(
        "required",
        "",
      );
      await expect(control(page, "price")).toHaveValue("");
    }
    await page.locator("#composer-next").click();
    await expect(page.locator("#choose-extension")).toBeVisible();
    await page.exposeFunction("profileTestSign", (template: EventTemplate) =>
      finalizeEvent(template, secret),
    );
    await page.evaluate((pubkey) => {
      Reflect.set(window, "nostr", {
        getPublicKey: async () => pubkey,
        signEvent: (template: EventTemplate) =>
          Reflect.get(window, "profileTestSign")(template),
      });
    }, pubkey);
    await page.locator("#choose-extension").click();
    await page.locator("#publish-listing").click();
    await expect.poll(() => published.size).toBe(1);
    const unchanged = [...published.values()][0];
    // The publishing pipeline groups images last; their dimensions must survive.
    expect(unchanged.tags.filter(([key]) => key !== "image")).toEqual(
      original.tags.filter(([key]) => key !== "image"),
    );
    expect(unchanged.tags.filter(([key]) => key === "image")).toEqual(
      original.tags.filter(([key]) => key === "image"),
    );
    expect(unchanged.content).toBe(original.content);
    expect(unchanged.pubkey).toBe(original.pubkey);
    await page.locator("#composer-back").click();
    await control(page, "title").fill("Reviewed browser listing");
    await page.locator("#composer-next").click();
    await page.locator("#publish-listing").click();
    await expect.poll(() => published.size).toBe(2);
    const changed = [...published.values()][1];
    expect(
      changed.tags.filter(([key]) => !["title", "image"].includes(key)),
    ).toEqual(
      original.tags.filter(([key]) => !["title", "image"].includes(key)),
    );
    expect(changed.tags.filter(([key]) => key === "image")).toEqual(
      original.tags.filter(([key]) => key === "image"),
    );
    expect(changed.tags).toContainEqual(["title", "Reviewed browser listing"]);
  });
}
