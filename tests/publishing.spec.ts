import { expect, test, type Page } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import registry from "../src/publication-registry.json" with { type: "json" };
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

const media = "https://blossom.vastgoed.net/upload";

async function network(page: Page) {
  const origin = new URL(test.info().project.use.baseURL!).origin;
  await page.addInitScript(() => {
    const encode = HTMLCanvasElement.prototype.toBlob;
    Reflect.set(window, "__testImageEncodings", 0);
    HTMLCanvasElement.prototype.toBlob = function (...args) {
      Reflect.set(
        window,
        "__testImageEncodings",
        Reflect.get(window, "__testImageEncodings") + 1,
      );
      return encode.apply(this, args);
    };
  });
  const controls = {
    rejectAcknowledgements: false,
    rejectFinalAcknowledgements: false,
    failUpload: 0,
    supersedePending: false,
    expireAfterUpload: 0,
    rejectExpiredRegistrations: false,
    strictReadFailure: "" as "" | "close" | "closed",
    strictReadKind: 30402,
    strictReadAfterPending: false,
    current: "accepted" as "accepted" | "missing" | "superseded",
  };
  const events = new Map<string, Event>();
  const active = new Map<string, Event>();
  const currentReads = new Set<string>();
  const uploads: { auth: Event; hash: string; url: string; body: Buffer }[] =
    [];
  const attempts: { hash: string; body: Buffer }[] = [];
  const wire: string[] = [];
  const writes: { url: string; method: string; body: Buffer | null }[] = [];
  const order: string[] = [];
  const failedReads: { filter: Filter; ids: string[] }[] = [];
  const expiredRejections: string[] = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    wire.push(request.url(), JSON.stringify(request.headers()));
    if (!["GET", "HEAD"].includes(request.method())) {
      writes.push({
        url: request.url(),
        method: request.method(),
        body: request.postDataBuffer(),
      });
      wire.push(request.postDataBuffer()?.toString("latin1") ?? "");
    }
    if (request.url() === media) {
      expect(request.method()).toBe("PUT");
      const body = request.postDataBuffer()!;
      const hash = createHash("sha256").update(body).digest("hex");
      const encoded = request.headers().authorization.replace(/^Nostr /, "");
      expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
      const auth = JSON.parse(
        Buffer.from(encoded, "base64url").toString(),
      ) as Event;
      expect(Buffer.from(JSON.stringify(auth)).toString("base64url")).toBe(
        encoded,
      );
      expect(verifyEvent(auth)).toBe(true);
      expect(auth.kind).toBe(24242);
      expect(auth.tags).toContainEqual(["x", hash]);
      expect(auth.tags).toContainEqual(["t", "upload"]);
      expect(auth.tags).toContainEqual(["server", new URL(media).host]);
      const now = Math.floor((await page.evaluate(() => Date.now())) / 1000);
      expect(
        Number(auth.tags.find(([name]) => name === "expiration")?.[1]),
      ).toBeGreaterThan(now);
      expect(request.headers()["x-sha-256"]).toBe(hash);
      expect(request.headers()["content-type"]).toBe("image/webp");
      expect(request.headers().cookie).toBeUndefined();
      const listing = [...active.values()].find(
        (event) =>
          event.pubkey === auth.pubkey &&
          event.tags.some(
            (tag) => tag[0] === "vastgoed-pending-media" && tag[1] === hash,
          ),
      );
      expect(
        listing,
        "PUT must match a CURRENT accepted author listing",
      ).toBeDefined();
      expect(controls.current).toBe("accepted");
      expect(
        currentReads.has(listing!.id),
        "registration requires author/d readback before PUT",
      ).toBe(true);
      const pending = listing!.tags.filter(
        ([name]) => name === "vastgoed-pending-media",
      );
      expect(new Set(pending.map((tag) => tag[1])).size).toBe(pending.length);
      const grant = pending.find((tag) => tag[1] === hash)!;
      expect(grant).toHaveLength(4);
      expect(grant[2]).toBe(request.headers()["content-type"]);
      expect(grant[3]).toMatch(/^\d+$/);
      expect(Number(grant[3])).toBeGreaterThan(now);
      attempts.push({ hash, body });
      // Fail a selected distinct image on all three network retries, not just once.
      if (
        controls.failUpload > 0 &&
        new Set(attempts.map((attempt) => attempt.hash)).size >=
          controls.failUpload
      )
        return route.fulfill({ status: 503, body: "Upload unavailable" });
      const url = `https://blossom.vastgoed.net/${hash}.webp`;
      uploads.push({ auth, hash, url, body });
      order.push("upload");
      if (uploads.length === controls.expireAfterUpload)
        await page.clock.setSystemTime(new Date((Number(grant[3]) + 1) * 1000));
      return route.fulfill({
        status: 201,
        json: {
          sha256: hash,
          url,
          type: "image/webp",
          size: body.length,
          uploaded: 1700000000,
        },
      });
    }
    if (new URL(request.url()).origin === origin) return route.continue();
    return route.abort();
  });
  await page.routeWebSocket(/^wss:\/\//, (socket) => {
    socket.onMessage(async (raw) => {
      wire.push(String(raw));
      const [type, value, ...filters] = JSON.parse(String(raw));
      if (type === "REQ") {
        const sent = new Set<string>();
        for (const filter of filters as Filter[]) {
          const scoped =
            filter.kinds?.includes(30402) &&
            filter.authors?.length &&
            filter["#d"]?.length;
          let candidates = scoped ? [...active.values()] : [...events.values()];
          if (scoped && controls.current === "missing") candidates = [];
          if (scoped && controls.current === "superseded") {
            candidates = candidates.map((event) =>
              finalizeEvent(
                {
                  ...event,
                  created_at: event.created_at + 1,
                  tags: event.tags.filter(
                    ([name]) => name !== "vastgoed-pending-media",
                  ),
                },
                new Uint8Array(32).fill(23),
              ),
            );
          }
          for (const event of candidates) {
            if (!sent.has(event.id) && matchFilter(filter, event)) {
              if (scoped) currentReads.add(event.id);
              socket.send(JSON.stringify(["EVENT", value, event]));
              sent.add(event.id);
            }
          }
          if (
            controls.strictReadFailure &&
            filter.kinds?.includes(controls.strictReadKind) &&
            filter.authors?.length &&
            (filter["#d"] || filter["#a"] || filter["#e"]) &&
            (!controls.strictReadAfterPending ||
              [...events.values()].some((event) =>
                event.tags.some(([name]) => name === "vastgoed-pending-media"),
              ))
          ) {
            failedReads.push({ filter, ids: [...sent] });
            if (controls.strictReadFailure === "close") socket.close();
            else
              socket.send(
                JSON.stringify([
                  "CLOSED",
                  value,
                  "restricted: current read unavailable",
                ]),
              );
            return;
          }
        }
        socket.send(JSON.stringify(["EOSE", value]));
      } else if (type === "EVENT") {
        const event = value as Event;
        const valid = verifyEvent(event);
        expect(valid).toBe(true);
        if (valid) events.set(event.id, event);
        const pending = event.tags.filter(
          ([name]) => name === "vastgoed-pending-media",
        );
        const phase = pending.length
          ? "pending"
          : event.tags.some(([name]) => name === "image")
            ? "final"
            : "initial";
        const registrationNow =
          controls.rejectExpiredRegistrations && pending.length > 0
            ? Math.floor((await page.evaluate(() => Date.now())) / 1000)
            : 0;
        const expired =
          controls.rejectExpiredRegistrations &&
          pending.some((tag) => Number(tag[3]) <= registrationNow);
        if (expired) expiredRejections.push(event.id);
        const accepted =
          valid &&
          !expired &&
          !controls.rejectAcknowledgements &&
          !(phase === "final" && controls.rejectFinalAcknowledgements);
        if (accepted && event.kind === 30402) {
          expect(new Set(pending.map((tag) => tag[1])).size).toBe(
            pending.length,
          );
          const address = `${event.pubkey}:${event.tags.find(([name]) => name === "d")?.[1]}`;
          const previous = active.get(address);
          if (pending.length) {
            expect(
              previous,
              "registration requires an initial accepted listing",
            ).toBeDefined();
            expect(
              currentReads.has(previous!.id),
              "read back the current listing before registering media",
            ).toBe(true);
            for (const grant of pending) {
              expect(grant).toHaveLength(4);
              expect(grant[1]).toMatch(/^[a-f0-9]{64}$/);
              expect(grant[2]).toBe("image/webp");
              expect(grant[3]).toMatch(/^\d+$/);
            }
          }
          if (
            !previous ||
            event.created_at > previous.created_at ||
            (event.created_at === previous.created_at && event.id < previous.id)
          )
            active.set(address, event);
          if (pending.length && controls.supersedePending) {
            active.set(
              address,
              finalizeEvent(
                {
                  ...event,
                  created_at: event.created_at + 1,
                  content: "Authoritative remote description.",
                  tags: event.tags
                    .filter(
                      ([name]) =>
                        !["vastgoed-pending-media", "title", "status"].includes(
                          name,
                        ),
                    )
                    .concat([
                      ["title", "Relay revised home"],
                      ["status", "withdrawn"],
                    ]),
                },
                new Uint8Array(32).fill(23),
              ),
            );
          }
        }
        order.push(`event:${event.kind}:${phase}`);
        socket.send(
          JSON.stringify([
            "OK",
            event.id,
            accepted,
            valid
              ? expired
                ? "invalid: expired pending media registration"
                : pending.length && controls.supersedePending
                  ? "duplicate: already have this event"
                  : ""
              : "invalid signature",
          ]),
        );
      }
    });
  });
  return {
    events,
    uploads,
    attempts,
    active,
    currentReads,
    wire,
    writes,
    order,
    controls,
    failedReads,
    expiredRejections,
  };
}

async function extension(
  page: Page,
  secret: Uint8Array = new Uint8Array(32).fill(23),
) {
  const pubkey = getPublicKey(secret);
  const binding = `testSign_${randomUUID().replaceAll("-", "")}`;
  await page.exposeFunction(binding, (template: EventTemplate) =>
    finalizeEvent(template, secret),
  );
  await page.evaluate(
    ({ key, binding }) => {
      Reflect.set(window, "nostr", {
        getPublicKey: async () => key,
        signEvent: (template: EventTemplate) =>
          Reflect.get(window, binding)(template),
      });
    },
    { key: pubkey, binding },
  );
  return pubkey;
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
  const group = await control.evaluate((element) => {
    const details = element.closest("details");
    return details && !details.open;
  });
  if (group)
    await control
      .locator("xpath=ancestor::details[1]")
      .locator(":scope > summary")
      .click();
}

async function fillPublicationContext(page: Page) {
  await page.locator('[data-context-transaction="sale"]').click();
  await page.locator('[data-context-category="residential"]').click();
  await page.locator("[data-subtype-picker]").selectOption("house");
  await page.locator("#publication-context-next").click();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
  await page.locator('#listing-form [name="country"]').selectOption("NL");
  await page
    .locator('#listing-form [name="has_building"]')
    .selectOption("true");
  await page.locator("[data-publication-language]").selectOption("en");
  await page
    .locator('#listing-form [name="price_mode"]')
    .selectOption("on-request");
}

async function fillGuest(page: Page) {
  await page.goto("/dashboard/#editor");
  await expect(page.locator("#listing-form")).toBeVisible();
  await expect(page.locator("#npub-login")).toBeHidden();
  await fillPublicationContext(page);
  await page.locator('#listing-form [name="title"]').fill("Guest canal home");
  await page
    .locator('#listing-form [name="location"]')
    .fill("Utrecht, Netherlands");
  await page
    .locator('#listing-form [name="description"]')
    .fill("A public property description without private account data.");
  await openFieldGroup(page, "summary");
  await page
    .locator('#listing-form [name="summary"]')
    .fill("Locally composed summary");
}

async function photos(page: Page, duplicate = false) {
  const previous = await page.locator("#composer-photo-queue img").count();
  const pngs = await page.evaluate((duplicate) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 24;
    return ["#173c63", duplicate ? "#173c63" : "#d36f32"].map((color) => {
      const context = canvas.getContext("2d")!;
      context.fillStyle = color;
      context.fillRect(0, 0, 24, 24);
      return canvas.toDataURL("image/png").split(",")[1];
    });
  }, duplicate);
  await page.locator("#image-upload").setInputFiles([
    {
      name: "front.png",
      mimeType: "image/png",
      buffer: Buffer.from(pngs[0], "base64"),
    },
    {
      name: "garden.png",
      mimeType: "image/png",
      buffer: Buffer.from(pngs[1], "base64"),
    },
  ]);
  await expect(page.locator("#composer-photo-queue img")).toHaveCount(
    previous + 2,
  );
  await expect(page.locator("#composer-photo-queue")).toContainText(
    "Local photo, not uploaded",
  );
}

async function backup(page: Page) {
  const pending = page.waitForEvent("download");
  await page.locator("#download-key-backup").click();
  const download = await pending;
  expect(download.suggestedFilename()).toMatch(/^vastgoed-key-[a-f0-9]+\.txt$/);
  const path = await download.path();
  expect(path).not.toBeNull();
  const plaintext = await readFile(path!, "utf8");
  expect(plaintext).toContain("no membership account recovery");
  expect(plaintext).not.toMatch(/ghost member/i);
  const nsec = plaintext.match(/nsec1[a-z0-9]+/)![0];
  const npub = plaintext.match(/npub1[a-z0-9]+/)![0];
  const decoded = nip19.decode(nsec);
  if (decoded.type !== "nsec")
    throw new Error("Backup must contain a private key");
  const pubkey = getPublicKey(decoded.data);
  expect(npub).toBe(nip19.npubEncode(pubkey));
  expect(plaintext).toContain("plaintext");
  const mnemonic = plaintext.match(
    /Recovery words \(BIP39, English, 24 words\): (.+)/,
  )![1];
  expect(mnemonic.split(" ")).toHaveLength(24);
  return { nsec, npub, pubkey, mnemonic, secret: decoded.data };
}

async function privateState(page: Page) {
  return page.evaluate(async () => {
    const values: unknown[] = [];
    for (const storage of [localStorage, sessionStorage]) {
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)!;
        values.push([key, storage.getItem(key)]);
      }
    }
    let blobs = 0;
    const visit = (value: unknown): unknown => {
      if (value instanceof Blob) {
        blobs++;
        return { blob: value.size, type: value.type };
      }
      if (value instanceof ArrayBuffer)
        return Array.from(new Uint8Array(value));
      if (ArrayBuffer.isView(value))
        return Array.from(
          new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
        );
      if (Array.isArray(value)) return value.map(visit);
      if (value && typeof value === "object")
        return Object.fromEntries(
          Object.entries(value).map(([key, entry]) => [key, visit(entry)]),
        );
      return value;
    };
    for (const info of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(info.name!);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      for (const store of Array.from(db.objectStoreNames)) {
        const data = await new Promise<unknown[]>((resolve, reject) => {
          const request = db.transaction(store).objectStore(store).getAll();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        values.push(visit(data));
      }
      db.close();
    }
    const inputs = Array.from(
      document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        "input, textarea",
      ),
    ).map((input) => input.value);
    return {
      storage: JSON.stringify(values),
      dom: document.documentElement.outerHTML + JSON.stringify(inputs),
      blobs,
    };
  });
}

async function noSecretLeak(
  page: Page,
  mock: Awaited<ReturnType<typeof network>>,
  key: Awaited<ReturnType<typeof backup>>,
) {
  const state = await privateState(page);
  const surfaces =
    state.storage +
    state.dom +
    mock.wire.join("\n") +
    JSON.stringify(mock.uploads);
  expect(surfaces).not.toContain(key.nsec);
  expect(surfaces).not.toContain(key.mnemonic);
  expect(surfaces).not.toContain(Buffer.from(key.secret).toString("hex"));
  expect(surfaces).not.toContain(Array.from(key.secret).join(","));
  expect(mock.writes.every((request) => request.url === media)).toBe(true);
  for (const request of mock.writes) {
    expect(request.body?.includes(Buffer.from(key.secret))).toBe(false);
  }
  expect(mock.wire.join("\n")).not.toContain("private-newsletter@example.com");
  return state;
}

for (const width of [390, 1280]) {
  test(`${width}px new listing requires context before details without signing or uploading`, async ({
    page,
  }) => {
    const mock = await network(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/dashboard/#editor");
    const form = page.locator("#listing-form");
    const context = page.locator('[data-composer-step="0"]');
    const picker = form.locator("[data-subtype-picker]");
    await expect(context).toBeVisible();
    await expect(form.locator('[name="title"]')).toBeHidden();
    for (const name of ["transaction", "category", "propertyType"]) {
      await expect(form.locator(`[name="${name}"]`)).toHaveValue("");
      await expect(form.locator(`[name="${name}"]`)).toBeHidden();
    }
    await expect(picker).not.toHaveAttribute("name");
    await expect(picker).toBeDisabled();
    await page.locator("#publication-context-next").click();
    await expect(context).toBeVisible();
    await expect(form.locator("[data-context-error]")).toBeVisible();
    await form.locator('[data-context-transaction="rent"]').click();
    await page.locator("#publication-context-next").click();
    await expect(context).toBeVisible();
    for (const { category, subtypes } of registry.subtypeCatalogue.categories) {
      await form.locator(`[data-context-category="${category}"]`).click();
      expect(
        await picker
          .locator("option")
          .evaluateAll((options) =>
            options.map((option) => (option as HTMLOptionElement).value),
          ),
      ).toEqual(["", ...subtypes, "__custom__"]);
    }
    await page.locator("#publication-context-next").click();
    await expect(context).toBeVisible();
    await picker.selectOption("__custom__");
    await form.locator("[data-custom-subtype]").fill("Bespoke workshop");
    await expect(form.locator('[name="propertyType"]')).toHaveValue(
      "Bespoke workshop",
    );
    await page.locator("#publication-context-next").click();
    await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
    await expect(form.locator("details[open]")).toHaveCount(0);
    for (const name of ["country", "has_building", "price_mode"])
      await expect(form.locator(`[name="${name}"]`)).toBeVisible();
    await expect(form.locator('[name="offered_scope"]')).toBeHidden();
    await openFieldGroup(page, "offered_scope");
    await expect(form.locator('[name="offered_scope"]')).toBeVisible();
    await expect(form.locator('[name="price_basis"]')).toBeHidden();
    await expect(form.locator("[data-publication-location]")).toBeVisible();
    await expect(form.locator("[data-publication-pricing]")).toBeVisible();
    await page.locator("#composer-back").click();
    await expect(context).toBeVisible();
    await expect(picker).toHaveValue("__custom__");
    await expect(form.locator("[data-custom-subtype]")).toHaveValue(
      "Bespoke workshop",
    );
    expect(mock.events.size).toBe(0);
    expect(mock.writes).toHaveLength(0);
    expect(mock.uploads).toHaveLength(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
}

test("partial context draft restores unanswered choices on context step", async ({
  page,
}) => {
  const mock = await network(page);
  await page.goto("/dashboard/#editor");
  await page.locator('[data-context-transaction="rent"]').click();
  await page.locator('[data-context-category="land"]').click();
  await page.locator("#save-draft").click();
  await expect(page.locator("#app-message")).toContainText("Draft saved");
  await page.reload();
  await page.locator("#restore-draft").click();
  await expect(page.locator("#app-message")).toContainText(
    "Local draft restored",
  );
  await expect(page.locator('[data-composer-step="0"]')).toBeVisible();
  await expect(
    page.locator('[data-context-transaction="rent"]'),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator('[data-context-category="land"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(page.locator("[data-subtype-picker]")).toHaveValue("");
  await page.locator("#publication-context-next").click();
  await expect(page.locator('[data-composer-step="0"]')).toBeVisible();
  expect(mock.events.size).toBe(0);
  expect(mock.writes).toHaveLength(0);
});

test("guest CSPRNG key requires downloaded backup and acknowledgement, then uploads and signs stable NIP-99 edits", async ({
  page,
}) => {
  const mock = await network(page);
  await page.addInitScript(() => {
    const random = crypto.getRandomValues.bind(crypto);
    Reflect.set(window, "__testRandomCalls", 0);
    crypto.getRandomValues = function <T extends ArrayBufferView>(array: T): T {
      if (array.byteLength >= 32)
        Reflect.set(
          window,
          "__testRandomCalls",
          Reflect.get(window, "__testRandomCalls") + 1,
        );
      return random(array);
    };
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await fillGuest(page);
  await page.locator('[data-client-nav="email"]').click();
  await page
    .locator('[data-dashboard-preview-newsletter] input[type="email"]')
    .fill("private-newsletter@example.com");
  await page.locator('[data-client-nav="editor"]').click();
  expect(
    await page.evaluate(() => Reflect.get(window, "nostr")),
  ).toBeUndefined();
  await photos(page);
  await expect(page.locator("#upload-queued-photos")).toBeDisabled();
  expect(mock.uploads).toHaveLength(0);
  const randomCalls = await page.evaluate(() =>
    Reflect.get(window, "__testRandomCalls"),
  );
  await page.locator("#composer-next").click();
  await page.locator("#generate-listing-key").click();
  expect(
    await page.evaluate(() => Reflect.get(window, "__testRandomCalls")),
  ).toBeGreaterThan(randomCalls);
  await expect(page.locator("#key-backup-confirmed")).toBeDisabled();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "Download your private key backup and confirm",
  );
  expect(mock.events.size).toBe(0);
  expect(mock.uploads).toHaveLength(0);
  const key = await backup(page);
  await expect(page.locator(".publishing-public-key")).toHaveText(key.npub);
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "Download your private key backup and confirm",
  );
  await expect(page.locator("#upload-queued-photos")).toBeDisabled();
  expect(mock.events.size).toBe(0);
  expect(mock.uploads).toHaveLength(0);
  await noSecretLeak(page, mock, key);
  await page.locator("#key-backup-confirmed").check();
  await expect(page.locator("#upload-queued-photos")).toBeDisabled();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "1/1 relays acknowledged",
  );
  expect(mock.uploads).toHaveLength(0);
  const initial = [...mock.events.values()][0];
  expect(initial.tags.some((tag) => tag[0] === "image")).toBe(false);
  expect(initial.tags).toContainEqual(["vastgoed-schema", "0.2.0-draft"]);
  expect(initial.tags).toContainEqual(["vastgoed-language", "en"]);
  for (const [field, value] of Object.entries({
    category: "residential",
    transaction: "sale",
    country: "NL",
    jurisdiction: "NL",
    has_building: "true",
    price_mode: "on-request",
  }))
    expect(initial.tags).toContainEqual(["vastgoed", field, value]);
  expect(initial.tags.some((tag) => tag[0] === "vastgoed-pending-media")).toBe(
    false,
  );
  await expect(page.locator('[data-composer-go="3"]')).toHaveAttribute(
    "aria-current",
    "step",
  );
  await page.locator("#publish-listing").click();
  await expect.poll(() => mock.events.size).toBe(3);
  expect(mock.uploads).toHaveLength(2);
  expect(
    mock.uploads.every((upload) => upload.auth.pubkey === key.pubkey),
  ).toBe(true);
  expect(mock.order).toEqual([
    "event:30402:initial",
    "event:30402:pending",
    "upload",
    "upload",
    "event:30402:final",
  ]);
  expect(mock.events.size).toBe(3);
  const registration = [...mock.events.values()][1];
  expect(
    registration.tags.filter(([name]) => name === "vastgoed-pending-media"),
  ).toHaveLength(2);
  expect(registration.tags.some(([name]) => name === "image")).toBe(false);
  const original = [...mock.events.values()][2];
  expect(
    original.tags.some(([name]) => name === "vastgoed-pending-media"),
  ).toBe(false);
  expect(original.tags).toContainEqual(
    initial.tags.find((tag) => tag[0] === "d"),
  );
  expect(original.tags).toContainEqual(
    initial.tags.find((tag) => tag[0] === "published_at"),
  );
  expect(original.kind).toBe(30402);
  expect(original.pubkey).toBe(key.pubkey);
  expect(verifyEvent(original)).toBe(true);
  expect(original.tags).toContainEqual(["t", "real-estate"]);
  for (const upload of mock.uploads)
    expect(original.tags).toContainEqual(["image", upload.url]);
  const identifier = original.tags.find((tag) => tag[0] === "d");
  expect(identifier?.[1]).toBeTruthy();
  await expect(page.locator("#generate-listing-key")).toBeDisabled();
  await page.locator("#composer-back").click();
  await page.locator('#listing-form [name="title"]').fill("Updated guest home");
  await page.locator("#composer-next").click();
  await page.locator("#publish-listing").click();
  await expect.poll(() => mock.events.size).toBe(4);
  const updated = [...mock.events.values()][3];
  expect(updated.pubkey).toBe(key.pubkey);
  expect(updated.tags).toContainEqual(identifier);
  expect(updated.tags).toContainEqual(["title", "Updated guest home"]);
  expect(verifyEvent(updated)).toBe(true);
  expect(mock.uploads).toHaveLength(2);
  await noSecretLeak(page, mock, key);
  expect(errors).toEqual([]);
});

test("explicit queued upload requires initial relay acknowledgement and does not publish the photo update", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await photos(page);
  await page.locator("#composer-next").click();
  await page.locator("#generate-listing-key").click();
  const key = await backup(page);
  await expect(page.locator("#upload-queued-photos")).toBeDisabled();
  expect(mock.uploads).toHaveLength(0);
  await page.locator("#key-backup-confirmed").check();
  await expect(page.locator("#upload-queued-photos")).toBeDisabled();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#upload-queued-photos")).toBeEnabled();
  await page.locator("#upload-queued-photos").click();
  await expect(page.locator("#app-message")).toContainText(
    "Photograph uploaded",
  );
  expect(mock.uploads).toHaveLength(2);
  expect(
    mock.uploads.every((upload) => upload.auth.pubkey === key.pubkey),
  ).toBe(true);
  expect(mock.events.size).toBe(2);
  const registration = [...mock.events.values()][1];
  expect(
    registration.tags.filter(([name]) => name === "vastgoed-pending-media"),
  ).toHaveLength(2);
  expect(registration.tags.some(([name]) => name === "image")).toBe(false);
  expect(mock.order).toEqual([
    "event:30402:initial",
    "event:30402:pending",
    "upload",
    "upload",
  ]);
  await expect(page.locator("#upload-queued-photos")).toBeDisabled();
  await expect(page.locator("#composer-photo-queue")).not.toContainText(
    "Local photo, not uploaded",
  );
  await noSecretLeak(page, mock, key);
  await page.locator("#publish-listing").click();
  await expect.poll(() => mock.events.size).toBe(3);
  const final = [...mock.events.values()][2];
  expect(final.tags.some(([name]) => name === "vastgoed-pending-media")).toBe(
    false,
  );
  for (const upload of mock.uploads)
    expect(final.tags).toContainEqual(["image", upload.url]);
  expect(mock.uploads).toHaveLength(2);
});

test("choosing an extension preserves guest fields and queued photos; publish uploads pending photos", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await photos(page);
  const pubkey = await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await expect(page.locator(".publishing-public-key")).toHaveText(
    nip19.npubEncode(pubkey),
  );
  await expect(page.locator('#listing-form [name="title"]')).toHaveValue(
    "Guest canal home",
  );
  for (const [field, value] of Object.entries({
    category: "residential",
    transaction: "sale",
    country: "NL",
    jurisdiction: "NL",
    has_building: "true",
    publicationLanguage: "en",
    price_mode: "on-request",
  }))
    await expect(page.locator(`#listing-form [name="${field}"]`)).toHaveValue(
      value,
    );
  await expect(page.locator('#listing-form [name="location"]')).toHaveValue(
    "Utrecht, Netherlands",
  );
  await expect(page.locator('#listing-form [name="summary"]')).toHaveValue(
    "Locally composed summary",
  );
  await expect(page.locator("#composer-photo-queue img")).toHaveCount(2);
  expect(mock.uploads).toHaveLength(0);
  await page.locator("#publish-listing").click();
  await expect.poll(() => mock.events.size).toBe(1);
  expect(mock.uploads).toHaveLength(0);
  await page.locator("#publish-listing").click();
  await expect.poll(() => mock.events.size).toBe(3);
  expect(mock.uploads).toHaveLength(2);
  expect([...mock.events.values()][0].pubkey).toBe(pubkey);
  expect([...mock.events.values()][0].content).toBe(
    "A public property description without private account data.",
  );
  await expect(page.locator("#generate-listing-key")).toBeDisabled();
});

test("guest local drafts restore actual Blob photos after reload, without persisting the generated private key", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await photos(page);
  await page.locator("#save-draft").click();
  await expect(page.locator("#app-message")).toContainText("Draft saved");
  const state = await privateState(page);
  expect(state.blobs).toBe(2);
  await page.reload();
  await page.locator("#restore-draft").click();
  await expect(page.locator("#app-message")).toContainText(
    "Local draft restored",
  );
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
  await expect(page.locator('#listing-form [name="title"]')).toHaveValue(
    "Guest canal home",
  );
  await expect(page.locator("#composer-photo-queue img")).toHaveCount(2);
  await expect
    .poll(() =>
      page
        .locator("#composer-photo-queue img")
        .evaluateAll((images) =>
          images.every(
            (image) =>
              (image as HTMLImageElement).complete &&
              (image as HTMLImageElement).naturalWidth === 24,
          ),
        ),
    )
    .toBe(true);
  await expect(page.locator(".key-backup-panel")).toBeHidden();
  await page.locator("#composer-next").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    /identity|extension/i,
  );
  expect(mock.events.size).toBe(0);
  expect(mock.uploads).toHaveLength(0);
  // Private-key recovery is separate from the composer and public-key lookup.
  await expect(
    page.locator('#listing-form [name="nsec"], #npub-login [name="nsec"]'),
  ).toHaveCount(0);
  await expect(page.locator("#auth-dialog")).toHaveCount(0);
  await page.locator("#generate-listing-key").click();
  const key = await backup(page);
  await page.locator("#save-draft").click();
  await expect(page.locator("#app-message")).toContainText("Draft saved");
  await noSecretLeak(page, mock, key);
  // Simulate closing the generated-key session before external signer recovery.
  await page.locator("#switch-account").click();
  await page.locator('#npub-login [name="npub"]').fill(key.npub);
  await page.locator("#npub-login button").click();
  await expect(page.locator(".client-account-key")).toHaveAttribute(
    "title",
    key.npub,
  );
  await page.locator('[data-client-nav="editor"]').click();
  await page.locator("#restore-draft").click();
  await expect(page.locator("#composer-photo-queue img")).toHaveCount(2);
  await extension(page, key.secret);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect.poll(() => mock.events.size).toBe(1);
  expect([...mock.events.values()][0].pubkey).toBe(key.pubkey);
  await noSecretLeak(page, mock, key);
});

test("generated public identity is memory-only rather than a persisted read-only login", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await page.locator("#composer-next").click();
  await page.locator("#generate-listing-key").click();
  const key = await backup(page);
  const state = await noSecretLeak(page, mock, key);
  expect.soft(state.storage).not.toContain(key.pubkey);
  expect.soft(state.storage).not.toContain(key.npub);
  await page.reload();
  await expect(page.locator(".publishing-public-key")).toBeHidden();
  await expect(page.locator(".client-account-name")).toHaveText(
    "Not connected",
  );
});

for (const action of ["disconnect", "pagehide"] as const) {
  test(`generated signer is destroyed on ${action}`, async ({ page }) => {
    const mock = await network(page);
    await fillGuest(page);
    await page.locator("#composer-next").click();
    await page.locator("#generate-listing-key").click();
    const key = await backup(page);
    await page.locator("#key-backup-confirmed").check();
    if (action === "disconnect") await page.locator("#switch-account").click();
    else await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    if (action === "disconnect") {
      await page.locator('[data-client-nav="editor"]').click();
      await fillPublicationContext(page);
    }
    await expect(page.locator(".key-backup-panel")).toBeHidden();
    if (action === "pagehide") await page.locator("#composer-back").click();
    await page
      .locator('#listing-form [name="title"]')
      .fill("Cannot sign after reset");
    await page.locator('#listing-form [name="location"]').fill("Utrecht");
    await page
      .locator('#listing-form [name="description"]')
      .fill("Reset signer test");
    await page.locator("#composer-next").click();
    await page.locator("#publish-listing").click();
    await expect(page.locator("#app-message")).toContainText(
      /identity|extension/i,
    );
    expect(mock.events.size).toBe(0);
    expect(mock.uploads).toHaveLength(0);
    const state = await noSecretLeak(page, mock, key);
    expect.soft(state.storage).not.toContain(key.pubkey);
    await expect(page.locator(".publishing-public-key")).toBeHidden();
  });
}

test("initial acknowledgement gates photos and retry sends the identical event without losing unsaved info", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await expect(page.locator('[data-composer-go="3"]')).toBeDisabled();
  await photos(page);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  mock.controls.rejectAcknowledgements = true;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "No relay acknowledged",
  );
  await expect(page.locator("#composer-status")).toContainText(
    "Awaiting relay acknowledgement",
  );
  await expect(page.locator('[data-composer-go="3"]')).toBeDisabled();
  expect(mock.uploads).toHaveLength(0);
  const initial = [...mock.events.values()][0];
  expect(initial.tags.some((tag) => tag[0] === "image")).toBe(false);
  await page.locator("#composer-back").click();
  await page
    .locator('#listing-form [name="title"]')
    .fill("Unsaved while retrying");
  await page.locator("#composer-next").click();
  const review = page.locator("[data-publication-review]");
  await expect(review).toContainText("Guest canal home");
  await expect(review).not.toContainText("Unsaved while retrying");
  await expect(review).toContainText("exact signed version");
  mock.controls.rejectAcknowledgements = false;
  await page.locator("#publish-listing").click();
  await expect(page.locator('[data-composer-go="3"]')).toHaveAttribute(
    "aria-current",
    "step",
  );
  expect(mock.events.size).toBe(1);
  expect([...mock.events.values()][0].id).toBe(initial.id);
  expect(mock.order).toEqual(["event:30402:initial", "event:30402:initial"]);
  await page.locator("#composer-back").click();
  await expect(page.locator('#listing-form [name="title"]')).toHaveValue(
    "Unsaved while retrying",
  );
  await page.locator('[data-composer-go="3"]').click();
  await page.locator("#finish-listing").click();
  await expect(page.locator("#composer-status")).toContainText(
    "Listing published",
  );
  expect(mock.uploads).toHaveLength(0);
});

test("partial photo upload and rejected photo update recover without reuploading or changing address", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await photos(page);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#upload-queued-photos")).toBeEnabled();
  const initial = [...mock.events.values()][0];
  mock.controls.failUpload = 2;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toHaveClass(/error/);
  expect(mock.uploads).toHaveLength(1);
  expect(mock.events.size).toBe(2);
  const registration = [...mock.events.values()][1];
  expect(
    registration.tags.filter(([name]) => name === "vastgoed-pending-media"),
  ).toHaveLength(2);
  expect(mock.attempts).toHaveLength(4);
  expect(
    mock.attempts
      .slice(1)
      .every((attempt) => attempt.body.equals(mock.attempts[1].body)),
  ).toBe(true);
  mock.controls.failUpload = 0;
  mock.controls.rejectFinalAcknowledgements = true;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "No relay acknowledged",
  );
  expect(mock.uploads).toHaveLength(2);
  const update = [...mock.events.values()].at(-1)!;
  expect(update.tags.some(([name]) => name === "vastgoed-pending-media")).toBe(
    false,
  );
  for (const upload of mock.uploads)
    expect(update.tags).toContainEqual(["image", upload.url]);
  expect(update.tags).toContainEqual(
    initial.tags.find((tag) => tag[0] === "d"),
  );
  expect(update.tags).toContainEqual(
    initial.tags.find((tag) => tag[0] === "published_at"),
  );
  expect(update.pubkey).toBe(initial.pubkey);
  mock.controls.rejectFinalAcknowledgements = false;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#composer-status")).toContainText(
    "Your changes are acknowledged",
  );
  expect([...mock.events.values()].at(-1)).toEqual(update);
  expect(mock.uploads).toHaveLength(2);
  expect(
    mock.attempts.filter(({ hash }) => hash === mock.uploads[0].hash),
  ).toHaveLength(1);
  expect(
    await page.evaluate(() => Reflect.get(window, "__testImageEncodings")),
  ).toBe(2);
  expect(mock.order.slice(-2)).toEqual([
    "event:30402:final",
    "event:30402:final",
  ]);
});

test("listing info validates before signer selection on mobile", async ({
  page,
}) => {
  await network(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await fillGuest(page);
  await page.locator('#listing-form [name="title"]').fill("");
  await page.locator("#composer-next").click();
  await expect(page.locator('[data-composer-go="1"]')).toHaveAttribute(
    "aria-current",
    "step",
  );
  await expect(page.locator("#choose-extension")).toBeHidden();
  await expect(page.locator('[data-composer-go="3"]')).toBeDisabled();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.locator('#listing-form [name="title"]').fill("Mobile property");
  await page.locator("#composer-next").click();
  await expect(page.locator("#choose-extension")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await extension(page);
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#finish-listing")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.locator("#finish-listing").click();
  await expect(page.locator("#composer-status")).toContainText(
    "Listing published",
  );
});

for (const current of ["missing", "superseded"] as const) {
  test(`pending registration does not authorize PUT when current listing is ${current}`, async ({
    page,
  }) => {
    const mock = await network(page);
    await fillGuest(page);
    await photos(page);
    await extension(page);
    await page.locator("#composer-next").click();
    await page.locator("#choose-extension").click();
    await page.locator("#publish-listing").click();
    await expect(page.locator("#upload-queued-photos")).toBeEnabled();
    mock.controls.current = current;
    await page.locator("#upload-queued-photos").click();
    await expect(page.locator("#app-message")).toHaveClass(/error/);
    expect(mock.events.size).toBe(1);
    expect(
      [...mock.events.values()][0].tags.some(
        ([name]) => name === "vastgoed-pending-media",
      ),
    ).toBe(false);
    expect(mock.writes).toHaveLength(0);
    expect(mock.attempts).toHaveLength(0);
    expect(mock.uploads).toHaveLength(0);
  });
}

test("duplicate OK for a superseded pending registration does not authorize PUT", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await photos(page);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#upload-queued-photos")).toBeEnabled();
  mock.controls.supersedePending = true;
  await page.locator("#upload-queued-photos").click();
  await expect(page.locator("#app-message")).toContainText(
    "current relay listing differs from the signed update",
  );
  await expect(page.locator("#app-message")).toHaveClass(/error/);
  expect(mock.events.size).toBe(2);
  const registration = [...mock.events.values()][1];
  expect(
    registration.tags.filter(([name]) => name === "vastgoed-pending-media"),
  ).toHaveLength(2);
  const current = [...mock.active.values()][0];
  expect(current.id).not.toBe(registration.id);
  expect(current.created_at).toBeGreaterThan(registration.created_at);
  expect(current.tags.some(([name]) => name === "vastgoed-pending-media")).toBe(
    false,
  );
  expect(mock.currentReads.has(current.id)).toBe(true);
  expect(mock.currentReads.has(registration.id)).toBe(false);
  expect(mock.order).toEqual(["event:30402:initial", "event:30402:pending"]);
  expect(mock.writes).toHaveLength(0);
  expect(mock.attempts).toHaveLength(0);
  expect(mock.uploads).toHaveLength(0);
  await expect(page.locator('[data-composer-go="1"]')).toHaveAttribute(
    "aria-current",
    "step",
  );
  await expect(page.locator('#listing-form [name="title"]')).toBeVisible();
  await expect(page.locator('#listing-form [name="title"]')).toHaveValue(
    "Relay revised home",
  );
  await expect(page.locator('#listing-form [name="status"]')).toHaveValue(
    "withdrawn",
  );
  await expect(page.locator('#listing-form [name="description"]')).toHaveValue(
    current.content,
  );
  await expect(page.locator("#composer-status")).not.toContainText(
    "Awaiting relay acknowledgement",
  );
  await expect(page.locator("#composer-photo-queue img")).toHaveCount(2);
});

for (const change of ["withdrawn", "content"] as const) {
  test(`final photo publication rejects a newer ${change} revision after all explicit uploads succeeded`, async ({
    page,
  }) => {
    const mock = await network(page);
    await fillGuest(page);
    await photos(page);
    await extension(page);
    await page.locator("#composer-next").click();
    await page.locator("#choose-extension").click();
    await page.locator("#publish-listing").click();
    await expect(page.locator("#upload-queued-photos")).toBeEnabled();
    await page.locator("#upload-queued-photos").click();
    await expect(page.locator("#app-message")).toContainText(
      "Photograph uploaded",
    );
    await expect(page.locator("#upload-queued-photos")).toBeDisabled();
    await expect(page.locator("#composer-photo-queue")).not.toContainText(
      "Local photo, not uploaded",
    );
    expect(mock.uploads).toHaveLength(2);
    const [address, registration] = [...mock.active.entries()][0];
    const current = finalizeEvent(
      {
        ...registration,
        created_at: registration.created_at + 1,
        content:
          change === "content"
            ? "Changed remotely after the uploads."
            : registration.content,
        tags:
          change === "withdrawn"
            ? registration.tags
                .filter(([name]) => name !== "status")
                .concat([["status", "withdrawn"]])
            : registration.tags,
      },
      new Uint8Array(32).fill(23),
    );
    mock.active.set(address, current);
    await page.locator("#publish-listing").click();
    await expect(page.locator("#app-message")).toContainText(
      "current relay listing changed before the final photo update",
    );
    await expect(page.locator("#app-message")).toHaveClass(/error/);
    expect(mock.currentReads.has(current.id)).toBe(true);
    expect(mock.events.size).toBe(2);
    expect(mock.order).toEqual([
      "event:30402:initial",
      "event:30402:pending",
      "upload",
      "upload",
    ]);
    expect(mock.writes).toHaveLength(2);
    expect(mock.attempts).toHaveLength(2);
    expect(mock.uploads).toHaveLength(2);
    expect(mock.active.get(address)).toEqual(current);
  });
}

for (const failure of ["close", "closed"] as const) {
  for (const kind of [30402, 5]) {
    for (const afterPending of [false, true]) {
      test(`strict current kind ${kind} ${failure} before EOSE blocks ${afterPending ? "pending readback and PUT" : "registration"}`, async ({
        page,
      }) => {
        const mock = await network(page);
        await fillGuest(page);
        await photos(page);
        await extension(page);
        await page.locator("#composer-next").click();
        await page.locator("#choose-extension").click();
        await page.locator("#publish-listing").click();
        await expect(page.locator("#upload-queued-photos")).toBeEnabled();
        mock.currentReads.clear();
        mock.controls.strictReadFailure = failure;
        mock.controls.strictReadKind = kind;
        mock.controls.strictReadAfterPending = afterPending;
        await page.locator("#upload-queued-photos").click();
        await expect(page.locator("#app-message")).toContainText("before EOSE");
        await expect(page.locator("#app-message")).toHaveClass(/error/);
        expect(mock.failedReads.length).toBeGreaterThan(0);
        expect(
          mock.failedReads.every(({ filter }) => filter.kinds?.includes(kind)),
        ).toBe(true);
        const last = [...mock.events.values()].at(-1)!;
        expect(
          mock.currentReads.has(last.id),
          "receiving a listing EVENT is not a completed current read",
        ).toBe(true);
        expect(mock.events.size).toBe(afterPending ? 2 : 1);
        expect(
          last.tags.some(([name]) => name === "vastgoed-pending-media"),
        ).toBe(afterPending);
        expect(mock.writes).toHaveLength(0);
        expect(mock.attempts).toHaveLength(0);
        expect(mock.uploads).toHaveLength(0);
        if (afterPending) {
          await expect(page.locator("#composer-status")).toContainText(
            "Awaiting relay acknowledgement",
          );
          await expect(page.locator("#reconcile-pending-media")).toBeVisible();
        }
      });
    }
  }
}

test("rejected registration sends no PUT and retries the exact signed pending event", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await photos(page);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#upload-queued-photos")).toBeEnabled();
  mock.controls.rejectAcknowledgements = true;
  await page.locator("#upload-queued-photos").click();
  await expect(page.locator("#app-message")).toContainText(
    "No relay acknowledged",
  );
  const registration = [...mock.events.values()][1];
  expect(
    registration.tags.filter(([name]) => name === "vastgoed-pending-media"),
  ).toHaveLength(2);
  expect(mock.writes).toHaveLength(0);
  mock.controls.rejectAcknowledgements = false;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#composer-status")).not.toContainText("Awaiting");
  expect([...mock.events.values()][1]).toEqual(registration);
  expect(mock.order.slice(0, 3)).toEqual([
    "event:30402:initial",
    "event:30402:pending",
    "event:30402:pending",
  ]);
  expect(mock.events.size).toBe(2);
  await page.locator("#upload-queued-photos").click();
  await expect.poll(() => mock.uploads.length).toBe(2);
  expect(mock.attempts).toHaveLength(2);
});

test("reconciliation refuses a still-valid ambiguous media registration without replacing its signed retry", async ({
  page,
}) => {
  await page.clock.install();
  const mock = await network(page);
  await fillGuest(page);
  await photos(page);
  const author = await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#reconcile-pending-media")).toBeHidden();
  await expect(page.locator("#upload-queued-photos")).toBeEnabled();
  mock.controls.rejectAcknowledgements = true;
  await page.locator("#upload-queued-photos").click();
  await expect(page.locator("#app-message")).toContainText(
    "No relay acknowledged",
  );
  const registration = [...mock.events.values()][1];
  expect(
    registration.tags.filter(([name]) => name === "vastgoed-pending-media"),
  ).toHaveLength(2);
  await expect(page.locator("#reconcile-pending-media")).toBeVisible();
  const wireLength = mock.wire.length;
  await page.locator("#reconcile-pending-media").click();
  await expect(page.locator("#app-message")).toContainText(
    "registration is still valid. Retry the identical signed event",
  );
  await expect(page.locator("#composer-status")).toContainText(
    "Awaiting relay acknowledgement",
  );
  expect(mock.wire).toHaveLength(wireLength);
  await page.locator("#save-draft").click();
  await expect(page.locator("#app-message")).toContainText("Draft saved");
  const pending = await page.evaluate(async (author) => {
    const path = "/src/storage.ts";
    const { readLocal } = await import(/* @vite-ignore */ path);
    return (await readLocal(`draft:${author}`, null)).pending;
  }, author);
  expect(pending).toEqual(JSON.parse(JSON.stringify(registration)));
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "No relay acknowledged",
  );
  expect([...mock.events.values()]).toHaveLength(2);
  expect([...mock.events.values()][1]).toEqual(registration);
  expect(mock.order).toEqual([
    "event:30402:initial",
    "event:30402:pending",
    "event:30402:pending",
  ]);
  expect(mock.writes).toHaveLength(0);
  expect(mock.attempts).toHaveLength(0);
  expect(mock.uploads).toHaveLength(0);
});

for (const acceptedVersion of ["initial", "expired registration"] as const) {
  test(`expired unresolved media reconciles against the current ${acceptedVersion} and reuses retained bytes`, async ({
    page,
  }) => {
    await page.clock.install();
    const mock = await network(page);
    await fillGuest(page);
    await photos(page);
    const author = await extension(page);
    await page.locator("#composer-next").click();
    await page.locator("#choose-extension").click();
    await page.locator("#publish-listing").click();
    await expect(page.locator("#upload-queued-photos")).toBeEnabled();
    mock.controls.rejectAcknowledgements = true;
    await page.locator("#upload-queued-photos").click();
    await expect(page.locator("#app-message")).toContainText(
      "No relay acknowledged",
    );
    const [initial, registration] = [...mock.events.values()];
    const grants = registration.tags.filter(
      ([name]) => name === "vastgoed-pending-media",
    );
    expect(grants).toHaveLength(2);
    await page
      .locator("#reconcile-pending-media")
      .waitFor({ state: "visible" });
    const snapshot = () =>
      page.evaluate(async (author) => {
        const path = "/src/storage.ts";
        const { readLocal } = await import(/* @vite-ignore */ path);
        const draft = await readLocal(`draft:${author}`, null);
        return {
          pending: draft.pending,
          editing: draft.editing,
          prepared: await Promise.all(
            draft.photos.map(
              async (photo: { prepared: { hash: string; blob: Blob } }) => ({
                hash: photo.prepared.hash,
                type: photo.prepared.blob.type,
                bytes: Array.from(
                  new Uint8Array(await photo.prepared.blob.arrayBuffer()),
                ),
              }),
            ),
          ),
        };
      }, author);
    await page.locator("#save-draft").click();
    await expect(page.locator("#app-message")).toContainText("Draft saved");
    const retained = await snapshot();
    expect(retained.pending).toEqual(JSON.parse(JSON.stringify(registration)));
    expect(retained.prepared.map((photo) => photo.hash).sort()).toEqual(
      grants.map((tag) => tag[1]).sort(),
    );
    await page.evaluate(() => {
      HTMLCanvasElement.prototype.toBlob = () => {
        throw new Error("Reconciliation must preserve prepared photo bytes");
      };
    });
    const expiry = Math.max(...grants.map((tag) => Number(tag[3])));
    await page.clock.setSystemTime(new Date((expiry + 1) * 1000));
    const [address] = [...mock.active.keys()];
    const accepted = acceptedVersion === "initial" ? initial : registration;
    mock.active.set(address, accepted);
    mock.controls.rejectAcknowledgements = false;
    mock.controls.rejectExpiredRegistrations = true;
    await page.locator("#publish-listing").click();
    await expect(page.locator("#app-message")).toContainText(
      "No relay acknowledged",
    );
    expect(mock.expiredRejections).toEqual([registration.id]);
    expect([...mock.events.values()][1]).toEqual(registration);
    expect(mock.events.size).toBe(2);
    expect(mock.writes).toHaveLength(0);

    // An incomplete authoritative read cannot clear the unresolved signed event.
    mock.controls.strictReadFailure = "closed";
    mock.controls.strictReadKind = 5;
    await page.locator("#reconcile-pending-media").click();
    await expect(page.locator("#app-message")).toContainText(
      "CLOSED before EOSE",
    );
    await expect(page.locator("#composer-status")).toContainText(
      "Awaiting relay acknowledgement",
    );
    await expect(page.locator("#reconcile-pending-media")).toBeVisible();
    expect(mock.events.size).toBe(2);
    expect(mock.writes).toHaveLength(0);
    mock.controls.strictReadFailure = "";
    await page.locator("#reconcile-pending-media").click();
    await expect(page.locator("#app-message")).toContainText(
      "Expired photo registration reconciled",
    );
    await expect(page.locator('[data-composer-go="1"]')).toHaveAttribute(
      "aria-current",
      "step",
    );
    await expect(page.locator("#reconcile-pending-media")).toBeHidden();
    await expect(page.locator("#composer-status")).not.toContainText(
      "Awaiting relay acknowledgement",
    );
    await expect(page.locator('#listing-form [name="title"]')).toHaveValue(
      initial.tags.find(([name]) => name === "title")![1],
    );
    await expect(page.locator("#composer-photo-queue img")).toHaveCount(2);
    expect(mock.currentReads.has(accepted.id)).toBe(true);
    await page.locator("#save-draft").click();
    await expect(page.locator("#app-message")).toContainText("Draft saved");
    const reconciled = await snapshot();
    expect(reconciled.pending).toBeNull();
    expect(reconciled.editing).toEqual(JSON.parse(JSON.stringify(accepted)));
    expect(reconciled.prepared).toEqual(retained.prepared);
    await page.locator("#composer-next").click();
    await page.locator("#publish-listing").click();
    await expect(page.locator('[data-composer-go="3"]')).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(mock.events.size).toBe(3);
    expect(mock.uploads).toHaveLength(0);
    await page.locator("#publish-listing").click();
    await expect(page.locator("#composer-status")).toContainText(
      "Your changes are acknowledged",
    );
    expect(mock.events.size).toBe(5);
    const renewed = [...mock.events.values()][3];
    expect(renewed.id).not.toBe(registration.id);
    const freshGrants = renewed.tags.filter(
      ([name]) => name === "vastgoed-pending-media",
    );
    expect(freshGrants.map((tag) => tag.slice(0, 3))).toEqual(
      grants.map((tag) => tag.slice(0, 3)),
    );
    expect(freshGrants.every((tag) => Number(tag[3]) > expiry)).toBe(true);
    expect(mock.uploads).toHaveLength(2);
    expect(mock.attempts).toHaveLength(2);
    for (const photo of retained.prepared) {
      const upload = mock.uploads.find(({ hash }) => hash === photo.hash)!;
      expect(upload.body.equals(Buffer.from(photo.bytes))).toBe(true);
      expect(photo.type).toBe("image/webp");
    }
    expect(
      await page.evaluate(() => Reflect.get(window, "__testImageEncodings")),
    ).toBe(2);
    const final = [...mock.events.values()][4];
    expect(final.tags.some(([name]) => name === "vastgoed-pending-media")).toBe(
      false,
    );
    expect(final.tags).toContainEqual(
      initial.tags.find(([name]) => name === "d"),
    );
    for (const upload of mock.uploads)
      expect(final.tags).toContainEqual(["image", upload.url]);
  });
}

test("duplicate photo hashes register once and reuse the known descriptor", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await photos(page, true);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#upload-queued-photos")).toBeEnabled();
  await page.locator("#upload-queued-photos").click();
  await expect(page.locator("#app-message")).toContainText(
    "Photograph uploaded",
  );
  expect(mock.attempts).toHaveLength(1);
  expect(
    [...mock.events.values()][1].tags.filter(
      ([name]) => name === "vastgoed-pending-media",
    ),
  ).toHaveLength(1);
  await expect(page.locator("#composer-photo-queue")).not.toContainText(
    "Local photo, not uploaded",
  );
  // Queue the same bytes again after a successful descriptor is already known.
  await photos(page, true);
  await page.locator("#publish-listing").click();
  await expect(page.locator("#composer-status")).toContainText(
    "Your changes are acknowledged",
  );
  expect(mock.attempts).toHaveLength(1);
  const final = [...mock.events.values()].at(-1)!;
  expect(final.tags.filter(([name]) => name === "image")).toEqual([
    ["image", mock.uploads[0].url],
  ]);
  expect(final.tags.some(([name]) => name === "vastgoed-pending-media")).toBe(
    false,
  );
});

test("expired pending grants renew after draft restore without re-encoding prepared bytes", async ({
  page,
}) => {
  await page.clock.install();
  const mock = await network(page);
  await fillGuest(page);
  await photos(page);
  const author = await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#upload-queued-photos")).toBeEnabled();
  mock.controls.failUpload = 1;
  await page.locator("#upload-queued-photos").click();
  await expect(page.locator("#app-message")).toHaveClass(/error/);
  const registration = [...mock.events.values()][1];
  const pending = registration.tags.filter(
    ([name]) => name === "vastgoed-pending-media",
  );
  expect(pending).toHaveLength(2);
  expect(mock.attempts).toHaveLength(3);
  await page.locator("#save-draft").click();
  await expect(page.locator("#app-message")).toContainText("Draft saved");
  const persisted = await page.evaluate(async () => {
    const hashes: string[] = [];
    const visit = async (value: unknown): Promise<void> => {
      if (value instanceof Blob) {
        if (value.type === "image/webp")
          hashes.push(
            Array.from(
              new Uint8Array(
                await crypto.subtle.digest(
                  "SHA-256",
                  await value.arrayBuffer(),
                ),
              ),
              (byte) => byte.toString(16).padStart(2, "0"),
            ).join(""),
          );
      } else if (value && typeof value === "object") {
        for (const entry of Object.values(value)) await visit(entry);
      }
    };
    for (const info of await indexedDB.databases()) {
      const db = await new Promise<IDBDatabase>((resolve) => {
        const request = indexedDB.open(info.name!);
        request.onsuccess = () => resolve(request.result);
      });
      for (const name of Array.from(db.objectStoreNames)) {
        const values = await new Promise<unknown[]>((resolve) => {
          const request = db.transaction(name).objectStore(name).getAll();
          request.onsuccess = () => resolve(request.result);
        });
        await visit(values);
      }
      db.close();
    }
    return hashes;
  });
  expect(new Set(persisted)).toEqual(new Set(pending.map((tag) => tag[1])));
  const expiry = Math.max(...pending.map((tag) => Number(tag[3])));
  await page.clock.setSystemTime(new Date((expiry + 1) * 1000));
  await page.reload();
  await page.locator('[data-client-nav="listings"]').click();
  await page
    .locator('#npub-login [name="npub"]')
    .fill(nip19.npubEncode(author));
  await page.locator("#npub-login button").click();
  await expect(page.locator(".client-status")).toHaveText("1 listing loaded");
  await page.locator('[data-client-nav="editor"]').click();
  await page.locator("#restore-draft").click();
  await expect(page.locator("#app-message")).toContainText(
    "Local draft restored",
  );
  await extension(page);
  await page.evaluate(() => {
    HTMLCanvasElement.prototype.toBlob = () => {
      throw new Error("Prepared draft photos must not be encoded again");
    };
  });
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  mock.controls.failUpload = 0;
  await page.locator("#publish-listing").click();
  await expect(page.locator('[data-composer-go="3"]')).toHaveAttribute(
    "aria-current",
    "step",
  );
  expect(mock.uploads).toHaveLength(0);
  await page.locator("#publish-listing").click();
  await expect.poll(() => mock.uploads.length).toBe(2);
  const renewed = [...mock.events.values()].find(
    (event) =>
      event.id !== registration.id &&
      event.tags.some(([name]) => name === "vastgoed-pending-media"),
  )!;
  expect(renewed).toBeDefined();
  for (const grant of renewed.tags.filter(
    ([name]) => name === "vastgoed-pending-media",
  )) {
    expect(pending.map((tag) => tag[1])).toContain(grant[1]);
    expect(Number(grant[3])).toBeGreaterThan(expiry);
  }
  expect(
    mock.uploads
      .find(({ hash }) => hash === mock.attempts[0].hash)!
      .body.equals(mock.attempts[0].body),
  ).toBe(true);
  await expect(page.locator("#composer-status")).toContainText(
    "Your changes are acknowledged",
  );
  expect(
    [...mock.events.values()]
      .at(-1)!
      .tags.some(([name]) => name === "vastgoed-pending-media"),
  ).toBe(false);
});

test("expiry between photos blocks the next PUT until the remaining grant is renewed", async ({
  page,
}) => {
  await page.clock.install();
  const mock = await network(page);
  await fillGuest(page);
  await photos(page);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#upload-queued-photos")).toBeEnabled();
  mock.controls.expireAfterUpload = 1;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "Pending media grant has expired",
  );
  await expect(page.locator("#app-message")).toHaveClass(/error/);
  expect(mock.events.size).toBe(2);
  expect(mock.writes).toHaveLength(1);
  expect(mock.attempts).toHaveLength(1);
  expect(mock.uploads).toHaveLength(1);
  const registration = [...mock.events.values()][1];
  const pending = registration.tags.filter(
    ([name]) => name === "vastgoed-pending-media",
  );
  expect(pending).toHaveLength(2);
  const remaining = pending.find((tag) => tag[1] !== mock.uploads[0].hash)!;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#composer-status")).toContainText(
    "Your changes are acknowledged",
  );
  expect(mock.events.size).toBe(4);
  const renewed = [...mock.events.values()][2];
  const grants = renewed.tags.filter(
    ([name]) => name === "vastgoed-pending-media",
  );
  expect(grants).toHaveLength(1);
  expect(grants[0].slice(0, 3)).toEqual(remaining.slice(0, 3));
  expect(Number(grants[0][3])).toBeGreaterThan(Number(remaining[3]));
  expect(mock.uploads).toHaveLength(2);
  expect(mock.attempts).toHaveLength(2);
  expect(new Set(mock.uploads.map(({ hash }) => hash)).size).toBe(2);
  expect(
    await page.evaluate(() => Reflect.get(window, "__testImageEncodings")),
  ).toBe(2);
  const final = [...mock.events.values()][3];
  expect(final.tags.some(([name]) => name === "vastgoed-pending-media")).toBe(
    false,
  );
  for (const upload of mock.uploads)
    expect(final.tags).toContainEqual(["image", upload.url]);
  expect(mock.order).toEqual([
    "event:30402:initial",
    "event:30402:pending",
    "upload",
    "event:30402:pending",
    "upload",
    "event:30402:final",
  ]);
});

test("disabled pending-media gate leaves initial listings usable without registration or PUT", async ({
  page,
}) => {
  const mock = await network(page);
  await page.route(/\/src\/media-config\.ts(?:\?.*)?$/, (route) =>
    route.fulfill({
      contentType: "application/javascript",
      body: "export const PENDING_MEDIA_ENABLED = false;",
    }),
  );
  await fillGuest(page);
  await photos(page);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#finish-listing")).toBeVisible();
  const upload = page.locator("#upload-queued-photos");
  if (await upload.isVisible()) await expect(upload).toBeDisabled();
  await expect(page.locator("#publish-listing")).toBeDisabled();
  expect(mock.writes).toHaveLength(0);
  expect(mock.uploads).toHaveLength(0);
  expect(
    [...mock.events.values()].every(
      (event) =>
        !event.tags.some(
          ([name]) => name === "vastgoed-pending-media" || name === "image",
        ),
    ),
  ).toBe(true);
  await page.locator("#finish-listing").click();
  await expect(page.locator("#composer-status")).toContainText(
    "Listing published",
  );
});

test("pending publications block New, Edit, Restore and disconnect without losing the retry", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#finish-listing")).toBeVisible();
  await page.locator("#composer-back").click();
  await page.locator('#listing-form [name="title"]').fill("Pending update");
  await page.locator("#composer-next").click();
  mock.controls.rejectAcknowledgements = true;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#composer-status")).toContainText(
    "Awaiting relay acknowledgement",
  );
  const pending = [...mock.events.values()][1];
  for (const selector of [
    "#restore-draft",
    "#switch-account",
    '[data-client-nav="editor"]',
  ]) {
    await page.locator(selector).click();
    await expect(page.locator("#app-message")).toContainText(
      "retry the pending signed event",
    );
    await expect(page.locator("#composer-status")).toContainText(
      "Awaiting relay acknowledgement",
    );
  }
  await page.locator('[data-client-nav="listings"]').click();
  for (const selector of ["#new-listing", "[data-edit]"]) {
    await page.locator(selector).click();
    await expect(page.locator("#app-message")).toContainText(
      "retry the pending signed event",
    );
  }
  await page.evaluate(() => {
    location.hash = "editor";
  });
  mock.controls.rejectAcknowledgements = false;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#composer-status")).not.toContainText("Awaiting");
  expect([...mock.events.values()]).toHaveLength(2);
  expect([...mock.events.values()][1]).toEqual(pending);
  expect(mock.order).toEqual([
    "event:30402:initial",
    "event:30402:initial",
    "event:30402:initial",
  ]);
});

test("New Listing and account switches clear old content and identity-bound addresses", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#finish-listing")).toBeVisible();
  await page.locator('[data-client-nav="listings"]').click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator('[data-client-nav="editor"]').click();
  await expect(page.locator('#listing-form [name="title"]')).toHaveValue("");
  await expect(page.locator('#listing-form [name="description"]')).toHaveValue(
    "",
  );
  await fillPublicationContext(page);
  await page
    .locator('#listing-form [name="title"]')
    .fill("Do not carry to another account");
  await page.locator("#switch-account").click();
  await page.locator('[data-client-nav="editor"]').click();
  await expect(page.locator('#listing-form [name="title"]')).toHaveValue("");
  await fillPublicationContext(page);
  await page
    .locator('#listing-form [name="title"]')
    .fill("Guest content must not enter an account lookup");
  const other = getPublicKey(new Uint8Array(32).fill(24));
  await page.locator('[data-client-nav="listings"]').click();
  await page.locator('#npub-login [name="npub"]').fill(nip19.npubEncode(other));
  await page.locator("#npub-login button").click();
  await expect(page.locator(".client-account-key")).toHaveAttribute(
    "title",
    nip19.npubEncode(other),
  );
  await page.locator('[data-client-nav="editor"]').click();
  await expect(page.locator('#listing-form [name="title"]')).toHaveValue("");
  expect(mock.events.size).toBe(1);
});

test("signing in flight blocks composer replacement and disconnect before an event exists", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#finish-listing")).toBeVisible();
  await page.locator("#composer-back").click();
  await page.locator("#composer-next").click();
  await page.evaluate(() => {
    const signer = window.nostr!.signEvent;
    window.nostr!.signEvent = (template) =>
      new Promise((resolve) => {
        Reflect.set(window, "releaseSignature", () =>
          resolve(signer(template)),
        );
      });
  });
  await page.locator("#publish-listing").click();
  await expect(page.locator("#publish-listing")).toBeDisabled();
  for (const selector of [
    '[data-context-category="land"]',
    '[data-context-transaction="rent"]',
  ]) {
    await expect(page.locator(selector)).toBeDisabled();
    await page
      .locator(selector)
      .evaluate((button: HTMLButtonElement) => button.click());
  }
  await expect(page.locator('#listing-form [name="category"]')).toHaveValue(
    "residential",
  );
  await expect(page.locator('#listing-form [name="transaction"]')).toHaveValue(
    "sale",
  );
  await expect(page.locator('#listing-form [name="propertyType"]')).toHaveValue(
    "house",
  );
  await page.locator("#restore-draft").click();
  await expect(page.locator("#app-message")).toContainText(
    "Finish the current publication",
  );
  await page.locator("#switch-account").click();
  await expect(page.locator("#app-message")).toContainText(
    "Finish the current publication",
  );
  await page.locator('[data-client-nav="listings"]').click();
  await page.locator("#new-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "Finish the current publication",
  );
  expect(mock.events.size).toBe(1);
  await page.evaluate(() => Reflect.get(window, "releaseSignature")());
  await page.locator('[data-client-nav="editor"]').evaluate((node) => {
    // Hash navigation resumes the same composer, unlike the New Listing action.
    location.hash = (node as HTMLAnchorElement).hash;
  });
  await expect(page.locator("#finish-listing")).toBeVisible();
  expect(mock.events.size).toBe(2);
});

test("pagehide discards a generated signer but retains an unresolved event for retry", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await page.locator("#composer-next").click();
  await page.locator("#generate-listing-key").click();
  await backup(page);
  await page.locator("#key-backup-confirmed").check();
  mock.controls.rejectAcknowledgements = true;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#composer-status")).toContainText(
    "Awaiting relay acknowledgement",
  );
  const signed = [...mock.events.values()][0];
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await expect(page.locator(".key-backup-panel")).toBeHidden();
  mock.controls.rejectAcknowledgements = false;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#finish-listing")).toBeVisible();
  expect([...mock.events.values()]).toEqual([signed]);
  expect(mock.order).toEqual(["event:30402:initial", "event:30402:initial"]);
});

test("pending draft restores the exact signed event for the same author after reload", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  const author = await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  mock.controls.rejectAcknowledgements = true;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "No relay acknowledged",
  );
  const original = [...mock.events.values()][0];
  await page.locator("#composer-back").click();
  await page
    .locator('#listing-form [name="title"]')
    .fill("Not part of signed retry");
  await page.locator("#save-draft").click();
  await expect(page.locator("#app-message")).toContainText("Draft saved");
  await page.reload();
  await page.locator('[data-client-nav="listings"]').click();
  await page
    .locator('#npub-login [name="npub"]')
    .fill(nip19.npubEncode(author));
  await page.locator("#npub-login button").click();
  await expect(page.locator(".client-status")).toHaveText("1 listing loaded");
  await page.locator('[data-client-nav="editor"]').click();
  await page.locator("#restore-draft").click();
  await expect(page.locator("#composer-status")).toContainText(
    "Awaiting relay acknowledgement",
  );
  // Retrying needs no signer and must ignore even invalid unsaved form fields.
  await page.locator("#composer-back").click();
  await page.locator('#listing-form [name="title"]').fill("");
  await page.locator("#composer-next").click();
  mock.controls.rejectAcknowledgements = false;
  await page.locator("#publish-listing").click();
  await expect(page.locator("#finish-listing")).toBeVisible();
  expect([...mock.events.values()]).toEqual([original]);
  expect(mock.order).toEqual(["event:30402:initial", "event:30402:initial"]);
});

async function preparedRestore(page: Page, stage: "read" | "hash") {
  const mock = await network(page);
  await fillGuest(page);
  const author = await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#finish-listing")).toBeVisible();
  await page.locator("#composer-back").click();
  await photos(page);
  const original = JSON.parse(
    JSON.stringify([...mock.events.values()][0]),
  ) as Event;
  const saved = finalizeEvent(
    {
      ...original,
      created_at: original.created_at + 1,
      content: "Saved pending draft",
    },
    new Uint8Array(32).fill(23),
  );
  await page.evaluate(
    async ({ author, saved, stage }) => {
      const path = "/src/storage.ts";
      const { writeLocal } = await import(/* @vite-ignore */ path);
      const blob = new Blob(["saved processed photograph"], {
        type: "image/webp",
      });
      const hash = [
        ...new Uint8Array(
          await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()),
        ),
      ]
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join("");
      await writeLocal(`draft:${author}`, {
        input: { title: "Obsolete restored draft" },
        editing: saved,
        pending: saved,
        publication: "media",
        photos: [
          { file: new File(["raw"], "saved-raw.png", { type: "image/png" }) },
          { file: blob, prepared: { blob, hash } },
        ],
      });
      const gate = new Promise<void>((resolve) =>
        Reflect.set(window, "releaseRestore", resolve),
      );
      let delayed = false;
      const pause = async () => {
        if (delayed) return;
        delayed = true;
        Reflect.set(window, "restorePaused", true);
        await gate;
      };
      if (stage === "read") {
        const read = Blob.prototype.arrayBuffer;
        Blob.prototype.arrayBuffer = async function () {
          await pause();
          return read.call(this);
        };
      } else {
        const digest = crypto.subtle.digest.bind(crypto.subtle);
        crypto.subtle.digest = async (...args) => {
          await pause();
          return digest(...args);
        };
      }
      const create = URL.createObjectURL;
      const revoke = URL.revokeObjectURL;
      Reflect.set(window, "restoreURLChanges", []);
      URL.createObjectURL = (blob) => {
        Reflect.get(window, "restoreURLChanges").push("create");
        return create(blob);
      };
      URL.revokeObjectURL = (url) => {
        Reflect.get(window, "restoreURLChanges").push("revoke");
        revoke(url);
      };
    },
    { author, saved, stage },
  );
  return {
    mock,
    author,
    original,
    saved: JSON.parse(JSON.stringify(saved)) as Event,
  };
}

for (const stage of ["read", "hash"] as const) {
  for (const action of [
    "identity",
    "new",
    "edit",
    "pending",
    "signing",
  ] as const) {
    test(`draft restore abandons delayed ${stage} after ${action} changes`, async ({
      page,
    }) => {
      const { mock, author, original } = await preparedRestore(page, stage);
      const title = page.locator('#listing-form [name="title"]');
      const urls = await page
        .locator("#composer-photo-queue img")
        .evaluateAll((images) =>
          images.map((image) => (image as HTMLImageElement).src),
        );
      await page.locator("#restore-draft").click();
      await page.waitForFunction(() => Reflect.get(window, "restorePaused"));
      // Validation must not replace the editor, queue, or any object URL.
      await expect(title).toHaveValue("Guest canal home");
      expect(
        await page
          .locator("#composer-photo-queue img")
          .evaluateAll((images) =>
            images.map((image) => (image as HTMLImageElement).src),
          ),
      ).toEqual(urls);
      expect(
        await page.evaluate(() => Reflect.get(window, "restoreURLChanges")),
      ).toEqual([]);

      if (action === "identity") {
        await page.locator("#switch-account").click();
        await page.locator('[data-client-nav="listings"]').click();
        await page
          .locator('#npub-login [name="npub"]')
          .fill(nip19.npubEncode(getPublicKey(new Uint8Array(32).fill(24))));
        await page.locator("#npub-login button").click();
        await page.locator('[data-client-nav="editor"]').click();
      } else if (action === "new" || action === "edit") {
        await page.locator('[data-client-nav="listings"]').click();
        page.once("dialog", (dialog) => dialog.accept());
        await page
          .locator(action === "new" ? "#new-listing" : "[data-edit]")
          .click();
      } else {
        await title.fill("Current publication wins");
        await page.locator("#composer-next").click();
        if (action === "pending") mock.controls.rejectAcknowledgements = true;
        else
          await page.evaluate(() => {
            const sign = window.nostr!.signEvent;
            window.nostr!.signEvent = (template) =>
              new Promise((resolve) => {
                Reflect.set(window, "releaseCurrentSignature", () =>
                  resolve(sign(template)),
                );
              });
          });
        await page.locator("#publish-listing").click();
        if (action === "pending")
          await expect(page.locator("#composer-status")).toContainText(
            "Awaiting relay acknowledgement",
          );
        else
          await page.waitForFunction(() =>
            Reflect.has(window, "releaseCurrentSignature"),
          );
      }
      const before = await page
        .locator("#composer-photo-queue img")
        .evaluateAll((images) =>
          images.map((image) => (image as HTMLImageElement).src),
        );
      const changes = await page.evaluate(() =>
        Reflect.get(window, "restoreURLChanges"),
      );
      await page.evaluate(async () => {
        Reflect.get(window, "releaseRestore")();
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(
        await page.evaluate(() => Reflect.get(window, "restoreURLChanges")),
      ).toEqual(changes);
      expect(
        await page
          .locator("#composer-photo-queue img")
          .evaluateAll((images) =>
            images.map((image) => (image as HTMLImageElement).src),
          ),
      ).toEqual(before);
      if (action === "pending" || action === "signing") {
        await expect(page.locator("#app-message")).toContainText(
          "Finish the current publication",
        );
        if (action === "signing") {
          await page.evaluate(() =>
            Reflect.get(window, "releaseCurrentSignature")(),
          );
          await expect(page.locator("#finish-listing")).toBeVisible();
        }
      }
      await page.locator("#save-draft").click();
      await expect(page.locator("#app-message")).toContainText("Draft saved");
      const state = (await page.evaluate(
        async (author) => {
          const path = "/src/storage.ts";
          const { readLocal } = await import(/* @vite-ignore */ path);
          return readLocal(`draft:${author}`, null);
        },
        action === "identity"
          ? getPublicKey(new Uint8Array(32).fill(24))
          : author,
      )) as {
        editing: Event | null;
        pending: Event | null;
        photos: { file: File }[];
      };
      if (action === "identity" || action === "new") {
        expect(state.editing).toBeNull();
        expect(state.pending).toBeNull();
        expect(state.photos).toHaveLength(0);
      } else if (action === "edit") {
        expect(state.editing).toEqual(original);
        expect(state.pending).toBeNull();
      } else {
        expect(state.editing?.pubkey).toBe(author);
        expect(state.editing?.tags).toContainEqual([
          "title",
          "Current publication wins",
        ]);
        expect(state.photos).toHaveLength(2);
      }
      expect(
        [...mock.events.values()].every((event) => event.pubkey === author),
      ).toBe(true);
    });
  }
}

test("concurrent draft restores commit only the latest attempt and retain prepared media", async ({
  page,
}) => {
  const { author, saved } = await preparedRestore(page, "hash");
  await page.locator("#restore-draft").click();
  await page.waitForFunction(() => Reflect.get(window, "restorePaused"));
  await page.evaluate(async (author) => {
    const path = "/src/storage.ts";
    const { readLocal, writeLocal } = await import(/* @vite-ignore */ path);
    const draft = await readLocal(`draft:${author}`, null);
    draft.input.title = "Latest restore wins";
    await writeLocal(`draft:${author}`, draft);
  }, author);
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#restore-draft").click();
  await expect(page.locator("#app-message")).toContainText(
    "Local draft restored",
  );
  await expect(page.locator('#listing-form [name="title"]')).toHaveValue(
    "Latest restore wins",
  );
  const changes = await page.evaluate(() =>
    Reflect.get(window, "restoreURLChanges"),
  );
  await page.evaluate(async () => {
    Reflect.get(window, "releaseRestore")();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  await expect(page.locator('#listing-form [name="title"]')).toHaveValue(
    "Latest restore wins",
  );
  expect(
    await page.evaluate(() => Reflect.get(window, "restoreURLChanges")),
  ).toEqual(changes);
  await page.locator("#save-draft").click();
  await expect(page.locator("#app-message")).toContainText("Draft saved");
  const state = await page.evaluate(async (author) => {
    const path = "/src/storage.ts";
    const { readLocal } = await import(/* @vite-ignore */ path);
    const draft = await readLocal(`draft:${author}`, null);
    return {
      pending: draft.pending,
      publication: draft.publication,
      prepared: draft.photos[1].prepared.blob instanceof Blob,
    };
  }, author);
  expect(state).toEqual({
    pending: saved,
    publication: "media",
    prepared: true,
  });
});

test("draft restore rejects a disconnected form even when identity and editing remain unchanged", async ({
  page,
}) => {
  const { author } = await preparedRestore(page, "read");
  await page.locator('[data-client-nav="listings"]').click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#new-listing").click();
  await page.locator("#restore-draft").click();
  await page.waitForFunction(() => Reflect.get(window, "restorePaused"));
  await page.locator('[data-client-nav="listings"]').click();
  await page.locator("#new-listing").click();
  await fillPublicationContext(page);
  await page.locator('#listing-form [name="title"]').fill("Fresh composer");
  const changes = await page.evaluate(() =>
    Reflect.get(window, "restoreURLChanges"),
  );
  await page.evaluate(async () => {
    Reflect.get(window, "releaseRestore")();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  await expect(page.locator('#listing-form [name="title"]')).toHaveValue(
    "Fresh composer",
  );
  await expect(page.locator("#composer-photo-queue img")).toHaveCount(0);
  expect(
    await page.evaluate(() => Reflect.get(window, "restoreURLChanges")),
  ).toEqual(changes);
  await page.locator("#save-draft").click();
  await expect(page.locator("#app-message")).toContainText("Draft saved");
  const state = await page.evaluate(async (author) => {
    const path = "/src/storage.ts";
    const { readLocal } = await import(/* @vite-ignore */ path);
    const draft = await readLocal(`draft:${author}`, null);
    return { editing: draft.editing, pending: draft.pending };
  }, author);
  expect(state).toEqual({ editing: null, pending: null });
});

test("a newer invalid draft restore supersedes an older paused attempt without changing the form", async ({
  page,
}) => {
  const { author } = await preparedRestore(page, "hash");
  await page.locator("#restore-draft").click();
  await page.waitForFunction(() => Reflect.get(window, "restorePaused"));
  await page.evaluate(async (author) => {
    const path = "/src/storage.ts";
    const { readLocal, writeLocal } = await import(/* @vite-ignore */ path);
    const draft = await readLocal(`draft:${author}`, null);
    draft.photos[1].prepared.hash = "invalid";
    await writeLocal(`draft:${author}`, draft);
    Reflect.set(
      window,
      "expectedRestoreForm",
      document.querySelector("#listing-form"),
    );
  }, author);
  await page.locator("#restore-draft").click();
  await expect(page.locator("#app-message")).toContainText(
    "saved processed photograph is invalid",
  );
  await page.evaluate(async () => {
    Reflect.get(window, "releaseRestore")();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  await expect(page.locator("#app-message")).toContainText(
    "saved processed photograph is invalid",
  );
  await expect(page.locator('#listing-form [name="title"]')).toHaveValue(
    "Guest canal home",
  );
  expect(
    await page.evaluate(
      () =>
        document.querySelector("#listing-form") ===
        Reflect.get(window, "expectedRestoreForm"),
    ),
  ).toBe(true);
  expect(
    await page.evaluate(() => Reflect.get(window, "restoreURLChanges")),
  ).toEqual([]);
});

for (const invalid of ["metadata", "hash"] as const) {
  test(`invalid prepared draft ${invalid} preserves the editor and photo URLs`, async ({
    page,
  }) => {
    const { author, original } = await preparedRestore(page, "hash");
    await page.evaluate(
      async ({ author, invalid }) => {
        const path = "/src/storage.ts";
        const { readLocal, writeLocal } = await import(/* @vite-ignore */ path);
        const draft = await readLocal(`draft:${author}`, null);
        draft.photos[1].prepared.hash =
          invalid === "metadata" ? "invalid" : "0".repeat(64);
        await writeLocal(`draft:${author}`, draft);
        Reflect.get(window, "releaseRestore")();
      },
      { author, invalid },
    );
    await page.locator("#restore-draft").click();
    await expect(page.locator("#app-message")).toContainText(
      invalid === "metadata"
        ? "saved processed photograph is invalid"
        : "does not match its hash",
    );
    await expect(page.locator('#listing-form [name="title"]')).toHaveValue(
      "Guest canal home",
    );
    await expect(page.locator("#composer-photo-queue img")).toHaveCount(2);
    expect(
      await page.evaluate(() => Reflect.get(window, "restoreURLChanges")),
    ).toEqual([]);
    await page.locator("#save-draft").click();
    await expect(page.locator("#app-message")).toContainText("Draft saved");
    const state = await page.evaluate(async (author) => {
      const path = "/src/storage.ts";
      const { readLocal } = await import(/* @vite-ignore */ path);
      const draft = await readLocal(`draft:${author}`, null);
      return {
        editing: draft.editing,
        pending: draft.pending,
        filenames: draft.photos.map((photo: { file: File }) => photo.file.name),
      };
    }, author);
    expect(state).toEqual({
      editing: original,
      pending: null,
      filenames: ["front.png", "garden.png"],
    });
  });
}

for (const invalid of ["author", "signature", "kind"] as const) {
  test(`pending draft rejects invalid ${invalid} before changing composer state`, async ({
    page,
  }) => {
    const mock = await network(page);
    await fillGuest(page);
    const secret = new Uint8Array(32).fill(23);
    const author = await extension(page, secret);
    await page.locator("#composer-next").click();
    await page.locator("#choose-extension").click();
    const signed = finalizeEvent(
      {
        kind: invalid === "kind" ? 0 : 30402,
        created_at: Math.floor(Date.now() / 1000),
        tags: [["d", "untrusted-draft"]],
        content: "Untrusted draft",
      },
      invalid === "author" ? new Uint8Array(32).fill(24) : secret,
    );
    if (invalid === "signature") signed.sig = "0".repeat(128);
    await page.evaluate(
      async ({ author, signed }) => {
        const path = "/src/storage.ts";
        const { writeLocal } = await import(/* @vite-ignore */ path);
        await writeLocal(`draft:${author}`, {
          input: {},
          editing: signed,
          pending: signed,
          publication: "initial",
        });
      },
      { author, signed },
    );
    await page.locator("#restore-draft").click();
    await expect(page.locator("#app-message")).toContainText(
      "invalid or belongs to another",
    );
    await expect(page.locator("#composer-status")).not.toContainText(
      "Awaiting",
    );
    expect(mock.events.size).toBe(0);
  });
}

test("invalid hidden draft images do not block info or initial publication", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await page.locator('#listing-form [name="images"]').evaluate((node) => {
    (node as HTMLTextAreaElement).value = "http://invalid.example/photo.jpg";
  });
  await page.locator("#save-draft").click();
  await expect(page.locator("#app-message")).toContainText("Draft saved");
  await page.reload();
  await page.locator("#restore-draft").click();
  await expect(page.locator("#app-message")).toContainText(
    "Local draft restored",
  );
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator('#listing-form [name="images"]')).toBeVisible();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "Images require safe HTTPS URLs",
  );
  expect(mock.events.size).toBe(1);
  await page
    .locator('#listing-form [name="images"]')
    .fill("https://example.com/photo.jpg");
  await page.locator("#publish-listing").click();
  await expect(page.locator("#composer-status")).toContainText(
    "Your changes are acknowledged",
  );
  expect(mock.events.size).toBe(2);
});

test("missing profile country reports a field error and focuses the country picker", async ({ page }) => {
  const mock = await network(page);
  await fillGuest(page);
  const country = page.locator('#listing-form [name="country"]');
  await country.selectOption("");
  await page.locator("#composer-next").click();
  await expect(page.locator('[data-composer-step="1"]')).toBeVisible();
  await expect(page.locator("[data-publication-error]").first()).toBeVisible();
  await expect(country).toBeFocused();
  await expect(page.locator("#choose-extension")).toBeHidden();
  expect(mock.events.size).toBe(0);
  expect(mock.writes).toHaveLength(0);
});

test("review exposes the exact public address before initial publication", async ({ page }) => {
  const mock = await network(page);
  await fillGuest(page);
  const form = page.locator("#listing-form");
  const address = {
    street: "Canal Street",
    house_number: "42",
    unit: "B",
    postal_code: "3511 AA",
    municipality: "Utrecht",
    latitude: "52.09",
    longitude: "5.12",
  };
  for (const [name, value] of Object.entries(address))
    await form.locator(`[name="${name}"]`).fill(value);
  await photos(page);
  await page.locator("#composer-next").click();
  const review = page.locator("[data-publication-review]");
  await expect(review).toBeVisible();
  for (const value of Object.values(address)) await expect(review).toContainText(value);
  await expect(review).toContainText("Your address and confirmed map location will be public.");
  await expect(review).toContainText("Selected local photos (not yet included)");
  await extension(page);
  await page.locator("#choose-extension").click();
  expect(mock.events.size).toBe(0);
  expect(mock.writes).toHaveLength(0);
  await page.locator("#publish-listing").click();
  await expect.poll(() => mock.events.size).toBe(1);
  const initial = [...mock.events.values()][0];
  for (const [name, value] of Object.entries(address))
    expect(initial.tags).toContainEqual(["vastgoed", name, value]);
  expect(initial.tags.some(([name]) => name === "image" || name === "vastgoed-pending-media")).toBe(false);
  expect(mock.uploads).toHaveLength(0);
});

test("dirty New cancellation preserves fields and photos, then confirmed reset retains the saved draft", async ({ page }) => {
  const mock = await network(page);
  await fillGuest(page);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#finish-listing")).toBeVisible();
  await page.locator("#composer-back").click();
  await page.locator("#save-draft").click();
  await expect(page.locator("#composer-draft-status")).toContainText(/saved/i);
  await page.locator('[name="title"]').fill("Unsaved local changes");
  await photos(page);
  await page.locator('[data-client-nav="listings"]').click();
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.locator("#new-listing").click();
  await page.locator('[data-client-nav="editor"]').evaluate((node) => {
    location.hash = (node as HTMLAnchorElement).hash;
  });
  await expect(page.locator('[name="title"]')).toHaveValue("Unsaved local changes");
  await expect(page.locator("#composer-photo-queue img")).toHaveCount(2);
  await page.locator('[data-client-nav="listings"]').click();
  page.once("dialog", (dialog) => dialog.accept());
  await page.locator("#new-listing").click();
  await expect(page.locator('[name="title"]')).toHaveValue("");
  await expect(page.locator("#composer-photo-queue img")).toHaveCount(0);
  await page.locator("#restore-draft").click();
  await expect(page.locator('[name="title"]')).toHaveValue("Guest canal home");
  expect(mock.events.size).toBe(1);
  expect(mock.writes).toHaveLength(0);
});

test("explicit price on request clears and hides priced fields and restores session amounts", async ({ page }) => {
  const mock = await network(page);
  await fillGuest(page);
  const form = page.locator("#listing-form");
  await form.locator('[name="price_mode"]').selectOption("fixed");
  await form.locator('[name="price"]').fill("325000");
  await form.locator('[name="currency"]').fill("EUR");
  await expect(form.locator('[name="price_basis"]')).toHaveValue("total");
  await expect(form.locator('[name="price_basis"]')).toBeHidden();
  await form.locator('[name="price_mode"]').selectOption("on-request");
  for (const name of ["price", "currency", "frequency"]) {
    await expect(form.locator(`[name="${name}"]`)).toHaveValue("");
    await expect(form.locator(`[name="${name}"]`)).toBeHidden();
  }
  await page.locator("#composer-next").click();
  await expect(page.locator("[data-publication-review]")).not.toContainText("325000");
  await page.locator("[data-review-edit]").click();
  await form.locator('[name="price_mode"]').selectOption("fixed");
  await expect(form.locator('[name="price"]')).toHaveValue("325000");
  await expect(form.locator('[name="currency"]')).toHaveValue("EUR");
  expect(mock.events.size).toBe(0);
  expect(mock.writes).toHaveLength(0);
});

test("relay acknowledgement survives cache failure and unlocks photos", async ({
  page,
}) => {
  const mock = await network(page);
  await fillGuest(page);
  await photos(page);
  await extension(page);
  await page.locator("#composer-next").click();
  await page.locator("#choose-extension").click();
  await page.evaluate(() => {
    IDBObjectStore.prototype.put = function () {
      throw new Error("Storage full");
    };
  });
  await page.locator("#publish-listing").click();
  await expect(page.locator("#app-message")).toContainText(
    "1/1 relays acknowledged",
  );
  await expect(page.locator("#app-message")).toContainText(
    "Local storage warning",
  );
  await expect(page.locator("#composer-status")).not.toContainText("Awaiting");
  await expect(page.locator("#upload-queued-photos")).toBeEnabled();
  await page.locator("#publish-listing").click();
  await expect(page.locator("#composer-status")).toContainText(
    "Your changes are acknowledged",
  );
  expect(mock.events.size).toBe(3);
  expect(mock.uploads).toHaveLength(2);
});
