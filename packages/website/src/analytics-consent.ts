/**
 * The website's Google Analytics consent gate (#1884).
 *
 * iracedeck.com loads Google Analytics only after the visitor presses Accept on
 * the banner `Footer.astro` renders. This module is the one place that reads or
 * writes the stored choice, shows the banner, loads gtag.js or withdraws, and
 * the only file in the site that names a Google Analytics host
 * (`scripts/website-analytics-gate.test.mjs` holds that). Design record:
 * `docs/superpowers/specs/2026-11-30-issue-1884-website-analytics-consent.md`.
 *
 * Until a choice, the head carries only `GTAG_STUB_SCRIPT` (installed from
 * `astro.config.mjs`): a `window.gtag` that keeps each call's `arguments`
 * object in a private queue in page memory. Events a page fires before the
 * choice (`changelog_view`, `file_download`) wait there, and leave the browser
 * only if the visitor accepts on that page.
 *
 * The decisions are pure functions over an injected `ConsentEnvironment`, so
 * the unit tests drive them with fakes; `mountAnalyticsConsent` at the bottom
 * is the thin wiring to the real page that `Footer.astro`'s script calls.
 */

/** The site's GA4 property. */
export const GA_MEASUREMENT_ID = "G-HKB3F7KB00";

/** The GA library. The only spelling of a Google Analytics host in the site. */
export const GTAG_SCRIPT_URL = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;

/** The cookies GA4 sets for this property, deleted on withdrawal and when a choice expires. */
export const GA_COOKIE_NAMES: readonly string[] = ["_ga", `_ga_${GA_MEASUREMENT_ID.slice(2)}`];

/** The window flag gtag.js reads to stop sending anything for the property, set first on withdrawal. */
export const GA_DISABLE_FLAG = `ga-disable-${GA_MEASUREMENT_ID}`;

/** Where the visitor's own answer is kept, in `localStorage`. */
export const CONSENT_STORAGE_KEY = "iracedeck.analyticsConsent";

/**
 * How long a choice, and the `_ga` cookies it allows, last: 13 months, Niklas's
 * call (the spec, decision 6). 393 days is the shortest span 13 calendar months
 * can cover (365 days plus a 28-day February), so the whole-day value never
 * runs past 13 months from any start date. One constant feeds both the stored
 * choice's expiry and gtag's `cookie_expires`, so the two cannot drift apart.
 */
export const CONSENT_LIFETIME_DAYS = 393;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** `CONSENT_LIFETIME_DAYS` in milliseconds, the stored choice's maximum age. */
export const CONSENT_LIFETIME_MS = CONSENT_LIFETIME_DAYS * MS_PER_DAY;

/** `CONSENT_LIFETIME_DAYS` in seconds, the unit gtag's `cookie_expires` takes. */
export const COOKIE_EXPIRES_SECONDS = CONSENT_LIFETIME_DAYS * 24 * 60 * 60;

/**
 * How often a page running GA reads the stored choice again, so a page left
 * open past the choice's lifetime stops within the hour instead of running
 * until the next navigation.
 */
export const RECHECK_INTERVAL_MS = 60 * 60 * 1000;

/** The fragment the Analytics choice links point at; it opens the banner. It matches no heading slug. */
export const ANALYTICS_CHOICE_HASH = "#analytics-choice";

/**
 * The window property the head stub queues `gtag` calls into. Deliberately not
 * `dataLayer`: gtag.js drains `dataLayer` the moment it loads, and the consent
 * defaults must be in it before anything a page queued.
 */
export const GTAG_QUEUE_NAME = "__iracedeckGtagQueue";

/**
 * The inline head script `astro.config.mjs` installs on every page. It only
 * defines `window.gtag`; it reads no storage, loads nothing and names no Google
 * host. It must stay a plain string: a head entry cannot import from `src/`.
 */
export const GTAG_STUB_SCRIPT = `window.gtag=function(){(window.${GTAG_QUEUE_NAME}=window.${GTAG_QUEUE_NAME}||[]).push(arguments)};`;

export type ConsentChoice = "accepted" | "declined";

/** What the module keeps under `CONSENT_STORAGE_KEY`. */
export interface StoredConsent {
  choice: ConsentChoice;
  /** When the visitor answered, as an ISO date. */
  at: string;
}

/** The stored choice as the module reads it. */
export type ConsentState =
  { kind: "none" } | { kind: "expired"; choice: ConsentChoice } | { kind: "valid"; choice: ConsentChoice };

type GtagFunction = (...args: unknown[]) => void;

/** The parts of `window` the gate reads and writes. */
export interface AnalyticsWindow {
  gtag?: GtagFunction;
  dataLayer?: unknown[];
  [GTAG_QUEUE_NAME]?: IArguments[];
  [key: string]: unknown;
}

/** The three `localStorage` calls the module makes. */
export interface ConsentStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The banner as the decisions see it. */
export interface BannerView {
  /** Reveals the banner; `focus` moves keyboard focus into it, which only an explicit request to change the choice does. */
  show(focus: boolean): void;
  hide(): void;
}

export interface ConsentEnvironment {
  win: AnalyticsWindow;
  /** Returns `localStorage`. May throw (blocked storage), which counts as no choice. */
  getStorage(): ConsentStorage | null;
  /** Writes one `document.cookie` string. */
  setCookie(cookie: string): void;
  now(): Date;
  location: { hostname: string; pathname: string; search: string; hash: string };
  /** `history.replaceState(null, "", url)`. */
  replaceUrl(url: string): void;
  /** Appends an async script element with this `src`. */
  loadScript(src: string): void;
  reload(): void;
  /** `setInterval(fn, ms)`: how a page running GA keeps checking that its Accept still stands. */
  every(ms: number, fn: () => void): void;
  banner: BannerView;
}

/**
 * The `cookie_domain` for `hostname`: `iracedeck.com` on the site and its
 * subdomains, `"none"` (a host-only cookie) anywhere else, so a local preview
 * still sets cookies. Setting and deleting both use this, so the domain
 * attribute always matches.
 */
export function cookieDomain(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, "");

  return host === "iracedeck.com" || host.endsWith(".iracedeck.com") ? "iracedeck.com" : "none";
}

/** The `document.cookie` string that deletes `name`, with the same domain attribute GA set it with. */
export function expiredCookie(name: string, domain: string): string {
  const domainPart = domain === "none" ? "" : `; domain=${domain}`;

  return `${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; max-age=0; path=/${domainPart}`;
}

function isStoredConsent(value: unknown): value is StoredConsent {
  if (typeof value !== "object" || value === null) return false;

  const { choice, at } = value as Record<string, unknown>;

  return (choice === "accepted" || choice === "declined") && typeof at === "string";
}

/**
 * Reads the stored choice. Missing, unreadable, unparsable, wrong-shaped,
 * undated or future-dated values, and storage that throws, are all no choice;
 * a choice older than `CONSENT_LIFETIME_MS` is expired.
 */
export function readConsent(getStorage: () => ConsentStorage | null, now: Date): ConsentState {
  let raw: string | null;

  try {
    raw = getStorage()?.getItem(CONSENT_STORAGE_KEY) ?? null;
  } catch {
    return { kind: "none" };
  }

  if (raw === null) return { kind: "none" };

  let parsed: unknown;

  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: "none" };
  }

  if (!isStoredConsent(parsed)) return { kind: "none" };

  const at = Date.parse(parsed.at);

  if (Number.isNaN(at)) return { kind: "none" };

  const age = now.getTime() - at;

  if (age < 0) return { kind: "none" };

  return age >= CONSENT_LIFETIME_MS
    ? { kind: "expired", choice: parsed.choice }
    : { kind: "valid", choice: parsed.choice };
}

/** Stores `choice`; false when storage is missing or refuses the write. */
function writeConsent(getStorage: () => ConsentStorage | null, choice: ConsentChoice, now: Date): boolean {
  const value: StoredConsent = { choice, at: now.toISOString() };

  try {
    const storage = getStorage();

    if (!storage) return false;

    storage.setItem(CONSENT_STORAGE_KEY, JSON.stringify(value));

    return true;
  } catch {
    // Blocked or full storage: the choice holds for this page only, and the banner asks again next time.
    return false;
  }
}

/**
 * Stores a decline. When the write fails (a full `localStorage` refuses it
 * while still reading), an earlier Accept would otherwise stay stored and
 * reload Google Analytics on the next page, so the old answer is removed
 * instead: no choice asks again and loads nothing. False only when storage is
 * reachable and refuses both the write and the removal.
 */
function writeDecline(getStorage: () => ConsentStorage | null, now: Date): boolean {
  if (writeConsent(getStorage, "declined", now)) return true;

  let storage: ConsentStorage | null;

  try {
    storage = getStorage();
  } catch {
    // Storage that cannot be reached cannot be read either, so nothing brings an Accept back.
    return true;
  }

  if (!storage) return true;

  try {
    storage.removeItem(CONSENT_STORAGE_KEY);

    return true;
  } catch {
    return false;
  }
}

export interface AnalyticsConsentController {
  /** Applies the stored choice on page load, and opens the banner when the page loaded with `ANALYTICS_CHOICE_HASH`. */
  start(): void;
  accept(): void;
  decline(): void;
  /** Opens the banner when the hash changed to `ANALYTICS_CHOICE_HASH`. */
  onHashChange(): void;
  /**
   * Reads the stored choice again after it may have changed behind this page:
   * another tab answered, or the page came back from the back/forward cache
   * after a Decline elsewhere. A page running GA without a valid Accept any
   * more turns it off, deletes the cookies and reloads; a page not running it
   * whose answer is gone or expired asks again.
   */
  recheck(): void;
}

export function createAnalyticsConsent(env: ConsentEnvironment): AnalyticsConsentController {
  const { win } = env;
  /** gtag.js and its setup have run on this page (once at most). */
  let enabled = false;
  /** A withdrawal could not be stored, so GA was switched off in place, with no reload. */
  let disabledInPlace = false;
  /**
   * The last answer given on this page, when storage could not keep it: it
   * holds for this page alone, for the same lifetime as a stored one, and only
   * while storage still holds what it held then (`basis`), so a later answer
   * from another tab replaces it.
   */
  let pageAnswer: { choice: ConsentChoice; at: number; basis: string | null | undefined } | null = null;

  /** Whether the banner is showing, so a recheck that finds no answer does not open it twice. */
  let bannerOpen = false;

  function showBanner(focus: boolean): void {
    bannerOpen = true;
    env.banner.show(focus);
  }

  function hideBanner(): void {
    bannerOpen = false;
    env.banner.hide();
  }

  /** The stored value as it is, or `undefined` when storage cannot be read. */
  function readRaw(): string | null | undefined {
    try {
      return env.getStorage()?.getItem(CONSENT_STORAGE_KEY) ?? null;
    } catch {
      return undefined;
    }
  }

  /** Called after a write: keeps `choice` for this page when storage did not keep it. */
  function rememberIfNotKept(choice: ConsentChoice): void {
    const state = readConsent(env.getStorage, env.now());

    pageAnswer =
      state.kind === "valid" && state.choice === choice ? null : { choice, at: env.now().getTime(), basis: readRaw() };
  }

  /** This page's own answer, while it still holds. */
  function heldPageAnswer(): ConsentChoice | null {
    if (pageAnswer === null) return null;

    if (readRaw() !== pageAnswer.basis) {
      // A later answer replaced it for good, even if storage later returns to what it held.
      pageAnswer = null;

      return null;
    }

    if (env.now().getTime() - pageAnswer.at >= CONSENT_LIFETIME_MS) return null;

    return pageAnswer.choice;
  }

  function deleteGaCookies(): void {
    const domain = cookieDomain(env.location.hostname);

    for (const name of GA_COOKIE_NAMES) env.setCookie(expiredCookie(name, domain));
  }

  /**
   * The spec's decision 3, in order: the real `gtag`, the consent defaults,
   * `js`, `config`, the page's queued calls, then the library, once a page.
   * Every entry goes in as an `arguments` object, the only `dataLayer` command
   * shape gtag.js reads.
   */
  function enableAnalytics(): void {
    if (enabled) return;

    enabled = true;

    const dataLayer = (win.dataLayer = win.dataLayer ?? []);

    // A plain function, never an arrow or a rest parameter: gtag.js reads a
    // dataLayer command only as an `arguments` object.
    function gtag(): void {
      dataLayer.push(arguments);
    }

    const send = gtag as GtagFunction;

    win.gtag = send;
    send("consent", "default", {
      ad_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
      analytics_storage: "granted",
    });
    send("js", env.now());
    send("config", GA_MEASUREMENT_ID, {
      cookie_expires: COOKIE_EXPIRES_SECONDS,
      cookie_domain: cookieDomain(env.location.hostname),
    });

    const queue = win[GTAG_QUEUE_NAME];

    if (queue) {
      for (const args of queue) dataLayer.push(args);

      queue.length = 0;
    }

    env.loadScript(GTAG_SCRIPT_URL);
    env.every(RECHECK_INTERVAL_MS, () => controller.recheck());
  }

  /**
   * The spec's decision 8, in order; the reload means gtag.js never loads
   * again. When storage could neither keep the decline nor forget the Accept,
   * a reload would read the Accept and load GA again, so the page stays as it
   * is, with GA disabled for it.
   */
  function withdraw(): void {
    win[GA_DISABLE_FLAG] = true;
    win.gtag?.("consent", "update", { analytics_storage: "denied" });
    deleteGaCookies();

    if (writeDecline(env.getStorage, env.now())) {
      env.reload();
    } else {
      disabledInPlace = true;
      rememberIfNotKept("declined");
      hideBanner();
    }
  }

  function openFromLink(): void {
    if (env.location.hash !== ANALYTICS_CHOICE_HASH) return;

    showBanner(true);
    env.replaceUrl(env.location.pathname + env.location.search);
  }

  const controller: AnalyticsConsentController = {
    start() {
      const state = readConsent(env.getStorage, env.now());

      if (state.kind === "valid" && state.choice === "accepted") {
        enableAnalytics();
      } else {
        // No valid Accept, so no `_ga` cookie may stay: GA renews its cookies on
        // every hit, so they can outlive an expired choice; an Accept in another
        // tab can leave them behind a Decline made here; and visits before #1884
        // set them for two years without asking.
        deleteGaCookies();

        if (state.kind !== "valid") showBanner(false);
      }

      openFromLink();
    },

    accept() {
      writeConsent(env.getStorage, "accepted", env.now());
      rememberIfNotKept("accepted");
      hideBanner();

      if (disabledInPlace) {
        // GA is loaded but was switched off in place: switch it back on rather than load it twice.
        disabledInPlace = false;
        win[GA_DISABLE_FLAG] = false;
        win.gtag?.("consent", "update", { analytics_storage: "granted" });

        return;
      }

      enableAnalytics();
    },

    decline() {
      if (enabled) {
        withdraw();

        return;
      }

      deleteGaCookies();
      writeDecline(env.getStorage, env.now());
      rememberIfNotKept("declined");
      hideBanner();
    },

    onHashChange() {
      openFromLink();
    },

    recheck() {
      const state = readConsent(env.getStorage, env.now());
      const held = heldPageAnswer();
      const accepted = held !== null ? held === "accepted" : state.kind === "valid" && state.choice === "accepted";

      if (enabled) {
        // Already off, or still allowed: an Accept stored, or one this page made that storage could not keep.
        if (disabledInPlace) {
          // GA stays off; if the answer this page could not store is gone too, ask again.
          if (held === null && state.kind !== "valid" && !bannerOpen) showBanner(false);

          return;
        }

        if (accepted) return;

        // Decision 8's order, without storing: the answer is already the one in storage.
        win[GA_DISABLE_FLAG] = true;
        win.gtag?.("consent", "update", { analytics_storage: "denied" });
        deleteGaCookies();
        env.reload();

        return;
      }

      // This page's own Decline still holds.
      if (held !== null) return;

      if (state.kind !== "valid") {
        // No answer, or one that expired while the page was away: ask again, without moving focus.
        if (!bannerOpen) {
          deleteGaCookies();
          showBanner(false);
        }

        return;
      }

      hideBanner();

      if (accepted) {
        enableAnalytics();
      } else {
        deleteGaCookies();
      }
    },
  };

  return controller;
}

/** The banner's elements and the page hooks the view needs, injectable for tests. */
export interface BannerElements {
  /** `hidden` is typed as the DOM types it (`boolean | "until-found"`); the view only ever writes a boolean. */
  banner: { hidden: boolean | string; readonly offsetHeight: number };
  firstButton: { focus(): void };
  /**
   * A polite live region outside the banner. Revealing the banner announces
   * nothing by itself, so on first load its sentence is written here for a
   * screen reader to read out; opened from the link, focus moving into the
   * banner announces it instead.
   */
  announcer: { textContent: string | null };
  /** The banner's sentence, as the announcer reads it. */
  message: string;
  /** Where the reserved height is published, as `--analytics-banner-height`. */
  root: { style: { setProperty(name: string, value: string): void; removeProperty(name: string): void } };
  /** Calls `onResize` whenever the banner's size changes; returns the disconnect. */
  observeSize(onResize: () => void): () => void;
}

/** The CSS custom property `custom.css` reserves at the bottom of the page while the banner shows. */
export const BANNER_HEIGHT_PROPERTY = "--analytics-banner-height";

/**
 * The banner view over real or fake elements. While shown, the banner's height
 * is kept in `BANNER_HEIGHT_PROPERTY` so the page reserves room for it and the
 * fixed banner never covers the end of the content.
 */
export function createBannerView(elements: BannerElements): BannerView {
  let disconnect: (() => void) | null = null;

  const publishHeight = () => {
    elements.root.style.setProperty(BANNER_HEIGHT_PROPERTY, `${elements.banner.offsetHeight}px`);
  };

  return {
    show(focus) {
      elements.banner.hidden = false;
      publishHeight();
      disconnect ??= elements.observeSize(publishHeight);

      if (focus) {
        elements.firstButton.focus();
      } else {
        elements.announcer.textContent = elements.message;
      }
    },

    hide() {
      elements.banner.hidden = true;
      elements.announcer.textContent = "";
      disconnect?.();
      disconnect = null;
      elements.root.style.removeProperty(BANNER_HEIGHT_PROPERTY);
    },
  };
}

/**
 * Wires the gate to the real page: the banner `Footer.astro` renders, the
 * browser's storage, cookies, history and location. Does nothing on a page
 * without the banner.
 */
export function mountAnalyticsConsent(doc: Document, win: Window): void {
  const banner = doc.querySelector<HTMLElement>("[data-analytics-banner]");
  const acceptButton = banner?.querySelector<HTMLButtonElement>("[data-analytics-accept]");
  const declineButton = banner?.querySelector<HTMLButtonElement>("[data-analytics-decline]");
  const message = banner?.querySelector<HTMLElement>("[data-analytics-message]");
  const announcer = doc.querySelector<HTMLElement>("[data-analytics-announcer]");

  if (!banner || !acceptButton || !declineButton || !message || !announcer) return;

  // The footer renders the banner inside Starlight's `.main-pane`, which is
  // `isolation: isolate`: there its z-index counts only within that pane, and
  // the right-hand table of contents' container paints over its buttons. As a
  // child of `<body>` it stacks above every pane at every width (#1884).
  if (banner.parentElement !== doc.body) doc.body.append(banner);

  const view = createBannerView({
    banner,
    firstButton: acceptButton,
    announcer,
    message: (message.textContent ?? "").replace(/\s+/g, " ").trim(),
    root: doc.documentElement,
    observeSize(onResize) {
      if (typeof ResizeObserver === "undefined") return () => {};

      const observer = new ResizeObserver(onResize);

      observer.observe(banner);

      return () => observer.disconnect();
    },
  });

  const controller = createAnalyticsConsent({
    win: win as unknown as AnalyticsWindow,
    getStorage: () => win.localStorage,
    setCookie(cookie) {
      doc.cookie = cookie;
    },
    now: () => new Date(),
    location: win.location,
    replaceUrl(url) {
      win.history.replaceState(null, "", url);
    },
    loadScript(src) {
      const element = doc.createElement("script");

      element.async = true;
      element.src = src;
      doc.head.appendChild(element);
    },
    reload() {
      win.location.reload();
    },
    every(ms, fn) {
      win.setInterval(fn, ms);
    },
    banner: view,
  });

  acceptButton.addEventListener("click", () => controller.accept());
  declineButton.addEventListener("click", () => controller.decline());
  win.addEventListener("hashchange", () => controller.onHashChange());
  // Another tab changed the answer (`key` is null when storage was cleared).
  win.addEventListener("storage", (event) => {
    if (event.key === CONSENT_STORAGE_KEY || event.key === null) controller.recheck();
  });
  // A page restored from the back/forward cache never runs `start()` again.
  win.addEventListener("pageshow", (event) => {
    if (event.persisted) controller.recheck();
  });
  controller.start();
}
