/**
 * In-memory iRacing SDK controller for the scenario harness.
 *
 * Implements `@iracedeck/sim-events-iracing`'s `TranslatorController`, the
 * members of `SDKController` that `initializeSimEventsIracing` calls
 * (`subscribe`, `unsubscribe`, `getSessionInfo`, `getReplayState`,
 * `onPauseChange`, `getPauseState`). The translator runs unmodified; the harness drives it by mutating the in-memory
 * telemetry snapshot and either ticking the loop on a timer or one-shot from
 * the UI.
 *
 * The replay state the translator's guard reads (#1324) is the REAL rule, the
 * SDK's own `ReplayStateTracker`, stepped from the mock's snapshot and session
 * info on every tick delivered to a subscriber — the mock's tick is its poll,
 * and the real controller steps on every poll — and on the subscribe-time
 * delivery, which stands in for the connect-time step the real controller's
 * first subscriber triggers. So a `telemetrySequence` that closes a
 * replay-mode bracket (`IsReplayPlaying: false`) is still a replay to the
 * translator for `REPLAY_EXIT_GRACE_MS`, as it is in the sim, and a shortcut
 * holds that long before the step it expects live behaviour from.
 *
 * The pause state (#1759) is the REAL rule too, the SDK's own
 * `PauseStateTracker`, stepped with the mock's snapshot on every tick (its
 * poll), after the replay state and in the view that step reads, as the real
 * controller steps it: out of the live view (a snapshot with
 * `IsReplayPlaying`, held through the exit grace) no pause is decided, and a
 * pause ends (amended 2026-11-30). It is reset when the mock disconnects. A
 * change is told to the pause listeners before any subscriber hears that
 * tick, as the real controller tells a resume before the subscribers hear the
 * advancing tick, and the "running" a disconnect ends a pause with before
 * they hear `null`. The clock it measures is `SessionTick`: the default
 * snapshot has none, which turns it off, so the harness reads paused only
 * once something sets a `SessionTick` and then holds it still for 500 ms of
 * live-view ticks.
 *
 * The harness gives it one: with `sessionClock` (what `main.ts` and the heard
 * rig pass) the mock is the sim's clock, writing a `SessionTick` that advances
 * by one on every connected tick, as iRacing's does on every frame it writes.
 * `setSimClockPaused(true)`, the UI's **Pause sim**, holds it while the mock
 * keeps ticking, so the real 500 ms rule decides the pause on the poll that
 * crosses it, and `false`, **Resume sim**, lets the next tick advance it,
 * which the rule reads as the resume. Without `sessionClock` the mock writes
 * none and the rule stays off, which the translator-level tests that build
 * their own mock rely on.
 *
 * With the clock on, the mock also dedupes as the real controller does: a
 * connected tick whose `SessionTick` equals the last one delivered reaches
 * no subscriber, after the pause state has stepped on it, unless its replay
 * state step crossed a replay boundary, which is delivered once. So while
 * Pause sim holds the clock in one view the subscribers hear nothing, and a
 * patch made in that window reaches the translator on the first tick after
 * Resume sim, as an in-menu change does in iRacing. A mock without the clock
 * delivers every tick, as before.
 *
 * Delivery goes through the same error boundary as the real controller's
 * (#1558), `createErrorBoundary` from `@iracedeck/logger`: every subscriber
 * call, the subscribe-time one included, runs inside it, a throw goes to its
 * bounded reporter under the subscriber's id, and the next subscriber is
 * still called. `onSubscriberError` takes the same policy, `"report"` by
 * default. So a harness session behaves as the plugin does when a subscriber
 * has a bug: the throw is logged once, and the other subscribers carry on.
 *
 * The translator takes that `Pick` rather than the class, whose `private`
 * fields no structural double can match, so the mock is handed over without
 * a cast, and a member the translator starts to call that the mock lacks
 * fails `pnpm typecheck` here rather than at runtime (#1862).
 */
import {
  type PauseEdge,
  type PauseState,
  PauseStateTracker,
  type ReplaySeekHold,
  type ReplayState,
  ReplayStateTracker,
  type SessionInfo,
  type TelemetryCallback,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import type { ErrorBoundary, ErrorPolicy, HeldError, ILogger } from "@iracedeck/logger";
import { createErrorBoundary, silentLogger, throwHeld } from "@iracedeck/logger";
import type { TranslatorController } from "@iracedeck/sim-events-iracing";

export type MockState = {
  telemetry: TelemetryData;
  sessionInfo: SessionInfo | null;
  isConnected: boolean;
  tickIntervalMs: number;
  running: boolean;
  /** Whether the mock carries a session clock at all (`sessionClock`, #1759); the Pause sim control needs one. */
  sessionClock: boolean;
  /** Whether Pause sim holds the clock (#1759): the mock still ticks, `SessionTick` stands still. */
  simClockPaused: boolean;
  /** Whether the pause rule reads the sim as paused (#1759), as the translator last heard it. */
  simPaused: boolean;
};

export type MockSDKControllerOptions = {
  logger?: ILogger;
  /**
   * Initial telemetry snapshot. Defaults to "in garage / engine off / no
   * flags / off-track" so the harness boots without firing spurious events.
   */
  initialTelemetry?: TelemetryData;
  /**
   * Tick interval in ms when running. Defaults to 14 ms to match the real
   * SDKController's poll rate (issue #493 — slightly faster than iRacing's
   * 60 Hz write rate).
   */
  tickIntervalMs?: number;
  /**
   * What a subscriber's throw does, as on the real `SDKController` (#1558).
   * Under `"report"`, the default, it goes to the bounded reporter under the
   * subscriber's id and delivery carries on, so nothing escapes `tickOnce`,
   * `subscribe` or `setConnected`. That is what the harness itself runs
   * (`main.ts`). Under `"rethrow"`, every subscriber is still called, then the
   * first error is thrown. A test that drives a real subscriber through the
   * mock (the translator, the Race Engineer) passes `"rethrow"`: under
   * `"report"` and the default `silentLogger`, a subscriber that threw on
   * every tick would leave a test asserting that nothing happened green.
   */
  onSubscriberError?: ErrorPolicy;
  /** The reporter's clock, in milliseconds. Defaults to `Date.now()`. */
  now?: () => number;
  /**
   * Whether the mock is the sim's clock (#1759): every connected tick writes a
   * `SessionTick` one past the last, unless {@link MockSDKController.setSimClockPaused}
   * holds it. Off by default, when the mock writes none and the pause rule is
   * off; `main.ts` and the heard rig turn it on.
   */
  sessionClock?: boolean;
};

const DEFAULT_TICK_INTERVAL_MS = 14;

/** The id prefix of each pause listener in the error boundary, as on the real controller (`controller:pause:<n>`). */
const PAUSE_LISTENER_ID_PREFIX = "controller:pause:";

/**
 * Minimum-viable telemetry snapshot. Field set covers everything the
 * translator's diff modules read; values represent "in garage, engine off,
 * no flags, no incidents". The full `TelemetryData` shape has many more
 * optional fields — left undefined and cast at the boundary, same as the
 * existing translator tests.
 */
function defaultTelemetry(): TelemetryData {
  return {
    OnPitRoad: false,
    PlayerCarInPitStall: false,
    // Capability field: iRacing only exposes it on cars that HAVE a limiter,
    // so its PRESENCE is what `hasPitLimiter` reads, not its value — whether
    // the limiter is engaged is the `EngineWarnings.PitSpeedLimiter` bit
    // (issue #1548). Present by default because most of the roster has one;
    // delete it (send null, see `mutateTelemetry`) to audition the no-limiter
    // callouts.
    dcPitSpeedLimiterToggle: false,
    IsOnTrack: false,
    PlayerTrackSurface: 0,
    PlayerTrackSurfaceMaterial: 0,
    PlayerCarMyIncidentCount: 0,
    SessionFlags: 0,
    SessionNum: 0,
    PitSvFlags: 0,
    PitSvTireCompound: 0,
    PlayerTireCompound: 0,
    EngineWarnings: 0,
    Speed: 0,
    CarLeftRight: 0,
    DRS_Status: 0,
    P2P_Status: false,
    RPM: 0,
    Lap: 0,
    LapDistPct: 0,
    FuelLevel: 10,
  } as unknown as TelemetryData;
}

/**
 * A patch value that sets and clears bits of a bitfield rather than replacing
 * it (issue #1548): `setBits` are turned on and `clearBits` off, and every
 * other bit keeps the value the snapshot had (a field that was absent counts
 * as 0). It is how a shortcut patches one bit of `EngineWarnings` — the pit
 * limiter's — over whatever the panel's warning checkboxes or an earlier
 * button left there, which a whole-number patch would wipe.
 */
export type BitsPatch = { setBits?: number; clearBits?: number };

/**
 * A telemetry patch, where `null` DELETES the key rather than setting it
 * (issue #1051). `Partial<TelemetryData>` cannot express that — its values are
 * `T | undefined` — so the sentinel could not be written without a cast, and
 * every call site already casts, which is exactly what hid the mismatch: the
 * type disagreed with the method body and nothing failed to compile. A numeric
 * field also takes a {@link BitsPatch} (issue #1548).
 */
export type TelemetryPatch = {
  [K in keyof TelemetryData]?: TelemetryData[K] | null | BitsPatchFor<TelemetryData[K]>;
};

/**
 * {@link BitsPatch} where a field's value can be a number, never otherwise.
 * Distributive, so the `TelemetryData` index signature — whose value is a
 * union that includes `number` — takes one too, and a boolean field does not.
 */
type BitsPatchFor<V> = V extends number ? BitsPatch : never;

/** A plain object: not null and not an array (the `CarIdx*` fields are arrays, patched whole). */
function isPlainObject(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether a patch value is a {@link BitsPatch}: a plain object whose keys are
 * `setBits` and/or `clearBits`, at least one, each an integer from 0 to
 * 0xFFFFFFFF (telemetry bitfields are 32 bits, and JS bitwise operators would
 * silently truncate a wider value). `mutateTelemetry` refuses any other plain
 * object, since no telemetry field holds one.
 */
export function isBitsPatch(value: unknown): value is BitsPatch {
  if (!isPlainObject(value)) return false;

  const entries = Object.entries(value);

  return (
    entries.length > 0 &&
    entries.every(
      ([key, bits]) =>
        (key === "setBits" || key === "clearBits") &&
        Number.isInteger(bits) &&
        (bits as number) >= 0 &&
        (bits as number) <= 0xffffffff,
    )
  );
}

/**
 * `current` with `patch`'s bits cleared and set; an absent `current` counts as
 * 0. The result is unsigned (`>>> 0`), so touching a field whose bit 31 is set
 * (`SessionFlags`' `StartGo`) does not turn it negative.
 */
function applyBits(current: number | undefined, patch: BitsPatch): number {
  return (((current ?? 0) & ~(patch.clearBits ?? 0)) | (patch.setBits ?? 0)) >>> 0;
}

export class MockSDKController implements TranslatorController {
  private telemetry: TelemetryData;
  private sessionInfo: SessionInfo | null = null;
  private isConnected = false;
  private tickIntervalMs: number;
  private timer: NodeJS.Timeout | null = null;
  private subscribers = new Map<string, TelemetryCallback>();
  private readonly logger: ILogger;
  private stateListeners = new Set<(state: MockState) => void>();
  private readonly replayState = new ReplayStateTracker();
  private readonly pauseState = new PauseStateTracker();
  private readonly pauseListeners = new Map<string, (paused: boolean, atMs: number) => void>();
  private nextPauseListenerId = 0;
  private readonly boundary: ErrorBoundary;
  private readonly sessionClock: boolean;
  /** The clock's last `SessionTick`, written on every connected tick while {@link sessionClock}. */
  private sessionTick = 0;
  private simClockPaused = false;
  /**
   * The clock's `SessionTick` on the last connected tick delivered to the
   * subscribers, for the dedupe; `null` while disconnected, so a connection's
   * first tick is always delivered, as the real controller resets its
   * `lastSessionTick` with the connection.
   */
  private lastDeliveredTick: number | null = null;
  /**
   * The replay state's `inReplay` at the last tick, to see a tick cross a
   * replay boundary, which passes the dedupe once, as on the real controller
   * (#1759). False while disconnected, as the real controller's
   * `lastInReplay` is reset with the connection.
   */
  private lastTickInReplay = false;

  constructor(options: MockSDKControllerOptions = {}) {
    this.telemetry = options.initialTelemetry ?? defaultTelemetry();
    this.tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.logger = options.logger ?? silentLogger;
    this.sessionClock = options.sessionClock ?? false;
    // As on the real controller: a subscriber or pause listener that
    // removes itself and then throws leaves no error keys behind.
    this.boundary = createErrorBoundary({
      logger: this.logger,
      now: options.now,
      policy: options.onSubscriberError,
      isRegistered: (id) => this.subscribers.has(id) || this.pauseListeners.has(id),
    });
  }

  // ── SDKController surface (structural — translator only uses these) ────────

  /**
   * As on the real controller, subscribing an id that is already subscribed
   * replaces its callback and forgets the old callback's error counts.
   */
  subscribe(id: string, callback: TelemetryCallback): void {
    if (this.subscribers.has(id)) this.boundary.forget(id);

    this.subscribers.set(id, callback);
    // Mirror the real controller: deliver current state immediately so the
    // translator's diff state seeds correctly. The pause state notes the read
    // and decides nothing, as the real controller notes its subscribe-time
    // read (#1759).
    this.stepReplayState();
    this.notePauseOnSubscribe();

    throwHeld(this.boundary.call(id, () => this.deliver(callback)));
  }

  /**
   * The real controller's off-poll note of its subscribe-time read (#1759),
   * while connected: recorded, nothing decided and nobody told. The read is
   * the snapshot with the clock's `SessionTick` when the mock has one, which
   * is what the next tick writes before the rule reads it, so a value a
   * write left in the snapshot (or its absence after `setTelemetry`) is no
   * advance and no rule switched off. It is noted in the view the mock now
   * reads, as the real controller notes an off-poll read: out of the live
   * view it turns the rule off until the next live advance.
   */
  private notePauseOnSubscribe(): void {
    if (!this.isConnected) return;

    const nowMs = Date.now();
    const read = this.sessionClock
      ? ({ ...this.telemetry, SessionTick: this.sessionTick } as TelemetryData)
      : this.telemetry;
    const live = !this.replayState.read(nowMs).inReplay && read.IsReplayPlaying !== true;

    this.pauseState.noteRead(read, nowMs, live);
  }

  /** As on the real controller, flushes the id's unreported error counts and drops them. */
  unsubscribe(id: string): void {
    this.subscribers.delete(id);
    this.boundary.forget(id);
  }

  getSessionInfo(): SessionInfo | null {
    return this.sessionInfo;
  }

  /**
   * The debounced replay state as of `nowMs` (#1324), as the real controller
   * answers it: stepped on every delivered tick, re-evaluated at read time so
   * the exit grace expires between ticks too.
   */
  getReplayState(nowMs: number = Date.now()): ReplayState {
    return this.replayState.read(nowMs);
  }

  /** The real controller's `goToEnd` hook (#1230, #1324); nothing in the harness sends one today. */
  noteReplayLeftForLive(nowMs: number = Date.now()): void {
    this.replayState.noteLeftForLive(nowMs);
  }

  /** The real controller's seek hold (#1429), by the same tracker rule; nothing in the harness pushes one today. */
  noteReplaySeekHold(hold: ReplaySeekHold | null, nowMs: number = Date.now()): void {
    this.replayState.holdForSeek(hold, nowMs);
  }

  /**
   * Registers a pause listener (#1759), as on the real controller: told
   * `true` on the tick that finds `SessionTick` has stood still for
   * `SIM_PAUSE_THRESHOLD_MS`, `false` on the first tick that advances it or
   * when the mock disconnects while paused, each before the subscribers hear
   * that tick. Each call runs inside the error boundary under its own
   * `controller:pause:<n>` id. The returned function removes it.
   */
  onPauseChange(listener: (paused: boolean, atMs: number) => void): () => void {
    const id = `${PAUSE_LISTENER_ID_PREFIX}${this.nextPauseListenerId++}`;

    this.pauseListeners.set(id, listener);

    return () => {
      if (this.pauseListeners.delete(id)) this.boundary.forget(id);
    };
  }

  /** The pause state as of the last tick (#1759), as the real controller answers it. */
  getPauseState(): PauseState {
    return this.pauseState.read();
  }

  // ── Harness-only API ───────────────────────────────────────────────────────

  /** Toggle the simulated connection. Disconnect notifies subscribers with `(null, false)`. */
  setConnected(connected: boolean): void {
    if (this.isConnected === connected) return;

    this.isConnected = connected;
    this.logger.info(connected ? "Mock SDK connected" : "Mock SDK disconnected");

    // Notify subscribers so the translator sees the state change immediately,
    // not on the next tick — matches `tryConnect` in the real controller.
    this.deliverToAll();

    this.broadcastState();
  }

  /**
   * Holds the session clock (#1759, the UI's **Pause sim**) or lets it run
   * again (**Resume sim**). The mock keeps ticking either way; held, every
   * tick writes the same `SessionTick`, and the real pause rule reads paused
   * on the tick that finds it still for `SIM_PAUSE_THRESHOLD_MS`. Running, the
   * next tick advances it, which the rule reads as the resume. Nothing ticks
   * here: with the tick loop paused, neither edge comes until a tick does.
   *
   * @throws Error when the mock was built without `sessionClock`, where there
   *   is no clock to hold and the pause rule is off
   */
  setSimClockPaused(paused: boolean): void {
    if (!this.sessionClock) throw new Error("this mock has no session clock (built without sessionClock)");

    if (this.simClockPaused === paused) return;

    this.simClockPaused = paused;
    this.logger.info(paused ? "Mock SDK: sim clock held" : "Mock SDK: sim clock running");
    this.broadcastState();
  }

  /** Replace the telemetry snapshot wholesale. */
  setTelemetry(snapshot: TelemetryData): void {
    this.telemetry = snapshot;
    this.broadcastState();
  }

  /**
   * Patch a partial telemetry snapshot into the current one.
   *
   * An explicit `null` DELETES the key rather than setting it. JSON has no
   * `undefined`, so without this a patch could never make a field absent — and
   * absence is exactly what iRacing's capability fields mean: `hasPitLimiter`,
   * `hasVisor` and `hasWipers` all read whether a `dc*` field EXISTS, not what
   * it holds. No `TelemetryData` field takes null as a legitimate value, so the
   * sentinel is unambiguous.
   *
   * A {@link BitsPatch} value sets and clears bits of the field's current
   * value rather than replacing it (issue #1548). No `TelemetryData` field
   * holds a plain object, so that shape is unambiguous too — and any other
   * plain object is a malformed bits patch, refused with an error naming its
   * key before anything is written, rather than stored where a number
   * belongs.
   *
   * @throws Error when a value is a plain object that is not a valid {@link BitsPatch},
   *   or a bits patch aimed at a field that holds something other than a number
   */
  mutateTelemetry(patch: TelemetryPatch): void {
    const current = this.telemetry as unknown as Record<string, unknown>;

    for (const [key, value] of Object.entries(patch)) {
      if (isPlainObject(value) && !isBitsPatch(value)) {
        throw new Error(
          `telemetry patch key "${key}": an object value must be a bits patch — { setBits?, clearBits? }, at least one, each an integer from 0 to 0xFFFFFFFF — got ${JSON.stringify(value)}`,
        );
      }

      // A bits patch belongs on a numeric field: on a boolean or an array it
      // would store a number where the readers expect something else.
      if (isBitsPatch(value) && current[key] !== undefined && typeof current[key] !== "number") {
        throw new Error(
          `telemetry patch key "${key}": a bits patch needs a numeric field, but it holds ${JSON.stringify(current[key])}`,
        );
      }
    }

    const next = { ...current, ...patch } as Record<string, unknown>;

    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete next[key];
      else if (isBitsPatch(value)) next[key] = applyBits(current[key] as number | undefined, value);
    }

    this.telemetry = next as TelemetryData;
    this.broadcastState();
  }

  setSessionInfo(info: SessionInfo | null): void {
    this.sessionInfo = info;
    this.broadcastState();
  }

  /** Fire one synchronous tick to all subscribers using the current state. */
  tickOnce(): void {
    this.deliverToAll();
  }

  /**
   * One tick to every subscriber: the replay state and the pause state step
   * first, as the real controller steps them on the poll before any callback
   * runs, and a disconnected tick resets them, as the real controller resets
   * them wherever the connection drops. A pause change is told to the pause
   * listeners before the subscribers hear the tick. Then, with the session
   * clock on, a tick that repeats the last delivered `SessionTick` stops
   * there (`repeatsDeliveredTick`), as the real controller's dedupe does
   * after its pause step, unless it crossed a replay boundary. Each call runs inside the error boundary; under
   * `"rethrow"` every subscriber is still called before a listener's error
   * is thrown.
   */
  private deliverToAll(): void {
    this.stepSessionClock();
    this.stepReplayState();

    const crossedView = this.crossesReplayBoundary();
    const pauseHeld = this.stepPauseState();

    // As the real controller does, a tick that crosses a replay boundary
    // passes the dedupe once, so the translator publishes the live-view edge
    // and its teardown with the clock still held, the read that ends a pause
    // by leaving the view included (#1759).
    if (this.repeatsDeliveredTick() && !crossedView) {
      throwHeld(pauseHeld);

      return;
    }

    const delivered = this.boundary.callEach(this.subscribers, (callback) => this.deliver(callback));

    throwHeld(pauseHeld ?? delivered);
  }

  /**
   * The real controller's `SessionTick` dedupe, for a mock with the session
   * clock (#1759): whether this connected tick carries the `SessionTick` the
   * subscribers last heard, which Pause sim holding the clock is the only
   * way to get. Otherwise records the tick as delivered and answers `false`.
   * A disconnected tick forgets the record and is delivered (the `null` a
   * disconnect owes), and a mock without the clock never dedupes.
   */
  private repeatsDeliveredTick(): boolean {
    if (!this.sessionClock) return false;

    if (!this.isConnected) {
      this.lastDeliveredTick = null;

      return false;
    }

    if (this.sessionTick === this.lastDeliveredTick) return true;

    this.lastDeliveredTick = this.sessionTick;

    return false;
  }

  /**
   * Whether this tick's replay state step changed the view from the last
   * tick's, recording it: the real controller's `crossedView`. Disconnected,
   * the state was reset and reads live.
   */
  private crossesReplayBoundary(): boolean {
    const inReplay = this.isConnected && this.replayState.read(Date.now()).inReplay;
    const crossed = inReplay !== this.lastTickInReplay;

    this.lastTickInReplay = inReplay;

    return crossed;
  }

  /** One subscriber's view of the current state. Callers run it inside the error boundary. */
  private deliver(callback: TelemetryCallback): void {
    callback(this.isConnected ? this.telemetry : null, this.isConnected);
  }

  private stepReplayState(): void {
    if (this.isConnected) {
      this.replayState.step(this.telemetry, this.sessionInfo, Date.now());
    } else {
      this.replayState.reset();
    }
  }

  /**
   * The sim's clock on a connected tick (#1759): `SessionTick` one past the
   * last, or the same one while Pause sim holds it, written into the
   * snapshot before anything reads the tick. The clock owns the field: a
   * `SessionTick` a write left there (the UI's telemetry box posts back the
   * value it last showed) is overwritten before the pause rule reads it, so
   * no write can fake an advance or a stop. A new object rather than a write
   * in place, since a snapshot handed to `setTelemetry` is the caller's.
   */
  private stepSessionClock(): void {
    if (!this.sessionClock || !this.isConnected) return;

    if (!this.simClockPaused) this.sessionTick++;

    this.telemetry = { ...this.telemetry, SessionTick: this.sessionTick } as TelemetryData;
  }

  /**
   * Steps the pause state with this tick's snapshot, in the view the replay
   * state's step just read (the real controller's order), or resets it while
   * disconnected, and tells the listeners of a change. Returns the first
   * listener error held under `"rethrow"`.
   */
  private stepPauseState(): HeldError {
    const nowMs = Date.now();
    const live = !this.replayState.read(nowMs).inReplay;
    const edge: PauseEdge | null = this.isConnected
      ? this.pauseState.step(this.telemetry, nowMs, live)
      : this.pauseState.reset(nowMs);

    if (edge === null) return undefined;

    this.logger.info(edge.paused ? "Mock SDK: sim paused" : "Mock SDK: sim running again");

    const held = this.boundary.callEach(this.pauseListeners, (listener) => listener(edge.paused, edge.atMs));

    // The UI shows the rule's verdict beside the Pause sim button.
    this.broadcastState();

    return held;
  }

  /**
   * Start the auto-tick loop. If already running and a new `intervalMs` is
   * provided, reroutes through `setTickInterval` so the timer's cadence
   * actually changes — without this, calling `start(500)` while already
   * ticking at 250 ms would update the recorded interval but keep the
   * timer firing at the old rate.
   */
  start(intervalMs?: number): void {
    if (this.timer !== null) {
      if (intervalMs !== undefined) this.setTickInterval(intervalMs);

      return;
    }

    if (intervalMs !== undefined) this.tickIntervalMs = intervalMs;

    this.timer = setInterval(() => this.tickOnce(), this.tickIntervalMs);
    this.broadcastState();
  }

  stop(): void {
    if (this.timer === null) return;

    clearInterval(this.timer);
    this.timer = null;
    this.broadcastState();
  }

  setTickInterval(ms: number): void {
    if (ms === this.tickIntervalMs) return;

    this.tickIntervalMs = ms;

    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = setInterval(() => this.tickOnce(), this.tickIntervalMs);
    }

    this.broadcastState();
  }

  /** Subscribe to mock-state snapshots (for the WS bridge). Returns unsubscribe. */
  onStateChange(listener: (state: MockState) => void): () => void {
    this.stateListeners.add(listener);

    return () => {
      this.stateListeners.delete(listener);
    };
  }

  getState(): MockState {
    return {
      telemetry: this.telemetry,
      sessionInfo: this.sessionInfo,
      isConnected: this.isConnected,
      tickIntervalMs: this.tickIntervalMs,
      running: this.timer !== null,
      sessionClock: this.sessionClock,
      simClockPaused: this.simClockPaused,
      simPaused: this.pauseState.read().paused,
    };
  }

  private broadcastState(): void {
    const snapshot = this.getState();

    for (const listener of this.stateListeners) {
      try {
        listener(snapshot);
      } catch (err) {
        this.logger.warn(`Mock state listener threw: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}
