/**
 * Imperative radar engine — the one pit-crew concern the scenario DSL
 * cannot yet express (state-driven tick loop whose interval switches at
 * runtime based on proximity state — see design doc §15).
 *
 * Owns its own subscription to `radar.changed` on the event bus, reads
 * telemetry for pit-road suppression (through its injected {@link RadarDeps},
 * #1378 — never the translator module), and plays looping directional beeps
 * on `AudioChannel.Radar`. Notifies listeners on visual-state transitions
 * so the pit-crew action can re-render its key icon without holding any
 * radar state itself.
 *
 * A paused sim (issue #1759, `sim.pauseChanged`) stops the tick loop and the
 * channel and aborts a running test preview, whether or not the radar is
 * enabled, and keeps `visualState`, so the state the resume restarts from is
 * the one the frozen sim showed. Nothing live plays while paused; the Test button still does. The
 * resume restarts the loop for a state that is not clear and still passes the
 * live checks, as a fresh `radar.changed` would, in a microtask rather than
 * inside the publish: a sim that disconnects while paused is told "running"
 * before its connection is lost, and a driver who leaves the car while paused
 * is told "running" before the translator hears that read, and in both the
 * translator's teardown `radar.changed → clear` follows in the same
 * synchronous run, so restarting inside the publish would beep once on the
 * dead sim or over the paused garage.
 */
import { AudioChannel, getAudio } from "@iracedeck/audio-service";
import type { IEventBus, SessionClass, SimEventOf } from "@iracedeck/event-bus";
import type { ILogger } from "@iracedeck/logger";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";

export type RadarVisualState = "clear" | "left" | "right" | "both" | "two-left" | "two-right";

type ActiveState = Exclude<RadarVisualState, "clear">;

type RadarListener = (state: RadarVisualState) => void;

const RADAR_AUDIO: Record<ActiveState, string> = {
  left: "sfx/radar/IRD-radar-left.mp3",
  right: "sfx/radar/IRD-radar-right.mp3",
  both: "sfx/radar/IRD-radar-both.mp3",
  "two-left": "sfx/radar/IRD-radar-left.mp3",
  "two-right": "sfx/radar/IRD-radar-right.mp3",
};

// Single-car states tick at 250 ms — the radar engine has its own
// `setInterval` for audio playback gaps and is independent of the SDK's
// telemetry poll rate, so bumping that rate (issue #493) does not change
// radar cadence. Two-cars-same-side is faster (180 ms) because being
// sandwiched on one side is the highest-risk position. Both-sides is
// 230 ms — locked between cars but the driver is holding a straight line.
const RADAR_TICK_INTERVALS: Readonly<Record<ActiveState, number>> = {
  left: 250,
  right: 250,
  "two-left": 180,
  "two-right": 180,
  both: 230,
};

const RADAR_TEST_SEQUENCE: readonly string[] = [
  "sfx/radar/IRD-radar-left.mp3",
  "sfx/radar/IRD-radar-right.mp3",
  "sfx/radar/IRD-radar-both.mp3",
];

const RADAR_TEST_GAP_MS = 250;

let enabled = false;
let visualState: RadarVisualState = "clear";
let tickTimer: ReturnType<typeof setTimeout> | null = null;
let registeredBus: IEventBus | null = null;
let testSequenceInFlight = false;
// Monotonic counter — bumped on every `playRadarTest` and on every
// `setRadarEnabled(false)`. Every scheduled callback captures the generation
// at scheduling time and bails if it no longer matches, so a clip completion
// that lands after a disable can't schedule the next preview step.
let testSequenceGeneration = 0;
const listeners = new Set<RadarListener>();
/**
 * The sim's clock has stopped (issue #1759): set and cleared by
 * `sim.pauseChanged` alone, so it holds whether or not the radar is enabled.
 */
let simPaused = false;

/** Plugin-supplied accessors the engine consults live on every event and tick (#1378). */
export type RadarDeps = {
  /**
   * Plugin-wide master gate (issue #515). Defense-in-depth alongside the
   * `enabled` flag set via `setRadarEnabled` — if the plugin-level
   * global-settings listener ever fails to fire (test harness, future
   * refactor, race during startup), it is consulted live on every
   * `radar.changed` arrival AND on every scheduled tick so the engine can't
   * audibly fire when the master toggle is off. Plugins compose the closure
   * from `pitCrewRadarEnabled === true` and pass it through
   * `registerPitCrew` → `registerRadarEngine`. Default `() => true`.
   */
  getMasterEnabled: () => boolean;
  /**
   * The latest telemetry tick, for the pit-road suppression; `null` before
   * the first tick. Default `() => null`, the translator's own answer when it
   * was never initialised.
   */
  getLatestTelemetry: () => TelemetryData | null;
  /**
   * The classified session (#1587), for the Lone Qualify silence; `null`
   * when unavailable. Default `() => null`, the translator's own answer when
   * it was never initialised.
   */
  getSessionClass: () => SessionClass | null;
  /**
   * For the debug line a failed pause stop leaves (issue #1759), as the cue
   * engines take one; optional, and absent before a registration.
   */
  logger?: ILogger;
};

/** What the engine reads before (or without) a registration: the master on, no sim. */
const DEFAULT_DEPS: RadarDeps = {
  getMasterEnabled: () => true,
  getLatestTelemetry: () => null,
  getSessionClass: () => null,
};

let deps: RadarDeps = DEFAULT_DEPS;

function stopTickLoop(): void {
  if (tickTimer !== null) {
    clearTimeout(tickTimer);
    tickTimer = null;
  }
}

function startTickLoop(state: ActiveState): void {
  stopTickLoop();

  const file = RADAR_AUDIO[state];
  const interval = RADAR_TICK_INTERVALS[state];
  const fire = (): void => {
    // The pause handler clears the timer; this covers a tick that was already
    // running when it did (issue #1759).
    if (simPaused) return;

    // Master gate (issue #515): even if `enabled` is true and a tick is
    // already scheduled, refuse to fire when the plugin-wide master
    // toggle is off. Catches the narrow window where a tick was queued
    // before `setRadarEnabled(false)` ran but landed after.
    //
    // Also clears the latched `visualState`: if `setRadarEnabled(false)`
    // is the path that failed (the very scenario this defense-in-depth
    // gate exists for), the icon would otherwise stay "occupied"
    // indefinitely. Don't stop the channel — the in-flight clip
    // finishes naturally, matching the voice-master-gate's
    // "doesn't cut in-flight" contract.
    if (!deps.getMasterEnabled()) {
      setVisualState("clear");

      return;
    }

    // If the audio engine isn't ready, playOnChannel returns false — don't
    // reschedule a timer in that case; the next radar.changed event will
    // retry the loop once the system is healthy.
    if (!getAudio().playOnChannel(AudioChannel.Radar, file)) return;

    tickTimer = setTimeout(fire, interval);
  };

  fire();
}

function setVisualState(next: RadarVisualState): void {
  if (visualState === next) return;

  visualState = next;

  for (const listener of listeners) listener(next);
}

function isOnPitRoad(): boolean {
  const telemetry = deps.getLatestTelemetry();

  return telemetry?.OnPitRoad === true;
}

function forceClear(): void {
  if (visualState === "clear") return;

  // Don't touch AudioChannel.Radar while a test preview owns it; the
  // preview completion callback re-syncs playback from the (possibly
  // "clear") visualState.
  if (!testSequenceInFlight) {
    stopTickLoop();

    // The state clears whatever the stop does (issue #1759): `getAudio()`
    // throws before the audio service is initialised, and a state latched
    // while paused before then would otherwise outlive the resume on pit road
    // with no loop left to clear it. Logged at debug, as the pause's stop is.
    try {
      getAudio().stopChannel(AudioChannel.Radar);
    } catch (err) {
      deps.logger?.debug(`Radar stop on clear failed: ${String(err)}`);
    }
  }

  setVisualState("clear");
}

function handleRadarChanged(ev: SimEventOf<"radar.changed">): void {
  if (!enabled) return;

  // Master gate (issue #515): defense-in-depth alongside `enabled`.
  // Read live so the engine respects `pitCrewRadarEnabled` even if the
  // plugin-level listener that calls `setRadarEnabled` ever fails to
  // run. Clear the latched visual state so a stale icon doesn't stay
  // "occupied" while the gate is off — see the matching note in
  // `startTickLoop.fire`.
  if (!deps.getMasterEnabled()) {
    setVisualState("clear");

    return;
  }

  // Lone qualifying sessions have no other cars on track; the raw
  // CarLeftRight value can flicker, and the callouts aren't useful. If a
  // loop was already running from a prior non-qualify state, tear it down
  // so the radar doesn't keep ticking after the session flips.
  if (deps.getSessionClass()?.soloQualifying === true) {
    forceClear();

    return;
  }

  if (isOnPitRoad()) {
    forceClear();

    return;
  }

  const next = ev.data.to as RadarVisualState;

  if (next === visualState) return;

  // A test preview owns AudioChannel.Radar until it completes — gate
  // every live tick / stop to keep the left→right→both sequence from being
  // garbled. `visualState` still flips here so listeners stay current;
  // the preview's completion handler resumes the live loop with the
  // post-test state. A paused sim plays nothing either (issue #1759): the
  // state still flips, and the resume starts the loop from it.
  if (!testSequenceInFlight && !simPaused) {
    if (next === "clear") {
      stopTickLoop();
      getAudio().stopChannel(AudioChannel.Radar);
    } else {
      startTickLoop(next);
    }
  }

  setVisualState(next);
}

/** Aborts a running test preview: its scheduled steps and completion callbacks become inert. */
function abortTestSequence(): void {
  testSequenceGeneration++;
  testSequenceInFlight = false;
}

/**
 * The live loop for the current state, as a fresh `radar.changed` carrying it
 * would start it: when enabled, the master on, not in Lone Qualify and not on
 * pit road. A master that is off clears the latched state, and Lone Qualify or
 * pit road tears it down, as that event's handler does.
 */
function resumeLiveLoop(): void {
  if (!enabled || visualState === "clear" || testSequenceInFlight) return;

  if (!deps.getMasterEnabled()) {
    setVisualState("clear");

    return;
  }

  if (deps.getSessionClass()?.soloQualifying === true || isOnPitRoad()) {
    forceClear();

    return;
  }

  startTickLoop(visualState);
}

/**
 * The resume's restart (issue #1759), run once the publish that told it has
 * finished, so a teardown published in the same synchronous run wins. Two
 * edges have that shape. The controller tells a disconnect while paused as
 * "running" before its `connection-lost` (#1759's spec, decision 2), and the
 * translator's disconnect teardown then publishes `radar.changed → clear`.
 * And it tells a live-view exit while paused (the driver out of the car, the
 * clock still frozen) as "running", then delivers that frozen-tick read past
 * its `SessionTick` dedupe, so the translator publishes the live-view leave
 * and its entry teardown's `radar.changed → clear`. Either leaves nothing
 * here to restart. Still a resume "at once" for the driver: a
 * microtask, not a timer. It re-reads everything when it runs: nothing while
 * paused again, nothing when a `radar.changed` in that run has already
 * started the loop for its own state (starting it again would play the clip
 * twice), and `resumeLiveLoop`'s own checks against the state as it is then.
 * Caught and logged at debug: it runs outside the bus's error boundary, and
 * `getAudio()` throws before the audio service is initialised.
 */
function restartAfterResume(): void {
  if (simPaused || tickTimer !== null) return;

  try {
    resumeLiveLoop();
  } catch (err) {
    deps.logger?.debug(`Radar restart on resume failed: ${String(err)}`);
  }
}

/**
 * `sim.pauseChanged` (issue #1759). The pause stops the loop and the channel
 * and aborts a running test preview as `setRadarEnabled(false)` does, but
 * keeps `visualState`; it runs whether or not the radar is enabled, since a
 * preview plays either way. The resume restarts the loop when the state is
 * not clear and still passes the live checks, in a microtask
 * ({@link restartAfterResume}).
 */
function handlePauseChanged(ev: SimEventOf<"sim.pauseChanged">): void {
  if (ev.data.to === simPaused) return;

  simPaused = ev.data.to;

  if (!simPaused) {
    queueMicrotask(restartAfterResume);

    return;
  }

  abortTestSequence();
  stopTickLoop();

  // Caught as the cue engines' pause stops are: `getAudio()` throws when the
  // audio service is not initialised, and by then the flag is set, the loop
  // stopped and any preview aborted, which is all a radar that never played
  // is owed.
  try {
    getAudio().stopChannel(AudioChannel.Radar);
  } catch (err) {
    deps.logger?.debug(`Radar stop on pause failed: ${String(err)}`);
  }
}

/**
 * Subscribe the engine to the event bus. Idempotent as long as every call
 * passes the same bus instance — re-registering with a different bus would
 * leave the handler attached to the original one and silently break radar
 * events, so we throw loudly instead. Invoked once from
 * `registerPitCrew(bus, …)` at plugin startup; takes the bus explicitly
 * so tests can pass a fake bus without going through `initializeEventBus`.
 *
 * `nextDeps` (#1378) are the accessors the engine reads live — the master
 * gate (issue #515) and the two sim reads. The spotter engine's rule: a
 * same-bus re-registration replaces them, so a caller can refresh what the
 * engine reads without a second subscription, and a rejected (different-bus)
 * call leaves them as they were.
 */
export function registerRadarEngine(bus: IEventBus, nextDeps: RadarDeps): void {
  if (registeredBus !== null) {
    if (registeredBus !== bus) {
      throw new Error(
        "registerRadarEngine called with a different event bus than the initial registration. All callers must share the same bus instance.",
      );
    }

    // Same-bus re-registration just refreshes the live accessors — only mutate
    // state after the guard so a rejected (different-bus) call leaves it intact.
    deps = nextDeps;

    return;
  }

  deps = nextDeps;
  registeredBus = bus;
  bus.subscribe("radar.changed", handleRadarChanged);
  bus.subscribe("sim.pauseChanged", handlePauseChanged);
}

/**
 * Master gate. `false` aborts any in-flight test preview, stops the tick
 * loop, silences the radar channel, and forces the visual state back to
 * `"clear"` (notifying subscribers so the key icon clears). `true` is
 * passive — the next `radar.changed` event will drive playback.
 *
 * Uses a monotonic `testSequenceGeneration` counter so that
 * `onChannelComplete` callbacks and `setTimeout`-scheduled `playNext`
 * invocations from a previous preview are inert after the gate flips off.
 * Without that guard, a clip that completes immediately after the user
 * toggles Radar off would queue the next preview clip and play it on
 * `AudioChannel.Radar` despite the master being off.
 */
export function setRadarEnabled(next: boolean): void {
  enabled = next;

  if (!enabled) {
    abortTestSequence();
    stopTickLoop();
    getAudio().stopChannel(AudioChannel.Radar);
    setVisualState("clear");
  }
}

/**
 * Plays the three-clip preview sequence (left → right → both) on the
 * radar channel with a 250 ms gap between clips. Used by the PI Test
 * button; works regardless of the master gate, and while the sim is paused
 * (issue #1759: a sound the driver starts is heard; only the pause edge cuts
 * one already playing). Safe against double-press: a second call while a
 * sequence is in flight is a no-op.
 */
export function playRadarTest(): void {
  if (testSequenceInFlight) return;

  const generation = ++testSequenceGeneration;

  testSequenceInFlight = true;
  // Suspend the live tick loop so a scheduled tick doesn't cut off the
  // preview clip mid-play. `handleRadarChanged` also gates on
  // `testSequenceInFlight` so no new live tick fires during the preview.
  stopTickLoop();

  const finishTest = (): void => {
    if (generation !== testSequenceGeneration) return;

    testSequenceInFlight = false;

    // Resume the live loop for the current state, through the live checks a
    // resume runs: events that arrived during the preview updated
    // `visualState` without touching the audio channel, and a sim resumed
    // during the preview left its restart to here (its own returned while the
    // preview held the channel), so the car may now be on pit road, in Lone
    // Qualify or under a master that is off. The guard above is already
    // cleared, or `resumeLiveLoop` would return at once. Not while the sim is
    // paused: the resume starts it then (issue #1759).
    if (!simPaused) resumeLiveLoop();
  };

  let idx = 0;
  const playNext = (): void => {
    if (generation !== testSequenceGeneration || !testSequenceInFlight) return;

    if (idx >= RADAR_TEST_SEQUENCE.length) {
      finishTest();

      return;
    }

    const file = RADAR_TEST_SEQUENCE[idx];
    idx++;
    getAudio().onChannelComplete(AudioChannel.Radar, () => {
      setTimeout(() => {
        if (generation === testSequenceGeneration && testSequenceInFlight) {
          playNext();
        }
      }, RADAR_TEST_GAP_MS);
    });

    // If playOnChannel returns false (audio engine not initialized) the
    // completion callback will never fire, so clear the guard here and
    // resume the live loop; a future press after audio comes up will
    // start fresh.
    if (!getAudio().playOnChannel(AudioChannel.Radar, file)) {
      finishTest();
    }
  };

  playNext();
}

/** Returns the latest proximity state (for icon rendering on appear / rerender). */
export function getRadarVisualState(): RadarVisualState {
  return visualState;
}

/**
 * Subscribe to visual-state transitions. Returns an unsubscribe function.
 * The listener is invoked synchronously after the internal state flips,
 * so callers can read `getRadarVisualState()` from inside the callback.
 */
export function subscribeRadarVisualState(listener: RadarListener): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/** @internal Exported for test isolation only. */
export function _resetRadarEngine(): void {
  stopTickLoop();
  enabled = false;
  visualState = "clear";
  listeners.clear();
  registeredBus = null;
  testSequenceInFlight = false;
  testSequenceGeneration = 0;
  simPaused = false;
  deps = DEFAULT_DEPS;
}

/**
 * This file's module state, for the Telemetry Snapshot (issue #1387). A pure
 * read, and safe before `registerRadarEngine`. The tick timer is reported as
 * `ticking`, the bus as `registered` and the listeners as a count; the master
 * gate is a closure over the settings, which the snapshot carries itself.
 * `simPaused` is this engine's own view of `sim.pauseChanged` (issue #1759).
 */
export function readRadarDebugState(): {
  registered: boolean;
  enabled: boolean;
  visualState: RadarVisualState;
  ticking: boolean;
  testSequenceInFlight: boolean;
  testSequenceGeneration: number;
  listenerCount: number;
  simPaused: boolean;
} {
  return {
    registered: registeredBus !== null,
    enabled,
    visualState,
    ticking: tickTimer !== null,
    testSequenceInFlight,
    testSequenceGeneration,
    listenerCount: listeners.size,
    simPaused,
  };
}
