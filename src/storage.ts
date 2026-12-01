import { get, set, del } from "idb-keyval";

// Old unscoped events may have come from external relays and must never be reused.
const EVENT_CACHE = "events:own-relay:relay.vastgoed.net:v1";

export async function readLocal<T>(key: string, fallback: T): Promise<T> {
  try {
    return (await get<T>(key === "events" ? EVENT_CACHE : key)) ?? fallback;
  } catch {
    return fallback;
  }
}

export async function writeLocal(key: string, value: unknown): Promise<void> {
  try {
    await set(key === "events" ? EVENT_CACHE : key, value);
  } catch {
    throw new Error(
      "Browser storage is unavailable. Your changes have not been saved locally.",
    );
  }
}

export async function clearCache(): Promise<void> {
  await del("events");
  await del(EVENT_CACHE);
}
