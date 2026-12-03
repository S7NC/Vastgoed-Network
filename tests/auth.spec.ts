import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { SignerSession } from "../src/signer-session";
import {
  finalizeEvent,
  generateSecretKey,
  getPublicKey,
  matchFilter,
  nip19,
  verifyEvent,
  type Event,
  type EventTemplate,
} from "nostr-tools";

async function setup(
  page: Page,
  extension: "none" | "reject" | "installed" = "none",
) {
  const secret = generateSecretKey();
  const key = getPublicKey(secret);
  const published = new Map<string, Event>();
  const wire: string[] = [];
  const uploads: Event[] = [];
  const controls = { pauseDiscovery: false };
  const held: (() => void)[] = [];
  const profile = finalizeEvent(
    { kind: 0, created_at: 1, tags: [], content: '{"name":"Session Owner"}' },
    secret,
  );
  let extensionSigns = 0;
  await page.route("**/*", (route) => {
    const request = route.request();
    wire.push(
      request.url(),
      JSON.stringify(request.headers()),
      request.postData() ?? "",
    );
    if (request.url() === "https://blossom.vastgoed.net/upload") {
      const body = request.postDataBuffer()!;
      const hash = createHash("sha256").update(body).digest("hex");
      const auth = JSON.parse(
        Buffer.from(
          request.headers().authorization.replace(/^Nostr /, ""),
          "base64url",
        ).toString(),
      ) as Event;
      expect(request.method()).toBe("PUT");
      expect(verifyEvent(auth)).toBe(true);
      expect(auth.kind).toBe(24242);
      expect(auth.tags).toContainEqual(["x", hash]);
      expect(auth.pubkey).toBe(key);
      uploads.push(auth);
      return route.fulfill({
        status: 201,
        json: {
          sha256: hash,
          url: `https://blossom.vastgoed.net/${hash}.webp`,
          size: body.length,
          type: "image/webp",
        },
      });
    }
    return new URL(request.url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort();
  });
  await page.routeWebSocket(/^wss:\/\//, (socket) => {
    socket.onMessage((raw) => {
      wire.push(String(raw));
      const [type, value, ...filters] = JSON.parse(String(raw));
      if (type === "REQ") {
        const respond = () => {
          for (const event of [profile, ...published.values()])
            if (filters.some((filter) => matchFilter(filter, event)))
              socket.send(JSON.stringify(["EVENT", value, event]));
          socket.send(JSON.stringify(["EOSE", value]));
        };
        if (controls.pauseDiscovery) held.push(respond);
        else respond();
      } else if (type === "EVENT") {
        const valid = verifyEvent(value);
        if (valid) published.set(value.id, value);
        socket.send(JSON.stringify(["OK", value.id, valid, ""]));
      }
    });
  });
  if (extension !== "none") {
    await page.exposeFunction("authTestSign", (template: EventTemplate) => {
      extensionSigns++;
      return finalizeEvent(template, secret);
    });
    await page.addInitScript(
      ({ key, reject }) => {
        Reflect.set(window, "authTestConnectionCalls", 0);
        Reflect.set(window, "nostr", {
          getPublicKey: async () => {
            Reflect.set(
              window,
              "authTestConnectionCalls",
              Reflect.get(window, "authTestConnectionCalls") + 1,
            );
            if (reject) throw new Error("Extension permission denied");
            return key.toUpperCase();
          },
          signEvent: (template: EventTemplate) =>
            Reflect.get(window, "authTestSign")(template),
        });
      },
      { key, reject: extension === "reject" },
    );
  }
  return {
    key,
    secret,
    published,
    wire,
    uploads,
    controls,
    heldRequests: () => held.length,
    resume() {
      controls.pauseDiscovery = false;
      held.splice(0).forEach((respond) => respond());
    },
    extensionSigns: () => extensionSigns,
  };
}

for (const width of [390, 1280]) {
  // Permission outcomes are viewport-independent; mobile covers the menu entry.
  for (const extension of width === 390
    ? (["none"] as const)
    : (["none", "installed", "reject"] as const)) {
    test(`${width}px dashboard account button starts ${extension} sign-in`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 900 });
      const network = await setup(page, extension);
      await page.goto("/dashboard/?lang=nl#editor");
      await expect(page.locator("#listing-form")).toBeVisible();
      if (width === 390) await page.locator("#client-menu").click();
      const account = page.getByRole("button", {
        name: "Een account verbinden",
        exact: true,
      });
      await expect(account).toBeVisible();
      await account.click();
      if (extension === "none") {
        await expect(page.locator("#auth-dialog")).toBeVisible();
        await expect(page.locator("#auth-nsec")).toBeFocused();
        await expect(page.locator("#auth-npub")).toBeVisible();
        await page.locator("[data-auth-cancel]").click();
        await expect(page.locator("#auth-dialog")).toHaveCount(0);
        await expect(page.locator("#listing-form")).toBeVisible();
      } else {
        await expect
          .poll(() =>
            page.evaluate(() => Reflect.get(window, "authTestConnectionCalls")),
          )
          .toBe(1);
        if (extension === "installed") {
          await expect(page.locator(".client-account-name")).toHaveText(
            "Session Owner",
          );
          expect(
            await page.evaluate(() =>
              sessionStorage.getItem("vastgoed-pubkey"),
            ),
          ).toBe(network.key);
        } else {
          await expect(page.locator("#app-message")).toContainText(
            "Extension permission denied",
          );
        }
        await expect(page.locator("#auth-dialog")).toHaveCount(0);
      }
      expect(network.extensionSigns()).toBe(0);
      expect(network.published.size).toBe(0);
    });
  }
}

async function browserState(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const values: unknown[] = [
      localStorage,
      sessionStorage,
      location.href,
      document.body.innerHTML,
      ...Array.from(document.querySelectorAll("input")).map(
        (input) => input.value,
      ),
    ];
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(name);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const store of db.objectStoreNames)
        values.push(
          await new Promise((resolve, reject) => {
            const request = db.transaction(store).objectStore(store).getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          }),
        );
      db.close();
    }
    return JSON.stringify(values);
  });
}

async function continuePublicationContext(page: Page) {
  await page.locator('[data-context-transaction="sale"]').click();
  await page.locator('[data-context-category="residential"]').click();
  await page.locator("[data-subtype-picker]").selectOption("house");
  await page.locator("#publication-context-next").click();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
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

// Render the owned production partial; index.html is maintained independently.
async function productionHeader(page: Page, withoutApp = false) {
  const header = (
    await readFile(
      new URL("../partials/site-header.hbs", import.meta.url),
      "utf8",
    )
  )
    .replace("{{@site.url}}", "/")
    .replace('{{> "brand"}}', "Vastgoed");
  await page.route("**/contact/", async (route) => {
    const response = await route.fetch();
    let body = (await response.text()).replace(
      /<header class="site-header">[\s\S]*?<\/header>/,
      header,
    );
    if (withoutApp) body = body.replace('id="app"', 'id="server-content"');
    await route.fulfill({ response, body });
  });
}

test("public header redirects before secret entry and initializes without an app root", async ({
  page,
}) => {
  await setup(page);
  await productionHeader(page, true);
  await page.goto("/contact/");
  await expect(
    page
      .locator(".primary-nav")
      .getByRole("link", { name: "Home", exact: true }),
  ).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.locator("[data-connect]").click();
  await expect(page).toHaveURL(/#signin$/);
  expect(
    new URL(page.url()).pathname === "/dashboard/" ||
      new URL(page.url()).searchParams.get("page") === "dashboard",
  ).toBe(true);
  await expect(page.getByRole("dialog", { name: "Sign In" })).toBeVisible();
});

test("header extension sign-in normalizes key case and restored Dashboard does not disconnect", async ({
  page,
}) => {
  const network = await setup(page, "installed");
  await productionHeader(page);
  await page.goto("/contact/");
  await page.locator("[data-connect]").click();
  await expect(page.locator(".client-account-name")).toHaveText(
    "Session Owner",
  );
  expect(
    await page.evaluate(() => sessionStorage.getItem("vastgoed-pubkey")),
  ).toBe(network.key);
  await page.goto("/contact/");
  await expect(page.locator("[data-connect]")).toHaveText("Dashboard");
  await page.locator("[data-connect]").click();
  await expect(page.locator(".client-account-name")).toHaveText(
    "Session Owner",
  );
  expect(
    await page.evaluate(() => sessionStorage.getItem("vastgoed-pubkey")),
  ).toBe(network.key);
});

test("extension rejection never opens a private key fallback", async ({
  page,
}) => {
  await setup(page, "reject");
  await page.goto("/dashboard/");
  await page.locator("#dashboard-connect").click();
  await expect(page.locator("#app-message")).toContainText("permission denied");
  await expect(page.locator("#auth-dialog")).toHaveCount(0);
});

test("no extension redirects to dashboard before nsec entry; cancel clears password", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/dashboard/#signin");
  const dialog = page.getByRole("dialog", { name: "Sign In" });
  await expect(dialog).toBeVisible();
  const password = dialog.getByLabel("Private key (nsec)");
  await expect(password).toHaveAttribute("type", "password");
  await password.fill("cancelled-private-key");
  await password.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.locator("#dashboard-signin-options").click();
  await expect(page.getByLabel("Private key (nsec)")).toHaveValue("");
  expect(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
  ).not.toContain("cancelled-private-key");
});

test("public mode cannot silently use installed extension; explicit choice upgrades", async ({
  page,
}) => {
  const network = await setup(page, "installed");
  await page.goto("/dashboard/#signin");
  await page
    .getByLabel("Public key (npub), read-only")
    .fill(nip19.npubEncode(network.key));
  await page
    .getByRole("button", { name: "Continue read-only", exact: true })
    .click();
  await expect(page.locator(".client-account-name")).toHaveText(
    "Session Owner",
  );
  await page.reload();
  await expect(page.locator(".client-account-name")).toHaveText(
    "Session Owner",
  );
  await page.getByRole("link", { name: "Relays", exact: true }).click();
  await page
    .getByRole("button", { name: "Save browser settings", exact: true })
    .click();
  await expect(page.locator("#app-message")).toContainText("settings saved");
  await page.getByRole("link", { name: "Profile", exact: true }).click();
  await page.locator('#profile-form [name="name"]').fill("Read only");
  await page.getByRole("button", { name: "Sign profile update" }).click();
  await expect(page.locator("#app-message")).toContainText("Install a NIP-07");
  expect(network.extensionSigns()).toBe(0);
  expect(network.published.size).toBe(0);
  await page.getByRole("link", { name: "New Listing", exact: true }).click();
  await continuePublicationContext(page);
  await page.locator('#listing-form [name="country"]').selectOption("NL");
  await page
    .locator('#listing-form [name="has_building"]')
    .selectOption("true");
  await page
    .locator('#listing-form [name="price_mode"]')
    .selectOption("on-request");
  await page.locator('#listing-form [name="title"]').fill("Read-only home");
  await page.locator('#listing-form [name="location"]').fill("Utrecht");
  await page
    .locator('#listing-form [name="description"]')
    .fill("Public listing.");
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.getByRole("link", { name: "Profile", exact: true }).click();
  await page.getByRole("button", { name: "Sign profile update" }).click();
  await expect.poll(() => network.published.size).toBe(1);
  expect(network.extensionSigns()).toBe(1);
});

test("nsec session survives rerenders and signs repeatedly without storage leaks; reload is read-only", async ({
  page,
}) => {
  const network = await setup(page);
  const nsec = nip19.nsecEncode(network.secret);
  await page.goto("/dashboard/#signin");
  await page.getByLabel("Private key (nsec)").fill(nsec);
  await page
    .getByRole("button", { name: "Sign in for this session", exact: true })
    .click();
  await expect(page.getByRole("dialog", { name: "Sign In" })).toHaveCount(0);
  await expect(page.locator(".client-account-name")).toHaveText(
    "Session Owner",
  );
  const documentId = await page.evaluate(() => {
    Reflect.set(window, "authDocument", crypto.randomUUID());
    return Reflect.get(window, "authDocument");
  });
  for (const name of ["First update", "Second update"]) {
    await page.getByRole("link", { name: "New Listing", exact: true }).click();
    await page
      .locator("#new-listing")
      .evaluate((button: HTMLButtonElement) => button.click());
    await page.getByRole("link", { name: "Profile", exact: true }).click();
    await page.locator('#profile-form [name="name"]').fill(name);
    await page.getByRole("button", { name: "Sign profile update" }).click();
    await expect
      .poll(() =>
        [...network.published.values()].some((event) =>
          event.content.includes(name),
        ),
      )
      .toBe(true);
  }
  await page.getByRole("link", { name: "Relays", exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page
    .getByRole("button", { name: "Publish these as my NIP-65 relay list" })
    .click();
  await expect
    .poll(() =>
      [...network.published.values()].some((event) => event.kind === 10002),
    )
    .toBe(true);
  expect(await page.evaluate(() => Reflect.get(window, "authDocument"))).toBe(
    documentId,
  );
  const stored = await browserState(page);
  expect(stored).not.toContain(nsec);
  expect(stored).not.toContain(Buffer.from(network.secret).toString("hex"));
  expect(network.wire.join("\n")).not.toContain(nsec);
  expect(network.wire.join("\n")).not.toContain(
    Buffer.from(network.secret).toString("hex"),
  );
  await page.reload();
  await page.getByRole("link", { name: "Profile", exact: true }).click();
  await page.getByRole("button", { name: "Sign profile update" }).click();
  await expect(page.locator("#app-message")).toContainText("Install a NIP-07");
});

for (const action of ["logout", "pagehide"] as const) {
  test(`imported signer is destroyed on ${action}`, async ({ page }) => {
    const network = await setup(page);
    await page.goto("/dashboard/#signin");
    await page
      .getByLabel("Private key (nsec)")
      .fill(nip19.nsecEncode(network.secret));
    await page
      .getByRole("button", { name: "Sign in for this session", exact: true })
      .click();
    await expect(page.locator(".client-account-name")).toHaveText(
      "Session Owner",
    );
    if (action === "logout") {
      await expect(
        page.getByRole("button", { name: "Log out", exact: true }),
      ).toBeVisible();
      await page.locator('[data-language-button="nl"]').click();
      await page
        .getByRole("button", { name: "Uitloggen", exact: true })
        .click();
      expect(
        await page.evaluate(() => sessionStorage.getItem("vastgoed-pubkey")),
      ).toBeNull();
      await page.locator('[data-language-button="en"]').click();
      await page
        .locator('#npub-login [name="npub"]')
        .fill(nip19.npubEncode(network.key));
      await page
        .getByRole("button", { name: "Load my listings", exact: true })
        .click();
    } else {
      await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    }
    await page.getByRole("link", { name: "Profile", exact: true }).click();
    await page.getByRole("button", { name: "Sign profile update" }).click();
    await expect(page.locator("#app-message")).toContainText(
      "Install a NIP-07",
    );
    expect(network.published.size).toBe(0);
  });
}

for (const action of ["Cancel", "Escape"] as const) {
  test(`${action} during account discovery invalidates the imported adoption`, async ({
    page,
  }) => {
    const network = await setup(page);
    await page.goto("/dashboard/#signin");
    network.controls.pauseDiscovery = true;
    await page
      .getByLabel("Private key (nsec)")
      .fill(nip19.nsecEncode(network.secret));
    await page
      .getByRole("button", { name: "Sign in for this session", exact: true })
      .click();
    await expect.poll(network.heldRequests).toBeGreaterThan(0);
    await expect(page.getByLabel("Private key (nsec)")).toHaveValue("");
    if (action === "Escape") await page.getByRole("dialog").press("Escape");
    else
      await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator(".client-account-name")).toHaveText(
      "Not connected",
    );
    expect(
      await page.evaluate(() => sessionStorage.getItem("vastgoed-pubkey")),
    ).toBeNull();
    network.resume();
    // A public login completing after the cancelled discovery must stay read-only.
    await page
      .locator('#npub-login [name="npub"]')
      .fill(nip19.npubEncode(network.key));
    await page
      .getByRole("button", { name: "Load my listings", exact: true })
      .click();
    await expect(page.locator(".client-account-name")).toHaveText(
      "Session Owner",
    );
    await page.getByRole("link", { name: "Profile", exact: true }).click();
    await page.getByRole("button", { name: "Sign profile update" }).click();
    await expect(page.locator("#app-message")).toContainText(
      "Install a NIP-07",
    );
    expect(network.published.size).toBe(0);
  });
}

test("cancelled extension permission response cannot adopt an identity", async ({
  page,
}) => {
  const network = await setup(page);
  await page.goto("/dashboard/#signin");
  await page.evaluate(() =>
    Reflect.set(window, "nostr", {
      getPublicKey: () =>
        new Promise((resolve) =>
          Reflect.set(window, "resolveAuthPermission", resolve),
        ),
    }),
  );
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Use browser extension", exact: true })
    .click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.evaluate(
    (key) => Reflect.get(window, "resolveAuthPermission")(key),
    network.key,
  );
  await expect(page.locator(".client-account-name")).toHaveText(
    "Not connected",
  );
  expect(
    await page.evaluate(() => sessionStorage.getItem("vastgoed-pubkey")),
  ).toBeNull();
});

test("a superseded extension rejection cannot surface an error over a newer session", async ({
  page,
}) => {
  const network = await setup(page);
  await page.goto("/dashboard/");
  await page.evaluate(() => {
    const requests: {
      resolve: (key: string) => void;
      reject: (error: Error) => void;
    }[] = [];
    Reflect.set(window, "authPermissionRequests", requests);
    Reflect.set(window, "nostr", {
      getPublicKey: () =>
        new Promise<string>((resolve, reject) =>
          requests.push({ resolve, reject }),
        ),
    });
  });
  await page.locator("#dashboard-connect").click();
  await page.locator("#dashboard-connect").click();
  await page.evaluate(
    (key) => Reflect.get(window, "authPermissionRequests")[1].resolve(key),
    network.key,
  );
  await expect(page.locator(".client-account-name")).toHaveText(
    "Session Owner",
  );
  await page.evaluate(async () => {
    Reflect.get(window, "authPermissionRequests")[0].reject(
      new Error("Superseded permission rejection"),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await expect(page.locator("#app-message")).toHaveCount(0);
});

test("imported session signs NIP-99 creation, media registration, upload authorization and an edit", async ({
  page,
}) => {
  const network = await setup(page);
  const nsec = nip19.nsecEncode(network.secret);
  const logs: string[] = [];
  page.on("console", (message) => logs.push(message.text()));
  page.on("pageerror", (error) => logs.push(error.message));
  await page.goto("/dashboard/#signin");
  await page.getByLabel("Private key (nsec)").fill(nsec);
  await page
    .getByRole("button", { name: "Sign in for this session", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const documentId = await page.evaluate(() => {
    Reflect.set(window, "authDocument", crypto.randomUUID());
    return Reflect.get(window, "authDocument");
  });
  await page.getByRole("link", { name: "New Listing", exact: true }).click();
  const form = page.locator("#listing-form");
  await continuePublicationContext(page);
  expect(network.published.size).toBe(0);
  expect(network.uploads).toHaveLength(0);
  for (const [name, value] of Object.entries({
    has_building: "true",
    price_mode: "fixed",
  }))
    await form.locator(`[name="${name}"]`).selectOption(value);
  for (const [name, value] of Object.entries({
    title: "Imported session home",
    location: "Utrecht",
    price: "250000",
    currency: "EUR",
    description: "Public session-signed listing.",
  })) {
    await openFieldGroup(page, name);
    await form.locator(`[name="${name}"]`).fill(value);
  }
  await form.locator('[name="country"]').selectOption("NL");
  await form.locator("[data-publication-language]").selectOption("en");
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 24;
    canvas.getContext("2d")!.fillRect(0, 0, 24, 24);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.locator("#image-upload").setInputFiles({
    name: "home.png",
    mimeType: "image/png",
    buffer: Buffer.from(png, "base64"),
  });
  await page
    .getByRole("button", { name: "Save local draft", exact: true })
    .click();
  await expect(page.locator("#app-message")).toHaveText(
    "Draft saved on this browser only.",
  );
  await page.locator("#composer-next").click();
  await expect(page.locator('[data-composer-go="2"]')).toHaveAttribute(
    "aria-current",
    "step",
  );
  await page.locator("#publish-listing").click();
  await expect.poll(() => network.published.size).toBe(1);
  await expect(page.locator('[data-composer-go="3"]')).toHaveAttribute(
    "aria-current",
    "step",
  );
  const initial = [...network.published.values()][0];
  await page.locator("#publish-listing").click();
  await expect.poll(() => network.uploads.length).toBe(1);
  await expect.poll(() => network.published.size).toBe(3);
  const versions = [...network.published.values()];
  expect(
    versions[1].tags.some(([name]) => name === "vastgoed-pending-media"),
  ).toBe(true);
  expect(versions[2].tags.some(([name]) => name === "image")).toBe(true);
  await page.getByRole("link", { name: "My Listings", exact: true }).click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await form
    .locator('[name="title"]')
    .fill("Edited with the same imported session");
  await page.locator("#composer-next").click();
  await expect(page.locator('[data-composer-go="2"]')).toHaveAttribute(
    "aria-current",
    "step",
  );
  await page.locator("#publish-listing").click();
  await expect.poll(() => network.published.size).toBe(4);
  const edited = [...network.published.values()][3];
  expect(edited.tags).toContainEqual(
    initial.tags.find(([name]) => name === "d"),
  );
  for (const event of [...network.published.values(), ...network.uploads]) {
    expect(event.pubkey).toBe(network.key);
    expect(verifyEvent(event)).toBe(true);
  }
  await expect(page.locator("[data-connect]")).toHaveText("Dashboard");
  await page
    .locator("[data-connect]")
    .evaluate((button: HTMLButtonElement) => button.click());
  await expect(page.locator('[data-client-view="listings"]')).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("link", { name: "Media & Storage", exact: true })
    .click();
  await page.getByRole("link", { name: "Profile", exact: true }).click();
  await page
    .locator('#profile-form [name="name"]')
    .fill("After listing and media");
  await page.getByRole("button", { name: "Sign profile update" }).click();
  await expect
    .poll(() =>
      [...network.published.values()].some((event) => event.kind === 0),
    )
    .toBe(true);
  expect(await page.evaluate(() => Reflect.get(window, "authDocument"))).toBe(
    documentId,
  );
  const stored = await browserState(page);
  for (const secret of [nsec, Buffer.from(network.secret).toString("hex")]) {
    expect(stored).not.toContain(secret);
    expect(network.wire.join("\n")).not.toContain(secret);
    expect(logs.join("\n")).not.toContain(secret);
  }
});

test("failed adoption wipes the imported signer and clears the password without echoing it", async ({
  page,
}) => {
  const network = await setup(page);
  const nsec = nip19.nsecEncode(network.secret);
  await page.goto("/contact/");
  await page.evaluate(async () => {
    const source = "/src/signer-session.ts";
    const { showSignIn } = await import(source);
    showSignIn({
      adopt: async (_key: string, signer?: SignerSession) => {
        Reflect.set(window, "failedAuthSigner", signer);
        throw new Error("Account discovery unavailable");
      },
      extension: async () => {},
    });
  });
  await page.getByLabel("Private key (nsec)").fill(nsec);
  await page
    .getByRole("button", { name: "Sign in for this session", exact: true })
    .click();
  await expect(page.getByRole("alert")).toHaveText(
    "Account discovery unavailable",
  );
  await expect(page.getByLabel("Private key (nsec)")).toHaveValue("");
  expect(
    await page.evaluate(async () => {
      try {
        await Reflect.get(window, "failedAuthSigner").sign({
          kind: 0,
          created_at: 1,
          tags: [],
          content: "",
        });
      } catch (error) {
        return String(error);
      }
    }),
  ).toContain("session has ended");
  expect(
    await page.evaluate(() =>
      JSON.stringify([localStorage, sessionStorage, document.body.innerHTML]),
    ),
  ).not.toContain(nsec);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
});
