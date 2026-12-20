import {
  SimplePool,
  matchFilter,
  validateEvent,
  verifyEvent,
  type Event,
  type EventTemplate,
  type Filter,
} from "nostr-tools";
import { DISCOVERY_TAGS } from "./model";

declare global {
  interface Window {
    nostr?: {
      getPublicKey(): Promise<string>;
      signEvent(event: EventTemplate): Promise<Event>;
    };
  }
}

export const OWN_RELAY = "wss://relay.vastgoed.net";
export const DEFAULT_RELAYS = [OWN_RELAY];
export const DEFAULT_BLOSSOM = "https://blossom.vastgoed.net";
export const pool = new SimplePool();
export const PAGE_SIZE = 100;

export function relayUrls(text: string): string[] {
  const urls = [
    ...new Set(
      text
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((value) => {
          const url = new URL(value);
          if (
            url.protocol !== "wss:" ||
            url.username ||
            url.password ||
            url.hash
          )
            throw new Error(
              "Relays must use secure wss:// URLs without credentials or fragments.",
            );
          return url.href.replace(/\/$/, "");
        }),
    ),
  ];
  if (!urls.length || urls.length > 8)
    throw new Error("Choose between one and eight relays.");
  return urls;
}

export async function query(
  relays: string[],
  filter: Filter,
): Promise<Event[]> {
  // Split mixed filters so metadata sources cannot introduce listings or deletions.
  const restricted = filter.kinds?.filter(
    (kind) => kind === 30402 || kind === 5,
  );
  const metadata = filter.kinds?.filter((kind) => kind !== 30402 && kind !== 5);
  if (!filter.kinds)
    return pool.querySync([OWN_RELAY], filter, { maxWait: 9000 });
  const results = await Promise.all([
    restricted?.length
      ? pool.querySync(
          [OWN_RELAY],
          { ...filter, kinds: restricted },
          { maxWait: 9000 },
        )
      : [],
    metadata?.length
      ? pool.querySync(
          relays,
          { ...filter, kinds: metadata },
          { maxWait: 9000 },
        )
      : [],
  ]);
  return results.flat();
}

export async function strictQuery(filter: Filter): Promise<Event[]> {
  return relayQuery(filter);
}

async function relayQuery(filter: Filter, maxLimit = 1000): Promise<Event[]> {
  if (
    filter.limit !== undefined &&
    (!Number.isSafeInteger(filter.limit) || filter.limit < 0)
  )
    throw new Error("Strict relay query requires a nonnegative integer limit.");
  const requested = structuredClone({
    ...filter,
    limit: Math.min(filter.limit ?? maxLimit, maxLimit),
  });
  const subid = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(OWN_RELAY);
    const events = new Map<string, Event>();
    let settled = false;
    let messages = 0;
    let received = 0;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeEventListener("open", onOpen);
      socket.removeEventListener("message", onMessage);
      socket.removeEventListener("error", onError);
      socket.removeEventListener("close", onClose);
      try {
        if (socket.readyState === WebSocket.OPEN)
          socket.send(JSON.stringify(["CLOSE", subid]));
      } catch {
        // Closing the transport below still releases the subscription.
      }
      try {
        socket.close();
      } catch {
        /* The transport may already be gone. */
      }
      if (error) reject(error);
      else resolve([...events.values()]);
    };
    const onOpen = () => {
      try {
        socket.send(JSON.stringify(["REQ", subid, requested]));
      } catch {
        finish(
          new Error("Strict relay query could not send its subscription."),
        );
      }
    };
    const onMessage = (message: MessageEvent) => {
      // Bound parsing, retained events, and traffic even from a misbehaving relay.
      if (
        typeof message.data !== "string" ||
        message.data.length > 1024 * 1024 ||
        ++messages > 10000 ||
        (received += message.data.length) > 8 * 1024 * 1024
      ) {
        finish(new Error("Strict relay query exceeded its response bounds."));
        return;
      }
      let frame;
      try {
        frame = JSON.parse(message.data);
      } catch {
        finish(new Error("Strict relay query received invalid JSON."));
        return;
      }
      if (!Array.isArray(frame) || frame[1] !== subid) return;
      if (frame[0] === "EOSE" && frame.length === 2) finish();
      else if (frame[0] === "CLOSED")
        finish(new Error("Strict relay query was CLOSED before EOSE."));
      else if (frame[0] === "EVENT") {
        const event = frame[2];
        if (
          !validateEvent(event) ||
          typeof event.id !== "string" ||
          !/^[0-9a-f]{64}$/.test(event.id) ||
          typeof event.sig !== "string" ||
          !/^[0-9a-f]{128}$/.test(event.sig)
        ) {
          finish(new Error("Strict relay query received a malformed event."));
          return;
        }
        if (!matchFilter(requested, event) || events.has(event.id)) return;
        if (events.size >= requested.limit) {
          finish(new Error("Strict relay query exceeded its event limit."));
          return;
        }
        // Callers must verify signatures before making authorization decisions.
        events.set(event.id, event);
      }
    };
    const onError = () =>
      finish(new Error("Strict relay query failed before EOSE."));
    const onClose = () =>
      finish(new Error("Strict relay query closed before EOSE."));
    const timer = setTimeout(
      () => finish(new Error("Strict relay query timed out before EOSE.")),
      9000,
    );
    socket.addEventListener("open", onOpen);
    socket.addEventListener("message", onMessage);
    socket.addEventListener("error", onError);
    socket.addEventListener("close", onClose);
  });
}

// nextUntil is inclusive: null means exhausted; an incomplete boundary retains its
// timestamp. Only the initial discovery request sets failed, not partial refreshes.
export async function discover(
  relays: string[],
  until: number,
  knownEvents: Event[] | Promise<Event[]> = [],
  onBatch?: (events: Event[]) => Promise<void>,
): Promise<{
  events: Event[];
  reports: string[];
  nextUntil: number | null;
  failed: boolean;
}> {
  const events: Event[] = [];
  const reports: string[] = [];
  const host = new URL(OWN_RELAY).host;
  let nextUntil: number | null = until;
  let failed = false;
  try {
    const page = await relayQuery(
      {
        kinds: [30402],
        "#t": DISCOVERY_TAGS,
        until,
        limit: PAGE_SIZE,
      },
      PAGE_SIZE,
    );
    events.push(...page);
    reports.push(`${host}: ${page.length} events returned`);
    nextUntil = page.length
      ? Math.min(...page.map((event) => event.created_at)) - 1
      : null;
    if (page.length >= PAGE_SIZE) {
      const boundary = nextUntil! + 1;
      // An inclusive timestamp cursor cannot advance until this bucket is complete.
      nextUntil = boundary;
      try {
        const bucket = await relayQuery(
          {
            kinds: [30402],
            "#t": DISCOVERY_TAGS,
            since: boundary,
            until: boundary,
            limit: PAGE_SIZE,
          },
          PAGE_SIZE,
        );
        events.push(...bucket);
        if (bucket.length < PAGE_SIZE) nextUntil = boundary - 1;
        else
          reports.push(
            `${host}: timestamp ${boundary} reached the 100-event boundary limit; cursor retained to avoid skipping events`,
          );
      } catch {
        reports.push(
          `${host}: timestamp ${boundary} boundary request failed; cursor retained to avoid skipping events`,
        );
      }
    }
  } catch {
    failed = true;
    reports.push(`${host}: request failed`);
  }
  // Follow addresses without the discovery tag filter so changed classifications and
  // inactive updates cannot leave an older tagged version in public results.
  const processed = new Set<string>();
  const refresh = async (candidates: Event[]) => {
    const addresses = new Map<string, Map<string, Event[]>>();
    for (const event of [...candidates].sort(
      (a, b) => b.created_at - a.created_at,
    )) {
      if (event.kind !== 30402) continue;
      const d = event.tags.find((t) => t[0] === "d")?.[1];
      if (d === undefined) continue;
      let identifiers = addresses.get(event.pubkey);
      if (!identifiers) addresses.set(event.pubkey, (identifiers = new Map()));
      identifiers.set(d, [...(identifiers.get(d) ?? []), event]);
    }
    const entries = [...addresses].flatMap(([author, identifiers]) => {
      const values = [...identifiers];
      const chunks: {
        author: string;
        identifiers: string[];
        seeds: Event[];
      }[] = [];
      for (let i = 0; i < values.length; i += 10) {
        const batch = values.slice(i, i + 10);
        chunks.push({
          author,
          identifiers: batch.map(([identifier]) => identifier),
          seeds: batch.flatMap(([, versions]) => versions),
        });
      }
      return chunks;
    });
    for (let i = 0; i < entries.length; i += 8) {
      await Promise.all(
        entries.slice(i, i + 8).map(async ({ author, identifiers, seeds }) => {
          let updates: Event[] = [];
          try {
            updates = await relayQuery(
              {
                kinds: [30402],
                authors: [author],
                "#d": identifiers,
                limit: PAGE_SIZE,
              },
              PAGE_SIZE,
            );
            events.push(...updates);
          } catch {
            reports.push(`${host}: address refresh failed for ${author}`);
          }
          const batch = [
            ...new Map(
              [...seeds, ...updates].map((event) => [event.id, event]),
            ).values(),
          ];
          await onBatch?.(batch);
          for (const event of batch) processed.add(event.id);
        }),
      );
    }
  };
  if (Array.isArray(knownEvents)) {
    await refresh([...events, ...knownEvents]);
  } else {
    // Fresh results must not wait for IndexedDB; reconcile late cache entries next.
    await refresh(events);
    await refresh(
      (await knownEvents).filter((event) => !processed.has(event.id)),
    );
  }
  return {
    events: [...new Map(events.map((event) => [event.id, event])).values()],
    reports,
    nextUntil,
    failed,
  };
}

export async function sign(
  template: EventTemplate,
  pubkey: string,
  signer?: (template: EventTemplate) => Promise<Event>,
): Promise<Event> {
  if (!signer && !window.nostr)
    throw new Error("Install a NIP-07 browser extension to sign.");
  const event = signer
    ? await signer(template)
    : await window.nostr!.signEvent(template);
  if (
    event.pubkey !== pubkey ||
    event.kind !== template.kind ||
    event.created_at !== template.created_at ||
    event.content !== template.content ||
    JSON.stringify(event.tags) !== JSON.stringify(template.tags) ||
    !verifyEvent(event)
  )
    throw new Error(
      "The extension returned an unexpected or invalid signed event.",
    );
  return event;
}

export async function publish(event: Event, relays: string[]): Promise<string> {
  if (event.kind === 30402 || event.kind === 5) relays = [OWN_RELAY];
  const results = await Promise.allSettled(
    pool.publish(relays, event, { maxWait: 10000 }),
  );
  const accepted = results.flatMap((result, i) =>
    result.status === "fulfilled" ? [relays[i]] : [],
  );
  if (!accepted.length)
    throw new Error(
      "No relay acknowledged this event. Keep this page open and retry the signed event.",
    );
  return `${accepted.length}/${relays.length} relays acknowledged. ${accepted.join(", ")}`;
}

export interface PreparedImage {
  blob: Blob;
  hash: string;
}

function validateImage(blob: Blob): void {
  if (
    !["image/jpeg", "image/png", "image/webp"].includes(blob.type) ||
    blob.size === 0 ||
    blob.size > 20 * 1024 * 1024
  )
    throw new Error("Choose a nonempty JPEG, PNG, or WebP image up to 20 MiB.");
}

async function imageHash(blob: Blob): Promise<string> {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()),
    ),
  ]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function prepareImage(file: File): Promise<PreparedImage> {
  validateImage(file);
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image processing is unavailable.");
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // Re-encoding strips EXIF, including embedded GPS coordinates.
    const blob = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) =>
          value ? resolve(value) : reject(new Error("Cannot process image.")),
        "image/webp",
        0.85,
      ),
    );
    validateImage(blob);
    return { blob, hash: await imageHash(blob) };
  } finally {
    bitmap.close();
  }
}

export async function uploadPreparedImage(
  image: PreparedImage,
  server: string,
  pubkey: string,
  signer?: (template: EventTemplate) => Promise<Event>,
  beforeAttempt?: () => Promise<void>,
): Promise<string> {
  const base = new URL(server);
  if (base.protocol !== "https:" || base.username || base.password || base.hash)
    throw new Error("Blossom must use HTTPS without credentials or fragments.");
  const { blob, hash } = image;
  validateImage(blob);
  if (!/^[0-9a-f]{64}$/.test(hash) || (await imageHash(blob)) !== hash)
    throw new Error(
      "Prepared image hash does not match the retained file. Prepare the image again.",
    );

  let refreshed = false;
  for (let attempt = 0; attempt < 3; attempt++) {
    const now = Math.floor(Date.now() / 1000);
    const auth = await sign(
      {
        kind: 24242,
        created_at: now,
        content: "Upload property image",
        tags: [
          ["t", "upload"],
          ["x", hash],
          ["expiration", String(now + 300)],
          ["server", base.host],
        ],
      },
      pubkey,
      signer,
    );
    const encoded = btoa(
      Array.from(new TextEncoder().encode(JSON.stringify(auth)), (byte) =>
        String.fromCharCode(byte),
      ).join(""),
    )
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    await beforeAttempt?.();
    let response: Response;
    try {
      response = await fetch(new URL("/upload", base), {
        method: "PUT",
        credentials: "omit",
        headers: {
          Authorization: `Nostr ${encoded}`,
          "Content-Type": blob.type,
          "X-SHA-256": hash,
        },
        body: blob,
        signal: AbortSignal.timeout(30000),
      });
    } catch (error) {
      if (
        attempt === 2 ||
        !(
          error instanceof TypeError ||
          (error instanceof Error &&
            ["TimeoutError", "AbortError"].includes(error.name))
        )
      )
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** attempt));
      continue;
    }
    if (response.ok) {
      try {
        const descriptor = await response.json();
        const url = new URL(descriptor.url);
        if (
          descriptor.sha256 !== hash ||
          descriptor.size !== blob.size ||
          descriptor.type !== blob.type ||
          typeof descriptor.url !== "string" ||
          url.protocol !== "https:" ||
          url.username ||
          url.password ||
          url.hash
        )
          throw new Error();
        return descriptor.url;
      } catch {
        throw new Error("Blossom returned an invalid image descriptor.");
      }
    }

    let reason = response.headers.get("X-Reason")?.slice(0, 1024);
    if (!reason && response.body) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let remaining = 1024;
      try {
        while (remaining > 0) {
          const { value, done } = await reader.read();
          if (done) break;
          reason =
            (reason ?? "") +
            decoder.decode(value.subarray(0, remaining), { stream: true });
          remaining -= value.length;
        }
      } catch {
        // Status-specific guidance is still useful if the error body fails.
      } finally {
        void reader.cancel().catch(() => {});
      }
    } else {
      void response.body?.cancel().catch(() => {});
    }
    const guidance =
      response.status === 403
        ? "Check the current relay listing/version grant and the authorized signer; do not retry until access is corrected."
        : response.status === 409
          ? "Image hash conflict. Verify the retained file and SHA-256 hash."
          : response.status === 413 || response.status === 415
            ? "Choose a supported JPEG, PNG, or WebP file up to 20 MiB."
            : response.status === 401
              ? "Authorization was rejected. Check your signer and server clock."
              : "Check provider access, CORS, or quota.";
    const failure = new Error(
      `Blossom upload failed (${response.status}). ${guidance}${reason ? ` Server: ${reason.trim()}` : ""}`,
    );
    if (response.status === 401 && !refreshed && attempt < 2) {
      refreshed = true;
      continue;
    }
    if (![429, 503].includes(response.status) || attempt === 2) throw failure;
    let delay = 1000 * 2 ** attempt;
    const retryAfter = response.headers.get("Retry-After");
    if (retryAfter !== null) {
      const wait = /^\d+$/.test(retryAfter.trim())
        ? Number(retryAfter) * 1000
        : Date.parse(retryAfter) - Date.now();
      if (wait > 30000)
        throw new Error(
          `${failure.message} Retry-After exceeds 30 seconds; retry later.`,
        );
      if (Number.isFinite(wait)) delay = Math.max(delay, wait);
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  throw new Error("Blossom upload attempts exhausted.");
}
