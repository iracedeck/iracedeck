/**
 * The endpoint's rate limits (spec §8 step 3), in memory and per instance:
 *
 * - at most {@link RATE_LIMITS.perClientPerHour} requests an hour per client key
 *   (the hour starts at the key's first request),
 * - at most {@link RATE_LIMITS.reportsPerInstallPerDay} report requests a UTC day per install id,
 * - at most {@link RATE_LIMITS.globalPerSecond} requests a second in all.
 *
 * `maxInstances` bounds the whole, so the limits are approximate by design:
 * they bound cost and noise, they never authenticate.
 *
 * The client key is a salted hash ({@link createClientKeyHasher}); the
 * limiter holds it in memory only, never writes it anywhere, and drops it
 * once its hour has ended: a later request's sweep removes the expired key,
 * or the instance stops.
 * Both maps are swept of expired windows and capped at
 * {@link RATE_LIMITS.maxTrackedKeys}: when a map is full of live windows, a
 * new key evicts the oldest window rather than growing the instance's memory
 * without bound. Eviction fails open for the evicted key, whose count starts
 * over, and never closed: both keys are the client's to choose (a forwarded
 * entry it may prepend reaches the key only on a request straight to Cloud
 * Run, an install id always), so a cap that refused new keys let anyone
 * rotating them lock every real client out for the hour. The global limit
 * and `maxInstances` still bound what a rotating client can send.
 */
import { createHash, randomBytes } from "node:crypto";

import type { Clock } from "./clock.js";

export const RATE_LIMITS = Object.freeze({
  perClientPerHour: 20,
  reportsPerInstallPerDay: 4,
  globalPerSecond: 50,
  /** Live windows each map may hold; a new key beyond it evicts the oldest. */
  maxTrackedKeys: 50_000,
});

export type RateLimits = { -readonly [K in keyof typeof RATE_LIMITS]: number };

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SECOND_MS = 1000;
/** How often expired windows are swept. */
const SWEEP_EVERY_MS = 60 * 1000;

export interface RateLimiter {
  /** Counts one request against the global and the client's limits; false when either is spent. */
  admitRequest(clientKey: string): boolean;
  /** Counts one report request against the install's daily limit; false when it is spent. */
  admitInstallReport(installId: string): boolean;
}

export type RateLimiterOptions = {
  clock: Clock;
  limits?: Partial<RateLimits>;
};

type Window = { start: number; count: number };

/**
 * A fixed window per key. `aligned` windows start on multiples of their
 * length (the UTC day); the others start at the key's first request. The map
 * holds the windows in the order they started (a renewed window is moved to
 * the end), so its first entry is the oldest, the one a full map evicts.
 */
class KeyedWindows {
  private readonly windows = new Map<string, Window>();
  private lastSweep = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly lengthMs: number,
    private readonly limit: number,
    private readonly maxKeys: number,
    private readonly aligned: boolean,
  ) {}

  admit(key: string, now: number): boolean {
    if (now - this.lastSweep >= SWEEP_EVERY_MS) this.sweep(now);

    const start = this.aligned ? Math.floor(now / this.lengthMs) * this.lengthMs : now;
    const window = this.windows.get(key);

    if (window !== undefined && !this.expired(window, now)) {
      if (window.count >= this.limit) return false;

      window.count += 1;

      return true;
    }

    if (this.limit < 1) return false;

    if (window === undefined && this.windows.size >= this.maxKeys) {
      this.sweep(now);

      if (this.windows.size >= this.maxKeys) this.evictOldest();
    }

    // Deleted first, so a renewed window moves to the end of the start order.
    this.windows.delete(key);
    this.windows.set(key, { start, count: 1 });

    return true;
  }

  get size(): number {
    return this.windows.size;
  }

  private expired(window: Window, now: number): boolean {
    return window.start + this.lengthMs <= now;
  }

  /** Drop the window that started first: the map's first entry. */
  private evictOldest(): void {
    const oldest = this.windows.keys().next();

    if (!oldest.done) this.windows.delete(oldest.value);
  }

  private sweep(now: number): void {
    this.lastSweep = now;

    for (const [key, window] of this.windows) {
      if (this.expired(window, now)) this.windows.delete(key);
    }
  }
}

/** The limiter of spec §8 step 3, plus the number of keys it holds (for the tests). */
export type InMemoryRateLimiter = RateLimiter & {
  tracked(): { clients: number; installs: number };
};

/** The in-memory limiter of spec §8 step 3. */
export function createRateLimiter({ clock, limits = {} }: RateLimiterOptions): InMemoryRateLimiter {
  const resolved: RateLimits = { ...RATE_LIMITS, ...limits };
  const clients = new KeyedWindows(HOUR_MS, resolved.perClientPerHour, resolved.maxTrackedKeys, false);
  const installs = new KeyedWindows(DAY_MS, resolved.reportsPerInstallPerDay, resolved.maxTrackedKeys, true);
  let globalSecond = Number.NaN;
  let globalCount = 0;

  return {
    admitRequest(clientKey) {
      const now = clock.now();
      const second = Math.floor(now / SECOND_MS);

      if (second !== globalSecond) {
        globalSecond = second;
        globalCount = 0;
      }

      if (globalCount >= resolved.globalPerSecond) return false;

      globalCount += 1;

      return clients.admit(clientKey, now);
    },
    admitInstallReport(installId) {
      return installs.admit(installId, clock.now());
    },
    tracked: () => ({ clients: clients.size, installs: installs.size }),
  };
}

/**
 * The client key of a forwarded address: SHA-256 over a per-instance random
 * salt and the address. The salt lives only in this closure, so a key cannot
 * be turned back into an address by hashing candidates, and it differs on
 * every instance and every cold start.
 */
export function createClientKeyHasher(salt: Uint8Array = randomBytes(32)): (address: string) => string {
  const ownSalt = Uint8Array.from(salt);

  return (address) => createHash("sha256").update(ownSalt).update(address, "utf8").digest("hex");
}
