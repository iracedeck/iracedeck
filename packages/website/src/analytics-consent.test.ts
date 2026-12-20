import { describe, expect, it } from "vitest";

import {
  ANALYTICS_CHOICE_HASH,
  type AnalyticsWindow,
  BANNER_HEIGHT_PROPERTY,
  CONSENT_LIFETIME_DAYS,
  CONSENT_LIFETIME_MS,
  CONSENT_STORAGE_KEY,
  type ConsentStorage,
  COOKIE_EXPIRES_SECONDS,
  cookieDomain,
  createAnalyticsConsent,
  createBannerView,
  expiredCookie,
  GA_COOKIE_NAMES,
  GA_DISABLE_FLAG,
  GA_MEASUREMENT_ID,
  GTAG_QUEUE_NAME,
  GTAG_SCRIPT_URL,
  GTAG_STUB_SCRIPT,
  readConsent,
  RECHECK_INTERVAL_MS,
} from "./analytics-consent.js";

const NOW = new Date("2026-12-20T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

/** Everything the gate does to the page, in the order it did it. */
type Effect =
  | { type: "cookie"; value: string }
  | { type: "store"; key: string; value: string }
  | { type: "remove"; key: string }
  /** A `setItem` the fake storage refused (`failWrite`); the stored value is left as it was. */
  | { type: "storeRefused"; key: string }
  /** A `removeItem` the fake storage refused (`failRemove`); the stored value is left as it was. */
  | { type: "removeRefused"; key: string }
  | { type: "replaceUrl"; url: string }
  | { type: "load"; src: string }
  | { type: "reload" }
  | { type: "show"; focus: boolean }
  | { type: "hide" }
  | { type: "disable" };

interface Fixture {
  win: AnalyticsWindow;
  effects: Effect[];
  storage: Map<string, string>;
  location: { hostname: string; pathname: string; search: string; hash: string };
  controller: ReturnType<typeof createAnalyticsConsent>;
  /** The page's clock; tests move it forward. */
  clock: { now: Date };
  /** Every `every(ms, fn)` the gate asked for. */
  intervals: { ms: number; fn: () => void }[];
}

interface FixtureOptions {
  stored?: string | null;
  hostname?: string;
  hash?: string;
  getStorage?: () => ConsentStorage | null;
  /** Calls the page made through the head stub before the module ran. */
  queued?: unknown[][];
  /** `setItem` throws, as a full `localStorage` does, while `getItem` still reads the old value. */
  failWrite?: boolean;
  /** `removeItem` throws too. */
  failRemove?: boolean;
}

/** Runs the real head stub against a fake window, so the queue holds what a page would put there. */
function installStub(win: AnalyticsWindow): void {
  new Function("window", GTAG_STUB_SCRIPT)(win);
}

function fixture(options: FixtureOptions = {}): Fixture {
  const effects: Effect[] = [];
  const storage = new Map<string, string>();

  if (options.stored !== undefined && options.stored !== null) storage.set(CONSENT_STORAGE_KEY, options.stored);

  const win = new Proxy<AnalyticsWindow>(
    {},
    {
      set(target, key, value) {
        if (key === GA_DISABLE_FLAG) effects.push({ type: "disable" });

        target[key as string] = value;

        return true;
      },
    },
  );

  installStub(win);

  for (const args of options.queued ?? []) win.gtag?.(...args);

  const location = {
    hostname: options.hostname ?? "iracedeck.com",
    pathname: "/docs/actions/",
    search: "?a=1",
    hash: options.hash ?? "",
  };

  const realStorage: ConsentStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem(key, value) {
      if (options.failWrite) {
        effects.push({ type: "storeRefused", key });

        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      }

      storage.set(key, value);
      effects.push({ type: "store", key, value });
    },
    removeItem(key) {
      if (options.failRemove) {
        effects.push({ type: "removeRefused", key });

        throw new Error("blocked");
      }

      storage.delete(key);
      effects.push({ type: "remove", key });
    },
  };

  const clock = { now: NOW };
  const intervals: { ms: number; fn: () => void }[] = [];

  const controller = createAnalyticsConsent({
    win,
    getStorage: options.getStorage ?? (() => realStorage),
    setCookie: (value) => effects.push({ type: "cookie", value }),
    now: () => clock.now,
    location,
    replaceUrl(url) {
      effects.push({ type: "replaceUrl", url });
      location.hash = "";
    },
    loadScript: (src) => effects.push({ type: "load", src }),
    reload: () => effects.push({ type: "reload" }),
    every: (ms, fn) => intervals.push({ ms, fn }),
    banner: {
      show: (focus) => effects.push({ type: "show", focus }),
      hide: () => effects.push({ type: "hide" }),
    },
  });

  return { win, effects, storage, location, controller, clock, intervals };
}

function stored(choice: string, at: Date | string = NOW): string {
  return JSON.stringify({ choice, at: typeof at === "string" ? at : at.toISOString() });
}

function storedChoice(f: Fixture): unknown {
  const raw = f.storage.get(CONSENT_STORAGE_KEY);

  return raw === undefined ? undefined : JSON.parse(raw);
}

const isArguments = (value: unknown) => Object.prototype.toString.call(value) === "[object Arguments]";

/** The dataLayer as plain arrays, for comparing contents; each entry must be an arguments object. */
function dataLayerCommands(win: AnalyticsWindow): unknown[][] {
  const layer = win.dataLayer ?? [];

  for (const entry of layer) expect(isArguments(entry)).toBe(true);

  return layer.map((entry) => Array.from(entry as ArrayLike<unknown>));
}

const CONSENT_DEFAULT = [
  "consent",
  "default",
  { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", analytics_storage: "granted" },
];

const CONFIG_ON_SITE = [
  "config",
  GA_MEASUREMENT_ID,
  { cookie_expires: COOKIE_EXPIRES_SECONDS, cookie_domain: "iracedeck.com" },
];

const loads = (f: Fixture) => f.effects.filter((effect) => effect.type === "load");

const cookieDeletions = (domain: string) =>
  GA_COOKIE_NAMES.map((name) => ({ type: "cookie", value: expiredCookie(name, domain) }));

/** A load with no valid choice: both `_ga` cookies deleted first, then the banner, without focus. */
const askingLoad = (domain = "iracedeck.com") => [...cookieDeletions(domain), { type: "show", focus: false }];

/** Asserts decision 3's order on a fixture whose queue held `queued` (the very objects, in order). */
function expectAcceptOrder(f: Fixture, queued: unknown[]): void {
  const layer = f.win.dataLayer ?? [];

  expect(dataLayerCommands(f.win)).toEqual([
    CONSENT_DEFAULT,
    ["js", NOW],
    CONFIG_ON_SITE,
    ...queued.map((args) => Array.from(args as ArrayLike<unknown>)),
  ]);

  // The replayed entries are the page's own arguments objects, not copies.
  queued.forEach((args, index) => expect(layer[3 + index]).toBe(args));
  expect(f.win[GTAG_QUEUE_NAME]).toEqual([]);
  expect(loads(f)).toEqual([{ type: "load", src: GTAG_SCRIPT_URL }]);
}

describe("the constants", () => {
  it("name the property's library and cookies", () => {
    // The host is spelled only in the module (scripts/website-analytics-gate.test.mjs), so this reads the URL's parts.
    const library = new URL(GTAG_SCRIPT_URL);

    expect(library.protocol).toBe("https:");
    expect([...library.searchParams]).toEqual([["id", GA_MEASUREMENT_ID]]);
    expect(GA_MEASUREMENT_ID).toBe("G-HKB3F7KB00");
    expect(GA_COOKIE_NAMES).toEqual(["_ga", "_ga_HKB3F7KB00"]);
    expect(GA_DISABLE_FLAG).toBe("ga-disable-G-HKB3F7KB00");
  });

  it("give one lifetime that never runs past 13 calendar months, in both units", () => {
    // 13 months from 2027-02-01 is 2028-03-01 and from 2026-02-28 is 2027-03-28: 393 and 394 days, the shortest spans there are.
    const shortestThirteenMonths = Math.min(
      (Date.UTC(2027, 2, 28) - Date.UTC(2026, 1, 28)) / DAY_MS,
      (Date.UTC(2028, 2, 1) - Date.UTC(2027, 1, 1)) / DAY_MS,
    );

    expect(CONSENT_LIFETIME_DAYS).toBeLessThanOrEqual(shortestThirteenMonths);
    expect(CONSENT_LIFETIME_DAYS).toBeGreaterThan(365);
    expect(CONSENT_LIFETIME_MS).toBe(CONSENT_LIFETIME_DAYS * DAY_MS);
    expect(COOKIE_EXPIRES_SECONDS * 1000).toBe(CONSENT_LIFETIME_MS);
  });
});

describe("the head stub", () => {
  it("queues each call's arguments object in the private queue, and does nothing else", () => {
    const win: AnalyticsWindow = {};

    installStub(win);
    win.gtag?.("event", "changelog_view", { ecosystem: "mirabox" });
    win.gtag?.("event", "file_download");

    const queue = win[GTAG_QUEUE_NAME] ?? [];

    expect(queue).toHaveLength(2);
    expect(queue.every(isArguments)).toBe(true);
    expect(Array.from(queue[0])).toEqual(["event", "changelog_view", { ecosystem: "mirabox" }]);
    expect(Object.keys(win).sort()).toEqual([GTAG_QUEUE_NAME, "gtag"].sort());
  });

  it("names no storage, no dataLayer and no Google host", () => {
    expect(GTAG_STUB_SCRIPT).not.toMatch(/storage|cookie|dataLayer|google|script|src/i);
  });
});

describe("with no stored choice", () => {
  it("deletes both _ga cookies, then shows the banner without taking focus, and loads nothing", () => {
    const f = fixture({ queued: [["event", "changelog_view"]] });

    f.controller.start();

    expect(f.effects).toEqual(askingLoad());
    expect(f.win.dataLayer).toBeUndefined();
    expect(f.win[GTAG_QUEUE_NAME]).toHaveLength(1);
  });

  it.each([
    ["missing", null],
    ["unparsable", "{not json"],
    ["a JSON string", '"accepted"'],
    ["null", "null"],
    ["an unknown choice", stored("maybe")],
    ["undated", JSON.stringify({ choice: "accepted" })],
    ["badly dated", stored("accepted", "yesterday")],
    ["dated in the future", stored("accepted", new Date(NOW.getTime() + DAY_MS))],
  ])("treats a %s value as no choice", (_label, value) => {
    const f = fixture({ stored: value });

    f.controller.start();

    expect(f.effects).toEqual(askingLoad());
    expect(f.win.dataLayer).toBeUndefined();
  });

  it("treats storage that throws, on reading or on being reached, as no choice and loads nothing", () => {
    const throwingRead = fixture({
      getStorage: () => ({
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {},
        removeItem: () => {},
      }),
    });
    const unreachable = fixture({
      getStorage: () => {
        throw new Error("SecurityError");
      },
    });
    const absent = fixture({ getStorage: () => null });

    for (const f of [throwingRead, unreachable, absent]) {
      f.controller.start();

      expect(f.effects).toEqual(askingLoad());
      expect(f.win.dataLayer).toBeUndefined();
    }
  });

  it("still honours an Accept for the page when storage cannot be written", () => {
    const f = fixture({
      getStorage: () => ({
        getItem: () => null,
        setItem: () => {
          throw new Error("quota");
        },
        removeItem: () => {},
      }),
    });

    f.controller.start();
    f.controller.accept();

    expect(loads(f)).toHaveLength(1);
  });
});

describe("the _ga cookies on load", () => {
  const SITE_COOKIE = "; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0; path=/; domain=iracedeck.com";
  const HOST_COOKIE = "; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0; path=/";

  it.each([
    ["iracedeck.com", SITE_COOKIE],
    ["www.iracedeck.com", SITE_COOKIE],
    ["localhost", HOST_COOKIE],
  ])("are both deleted on a first visit to %s, with the domain cookieDomain gives", (hostname, attributes) => {
    const f = fixture({ hostname });

    f.controller.start();

    expect(f.effects).toEqual(askingLoad(cookieDomain(hostname)));
    expect(f.effects.slice(0, 2)).toEqual([
      { type: "cookie", value: `_ga=${attributes}` },
      { type: "cookie", value: `_ga_HKB3F7KB00=${attributes}` },
    ]);
  });

  it.each([
    ["iracedeck.com", "iracedeck.com"],
    ["localhost", "none"],
  ])("are both deleted under a valid stored decline on %s, with no banner", (hostname, domain) => {
    const f = fixture({ hostname, stored: stored("declined", new Date(NOW.getTime() - 30 * DAY_MS)) });

    f.controller.start();

    expect(f.effects).toEqual(cookieDeletions(domain));
    expect(f.win.dataLayer).toBeUndefined();
  });

  it("are left alone under a valid stored Accept", () => {
    const f = fixture({ stored: stored("accepted", new Date(NOW.getTime() - 30 * DAY_MS)) });

    f.controller.start();

    expect(f.effects.filter((effect) => effect.type === "cookie")).toEqual([]);
  });
});

describe("Accept", () => {
  it("stores the choice, hides the banner and runs decision 3 in order", () => {
    const f = fixture({
      queued: [
        ["event", "changelog_view", { ecosystem: "stream-deck", device_type: "7" }],
        ["event", "file_download", { platform: "mirabox" }],
      ],
    });
    const queued = [...(f.win[GTAG_QUEUE_NAME] ?? [])];
    const stub = f.win.gtag;

    f.controller.start();
    f.controller.accept();

    expect(storedChoice(f)).toEqual({ choice: "accepted", at: NOW.toISOString() });
    expect(f.effects.map((effect) => effect.type)).toEqual(["cookie", "cookie", "show", "store", "hide", "load"]);
    expect(f.win.gtag).not.toBe(stub);
    expectAcceptOrder(f, queued);
  });

  it("sends later calls straight to dataLayer as arguments objects", () => {
    const f = fixture();

    f.controller.accept();
    f.win.gtag?.("event", "file_download", { method: "direct" });

    expect(dataLayerCommands(f.win).at(-1)).toEqual(["event", "file_download", { method: "direct" }]);
    // The stub queue was never created: nothing called the stub before Accept, and nothing calls it after.
    expect(f.win[GTAG_QUEUE_NAME]).toBeUndefined();
  });

  it("keeps a dataLayer that already exists", () => {
    const f = fixture();
    const existing: unknown[] = [];

    f.win.dataLayer = existing;
    f.controller.accept();

    expect(f.win.dataLayer).toBe(existing);
    expect(existing).toHaveLength(3);
  });

  it("loads the library only once when pressed twice on one page", () => {
    const f = fixture({ queued: [["event", "x"]] });

    f.controller.start();
    f.controller.accept();
    f.controller.accept();

    expect(loads(f)).toHaveLength(1);
    expect(f.win.dataLayer).toHaveLength(4);
    expect(f.effects.filter((effect) => effect.type === "store")).toHaveLength(2);
  });

  it("after a stored decline runs the same order, without a reload", () => {
    const f = fixture({ stored: stored("declined", new Date(NOW.getTime() - DAY_MS)), queued: [["event", "y"]] });
    const queued = [...(f.win[GTAG_QUEUE_NAME] ?? [])];

    f.controller.start();
    f.controller.accept();

    expectAcceptOrder(f, queued);
    expect(f.effects.some((effect) => effect.type === "reload")).toBe(false);
  });
});

describe("a returning visitor who accepted", () => {
  it("gets decision 3's order on load, with no banner", () => {
    const f = fixture({
      stored: stored("accepted", new Date(NOW.getTime() - 30 * DAY_MS)),
      queued: [["event", "changelog_view", { ecosystem: "ulanzi" }]],
    });
    const queued = [...(f.win[GTAG_QUEUE_NAME] ?? [])];

    f.controller.start();

    expectAcceptOrder(f, queued);
    expect(f.effects).toEqual([{ type: "load", src: GTAG_SCRIPT_URL }]);
  });

  it("re-choosing Accept only hides the banner and refreshes the date", () => {
    const f = fixture({ stored: stored("accepted", new Date(NOW.getTime() - 30 * DAY_MS)) });

    f.controller.start();
    f.controller.accept();

    expect(loads(f)).toHaveLength(1);
    expect(f.win.dataLayer).toHaveLength(3);
    expect(storedChoice(f)).toEqual({ choice: "accepted", at: NOW.toISOString() });
  });
});

describe("Decline", () => {
  it("stores the choice, hides the banner, loads nothing and leaves the queue undelivered", () => {
    const f = fixture({ queued: [["event", "changelog_view"]] });

    f.controller.start();
    f.controller.decline();

    expect(storedChoice(f)).toEqual({ choice: "declined", at: NOW.toISOString() });
    expect(f.effects.map((effect) => effect.type)).toEqual([
      "cookie",
      "cookie",
      "show",
      "cookie",
      "cookie",
      "store",
      "hide",
    ]);
    expect(f.win.dataLayer).toBeUndefined();
    expect(f.win[GTAG_QUEUE_NAME]).toHaveLength(1);
  });

  it("with no Accept on the page deletes both _ga cookies, then stores the decline, then hides the banner", () => {
    const f = fixture();

    f.controller.start();

    const before = f.effects.length;

    f.controller.decline();

    expect(f.effects.slice(before)).toEqual([
      ...cookieDeletions("iracedeck.com"),
      { type: "store", key: CONSENT_STORAGE_KEY, value: stored("declined") },
      { type: "hide" },
    ]);
    expect(loads(f)).toEqual([]);
  });

  it("overrides an Accept another tab stored after this page loaded, and clears the cookies that tab set", () => {
    const f = fixture();

    f.controller.start();
    // Another tab accepts while this page still shows the banner: its gtag.js set the cookies, and its answer is stored.
    f.storage.set(CONSENT_STORAGE_KEY, stored("accepted"));

    const before = f.effects.length;

    f.controller.decline();

    expect(f.effects.slice(before)).toEqual([
      ...cookieDeletions("iracedeck.com"),
      { type: "store", key: CONSENT_STORAGE_KEY, value: stored("declined") },
      { type: "hide" },
    ]);
    expect(storedChoice(f)).toEqual({ choice: "declined", at: NOW.toISOString() });
    expect(f.effects.some((effect) => effect.type === "reload")).toBe(false);
  });

  it("when storage refuses the write, removes the stored answer instead, so the next page asks again and loads nothing", () => {
    // An Accept from 14 months ago: the banner asks again, and a full storage cannot take the new answer.
    const f = fixture({
      stored: stored("accepted", new Date(NOW.getTime() - CONSENT_LIFETIME_MS - DAY_MS)),
      failWrite: true,
    });

    f.controller.start();

    const before = f.effects.length;

    f.controller.decline();

    expect(f.effects.slice(before)).toEqual([
      ...cookieDeletions("iracedeck.com"),
      { type: "storeRefused", key: CONSENT_STORAGE_KEY },
      { type: "remove", key: CONSENT_STORAGE_KEY },
      { type: "hide" },
    ]);
    expect(f.storage.has(CONSENT_STORAGE_KEY)).toBe(false);

    const next = fixture({ stored: f.storage.get(CONSENT_STORAGE_KEY) ?? null, failWrite: true });

    next.controller.start();

    expect(next.effects).toEqual(askingLoad());
    expect(next.win.dataLayer).toBeUndefined();
  });

  it("when storage refuses both the write and the removal, still deletes the cookies and hides the banner", () => {
    const f = fixture({ failWrite: true, failRemove: true });

    f.controller.start();

    const before = f.effects.length;

    f.controller.decline();

    expect(f.effects.slice(before)).toEqual([
      ...cookieDeletions("iracedeck.com"),
      { type: "storeRefused", key: CONSENT_STORAGE_KEY },
      { type: "removeRefused", key: CONSENT_STORAGE_KEY },
      { type: "hide" },
    ]);
    expect(f.win.dataLayer).toBeUndefined();
  });

  it("is not asked again on the next page", () => {
    const f = fixture({ stored: stored("declined", new Date(NOW.getTime() - DAY_MS)) });

    f.controller.start();

    expect(f.effects).toEqual(cookieDeletions("iracedeck.com"));
    expect(f.win.dataLayer).toBeUndefined();
  });

  it("re-chosen after a stored decline clears the cookies again, refreshes the date and hides the banner", () => {
    const f = fixture({ stored: stored("declined", new Date(NOW.getTime() - DAY_MS)), hash: ANALYTICS_CHOICE_HASH });

    f.controller.start();
    f.controller.decline();

    expect(f.effects).toEqual([
      ...cookieDeletions("iracedeck.com"),
      { type: "show", focus: true },
      { type: "replaceUrl", url: "/docs/actions/?a=1" },
      ...cookieDeletions("iracedeck.com"),
      { type: "store", key: CONSENT_STORAGE_KEY, value: stored("declined") },
      { type: "hide" },
    ]);
    expect(storedChoice(f)).toEqual({ choice: "declined", at: NOW.toISOString() });
  });
});

describe("withdrawing an Accept", () => {
  it("runs decision 8 in order, the disable flag before anything else", () => {
    const f = fixture({ stored: stored("accepted", new Date(NOW.getTime() - DAY_MS)) });

    f.controller.start();

    const before = f.effects.length;
    const layerBefore = f.win.dataLayer?.length ?? 0;

    f.controller.decline();

    expect(f.effects.slice(before)).toEqual([
      { type: "disable" },
      ...cookieDeletions("iracedeck.com"),
      { type: "store", key: CONSENT_STORAGE_KEY, value: stored("declined") },
      { type: "reload" },
    ]);
    expect(f.win[GA_DISABLE_FLAG]).toBe(true);
    // The consent update went through the real gtag, between the flag and the cookie deletions.
    expect(dataLayerCommands(f.win).slice(layerBefore)).toEqual([
      ["consent", "update", { analytics_storage: "denied" }],
    ]);
  });

  it("orders the consent update after the flag and before the cookies", () => {
    const f = fixture();
    const order: string[] = [];

    f.controller.accept();

    const layer = f.win.dataLayer ?? [];
    const push = layer.push.bind(layer);
    const before = f.effects.length;

    layer.push = (...items: unknown[]) => {
      // Where the push falls among the effects: right after the flag, before any cookie.
      order.push(
        `push:${f.win[GA_DISABLE_FLAG] === true ? "disabled" : "enabled"}:${f.effects
          .slice(before)
          .map((effect) => effect.type)
          .join(",")}`,
      );

      return push(...items);
    };

    f.controller.decline();

    expect(order).toEqual(["push:disabled:disable"]);
    expect(f.effects.slice(before)[0]).toEqual({ type: "disable" });
    expect(f.effects.slice(before)[1]).toEqual(cookieDeletions("iracedeck.com")[0]);
  });

  it("also follows an Accept made earlier on the same page", () => {
    const f = fixture();

    f.controller.start();
    f.controller.accept();
    f.controller.decline();

    expect(f.effects.map((effect) => effect.type).slice(-5)).toEqual([
      "disable",
      "cookie",
      "cookie",
      "store",
      "reload",
    ]);
  });

  it("when storage refuses the decline but still reads the Accept, removes the Accept, then reloads to a page that loads nothing", () => {
    const f = fixture({ stored: stored("accepted", new Date(NOW.getTime() - DAY_MS)), failWrite: true });

    f.controller.start();

    expect(loads(f)).toHaveLength(1);

    const before = f.effects.length;

    f.controller.decline();

    expect(f.effects.slice(before)).toEqual([
      { type: "disable" },
      ...cookieDeletions("iracedeck.com"),
      { type: "storeRefused", key: CONSENT_STORAGE_KEY },
      { type: "remove", key: CONSENT_STORAGE_KEY },
      { type: "reload" },
    ]);
    expect(f.storage.has(CONSENT_STORAGE_KEY)).toBe(false);

    // The reloaded page, over the same full storage.
    const reloaded = fixture({ stored: f.storage.get(CONSENT_STORAGE_KEY) ?? null, failWrite: true });

    reloaded.controller.start();

    expect(reloaded.effects).toEqual(askingLoad());
    expect(loads(reloaded)).toEqual([]);
    expect(reloaded.win.dataLayer).toBeUndefined();
  });

  it("when storage can neither keep the decline nor forget the Accept, stays on the page with GA disabled and hides the banner", () => {
    const accept = stored("accepted", new Date(NOW.getTime() - DAY_MS));
    const f = fixture({ stored: accept, hash: ANALYTICS_CHOICE_HASH, failWrite: true, failRemove: true });

    f.controller.start();

    const before = f.effects.length;
    const layerBefore = f.win.dataLayer?.length ?? 0;

    f.controller.decline();

    expect(f.effects.slice(before)).toEqual([
      { type: "disable" },
      ...cookieDeletions("iracedeck.com"),
      { type: "storeRefused", key: CONSENT_STORAGE_KEY },
      { type: "removeRefused", key: CONSENT_STORAGE_KEY },
      { type: "hide" },
    ]);
    expect(f.win[GA_DISABLE_FLAG]).toBe(true);
    expect(dataLayerCommands(f.win).slice(layerBefore)).toEqual([
      ["consent", "update", { analytics_storage: "denied" }],
    ]);
    // Why there is no reload: the Accept is still stored, and a reloaded page would load GA again.
    expect(f.storage.get(CONSENT_STORAGE_KEY)).toBe(accept);
  });

  it("with storage unreachable, withdraws an Accept made on the page and reloads, since nothing can read it back", () => {
    const f = fixture({
      getStorage: () => {
        throw new Error("SecurityError");
      },
    });

    f.controller.start();
    f.controller.accept();

    const before = f.effects.length;

    f.controller.decline();

    expect(f.effects.slice(before)).toEqual([
      { type: "disable" },
      ...cookieDeletions("iracedeck.com"),
      { type: "reload" },
    ]);
    expect(f.win[GA_DISABLE_FLAG]).toBe(true);
  });
});

describe("an expired choice", () => {
  it.each(["accepted", "declined"])("(%s) deletes both _ga cookies first, then shows the banner", (choice) => {
    const f = fixture({ stored: stored(choice, new Date(NOW.getTime() - CONSENT_LIFETIME_MS)) });

    f.controller.start();

    expect(f.effects).toEqual([...cookieDeletions("iracedeck.com"), { type: "show", focus: false }]);
    expect(f.win.dataLayer).toBeUndefined();
    expect(loads(f)).toEqual([]);
  });

  it("is still valid a moment before the lifetime ends", () => {
    expect(
      readConsent(
        () => ({
          getItem: () => stored("accepted", new Date(NOW.getTime() - CONSENT_LIFETIME_MS + 1)),
          setItem: () => {},
          removeItem: () => {},
        }),
        NOW,
      ),
    ).toEqual({
      kind: "valid",
      choice: "accepted",
    });
  });

  it("declined after expiry stores the new answer without a reload", () => {
    const f = fixture({ stored: stored("accepted", new Date(NOW.getTime() - CONSENT_LIFETIME_MS - DAY_MS)) });

    f.controller.start();
    f.controller.decline();

    expect(f.effects.some((effect) => effect.type === "reload")).toBe(false);
    expect(storedChoice(f)).toEqual({ choice: "declined", at: NOW.toISOString() });
  });
});

describe("cookie domain", () => {
  it.each([
    ["iracedeck.com", "iracedeck.com"],
    ["www.iracedeck.com", "iracedeck.com"],
    ["IRACEDECK.COM.", "iracedeck.com"],
    ["localhost", "none"],
    ["127.0.0.1", "none"],
    ["iracedeck.web.app", "none"],
    ["notiracedeck.com", "none"],
    ["iracedeck.com.evil.example", "none"],
  ])("is %s → %s", (host, domain) => {
    expect(cookieDomain(host)).toBe(domain);
  });

  it("sets and deletes with the same value on localhost, without a domain attribute", () => {
    const f = fixture({ hostname: "localhost", stored: stored("accepted", new Date(NOW.getTime() - DAY_MS)) });

    f.controller.start();
    f.controller.decline();

    expect(dataLayerCommands(f.win)[2]).toEqual([
      "config",
      GA_MEASUREMENT_ID,
      { cookie_expires: COOKIE_EXPIRES_SECONDS, cookie_domain: "none" },
    ]);
    expect(f.effects.filter((effect) => effect.type === "cookie")).toEqual(cookieDeletions("none"));
    expect(expiredCookie("_ga", "none")).not.toContain("domain");
  });

  it("deletes on the site with the domain attribute config set", () => {
    expect(expiredCookie("_ga", "iracedeck.com")).toBe(
      "_ga=; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0; path=/; domain=iracedeck.com",
    );
  });
});

describe("the Analytics choice fragment", () => {
  it("on load opens the banner with focus and clears the fragment", () => {
    const f = fixture({ stored: stored("declined", new Date(NOW.getTime() - DAY_MS)), hash: ANALYTICS_CHOICE_HASH });

    f.controller.start();

    expect(f.effects).toEqual([
      ...cookieDeletions("iracedeck.com"),
      { type: "show", focus: true },
      { type: "replaceUrl", url: "/docs/actions/?a=1" },
    ]);
  });

  it("on load for an accepted visitor still applies the choice before opening the banner", () => {
    const f = fixture({ stored: stored("accepted", new Date(NOW.getTime() - DAY_MS)), hash: ANALYTICS_CHOICE_HASH });

    f.controller.start();

    expect(f.effects.map((effect) => effect.type)).toEqual(["load", "show", "replaceUrl"]);
  });

  it("on a hash change opens the banner with focus and clears the fragment", () => {
    const f = fixture({ stored: stored("accepted", new Date(NOW.getTime() - DAY_MS)) });

    f.controller.start();
    f.location.hash = ANALYTICS_CHOICE_HASH;
    f.controller.onHashChange();

    expect(f.effects.slice(1)).toEqual([
      { type: "show", focus: true },
      { type: "replaceUrl", url: "/docs/actions/?a=1" },
    ]);
  });

  it("ignores any other fragment", () => {
    const f = fixture({ stored: stored("declined", new Date(NOW.getTime() - DAY_MS)), hash: "#analytics" });

    f.controller.start();
    f.location.hash = "#the-websites-google-analytics";
    f.controller.onHashChange();

    // Only the stored decline's cookie deletions: no banner and no URL change.
    expect(f.effects).toEqual(cookieDeletions("iracedeck.com"));
  });
});

describe("the banner view", () => {
  const MESSAGE = "iracedeck.com would like to count visits with Google Analytics.";

  function view() {
    const calls: string[] = [];
    const properties = new Map<string, string>();
    let onResize: (() => void) | null = null;
    const banner = { hidden: true, offsetHeight: 72 };
    const announcer: { textContent: string | null } = { textContent: null };
    const bannerView = createBannerView({
      banner,
      firstButton: { focus: () => calls.push("focus") },
      announcer,
      message: MESSAGE,
      root: {
        style: {
          setProperty: (name, value) => properties.set(name, value),
          removeProperty: (name) => properties.delete(name),
        },
      },
      observeSize(callback) {
        calls.push("observe");
        onResize = callback;

        return () => calls.push("disconnect");
      },
    });

    return { bannerView, banner, announcer, calls, properties, resize: () => onResize?.() };
  }

  it("reveals the banner and reserves its height without taking focus on first load", () => {
    const v = view();

    v.bannerView.show(false);

    expect(v.banner.hidden).toBe(false);
    expect(v.properties.get(BANNER_HEIGHT_PROPERTY)).toBe("72px");
    expect(v.calls).toEqual(["observe"]);
  });

  it("moves focus into the banner when opened from the link", () => {
    const v = view();

    v.bannerView.show(true);

    expect(v.calls).toEqual(["observe", "focus"]);
  });

  it("keeps the reserved height in step with the banner, and observes once", () => {
    const v = view();

    v.bannerView.show(false);
    v.banner.offsetHeight = 140;
    v.resize();
    v.bannerView.show(false);

    expect(v.properties.get(BANNER_HEIGHT_PROPERTY)).toBe("140px");
    expect(v.calls.filter((call) => call === "observe")).toHaveLength(1);
  });

  it("hides the banner and releases the reserved height", () => {
    const v = view();

    v.bannerView.show(false);
    v.bannerView.hide();

    expect(v.banner.hidden).toBe(true);
    expect(v.properties.has(BANNER_HEIGHT_PROPERTY)).toBe(false);
    expect(v.calls).toEqual(["observe", "disconnect"]);
  });

  it("writes the banner's sentence into the live region when it appears on first load", () => {
    const v = view();

    v.bannerView.show(false);

    expect(v.announcer.textContent).toBe(MESSAGE);
  });

  it("leaves the live region alone when opened from the link, where focus moving in announces it", () => {
    const v = view();

    v.bannerView.show(true);

    expect(v.announcer.textContent).toBeNull();

    v.announcer.textContent = "untouched";
    v.bannerView.show(true);

    expect(v.announcer.textContent).toBe("untouched");
  });

  it("clears the live region when hidden", () => {
    const v = view();

    v.bannerView.show(false);
    v.bannerView.hide();

    expect(v.announcer.textContent).toBe("");
  });
});

describe("a choice changed behind the page (another tab, or a back/forward cache restore)", () => {
  it("turns GA off on a page running it once the stored Accept is gone, in decision 8's order, without storing", () => {
    const f = fixture({ stored: stored("accepted") });

    f.controller.start();

    const before = f.effects.length;
    const layerBefore = f.win.dataLayer?.length ?? 0;

    f.storage.set(CONSENT_STORAGE_KEY, stored("declined"));
    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([
      { type: "disable" },
      ...cookieDeletions("iracedeck.com"),
      { type: "reload" },
    ]);
    expect(dataLayerCommands(f.win).slice(layerBefore)).toEqual([
      ["consent", "update", { analytics_storage: "denied" }],
    ]);
    expect(storedChoice(f)).toEqual({ choice: "declined", at: NOW.toISOString() });
  });

  it("also turns GA off when the stored answer was removed", () => {
    const f = fixture({ stored: stored("accepted") });

    f.controller.start();
    f.storage.delete(CONSENT_STORAGE_KEY);

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before).at(-1)).toEqual({ type: "reload" });
    expect(f.win[GA_DISABLE_FLAG]).toBe(true);
  });

  it("leaves a page running GA alone while the Accept still stands", () => {
    const f = fixture({ stored: stored("accepted") });

    f.controller.start();

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([]);
    expect(f.win[GA_DISABLE_FLAG]).toBeUndefined();
  });

  it("hides the banner and starts GA, once, when another tab accepted", () => {
    const f = fixture();

    f.controller.start();
    f.storage.set(CONSENT_STORAGE_KEY, stored("accepted"));

    const before = f.effects.length;

    f.controller.recheck();
    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([
      { type: "hide" },
      { type: "load", src: GTAG_SCRIPT_URL },
    ]);
  });

  it("hides the banner and clears the cookies when another tab declined", () => {
    const f = fixture();

    f.controller.start();
    f.storage.set(CONSENT_STORAGE_KEY, stored("declined"));

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([{ type: "hide" }, ...cookieDeletions("iracedeck.com")]);
    expect(loads(f)).toEqual([]);
  });

  it("does nothing on a page without GA while there is still no answer", () => {
    const f = fixture();

    f.controller.start();

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([]);
  });
});

describe("CodeRabbit CLI round 1", () => {
  it("keeps a page-only Accept through a back/forward cache restore while storage still cannot keep it", () => {
    const f = fixture({ failWrite: true });

    f.controller.start();
    f.controller.accept();

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([]);
    expect(f.win[GA_DISABLE_FLAG]).toBeUndefined();
  });

  it("still turns a page-only Accept off when another tab stored a decline", () => {
    const f = fixture({ failWrite: true });

    f.controller.start();
    f.controller.accept();
    f.storage.set(CONSENT_STORAGE_KEY, stored("declined"));

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before).at(-1)).toEqual({ type: "reload" });
    expect(f.win[GA_DISABLE_FLAG]).toBe(true);
  });

  it("switches GA back on, without loading it twice, when Accept follows a withdrawal storage could not keep", () => {
    const f = fixture({ stored: stored("accepted"), failWrite: true, failRemove: true });

    f.controller.start();
    f.controller.decline();

    expect(f.win[GA_DISABLE_FLAG]).toBe(true);

    const layerBefore = f.win.dataLayer?.length ?? 0;

    f.controller.accept();

    expect(f.win[GA_DISABLE_FLAG]).toBe(false);
    expect(dataLayerCommands(f.win).slice(layerBefore)).toEqual([
      ["consent", "update", { analytics_storage: "granted" }],
    ]);
    expect(loads(f)).toEqual([{ type: "load", src: GTAG_SCRIPT_URL }]);
  });

  it("checks hourly while GA runs, and stops a page left open past the choice's lifetime", () => {
    const f = fixture({ stored: stored("accepted") });

    f.controller.start();

    expect(f.intervals.map(({ ms }) => ms)).toEqual([RECHECK_INTERVAL_MS]);

    const before = f.effects.length;

    f.intervals[0].fn();
    expect(f.effects.slice(before)).toEqual([]);

    f.clock.now = new Date(NOW.getTime() + CONSENT_LIFETIME_MS);
    f.intervals[0].fn();

    expect(f.effects.slice(before)).toEqual([
      { type: "disable" },
      ...cookieDeletions("iracedeck.com"),
      { type: "reload" },
    ]);
  });

  it("asks for no hourly check on a page that does not run GA", () => {
    const f = fixture({ stored: stored("declined") });

    f.controller.start();

    expect(f.intervals).toEqual([]);
  });
});

describe("CodeRabbit CLI round 2", () => {
  it("asks again, without moving focus, when a page comes back after its stored Decline expired", () => {
    const f = fixture({ stored: stored("declined") });

    f.controller.start();
    f.clock.now = new Date(NOW.getTime() + CONSENT_LIFETIME_MS);

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([...cookieDeletions("iracedeck.com"), { type: "show", focus: false }]);
  });

  it("keeps a valid stored Decline quiet on a recheck", () => {
    const f = fixture({ stored: stored("declined") });

    f.controller.start();

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([{ type: "hide" }, ...cookieDeletions("iracedeck.com")]);
  });

  it("keeps this page's own Decline, which storage could not keep, quiet on a recheck", () => {
    const f = fixture({ getStorage: () => null });

    f.controller.start();
    f.controller.decline();

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([]);
  });

  it("stops a page-only Accept once it is as old as a stored choice may be", () => {
    const f = fixture({ failWrite: true });

    f.controller.start();
    f.controller.accept();

    f.clock.now = new Date(NOW.getTime() + CONSENT_LIFETIME_MS - 1);
    f.intervals[0].fn();
    expect(f.win[GA_DISABLE_FLAG]).toBeUndefined();

    f.clock.now = new Date(NOW.getTime() + CONSENT_LIFETIME_MS);

    const before = f.effects.length;

    f.intervals[0].fn();

    expect(f.effects.slice(before)).toEqual([
      { type: "disable" },
      ...cookieDeletions("iracedeck.com"),
      { type: "reload" },
    ]);
  });

  it("keeps a page-only Accept over the stored Decline storage would not replace", () => {
    const f = fixture({ stored: stored("declined"), failWrite: true });

    f.controller.start();
    f.controller.accept();

    const before = f.effects.length;

    f.intervals[0].fn();

    expect(f.effects.slice(before)).toEqual([]);
    expect(f.win[GA_DISABLE_FLAG]).toBeUndefined();
  });

  it("keeps a page-only Accept over an expired stored Accept storage would not replace", () => {
    const expired = JSON.stringify({
      choice: "accepted",
      at: new Date(NOW.getTime() - CONSENT_LIFETIME_MS).toISOString(),
    });
    const f = fixture({ stored: expired, failWrite: true });

    f.controller.start();
    f.controller.accept();

    const before = f.effects.length;

    f.intervals[0].fn();

    expect(f.effects.slice(before)).toEqual([]);
  });

  it("still follows a later Decline from another tab over a page-only Accept", () => {
    const f = fixture({ stored: stored("declined"), failWrite: true });

    f.controller.start();
    f.controller.accept();
    f.storage.set(
      CONSENT_STORAGE_KEY,
      JSON.stringify({ choice: "declined", at: new Date(NOW.getTime() + 1000).toISOString() }),
    );
    f.clock.now = new Date(NOW.getTime() + 2000);

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before).at(-1)).toEqual({ type: "reload" });
  });
});

describe("CodeRabbit CLI round 4", () => {
  it("drops this page's unkept answer once another tab replaced it, even if storage is emptied again", () => {
    const f = fixture({ failWrite: true });

    f.controller.start();
    f.controller.decline();
    f.storage.set(CONSENT_STORAGE_KEY, stored("declined"));
    f.controller.recheck();
    f.storage.delete(CONSENT_STORAGE_KEY);

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([...cookieDeletions("iracedeck.com"), { type: "show", focus: false }]);
  });

  it("asks again, with GA still off, when a withdrawal storage could not keep loses its stored Accept", () => {
    const f = fixture({ stored: stored("accepted"), failWrite: true, failRemove: true });

    f.controller.start();
    f.controller.decline();
    f.storage.delete(CONSENT_STORAGE_KEY);

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([{ type: "show", focus: false }]);
    expect(f.win[GA_DISABLE_FLAG]).toBe(true);
  });

  it("keeps a withdrawal storage could not keep quiet while storage still holds the Accept", () => {
    const f = fixture({ stored: stored("accepted"), failWrite: true, failRemove: true });

    f.controller.start();
    f.controller.decline();

    const before = f.effects.length;

    f.controller.recheck();

    expect(f.effects.slice(before)).toEqual([]);
  });
});
