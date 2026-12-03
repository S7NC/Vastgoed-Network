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

const RELAY = "wss://purplepag.es";
const PICTURE = "https://pictures.verification.example/avatar.svg";
const NIP05 = "https://verification.example/.well-known/nostr.json?name=owner";
const PROFILE = {
  name: "Verification Owner",
  display_name: "Verified Person",
  about: "A complete public profile.",
  website: "https://verification.example/",
  picture: PICTURE,
  nip05: "owner@verification.example",
};

function identity() {
  const secret = generateSecretKey();
  return {
    key: getPublicKey(secret),
    nsec: nip19.nsecEncode(secret),
    event: (profile: Record<string, unknown>, tags: string[][] = []) =>
      finalizeEvent(
        {
          kind: 0,
          content: JSON.stringify(profile),
          created_at: 1700000000,
          tags,
        },
        secret,
      ),
    sign: (template: EventTemplate) => finalizeEvent(template, secret),
  };
}

async function network(page: Page, baseURL: string) {
  const origin = new URL(baseURL).origin;
  const owner = identity();
  const fixtures = new Map<string, Event[]>();
  const signed: EventTemplate[] = [];
  const published: Event[] = [];
  const lookups: string[] = [];
  const held: (() => void)[] = [];
  const controls = {
    hold: false,
    reject: false,
    status: 200,
    body: { names: { owner: owner.key.toUpperCase() } } as unknown,
  };
  await page.route("**/*", async (route) => {
    const url = route.request().url();
    if (url === PICTURE)
      return route.fulfill({
        contentType: "image/svg+xml",
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="navy"/></svg>',
      });
    if (url === NIP05) {
      lookups.push(url);
      // Snapshot the response so an old account's held lookup stays independent.
      const { reject, status, body } = controls;
      if (controls.hold)
        await new Promise<void>((resolve) => held.push(resolve));
      if (reject) return route.abort("failed");
      return route.fulfill({
        status,
        contentType: "application/json",
        headers: { "access-control-allow-origin": "*" },
        body: JSON.stringify(body),
      });
    }
    return new URL(url).origin === origin ? route.continue() : route.abort();
  });
  await page.routeWebSocket(/.*/, (socket) => {
    const url = socket.url().replace(/\/$/, "");
    socket.onMessage((raw) => {
      const [type, value, ...filters] = JSON.parse(String(raw));
      if (type === "REQ") {
        for (const event of fixtures.get(url) ?? [])
          if (
            (filters as Filter[]).some((filter) => matchFilter(filter, event))
          )
            socket.send(JSON.stringify(["EVENT", value, event]));
        socket.send(JSON.stringify(["EOSE", value]));
      } else if (type === "EVENT") {
        const event = value as Event;
        expect(verifyEvent(event)).toBe(true);
        expect(event.pubkey).toBe(owner.key);
        published.push(event);
        socket.send(JSON.stringify(["OK", event.id, true, ""]));
      }
    });
  });
  await page.exposeFunction(
    "verificationTestSign",
    (template: EventTemplate) => {
      signed.push(template);
      return owner.sign(template);
    },
  );
  await page.addInitScript((key) => {
    Reflect.set(window, "nostr", {
      getPublicKey: async () => key.toUpperCase(),
      signEvent: (template: EventTemplate) =>
        Reflect.get(window, "verificationTestSign")(template),
    });
  }, owner.key);
  return {
    owner,
    fixtures,
    signed,
    published,
    lookups,
    controls,
    heldCount: () => held.length,
    release() {
      controls.hold = false;
      held.splice(0).forEach((resolve) => resolve());
    },
  };
}

async function login(page: Page) {
  await page.goto("/dashboard/?lang=en");
  await page.locator("#dashboard-connect").click();
  await expect(page.locator("#reload-dashboard")).toBeEnabled();
}

async function openMenu(page: Page) {
  if (page.viewportSize()!.width === 390) {
    await page.locator("#client-menu").click();
    await expect(page.locator("#client-menu")).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  }
}

async function navigate(page: Page, view: "profile" | "editor") {
  await openMenu(page);
  await page.locator(`[data-client-nav="${view}"]`).click();
  await expect(page.locator(`[data-client-view="${view}"]`)).toBeVisible();
}

async function expectChecks(page: Page, values: boolean[]) {
  const count = values.filter(Boolean).length;
  await expect(
    page.locator("#profile-verification summary .verification-count"),
  ).toHaveText(`${count}/3`);
  await expect(page.locator(".client-verification-badge")).toHaveText(
    count === 3 ? "Verified" : "Not verified",
  );
  await expect(page.locator(".client-verification-badge")).toHaveAttribute(
    "data-verified",
    String(count === 3),
  );
  await expect(
    page.locator("#profile-verification [data-verification]"),
  ).toHaveCount(3);
  for (const [index, key] of ["information", "picture", "nip05"].entries())
    await expect(page.locator(`[data-verification="${key}"]`)).toHaveAttribute(
      "data-complete",
      String(values[index]),
    );
}

test("wide desktop verification aligns with the dashboard content and uses a compact badge", async ({
  page,
  baseURL,
}) => {
  await page.setViewportSize({ width: 1680, height: 1050 });
  const net = await network(page, baseURL!);
  net.fixtures.set(RELAY, [net.owner.event(PROFILE)]);
  await login(page);
  const verification = await page
    .locator("#profile-verification")
    .boundingBox();
  const content = await page.locator(".client-main").boundingBox();
  expect(verification!.x).toBeCloseTo(content!.x, 0);
  expect(verification!.width).toBeCloseTo(content!.width, 0);
  expect(verification!.width).toBeLessThanOrEqual(1120);
  const badge = await page.locator(".client-verification-badge").boundingBox();
  expect(badge!.height).toBeLessThanOrEqual(24);
});

for (const width of [1280, 390]) {
  test.describe(`${width}px profile verification`, () => {
    test.use({ viewport: { width, height: 900 } });

    for (const mode of ["npub", "nsec"] as const) {
      test(`verification appears only after ${mode} login and disappears on logout`, async ({
        page,
        baseURL,
      }) => {
        const net = await network(page, baseURL!);
        net.fixtures.set(RELAY, [net.owner.event(PROFILE)]);
        await page.goto("/dashboard/?lang=en");
        await openMenu(page);
        await expect(
          page.locator(".client-verification-badge, #profile-verification"),
        ).toHaveCount(0);
        if (width === 390) await page.locator("#client-close").click();
        if (mode === "npub") {
          await page
            .locator('#npub-login [name="npub"]')
            .fill(nip19.npubEncode(net.owner.key));
          await page.locator("#npub-login button").click();
        } else {
          await page.locator("#dashboard-signin-options").click();
          await page.locator("#auth-nsec").fill(net.owner.nsec);
          await page.locator("#nsec-login button").click();
          await expect(page.locator("#auth-dialog")).toHaveCount(0);
        }
        await expect(page.locator("#reload-dashboard")).toBeEnabled();
        await expectChecks(page, [true, true, true]);
        await openMenu(page);
        await expect(page.locator(".client-verification-badge")).toBeVisible();
        await page
          .getByRole("button", { name: "Log out", exact: true })
          .click();
        await expect(page.locator("#npub-login")).toBeVisible();
        await expect(
          page.locator(".client-verification-badge, #profile-verification"),
        ).toHaveCount(0);
      });
    }

    test("missing profile is 0/3; badge below account navigates from profile and editor", async ({
      page,
      baseURL,
    }) => {
      const net = await network(page, baseURL!);
      await login(page);
      await expectChecks(page, [false, false, false]);
      for (const view of ["profile", "editor"] as const) {
        await navigate(page, view);
        await expect(page.locator("#profile-verification")).toBeHidden();
        await openMenu(page);
        const badge = page.locator(
          ".client-account .client-verification-badge",
        );
        await expect(badge).toBeVisible();
        const badgeBox = await badge.boundingBox();
        const nameBox = await page
          .locator(".client-account-name")
          .boundingBox();
        const avatarBox = await page.locator(".client-avatar").boundingBox();
        expect(badgeBox!.y).toBeGreaterThanOrEqual(
          nameBox!.y + nameBox!.height,
        );
        expect(badgeBox!.y).toBeGreaterThanOrEqual(
          avatarBox!.y + avatarBox!.height,
        );
        await badge.click();
        await expect(page).toHaveURL(/#listings$/);
        await expect(page.locator("#client-view-title")).toHaveText(
          "My Listings",
        );
        await expect(page.locator(".client-shell")).not.toHaveClass(
          /menu-open/,
        );
        await expect(page.locator("#client-menu")).toHaveAttribute(
          "aria-expanded",
          "false",
        );
        const details = page.locator(
          ".client-view-heading + #profile-verification",
        );
        await expect(details).toBeVisible();
        await expect(details).toHaveAttribute("open", "");
        await expect(details.locator("[data-verification]")).toHaveCount(3);
        const headingBox = await page
          .locator(".client-view-heading")
          .boundingBox();
        const detailsBox = await details.boundingBox();
        expect(detailsBox!.y).toBeGreaterThanOrEqual(
          headingBox!.y + headingBox!.height,
        );
        await expectChecks(page, [false, false, false]);
      }
      expect(net.lookups).toHaveLength(0);
      expect(net.signed).toHaveLength(0);
    });

    const cases: {
      title: string;
      profile: Record<string, unknown>;
      checks: boolean[];
    }[] = [
      {
        title: "picture alone is 1/3",
        profile: { picture: PICTURE },
        checks: [false, true, false],
      },
      {
        title: "information and picture are 2/3",
        profile: { ...PROFILE, nip05: "" },
        checks: [true, true, false],
      },
      {
        title: "all three checks verify the account",
        profile: PROFILE,
        checks: [true, true, true],
      },
      {
        title: "camelCase displayName is accepted",
        profile: {
          ...PROFILE,
          display_name: "",
          displayName: "Alternate display",
        },
        checks: [true, true, true],
      },
      ...["name", "display_name", "about"].map((field) => ({
        title: `blank ${field} fails information`,
        profile: { ...PROFILE, [field]: "   " },
        checks: [false, true, true],
      })),
      ...[
        "",
        "not a URL",
        "http://verification.example/",
        "https://user:pass@verification.example/",
      ].map((website) => ({
        title: `invalid HTTPS website ${JSON.stringify(website)} fails information`,
        profile: { ...PROFILE, website },
        checks: [false, true, true],
      })),
      ...[
        "not a URL",
        "http://pictures.verification.example/avatar.svg",
        "https://user:pass@pictures.verification.example/avatar.svg",
      ].map((picture) => ({
        title: `invalid HTTPS picture ${JSON.stringify(picture)} fails picture`,
        profile: { ...PROFILE, picture },
        checks: [true, false, true],
      })),
    ];
    for (const { title, profile, checks } of cases) {
      test(title, async ({ page, baseURL }) => {
        const net = await network(page, baseURL!);
        net.fixtures.set(RELAY, [net.owner.event(profile)]);
        await login(page);
        await expectChecks(page, checks);
        if (profile.nip05) {
          await expect.poll(() => net.lookups.length).toBe(1);
          expect(net.lookups).toEqual([NIP05]);
        }
        expect(net.signed).toHaveLength(0);
      });
    }

    for (const failure of [
      "wrong pubkey",
      "missing name",
      "HTTP rejection",
      "network rejection",
    ] as const) {
      test(`${failure} never verifies NIP-05`, async ({ page, baseURL }) => {
        const net = await network(page, baseURL!);
        net.fixtures.set(RELAY, [net.owner.event(PROFILE)]);
        if (failure === "wrong pubkey")
          net.controls.body = { names: { owner: identity().key } };
        if (failure === "missing name")
          net.controls.body = { names: { other: net.owner.key } };
        if (failure === "HTTP rejection") net.controls.status = 403;
        if (failure === "network rejection") net.controls.reject = true;
        await login(page);
        await expect.poll(() => net.lookups.length).toBe(1);
        await expect(page.locator("[data-recheck]")).toBeEnabled();
        await expectChecks(page, [true, true, false]);
      });
    }

    test("verification follows language changes without losing the account", async ({
      page,
      baseURL,
    }) => {
      const net = await network(page, baseURL!);
      net.fixtures.set(RELAY, [net.owner.event(PROFILE)]);
      await login(page);
      await expectChecks(page, [true, true, true]);
      for (const [language, badge, title, status] of [
        ["Nederlands", "Geverifieerd", "Profielverificatie", "Volledig"],
        ["Français", "Vérifié", "Vérification du profil", "Complet"],
        ["Deutsch", "Verifiziert", "Profilverifizierung", "Vollständig"],
      ]) {
        await openMenu(page);
        await page.getByRole("button", { name: language, exact: true }).click();
        await expect(page.locator(".client-verification-badge")).toHaveText(
          badge,
        );
        await expect(
          page.locator("#profile-verification summary"),
        ).toContainText(title);
        await expect(page.locator(".verification-state")).toHaveText([
          status,
          status,
          status,
        ]);
        await expect(page.locator(".verification-count")).toHaveText("3/3");
      }
      expect(net.lookups).toHaveLength(1);
      expect(net.signed).toHaveLength(0);
    });

    test("rechecking updates the badge and checklist without changing the profile", async ({
      page,
      baseURL,
    }) => {
      const net = await network(page, baseURL!);
      net.fixtures.set(RELAY, [net.owner.event(PROFILE)]);
      net.controls.body = { names: {} };
      await login(page);
      await expect(page.locator("[data-recheck]")).toBeEnabled();
      await expectChecks(page, [true, true, false]);
      await openMenu(page);
      await page.locator(".client-verification-badge").click();
      net.controls.body = { names: { owner: net.owner.key } };
      await page
        .getByRole("button", { name: "Recheck NIP-05", exact: true })
        .click();
      await expectChecks(page, [true, true, true]);
      expect(net.lookups).toHaveLength(2);
      expect(net.signed).toHaveLength(0);
      expect(net.published).toHaveLength(0);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= window.innerWidth,
        ),
      ).toBe(true);
    });

    test("pending NIP-05 stays unverified and completion preserves unsaved profile fields", async ({
      page,
      baseURL,
    }) => {
      const net = await network(page, baseURL!);
      net.fixtures.set(RELAY, [net.owner.event(PROFILE)]);
      net.controls.hold = true;
      await login(page);
      await expect.poll(net.heldCount).toBe(1);
      await expectChecks(page, [true, true, false]);
      await navigate(page, "profile");
      const edits = {
        name: "Unsaved name",
        about: "Unsaved biography",
        nip05: "draft@elsewhere.example",
      };
      for (const [name, value] of Object.entries(edits))
        await page.locator(`#profile-form [name="${name}"]`).fill(value);
      await page
        .locator("#profile-form")
        .evaluate((form) => form.setAttribute("data-test-preserved", "true"));
      net.release();
      await expectChecks(page, [true, true, true]);
      await expect(page.locator("#profile-form")).toHaveAttribute(
        "data-test-preserved",
        "true",
      );
      for (const [name, value] of Object.entries(edits))
        await expect(
          page.locator(`#profile-form [name="${name}"]`),
        ).toHaveValue(value);
      expect(net.signed).toHaveLength(0);
      expect(net.published).toHaveLength(0);
    });

    test("late successful NIP-05 response cannot verify a replacement account", async ({
      page,
      baseURL,
    }) => {
      const net = await network(page, baseURL!);
      const next = identity();
      const nextProfile = {
        ...PROFILE,
        display_name: "Next Account",
        nip05: "",
        picture: "",
      };
      net.fixtures.set(RELAY, [
        net.owner.event(PROFILE),
        next.event(nextProfile),
      ]);
      net.controls.hold = true;
      await login(page);
      await expect.poll(net.heldCount).toBe(1);
      await openMenu(page);
      await page.getByRole("button", { name: "Log out", exact: true }).click();
      await page
        .locator('#npub-login [name="npub"]')
        .fill(nip19.npubEncode(next.key));
      await page.locator("#npub-login button").click();
      await expect(page.locator("#reload-dashboard")).toBeEnabled();
      await expect(page.locator(".client-account-name")).toHaveText(
        "Next Account",
      );
      await navigate(page, "profile");
      await page
        .locator('#profile-form [name="about"]')
        .fill("Next account unsaved biography");
      const response = page.waitForResponse(NIP05);
      net.release();
      await (await response).finished();
      // Drain the fetch continuation before checking that the new session is untouched.
      await page.evaluate(
        () => new Promise<void>((resolve) => setTimeout(resolve, 100)),
      );
      await expectChecks(page, [true, false, false]);
      await expect(page.locator(".client-account-name")).toHaveText(
        "Next Account",
      );
      await expect(page.locator('#profile-form [name="nip05"]')).toHaveValue(
        "",
      );
      await expect(page.locator('#profile-form [name="about"]')).toHaveValue(
        "Next account unsaved biography",
      );
      expect(
        await page.evaluate(() => sessionStorage.getItem("vastgoed-pubkey")),
      ).toBe(next.key);
      expect(net.signed).toHaveLength(0);
    });

    test("publishing edited NIP-05 preserves other metadata and profile tags", async ({
      page,
      baseURL,
    }) => {
      const net = await network(page, baseURL!);
      const metadata = {
        ...PROFILE,
        nip05: "previous@verification.example",
        lud16: "tips@verification.example",
        future: { nested: [1, false, "kept"] },
      };
      const tags = [["future", "preserved-profile-tag"]];
      net.fixtures.set(RELAY, [net.owner.event(metadata, tags)]);
      await login(page);
      await navigate(page, "profile");
      await expect(page.locator('#profile-form [name="nip05"]')).toHaveValue(
        metadata.nip05,
      );
      await page.locator('#profile-form [name="nip05"]').fill(PROFILE.nip05);
      await page
        .locator('#profile-form [name="about"]')
        .fill("Published biography");
      await page.locator("#profile-form button").click();
      await expect.poll(() => net.published.length).toBeGreaterThan(0);
      await expectChecks(page, [true, true, true]);
      expect(net.signed).toHaveLength(1);
      for (const event of net.published) {
        expect(event.kind).toBe(0);
        expect(event.tags).toEqual(tags);
        expect(event.created_at).toBeGreaterThan(1700000000);
        expect(JSON.parse(event.content)).toEqual({
          ...metadata,
          nip05: PROFILE.nip05,
          about: "Published biography",
        });
      }
      await expect(page.locator('#profile-form [name="nip05"]')).toHaveValue(
        PROFILE.nip05,
      );
    });
  });
}
