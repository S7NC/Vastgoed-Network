import { verifyEvent, type Event } from "nostr-tools";
import { strictQuery, type PreparedImage } from "./network";

export const PENDING_MEDIA_TAG = "vastgoed-pending-media";

const HASH = /^[0-9a-f]{64}$/;
const MIME_TYPES = ["image/jpeg", "image/png", "image/webp"];

function validateImage(image: PreparedImage): void {
  if (typeof image.hash !== "string" || !HASH.test(image.hash))
    throw new Error(
      "Invalid pending media hash: expected lowercase SHA-256 hex.",
    );
  if (
    !MIME_TYPES.includes(image.blob.type) ||
    image.blob.size <= 0 ||
    image.blob.size > 20 * 1024 * 1024
  )
    throw new Error(
      "Pending media must be a nonempty JPEG, PNG, or WebP up to 20 MiB (invalid MIME or size).",
    );
}

function unix(value: string | undefined): number | undefined {
  if (value === undefined || !/^\d+$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}

function verified(event: Event, at: number): boolean {
  try {
    // Reverify signed fields rather than trusting a copied verification cache.
    const { id, pubkey, created_at, kind, tags, content, sig } = event;
    return (
      Number.isSafeInteger(created_at) &&
      created_at >= 0 &&
      Number.isSafeInteger(created_at + 3600) &&
      created_at <= at + 300 &&
      verifyEvent({ id, pubkey, created_at, kind, tags, content, sig })
    );
  } catch {
    return false;
  }
}

export function pendingMediaTags(
  images: PreparedImage[],
  createdAt: number,
  listingExpiry?: number,
): string[][] {
  if (
    !Number.isSafeInteger(createdAt) ||
    createdAt < 0 ||
    !Number.isSafeInteger(createdAt + 3600)
  )
    throw new Error("Invalid event createdAt: expected a safe Unix timestamp.");
  if (
    listingExpiry !== undefined &&
    (!Number.isSafeInteger(listingExpiry) || listingExpiry < 0)
  )
    throw new Error("Invalid listing expiry: expected a safe Unix timestamp.");
  const expiry = Math.min(createdAt + 3600, listingExpiry ?? Infinity);
  if (expiry <= Math.floor(Date.now() / 1000))
    throw new Error("Pending media grant has expired.");

  const types = new Map<string, string>();
  for (const image of images) {
    validateImage(image);
    const previous = types.get(image.hash);
    if (previous !== undefined && previous !== image.blob.type)
      throw new Error(
        "Conflicting MIME types for the same pending media hash.",
      );
    types.set(image.hash, image.blob.type);
    if (types.size > 16)
      throw new Error("A pending media grant allows at most 16 unique images.");
  }
  return [...types].map(([hash, type]) => [
    PENDING_MEDIA_TAG,
    hash,
    type,
    String(expiry),
  ]);
}

export function assertMediaGrant(
  event: Event,
  image: PreparedImage,
  at = Math.floor(Date.now() / 1000),
): void {
  if (!Number.isSafeInteger(at) || at < 0)
    throw new Error(
      "Invalid grant check time: expected a safe Unix timestamp.",
    );
  if (!verified(event, at) || event.kind !== 30402)
    throw new Error(
      "Invalid media grant: listing signature, kind, or timestamp.",
    );
  const statuses = event.tags.filter((tag) => tag[0] === "status");
  if (statuses.length > 1)
    throw new Error("Invalid media grant: duplicate listing status tags.");
  if (statuses[0]?.[1] !== "active")
    throw new Error("Media grant revoked: listing is inactive.");
  validateImage(image);
  const expirations = event.tags.filter((tag) => tag[0] === "expiration");
  const listingExpiry = unix(expirations[0]?.[1]);
  if (
    expirations.length > 1 ||
    (expirations.length === 1 && listingExpiry === undefined)
  )
    throw new Error(
      "Invalid media grant: malformed or duplicate listing expiration tags.",
    );
  if (listingExpiry !== undefined && listingExpiry <= at)
    throw new Error("Media grant expired: listing expiration has passed.");

  const grants = event.tags.filter((tag) => tag[0] === PENDING_MEDIA_TAG);
  if (grants.length > 16)
    throw new Error(
      "Invalid media grant: at most 16 pending media tags are allowed.",
    );
  const hashes = new Set<string>();
  let matching: string[] | undefined;
  for (const tag of grants) {
    const expiry = unix(tag[3]);
    if (
      tag.length !== 4 ||
      !HASH.test(tag[1]) ||
      !MIME_TYPES.includes(tag[2]) ||
      expiry === undefined ||
      expiry <= 0 ||
      expiry > event.created_at + 3600 ||
      hashes.has(tag[1])
    )
      throw new Error(
        "Invalid media grant: pending tag schema, hash, MIME, expiry, or duplicate hash.",
      );
    hashes.add(tag[1]);
    if (tag[1] === image.hash) matching = tag;
  }
  if (!matching)
    throw new Error(
      "Media grant revoked: no pending grant for this image hash.",
    );
  if (matching[2] !== image.blob.type)
    throw new Error("Media grant MIME does not match the prepared image type.");
  if (Math.min(Number(matching[3]), listingExpiry ?? Infinity) <= at)
    throw new Error("Pending media grant has expired.");
}

export async function currentListing(
  author: string,
  identifier: string,
): Promise<Event> {
  const address = `30402:${author}:${identifier}`;
  const [events, deletions] = await Promise.all([
    strictQuery({
      kinds: [30402],
      authors: [author],
      "#d": [identifier],
      limit: 20,
    }),
    strictQuery({
      kinds: [5],
      authors: [author],
      "#a": [address],
      limit: 20,
    }),
  ]);
  const now = Math.floor(Date.now() / 1000);
  const latest = events
    .filter(
      (event) =>
        verified(event, now) &&
        event.kind === 30402 &&
        event.pubkey === author &&
        event.tags.find((tag) => tag[0] === "d")?.[1] === identifier,
    )
    .sort(
      (a, b) =>
        b.created_at - a.created_at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )[0];
  if (!latest)
    throw new Error("No current signed listing found on the own relay.");
  const eventDeletions = await strictQuery({
    kinds: [5],
    authors: [author],
    "#e": [latest.id],
    limit: 20,
  });
  if (
    [...deletions, ...eventDeletions].some(
      (event) =>
        verified(event, now) &&
        event.kind === 5 &&
        event.pubkey === author &&
        event.tags.some(
          (tag) =>
            (tag[0] === "e" && tag[1] === latest.id) ||
            (tag[0] === "a" &&
              tag[1] === address &&
              event.created_at >= latest.created_at),
        ),
    )
  )
    throw new Error("Media grant revoked: current listing was deleted.");
  return latest;
}
