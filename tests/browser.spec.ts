import { expect, test, type Page } from "@playwright/test";
import { createHash } from "node:crypto";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  matchFilter,
  nip19,
  verifyEvent,
  type Event,
  type EventTemplate,
  type Filter,
} from "nostr-tools";

async function mockNetwork(page: Page, connected = false) {
  const secret = generateSecretKey();
  const pubkey = getPublicKey(secret);
  const fixtures: Event[] = [
    finalizeEvent(
      {
        kind: 0,
        created_at: 1700000000,
        tags: [],
        content: JSON.stringify({ name: "Browser Publisher" }),
      },
      secret,
    ),
  ];
  const published = new Map<string, Event>();
  const relayPublications: string[] = [];
  const controls = { rejectAcknowledgements: false };
  const requests: Filter[] = [];
  const currentReads = new Set<string>();
  const relayFixtures = new Map<string, Event[]>();
  const relayRequests: { relay: string; filter: Filter }[] = [];

  // Never contact public relays, tile servers, or other external HTTP services.
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin ===
    new URL(test.info().project.use.baseURL!).origin
      ? route.continue()
      : route.abort(),
  );
  // A RegExp matches the actual wss: URL, without glob slash ambiguity.
  await page.routeWebSocket(/^wss:\/\//, (socket) => {
    socket.onMessage((raw) => {
      const [type, value, ...filters] = JSON.parse(String(raw));
      if (type === "REQ") {
        const sent = new Set<string>();
        for (const filter of filters as Filter[]) {
          requests.push(filter);
          const relay = socket.url().replace(/\/$/, "");
          relayRequests.push({ relay, filter });
          const matches = [
            ...fixtures,
            ...(relayFixtures.get(relay) ?? []),
            ...published.values(),
          ]
            .filter((event) => matchFilter(filter, event))
            .sort(
              (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
            )
            .slice(0, filter.limit ?? Infinity);
          for (const event of matches) {
            if (!sent.has(event.id)) {
              if (
                filter.kinds?.includes(30402) &&
                filter.authors?.length &&
                filter["#d"]?.length
              )
                currentReads.add(event.id);
              socket.send(JSON.stringify(["EVENT", value, event]));
              sent.add(event.id);
            }
          }
        }
        socket.send(JSON.stringify(["EOSE", value]));
      } else if (type === "EVENT") {
        relayPublications.push(socket.url().replace(/\/$/, ""));
        const event = value as Event;
        const valid = verifyEvent(event);
        if (valid) published.set(event.id, event);
        socket.send(
          JSON.stringify([
            "OK",
            event.id,
            valid && !controls.rejectAcknowledgements,
            controls.rejectAcknowledgements
              ? "simulated lost acknowledgement"
              : valid
                ? ""
                : "invalid signature",
          ]),
        );
      }
    });
  });

  if (connected) {
    await page.exposeFunction("nostrSign", (template: EventTemplate) =>
      finalizeEvent(template, secret),
    );
    await page.addInitScript((key) => {
      const browser = window as unknown as {
        nostr: {
          getPublicKey(): Promise<string>;
          signEvent(template: EventTemplate): Promise<Event>;
        };
        nostrSign(template: EventTemplate): Promise<Event>;
      };
      browser.nostr = {
        getPublicKey: async () => key,
        signEvent: (template) => browser.nostrSign(template),
      };
    }, pubkey);
  }

  return {
    fixtures,
    published,
    requests,
    currentReads,
    secret,
    pubkey,
    controls,
    relayFixtures,
    relayRequests,
    relayPublications,
  };
}

async function connectDashboard(page: Page) {
  await page.goto("/?page=dashboard");
  await page.locator(".client-account-name").waitFor({ state: "attached" });
  if (await page.locator("#dashboard-connect").isVisible())
    await page.locator("#dashboard-connect").click();
  await expect(page.locator(".client-account-name")).toHaveText(
    "Browser Publisher",
  );
  await expect(page.locator(".client-status")).toHaveText(
    /^\d+ listings? loaded$/,
  );
  await expect(
    page.getByRole("heading", { name: "My Listings", exact: true }).first(),
  ).toBeVisible();
}

async function openFieldGroup(page: Page, name: string) {
  const control = page.locator(`#listing-form [name="${name}"]`);
  const master = control.locator(
    "xpath=ancestor::details[contains(@class, 'publication-optional-sections')]",
  );
  if (
    (await master.count()) &&
    !(await master.evaluate((element: HTMLDetailsElement) => element.open))
  )
    await master.locator(":scope > summary").click();
  if (
    await control.evaluate((element) => {
      const details = element.closest("details");
      return details && !details.open;
    })
  )
    await control
      .locator("xpath=ancestor::details[1]")
      .locator(":scope > summary")
      .click();
}

async function fillPublicationContext(page: Page) {
  const form = page.locator("#listing-form");
  await form.locator('[data-context-transaction="sale"]').click();
  await form.locator('[data-context-category="residential"]').click();
  await form.locator("[data-subtype-picker]").selectOption("house");
  await page.locator("#publication-context-next").click();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
  await form.locator('[name="country"]').selectOption("NL");
  await form.locator('[name="has_building"]').selectOption("true");
  await openFieldGroup(page, "area");
  await form.locator('[name="area"]').fill("120");
  await form.locator("[data-publication-language]").selectOption("en");
  await form.locator('[name="price_mode"]').selectOption("on-request");
}

function seedOwnerListing(network: Awaited<ReturnType<typeof mockNetwork>>) {
  const { fixtures, relayFixtures, secret } = network;
  fixtures.push(
    finalizeEvent(
      {
        kind: 0,
        created_at: 1699999999,
        tags: [],
        content: JSON.stringify({ name: "Old publisher" }),
      },
      secret,
    ),
    finalizeEvent(
      {
        kind: 10002,
        created_at: 1699999999,
        tags: [["r", "wss://stale.example", "write"]],
        content: "",
      },
      secret,
    ),
    finalizeEvent(
      {
        kind: 10002,
        created_at: 1700000000,
        tags: [
          ["r", "wss://owner.example", "write"],
          ["r", "wss://read.example", "read"],
        ],
        content: "",
      },
      secret,
    ),
  );
  const listing = finalizeEvent(
    {
      kind: 30402,
      created_at: 1700000000,
      tags: [
        ["d", "owner-only-home"],
        ["title", "Owner relay house"],
        ["location", "Delft"],
        ["price", "325000", "EUR"],
        ["custom", "preserve me"],
      ],
      content: "Existing home from another Nostr client.",
    },
    secret,
  );
  relayFixtures.set("wss://owner.example", [listing]);
  return listing;
}

test("anonymous dashboard offers a separate private-key or read-only sign-in dialog", async ({
  page,
}) => {
  await mockNetwork(page);
  await page.goto("/?page=dashboard");
  await expect(
    page.getByRole("heading", { name: "Your listings. Your identity." }),
  ).toBeVisible();
  await expect(page.locator("#listing-form")).toBeHidden();
  await page.locator("#dashboard-connect").click();
  const dialog = page.locator("#auth-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveJSProperty("open", true);
  await expect(dialog.locator('[name="nsec"]')).toHaveAttribute(
    "type",
    "password",
  );
  await expect(dialog.locator("#auth-public-login")).toBeVisible();
  await expect(page.locator('#npub-login [name="nsec"]')).toHaveCount(0);
  await dialog.locator("[data-auth-cancel]").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-identity]")).toHaveText("Not connected");
});

test("signed listing is acknowledged and a second edit preserves its address", async ({
  page,
}) => {
  const { published, pubkey } = await mockNetwork(page, true);
  await connectDashboard(page);
  await page.getByRole("link", { name: "New Listing", exact: true }).click();
  const form = page.locator("#listing-form");
  await fillPublicationContext(page);
  await form.getByLabel("Title", { exact: true }).fill("Canal house");
  await form
    .locator('[name="location"]')
    .fill("Utrecht, Netherlands");
  await form
    .getByLabel("Description / public contact details")
    .fill("A sunny home. Contact the publisher.");
  await expect(form.locator('[name="currency"]')).toHaveValue("EUR");
  await page.locator("#composer-next").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "1/1 relays acknowledged.",
  );
  expect(published.size).toBe(1);
  const original = [...published.values()][0];
  expect(verifyEvent(original)).toBe(true);
  expect(original.pubkey).toBe(pubkey);
  expect(original.kind).toBe(30402);
  expect(original.tags).toContainEqual(["t", "real-estate"]);
  expect(original.tags).toContainEqual(["vastgoed-schema", "0.2.0-draft"]);
  expect(original.tags).toContainEqual(["vastgoed-language", "en"]);
  for (const [field, value] of Object.entries({
    category: "residential",
    transaction: "sale",
    country: "NL",
    jurisdiction: "NL",
    has_building: "true",
    subtype: "house",
    living_area: "120",
    price_mode: "on-request",
  }))
    expect(original.tags).toContainEqual(["vastgoed", field, value]);
  const identifier = original.tags.find(([name]) => name === "d");
  expect(identifier?.[1]).toBeTruthy();
  expect(original.content).toBe("A sunny home. Contact the publisher.");

  await page.getByRole("button", { name: "Refresh from relays" }).click();
  await expect(page.locator(".client-status")).toHaveText("1 listing loaded");
  await expect(page).toHaveURL(/#editor$/);
  await page.getByRole("link", { name: "My Listings", exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
  await page
    .getByRole("button", { name: "Change property type", exact: true })
    .click();
  await expect(page.locator('[data-composer-step="0"]')).toBeVisible();
  await expect(form.locator("[data-subtype-picker]")).toHaveValue("house");
  await page.locator("#publication-context-next").click();
  await expect(
    page.getByRole("heading", { name: "Tell us about the property" }),
  ).toBeVisible();
  await expect(form.getByLabel("Title", { exact: true })).toHaveValue(
    "Canal house",
  );
  await form.getByLabel("Title", { exact: true }).fill("Updated canal house");
  await page.locator("#composer-next").click();
  await page.locator("#publish-listing").click();
  await expect.poll(() => published.size).toBe(2);
  await expect(page.locator("#app-message")).toContainText(
    "1/1 relays acknowledged.",
  );
  const updated = [...published.values()][1];
  expect(verifyEvent(updated)).toBe(true);
  expect(updated.kind).toBe(30402);
  expect(updated.tags).toContainEqual(identifier);
  expect(updated.tags).toContainEqual(["t", "real-estate"]);
  expect(updated.tags).toContainEqual(["title", "Updated canal house"]);
  expect(updated.created_at).toBeGreaterThan(original.created_at);
});

test("local draft survives a reload and restores without publishing", async ({
  page,
}) => {
  const { published } = await mockNetwork(page, true);
  await connectDashboard(page);
  await page.getByRole("link", { name: "New Listing", exact: true }).click();
  const form = page.locator("#listing-form");
  await fillPublicationContext(page);
  await form.getByLabel("Title", { exact: true }).fill("Device-only draft");
  await form.locator('[name="location"]').fill("Rotterdam");
  await form
    .getByLabel("Description / public contact details")
    .fill("Draft description");
  await form.getByRole("button", { name: "Save local draft" }).click();
  await expect(page.locator("#app-message")).toHaveText(
    "Draft saved on this browser only.",
  );
  await connectDashboard(page);
  await page.getByRole("link", { name: "New Listing", exact: true }).click();
  await expect(form.getByLabel("Title", { exact: true })).toHaveValue("");
  await form.getByRole("button", { name: "Restore local draft" }).click();
  await expect(page.locator("#app-message")).toHaveText(
    "Local draft restored. Review before publishing.",
  );
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
  await expect(form.getByLabel("Title", { exact: true })).toHaveValue(
    "Device-only draft",
  );
  await expect(form.locator('[name="location"]')).toHaveValue(
    "Rotterdam",
  );
  await expect(
    form.getByLabel("Description / public contact details"),
  ).toHaveValue("Draft description");
  await expect(form.locator('[name="currency"]')).toHaveValue("EUR");
  for (const [field, value] of Object.entries({
    category: "residential",
    transaction: "sale",
    country: "NL",
    jurisdiction: "NL",
    has_building: "true",
    propertyType: "house",
    area: "120",
    publicationLanguage: "en",
    price_mode: "on-request",
  }))
    await expect(form.locator(`[name="${field}"]`)).toHaveValue(value);
  expect(published.size).toBe(0);
});

test("a lost acknowledgement keeps the listing address stable on resubmission", async ({
  page,
}) => {
  const { published, controls } = await mockNetwork(page, true);
  await connectDashboard(page);
  await page.getByRole("link", { name: "New Listing", exact: true }).click();
  const form = page.locator("#listing-form");
  await fillPublicationContext(page);
  await form.getByLabel("Title", { exact: true }).fill("Retry house");
  await form.locator('[name="location"]').fill("Utrecht");
  await form
    .getByLabel("Description / public contact details")
    .fill("A public listing.");
  controls.rejectAcknowledgements = true;
  await page.locator("#composer-next").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "No relay acknowledged",
  );
  await expect(page.locator("#retry-publish")).toBeVisible();
  await expect(page.locator(".client-property-row")).toHaveCount(0);
  const original = [...published.values()][0];
  controls.rejectAcknowledgements = false;
  await page.locator("#composer-back").click();
  await form.getByLabel("Title", { exact: true }).fill("Retry house updated");
  await page.locator("#composer-next").click();
  await form.getByRole("button", { name: "Retry signed listing" }).click();
  await expect(page.locator("#app-message")).toContainText(
    "1/1 relays acknowledged",
  );
  expect(published.size).toBe(1);
  expect([...published.values()][0].id).toBe(original.id);
  await page.locator("#composer-back").click();
  await expect(form.getByLabel("Title", { exact: true })).toHaveValue(
    "Retry house updated",
  );
});

test("profile publication preserves metadata outside the editor", async ({
  page,
}) => {
  const { fixtures, secret, published } = await mockNetwork(page, true);
  fixtures[0] = finalizeEvent(
    {
      kind: 0,
      created_at: 1700000000,
      tags: [],
      content: JSON.stringify({
        name: "Browser Publisher",
        nip05: "agent@example.com",
        lud16: "tips@example.com",
        custom: { preserved: true },
      }),
    },
    secret,
  );
  await connectDashboard(page);
  await page.getByRole("link", { name: "Profile", exact: true }).click();
  await page.locator('#profile-form [name="name"]').fill("Updated publisher");
  await page.getByRole("button", { name: "Sign profile update" }).click();
  await expect(page.locator("#app-message")).toContainText(
    "1/1 relays acknowledged",
  );
  const update = [...published.values()][0];
  expect(update.kind).toBe(0);
  expect(JSON.parse(update.content)).toMatchObject({
    name: "Updated publisher",
    nip05: "agent@example.com",
    lud16: "tips@example.com",
    custom: { preserved: true },
  });
});

test("Blossom upload signs the re-encoded image hash and adds its public URL", async ({
  page,
}) => {
  const { pubkey, published, requests, currentReads } = await mockNetwork(
    page,
    true,
  );
  let uploaded = false;
  let uploadedUrl = "";
  await page.route("https://blossom.vastgoed.net/upload", async (route) => {
    const request = route.request();
    const body = request.postDataBuffer()!;
    const hash = createHash("sha256").update(body).digest("hex");
    expect(request.method()).toBe("PUT");
    expect(request.headers()["x-sha-256"]).toBe(hash);
    const encoded = request.headers().authorization.replace(/^Nostr /, "");
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    const auth = JSON.parse(Buffer.from(encoded, "base64url").toString());
    expect(Buffer.from(JSON.stringify(auth)).toString("base64url")).toBe(
      encoded,
    );
    expect(verifyEvent(auth)).toBe(true);
    expect(auth.pubkey).toBe(pubkey);
    expect(auth.kind).toBe(24242);
    expect(auth.tags).toContainEqual(["x", hash]);
    expect(auth.tags).toContainEqual(["t", "upload"]);
    expect(auth.tags).toContainEqual(["server", "blossom.vastgoed.net"]);
    expect(
      Number(auth.tags.find(([name]: string[]) => name === "expiration")?.[1]),
    ).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(request.headers()["content-type"]).toBe("image/webp");
    expect(request.headers().cookie).toBeUndefined();
    const current = [...published.values()]
      .filter((event) => event.kind === 30402 && event.pubkey === pubkey)
      .sort(
        (a, b) => b.created_at - a.created_at || a.id.localeCompare(b.id),
      )[0];
    expect(current).toBeDefined();
    expect(
      currentReads.has(current.id),
      "pending registration must be read back before PUT",
    ).toBe(true);
    const pending = current.tags.filter(
      ([name]) => name === "vastgoed-pending-media",
    );
    expect(pending).toHaveLength(1);
    expect(pending[0]).toHaveLength(4);
    expect(pending[0].slice(0, 3)).toEqual([
      "vastgoed-pending-media",
      hash,
      "image/webp",
    ]);
    expect(Number(pending[0][3])).toBeGreaterThan(
      Math.floor(Date.now() / 1000),
    );
    expect(current.tags.some(([name]) => name === "image")).toBe(false);
    expect(
      requests.some(
        (filter) =>
          filter.kinds?.includes(30402) &&
          filter.authors?.includes(pubkey) &&
          filter["#d"]?.includes(
            current.tags.find(([name]) => name === "d")![1],
          ),
      ),
    ).toBe(true);
    expect(published.size).toBe(2);
    uploadedUrl = `https://blossom.vastgoed.net/${hash}.webp`;
    uploaded = true;
    await route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({
        sha256: hash,
        url: `https://blossom.vastgoed.net/${hash}.webp`,
        type: "image/webp",
        size: body.length,
        uploaded: Math.floor(Date.now() / 1000),
      }),
    });
  });
  await connectDashboard(page);
  await page.getByRole("link", { name: "New Listing", exact: true }).click();
  await fillPublicationContext(page);
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 20;
    canvas.height = 20;
    canvas.getContext("2d")!.fillRect(0, 0, 20, 20);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.locator("#image-upload").setInputFiles({
    name: "property.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  expect(uploaded).toBe(false);
  await page.locator('#listing-form [name="title"]').fill("Photo listing");
  await page.locator('#listing-form [name="location"]').fill("Utrecht");
  await page
    .locator('#listing-form [name="description"]')
    .fill("Public description");
  await page.locator("#composer-next").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#upload-queued-photos")).toBeEnabled();
  await page.locator("#upload-queued-photos").click();
  await expect(page.locator("#app-message")).toContainText(
    "Photograph uploaded.",
  );
  expect(uploaded).toBe(true);
  await expect(page.locator('#listing-form [name="images"]')).toHaveValue(
    /^https:\/\/blossom.vastgoed.net\/[a-f0-9]{64}\.webp$/,
  );
  expect(published.size).toBe(2);
  await page.locator("#publish-listing").click();
  await expect.poll(() => published.size).toBe(3);
  const final = [...published.values()][2];
  expect(final.tags).toContainEqual(["image", uploadedUrl]);
  expect(final.tags.some(([name]) => name === "vastgoed-pending-media")).toBe(
    false,
  );
});

test("search discovers signed fixtures, filters locally, and escapes listing titles", async ({
  page,
}) => {
  const { fixtures, secret, requests } = await mockNetwork(page);
  const unsafeTitle =
    '<img src=x onerror="window.__listingXss=true"> Canal apartment';
  for (const [identifier, title, location] of [
    ["canal", unsafeTitle, "Amsterdam"],
    ["garden", "Garden house", "Rotterdam"],
  ]) {
    fixtures.push(
      finalizeEvent(
        {
          kind: 30402,
          created_at: 1700000000,
          content: "A signed property fixture",
          tags: [
            ["d", identifier],
            ["t", "real-estate"],
            ["title", title],
            ["location", location],
          ],
        },
        secret,
      ),
    );
  }
  await page.goto("/search/");
  await expect(page.locator("#result-count")).toHaveText(
    "2 matching properties / 2 active properties loaded",
  );
  await expect(page.locator(".property-card")).toHaveCount(2);
  await expect(
    page.getByRole("heading", { name: unsafeTitle, exact: true }),
  ).toBeVisible();
  await expect(page.locator(".property-card h3 img")).toHaveCount(0);
  expect(
    await page.evaluate(() => Reflect.get(window, "__listingXss")),
  ).toBeUndefined();
  const requestCount = requests.length;
  await page.getByRole("searchbox", { name: "Place or region", exact: true }).fill("Amsterdam");
  await page.getByRole("button", { name: "Apply filters" }).click();
  await expect(page.locator(".property-card")).toHaveCount(1);
  await expect(page.locator("#result-count")).toHaveText(
    "1 matching properties / 2 active properties loaded",
  );
  await expect(page.locator(".property-card h3")).toHaveText(unsafeTitle);
  expect(requests.length).toBe(requestCount);
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(page.locator(".property-card")).toHaveCount(2);
});

test("mobile search and connected dashboard have no horizontal overflow", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockNetwork(page, true);
  await page.goto("/search/");
  await expect(page.locator("#result-count")).toHaveText(
    "0 matching properties / 0 active properties loaded",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await connectDashboard(page);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(page.locator("#client-menu")).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await page.getByRole("link", { name: "Profile", exact: true }).click();
  await expect(page.locator("#client-menu")).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(page.locator("#profile-form")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
});

test("npub login discovers an untagged own-relay listing but cannot sign edits", async ({
  page,
}) => {
  const network = await mockNetwork(page);
  const original = seedOwnerListing(network);
  network.relayFixtures.set("wss://relay.vastgoed.net", [original]);
  await page.goto("/dashboard/");
  expect(
    await page.evaluate(() => Reflect.get(window, "nostr")),
  ).toBeUndefined();
  await page
    .locator('#npub-login [name="npub"]')
    .fill(nip19.npubEncode(network.pubkey));
  await page.getByRole("button", { name: "Load my listings" }).click();
  await expect(page.locator(".client-account-name")).toHaveText(
    "Browser Publisher",
  );
  await expect(page.locator(".client-status")).toHaveText("1 listing loaded");
  await expect(page.locator('[data-client-view="listings"]')).toBeVisible();
  await expect(page.locator(".client-property-row")).toContainText(
    "Owner relay house",
  );
  expect(
    original.tags.some(([name]) => name === "t" || name === "vastgoed_schema"),
  ).toBe(false);
  expect(network.relayRequests).toContainEqual({
    relay: "wss://relay.vastgoed.net",
    filter: { authors: [network.pubkey], kinds: [30402], limit: 300 },
  });
  expect(
    network.relayRequests.some(
      ({ relay }) =>
        relay === "wss://read.example" || relay === "wss://stale.example",
    ),
  ).toBe(false);
  await expect(page.locator(".search-hero")).toBeHidden();
  await page.screenshot({
    path: test.info().outputPath("dashboard-desktop.png"),
    fullPage: true,
  });
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const form = page.locator("#listing-form");
  await expect(form).toBeVisible();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
  await expect(form.getByLabel("Title", { exact: true })).toHaveValue(
    "Owner relay house",
  );
  await expect(page.locator("#generate-listing-key")).toBeDisabled();
  await expect(form.locator('[name="location"]')).toHaveValue(
    "Delft",
  );
  await expect(
    form.getByLabel("Description / public contact details"),
  ).toHaveValue(original.content);
  await form.getByLabel("Title", { exact: true }).fill("Unsigned owner edit");
  await form.getByRole("button", { name: "Save local draft" }).click();
  await expect(page.locator("#app-message")).toHaveText(
    "Draft saved on this browser only.",
  );
  await page.getByRole("link", { name: "New Listing", exact: true }).click();
  await form.getByRole("button", { name: "Restore local draft" }).click();
  await expect(
    page.getByRole("heading", { name: "Edit property", exact: true }),
  ).toBeVisible();
  await expect(form.getByLabel("Title", { exact: true })).toHaveValue(
    "Unsigned owner edit",
  );
  await page.locator("#composer-next").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText("Install a NIP-07");
  expect(network.published.size).toBe(0);
});

test("extension signs an own-relay edit with its original address", async ({
  page,
}) => {
  const network = await mockNetwork(page, true);
  const seeded = seedOwnerListing(network);
  const original = finalizeEvent(
    {
      ...seeded,
      tags: [
        ...seeded.tags,
        ["vastgoed_schema", "0.1"],
        ["published_at", "0"],
        ["image", "https://blossom.vastgoed.net/existing.webp", "640x480"],
        ["t", "waterfront"],
      ],
    },
    network.secret,
  );
  network.relayFixtures.set("wss://relay.vastgoed.net", [original]);
  await connectDashboard(page);
  await expect(page.locator(".client-property-row")).toHaveCount(1);
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const form = page.locator("#listing-form");
  await expect(form.getByLabel("Title", { exact: true })).toHaveValue(
    "Owner relay house",
  );
  await form
    .getByLabel("Title", { exact: true })
    .fill("Updated owner relay house");
  await page.locator("#composer-next").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "1/1 relays acknowledged",
  );
  expect(network.published.size).toBe(1);
  const updated = [...network.published.values()][0];
  expect(verifyEvent(updated)).toBe(true);
  expect(updated.pubkey).toBe(original.pubkey);
  expect(updated.kind).toBe(30402);
  expect(updated.tags).toContainEqual(
    original.tags.find(([name]) => name === "d"),
  );
  expect(updated.tags).toContainEqual(["custom", "preserve me"]);
  expect(updated.tags).toContainEqual(["vastgoed_schema", "0.1"]);
  expect(updated.tags.some(([name]) => name === "vastgoed-schema")).toBe(false);
  expect(updated.tags).toContainEqual(["published_at", "0"]);
  expect(updated.tags).toContainEqual([
    "image",
    "https://blossom.vastgoed.net/existing.webp",
    "640x480",
  ]);
  expect(updated.tags).toContainEqual(["t", "waterfront"]);
  expect(updated.tags).toContainEqual(["title", "Updated owner relay house"]);
  expect(updated.created_at).toBeGreaterThan(original.created_at);
  expect(updated.content).toBe(original.content);
  expect(network.relayPublications).toEqual(["wss://relay.vastgoed.net"]);
  await page.locator("#publish-listing").click();
  await expect.poll(() => network.published.size).toBe(2);
  const photoUpdate = [...network.published.values()][1];
  expect(photoUpdate.pubkey).toBe(original.pubkey);
  for (const tag of ["d", "published_at", "image", "custom"])
    expect(photoUpdate.tags).toContainEqual(
      original.tags.find(([name]) => name === tag),
    );
  expect(photoUpdate.tags).toContainEqual(["t", "waterfront"]);
  const ownerMetadata = network.relayRequests.filter(({ relay }) => relay === "wss://owner.example");
  expect(ownerMetadata.length).toBeGreaterThan(0);
  for (const { filter } of ownerMetadata) expect(filter.kinds).toEqual([0]);
  for (const { relay, filter } of network.relayRequests)
    if (filter.kinds?.some((kind) => kind === 30402 || kind === 5))
      expect(relay).toBe("wss://relay.vastgoed.net");
  expect(
    network.relayRequests.some(
      ({ relay }) =>
        relay === "wss://read.example" || relay === "wss://stale.example",
    ),
  ).toBe(false);
});

test("direct profile hash, browser back, and disconnect reset the workspace", async ({
  page,
}) => {
  await mockNetwork(page, true);
  await page.goto("/?page=dashboard#profile");
  await page.locator("#dashboard-connect").click();
  await expect(page.locator(".client-status")).toHaveText("0 listings loaded");
  await expect(page.locator("#profile-form")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Profile", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await page.getByRole("link", { name: "New Listing", exact: true }).click();
  await expect(page.locator("#listing-form")).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/#profile$/);
  await expect(page.locator("#profile-form")).toBeVisible();
  await expect(page.locator("#listing-form")).toBeHidden();
  await page
    .getByRole("button", { name: "Log out", exact: true })
    .click();
  await expect(page.locator(".client-account-name")).toHaveText(
    "Not connected",
  );
  await expect(page.locator("[data-identity]")).toHaveText("Not connected");
  await expect(page.locator("#npub-login")).toBeVisible();
  await expect(page.locator("#profile-form")).toBeHidden();
  await expect(page.locator("#listing-form")).toBeHidden();
  expect(
    await page.evaluate(() => sessionStorage.getItem("vastgoed-pubkey")),
  ).toBeNull();
});

test("invalid npub and nsec login are rejected without relay queries or publication", async ({
  page,
}) => {
  const { secret, requests, published } = await mockNetwork(page);
  await page.goto("/?page=dashboard");
  const requestCount = requests.length;
  for (const [value, error] of [
    ["npub1invalid", "Enter a valid public npub. Never enter a private key."],
    [
      nip19.nsecEncode(secret),
      "Enter a public npub, not an nsec or another Nostr identifier.",
    ],
  ]) {
    await page.locator('#npub-login [name="npub"]').fill(value);
    await page.getByRole("button", { name: "Load my listings" }).click();
    await expect(page.locator("#app-message")).toHaveText(error);
    await expect(page.locator(".client-account-name")).toHaveText(
      "Not connected",
    );
    expect(requests.length).toBe(requestCount);
    expect(published.size).toBe(0);
  }
});

test("external-only listings stay hidden in dashboard and detail despite NIP-65 and hints", async ({
  page,
}) => {
  const network = await mockNetwork(page);
  seedOwnerListing(network);
  await page.goto("/dashboard/");
  await page
    .locator('#npub-login [name="npub"]')
    .fill(nip19.npubEncode(network.pubkey));
  await page.getByRole("button", { name: "Load my listings" }).click();
  await expect(page.locator(".client-status")).toHaveText("0 listings loaded");
  await expect(page.locator(".client-property-row")).toHaveCount(0);
  const address = nip19.naddrEncode({
    kind: 30402,
    pubkey: network.pubkey,
    identifier: "owner-only-home",
    relays: ["wss://owner.example"],
  });
  await page.goto(`/?page=listing&address=${address}`);
  await expect(page.locator("#app-message")).toContainText(
    "not found on relay.vastgoed.net",
  );
  await expect(
    page.getByRole("heading", { name: "Owner relay house", exact: true }),
  ).toHaveCount(0);
  expect(network.relayRequests).toContainEqual({
    relay: "wss://relay.vastgoed.net",
    filter: {
      kinds: [30402],
      authors: [network.pubkey],
      "#d": ["owner-only-home"],
      limit: 20,
    },
  });
  expect(
    network.relayRequests
      .filter(({ filter }) =>
        filter.kinds?.some((kind) => kind === 30402 || kind === 5),
      )
      .every(({ relay }) => relay === "wss://relay.vastgoed.net"),
  ).toBe(true);
});

test("an extension with a different key cannot publish edits for a supplied npub", async ({
  page,
}) => {
  const network = await mockNetwork(page, true);
  const ownerSecret = generateSecretKey();
  const owner = getPublicKey(ownerSecret);
  network.fixtures.push(
    finalizeEvent(
      {
        kind: 30402,
        created_at: 1700000000,
        tags: [
          ["d", "another-owner"],
          ["title", "Another owner house"],
          ["location", "Brussels"],
          ["price", "250000", "EUR"],
        ],
        content: "Public property owned by another key.",
      },
      ownerSecret,
    ),
  );
  await page.goto("/dashboard/");
  await page.locator('#npub-login [name="npub"]').fill(nip19.npubEncode(owner));
  await page.getByRole("button", { name: "Load my listings" }).click();
  await expect(page.locator(".client-status")).toHaveText("1 listing loaded");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.locator("#composer-next").click();
  await page
    .getByRole("button", { name: "Use browser extension", exact: true })
    .click();
  await expect(page.locator("#app-message")).toContainText(
    "An existing listing must keep its original publishing identity.",
  );
  expect(network.published.size).toBe(0);
});

test("mixed queries and discovery isolate listings and deletions from metadata relays", async ({
  page,
}) => {
  const network = await mockNetwork(page);
  const external = seedOwnerListing(network);
  const own = finalizeEvent(
    {
      kind: 30402,
      created_at: 1700000001,
      tags: [
        ["d", "own-home"],
        ["t", "real-estate"],
        ["title", "Own relay home"],
      ],
      content: "Own relay property",
    },
    network.secret,
  );
  const externalDeletion = finalizeEvent(
    {
      kind: 5,
      created_at: 1700000002,
      tags: [["a", `30402:${network.pubkey}:own-home`]],
      content: "External deletion must not hide an own-relay listing",
    },
    network.secret,
  );
  network.relayFixtures.set("wss://owner.example", [
    external,
    externalDeletion,
  ]);
  network.relayFixtures.set("wss://relay.vastgoed.net", [own]);
  await page.goto("/?page=guides");
  const result = await page.evaluate(async () => {
    const path = "/src/network.ts";
    const network = await import(/* @vite-ignore */ path);
    const mixed = await network.query(["wss://owner.example"], {
      kinds: [0, 30402, 5],
    });
    const discovery = await network.discover(
      ["wss://owner.example"],
      1800000000,
    );
    return {
      ids: mixed.map((event: Event) => event.id),
      discovery: discovery.events.map((event: Event) => event.id),
      reports: discovery.reports,
    };
  });
  expect(result.ids).toContain(own.id);
  expect(result.ids).not.toContain(external.id);
  expect(result.ids).not.toContain(externalDeletion.id);
  expect(result.ids).toContain(network.fixtures[0].id);
  expect(result.discovery).toContain(own.id);
  expect(result.discovery).not.toContain(external.id);
  expect(result.reports).toEqual(["relay.vastgoed.net: 1 events returned"]);
  expect(
    network.relayRequests
      .filter(({ filter }) =>
        filter.kinds?.some((kind) => kind === 30402 || kind === 5),
      )
      .every(({ relay }) => relay === "wss://relay.vastgoed.net"),
  ).toBe(true);
});

test("old unscoped cache and custom discovery settings cannot expose external listings on any surface", async ({
  page,
}) => {
  const network = await mockNetwork(page);
  const external = seedOwnerListing(network);
  await page.goto("/?page=guides");
  await page.evaluate(
    async ({ external, key }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("keyval-store", 1);
        request.onupgradeneeded = () =>
          request.result.createObjectStore("keyval");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("keyval", "readwrite");
        const store = tx.objectStore("keyval");
        store.put([external], "events");
        store.put(["wss://owner.example"], "discovery-relays");
        store.put(
          {
            relays: ["wss://owner.example"],
            blossom: "https://blossom.vastgoed.net",
          },
          `settings:${key}`,
        );
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
    },
    { external, key: network.pubkey },
  );
  await page.goto("/search/");
  await expect(page.locator("#listing-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await expect(page.locator(".property-card")).toHaveCount(0);
  await expect(page.locator("#discovery-settings")).toHaveCount(0);
  await page.goto(`/?page=profile&pubkey=${nip19.npubEncode(network.pubkey)}`);
  await expect(page.locator(".profile-header")).toContainText(
    "Browser Publisher",
  );
  await expect(page.locator(".property-card")).toHaveCount(0);
  await page.goto("/?page=dashboard");
  await page
    .locator('#npub-login [name="npub"]')
    .fill(nip19.npubEncode(network.pubkey));
  await page.getByRole("button", { name: "Load my listings" }).click();
  await expect(page.locator(".client-status")).toHaveText("0 listings loaded");
  await page.getByRole("link", { name: "Relays", exact: true }).click();
  await expect(
    page.getByLabel("Profile / NIP-65 metadata relays (maximum 8)"),
  ).toHaveValue("wss://owner.example");
  await expect(page.locator('[data-client-view="relays"]')).toContainText(
    "Listings and deletion requests are read and published only on wss://relay.vastgoed.net",
  );
});

test("listing and deletion publication require own-relay acknowledgement and allow signed retries", async ({
  page,
}) => {
  const network = await mockNetwork(page);
  await page.goto("/?page=guides");
  for (const kind of [30402, 5]) {
    const signed = finalizeEvent(
      {
        kind,
        created_at: 1700000000,
        tags: [["d", "retry"]],
        content: "Retry fixture",
      },
      network.secret,
    );
    network.controls.rejectAcknowledgements = true;
    const failed = await page.evaluate(async (event) => {
      const path = "/src/network.ts";
      const network = await import(/* @vite-ignore */ path);
      try {
        await network.publish(event, ["wss://owner.example"]);
        return "unexpected success";
      } catch (error) {
        return (error as Error).message;
      }
    }, signed);
    expect(failed).toContain("No relay acknowledged");
    network.controls.rejectAcknowledgements = false;
    const result = await page.evaluate(async (event) => {
      const path = "/src/network.ts";
      const network = await import(/* @vite-ignore */ path);
      return network.publish(event, ["wss://owner.example"]);
    }, signed);
    expect(result).toBe("1/1 relays acknowledged. wss://relay.vastgoed.net");
  }
  expect(network.relayPublications).toEqual(
    Array(4).fill("wss://relay.vastgoed.net"),
  );
});

test("a failed deletion stays unmerged until retry receives the own-relay acknowledgement", async ({
  page,
}) => {
  const network = await mockNetwork(page, true);
  const listing = seedOwnerListing(network);
  network.relayFixtures.set("wss://relay.vastgoed.net", [listing]);
  await connectDashboard(page);
  network.controls.rejectAcknowledgements = true;
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.locator("#app-message")).toContainText(
    "No relay acknowledged",
  );
  await expect(page.locator(".client-property-row")).toHaveCount(1);
  const deletion = [...network.published.values()][0];
  expect(deletion.kind).toBe(5);
  network.controls.rejectAcknowledgements = false;
  await page.locator("#retry-publish").click();
  await expect(page.locator("#app-message")).toContainText(
    "1/1 relays acknowledged",
  );
  await expect(page.locator(".client-property-row")).toHaveCount(0);
  expect([...network.published.values()]).toEqual([deletion]);
  expect(network.relayPublications).toEqual([
    "wss://relay.vastgoed.net",
    "wss://relay.vastgoed.net",
  ]);
});
