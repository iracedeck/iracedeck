/**
 * Per-device car-selection intent (issue #790).
 *
 * The Car Selector grid (the Race Admin `select-car` mode) is a generic
 * "pick a car" surface: what a press MEANS is decided by the key that took the
 * user there. An entry key (e.g. Camera Controls' focus-select-car mode) sets
 * an intent for its device before switching to the selector profile; the
 * select-car keys read it at press time (and at render time, for the
 * focused-car highlight). No intent = the legacy race-admin behavior.
 *
 * Deliberately IN-MEMORY, not a `_`-prefixed global setting: every action runs
 * in the same plugin process, a restart can never resurrect a stale intent,
 * and nothing transient lands in persisted settings. Keyed by deviceId so
 * multi-deck setups stay independent; hosts that report no device id group
 * under "" (the same normalization as the selector's context tracking).
 *
 * An intent is armed PENDING and becomes CONFIRMED when a select-car key
 * appears on the device (Race Admin's `willAppear`) — the evidence that the
 * profile switch reached the grid. A pending intent that no such key confirms
 * within `SELECT_INTENT_CONFIRM_MS` is dropped, because the host may ignore a
 * sent switch without telling the plugin (#1840). A confirmed intent never
 * expires.
 *
 * Either state is cleared by every Switch Profile press on the device (leaving
 * the grid, or entering it via plain navigation), and by host-profile-marker
 * reports of a non-selector profile becoming visible.
 */
import type { ILogger } from "@iracedeck/logger";

/** What selecting a car should do. Extensible record — future consumers add actions. */
export interface SelectIntent {
  action: "focus-camera";
}

/**
 * How long a pending intent waits for a select-car key to appear on its device
 * before it is dropped (#1840). Longer than the slowest switch that succeeds,
 * which can include the user reading the app's install prompt.
 *
 * @internal Exported for tests.
 */
export const SELECT_INTENT_CONFIRM_MS = 30_000;

declare const handleBrand: unique symbol;

/**
 * One arming of a device's intent, as `setSelectIntent` returns it. Opaque:
 * callers keep it to hand back to `dropPendingSelectIntent`, and never read it.
 */
export interface SelectIntentHandle {
  readonly [handleBrand]: true;
}

/** A stored arming. With a timer it is pending; without, confirmed. */
interface IntentEntry {
  readonly intent: SelectIntent;
  timer?: ReturnType<typeof setTimeout>;
}

const intents = new Map<string, IntentEntry>();
const listeners = new Set<() => void>();

/** Calls `listener` whenever a device gets or loses an intent. Returns what ends it. */
export function onSelectIntentChange(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function store(key: string, entry: IntentEntry): void {
  intents.set(key, entry);
  listeners.forEach((listener) => listener());
}

function drop(key: string): void {
  intents.delete(key);
  listeners.forEach((listener) => listener());
}

function normalize(deviceId: string | undefined): string {
  return deviceId ?? "";
}

function cancelTimer(entry: IntentEntry): void {
  if (entry.timer !== undefined) {
    clearTimeout(entry.timer);
    entry.timer = undefined;
  }
}

/**
 * Arm the device's selection intent as pending, replacing any previous one and
 * cancelling its timer. Unless a select-car key confirms it within
 * `SELECT_INTENT_CONFIRM_MS`, it is dropped and the drop is logged.
 *
 * @returns The arming, as an opaque handle for `dropPendingSelectIntent`.
 */
export function setSelectIntent(
  deviceId: string | undefined,
  intent: SelectIntent,
  logger: ILogger,
): SelectIntentHandle {
  const key = normalize(deviceId);
  const previous = intents.get(key);

  if (previous) {
    cancelTimer(previous);
  }

  const entry: IntentEntry = { intent };

  entry.timer = setTimeout(() => {
    // Only this arming: a stale timer must never clear a later one.
    if (intents.get(key) !== entry) {
      return;
    }

    drop(key);
    logger.info("Focus intent dropped: no Car Selector key appeared");
    logger.debug(
      `No select-car key appeared on device ${key || "(unknown)"} within ${SELECT_INTENT_CONFIRM_MS} ms of the focus intent`,
    );
  }, SELECT_INTENT_CONFIRM_MS);
  store(key, entry);

  return entry as unknown as SelectIntentHandle;
}

/** The device's selection intent, pending or confirmed, or `undefined` when none is set. */
export function getSelectIntent(deviceId: string | undefined): SelectIntent | undefined {
  return intents.get(normalize(deviceId))?.intent;
}

/**
 * A select-car key appeared on the device: confirm its pending intent, which
 * then lasts until a clear. Nothing happens to a confirmed intent, and nothing
 * is created for a device without one.
 */
export function confirmSelectIntent(deviceId: string | undefined): void {
  const entry = intents.get(normalize(deviceId));

  if (entry) {
    cancelTimer(entry);
  }
}

/**
 * Undo a failed arming: drop the device's intent only while it is still the
 * arming `armed` and still pending. A later arming of the device, or this one
 * once the grid has confirmed it, is left alone (#1840).
 */
export function dropPendingSelectIntent(deviceId: string | undefined, armed: SelectIntentHandle): void {
  const key = normalize(deviceId);
  const entry = intents.get(key);

  if (!entry || entry !== (armed as unknown) || entry.timer === undefined) {
    return;
  }

  cancelTimer(entry);
  drop(key);
}

/** Drop the device's selection intent, pending or confirmed. No-op when none is set. */
export function clearSelectIntent(deviceId: string | undefined): void {
  const key = normalize(deviceId);
  const entry = intents.get(key);

  if (entry) {
    cancelTimer(entry);
    drop(key);
  }
}

/** @internal Reset for tests. */
export function _resetSelectIntents(): void {
  for (const entry of intents.values()) {
    cancelTimer(entry);
  }

  intents.clear();
}
