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
} from "./analytics-consent.js";

const NOW = new Date("2026-12-20T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

/** Everything the gate does to the page, in the order it did it. */
type Effect =
  | { type: "cookie"; value: string }
  | { type: "store"; key: string; value: string }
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
}

interface FixtureOptions {
  stored?: string | null;
  hostname?: string;
  hash?: string;
  getStorage?: () => ConsentStorage | null;
  /** Calls the page made through the head stub before the module ran. */
  queued?: unknown[][];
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
      storage.set(key, value);
      effects.push({ type: "store", key, value });
    },
  };

  const controller = createAnalyticsConsent({
    win,
    getStorage: options.getStorage ?? (() => realStorage),
    setCookie: (value) => effects.push({ type: "cookie", value }),
    now: () => NOW,
    location,
    replaceUrl(url) {
      effects.push({ type: "replaceUrl", url });
      location.hash = "";
    },
    loadScript: (src) => effects.push({ type: "load", src }),
    reload: () => effects.push({ type: "reload" }),
    banner: {
      show: (focus) => effects.push({ type: "show", focus }),
      hide: () => effects.push({ type: "hide" }),
    },
  });

  return { win, effects, storage, location, controller };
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
  it("shows the banner without taking focus, and loads nothing", () => {
    const f = fixture({ queued: [["event", "changelog_view"]] });

    f.controller.start();

    expect(f.effects).toEqual([{ type: "show", focus: false }]);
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

    expect(f.effects).toEqual([{ type: "show", focus: false }]);
    expect(f.win.dataLayer).toBeUndefined();
  });

  it("treats storage that throws, on reading or on being reached, as no choice and loads nothing", () => {
    const throwingRead = fixture({
      getStorage: () => ({
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {},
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

      expect(f.effects).toEqual([{ type: "show", focus: false }]);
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
      }),
    });

    f.controller.start();
    f.controller.accept();

    expect(loads(f)).toHaveLength(1);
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
    expect(f.effects.map((effect) => effect.type)).toEqual(["show", "store", "hide", "load"]);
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
    expect(f.effects.map((effect) => effect.type)).toEqual(["show", "store", "hide"]);
    expect(f.win.dataLayer).toBeUndefined();
    expect(f.win[GTAG_QUEUE_NAME]).toHaveLength(1);
  });

  it("is not asked again on the next page", () => {
    const f = fixture({ stored: stored("declined", new Date(NOW.getTime() - DAY_MS)) });

    f.controller.start();

    expect(f.effects).toEqual([]);
    expect(f.win.dataLayer).toBeUndefined();
  });

  it("re-chosen after a stored decline only hides the banner and refreshes the date", () => {
    const f = fixture({ stored: stored("declined", new Date(NOW.getTime() - DAY_MS)), hash: ANALYTICS_CHOICE_HASH });

    f.controller.start();
    f.controller.decline();

    expect(f.effects.map((effect) => effect.type)).toEqual(["show", "replaceUrl", "store", "hide"]);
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

    layer.push = (...items: unknown[]) => {
      order.push(`push:${f.win[GA_DISABLE_FLAG] === true ? "disabled" : "enabled"}`);

      return push(...items);
    };

    const before = f.effects.length;

    f.controller.decline();

    expect(order).toEqual(["push:disabled"]);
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

    expect(f.effects).toEqual([]);
  });
});

describe("the banner view", () => {
  function view() {
    const calls: string[] = [];
    const properties = new Map<string, string>();
    let onResize: (() => void) | null = null;
    const banner = { hidden: true, offsetHeight: 72 };
    const bannerView = createBannerView({
      banner,
      firstButton: { focus: () => calls.push("focus") },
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

    return { bannerView, banner, calls, properties, resize: () => onResize?.() };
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
});
