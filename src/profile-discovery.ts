import { verifyEvent, type Event } from "nostr-tools";
import { OWN_RELAY, query, relayUrls } from "./network";

// Metadata discovery only; these do not change the listing/publication policy.
export const METADATA_BOOTSTRAP_RELAYS = [
  OWN_RELAY,
  "wss://purplepag.es",
  "wss://relay.damus.io",
  "wss://nos.lol",
];

function safeRelay(value: string): string | undefined {
  // relayUrls accepts lists, but each configured value/NIP-65 tag must be one URL.
  if (typeof value !== "string" || /[\s,]/.test(value)) return;
  try {
    return relayUrls(value)[0];
  } catch {
    return;
  }
}

/** Missing metadata is empty; malformed/non-object metadata is null, not a fallback. */
export function parseProfileMetadata(
  event?: Event,
): Record<string, unknown> | null {
  if (!event) return {};
  try {
    const value: unknown = JSON.parse(event.content);
    return value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export async function discoverProfile(
  pubkey: string,
  configuredRelays: string[],
  knownEvents: Event[] = [],
  onEvents?: (events: Event[]) => void,
): Promise<{
  profile?: Event;
  relayList?: Event;
  writeRelays: string[];
  sources: string[];
  failedRelays: string[];
}> {
  const until = Math.floor(Date.now() / 1000) + 60;
  const accepted = new Map<string, Event>();
  const valid = (event: Event, kinds: number[]): boolean => {
    try {
      if (
        event.pubkey !== pubkey ||
        !kinds.includes(event.kind) ||
        !Number.isSafeInteger(event.created_at) ||
        event.created_at < 0 ||
        event.created_at > until
      )
        return false;
      // Never trust nostr-tools' cached verification symbol or mutate raw events.
      const {
        id,
        pubkey: author,
        created_at,
        kind,
        tags,
        content,
        sig,
      } = event;
      return verifyEvent({
        id,
        pubkey: author,
        created_at,
        kind,
        tags,
        content,
        sig,
      });
    } catch {
      return false;
    }
  };
  for (const event of knownEvents) {
    if (valid(event, [0, 10002])) accepted.set(event.id, event);
  }
  const latest = (kind: number) =>
    [...accepted.values()]
      .filter((event) => event.kind === kind)
      .sort(
        (a, b) =>
          b.created_at - a.created_at ||
          (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )[0];

  const sources = [
    ...new Set(
      [...METADATA_BOOTSTRAP_RELAYS, ...configuredRelays]
        .map(safeRelay)
        .filter((url): url is string => !!url),
    ),
  ].slice(0, 12);
  const failed = new Set<string>();
  const fetchRelay = async (relay: string, kinds: number[]) => {
    let verified: Event[] = [];
    try {
      const events = await query([relay], {
        authors: [pubkey],
        kinds,
        limit: 10,
      });
      verified = events.filter((event) => valid(event, kinds));
      for (const event of verified) accepted.set(event.id, event);
    } catch {
      // query() can resolve timeouts as []; only thrown failures are observable.
      failed.add(relay);
    }
    try {
      onEvents?.(verified);
    } catch {
      // UI callback errors must not become relay failures or abort discovery.
    }
  };
  await Promise.all(sources.map((relay) => fetchRelay(relay, [0, 10002])));

  const relayList = latest(10002);
  const writeRelays = [
    ...new Set(
      (relayList?.tags ?? [])
        .filter(
          (tag) =>
            tag[0] === "r" &&
            (tag.length === 2 || (tag.length === 3 && tag[2] === "write")),
        )
        .map((tag) => safeRelay(tag[1]))
        .filter((url): url is string => !!url),
    ),
  ].slice(0, 8);
  const extraSources = writeRelays.filter((relay) => !sources.includes(relay));
  sources.push(...extraSources);
  await Promise.all(extraSources.map((relay) => fetchRelay(relay, [0])));
  return {
    profile: latest(0),
    relayList,
    writeRelays,
    sources,
    failedRelays: sources.filter((relay) => failed.has(relay)),
  };
}
