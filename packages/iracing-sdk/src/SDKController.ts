/**
 * SDK Controller - Manages the iRacing SDK connection
 * and notifies subscribers of telemetry updates
 */
import {
  createErrorBoundary,
  type ErrorBoundary,
  type ErrorPolicy,
  type HeldError,
  ILogger,
  silentLogger,
  throwHeld,
} from "@iracedeck/logger";

import { IRacingSDK } from "./IRacingSDK.js";
import { type PauseEdge, PauseStateTracker } from "./pause-state-tracker.js";
import { type ReplaySeekHold, ReplayStateTracker } from "./replay-state-tracker.js";
import type { PauseState, ReplayState } from "./telemetry-features.js";
import { buildTemplateContextFromData, type TemplateContext } from "./template-context.js";
import { SessionInfo, TelemetryData } from "./types.js";

export type TelemetryCallback = (telemetry: TelemetryData | null, isConnected: boolean) => void;

/**
 * Telemetry poll interval in milliseconds. iRacing writes shared memory at
 * ~60 Hz (16.67 ms); we poll at 100 Hz (10 ms) and dedupe by `SessionTick`
 * so subscribers see exactly one notification per real iRacing frame —
 * never a duplicate, never a drop.
 *
 * The original ~70 Hz target (14 ms) was theoretically enough to catch
 * every iRacing frame, but `setInterval` drift on Windows under load left
 * gaps where our poll could land before iRacing's next write — surfaced
 * by the frame-miss telemetry as steady "Missed 1 iRacing frame" entries.
 * 10 ms gives ~6 ms of headroom per iRacing frame, well above the typical
 * scheduler jitter, and the extra poll work is cheap because the dedupe
 * short-circuits before any subscriber callback or template-context
 * rebuild fires.
 *
 * Sub-100 ms features (sector timing, precise pit/lap edges, transient
 * `PlayerIncidents` flag detection) all depend on this cadence — see
 * issue #493.
 */
export const TELEMETRY_INTERVAL_MS = 10;

/**
 * The reporter ids of the controller's own work (#1558). The `controller:`
 * prefix keeps them apart from every subscriber id. Every connect attempt
 * (the first one in `start()`, the reconnect poll, re-enabling) runs as
 * `controller:reconnect`, the poll (its native disconnect on a dropped
 * connection included) and `subscribe`'s immediate telemetry read as
 * `controller:update`, and the native disconnect when iRacing terminates or
 * the last subscriber leaves as `controller:disconnect`.
 */
const UPDATE_ID = "controller:update";
const RECONNECT_ID = "controller:reconnect";
const DISCONNECT_ID = "controller:disconnect";
/** The prefix of the reporter id each context-boundary listener is called under (#1656). */
const BOUNDARY_LISTENER_ID_PREFIX = "controller:context-boundary:";
/** The prefix of the reporter id each pause listener is called under (#1759). */
const PAUSE_LISTENER_ID_PREFIX = "controller:pause:";

/**
 * A point past which nothing the plugin sent iRacing can be assumed to still
 * be in effect (#1656): the connection to iRacing was lost (a sim exit, a
 * dropped connection, the last subscriber leaving), the session number
 * changed, or a replay was entered or left (the debounced replay state,
 * {@link SDKController.getReplayState}). Only the connection loss is certain
 * to end such state; whether iRacing keeps it across the other three is not
 * measured, so a listener that holds sim-side state it cannot read back
 * clears it at all four, as the cheaper mistake.
 *
 * A seek is not one of its own, but it can read as two. A seek the plugin
 * makes is held (the replay engine's seek hold), so it never reads as leaving
 * the replay, and the -1 `SessionNum` a seek reads is skipped. A seek made
 * with iRacing's own replay controls is held only by the exit grace
 * (`REPLAY_EXIT_GRACE_MS`, 1 s): one whose blip outlasts it reads as
 * `replay-left` and then `replay-entered`, and a listener clears at both, on
 * the same rule.
 */
export type SimContextBoundary = "connection-lost" | "session-changed" | "replay-entered" | "replay-left";

/**
 * Called once per {@link SimContextBoundary} the controller passes, with the
 * moment it was passed (`Date.now()` clock): state a listener recorded at or
 * before `passedAtMs` is behind the boundary, state recorded after it is not.
 * That is the time the controller saw it, except for `replay-left`, which the
 * debounced state reports only once the exit grace has run out: there it is
 * the first fresh read that no longer showed the replay (#1805), the first
 * one after the last replay sighting, after the end of a seek hold of the
 * plugin's own, or after the plugin's own exit to live. Something sent in the
 * rest of that last second, already live, is kept. Something sent between
 * the last moment the replay was on screen and that read, an interval of a
 * poll or a frame in which nobody knows which side of the exit it fell on, is
 * behind the boundary, on the listeners' rule for a doubt.
 */
export type SimContextBoundaryListener = (boundary: SimContextBoundary, passedAtMs: number) => void;

/** Whatever reports {@link SimContextBoundary}s: `SDKController`, or a stand-in in a test. */
export interface SimContextBoundarySource {
  /** Registers `listener`; the returned function removes it. */
  onContextBoundary(listener: SimContextBoundaryListener): () => void;
}

/** Whatever reports the sim's pause state: `SDKController`, the scenario harness's mock, or a stand-in in a test. */
export interface SimPauseSource {
  /** Registers `listener`, told `true` when the sim's clock stops and `false` when it runs again; the returned function removes it. */
  onPauseChange(listener: (paused: boolean, atMs: number) => void): () => void;
}

export interface SDKControllerOptions {
  /**
   * What a subscriber's throw does (#1558). Under `"report"`, the default and
   * what every plugin build runs, the throw goes to a bounded error reporter
   * under the subscriber's id and delivery carries on: nothing a subscriber
   * throws leaves the controller, and no subscriber's throw stops another.
   * The controller's own failures in its poll, its connect attempts and its
   * disconnect are reported the same way, under `controller:` ids. Under
   * `"rethrow"`, delivery still reaches every subscriber, and the first error
   * is then thrown out of the entry point that delivered (a timer callback,
   * `subscribe`, `setReconnectEnabled`), as is any error of the controller's
   * own; nothing is reported. A test that wants loudness chooses it. Never
   * read from the environment.
   */
  onSubscriberError?: ErrorPolicy;
  /** The reporter's clock, in milliseconds. Defaults to `Date.now()`, read on every call. */
  now?: () => number;
}

export class SDKController implements SimContextBoundarySource, SimPauseSource {
  private readonly sdk: IRacingSDK;
  private readonly logger: ILogger;
  private subscribers = new Map<string, TelemetryCallback>();
  private updateInterval: NodeJS.Timeout | null = null;
  private reconnectInterval: NodeJS.Timeout | null = null;
  private isConnected = false;
  private lastValidTelemetry: TelemetryData | null = null;
  /**
   * The newest read made off the poll (`getCurrentTelemetry`, `subscribe`'s
   * first read) that no poll has processed yet, or null (#1759 review).
   * iRacing hands each buffer to one read only, so the poll reads the buffer
   * such a read took as null; the next poll that reads null processes this
   * read in its place, exactly as a fresh read of its own (`processRead`): the
   * replay state's step, the pause state's step in the view that step reads,
   * the boundaries, the dedupe and the delivery. A poll that reads a buffer
   * drops it, since that buffer is newer. Cleared at the connect-time
   * delivery and in `resetConnection()`.
   */
  private pendingOffPollRead: TelemetryData | null = null;
  private reconnectEnabled = true;
  private templateContextDirty = true;
  private lastTemplateContext: TemplateContext | null = null;
  /**
   * `CamCarIdx` the cached template context was built for. The `focused` prefix
   * depends on the camera target, which can change without `SessionTick`
   * advancing (panning the camera on a paused/scrubbed replay) — so a change
   * here rebuilds the context even though the SessionTick dedupe left the tick
   * "unchanged" (issue #700).
   */
  private lastCamCarIdx: number | undefined;
  /**
   * Optional provider for the live per-car race order (1-based positions indexed
   * by carIdx). Injected from a higher layer (the iRacing translator's
   * `getLiveRacePositions`) because this package sits below it — see
   * `setLivePositionsProvider`. When set, the template context uses this
   * continuously-updating order for driver positions instead of iRacing's
   * start/finish-line-frozen `CarIdxPosition`.
   */
  private livePositionsProvider: (() => readonly number[] | null) | null = null;
  /**
   * iRacing's `SessionTick` value at the last notified frame. We poll
   * faster than iRacing's native write rate (see TELEMETRY_INTERVAL_MS)
   * and skip notifying subscribers when the tick hasn't advanced, so each
   * real iRacing frame produces exactly one downstream notification, save a
   * read that crosses a replay boundary on a repeated tick, delivered once
   * more so the subscribers see the view change (#1759). Reset
   * to `-1` on disconnect / stop so the next connection's first frame
   * always notifies.
   */
  private lastSessionTick = -1;
  /**
   * The one debounced replay state (#1324): whether a replay is on screen and
   * the frame it shows, held through the ~300 ms `IsReplayPlaying` blip after
   * every seek. Stepped on every poll that reads telemetry — in `update()`
   * before the `SessionTick` dedupe, with the off-poll read a null poll
   * processes in its place (`pendingOffPollRead`), and at the connect-time
   * delivery — so a
   * subscriber reads this tick's answer and a repeated tick still counts: in
   * a paused replay the flag's return after a seek's blip can arrive on a
   * deduped tick, and skipping it would let the grace run out on a replay
   * that is still open. Never stepped on the re-delivery of
   * `lastValidTelemetry`, which would re-stamp a stale sighting with a fresh
   * time and stretch the grace. Reset with `lastSessionTick` so a reconnect
   * starts live with nothing sighted.
   */
  private readonly replayState = new ReplayStateTracker();
  /**
   * The context-boundary listeners (#1656), by reporter id. Not subscribers:
   * registering one starts no loop and removing the last stops none.
   */
  private readonly boundaryListeners = new Map<string, SimContextBoundaryListener>();
  private nextBoundaryListenerId = 0;
  /**
   * The last `SessionNum` a fresh read carried that names a session (a whole
   * number from 0), or null since the connection reset. A read of -1 (what
   * iRacing reports while it carries out a replay seek) or a missing field
   * leaves it as it was, so a seek that lands in the same session is not a
   * session change.
   */
  private lastSessionNum: number | null = null;
  /**
   * The view the controller last committed (#1656, #1759): the debounced
   * replay state's `inReplay` as of the last poll, live while false. The one
   * view decision each poll takes, which the replay boundaries are told from,
   * the pause rule decides in and the subscribers read through
   * `getReplayState()` at the poll's time (`pollAtMs`). A fresh read commits
   * it after its replay step (`stepFreshRead`); a null read commits a return
   * to the live view the clock alone decided since (`commitReturnByClock`,
   * #1759 review), since the exit grace runs out between reads too and the
   * translator reads it on the null poll's re-delivery. A null read never
   * sees the view leave the live view: entering a replay takes a read that
   * shows one, and with the sighting dropped at every return nothing else
   * can revive one.
   */
  private lastInReplay = false;
  /**
   * The last read stepped as fresh (`stepFreshRead`), or null since the
   * connection reset (#1759 review). A return to the live view committed on a
   * null poll steps the pause rule with it at that poll's time: it holds the
   * last `SessionTick` the controller knows, so the half second is counted
   * from the return and a later read of the same frozen tick is no advance.
   * Never stepped into the replay state again, which would re-stamp an old
   * sighting.
   */
  private lastFreshRead: TelemetryData | null = null;
  /**
   * The wall time of the poll in progress (`update()`, or a connect attempt's
   * delivery in `tryConnect()`), or null between polls (#1759 review). Every
   * decision of a poll is taken at this one time, and `getReplayState()`
   * reads at it by default until the poll returns, so a subscriber reads the
   * view its poll committed even when the deliveries before it outlast the
   * exit grace's end.
   */
  private pollAtMs: number | null = null;
  /**
   * The one pause state (#1759): whether the sim's clock has stood still for
   * `SIM_PAUSE_THRESHOLD_MS` while connected and in the live view. Stepped on
   * every poll that reads, a null read included, with the view of that poll:
   * a fresh read in `stepFreshRead`, after the replay state's step and before
   * the boundaries it crosses are told, and a null read in `update()` in the
   * view that poll commits, which is the last fresh read's unless the clock
   * has returned it to the live view (then stepped with the last fresh read,
   * as the first read back in the view), before its re-delivery of
   * `lastValidTelemetry`; both before the `SessionTick` dedupe, and at the
   * connect-time delivery.
   * Out of the live view it decides no pause and ends one (amended
   * 2026-11-30). A read made off the poll (`getCurrentTelemetry`,
   * `subscribe`'s first read) steps nothing itself: the next poll that reads
   * null processes it as its own fresh read (`pendingOffPollRead`), so it is
   * stepped at the poll's time, in the view its own replay step reads.
   * Reset to running in `resetConnection()`.
   */
  private readonly pauseState = new PauseStateTracker();
  /** The pause listeners (#1759), by reporter id. Not subscribers, as the context-boundary listeners are not. */
  private readonly pauseListeners = new Map<string, (paused: boolean, atMs: number) => void>();
  private nextPauseListenerId = 0;
  /**
   * When the first fresh read that no longer showed the replay was (#1805), or
   * null while the reads show one: a read with the flag set, one in a saved
   * replay, and one inside a seek hold of the plugin's own all show it. It is
   * the moment a `replay-left` is told with ({@link replayLeftAt}): the
   * replay is known to be off screen from here, and anything sent between the
   * last moment it was on screen and this read is on an unknown side of the
   * exit. Kept by every read stepped as fresh (`stepFreshRead`), an off-poll
   * read a null poll processes included, at the poll's time.
   */
  private replayUnshownSince: number | null = null;
  /**
   * The error boundary around every subscriber call and every piece of the
   * controller's own work (#1558), under the policy of
   * {@link SDKControllerOptions.onSubscriberError}.
   */
  private readonly boundary: ErrorBoundary;

  constructor(sdk: IRacingSDK, logger: ILogger = silentLogger, options: SDKControllerOptions = {}) {
    this.sdk = sdk;
    this.logger = logger;
    // A subscriber that unsubscribes itself and then throws leaves no error
    // keys behind: its `unsubscribe` ran before the throw was reported.
    this.boundary = createErrorBoundary({
      logger,
      now: options.now,
      policy: options.onSubscriberError,
      isRegistered: (id) => this.subscribers.has(id) || this.boundaryListeners.has(id) || this.pauseListeners.has(id),
    });
  }

  /**
   * Subscribe to telemetry updates. A callback that throws stays subscribed
   * and is called on the next delivery like any other (#1558).
   *
   * Subscribing an id that is already subscribed replaces its callback, and
   * forgets the old callback's error counts: the new one's first throw is a
   * first occurrence, logged in full. Nothing a subscriber or the immediate
   * read throws leaves `subscribe` under `"report"`, so the callback is never
   * registered without the caller getting control back.
   */
  subscribe(id: string, callback: TelemetryCallback): void {
    const wasEmpty = this.subscribers.size === 0;

    if (this.subscribers.has(id)) this.boundary.forget(id);

    this.subscribers.set(id, callback);

    // Start updates if this is the first subscriber. Checked before the `set`:
    // re-subscribing the sole subscriber leaves the size at 1, and starting
    // again would leak the running pair of intervals.
    const startHeld = wasEmpty ? this.start() : undefined;

    // Immediately notify the new subscriber of current state. The read is the
    // controller's own work, so a throw from it is reported as the poll's
    // would be, and the subscriber is still notified, with no telemetry. It
    // steps nothing here: the poll will not see the buffer it took, so it is
    // kept for the next poll to process as its own (#1759 review: the read
    // that ends a pause by leaving the view must step the replay state and
    // reach the translator before anything restarts on the resume).
    // So the step #1805 weighed for this read is not taken here: the next
    // poll tells any boundary it crosses, before its subscribers hear it,
    // and until then `replayBoundaryPending()` and the reader's own look at
    // the read cover a subscriber that acts on it at once.
    // Every caller subscribes from a deck event or at startup, never inside
    // a poll's dispatch; one that did would step nothing mid-dispatch
    // either, its read waiting for the next poll like any other.
    let telemetry = null as TelemetryData | null;
    const readHeld = this.boundary.run(UPDATE_ID, () => {
      telemetry = this.sdk.getTelemetry();

      if (telemetry) this.keepOffPollRead(telemetry);

      return undefined;
    });
    const held = this.boundary.call(id, () => callback(telemetry, this.isConnected));

    throwHeld(startHeld ?? readHeld ?? held);
  }

  /**
   * Unsubscribe from telemetry updates. Flushes the id's unreported error
   * counts as one `warn` line and drops them, since ids (action contexts)
   * come and go. When the last subscriber leaves, the loops stop and the SDK
   * disconnects; a throw from that disconnect is reported as
   * `controller:disconnect` (thrown after the reset under `"rethrow"`).
   */
  unsubscribe(id: string): void {
    this.subscribers.delete(id);
    this.boundary.forget(id);

    // Stop updates if no more subscribers
    if (this.subscribers.size === 0) {
      throwHeld(this.stop());
    }
  }

  /**
   * Start the update and reconnect loops, then make the first connect attempt.
   *
   * Both intervals exist before the first `tryConnect()` (#1558): that attempt
   * delivers to subscribers, and whatever it throws must not leave the
   * controller without its loops. `start()` runs only for the first
   * subscriber, so a half-done start would never be retried.
   */
  private start(): HeldError {
    // Start reconnect polling (every 2 seconds when offline)
    this.reconnectInterval = setInterval(() => {
      throwHeld(
        this.boundary.run(RECONNECT_ID, () => {
          // Skip reconnection attempts if disabled (iRacing not running)
          if (!this.reconnectEnabled) {
            return undefined;
          }

          const sdkConnected = this.sdk.isConnected();

          // Reconnect if SDK disconnected, or if SDK reconnected but we haven't updated our state
          if (!sdkConnected || (sdkConnected && !this.isConnected)) {
            this.logger.info("[SDKController] Attempting reconnect...");

            return this.tryConnect();
          }

          return undefined;
        }),
      );
    }, 2000);

    // Start the telemetry poll. It runs every TELEMETRY_INTERVAL_MS (10 ms);
    // the SessionTick dedupe in update() then delivers at iRacing's ~60 Hz
    // write rate, one delivery per real frame (issue #493).
    this.updateInterval = setInterval(() => {
      throwHeld(this.boundary.run(UPDATE_ID, () => (this.sdk.isConnected() ? this.update() : undefined)));
    }, TELEMETRY_INTERVAL_MS);

    // Try initial connection
    return this.boundary.run(RECONNECT_ID, () => this.tryConnect());
  }

  /**
   * Stop the update and reconnect loops, disconnect and reset the connection
   * state. The native disconnect runs inside the boundary as
   * `controller:disconnect`, so a throw from it never skips the reset; under
   * `"rethrow"` it is returned held, to be thrown once the reset is done.
   */
  private stop(): HeldError {
    if (this.reconnectInterval) {
      clearInterval(this.reconnectInterval);
      this.reconnectInterval = null;
    }

    if (this.updateInterval) {
      clearInterval(this.updateInterval);
      this.updateInterval = null;
    }

    const disconnectHeld = this.boundary.run(DISCONNECT_ID, () => {
      this.sdk.disconnect();

      return undefined;
    });

    const resetHeld = this.resetConnection();

    return disconnectHeld ?? resetHeld;
  }

  /**
   * The one reset of the connection state, wherever the connection ends: the
   * last subscriber leaving (`stop`), a connect attempt that finds iRacing
   * gone (`tryConnect`), the poll noticing the drop (`update`) and the app
   * monitor's exit (`setReconnectEnabled(false)`). Forgets the cached read and
   * template context and any off-poll read no poll processed, resets the
   * `SessionTick` dedupe so the next connection's
   * first frame always notifies (#493), starts the replay state live with
   * nothing sighted (#1324) and the session unknown, and the pause state
   * running (#1759). Then it tells the pause listeners the sim runs again when
   * the connection ended a pause, and every context-boundary listener that
   * the connection was lost (#1656), in that order and before any subscriber
   * hears of it. Returns the first listener error held under `"rethrow"`.
   */
  private resetConnection(): HeldError {
    const nowMs = Date.now();

    this.isConnected = false;
    this.lastValidTelemetry = null;
    this.pendingOffPollRead = null;
    this.lastTemplateContext = null;
    this.templateContextDirty = true;
    this.lastSessionTick = -1;
    this.replayState.reset();
    this.lastSessionNum = null;
    this.lastInReplay = false;
    this.lastFreshRead = null;
    this.replayUnshownSince = null;

    const pauseEdge = this.pauseState.reset(nowMs);
    const pauseHeld = pauseEdge ? this.notifyPause(pauseEdge) : undefined;
    const boundaryHeld = this.notifyBoundary("connection-lost", nowMs);

    return pauseHeld ?? boundaryHeld;
  }

  /**
   * Try to connect to iRacing. Runs only inside the error boundary, as
   * `controller:reconnect`, since `sdk.connect()` can throw.
   *
   * The update loop skips `update()` while the SDK reads disconnected, so a
   * dropped connection is noticed here, by the reconnect poll. A connection
   * the controller still holds while the SDK no longer reports it was lost,
   * whether or not the connect below finds iRacing back: iRacing can drop
   * and return between two polls, and a connect that succeeds at once must
   * still not carry the old connection's state (its `SessionTick` dedupe, its
   * replay state and session, the cached read, the director focus a
   * context-boundary listener keeps) into the new one. So the loss is reset,
   * told to the listeners and the subscribers first, and only then is the
   * connect attempted. The attempt and its delivery run as one poll
   * (`asOnePoll`).
   */
  private tryConnect(): HeldError {
    return this.asOnePoll((nowMs) => this.tryConnectAt(nowMs));
  }

  /** `tryConnect()`'s work, every decision of it taken at `nowMs`, the poll's time. */
  private tryConnectAt(nowMs: number): HeldError {
    const lostHeld = this.isConnected && !this.sdk.isConnected() ? this.loseConnection() : undefined;
    const wasConnected = this.isConnected;
    const connected = this.sdk.connect();

    // Notify subscribers if connection state changed
    if (connected !== wasConnected) {
      let held: HeldError;

      if (connected) {
        this.isConnected = true;
        this.logger.info("[SDKController] Connected to iRacing");
      } else {
        // The controller read connected and so did the SDK, yet the connect
        // failed: nothing of the last connection may reach a read made
        // meanwhile.
        this.logger.info("[SDKController] Disconnected from iRacing");
        held = this.resetConnection();
      }

      // Notify all subscribers of connection state change. The read this
      // delivers is a fresh one, stepped like a poll's: the replay state, the
      // pause state in the view that step reads (#1759; the first read of a
      // connection is an advance, so this tells no change) and then the
      // boundaries (#1324, #1656). A null read steps the pause state alone.
      // An off-poll read made before it belongs to no poll of this
      // connection, and this read is as fresh, so it is dropped.
      const telemetry = this.sdk.getTelemetry();

      this.pendingOffPollRead = null;

      if (connected) held = telemetry ? this.stepFreshRead(telemetry, nowMs).held : this.stepPause(null, nowMs).held;

      // Fan out before combining, so under "rethrow" a held listener error
      // never stops the subscribers from hearing of the change.
      const notified = this.notifySubscribers(telemetry);

      return lostHeld ?? held ?? notified;
    }

    return lostHeld;
  }

  /**
   * The connection the reconnect poll found dropped: reset (which tells the
   * context-boundary listeners) and tell the subscribers, as every other
   * loss does. Returns the first error held under `"rethrow"`.
   */
  private loseConnection(): HeldError {
    this.logger.info("[SDKController] Disconnected from iRacing");

    const resetHeld = this.resetConnection();
    // Fan out before combining, as in `update()`.
    const notified = this.notifySubscribers(null);

    return resetHeld ?? notified;
  }

  /**
   * Steps the replay state with one fresh telemetry read (#1324), then the
   * pause state with the same read in the view that step reads (#1759), and
   * then tells the context-boundary listeners of each boundary the read
   * crossed (#1656): `SessionNum` moving from one session to another, and the
   * debounced replay state entering or leaving a replay.
   *
   * The pause state needs this poll's view, since out of the live view it
   * decides no pause and ends one (amended 2026-11-30), so it steps after the
   * replay state. Its edge is told before the boundaries, as a disconnect
   * tells "running" before `connection-lost`: a pause the view's leaving
   * ends is told before `replay-entered`, and a resume a session change's
   * advance brings before `session-changed`. Both come before the dedupe, so
   * before the subscribers hear the tick.
   *
   * The replay boundaries follow the debounced state, not the raw flag: the
   * blip after a seek the plugin makes is held and is no boundary, while a
   * blip of a seek made with iRacing's own controls that outlasts the exit
   * grace reads as a leave and then an enter (the {@link SimContextBoundary}
   * type). The grace running out on a paused replay is seen on the next poll,
   * which steps whether or not the tick advanced, or, when that poll reads
   * nothing, commits the return there (`commitReturnByClock`). A leave is
   * told with the first fresh read that no longer showed the replay
   * ({@link replayLeftAt}, #1805), not with the last moment it was on screen:
   * the real exit fell somewhere between the two. `getSessionInfo` is cached
   * on the SDK by its update counter, so the per-poll read costs a header
   * check. `nowMs` is the poll's
   * time. Returns the first listener error held under `"rethrow"`, and
   * whether this read crossed a replay boundary (`replay-entered` or
   * `replay-left`), which `processRead` delivers past its dedupe.
   */
  private stepFreshRead(telemetry: TelemetryData, nowMs: number): { held: HeldError; crossedView: boolean } {
    // Read before the step: the one that sees the grace run out drops the
    // sighting this is worked out from.
    const lastShownAt = this.replayState.lastShownAt();

    this.replayState.step(telemetry, this.sdk.getSessionInfo(), nowMs);
    this.noteReplayShown(telemetry, lastShownAt, nowMs);
    this.lastFreshRead = telemetry;

    const crossed: Array<readonly [SimContextBoundary, number]> = [];
    const sessionNum = telemetry.SessionNum;

    if (typeof sessionNum === "number" && Number.isInteger(sessionNum) && sessionNum >= 0) {
      const changed = this.lastSessionNum !== null && sessionNum !== this.lastSessionNum;

      this.lastSessionNum = sessionNum;

      if (changed) crossed.push(["session-changed", nowMs]);
    }

    const { inReplay } = this.replayState.read(nowMs);
    const crossedView = inReplay !== this.lastInReplay;

    if (crossedView) {
      this.lastInReplay = inReplay;
      crossed.push(inReplay ? ["replay-entered", nowMs] : ["replay-left", this.replayLeftAt(lastShownAt, nowMs)]);
    }

    const pause = this.stepPause(telemetry, nowMs);
    let held = pause.held;

    for (const [boundary, passedAtMs] of crossed) {
      const boundaryHeld = this.notifyBoundary(boundary, passedAtMs);

      held ??= boundaryHeld;
    }

    return { held, crossedView };
  }

  /**
   * Keeps {@link replayUnshownSince} over one fresh read at `nowMs`, stepped
   * already: `lastShownAt` is the last moment the replay could be taken to be
   * on screen as of before that step. A read with the flag set shows the
   * replay, as does any read in a saved replay (which has no live to leave
   * for; the read that finds the session no longer one is the first that does
   * not) and one inside a seek hold of the plugin's own, whose end is still
   * ahead. The first read that shows none of these is the one recorded, and
   * one recorded before a later hold's end is recorded anew, so the time is
   * never before the last moment the replay was on screen.
   */
  private noteReplayShown(telemetry: TelemetryData, lastShownAt: number | null, nowMs: number): void {
    const shown =
      telemetry.IsReplayPlaying === true ||
      this.replayState.read(nowMs).replayOnlySession ||
      (lastShownAt !== null && nowMs < lastShownAt);

    if (shown) {
      this.replayUnshownSince = null;
    } else if (this.replayUnshownSince === null || (lastShownAt !== null && this.replayUnshownSince < lastShownAt)) {
      this.replayUnshownSince = nowMs;
    }
  }

  /**
   * The moment a `replay-left` committed at `nowMs` is told with (#1805): the
   * first fresh read that no longer showed the replay, when there is one at or
   * after `lastShownAt`, the last moment the replay could be taken to be on
   * screen as of before the commit; else `nowMs`. A fresh read that tells the
   * leave has just recorded itself or an earlier one. A null poll that commits
   * a return by the clock (`commitReturnByClock`) has one too, since the
   * clock only ends a sighting once a read stopped showing the replay, unless
   * a seek hold set since that read ended later than it. Then the leave is
   * told with the poll's own time, so whatever was sent up to now is behind
   * the boundary.
   */
  private replayLeftAt(lastShownAt: number | null, nowMs: number): number {
    const since = this.replayUnshownSince;

    return since !== null && (lastShownAt === null || since >= lastShownAt) ? Math.min(since, nowMs) : nowMs;
  }

  /**
   * Tell every context-boundary listener of `boundary`, passed at
   * `passedAtMs`, in registration order, each inside the error boundary under
   * its own id, so a throw neither leaves the controller nor stops another
   * listener (#1558).
   */
  private notifyBoundary(boundary: SimContextBoundary, passedAtMs: number): HeldError {
    this.logger.debug(`[SDKController] Context boundary: ${boundary}`);

    return this.boundary.callEach(this.boundaryListeners, (listener) => listener(boundary, passedAtMs));
  }

  /**
   * Steps the pause state with one poll's read, `null` for a read that
   * returned nothing (#1759), in the view this poll committed
   * (`lastInReplay`): for a fresh read the view its replay step reads, which
   * `stepFreshRead` commits first, and for a null one the last fresh read's,
   * or the live view when the clock has returned it there since
   * (`commitReturnByClock`, which the null poll runs first). Tells the pause
   * listeners when that changed it. Returns the edge, or null, and the first
   * listener error held under `"rethrow"`.
   */
  private stepPause(telemetry: TelemetryData | null, nowMs: number): { edge: PauseEdge | null; held: HeldError } {
    const edge = this.pauseState.step(telemetry, nowMs, !this.lastInReplay);

    return { edge, held: edge ? this.notifyPause(edge) : undefined };
  }

  /**
   * Keeps a read made off the poll (#1759 review): cached as the read a null
   * poll re-delivers, and kept for the next poll that reads null to process
   * as its own fresh read, the newest such read winning. iRacing hands each
   * buffer to one read, so the poll reads the buffer such a read took as
   * null; processed by that poll it steps the replay state, so a garage read
   * taken here still moves the debounced view the translator reads and the
   * pause rule decides in, and the pause state, at the poll's time, so a
   * resume it shows is told before the subscribers hear it however late the
   * poll comes. Steps nothing and tells nobody itself: within one poll
   * interval nothing decides, and a pause or a boundary is only ever decided
   * on a poll.
   */
  private keepOffPollRead(telemetry: TelemetryData): void {
    this.lastValidTelemetry = telemetry;
    this.pendingOffPollRead = telemetry;
  }

  /**
   * Tell every pause listener of `edge`, in registration order, each inside
   * the error boundary under its own id, so a throw neither leaves the
   * controller nor stops another listener (#1558, #1759).
   */
  private notifyPause(edge: PauseEdge): HeldError {
    this.logger.info(edge.paused ? "[SDKController] Sim paused" : "[SDKController] Sim running again");

    return this.boundary.callEach(this.pauseListeners, (listener) => listener(edge.paused, edge.atMs));
  }

  /**
   * Runs `work` as one poll at one time (#1759 review): `nowMs`, read once, is
   * the time every decision of the poll is taken at (the replay step, the view
   * it commits, the pause step, the boundaries' moments), and until `work`
   * returns it is `pollAtMs`, the time `getReplayState()` reads at by
   * default. So the translator, reading the debounced view inside the poll's
   * delivery, reads the view the poll committed, even when the deliveries
   * before it run past the moment the exit grace ends: that moment belongs to
   * the next poll, for the boundaries, the pause rule and the subscribers
   * alike. The time of a poll this one runs inside (a subscriber re-enabling
   * reconnecting starts a connect attempt inside a delivery) is restored
   * afterwards, a throw included.
   */
  private asOnePoll(work: (nowMs: number) => HeldError): HeldError {
    const outerPollAtMs = this.pollAtMs;
    const nowMs = Date.now();

    this.pollAtMs = nowMs;

    try {
      return work(nowMs);
    } finally {
      this.pollAtMs = outerPollAtMs;
    }
  }

  /**
   * A return to the live view the clock alone decided since the last fresh
   * read, committed on a poll that read nothing (#1759 review), or null when
   * there is none. The exit grace runs out on wall time, so a fresh read back
   * in the car (`IsReplayPlaying` false, the grace running) followed by null
   * polls reads live through `getReplayState()` on the poll the grace ends
   * on, which the null poll's re-delivery hands the translator, while the
   * view last committed still says replay. Left there, the translator would
   * publish the return while the pause rule kept deciding out of the live
   * view, with no fresh read to correct it, so a stall in the returned view
   * would never read as a pause. So the null poll commits the return itself:
   * it settles the replay state (the sighting the grace ran from is dropped,
   * as a step past the grace drops it, so no later seek hold revives it),
   * sets the view live, and returns the moment `replay-left` is told with,
   * as `stepFreshRead` tells it (`replayLeftAt`, #1805): the first fresh read
   * that no longer showed the replay, or this poll's time with none. Its
   * caller steps the pause rule from the return and tells the boundary.
   *
   * Only a return: a null poll never sees the view leave the live view.
   * Entering a replay takes a read that shows one, the clock only ever ends
   * a sighting, and with the sighting dropped at every return no hold can
   * revive one.
   */
  private commitReturnByClock(nowMs: number): { passedAtMs: number } | null {
    if (!this.lastInReplay) return null;

    const lastShownAt = this.replayState.lastShownAt();

    this.replayState.settle(nowMs);

    if (this.replayState.read(nowMs).inReplay) return null;

    this.lastInReplay = false;

    return { passedAtMs: this.replayLeftAt(lastShownAt, nowMs) };
  }

  /**
   * Update telemetry and notify subscribers, as one poll (`asOnePoll`). Runs
   * only inside the error boundary, as `controller:update`.
   */
  private update(): HeldError {
    return this.asOnePoll((nowMs) => this.updateAt(nowMs));
  }

  /** `update()`'s work, every decision of it taken at `nowMs`, the poll's time. */
  private updateAt(nowMs: number): HeldError {
    // Only update if SDK thinks it's connected
    if (!this.sdk.isConnected()) {
      // SDK not connected, but we might have thought we were
      if (this.isConnected) {
        this.logger.info("[SDKController] Disconnected from iRacing");
        // The native call runs in its own boundary step, so a throw from it
        // never skips the reset or the fan-out below.
        const disconnectHeld = this.boundary.run(UPDATE_ID, () => {
          this.sdk.disconnect();

          return undefined;
        });

        const resetHeld = this.resetConnection();

        // Fan out before combining, so under "rethrow" a held disconnect error
        // never stops the subscribers from hearing of the disconnect.
        const notified = this.notifySubscribers(null);

        return disconnectHeld ?? resetHeld ?? notified;
      }

      return undefined;
    }

    // SDK is connected, get telemetry
    const telemetry = this.sdk.getTelemetry();
    // A read made off the poll since the last one took the buffer this poll
    // would have read (#1759 review). A poll that reads null processes it in
    // its place; one that reads a buffer drops it, since that buffer is newer.
    // Taken before anything runs, so an off-poll read a subscriber makes
    // during this poll's delivery waits for the next poll.
    const offPollRead = this.pendingOffPollRead;

    this.pendingOffPollRead = null;

    if (telemetry) return this.processRead(telemetry, false, nowMs);

    if (offPollRead) return this.processRead(offPollRead, true, nowMs);

    // Check if telemetry is null (could happen during buffer update).
    // A null read first commits a return to the live view the exit grace
    // running out has made since the last fresh read (#1759 review), so the
    // pause rule, the boundaries and the translator's read of the re-delivery
    // share one view. It then steps the pause state (#1759) in the view this
    // poll committed: on the return, with the last fresh read, the first read
    // back in the live view, so the half second counts from the return and a
    // later read of the same frozen tick is no advance; otherwise with
    // nothing. Then the boundary, then the re-delivery: the established
    // order, pause edge first, and a pause comes before this poll's
    // re-delivery.
    const returned = this.commitReturnByClock(nowMs);
    const pauseHeld = this.stepPause(returned ? this.lastFreshRead : null, nowMs).held;
    const boundaryHeld = returned ? this.notifyBoundary("replay-left", returned.passedAtMs) : undefined;

    // Use last valid telemetry if available to avoid blinking. The replay
    // state is NOT stepped with it: that read was stepped when it was fresh,
    // and stepping it again would re-stamp an old sighting.
    if (this.lastValidTelemetry) {
      // Fan out before combining, so under "rethrow" a held listener error
      // never stops the subscribers from hearing the re-delivery.
      const redelivered = this.notifySubscribers(this.lastValidTelemetry);

      return pauseHeld ?? boundaryHeld ?? redelivered;
    }

    return pauseHeld ?? boundaryHeld;
  }

  /**
   * One poll's fresh read: the one the poll read, or the off-poll read that
   * took the buffer this poll read as null (`tookOffPoll`, #1759 review),
   * processed alike. Steps the replay state, then the pause state in the view
   * it reads, then tells the boundaries (`stepFreshRead`), then dedupes by
   * `SessionTick` and delivers. The one difference is a repeated tick: a poll
   * that read it delivers nothing, while a poll that read null re-delivers,
   * as every null poll does, the read it holds, which is this one. `nowMs` is
   * the poll's time.
   */
  private processRead(telemetry: TelemetryData, tookOffPoll: boolean, nowMs: number): HeldError {
    // Every fresh read steps the replay state, then the pause state in the
    // view it reads, then tells the boundaries, all before the dedupe below:
    // a repeated tick carries the flag and the frozen clock too (#1324,
    // #1759), and a resume is told before the subscribers hear the advancing
    // tick.
    const { held: steppedHeld, crossedView } = this.stepFreshRead(telemetry, nowMs);

    // Dedupe by iRacing's `SessionTick`. We poll faster than iRacing's
    // 60 Hz write rate (see TELEMETRY_INTERVAL_MS) so the same tick will
    // be read by 1–2 polls in a row; firing subscribers only on a tick
    // change keeps downstream work (template context rebuild, action
    // re-renders) at iRacing's native cadence regardless of poll rate.
    // `SessionTick` undefined falls through (no field on this build of
    // the SDK headers) — we still notify so we don't silently break
    // legacy paths.
    //
    // A read that crosses a replay boundary passes it with a repeated tick,
    // once (#1759): the debounced view changed on this read, so the
    // translator must see it now, or the live-view edge and its teardown
    // wait for the clock to run. Getting out of the car stalls the clock
    // through the garage load, and no pause is decided out of the live
    // view, so in that window nothing else silences the live audio. It also
    // carries the read that ended a pause by leaving the view: the listeners
    // have been told "running", and an engine's resume (the radar's loop,
    // the spotter's timers) restarts from what the frozen sim showed unless
    // the translator, in this same synchronous run, publishes the leave and
    // its teardown. Repeated ticks within one view stay deduped.
    const tick = telemetry.SessionTick;

    if (tick !== undefined && tick === this.lastSessionTick && !crossedView) {
      if (!tookOffPoll) return steppedHeld;

      // Fan out before combining, as on the null poll's re-delivery.
      const redelivered = this.notifySubscribers(telemetry);

      return steppedHeld ?? redelivered;
    }

    this.lastSessionTick = tick ?? -1;

    // Cache the valid telemetry
    this.lastValidTelemetry = telemetry;
    this.templateContextDirty = true;

    const notified = this.notifySubscribers(telemetry);

    return steppedHeld ?? notified;
  }

  /**
   * Notify every subscriber, in subscription order, each inside the error
   * boundary (#1558). This is the only place the subscriber map is iterated,
   * and the order is load-bearing for the replay recorder (#1468):
   * `initializeSimEventsIracing` subscribes the translator before it, so every
   * event the recorder publishes on a tick comes after the translator's, the
   * order `sim-events-iracing`'s `tick-order.ts` checks the Race Engineer's
   * `endsOn` contracts against, and the recorder reads the replay state once
   * the translator's tick has run (`replay-recorder.ts`). The Elgato extension
   * does not depend on it: it ticks on `sim.onTick` (#1500). A throwing
   * subscriber does not stop the ones after it, and is reported under its own
   * id, so the controller work this runs inside never reports it again under a
   * `controller:` id; under
   * `"rethrow"` the first error is returned, to be thrown once the entry
   * point's work is done.
   */
  private notifySubscribers(data: TelemetryData | null): HeldError {
    return this.boundary.callEach(this.subscribers, (callback) => callback(data, this.isConnected));
  }

  /**
   * Get current connection status
   */
  getConnectionStatus(): boolean {
    return this.isConnected;
  }

  /**
   * Registers a listener for each {@link SimContextBoundary} the controller
   * passes (#1656): told of a connection loss by the one connection reset,
   * before any subscriber hears of it, and of a session change or a replay
   * entered or left on the fresh read that shows it. It is not a subscriber:
   * registering starts no poll and removing the last stops none, so a holder
   * of sim-side state (`createSDK` wires the camera's director-focus record
   * here) can listen for the life of the process without keeping iRacing
   * connected. A listener's throw is reported like a subscriber's (#1558).
   * The returned function removes the listener.
   */
  onContextBoundary(listener: SimContextBoundaryListener): () => void {
    const id = `${BOUNDARY_LISTENER_ID_PREFIX}${this.nextBoundaryListenerId++}`;

    this.boundaryListeners.set(id, listener);

    return () => {
      if (this.boundaryListeners.delete(id)) this.boundary.forget(id);
    };
  }

  /**
   * Registers a listener for the sim's pause state (#1759): told `true` on the
   * poll that finds the clock has stood still for `SIM_PAUSE_THRESHOLD_MS` in
   * the live view, before that poll's re-delivery to the subscribers, and
   * `false` on the first poll that reads an advance, before the subscribers
   * hear it, on the first poll out of the live view, before its
   * `replay-entered` boundary and its subscribers, or when the connection
   * ends while paused, before the `connection-lost` boundary. Out of the live
   * view no pause is decided (amended 2026-11-30).
   * Each change is told once, with the moment it was decided (`Date.now()`
   * clock). Like a context-boundary listener it is not a subscriber:
   * registering starts no poll and removing the last stops none. A
   * listener's throw is reported like a subscriber's, under
   * `controller:pause:<n>` (#1558). The returned function removes it.
   */
  onPauseChange(listener: (paused: boolean, atMs: number) => void): () => void {
    const id = `${PAUSE_LISTENER_ID_PREFIX}${this.nextPauseListenerId++}`;

    this.pauseListeners.set(id, listener);

    return () => {
      if (this.pauseListeners.delete(id)) this.boundary.forget(id);
    };
  }

  /**
   * Enable or disable reconnection attempts.
   * Used by app monitor to pause reconnection when iRacing is not running.
   *
   * When disabled, actively disconnects if currently connected (since iRacing
   * has terminated and the connection is no longer valid).
   */
  setReconnectEnabled(enabled: boolean): void {
    this.reconnectEnabled = enabled;
    this.logger.info(`[SDKController] Reconnect ${enabled ? "enabled" : "disabled"}`);

    if (!enabled && this.isConnected) {
      // iRacing terminated - disconnect immediately and notify subscribers
      this.logger.info("[SDKController] Disconnecting (app terminated)");
      // Only the native call runs inside the boundary: a throw from it must
      // not skip the reset or the fan-out, since with reconnecting disabled
      // no poll would ever correct a controller left reading connected.
      const disconnectHeld = this.boundary.run(DISCONNECT_ID, () => {
        this.sdk.disconnect();

        return undefined;
      });

      const resetHeld = this.resetConnection();

      // Fan out before combining, so under "rethrow" a held disconnect error
      // never stops the subscribers from hearing of the disconnect.
      const notified = this.notifySubscribers(null);

      throwHeld(disconnectHeld ?? resetHeld ?? notified);
    } else if (enabled && this.subscribers.size > 0 && !this.isConnected) {
      // Re-enabling and we have subscribers - try to connect immediately.
      // `sdk.connect()` can throw, so the attempt runs inside the same
      // boundary as the reconnect poll's.
      throwHeld(this.boundary.run(RECONNECT_ID, () => this.tryConnect()));
    }
  }

  /**
   * Get current telemetry (for synchronous access)
   * Returns cached telemetry if fresh read fails
   */
  getCurrentTelemetry(): TelemetryData | null {
    const telemetry = this.sdk.getTelemetry();

    if (telemetry) {
      // The poll will not see this buffer: kept for the next poll to
      // process as its own (#1759 review).
      this.keepOffPollRead(telemetry);

      return telemetry;
    }

    // Return cached telemetry if available
    return this.lastValidTelemetry;
  }

  /**
   * Get session info (YAML data parsed to object)
   */
  getSessionInfo(): SessionInfo | null {
    return this.sdk.getSessionInfo();
  }

  /**
   * The debounced replay state as of `nowMs` (#1324): whether a replay is on
   * screen and the frame it shows. Every "in a replay" decision reads this,
   * never `telemetry.IsReplayPlaying`, which drops for ~300 ms after each
   * seek. The grace runs on wall time, so a read between polls (a key press,
   * a dial turn) sees it expire. A read inside a poll (a subscriber's, during
   * its delivery) reads at the poll's time by default, so it agrees with the
   * view that poll committed for its boundaries and its pause step (#1759
   * review). `nowMs` is injectable for tests.
   */
  getReplayState(nowMs: number = this.pollAtMs ?? Date.now()): ReplayState {
    return this.replayState.read(nowMs);
  }

  /**
   * The sim's pause state (#1759): whether it is paused, since when
   * (`sinceMs`, the poll or the connection reset that last changed it), and
   * the last `SessionTick` and advance the rule measures from. It changes on
   * a poll only, never with the clock alone, so a read between polls sees
   * what the listeners were last told.
   */
  getPauseState(): PauseState {
    return this.pauseState.read();
  }

  /**
   * Whether the debounced replay state as of `nowMs` has entered or left a
   * replay that the context-boundary listeners have not been told of yet
   * (#1805). {@link getReplayState} runs the exit grace on wall time, while
   * `replay-left` is told on the next poll (one that reads, or a null one,
   * `commitReturnByClock`), so for up to a poll after the grace runs out, or
   * for as long as the plugin's own thread keeps the poll waiting, the state
   * reads live while a listener still holds what it recorded in the replay
   * (the camera's director focus). A reader that acts on both the state and
   * such a record waits while this is true: the next poll tells the boundary.
   * Read on wall time by default, inside a poll too, where it says whether
   * the view has moved on since that poll committed it. `nowMs` is injectable
   * for tests.
   */
  replayBoundaryPending(nowMs: number = Date.now()): boolean {
    return this.replayState.read(nowMs).inReplay !== this.lastInReplay;
  }

  /**
   * Tells the replay state that the plugin's own `goToEnd` was just sent:
   * outside a saved replay the command leaves the replay for the car
   * at once, so the grace is dropped rather than holding the old replay frame
   * for a second (#1230). In a saved replay it is only a seek and nothing
   * changes. Call it only for a command that was actually sent; whether it
   * changed anything is not reported, since no caller has a use for it.
   * `nowMs` is injectable for tests.
   */
  noteReplayLeftForLive(nowMs: number = Date.now()): void {
    this.replayState.noteLeftForLive(nowMs);
  }

  /**
   * Tells the replay state how long a seek of the plugin's own still holds
   * the replay (#1429): `hold.remainingMs` from `nowMs`, never past the last
   * replay sighting plus `hold.maxPastSightingMs`, or null once none is under
   * way. While iRacing carries out a seek the ticks read as the car until the
   * cursor lands, which outlasts the exit grace on a long jump or a sustained
   * dial spin; the replay engine's command gate, which knows its seek is out,
   * says so here at the end of each of its changes. The hold only extends a
   * replay the ticks have sighted, never makes one, its release restarts the
   * grace, and the cap stops moves sent from the car from renewing it. A
   * remaining duration, not a time, so the engine's clock need not be this
   * one. `nowMs` is injectable for tests.
   */
  noteReplaySeekHold(hold: ReplaySeekHold | null, nowMs: number = Date.now()): void {
    this.replayState.holdForSeek(hold, nowMs);
  }

  /**
   * Get the current template context (lazy-built, cached per tick).
   * Returns null when not connected or no telemetry available.
   */
  getCurrentTemplateContext(): TemplateContext | null {
    const telemetry = this.getCurrentTelemetry();

    if (!telemetry) return null;

    const camCarIdx = telemetry.CamCarIdx;

    if (this.templateContextDirty || !this.lastTemplateContext || camCarIdx !== this.lastCamCarIdx) {
      const sessionInfo = this.getSessionInfo();
      // The order goes in as a provider: the lazy context asks for it only when a
      // driver or session variable is read (#1339).
      this.lastTemplateContext = buildTemplateContextFromData(telemetry, sessionInfo, () =>
        this.getLiveRacePositions(),
      );
      this.lastCamCarIdx = camCarIdx;
      this.templateContextDirty = false;
    }

    return this.lastTemplateContext;
  }

  /**
   * Inject the live per-car race-order provider (see {@link livePositionsProvider}).
   * Called once during plugin init with the iRacing translator's
   * `getLiveRacePositions`. Passing `null` clears it — template positions then fall
   * back per car to iRacing's official `CarIdxPosition`.
   */
  setLivePositionsProvider(provider: (() => readonly number[] | null) | null): void {
    this.livePositionsProvider = provider;
  }

  /**
   * Current live per-car race order from the injected provider, or `null` when no
   * provider is set or it has no data yet.
   */
  getLiveRacePositions(): readonly number[] | null {
    return this.livePositionsProvider?.() ?? null;
  }
}
