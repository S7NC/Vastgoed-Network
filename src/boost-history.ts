import type { Event, Filter } from "nostr-tools";
import {
  BOOST_HISTORY_TTL,
  BOOST_PROVIDER_PUBKEY,
  BOOST_RECIPIENT_PUBKEY,
  accountBoostPayments,
  type BoostPayment,
  type BoostPaymentResult,
  type BoostPlacement,
} from "./boost-protocol";

export interface BoostHistory {
  start(): void;
  refresh(): Promise<boolean>;
  dispose(): void;
  ready(): boolean;
  placements(): BoostPlacement[];
  recentPlacements(): BoostPlacement[];
  payment(hash: string): BoostPaymentResult | undefined;
}

type Query = {
  filter: Filter;
  events: Event[];
  ids: Set<string>;
  resolve: (events: Event[]) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
type Source = {
  url: string;
  socket?: WebSocket;
  live: string;
  eose: boolean;
  opening?: Promise<void>;
  failOpen?: (error: Error) => void;
  queries: Map<string, Query>;
};
type Budget = { pages: number; events: number; bytes: number };

const encoder = new TextEncoder();
const MAX_BYTES = 32 * 1024 * 1024;
const filter = (): Filter => ({
  kinds: [9735],
  authors: [BOOST_PROVIDER_PUBKEY],
  "#p": [BOOST_RECIPIENT_PUBKEY],
});

export function createBoostHistory(opts: {
  relays: string[];
  onChange: () => void;
  now?: () => number;
}): BoostHistory {
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const sources: Source[] = [];
  try {
    if (
      !Array.isArray(opts.relays) ||
      !opts.relays.length ||
      opts.relays.length > 8
    )
      throw new Error("Invalid boost relays");
    for (const value of opts.relays) {
      if (typeof value !== "string" || value.length > 512)
        throw new Error("Invalid boost relay");
      const url = new URL(value);
      if (
        url.protocol !== "wss:" ||
        !url.hostname ||
        url.username ||
        url.password ||
        url.hash ||
        url.hostname.toLowerCase().replace(/\.$/, "") === "relay.vastgoed.net"
      )
        throw new Error("Invalid boost relay");
      const normalized = url.href.replace(/\/$/, "");
      if (!sources.some((source) => source.url === normalized))
        sources.push({
          url: normalized,
          live: "",
          eose: false,
          queries: new Map(),
        });
    }
  } catch {
    sources.length = 0;
  }
  let started = false,
    disposed = false,
    baseline = false;
  let fresh = -Infinity,
    epoch = 0,
    sequence = 0;
  let active: Promise<boolean> | undefined;
  let cancelValidation: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let reconnect: ReturnType<typeof setTimeout> | undefined;
  let lastAttempt = -Infinity;
  let readBudget: Budget | undefined;
  let trafficWindow = Date.now(),
    trafficFrames = 0,
    trafficBytes = 0;
  let paymentRevision = 0;
  let accountedRevision = -1;
  let accountingGeneration = 0;
  let accounting: ReturnType<typeof accountBoostPayments> = {
    placements: [],
    results: new Map(),
  };
  let nextBoundary = Infinity;
  let recent: BoostPlacement[] = [];
  let observedAt = -Infinity;
  let notifiedAvailable: boolean | undefined;
  let notifiedGeneration = -1;
  let cacheBytes = 0;
  let pendingBytes = 0;
  let overflow = false;
  const payments = new Map<string, BoostPayment>();
  // Commit to every exact wire field without retaining raw receipts (which may contain preimages).
  const cache = new Map<
    string,
    {
      fingerprint: string;
      result: Promise<BoostPayment | null>;
      validatedAt: number;
      size: number;
    }
  >();
  const pending = new Set<Promise<void>>();

  function clock(): number {
    const current = now();
    if (current < observedAt) accountedRevision = -1;
    observedAt = current;
    return current;
  }
  function snapshot() {
    const current = clock();
    if (accountedRevision !== paymentRevision || current >= nextBoundary) {
      accounting = accountBoostPayments([...payments.values()], current);
      const latest = new Map<string, BoostPlacement>();
      for (const result of accounting.results.values()) {
        if (result.donation) continue;
        const payment = result.payment;
        latest.set(payment.address, {
          address: payment.address,
          listing_event_id: payment.listing_event_id,
          payment_hash: payment.payment_hash,
          receipt_id: payment.receipt_id,
          starts_at: result.starts_at!,
          ends_at: result.ends_at!,
        });
      }
      recent = [...latest.values()].sort(
        (a, b) =>
          b.starts_at - a.starts_at || a.address.localeCompare(b.address),
      );
      accountedRevision = paymentRevision;
      nextBoundary = Infinity;
      // Future outcomes and active window expiry are the only forward-time changes.
      for (const payment of payments.values()) {
        if (
          payment.paid_at > current &&
          !accounting.results.has(payment.payment_hash)
        )
          nextBoundary = Math.min(nextBoundary, payment.paid_at);
      }
      for (const placement of accounting.placements)
        nextBoundary = Math.min(nextBoundary, placement.ends_at);
      accountingGeneration++;
    }
    return accounting;
  }
  function ready(): boolean {
    const current = clock();
    return (
      !disposed &&
      baseline &&
      !overflow &&
      pending.size === 0 &&
      current >= fresh &&
      current - fresh <= BOOST_HISTORY_TTL &&
      sources.length > 0 &&
      sources.every((source) => source.eose && source.socket?.readyState === 1)
    );
  }
  function changed() {
    if (disposed) return;
    const available = ready();
    if (available) snapshot();
    if (
      available !== notifiedAvailable ||
      (available && accountingGeneration !== notifiedGeneration)
    ) {
      notifiedAvailable = available;
      notifiedGeneration = accountingGeneration;
      opts.onChange();
    }
  }
  function scheduleReconnect() {
    if (!started || disposed || reconnect) return;
    reconnect = setTimeout(() => {
      reconnect = undefined;
      void refresh();
    }, 5000);
  }
  function disconnect(source: Source) {
    const socket = source.socket;
    source.socket = undefined;
    source.eose = false;
    cancelValidation?.();
    source.failOpen?.(new Error("Boost relay disconnected"));
    source.failOpen = undefined;
    source.opening = undefined;
    for (const query of source.queries.values()) {
      clearTimeout(query.timer);
      query.reject(new Error("Boost relay disconnected"));
    }
    source.queries.clear();
    if (socket) {
      socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
      socket.close();
    }
    epoch++;
    baseline = false;
    changed();
    scheduleReconnect();
  }
  function accept(event: Event) {
    const { id, pubkey, created_at, kind, tags, content, sig } = event;
    const raw = JSON.stringify({
      id,
      pubkey,
      created_at,
      kind,
      tags,
      content,
      sig,
    });
    const size = encoder.encode(raw).length;
    if (size > 32768 || typeof id !== "string" || id.length !== 64) return;
    if (pending.size >= 10000 || pendingBytes + size > MAX_BYTES)
      throw new Error("Too many pending boost receipts");
    let work: Promise<void>;
    work = (async () => {
      const fingerprint = Array.from(
        new Uint8Array(
          await crypto.subtle.digest("SHA-256", encoder.encode(raw)),
        ),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
      if (disposed) return;
      let entry = cache.get(id);
      if (entry && entry.fingerprint !== fingerprint) {
        cacheBytes -= entry.size;
        cache.delete(id);
        entry = undefined;
      }
      if (!entry) {
        while (cache.size >= 10000 || cacheBytes + size > MAX_BYTES) {
          const oldest = cache.keys().next().value;
          if (oldest === undefined) break;
          cacheBytes -= cache.get(oldest)!.size;
          cache.delete(oldest);
        }
        // Do not eagerly load the invoice decoder on pages with no receipts.
        const validatedAt = now();
        const result = import("./boost-payments").then(
          ({ validateBoostReceipt }) =>
            validateBoostReceipt(event, validatedAt),
        );
        entry = { fingerprint, result, validatedAt, size };
        cache.set(id, entry);
        cacheBytes += size;
      }
      let payment = await entry.result;
      if (disposed) return;
      const validatedAt = now();
      // Null can reflect any future-dated signed field, not just the outer timestamp.
      if (!payment && validatedAt > entry.validatedAt) {
        entry.validatedAt = validatedAt;
        entry.result = import("./boost-payments").then(
          ({ validateBoostReceipt }) =>
            validateBoostReceipt(event, validatedAt),
        );
        payment = await entry.result;
      }
      if (disposed || !payment) return;
      if (payments.size >= 10000 && !payments.has(payment.receipt_id)) {
        overflow = true;
        throw new Error("Boost receipt history too large");
      }
      const previous = payments.get(payment.receipt_id);
      if (
        !previous ||
        previous.address !== payment.address ||
        previous.listing_event_id !== payment.listing_event_id ||
        previous.payment_hash !== payment.payment_hash ||
        previous.zap_id !== payment.zap_id ||
        previous.paid_at !== payment.paid_at ||
        previous.duration_seconds !== payment.duration_seconds
      ) {
        payments.set(payment.receipt_id, payment);
        paymentRevision++;
      }
    })()
      .catch(() => {
        epoch++;
        baseline = false;
      })
      .finally(() => {
        pending.delete(work);
        pendingBytes -= size;
        if (!disposed) changed();
      });
    pending.add(work);
    pendingBytes += size;
    changed();
  }
  function matches(event: Event, request: Filter): boolean {
    return (
      event?.kind === 9735 &&
      event.pubkey === BOOST_PROVIDER_PUBKEY &&
      Array.isArray(event.tags) &&
      event.tags.some(
        (tag) =>
          Array.isArray(tag) &&
          tag[0] === "p" &&
          tag[1] === BOOST_RECIPIENT_PUBKEY,
      ) &&
      Number.isSafeInteger(event.created_at) &&
      event.created_at >= (request.since ?? 0) &&
      event.created_at <= (request.until ?? Infinity)
    );
  }
  function connect(source: Source): Promise<void> {
    if (source.socket?.readyState === 1 && source.eose)
      return Promise.resolve();
    if (source.opening) return source.opening;
    const opening = new Promise<void>((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout>;
      source.failOpen = (error) => {
        clearTimeout(timeout);
        reject(error);
      };
      const socket = new WebSocket(source.url);
      source.socket = socket;
      source.eose = false;
      source.live = `boost-live-${++sequence}`;
      timeout = setTimeout(() => disconnect(source), 10000);
      socket.onopen = () => {
        if (disposed || source.socket !== socket) return;
        // Establish live capture before the first history query. The limit only bounds its initial replay.
        try {
          socket.send(
            JSON.stringify([
              "REQ",
              source.live,
              { ...filter(), since: 0, limit: 1 },
            ]),
          );
        } catch {
          disconnect(source);
        }
      };
      socket.onmessage = (message) => {
        if (disposed || source.socket !== socket) return;
        try {
          if (typeof message.data !== "string" || message.data.length > 65536)
            throw new Error("Oversized boost frame");
          const bytes = encoder.encode(message.data).length;
          if (bytes > 65536) throw new Error("Oversized boost frame");
          if (Date.now() - trafficWindow >= 30000) {
            trafficWindow = Date.now();
            trafficFrames = trafficBytes = 0;
          }
          if (++trafficFrames > 20000 || (trafficBytes += bytes) > MAX_BYTES)
            throw new Error("Excessive boost relay traffic");
          if (readBudget && (readBudget.bytes += bytes) > MAX_BYTES)
            throw new Error("Boost history size limit");
          const frame: unknown = JSON.parse(message.data);
          if (
            !Array.isArray(frame) ||
            typeof frame[0] !== "string" ||
            typeof frame[1] !== "string"
          )
            throw new Error("Invalid boost frame");
          const [type, id, event] = frame;
          const query = source.queries.get(id);
          if (id !== source.live && !query) return;
          if (type === "CLOSED") throw new Error("Boost subscription closed");
          if (type === "EOSE") {
            if (frame.length !== 2) throw new Error("Invalid EOSE");
            if (id === source.live) {
              source.eose = true;
              clearTimeout(timeout);
              source.failOpen = undefined;
              resolve();
              changed();
            } else if (query) {
              clearTimeout(query.timer);
              source.queries.delete(id);
              socket.send(JSON.stringify(["CLOSE", id]));
              query.resolve(query.events);
            }
          } else if (type === "EVENT") {
            if (frame.length !== 3 || !event || typeof event !== "object")
              throw new Error("Invalid boost event frame");
            if (!matches(event, query?.filter ?? filter())) {
              if (query)
                throw new Error("Boost query returned a nonmatching event");
              return;
            }
            if (encoder.encode(JSON.stringify(event)).length > 32768)
              throw new Error("Oversized boost event");
            if (query) {
              // Repeated frames also consume the page's bound, rather than hiding relay floods.
              if (query.events.length >= 100 || query.ids.has(event.id))
                throw new Error("Ambiguous boost page");
              query.ids.add(event.id);
              query.events.push(event);
            } else accept(event);
          }
        } catch {
          disconnect(source);
        }
      };
      socket.onerror = socket.onclose = () => {
        if (source.socket === socket) disconnect(source);
      };
    });
    source.opening = opening;
    void opening
      .finally(() => {
        if (source.opening === opening) source.opening = undefined;
      })
      .catch(() => undefined);
    return opening;
  }
  function query(
    source: Source,
    request: Filter,
    budget: Budget,
  ): Promise<Event[]> {
    if (++budget.pages > 100)
      return Promise.reject(new Error("Boost history page limit"));
    return new Promise((resolve, reject) => {
      if (!source.eose || source.socket?.readyState !== 1) {
        reject(new Error("Boost relay unavailable"));
        return;
      }
      const id = `boost-history-${++sequence}`;
      const timer = setTimeout(() => disconnect(source), 10000);
      source.queries.set(id, {
        filter: request,
        events: [],
        ids: new Set(),
        timer,
        reject,
        resolve: (events) => {
          budget.events += events.length;
          if (budget.events > 10000 || budget.bytes > MAX_BYTES)
            reject(new Error("Boost history size limit"));
          else resolve(events);
        },
      });
      try {
        source.socket.send(JSON.stringify(["REQ", id, request]));
      } catch {
        disconnect(source);
      }
    });
  }
  async function history(source: Source, snapshot: number, budget: Budget) {
    let until = snapshot;
    while (until >= 0) {
      const page = await query(
        source,
        { ...filter(), since: 0, until, limit: 100 },
        budget,
      );
      for (const event of page) accept(event);
      if (page.length < 100) return;
      const boundary = Math.min(...page.map((event) => event.created_at));
      // Nostr timestamps are inclusive. Read the entire boundary second before stepping past it.
      const bucket = await query(
        source,
        { ...filter(), since: boundary, until: boundary, limit: 100 },
        budget,
      );
      if (
        bucket.length >= 100 ||
        page.some(
          (event) =>
            event.created_at === boundary &&
            !bucket.some((item) => item.id === event.id),
        )
      )
        throw new Error("Ambiguous boost timestamp bucket");
      for (const event of bucket) accept(event);
      until = boundary - 1;
    }
  }
  function initialize() {
    if (started || disposed) return;
    started = true;
    timer = setInterval(() => {
      changed();
      if (now() - lastAttempt >= 30 && !reconnect) void refresh();
    }, 1000);
  }
  function refresh(): Promise<boolean> {
    if (disposed || !sources.length) return Promise.resolve(false);
    initialize();
    if (active) return active;
    lastAttempt = now();
    const run = async () => {
      const generation = epoch;
      try {
        const budget = { pages: 0, events: 0, bytes: 0 };
        readBudget = budget;
        await Promise.all(sources.map(connect));
        const snapshot = now();
        for (const source of sources) await history(source, snapshot, budget);
        while (pending.size) {
          if (disposed || generation !== epoch)
            throw new Error("Boost history connection changed");
          await new Promise<void>((resolve, reject) => {
            let finished = false;
            const finish = (error?: Error) => {
              if (finished) return;
              finished = true;
              clearTimeout(timeout);
              cancelValidation = undefined;
              if (error) reject(error);
              else resolve();
            };
            const timeout = setTimeout(
              () => finish(new Error("Boost validation timed out")),
              10000,
            );
            cancelValidation = () =>
              finish(new Error("Boost validation cancelled"));
            void Promise.all([...pending]).then(
              () => finish(),
              () => finish(new Error("Boost validation failed")),
            );
          });
        }
        if (
          disposed ||
          overflow ||
          generation !== epoch ||
          !sources.every(
            (source) => source.eose && source.socket?.readyState === 1,
          )
        )
          throw new Error("Boost history connection changed");
        fresh = now();
        baseline = true;
        if (reconnect) {
          clearTimeout(reconnect);
          reconnect = undefined;
        }
        changed();
        return ready();
      } catch {
        baseline = false;
        changed();
        scheduleReconnect();
        return false;
      } finally {
        readBudget = undefined;
      }
    };
    active = run().finally(() => {
      active = undefined;
    });
    return active;
  }
  return {
    start() {
      if (!started && !disposed && sources.length) {
        initialize();
        void refresh();
      }
    },
    refresh,
    ready,
    placements() {
      return ready()
        ? snapshot().placements.map((placement) => ({ ...placement }))
        : [];
    },
    recentPlacements() {
      if (!ready()) return [];
      snapshot();
      return recent.map((placement) => ({ ...placement }));
    },
    payment(hash) {
      const result = ready() ? snapshot().results.get(hash) : undefined;
      return result ? { ...result, payment: { ...result.payment } } : undefined;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (timer) clearInterval(timer);
      if (reconnect) clearTimeout(reconnect);
      for (const source of sources) disconnect(source);
      cache.clear();
      cacheBytes = 0;
      payments.clear();
      accounting = { placements: [], results: new Map() };
      recent = [];
    },
  };
}
