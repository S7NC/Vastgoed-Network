import { expect, test, type Page } from "@playwright/test";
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

const OWN = "wss://relay.vastgoed.net";
const BOOTSTRAP = [
  OWN,
  "wss://purplepag.es",
  "wss://relay.damus.io",
  "wss://nos.lol",
];
const WRITE = "wss://profile.author.example";
const UNMARKED = "wss://unmarked.author.example";
const READ = "wss://readonly.author.example";
const UNKNOWN = "wss://unknown.author.example";
const OBSOLETE = "wss://obsolete.author.example";
const CONFIGURED = "wss://configured.author.example";
const PICTURE = "https://pictures.author.example/avatar.svg";
const OLD = 1700000000;
const PROFILE = {
  name: "Discovery Owner",
  display_name: "Discovered Person",
  about: "A profile stored outside the property relay.",
  picture: PICTURE,
  website: "https://author.example/",
};

function identity() {
  const secret = generateSecretKey();
  return {
    key: getPublicKey(secret),
    event(
      kind: number,
      content: unknown,
      created_at = OLD,
      tags: string[][] = [],
    ) {
      return finalizeEvent(
        { kind, created_at, tags, content: JSON.stringify(content) },
        secret,
      );
    },
    sign: (template: EventTemplate) => finalizeEvent(template, secret),
  };
}

type Request = { url: string; filters: Filter[] };

async function network(page: Page, owner = identity()) {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  const fixtures = new Map<string, Event[]>();
  const requests: Request[] = [];
  const published: { url: string; event: Event }[] = [];
  const signed: EventTemplate[] = [];
  const held: (() => void)[] = [];
  const controls = {
    hold: (_request: Request) => false,
    pictureStatus: 200,
  };
  const normalize = (url: string) => url.replace(/\/$/, "");
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url === PICTURE)
      return route.fulfill({
        status: controls.pictureStatus,
        contentType: "image/svg+xml",
        body:
          controls.pictureStatus === 200
            ? '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="navy"/></svg>'
            : "Not found",
      });
    return new URL(url).origin === origin ? route.continue() : route.abort();
  });
  await page.routeWebSocket(/^wss:\/\//, (socket) => {
    const url = normalize(socket.url());
    socket.onMessage((raw) => {
      const [type, value, ...filters] = JSON.parse(String(raw));
      if (type === "REQ") {
        const request: Request = { url, filters };
        requests.push(request);
        // Snapshot this relay's reply, so a held old session cannot see new fixtures.
        const events = (fixtures.get(url) ?? []).filter((event) =>
          request.filters.some((filter) => matchFilter(filter, event)),
        );
        const reply = () => {
          for (const event of events)
            socket.send(JSON.stringify(["EVENT", value, event]));
          socket.send(JSON.stringify(["EOSE", value]));
        };
        if (controls.hold(request)) held.push(reply);
        else reply();
      } else if (type === "EVENT") {
        const event = value as Event;
        expect(verifyEvent(event)).toBe(true);
        expect(event.pubkey).toBe(owner.key);
        published.push({ url, event });
        socket.send(JSON.stringify(["OK", event.id, true, ""]));
      }
    });
  });
  // Only the public key and templates cross into the browser, never a secret key.
  await page.exposeFunction("discoveryTestSign", (template: EventTemplate) => {
    signed.push(template);
    return owner.sign(template);
  });
  await page.addInitScript((key) => {
    Reflect.set(window, "nostr", {
      getPublicKey: async () => key.toUpperCase(),
      signEvent: (template: EventTemplate) =>
        Reflect.get(window, "discoveryTestSign")(template),
    });
  }, owner.key);
  return {
    owner,
    fixtures,
    requests,
    published,
    signed,
    controls,
    heldCount: () => held.length,
    release() {
      controls.hold = () => false;
      held.splice(0).forEach((reply) => reply());
    },
  };
}

async function login(page: Page, key: string, mode: "extension" | "npub") {
  await page.goto("/dashboard/");
  if (mode === "extension") await page.locator("#dashboard-connect").click();
  else await publicLogin(page, key);
}

async function publicLogin(page: Page, key: string) {
  await page.locator('#npub-login [name="npub"]').fill(nip19.npubEncode(key));
  await page.locator("#npub-login button").click();
}

async function expectProfile(page: Page, profile = PROFILE) {
  await expect(page.locator(".client-account-name")).toHaveText(
    profile.display_name || profile.name,
  );
  await page.getByRole("link", { name: "Profile", exact: true }).click();
  for (const [name, value] of Object.entries(profile))
    await expect(page.locator(`#profile-form [name="${name}"]`)).toHaveValue(
      value,
    );
  await expect(page.locator("#profile-form button")).toBeEnabled();
}

function expectQueries(
  requests: Request[],
  key: string,
  configured: string[] = [],
) {
  for (const url of [...BOOTSTRAP, ...configured])
    expect(
      requests.some(
        (request) =>
          request.url === url &&
          request.filters.some(
            (filter) =>
              JSON.stringify(
                [...(filter.kinds ?? [])].sort((a, b) => a - b),
              ) === "[0,10002]",
          ),
      ),
      `first-stage metadata query on ${url}`,
    ).toBe(true);
  for (const { url, filters } of requests)
    for (const filter of filters) {
      expect(filter.authors).toEqual([key]);
      expect(filter.kinds?.length).toBeGreaterThan(0);
      if (filter.kinds?.some((kind) => kind === 30402 || kind === 5))
        expect(url).toBe(OWN);
      if (url !== OWN)
        expect(
          filter.kinds?.every((kind) => kind === 0 || kind === 10002),
        ).toBe(true);
    }
  for (const kind of [30402, 5])
    expect(
      requests.some(
        ({ url, filters }) =>
          url === OWN && filters.some((filter) => filter.kinds?.includes(kind)),
      ),
    ).toBe(true);
}

for (const mode of ["extension", "npub"] as const) {
  for (const source of BOOTSTRAP.slice(1)) {
    test(`${mode}: discovers complete profile on ${source} while own relay is empty`, async ({
      page,
    }) => {
      const net = await network(page);
      net.fixtures.set(source, [net.owner.event(0, PROFILE)]);
      await login(page, net.owner.key, mode);
      await expectProfile(page);
      const image = page.locator("img.client-avatar, .client-avatar img");
      await expect(image).toHaveAttribute("src", PICTURE);
      await expect
        .poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0);
      expect(
        await page.evaluate(() => sessionStorage.getItem("vastgoed-pubkey")),
      ).toBe(net.owner.key);
      expectQueries(net.requests, net.owner.key);
      expect(net.signed).toHaveLength(0);
    });
  }
}

for (const source of [OWN, BOOTSTRAP[1]]) {
  test(`latest NIP-65 from ${source} follows only write/unmarked relays and preserves metadata on publish`, async ({
    page,
  }) => {
    const net = await network(page);
    const extra = {
      nip05: "owner@author.example",
      lud16: "tips@author.example",
      future: { nested: [1, false, "kept"] },
    };
    const latest = net.owner.event(0, { ...PROFILE, ...extra }, OLD + 30, [
      ["future", "profile-tag"],
    ]);
    net.fixtures.set(source, [
      net.owner.event(10002, "", OLD, [["r", OBSOLETE, "write"]]),
      net.owner.event(10002, "", OLD + 10, [
        ["r", WRITE, "write"],
        ["r", UNMARKED],
        ["r", READ, "read"],
        ["r", UNKNOWN, "future-marker"],
      ]),
    ]);
    net.fixtures.set(WRITE, [latest]);
    net.fixtures.set(UNMARKED, [
      net.owner.event(
        0,
        { ...PROFILE, name: "Older advertised profile" },
        OLD + 20,
      ),
    ]);
    net.fixtures.set(READ, [
      net.owner.event(0, { name: "Wrong read profile" }, OLD + 50),
    ]);
    net.fixtures.set(UNKNOWN, [
      net.owner.event(0, { name: "Wrong marker profile" }, OLD + 60),
    ]);
    net.controls.hold = ({ url }) => url === WRITE;
    await login(page, net.owner.key, "extension");
    await expect.poll(net.heldCount).toBeGreaterThan(0);
    await page.getByRole("link", { name: "Profile", exact: true }).click();
    await expect(page.locator('#profile-form [name="name"]')).toBeDisabled();
    await expect(page.locator("#profile-form button")).toBeDisabled();
    net.release();
    await expectProfile(page);
    expectQueries(net.requests, net.owner.key);
    for (const url of [WRITE, UNMARKED]) {
      const followup = net.requests.filter((request) => request.url === url);
      expect(followup.length).toBeGreaterThan(0);
      for (const request of followup)
        for (const filter of request.filters) expect(filter.kinds).toEqual([0]);
    }
    expect(
      net.requests.some(({ url }) => [READ, UNKNOWN, OBSOLETE].includes(url)),
    ).toBe(false);
    await page
      .locator('#profile-form [name="about"]')
      .fill("Edited discovered biography.");
    await page.locator("#profile-form button").click();
    await expect
      .poll(
        () =>
          net.published.filter(
            ({ url, event }) => url === WRITE && event.kind === 0,
          ).length,
      )
      .toBeGreaterThan(0);
    expect(net.signed).toHaveLength(1);
    for (const { event } of net.published) {
      expect(event.kind).toBe(0);
      expect(event.pubkey).toBe(net.owner.key);
      expect(event.created_at).toBeGreaterThan(latest.created_at);
      expect(event.tags).toEqual(latest.tags);
      expect(JSON.parse(event.content)).toEqual({
        ...PROFILE,
        ...extra,
        about: "Edited discovered biography.",
      });
    }
  });
}

test("configured metadata relay participates without leaking external properties or deletions", async ({
  page,
}) => {
  const net = await network(page);
  const listing = net.owner.event(30402, "Own relay property", OLD, [
    ["d", "own-home"],
    ["title", "Own relay home"],
    ["t", "real-estate"],
    ["location", "Utrecht"],
    ["status", "active"],
  ]);
  net.fixtures.set(OWN, [listing]);
  const externalListing = net.owner.event(
    30402,
    "EXTERNAL PROPERTY MUST NOT LOAD",
    OLD + 1,
    [
      ["d", "external-home"],
      ["title", "External relay home"],
      ["t", "real-estate"],
      ["status", "active"],
    ],
  );
  const externalDeletion = net.owner.event(
    5,
    "External deletion must not hide own home",
    OLD + 2,
    [
      ["e", listing.id],
      ["a", `30402:${net.owner.key}:own-home`],
      ["k", "30402"],
    ],
  );
  for (const url of [...BOOTSTRAP.slice(1), CONFIGURED])
    net.fixtures.set(url, [externalListing, externalDeletion]);
  net.fixtures.get(CONFIGURED)!.push(net.owner.event(0, PROFILE));
  await page.goto("/dashboard/");
  await page.evaluate(
    async ({ key, relay }) => {
      const source = "/src/storage.ts";
      const { writeLocal } = await import(source);
      await writeLocal(`settings:${key}`, {
        relays: [relay],
        blossom: "https://blossom.vastgoed.net",
      });
    },
    { key: net.owner.key, relay: CONFIGURED },
  );
  await publicLogin(page, net.owner.key);
  await expectProfile(page);
  await page.getByRole("link", { name: "My Listings", exact: true }).click();
  await expect(page.locator("[data-edit]")).toHaveCount(1);
  await expect(page.locator(".client-main")).toContainText("Own relay home");
  await expect(page.locator(".client-main")).not.toContainText(
    "External relay home",
  );
  expectQueries(net.requests, net.owner.key, [CONFIGURED]);
});

test("public lookup never uses an installed signer until explicitly choosing the extension", async ({
  page,
}) => {
  const net = await network(page);
  net.fixtures.set(BOOTSTRAP[1], [net.owner.event(0, PROFILE)]);
  await login(page, net.owner.key, "npub");
  await expectProfile(page);
  await page.locator('#profile-form [name="name"]').fill("Public edit attempt");
  await page.locator("#profile-form button").click();
  await expect(page.locator("#app-message")).toContainText("Install a NIP-07");
  expect(net.signed).toHaveLength(0);
  expect(net.published).toHaveLength(0);
  await page.getByRole("link", { name: "New Listing", exact: true }).click();
  await page.locator('[data-context-transaction="sale"]').click();
  await page.locator('[data-context-category="residential"]').click();
  await page.locator("[data-subtype-picker]").selectOption("house");
  await page.locator("#publication-context-next").click();
  await page.locator('#listing-form [name="country"]').selectOption("NL");
  for (const [name, value] of Object.entries({
    title: "Explicit signer choice",
    location: "Utrecht",
    description: "Public description",
  }))
    await page.locator(`#listing-form [name="${name}"]`).fill(value);
  for (const [name, value] of Object.entries({
    has_building: "true",
    price_mode: "on-request",
  }))
    await page.locator(`#listing-form [name="${name}"]`).selectOption(value);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.getByRole("link", { name: "Profile", exact: true }).click();
  await expect(page.locator("#profile-form button")).toBeEnabled();
  await page.locator("#profile-form button").click();
  await expect.poll(() => net.signed.length).toBe(1);
  await expect.poll(() => net.published.length).toBeGreaterThan(0);
  expect(
    net.published.every(
      ({ event }) => event.kind === 0 && event.pubkey === net.owner.key,
    ),
  ).toBe(true);
});

test("404 profile picture falls back to the name initial without a broken image", async ({
  page,
}) => {
  const net = await network(page);
  net.controls.pictureStatus = 404;
  const profile = { ...PROFILE, display_name: "" };
  net.fixtures.set(BOOTSTRAP[1], [net.owner.event(0, profile)]);
  await login(page, net.owner.key, "extension");
  await expectProfile(page, profile);
  await expect(
    page.locator("span.client-avatar, .client-avatar span"),
  ).toHaveText("D");
  await expect(
    page.locator("img.client-avatar, .client-avatar img"),
  ).toHaveCount(0);
});

for (const content of ["false", "{broken-json"]) {
  test(`invalid latest metadata (${content}) warns and blocks editing instead of using an older profile`, async ({
    page,
  }) => {
    const net = await network(page);
    const invalid = net.owner.sign({
      kind: 0,
      content,
      created_at: OLD + 1,
      tags: [],
    });
    net.fixtures.set(BOOTSTRAP[1], [net.owner.event(0, PROFILE), invalid]);
    await login(page, net.owner.key, "extension");
    await page.getByRole("link", { name: "Profile", exact: true }).click();
    const status = page.locator("#profile-discovery-status");
    await expect(status).toBeVisible();
    await expect(status).toHaveAttribute("role", /^(status|alert)$/);
    await expect(status).toContainText(/invalid|malformed|could not|cannot/i);
    await expect(page.locator(".client-account-name")).toHaveText(
      "Nostr account",
    );
    await expect(
      page.locator("span.client-avatar, .client-avatar span"),
    ).toHaveText("N");
    await expect(
      page.locator("img.client-avatar, .client-avatar img"),
    ).toHaveCount(0);
    await expect(page.locator('#profile-form [name="name"]')).toBeDisabled();
    await expect(page.locator("#profile-form button")).toBeDisabled();
    expect(net.signed).toHaveLength(0);
  });
}

test("newer advertised profile supersedes an older cached profile", async ({
  page,
}) => {
  const net = await network(page);
  const old = net.owner.event(0, {
    ...PROFILE,
    name: "Cached owner",
    display_name: "Cached Person",
    about: "Cached biography",
  });
  net.fixtures.set(OWN, [old]);
  await login(page, net.owner.key, "extension");
  await expectProfile(page, JSON.parse(old.content));
  await expect
    .poll(() =>
      page.evaluate(async (id) => {
        const source = "/src/storage.ts";
        const { readLocal } = await import(source);
        const cached: Event[] = await readLocal("events", []);
        return cached.some((event) => event.id === id);
      }, old.id),
    )
    .toBe(true);
  net.fixtures.clear();
  net.fixtures.set(BOOTSTRAP[1], [
    net.owner.event(10002, "", OLD + 1, [["r", WRITE, "write"]]),
  ]);
  net.fixtures.set(WRITE, [net.owner.event(0, PROFILE, OLD + 2)]);
  net.controls.hold = ({ url }) => url === WRITE;
  await page.reload();
  await expect.poll(net.heldCount).toBeGreaterThan(0);
  await page.getByRole("link", { name: "Profile", exact: true }).click();
  await expect(page.locator("#profile-form button")).toBeDisabled();
  net.release();
  await expectProfile(page);
});

test("late discovery callback cannot overwrite a newer account session", async ({
  page,
}) => {
  const net = await network(page);
  const next = identity();
  const nextProfile = {
    ...PROFILE,
    name: "Next owner",
    display_name: "Next Session",
    about: "New account biography",
  };
  net.fixtures.set(BOOTSTRAP[1], [
    net.owner.event(10002, "", OLD, [["r", WRITE, "write"]]),
    next.event(0, nextProfile, OLD + 2),
  ]);
  net.fixtures.set(WRITE, [net.owner.event(0, PROFILE, OLD + 1)]);
  net.controls.hold = ({ url }) => url === WRITE;
  await login(page, net.owner.key, "extension");
  await expect.poll(net.heldCount).toBeGreaterThan(0);
  await page.getByRole("button", { name: "Log out", exact: true }).click();
  await publicLogin(page, next.key);
  await expectProfile(page, nextProfile);
  net.release();
  // Let the released WebSocket messages and their discovery continuations run.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 100)));
  await expectProfile(page, nextProfile);
  expect(
    await page.evaluate(() => sessionStorage.getItem("vastgoed-pubkey")),
  ).toBe(next.key);
  await page.locator("#profile-form button").click();
  await expect(page.locator("#app-message")).toContainText("Install a NIP-07");
  expect(net.signed).toHaveLength(0);
});
