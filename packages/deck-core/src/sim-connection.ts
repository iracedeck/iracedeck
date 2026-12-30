/**
 * The deck layer's whole view of a simulator (#1351): whether it is connected,
 * a per-tick signal, the flags the overlay draws and the template variables it
 * answers.
 * Everything sim-specific (telemetry, session info, commands) lives in the
 * sim's own deck package — `@iracedeck/deck-iracing` for iRacing — which
 * initialises this singleton. Spec:
 * docs/superpowers/specs/2026-10-07-issue-1351-deck-core-split-and-sim-seam.md
 *
 * It also derives one debounced sim-presence signal from the connection's
 * ticks (#1599): {@link isSimAbsent} / {@link onSimPresenceChange}, which the
 * disconnected key look reads. It is seeded from `isConnected()` when it
 * subscribes and then follows the connection-change calls, so a connection
 * need not call a new subscriber back for it. Spec:
 * docs/superpowers/specs/2026-11-02-issue-1599-disconnected-key-look.md
 *
 * And one signal for whatever shows a resolved template (#1736),
 * {@link subscribeTemplateRefresh}: the sim's ticks and the changes of the
 * template namespaces the deck layer owns, which do not need a sim. Spec:
 * docs/superpowers/specs/2026-11-21-issue-1736-sim-neutral-template-engine.md
 */
import { createErrorBoundary, type ErrorBoundary, type ILogger, silentLogger } from "@iracedeck/logger";
import type { TemplateContext } from "@iracedeck/template-engine";

import {
  claimSimTemplateNamespaces,
  type DeckTemplateNamespace,
  deckTemplateNamespaces,
  onTemplateNamespacesChange,
  releaseSimTemplateNamespaces,
  simTemplateNamespaces,
} from "./template-namespace-registry.js";

/** One active flag as the key overlay draws it. */
export interface OverlayFlag {
  label: string;
  color: string;
  textColor: string;
  /** Whether the overlay pulses continuously (black, meatball). */
  pulse: boolean;
}

export interface SimConnection {
  isConnected(): boolean;
  /**
   * Called once per sim tick, and on connection changes, with the current
   * connection state. A connection may also call `onTick` as it registers it,
   * but nothing in the deck layer relies on that: the presence signal
   * ({@link isSimAbsent}) seeds itself from `isConnected()` when it
   * subscribes, so it needs only `isConnected()` and a call on every
   * connection change — not a callback at registration, nor ticks while the
   * sim is closed.
   *
   * The contract every `deck-<sim>` connection must honour (#1558): a throw
   * from `onTick` never reaches the caller — not from `subscribe`, nor from
   * any other method whose call runs subscribers — and never stops another
   * subscriber from being called. The connection isolates it, reports it, and
   * keeps the failing subscriber subscribed. iRacing's connection gets this
   * from its SDK controller's error boundary.
   */
  subscribe(id: string, onTick: (isConnected: boolean) => void): void;
  unsubscribe(id: string): void;
  /**
   * Active flags in priority order, as of the latest tick; empty when none are
   * out, the sim is disconnected, or no tick has been seen yet.
   */
  activeFlags(): readonly OverlayFlag[];
  /**
   * The first path segments this sim's template context answers (iRacing:
   * `self`, `track_ahead`, … `sessionInfo`). Fixed for the connection's life:
   * {@link initializeSimConnection} reads it once and refuses a name no template
   * can reach, one listed twice, or one the deck layer has registered.
   */
  readonly templateNamespaces: readonly string[];
  /**
   * The sim's template context as of its latest tick, or null when it has
   * nothing to answer (disconnected, no telemetry yet). It answers full paths.
   * It must be lazy, building nothing until a path is read (#1339), and cheap to
   * ask for several times a tick. The deck layer reads a throw as null.
   */
  templateContext(): TemplateContext | null;
}

let current: SimConnection | null = null;

/** The logger {@link initializeSimConnection} was given; silent before that. */
let connectionLogger: ILogger = silentLogger;

/** Subscriptions made before a sim connection exists, replayed onto it at initialisation (insertion order). */
const pendingSubscriptions = new Map<string, (isConnected: boolean) => void>();

/**
 * Served before a sim is initialised: never connected, no flags and no template
 * variables. A subscription made on it is queued, not lost:
 * {@link initializeSimConnection} replays every queued one onto the real
 * connection. Once a connection is set, every method delegates to it, so a
 * reference obtained before initialisation and kept keeps working.
 */
const PENDING_SIM_CONNECTION: SimConnection = Object.freeze({
  isConnected: () => current?.isConnected() ?? false,
  subscribe: (id: string, onTick: (isConnected: boolean) => void) => {
    if (current) {
      current.subscribe(id, onTick);
    } else {
      pendingSubscriptions.set(id, onTick);
    }
  },
  unsubscribe: (id: string) => {
    if (current) {
      current.unsubscribe(id);
    } else {
      pendingSubscriptions.delete(id);
    }
  },
  activeFlags: () => current?.activeFlags() ?? [],
  get templateNamespaces() {
    return current?.templateNamespaces ?? [];
  },
  templateContext: () => (current ? current.templateContext() : null),
});

/**
 * How long a disconnection must last before the sim counts as absent, when the
 * sim's deck package passes no delay of its own: 5 s. The delay is the sim's
 * to choose (iRacing passes its app monitor's exit confirm, also 5 s); this
 * default only keeps a connection that names none conservative — well above a
 * reconnect poll of a couple of seconds, so a short drop never reads as gone.
 */
export const DEFAULT_SIM_ABSENT_DELAY_MS = 5000;

/**
 * The longest delay a timer honours: Node runs a `setTimeout` above 2^31 - 1 ms
 * after 1 ms instead, which would make the sim read as absent at once.
 */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/** What {@link initializeSimConnection} takes beside the connection. */
export interface SimConnectionOptions {
  /**
   * How long, in milliseconds, the connection must stay disconnected before
   * {@link isSimAbsent} turns true. A number from 0 to 2147483647 (the longest delay a timer honours). Defaults to
   * {@link DEFAULT_SIM_ABSENT_DELAY_MS}.
   */
  absentDelayMs?: number;
  /**
   * Where the presence signal logs its changes, and where a throw from one of its
   * listeners, a template-refresh listener or a template namespace is reported.
   * Defaults to a silent logger.
   */
  logger?: ILogger;
}

/**
 * Installs the sim connection, then subscribes every subscription queued
 * before it existed onto it, in the order they were made.
 *
 * @throws Error on a second call; RangeError when `absentDelayMs` is negative, above 2147483647
 *   or not finite; Error on a template namespace it cannot answer (see
 *   {@link SimConnection.templateNamespaces}). All are checked before anything is installed
 */
export function initializeSimConnection(connection: SimConnection, options: SimConnectionOptions = {}): void {
  if (current) {
    throw new Error("Sim connection already initialized. initializeSimConnection() should only be called once.");
  }

  const { absentDelayMs = DEFAULT_SIM_ABSENT_DELAY_MS, logger = silentLogger } = options;

  if (!Number.isFinite(absentDelayMs) || absentDelayMs < 0 || absentDelayMs > MAX_TIMER_DELAY_MS) {
    throw new RangeError(
      `initializeSimConnection: absentDelayMs must be a number from 0 to ${MAX_TIMER_DELAY_MS}, got ${absentDelayMs}`,
    );
  }

  claimSimTemplateNamespaces(connection.templateNamespaces);

  presenceAbsentDelayMs = absentDelayMs;
  connectionLogger = logger;
  // Made again on its next use, with this logger: a namespace of the deck's own may have used it already.
  currentTemplateBoundary = null;
  current = connection;

  const queued = [...pendingSubscriptions];
  pendingSubscriptions.clear();

  // A connection may notify a subscriber as it registers it (iRacing's does),
  // and under the `subscribe` contract a throwing callback never surfaces
  // here. This aggregation is a defence against a connection that breaks the
  // contract: replay every queued subscription regardless, keep the one whose
  // `subscribe` threw (it is registered; only its first notification failed),
  // and rethrow the first failure afterwards so the broken contract is not
  // swallowed.
  const failures: unknown[] = [];

  for (const [id, onTick] of queued) {
    try {
      connection.subscribe(id, onTick);
    } catch (err) {
      failures.push(err);
    }
  }

  // The presence signal's subscription, when a listener queued it, is on the
  // connection now: seed it, whether or not that subscribe threw (it is
  // registered either way).
  if (queued.some(([id]) => id === PRESENCE_SUBSCRIPTION_ID)) seedPresence(connection);

  if (failures.length > 0) {
    throw new Error(
      `${failures.length} of ${queued.length} queued sim subscription(s) threw while being replayed; every one was still subscribed`,
      { cause: failures[0] },
    );
  }
}

export function getSimConnection(): SimConnection {
  return current ?? PENDING_SIM_CONNECTION;
}

export function isSimConnectionInitialized(): boolean {
  return current !== null;
}

// ---------------------------------------------------------------------------
// Sim presence (#1599)
// ---------------------------------------------------------------------------

/** The id of the presence signal's own subscription on the connection. */
const PRESENCE_SUBSCRIPTION_ID = "__sim_presence__";

/** Listener ids, for the error boundary's reports. */
const PRESENCE_LISTENER_PREFIX = "simPresence:";

let presenceAbsentDelayMs = DEFAULT_SIM_ABSENT_DELAY_MS;
let presenceBoundary: ErrorBoundary | null = null;
let presenceSubscribed = false;
let presenceAbsent = false;
let presenceTimer: ReturnType<typeof setTimeout> | null = null;
let presenceListenerCounter = 0;
const presenceListeners = new Map<string, (absent: boolean) => void>();

/**
 * Whether the sim has been disconnected for at least the sim's absent delay
 * (iRacing: 5 s). False at start, so a plugin started with the sim already
 * running never reads it as absent, and false again on the first connected
 * tick. Meaningful once something has called {@link onSimPresenceChange},
 * which is what starts the signal; until then it is always false.
 */
export function isSimAbsent(): boolean {
  return presenceAbsent;
}

/**
 * Calls `listener` with the new value of {@link isSimAbsent} whenever it
 * changes — never for a disconnection shorter than the absent delay, and never
 * twice with the same value. Returns the function that removes it.
 *
 * The first call subscribes the signal to the sim connection, queued like any
 * subscription when no connection is installed yet, and that subscription is
 * kept for the plugin's lifetime: the value survives every listener leaving
 * (a page switch with the sim closed) and is current for the next to arrive.
 *
 * A listener's throw is reported through an error boundary and stops neither
 * the other listeners nor the tick that caused the change.
 */
export function onSimPresenceChange(listener: (absent: boolean) => void): () => void {
  const id = `${PRESENCE_LISTENER_PREFIX}${++presenceListenerCounter}`;

  presenceListeners.set(id, listener);
  ensurePresenceSubscription();

  return () => {
    if (presenceListeners.delete(id)) presenceBoundary?.forget(id);
  };
}

function ensurePresenceSubscription(): void {
  if (presenceSubscribed) return;

  presenceSubscribed = true;

  try {
    getSimConnection().subscribe(PRESENCE_SUBSCRIPTION_ID, onPresenceTick);
  } catch (err) {
    // The `subscribe` contract forbids this. As in initializeSimConnection, a
    // subscribe that threw has still registered the subscription (only its
    // first notification failed), so it stays subscribed and is still seeded;
    // the throw is reported rather than escaping into the caller's appear.
    connectionLogger.warn(
      `Sim presence subscription threw while registering: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Before initialisation the subscription is only queued; the seed then
  // happens in initializeSimConnection, once it is replayed.
  if (current) seedPresence(current);
}

/**
 * Feeds the connection's current state to the signal as one tick, once its
 * subscription is on a real connection. `subscribe` only says a connection
 * *may* call a new subscriber back at once (iRacing's does), so without this a
 * plugin started with the sim already closed would never arm the absence timer
 * on a connection that waits for its next tick, which a closed sim never
 * sends. Idempotent with a connection that does call back: a second
 * disconnected tick finds the timer armed, and a connected one finds the
 * signal present. A throw from `isConnected()` is logged and leaves the signal
 * to the next tick rather than breaking the caller.
 */
function seedPresence(connection: SimConnection): void {
  let isConnected: boolean;

  try {
    isConnected = connection.isConnected();
  } catch (err) {
    connectionLogger.warn(
      `Sim presence not seeded: isConnected() threw: ${err instanceof Error ? err.message : String(err)}`,
    );

    return;
  }

  onPresenceTick(isConnected);
}

/**
 * One sim tick, or the seed from `isConnected()` when the signal subscribes. A
 * connected tick clears a pending absence and turns the signal present at
 * once; a disconnected tick arms one absence timer, unless one is armed
 * already or the signal is already absent. The seed is what arms the timer at
 * start when the sim is closed, so a connection need not call a new
 * subscriber back, nor tick while the sim is closed.
 */
function onPresenceTick(isConnected: boolean): void {
  if (isConnected) {
    clearPresenceTimer();

    if (presenceAbsent) setPresence(false);

    return;
  }

  if (presenceAbsent || presenceTimer !== null) return;

  presenceTimer = setTimeout(() => {
    presenceTimer = null;
    setPresence(true);
  }, presenceAbsentDelayMs);
}

function clearPresenceTimer(): void {
  if (presenceTimer === null) return;

  clearTimeout(presenceTimer);
  presenceTimer = null;
}

function setPresence(absent: boolean): void {
  if (presenceAbsent === absent) return;

  presenceAbsent = absent;
  connectionLogger.info(`Sim ${absent ? "absent" : "present"}`);

  // A snapshot, so a listener that adds or removes one does not change this dispatch.
  const snapshot = [...presenceListeners];

  getPresenceBoundary().callEach(snapshot, (listener) => listener(absent));
}

function getPresenceBoundary(): ErrorBoundary {
  presenceBoundary ??= createErrorBoundary({
    name: "sim-presence",
    logger: connectionLogger,
    isRegistered: (id) => presenceListeners.has(id),
  });

  return presenceBoundary;
}

// ---------------------------------------------------------------------------
// Template refresh (#1736)
// ---------------------------------------------------------------------------

/** The id of the refresh signal's one subscription on the connection. */
const REFRESH_SUBSCRIPTION_ID = "__template_refresh__";

/** Listener ids, for the error boundary's reports. */
const REFRESH_LISTENER_PREFIX = "templateRefresh:";

/** @internal Error-boundary ids of the namespaces, their lookups and their `onChange` alike. */
export const TEMPLATE_NAMESPACE_ID_PREFIX = "templateNamespace:";

const refreshListeners = new Map<string, () => void>();

/** What ends each deck namespace's `onChange`, by name; empty while nothing listens. */
const refreshRemovers = new Map<string, () => void>();
let stopFollowingNamespaces: (() => void) | null = null;

/** Whether a namespace the sim feeds has changed since the last refresh. */
let isFedChangeWaiting = false;

let currentTemplateBoundary: ErrorBoundary | null = null;

// What a namespace has thrown goes with it, so one registered again under the
// name has its first throw reported in full.
onTemplateNamespacesChange((name, namespace) => {
  if (!namespace) currentTemplateBoundary?.forget(TEMPLATE_NAMESPACE_ID_PREFIX + name);
});

/**
 * Calls `onRefresh` whenever a value a template can read may have changed: on
 * every sim tick and connection change, and when a namespace the deck layer
 * owns says so, comes or goes, sim or no sim. A change of a namespace the sim
 * feeds is told with the sim's tick when it comes in one, and right after it
 * otherwise, so one update is one call. Never at registration; the caller draws
 * what it shows itself. It may come every frame, so a listener schedules its work
 * through an `IconUpdateThrottle` and resolves nothing here (#1339).
 *
 * However many listen, the sim connection sees one subscription, made with the
 * first and dropped with the last, and queued before a connection exists. A
 * listener's throw is reported and stops neither the others nor the tick.
 */
export function subscribeTemplateRefresh(id: string, onRefresh: () => void): void {
  const isFirst = refreshListeners.size === 0;

  // Every time, so a namespace whose `onChange` failed is tried again.
  for (const [name, namespace] of deckTemplateNamespaces()) followNamespace(name, namespace);

  if (!isFirst) {
    // A new listener under a used id starts with a clean record.
    currentTemplateBoundary?.forget(REFRESH_LISTENER_PREFIX + id);
    refreshListeners.set(id, onRefresh);

    return;
  }

  stopFollowingNamespaces = onTemplateNamespacesChange((name, namespace) => {
    unfollowNamespace(name);

    if (namespace) followNamespace(name, namespace);

    // Its variables have just gained their values, or lost them.
    refreshTemplates();
  });

  try {
    getSimConnection().subscribe(REFRESH_SUBSCRIPTION_ID, refreshTemplates);
  } catch (err) {
    // As for the presence signal: the contract forbids it, and the subscription is registered either way.
    connectionLogger.warn(
      `Template refresh subscription threw while registering: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Added last: a connection may call a new subscriber back as it registers it.
  refreshListeners.set(id, onRefresh);
}

/** Ends {@link subscribeTemplateRefresh} for `id`. */
export function unsubscribeTemplateRefresh(id: string): void {
  if (!refreshListeners.delete(id)) return;

  currentTemplateBoundary?.forget(REFRESH_LISTENER_PREFIX + id);

  if (refreshListeners.size > 0) return;

  stopTemplateRefresh();
  getSimConnection().unsubscribe(REFRESH_SUBSCRIPTION_ID);
}

function stopTemplateRefresh(): void {
  stopFollowingNamespaces?.();
  stopFollowingNamespaces = null;

  for (const name of [...refreshRemovers.keys()]) unfollowNamespace(name);
}

function followNamespace(name: string, namespace: DeckTemplateNamespace): void {
  if (!namespace.onChange || refreshRemovers.has(name)) return;

  templateBoundary().call(TEMPLATE_NAMESPACE_ID_PREFIX + name, () => {
    // Called on the namespace, which may be a class instance.
    const remove = namespace.onChange?.(namespace.fedBySim ? refreshAfterTick : refreshTemplates);

    if (remove) refreshRemovers.set(name, remove);
  });
}

function unfollowNamespace(name: string): void {
  const remove = refreshRemovers.get(name);

  if (!remove) return;

  refreshRemovers.delete(name);
  templateBoundary().call(TEMPLATE_NAMESPACE_ID_PREFIX + name, remove);
}

/** For a change the sim fed: its own tick, if it is under way, reaches the listeners first and makes this one needless. */
function refreshAfterTick(): void {
  if (isFedChangeWaiting) return;

  isFedChangeWaiting = true;
  queueMicrotask(() => {
    if (isFedChangeWaiting) refreshTemplates();
  });
}

function refreshTemplates(): void {
  isFedChangeWaiting = false;

  // A snapshot, so a listener that adds one does not have it called in this
  // dispatch; one removed by an earlier listener is not called either.
  const snapshot = [...refreshListeners].map(([id, onRefresh]) => [REFRESH_LISTENER_PREFIX + id, onRefresh] as const);

  templateBoundary().callEach(snapshot, (onRefresh, id) => {
    if (refreshListeners.get(id.slice(REFRESH_LISTENER_PREFIX.length)) === onRefresh) onRefresh();
  });
}

/** Whether a boundary id's listener or namespace is still there; the sim's context as a whole always is. */
function isTemplateIdRegistered(id: string): boolean {
  if (id.startsWith(REFRESH_LISTENER_PREFIX)) return refreshListeners.has(id.slice(REFRESH_LISTENER_PREFIX.length));

  if (id.startsWith(TEMPLATE_NAMESPACE_ID_PREFIX)) {
    const name = id.slice(TEMPLATE_NAMESPACE_ID_PREFIX.length);

    return deckTemplateNamespaces().has(name) || simTemplateNamespaces().has(name);
  }

  return true;
}

/**
 * @internal The boundary around the deck layer's template work: each refresh
 * listener, and each namespace `template-context.ts` reads.
 */
export function templateBoundary(): ErrorBoundary {
  currentTemplateBoundary ??= createErrorBoundary({
    name: "templates",
    logger: connectionLogger,
    isRegistered: isTemplateIdRegistered,
  });

  return currentTemplateBoundary;
}

/**
 * @internal For tests: forgets the connection and the template namespaces it
 * claimed, every queued subscription, the presence signal (its timer, listeners,
 * subscription, delay and value) and the template refresh (its listeners and
 * what it follows). A namespace the deck layer registered stays.
 */
export function _resetSimConnection(): void {
  current = null;
  pendingSubscriptions.clear();
  clearPresenceTimer();
  presenceListeners.clear();
  presenceSubscribed = false;
  presenceAbsent = false;
  presenceAbsentDelayMs = DEFAULT_SIM_ABSENT_DELAY_MS;
  connectionLogger = silentLogger;
  presenceBoundary = null;
  refreshListeners.clear();
  isFedChangeWaiting = false;
  stopTemplateRefresh();
  currentTemplateBoundary = null;
  releaseSimTemplateNamespaces();
}
