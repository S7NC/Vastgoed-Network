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
const PUBLICATION_PRESETS = (
  ["land", "residential", "commercial", "industrial"] as const
).flatMap((category) =>
  ["sale", "rent"].map((transaction) => ({
    id: `${category}-${transaction}`,
    category,
    transaction,
  })),
);

const control = (page: Page, name: string) =>
  page.locator(`#listing-form [name="${name}"]`);
const field = (page: Page, key: string) =>
  page.locator(`#listing-form [data-publication-field="${key}"]`);
async function openFieldGroup(page: Page, key: string) {
  const group = page
    .locator("details.publication-fact-group")
    .filter({ has: page.locator(`[data-publication-field="${key}"]`) });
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
  await control(page, "category").selectOption(category);
  await control(page, "transaction").selectOption(transaction);
  await control(page, "country").fill("NL");
  await control(page, "jurisdiction").selectOption("NL");
  await control(page, "has_building").selectOption(
    category === "land" ? "false" : "true",
  );
  await control(page, "publicationLanguage").fill("en");
  await control(page, "price_mode").selectOption("on-request");
  await control(page, "title").fill(`${category} ${transaction} browser draft`);
  await control(page, "description").fill(
    "Public description for a local draft.",
  );
  await control(page, "location").fill("Utrecht");
}

for (const { id, category, transaction } of PUBLICATION_PRESETS) {
  test(`${id}: guest context visibility and local draft round-trip`, async ({
    page,
  }) => {
    const published = await network(page);
    await page.goto("/dashboard/#editor");
    await expect(page.locator("#listing-form")).toBeVisible();
    await expect(page.locator("#npub-login")).toBeHidden();
    await fillContext(page, category, transaction);

    for (const jurisdiction of ["NL", "BE-VLG", "BE-BRU", "BE-WAL"]) {
      await control(page, "country").fill(jurisdiction === "NL" ? "NL" : "BE");
      await control(page, "jurisdiction").selectOption(jurisdiction);
      // Check the whole registered form, including fields that must be hidden.
      const expected = PUBLICATION_FIELDS.filter(
        (item) =>
          (!item.categories || item.categories.includes(category)) &&
          (!item.transaction || item.transaction === transaction) &&
          (!item.jurisdictions || item.jurisdictions.includes(jurisdiction)),
      ).map((item) => item.key);
      await expect
        .poll(() =>
          page
            .locator("#listing-form [data-publication-field]:not([hidden])")
            .evaluateAll((labels) =>
              labels
                .map((label) => (label as HTMLElement).dataset.publicationField)
                .sort(),
            ),
        )
        .toEqual(expected.sort());
    }
    await control(page, "country").fill("NL");
    await control(page, "jurisdiction").selectOption("NL");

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
    await control(page, "category").selectOption(switchedCategory);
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
    await control(page, "category").selectOption(category);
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

test("subtype and explicit boolean answers update conditional controls", async ({
  page,
}) => {
  await network(page);
  await page.goto("/dashboard/#editor");
  await fillContext(page, "land", "sale");
  await openFieldGroup(page, "buildable_area");
  await expect(field(page, "buildable_area")).toBeVisible();
  await control(page, "propertyType").fill("building-land");
  await expect(field(page, "buildable_area")).toBeVisible();
  await expect(field(page, "agricultural_tenancy")).toBeHidden();
  await control(page, "propertyType").fill("agricultural");
  await expect(field(page, "buildable_area")).toBeHidden();
  await expect(field(page, "agricultural_tenancy")).toBeVisible();
  await control(page, "category").selectOption("industrial");
  await control(page, "propertyType").fill("cold-storage");
  await openFieldGroup(page, "temperature_min");
  await expect(field(page, "temperature_min")).toBeVisible();
  await control(page, "propertyType").fill("warehouse");
  await expect(field(page, "temperature_min")).toBeHidden();
  await control(page, "category").selectOption("residential");
  await openFieldGroup(page, "shared_facilities");
  await expect(field(page, "shared_facilities")).toBeVisible();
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
    await fillContext(page, "residential", "sale");
    const form = page.locator("#listing-form");
    const groups = form.locator("details.publication-fact-group");
    await expect(form.locator("[data-publication-field]")).toHaveCount(230);
    await expect(groups.locator("[required]")).toHaveCount(0);
    await expect(
      form.locator("details.publication-fact-group[open]"),
    ).toHaveCount(0);
    const core = [
      "category",
      "transaction",
      "country",
      "jurisdiction",
      "has_building",
      "subtype",
      "living_area",
      "bedrooms",
      "bathrooms",
      "latitude",
      "longitude",
      "location_precision",
      "price_basis",
      "price_mode",
      "offered_scope",
    ];
    expect(
      await form
        .locator(".form-grid")
        .first()
        .locator("[data-publication-field]")
        .evaluateAll((labels) =>
          labels
            .map((label) => (label as HTMLElement).dataset.publicationField)
            .sort(),
        ),
    ).toEqual(core.sort());
    for (const key of core) await expect(field(page, key)).toBeVisible();
    await expect(
      form.locator('[data-publication-group="Industrial"]'),
    ).toBeHidden();
    const energy = form.locator('[data-publication-group="Energy"]');
    await expect(field(page, "energy_label")).toBeHidden();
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
      await page.evaluate(() => document.documentElement.scrollHeight),
    ).toBeLessThan(8000);
    await page.screenshot({
      path: test.info().outputPath(`publication-editor-${width}.png`),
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
  await openFieldGroup(page, "clear_height");
  await control(page, "clear_height").fill("8.5");
  await group.locator("summary").click();
  await control(page, "category").selectOption("residential");
  await expect(group).toBeHidden();
  expect(
    await page
      .locator("#listing-form")
      .evaluate((form) =>
        new FormData(form as HTMLFormElement).get("clear_height"),
      ),
  ).toBe("8.5");
  await expect(control(page, "clear_height")).toBeEnabled();
  await control(page, "category").selectOption("industrial");
  await expect(group).toBeVisible();
  await expect(group).not.toHaveAttribute("open");
  await openFieldGroup(page, "clear_height");
  await expect(control(page, "clear_height")).toHaveValue("8.5");
});

test("native custom validity opens the containing optional group before focusing its input", async ({
  page,
}) => {
  await network(page);
  await page.goto("/dashboard/#editor");
  await fillContext(page, "industrial", "sale");
  const group = page.locator('[data-publication-group="Industrial"]');
  await openFieldGroup(page, "clear_height");
  await control(page, "clear_height").fill("8.5");
  await group.locator("summary").click();
  await control(page, "clear_height").evaluate((input) =>
    (input as HTMLInputElement).setCustomValidity(
      "Review the measured height.",
    ),
  );
  await page.locator("#composer-next").click();
  await expect(group).toHaveAttribute("open");
  await expect(control(page, "clear_height")).toBeVisible();
  await expect(control(page, "clear_height")).toBeFocused();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
});

test("required profile answers and project/portfolio failures stay in the info step", async ({
  page,
}) => {
  const published = await network(page);
  await page.goto("/dashboard/#editor");
  await fillContext(page, "residential", "sale");
  for (const item of PUBLICATION_FIELDS.filter(
    (item) => item.requiredByProfile,
  )) {
    const input = control(page, item.key);
    const previous = await input.inputValue();
    if (item.options || item.type === "boolean") await input.selectOption("");
    else await input.fill("");
    await page.locator("#composer-next").click();
    await expect(page.locator("#app-message")).toContainText(
      `${item.key} requires an explicit answer`,
    );
    await expect(page.locator("#choose-extension")).toBeHidden();
    if (item.options || item.type === "boolean")
      await input.selectOption(previous);
    else await input.fill(previous);
  }
  for (const scope of ["project", "portfolio"]) {
    await control(page, "offered_scope").selectOption(scope);
    await page.locator("#composer-next").click();
    await expect(page.locator("#app-message")).toContainText(
      "Project/portfolio authoring is unavailable",
    );
    await expect(page.locator("#choose-extension")).toBeHidden();
  }
  expect(published.size).toBe(0);
});

for (const legacy of [false, true]) {
  test(`${legacy ? "legacy" : "0.2 on-request"} listing reopens unchanged and preserves original tag shapes`, async ({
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
                ["country", "NL"],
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
    await expect(control(page, "title")).toHaveValue(
      "Existing browser listing",
    );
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
