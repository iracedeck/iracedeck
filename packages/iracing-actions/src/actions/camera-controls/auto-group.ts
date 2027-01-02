/**
 * Auto Group on Car Change's run (#1656, spec decisions 2–5 of
 * `docs/superpowers/specs/2026-11-08-issue-1656-auto-camera-group-on-car-change.md`):
 * the one automation the plugin runs at a time, owned by the key or dial
 * context that started it.
 *
 * - **Run-scoped.** Module state only: never persisted, off at every plugin
 *   start. It survives its owner leaving the screen (a profile switch), and
 *   ends only with {@link toggleAutoGroup} on the active owner, a replace by
 *   another owner, or {@link stopAutoGroup}.
 * - **The trigger** is the camera's car (`CamCarIdx`) changing, from any
 *   source. The run watches the SDK controller under its own plugin-wide id
 *   ({@link AUTO_GROUP_SUBSCRIBER_ID}), not an action context's, since it
 *   outlives the context. The first car seen after a start or a replace is
 *   only recorded; a tick with no telemetry (iRacing gone) changes nothing.
 *   Each change asks for its switch at once, on the reading that shows the new
 *   car (#1989; until then the run waited 250 ms for the car to stay put). So
 *   a spin through the field changes the group on every car the camera shows.
 * - **The plugin's own car pick carries the group** (#1989). The
 *   run is the car picks' `CarPickGroupSource`: a pick that names a car sends
 *   the car and the next group in one switch, so there is one cut. The change
 *   to that car is then the pick's own and asks for nothing. Every recent pick
 *   counts, not only the last: in a fast spin the camera can show one car
 *   after the pick of the next went out, and a switch naming the first would
 *   pull the camera back.
 * - **A fresh read beside the ticks.** The controller dispatches each
 *   `SessionTick` once, and in a paused replay the tick stands still while
 *   iRacing goes on moving the camera to another car, so the subscription
 *   never hears that change. While a run is on, one
 *   {@link AUTO_GROUP_POLL_MS} interval also reads the camera fresh
 *   (`getCurrentTelemetry()`) into the same car-change step: a tick and a
 *   read that see the same car are one change, never two. The interval
 *   starts with the subscription, survives a replace as it does, and ends on
 *   a stop.
 * - **The send** goes once, when the timer fires, through the replay engine's
 *   `requestCameraSwitch` with `interruptsWalks: false`; its target is worked
 *   out when it goes out, from the camera as it is then, and it keeps the
 *   car (`switchNum` with its `CarNumberRaw`), so it cannot trigger the run
 *   again. **It never takes the car from iRacing's director** (#1656): when
 *   the SDK's `CameraCommand.focusModeInEffect()` reads a director focus
 *   (the plugin's last camera switch was Focus on Leader, Incident or Most
 *   Exciting, and no switch to a car or Next / Previous Car key tap came
 *   after it), the switch is `switchPos(<that focus>, group, 0)` instead. On
 *   the sim a `switchNum` to the very car on camera stopped the director (3
 *   car changes in 30 s before it, none after), while `switchPos` with the
 *   focus changed the group, kept the car, and left the director choosing
 *   the next one, whose change is a trigger like any other. The read is the
 *   SDK's, at the send, since every switch from any action passes there; a
 *   focus turned on from iRacing's own camera screen is not seen, so there
 *   the switch names the car and takes it over, and one ended there still
 *   reads as in effect, so there the switch hands the car back to the
 *   director. It is dropped if the run was stopped or replaced while it waited,
 *   or if a later car change arrived meanwhile: that change has its own
 *   send, so each change ends in at most one switch. It is
 *   dropped too when the fresh read at the send finds the camera on another
 *   car than the change it answers, before any tick or read reported that:
 *   the read is then the new change, with a switch of its own.
 * - **A user's switch comes first** (decision 4): the send is a yielding one
 *   (`yields: true`), and the engine's camera-switch waiter keeps the rule:
 *   it never takes the waiting slot from a user's switch, gives it up to any
 *   user's switch, and waits out a lap press (Jump to Fastest Lap / Race
 *   Start) or a paced search. The send also says how long ago the car
 *   change it answers happened (`triggeredMsAgo`), so the waiter
 *   drops it when a user's own switch went out since then: a Cycle Camera
 *   or Change Camera press while the switch waited is not overwritten. A
 *   user's switch that changes the car is a later trigger of its own. A
 *   change is seen late, by up to {@link AUTO_GROUP_POLL_MS} for one the
 *   fresh read notices, and by a whole paused stretch for one a tick first
 *   delivers when playback resumes: it happened somewhere after the last
 *   tick or read that still showed the old car. So the send also says how
 *   long ago that read was (`earliestTriggerMsAgo`), and the waiter drops it,
 *   too, for a user's switch of the angle only that went out since then: an
 *   angle the user picked after the camera moved is not overwritten. The car
 *   change itself stays dated at the read that saw it (`triggeredMsAgo`), for
 *   a tick and a fresh read alike: dating it from the read before would put a
 *   user's Next Car before its own car change, and drop the automatic switch
 *   that answers it. The run reads none of the engine's state.
 * - **A focus switch's echo is no trigger.** A car change within
 *   {@link AUTO_GROUP_FOCUS_ECHO_MS} after the run's own
 *   `switchPos(<focus>, group, 0)` went out, with the focus still in effect,
 *   is recorded as the new car and asks for nothing: iRacing can move the camera
 *   to another car on that switch (measured under Leader; measured not to
 *   under Most Exciting), which would otherwise retrigger the run over
 *   and over. A user's switch to a car in that second ends the focus, so it still
 *   triggers.
 * - **An unsettled replay exit holds a focus switch.** While the replay
 *   state holds a replay the tick no longer shows (`isReplayExitUnsettled`:
 *   a seek's blip, or the replay left with iRacing's own control, which the
 *   SDK hears of only when the exit grace runs out), a switch that would
 *   send the director focus waits and tries again
 *   {@link AUTO_GROUP_HOLD_RETRY_MS} later, as the same car change: a focus
 *   sent in the replay must not turn the director on live, and naming the car
 *   would stop a director still choosing in the replay.
 * - **A message in flight is never answered** (#1989). A pick that carried its
 *   group, and the run's own switch, name a car and can land after the camera
 *   has moved on: see `observe`.
 * - **One monotonic clock** (#1805). Every time the run keeps (a read, a car
 *   change, its focus switch) is `performance.now()`, so a wall-clock step
 *   cannot stretch the echo window or misdate a trigger. Nothing here is
 *   compared with a time of the SDK's, which are on `Date.now()`: the waiter
 *   is given ages, and the replay state is asked for as of now.
 */
import { getCommands, getController } from "@iracedeck/deck-iracing";
import { type CarPickGroup, setCarPickGroupSource } from "@iracedeck/deck-iracing/car-picks";
import {
  CameraFocusMode,
  type CameraGroup,
  type DirectorFocusMode,
  getCameraGroupsFromSessionInfo,
  getCarNumberRawFromSessionInfo,
  isReplayExitUnsettled,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import { requestCameraSwitch } from "@iracedeck/replay-engine";

import { type AutoGroupPick, pickAutoGroup } from "./auto-group-pick.js";
import { normalizeSessionGroups, resolveSessionGroups } from "./camera-groups.js";

/**
 * How often a switch held for an unsettled replay exit tries again. The
 * one wait the run has: without it the retry would loop without a pause.
 */
export const AUTO_GROUP_HOLD_RETRY_MS = 250;

/**
 * How long after a car pick that carried its group went out a change to that
 * car counts as the pick's own (#1989). As with
 * {@link AUTO_GROUP_FOCUS_ECHO_MS}, iRacing applies a broadcast within a frame
 * or two and a frozen tick's change is read within {@link AUTO_GROUP_POLL_MS}.
 */
export const AUTO_GROUP_PICK_ECHO_MS = 1_000;

/**
 * How long after the run's own `switchNum(<car>, group, 0)` a change back to
 * that car counts as that message landing late (#1989). Two car changes closer
 * together than a broadcast takes would otherwise answer each other for ever:
 * the message naming the first car pulls the camera back to it, which reads as
 * a new change. It covers a frozen tick's read ({@link AUTO_GROUP_POLL_MS})
 * and a late frame, and is kept short because a user who steps away and back
 * within it, before the message was seen to land, gets no new group for the
 * way back.
 */
export const AUTO_GROUP_OWN_ECHO_MS = 500;

/** The run's telemetry subscription id: plugin-wide, apart from every action context's. */
export const AUTO_GROUP_SUBSCRIBER_ID = "camera-auto-group";

/**
 * How often a running automation reads the camera fresh, for the car changes
 * no tick delivers (a paused replay's frozen `SessionTick`). It is the delay
 * such a change can wait before its switch goes out; it costs five native reads
 * a second beside the controller's own hundred.
 */
export const AUTO_GROUP_POLL_MS = 200;

/**
 * How long after the run's own `switchPos(<focus>, group, 0)` a car change is
 * taken as that switch's echo rather than a trigger (#1656). Whether iRacing
 * re-picks the car when a director focus is sent with a new group is measured
 * for Most Exciting only (it does not); under Leader or Incident a re-pick
 * would change `CamCarIdx`, and the run would switch the group again, and
 * again. iRacing applies a broadcast within a frame or
 * two, and a frozen tick's change is read within {@link AUTO_GROUP_POLL_MS},
 * so an echo lands well inside a second even with a late frame. The director
 * itself re-picks at its own pace (3 car changes in 30 s, measured under Most
 * Exciting), so a real change inside the window is rare; one missed costs a
 * single group switch, where an echo taken as a trigger is a loop.
 */
export const AUTO_GROUP_FOCUS_ECHO_MS = 1_000;

/** What starts a run: its owner, the list and pick order it runs with, and where its lines are logged. */
export interface AutoGroupStart {
  /** The key or dial context that asked. */
  readonly owner: string;
  /** The ticked group names (`autoGroupNames`). */
  readonly names: readonly string[];
  readonly pick: AutoGroupPick;
  /** The owner's logger; the run's lines go there. */
  readonly logger: ILogger;
}

/** What a toggle did. */
export type AutoGroupToggleResult = "started" | "replaced" | "stopped";

/** Hears the owner change: the new owner on a start or a replace, null on a stop. */
export type AutoGroupChangeListener = (owner: string | null) => void;

/**
 * What the switch keeps while it changes the group: the director focus in
 * effect (sent as `switchPos(<focus>, group, 0)`), or else the camera's car
 * (`switchNum(<its CarNumberRaw>, group, 0)`).
 */
type AutoGroupKeep = { readonly focus: DirectorFocusMode } | { readonly carNumberRaw: number };

/** A switch that named a car and has not been seen to land. */
interface NamedCar {
  readonly carNumberRaw: number;
  /** The group sent with the car; null when there was none to send. */
  readonly groupNum: number | null;
  /** The camera telemetry showed as it went out: seeing that again says nothing of whether it landed. */
  readonly from: { readonly car: number; readonly group: number | null };
  /** When ({@link now}) it went out. */
  readonly at: number;
}

/** What a switch seen to land was: a car pick that took its group along, or the run's own. */
type Landed = "pick" | "own";

/** The one running automation. The object is its own identity: a replace makes a new one. */
interface Run {
  readonly owner: string;
  names: readonly string[];
  pick: AutoGroupPick;
  readonly logger: ILogger;
  /** The car last seen, or null until the first tick with one after the start or replace. */
  lastCar: number | null;
  /** The name of the group picked last, for In order. */
  lastPicked: string | null;
  /** When ({@link now}) the last car change that asked for a switch was seen; null before the first. */
  changedAt: number | null;
  /**
   * The earliest that car change can have been ({@link now}): the last tick
   * or fresh read that still showed the old car, whichever saw the change;
   * null before the first.
   */
  changedSince: number | null;
  /** When ({@link now}) a tick or fresh read last showed a car; null until the first. */
  lastSeenAt: number | null;
  /**
   * When ({@link now}) the run last sent its switch as
   * `switchPos(<focus>, group, 0)`; null until it does. A car change inside
   * {@link AUTO_GROUP_FOCUS_ECHO_MS} after it is that switch's echo.
   */
  focusSentAt: number | null;
  /**
   * The car picks that went out with their group ({@link carriedGroup}) and
   * whose car has not been seen yet, oldest first. One counts for
   * {@link AUTO_GROUP_PICK_ECHO_MS}.
   */
  carried: NamedCar[];
  /**
   * When ({@link now}) a pick of a car nobody could name went out after the
   * newest of {@link carried}, for {@link AUTO_GROUP_PICK_ECHO_MS}; null
   * otherwise. A change to a car none of them named is then its landing, and
   * is answered like any car change.
   */
  unknownPickAt: number | null;
  /** The run's own switches that named a car, oldest first. One counts for {@link AUTO_GROUP_OWN_ECHO_MS}. */
  named: NamedCar[];
  /**
   * The switch last seen to land, while the camera stays on its car and group: a reading
   * that still shows its camera is no landing of a later switch to the same one.
   */
  settled: NamedCar | null;
  /** Whether a reading has shown the {@link settled} switch's group, which can come after its car. */
  settledGroupShown: boolean;
  /**
   * The group last sent, by the run or with a pick, until telemetry shows it
   * or {@link AUTO_GROUP_PICK_ECHO_MS} passes: the camera's group to pick away
   * from, since telemetry still reads the one before ({@link currentGroup}).
   */
  sentGroup: {
    readonly groupNum: number;
    readonly from: number | null;
    readonly at: number;
    /** The switch that took it along; null for one that named no car. */
    readonly by: NamedCar | null;
  } | null;
  /**
   * Counts the car changes seen: a switch asked for at one count is the
   * answer to that change only, and is dropped once a later one arrives.
   */
  trigger: number;
  timer: ReturnType<typeof setTimeout> | null;
}

let active: Run | null = null;

/** The fresh-read interval, standing while a run is on: one for the module, like the subscription. */
let poll: ReturnType<typeof setInterval> | null = null;

/** Module wiring, registered by the action once: {@link _resetAutoGroup} leaves it. */
const listeners = new Set<AutoGroupChangeListener>();

/**
 * Turns the automation on or off for `start.owner`: off when it is the active
 * owner, otherwise on with its list and pick order, replacing any run of
 * another owner (which keeps the telemetry subscription and starts over from
 * the next car seen).
 */
export function toggleAutoGroup(start: AutoGroupStart): AutoGroupToggleResult {
  const current = active;

  if (current !== null && current.owner === start.owner) {
    stopAutoGroup();

    return "stopped";
  }

  const run: Run = {
    owner: start.owner,
    names: [...start.names],
    pick: start.pick,
    logger: start.logger,
    lastCar: null,
    lastPicked: null,
    changedAt: null,
    changedSince: null,
    lastSeenAt: null,
    focusSentAt: null,
    carried: [],
    named: [],
    unknownPickAt: null,
    settled: null,
    settledGroupShown: false,
    sentGroup: null,
    trigger: 0,
    timer: null,
  };

  if (current !== null) {
    clearTimer(current);
    active = run;
    run.logger.info("Auto group handed to another control");
    run.logger.debug(`Auto group owner ${current.owner} -> ${run.owner}`);
    notify(run.owner, run.logger);

    return "replaced";
  }

  active = run;

  try {
    // Delivers the current tick at once, which records the car.
    getController().subscribe(AUTO_GROUP_SUBSCRIBER_ID, onTick);
  } catch (err) {
    active = null;
    throw err;
  }

  startPoll();
  setCarPickGroupSource(carriedGroupOrNone);

  run.logger.info("Auto group on");
  run.logger.debug(`Auto group owner ${run.owner}, pick ${run.pick}, groups: ${run.names.join(", ") || "(none)"}`);
  notify(run.owner, run.logger);

  return "started";
}

/**
 * Applies the owner's edited list and pick order to the running automation
 * (plan decision 5), keeping where In order has got to. Any other context's
 * edit is ignored. Returns whether it applied.
 */
export function updateAutoGroupSettings(owner: string, names: readonly string[], pick: AutoGroupPick): boolean {
  const run = active;

  if (run === null || run.owner !== owner) return false;

  run.names = [...names];
  run.pick = pick;
  run.logger.info("Auto group settings updated");
  run.logger.debug(`Auto group settings updated: pick ${pick}, groups: ${names.join(", ") || "(none)"}`);

  return true;
}

/** Stops the automation, if one runs: the timer is cleared and the telemetry subscription ends. */
export function stopAutoGroup(): void {
  const run = active;

  if (run === null) return;

  clearTimer(run);
  stopPoll();
  setCarPickGroupSource(null);
  active = null;

  try {
    getController().unsubscribe(AUTO_GROUP_SUBSCRIBER_ID);
  } catch (err) {
    run.logger.warn(`Auto group: ending its telemetry subscription failed: ${describeError(err)}`);
  }

  run.logger.info("Auto group off");
  notify(null, run.logger);
}

/** The context that owns the running automation, or null when it is off. */
export function autoGroupOwner(): string | null {
  return active?.owner ?? null;
}

/** Whether `contextId` owns the running automation (its key or dial draws on). */
export function isAutoGroupOwner(contextId: string): boolean {
  return active !== null && active.owner === contextId;
}

/** Hears every start, replace and stop. Returns the unsubscribe. */
export function onAutoGroupChange(listener: AutoGroupChangeListener): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/**
 * @internal For tests: the plugin-start state, nothing running. Clears the
 * timer and the fresh-read interval and leaves the listeners, as a plugin
 * start never registers them twice. Tells no listener and ends no subscription.
 */
export function _resetAutoGroup(): void {
  if (active !== null) clearTimer(active);

  stopPoll();
  setCarPickGroupSource(null);
  active = null;
}

function notify(owner: string | null, logger: ILogger): void {
  for (const listener of [...listeners]) {
    try {
      listener(owner);
    } catch (err) {
      logger.warn(`Auto group: a change listener threw: ${describeError(err)}`);
    }
  }
}

function clearTimer(run: Run): void {
  if (run.timer !== null) clearTimeout(run.timer);

  run.timer = null;
}

function startPoll(): void {
  stopPoll();
  poll = setInterval(onPoll, AUTO_GROUP_POLL_MS);
}

function stopPoll(): void {
  if (poll !== null) clearInterval(poll);

  poll = null;
}

/** One telemetry tick: into the car-change step. */
function onTick(telemetry: TelemetryData | null): void {
  observe(telemetry);
}

/**
 * The fresh read, for a car change under a frozen tick. A read that throws
 * changes nothing: the next one, or the next tick, tries again.
 */
function onPoll(): void {
  if (active === null) return;

  let telemetry: TelemetryData | null;

  try {
    telemetry = getController().getCurrentTelemetry();
  } catch {
    return;
  }

  observe(telemetry);
}

/**
 * The car-change step every read goes through, tick or fresh: records the
 * camera's car and when it was seen, and asks for the switch when it changed.
 * Comparing with the car last seen, whichever read saw it, is what keeps a
 * tick and a fresh read of the same change from asking twice. A change is
 * dated at the read that saw it (`changedAt`, what a user's switch of the car
 * is weighed against) and can have happened as early as the last read, tick
 * or fresh, that still showed the old car (`changedSince`, what a user's
 * switch of the angle is weighed against). A read with no car shows nothing,
 * so it moves neither time. A change inside {@link AUTO_GROUP_FOCUS_ECHO_MS}
 * of the run's own focus switch is that switch's echo: the new car is
 * recorded and nothing is asked for. So is a change to a car a pick took there
 * together with its group, any other change while such a
 * pick is still on its way (a switch naming that car would land after the pick
 * and take the camera off the car the user picked), and a change back to a car
 * the run's own switch has just named ({@link takeLanded}).
 */
function observe(telemetry: TelemetryData | null): void {
  const run = active;

  if (run === null || telemetry === null) return;

  const car = telemetry.CamCarIdx;

  if (typeof car !== "number" || !Number.isInteger(car) || car < 0) return;

  const at = now();
  const previousSeenAt = run.lastSeenAt;

  run.lastSeenAt = at;

  dropOldCarried(run, at);
  dropOldNamed(run, at);

  const seen = retireLanded(run, telemetry, car);

  if (run.lastCar === null) {
    run.lastCar = car;

    return;
  }

  if (car === run.lastCar) return;

  const previousCar = run.lastCar;

  run.lastCar = car;

  if (isFocusEcho(run, at)) {
    run.logger.debug(
      `Auto group: car ${previousCar} -> ${car} ${Math.round(at - (run.focusSentAt ?? at))} ms after its own focus switch, taken as that switch's echo, nothing sent`,
    );

    return;
  }

  const landed = seen ?? takeLanded(run, car, groupOf(telemetry));

  if (landed === "pick") {
    run.logger.debug(`Auto group: car ${previousCar} -> ${car} was picked together with its group, nothing sent`);

    return;
  }

  if (landed === "own") {
    run.logger.debug(`Auto group: car ${previousCar} -> ${car} is its own switch landing late, nothing sent`);

    return;
  }

  // iRacing takes the switches in order, so the picks before that one have landed too.
  if (run.unknownPickAt !== null) run.carried = [];

  run.unknownPickAt = null;

  if (run.carried.length > 0) {
    run.logger.debug(`Auto group: car ${previousCar} -> ${car} while a pick is on its way, nothing sent`);

    return;
  }

  run.changedAt = at;
  run.changedSince = previousSeenAt ?? at;
  run.trigger++;
  // This change's switch takes the place of one still held for an earlier.
  clearTimer(run);
  requestSwitch(run);
}

/**
 * Drops what this reading shows to have landed: the sent group, and every
 * switch up to the oldest whose car and group are both on camera. The oldest,
 * since the same car and group can be on their way twice with another car in
 * between, whose landing would otherwise read as a car change to answer. A
 * switch that asked for the very camera it went out from is never seen to land
 * and runs out by time. Returns what kind that switch was, or null for none.
 */
function retireLanded(run: Run, telemetry: TelemetryData, car: number): Landed | null {
  const group = groupOf(telemetry);

  updateSettled(run, car, group);

  if (group === null) return null;

  if (run.carried.length === 0 && run.named.length === 0) {
    retireSentGroup(run, group);

    return null;
  }

  const raw = carNumberRawOf(car);
  const alreadySeen = run.settled !== null && run.settled.groupNum === group;
  const landed = settleOldest(
    run,
    group,
    (sent) =>
      !alreadySeen &&
      sent.carNumberRaw === raw &&
      sent.groupNum === group &&
      !(sent.from.car === car && sent.from.group === group),
  );

  retireSentGroup(run, group);

  return landed;
}

/**
 * Forgets the settled switch once the camera has left where it went, for
 * another car or another group. The group it went out from is no leaving until
 * its own has shown: the car can show before its group does.
 */
function updateSettled(run: Run, car: number, group: number | null): void {
  const { settled } = run;

  if (settled === null) return;

  if (settled.carNumberRaw !== carNumberRawOf(car)) {
    run.settled = null;

    return;
  }

  if (group === null) return;

  if (group === settled.groupNum) {
    run.settledGroupShown = true;
  } else if (run.settledGroupShown || group !== settled.from.group) {
    run.settled = null;
  }
}

/**
 * Drops the sent group once telemetry shows it, unless a pick or a switch of
 * the run's own still on its way carries that same group: an earlier one's
 * landing is then what shows it.
 */
function retireSentGroup(run: Run, group: number): void {
  if (run.sentGroup?.groupNum !== group || run.sentGroup.from === group) return;

  if ([...run.carried, ...run.named].some((sent) => sent.groupNum === group)) return;

  run.sentGroup = null;
}

/**
 * What a change to `car` is the landing of, by its car alone: a pick that
 * carried its group, or the run's own switch landing after the camera had
 * moved on. Each lands once, so it and the ones before it are then done with,
 * and a later change to the same car is a trigger again. Null when neither
 * named the car.
 */
function takeLanded(run: Run, car: number, group: number | null): Landed | null {
  if (run.carried.length === 0 && run.named.length === 0) return null;

  const raw = carNumberRawOf(car);

  return settleOldest(run, group, (sent) => sent.carNumberRaw === raw);
}

/**
 * Settles the oldest switch on its way that `matches`, whether a pick or the
 * run's own: iRacing takes them in the order they went out, so a pick must not
 * be taken for landed when an own switch to the same camera went out before it.
 */
function settleOldest(run: Run, group: number | null, matches: (sent: NamedCar) => boolean): Landed | null {
  const pick = run.carried.findIndex(matches);
  const own = run.named.findIndex(matches);

  if (own !== -1 && (pick === -1 || run.named[own].at <= run.carried[pick].at)) {
    settleNamed(run, own, group);

    return "own";
  }

  if (pick === -1) return null;

  settlePicks(run, pick, group);

  return "pick";
}

/** The camera group telemetry shows, or null. */
function groupOf(telemetry: TelemetryData): number | null {
  return typeof telemetry.CamGroupNumber === "number" ? telemetry.CamGroupNumber : null;
}

/** The group last sent, while telemetry has not caught up with it; null otherwise. */
function groupInFlight(run: Run): number | null {
  return run.sentGroup !== null && now() - run.sentGroup.at < AUTO_GROUP_PICK_ECHO_MS ? run.sentGroup.groupNum : null;
}

/**
 * The group the camera is in, or is about to be, so two quick car changes
 * never get the same one. Null when neither is known.
 */
function currentGroup(run: Run, telemetry: TelemetryData): number | null {
  return groupInFlight(run) ?? groupOf(telemetry);
}

function dropOldCarried(run: Run, at: number): void {
  run.carried = run.carried.filter((pick) => at - pick.at < AUTO_GROUP_PICK_ECHO_MS);

  if (run.unknownPickAt !== null && at - run.unknownPickAt >= AUTO_GROUP_PICK_ECHO_MS) run.unknownPickAt = null;
}

function dropOldNamed(run: Run, at: number): void {
  run.named = run.named.filter((sent) => at - sent.at < AUTO_GROUP_OWN_ECHO_MS);
}

/**
 * Drops the picks up to `index`, whose landing was seen in `group`, and the
 * run's own switches sent before that pick: iRacing takes them in the order
 * they went out, so those have landed too.
 */
function settlePicks(run: Run, index: number, group: number | null): void {
  const landed = run.carried.splice(0, index + 1).at(-1);

  if (landed === undefined) return;

  run.named = run.named.filter((sent) => sent.at > landed.at);
  settle(run, landed, group);
}

/** Drops the run's own switches up to `index`, whose landing was seen in `group`. */
function settleNamed(run: Run, index: number, group: number | null): void {
  const landed = run.named.splice(0, index + 1).at(-1);

  if (landed !== undefined) settle(run, landed, group);
}

/**
 * Notes `landed` as the switch last seen to land. The sent group goes with it
 * when it was that switch's, whatever angle the camera has been given since;
 * not while the camera still shows the group of before, as it may on the car
 * a switch named before the switch itself lands.
 */
function settle(run: Run, landed: NamedCar, group: number | null): void {
  run.settled = landed;
  run.settledGroupShown = group === landed.groupNum;

  if (run.sentGroup?.by !== landed) return;

  if (group === landed.groupNum || group !== landed.from.group) run.sentGroup = null;
}

/** The `CarNumberRaw` the session gives a car index, or null. */
function carNumberRawOf(carIdx: number): number | null {
  const sessionInfo = getController().getSessionInfo();

  return sessionInfo ? getCarNumberRawFromSessionInfo(sessionInfo, carIdx) : null;
}

/** Whether the session's roster has a car with this `CarNumberRaw`. */
function isCarInSession(carNumberRaw: number): boolean {
  const sessionInfo = getController().getSessionInfo() as {
    DriverInfo?: { Drivers?: ReadonlyArray<{ CarNumberRaw?: number }> };
  } | null;

  return sessionInfo?.DriverInfo?.Drivers?.some((driver) => driver.CarNumberRaw === carNumberRaw) ?? false;
}

/**
 * {@link carriedGroup} as the pick's source: an error while the group is
 * worked out must not cost the user the pick, which then goes out as it is.
 */
function carriedGroupOrNone(carNumberRaw: number | null, ownGroup: number | null): CarPickGroup | null {
  try {
    return carNumberRaw === null ? unknownPick() : carriedGroup(carNumberRaw, ownGroup);
  } catch (err) {
    active?.logger.warn(`Auto group: no group for a car pick, sent as it is: ${describeError(err)}`);

    return null;
  }
}

/** A pick of a car nobody could name: sent as it is, and noted as the newest pick once it went out. */
function unknownPick(): CarPickGroup | null {
  const run = active;

  if (run === null) return null;

  return {
    groupNum: null,
    sent: (success) => {
      if (success && run === active) run.unknownPickAt = now();
    },
  };
}

/**
 * Settles what the reading a pick goes out from shows to have landed, which no
 * tick or fresh read may have seen yet. A landed switch's car is then the car
 * last seen, so the next read asks for nothing; any other car change is left
 * for that read.
 */
function settleBeforePick(run: Run, telemetry: TelemetryData, car: number): void {
  const at = now();

  dropOldCarried(run, at);
  dropOldNamed(run, at);

  const seen = retireLanded(run, telemetry, car);

  if (car !== run.lastCar && (seen ?? takeLanded(run, car, groupOf(telemetry))) !== null) run.lastCar = car;
}

/**
 * The group a car pick takes along (#1989), as it goes out: the run's next
 * one. Null, and so a pick like any other, with no telemetry, for a car the
 * session does not have (no change to it would ever show), or for the car on
 * camera. A repeat of the pick still on its way sends that pick's group again:
 * the angle on screen, which it would keep otherwise, is still the old one.
 *
 * With no other group to go to, the pick goes out as it is but still counts as
 * carried, so the change to its car asks for nothing.
 *
 * A pick that names its own group (`ownGroup`, a jump to a replay marker,
 * #2023) is carried with that one, and leaves In order where it has got to.
 */
function carriedGroup(carNumberRaw: number, ownGroup: number | null): CarPickGroup | null {
  const run = active;

  if (run === null) return null;

  const telemetry = getController().getCurrentTelemetry();
  const carIdx = telemetry?.CamCarIdx;

  if (!telemetry || typeof carIdx !== "number" || carIdx < 0) return null;

  if (!isCarInSession(carNumberRaw)) return null;

  settleBeforePick(run, telemetry, carIdx);

  const pending = run.carried.at(-1);

  if (
    pending?.carNumberRaw === carNumberRaw &&
    run.unknownPickAt === null &&
    (ownGroup === null || ownGroup === pending.groupNum)
  ) {
    return {
      groupNum: pending.groupNum,
      sent: (success) => {
        if (!success || run !== active) return;

        // The same pick, sent now: its window, and its group's, start over.
        const at = now();

        const again = { ...pending, at };

        run.carried.splice(-1, 1, again);
        run.unknownPickAt = null;

        if (run.sentGroup?.groupNum === pending.groupNum) run.sentGroup = { ...run.sentGroup, at, by: again };
      },
    };
  }

  const isOnCamera = carNumberRaw === carNumberRawOf(carIdx);

  // With another pick on its way, the camera leaves this car before it comes back.
  if (isOnCamera && pending === undefined && run.unknownPickAt === null) return null;

  const candidates = autoGroupTargets(run, false);
  const target =
    ownGroup === null ? pickAutoGroup(candidates, currentGroup(run, telemetry), run.pick, run.lastPicked) : null;

  // With no other group to go to, one still on its way is sent again, while
  // the list still has it: the angle on screen, which the pick would keep
  // otherwise, is the one before it.
  const inFlight = groupInFlight(run);
  const groupNum =
    ownGroup ?? target?.groupNum ?? (candidates.some((group) => group.groupNum === inFlight) ? inFlight : null);
  const from = { car: carIdx, group: groupOf(telemetry) };

  return {
    groupNum,
    sent: (success) => {
      if (!success || run !== active) return;

      // The pick answers for the camera from here: a switch still held for an
      // earlier car change would name that car.
      clearTimer(run);
      run.trigger++;

      const pick: NamedCar = { carNumberRaw, groupNum, from, at: now() };

      run.carried.push(pick);
      run.unknownPickAt = null;

      if (ownGroup !== null) {
        run.sentGroup = { groupNum: ownGroup, from: from.group, at: pick.at, by: pick };

        return;
      }

      if (target === null) {
        // It took along the group of the one before it, which is now this pick's.
        if (run.sentGroup !== null && run.sentGroup.groupNum === groupNum) {
          run.sentGroup = { ...run.sentGroup, at: pick.at, by: pick };
        }

        return;
      }

      run.sentGroup = { groupNum: target.groupNum, from: from.group, at: pick.at, by: pick };
      run.lastPicked = target.groupName;
      run.logger.info("Camera group switched automatically");
      run.logger.debug(
        `Sent with the pick of carNumberRaw ${carNumberRaw}, group: ${target.groupNum} (${target.groupName}), pick: ${run.pick}`,
      );
    },
  };
}

/**
 * Whether a car change seen at `at` is the echo of the run's own focus switch:
 * inside {@link AUTO_GROUP_FOCUS_ECHO_MS} after it, with the director focus
 * still in effect. A switch to a car or a Next / Previous Car tap since then
 * has ended the focus, so the user's own pick in that second is a trigger.
 */
function isFocusEcho(run: Run, at: number): boolean {
  if (run.focusSentAt === null || at - run.focusSentAt >= AUTO_GROUP_FOCUS_ECHO_MS) return false;

  return getCommands().camera.focusModeInEffect() !== null;
}

/**
 * Asks for the switch that answers the latest car change, once, as a yielding
 * one, so the engine's waiter puts any switch the user asks for first and
 * holds this one through a lap press or a paced search. It says how long ago
 * the car change was, which is more than nothing when the switch was held for
 * a replay exit: a user's switch that went out since then drops it. It answers
 * this car change only: a later one while it waits (behind a replay hold, say)
 * drops it, since that change asks for its own.
 */
function requestSwitch(run: Run): void {
  run.timer = null;

  if (run !== active) return;

  if (autoGroupTargets(run, true).length === 0) return;

  const trigger = run.trigger;
  // The car the change went to: a switch is asked for only once one is seen.
  const car = run.lastCar;

  if (car === null) return;

  void requestCameraSwitch(() => sendAuto(run, trigger, car), {
    by: "camera-controls auto-group",
    yields: true,
    triggeredMsAgo: msAgo(run.changedAt),
    earliestTriggerMsAgo: msAgo(run.changedSince),
    interruptsWalks: false,
    label: "Camera controls",
    name: "auto group",
    asked: "camera moved to another car",
    surface: "the auto group",
    stillValid: () => answersCurrent(run, trigger),
    logger: run.logger,
  });
}

/**
 * The candidates in the current session, read now; empty when nothing can be
 * picked. With `log`, the names skipped are logged at debug (once per trigger,
 * when the switch is asked for, not again when it goes out).
 */
function autoGroupTargets(run: Run, log: boolean): CameraGroup[] {
  const sessionInfo = getController().getSessionInfo();
  const sessionGroups = sessionInfo ? normalizeSessionGroups(getCameraGroupsFromSessionInfo(sessionInfo)) : [];
  const { groups, missing, ambiguous } = resolveSessionGroups(run.names, sessionGroups);

  if (!log) return groups;

  if (missing.length > 0 && sessionGroups.length > 0) {
    run.logger.debug(`Auto group: not in this session's camera groups: ${missing.join(", ")}`);
  }

  if (ambiguous.length > 0) {
    run.logger.debug(`Auto group: matches more than one camera group, skipped: ${ambiguous.join(", ")}`);
  }

  if (groups.length === 0) run.logger.debug("Auto group: no group of the list is in this session, nothing sent");

  return groups;
}

/** Whether a switch asked for at `trigger` still answers the run's latest car change. */
function answersCurrent(run: Run, trigger: number): boolean {
  return run === active && run.trigger === trigger;
}

/**
 * The switch, worked out from the camera as it is when it goes out, for the
 * car the change it answers went to (`car`) only. A switch that waited
 * behind a replay jump can find the camera on another car that no tick or
 * fresh read has reported yet, so `answersCurrent` still passes: the
 * read is then taken as the new car change, which sends its own switch.
 */
function sendAuto(run: Run, trigger: number, car: number): void {
  if (!answersCurrent(run, trigger)) return;

  const controller = getController();
  const telemetry = controller.getCurrentTelemetry();
  const carIdx = telemetry?.CamCarIdx;

  if (!telemetry || typeof carIdx !== "number" || carIdx < 0) {
    run.logger.debug("Auto group: no camera car to switch, nothing sent");

    return;
  }

  if (carIdx !== car) {
    run.logger.debug(
      `Auto group: the camera moved from car ${car} to ${carIdx} before the switch went out, nothing sent`,
    );
    observe(telemetry);

    return;
  }

  // The director focus, read as the switch goes out (#1656): with Focus on
  // Leader, Incident or Most Exciting in charge, the switch names that focus
  // rather than the car, so iRacing changes the group and goes on picking the
  // cars; naming the car (on the sim, even the car already on camera) hands
  // the car to the user and stops the director. With no focus in effect it
  // keeps the car by its number, as before.
  const camera = getCommands().camera;
  const focus = camera.focusModeInEffect();
  let keep: AutoGroupKeep;

  if (focus !== null && isReplayExitUnsettled(controller.getReplayState())) {
    // A focus sent in the replay may be one the user has just left with
    // iRacing's own control, which the SDK hears of only when the exit grace
    // runs out: sent now, the focus would turn the director on live. Nor can
    // the car be named, since this may be a seek's blip with the director
    // still choosing. The switch waits for the state to settle, as the same
    // car change: a replay tick keeps the focus, the grace running out ends
    // it (the `replay-left` boundary) and the car is named.
    run.logger.debug("Auto group: the replay may just have been left, the switch waits for the replay state to settle");
    clearTimer(run);
    run.timer = setTimeout(() => requestSwitch(run), AUTO_GROUP_HOLD_RETRY_MS);

    return;
  }

  if (focus !== null) {
    keep = { focus };
  } else {
    const carNumberRaw = carNumberRawOf(carIdx);

    if (carNumberRaw === null) {
      run.logger.info("Auto group switch skipped: the camera's car has no car number");
      run.logger.debug(`carIdx: ${carIdx}`);

      return;
    }

    keep = { carNumberRaw };
  }

  const group = currentGroup(run, telemetry);
  const target = pickAutoGroup(autoGroupTargets(run, false), group, run.pick, run.lastPicked);

  if (target === null) {
    run.logger.debug(`Auto group: no other group to switch to (camera in group ${group}), nothing sent`);

    return;
  }

  // In order moves on only once the switch went out: a send that failed
  // (false) or threw (the waiter logs it) leaves the place in the list, so
  // the next car change offers the same group again rather than skipping it.
  const success =
    "focus" in keep
      ? camera.switchPos(keep.focus, target.groupNum, 0)
      : camera.switchNum(keep.carNumberRaw, target.groupNum, 0);
  const sent =
    "focus" in keep
      ? `switchPos(${CameraFocusMode[keep.focus]}), keeping the director focus`
      : `switchNum(carNumberRaw ${keep.carNumberRaw}), keeping the car`;

  if (success) {
    const at = now();

    run.lastPicked = target.groupName;

    const from = { car: carIdx, group: groupOf(telemetry) };
    const by: NamedCar | null =
      "focus" in keep ? null : { carNumberRaw: keep.carNumberRaw, groupNum: target.groupNum, from, at };

    run.sentGroup = { groupNum: target.groupNum, from: from.group, at, by };

    if (by === null) run.focusSentAt = at;
    else run.named.push(by);
  }

  run.logger.info(success ? "Camera group switched automatically" : "Automatic camera group switch failed");
  run.logger.debug(`Result: ${success}, ${sent}, group: ${target.groupNum} (${target.groupName}), pick: ${run.pick}`);
}

/**
 * The run's clock, in milliseconds: monotonic (#1805), so a wall-clock step
 * while a run is on moves none of its windows or ages. Every time the run
 * keeps is read here and compared only with another read here.
 */
function now(): number {
  return performance.now();
}

/** How long ago ({@link now}) `at` was, never negative; undefined for no time. */
function msAgo(at: number | null): number | undefined {
  return at === null ? undefined : Math.max(0, now() - at);
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
