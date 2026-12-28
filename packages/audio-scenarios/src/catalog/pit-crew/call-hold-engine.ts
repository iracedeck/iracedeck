/**
 * Imperative call-hold engine (issue #1999): keeps routine lines off the
 * Voice bus just before a more urgent call, so the call does not cut one
 * that has only started. It plays nothing itself. It places a hold
 * (`bus-holds.ts`) and lifts it; who may start meanwhile, and which edges end
 * a hold early, is the scheduler's to say from the hold's floor and kind.
 *
 * **Leaving the pits.** `traffic.pitExitApproaching` comes about four seconds
 * before the pit-exit call, and `traffic.pitExitEnded` at every end of the
 * exit. Between the two, a line below `WEIGHT.SAFETY` waits, or is dropped
 * when it cannot queue. A line already playing goes on: four seconds let most
 * of them finish. What waits still grows old, so after a long exit a stale
 * line is dropped rather than said late.
 *
 * **Only for a call that can come:** the Race Engineer and the pit-exit
 * callout are on, and the active voice scripts at least one of its lines.
 * Read when the exit is announced. As with the spotter's floor, a hold for a
 * call nobody will make would only silence the rest.
 *
 * **Never for longer than {@link PIT_EXIT_HOLD_LIMIT_MS},** whatever the exit
 * does: a car stopped in the exit lane keeps its exit running. The limit is
 * the engineer's pacing, not a fact about the sim, so it lives here.
 *
 * **The end lifts the hold in a microtask.** A session change publishes
 * `traffic.pitExitEnded` just before its own event, in the same run. Lifting
 * at once would start a line about the old session there; this way the
 * scheduler clears what waits first.
 *
 * A pause, leaving the live view, a session change and the engineer being
 * switched off end the hold in the scheduler (`HOLD_KINDS`), and nothing here
 * takes it again: the event comes once per exit. The limit's timer then runs
 * out on a hold that is gone, which does nothing, and a new exit restarts it.
 */
import { AudioBus } from "@iracedeck/audio-service";
import type { IEventBus } from "@iracedeck/event-bus";

import type { BusHold } from "../../bus-holds.js";
import { WEIGHT } from "../../dsl.js";
import { getScenarioEngine, isAudioScenariosInitialized } from "../../interpreter.js";
import { SCENARIO_ID_TO_TRAFFIC_ID } from "./traffic.js";

/** The hold on the way out of the pits: everything below the safety band waits. */
export const PIT_EXIT_HOLD: BusHold = { owner: "pit-exit-call", kind: "pit-exit", floor: WEIGHT.SAFETY };

/** The longest a pit-exit hold may last (ms). */
export const PIT_EXIT_HOLD_LIMIT_MS = 20_000;

/** The lines the pit-exit hold keeps the radio free for: the two calls and the merge warning. */
const PIT_EXIT_CALL_IDS: readonly string[] = Object.entries(SCENARIO_ID_TO_TRAFFIC_ID)
  .filter(([, id]) => id === "pit-exit")
  .map(([scenarioId]) => scenarioId);

export type CallHoldDeps = {
  /** The Race Engineer master, read live at each exit. */
  getMasterEnabled: () => boolean;
  /** The "Traffic at pit exit" opt-in, read live at each exit. */
  getPitExitCallEnabled: () => boolean;
};

let deps: CallHoldDeps | null = null;
let limitTimer: ReturnType<typeof setTimeout> | null = null;
/** The exit has ended and its microtask still has to lift the hold. A new exit's hold calls it off. */
let liftPending = false;
/** The bus the engine listens on, and how to stop listening there. */
let listeningOn: IEventBus | null = null;
let stopListening: (() => void) | null = null;

function clearLimit(): void {
  if (limitTimer !== null) clearTimeout(limitTimer);

  limitTimer = null;
}

/** Whether a pit-exit call can be heard at all (module header). */
function pitExitCallCanCome(): boolean {
  if (deps === null || !deps.getMasterEnabled() || !deps.getPitExitCallEnabled()) return false;

  const engine = getScenarioEngine();

  return PIT_EXIT_CALL_IDS.some((id) => engine.isScripted(id));
}

function liftPitExitHold(): void {
  clearLimit();
  liftPending = false;

  // The limit's timer and the microtask can outlive the engine they were started under.
  if (isAudioScenariosInitialized()) getScenarioEngine().liftHold(AudioBus.Voice, PIT_EXIT_HOLD);
}

function handlePitExitApproaching(): void {
  if (!pitExitCallCanCome()) return;

  clearLimit();
  liftPending = false;
  getScenarioEngine().placeHold(AudioBus.Voice, PIT_EXIT_HOLD);
  limitTimer = setTimeout(liftPitExitHold, PIT_EXIT_HOLD_LIMIT_MS);
}

function handlePitExitEnded(): void {
  clearLimit();
  liftPending = true;
  queueMicrotask(() => {
    if (liftPending) liftPitExitHold();
  });
}

/**
 * Listen on `bus`. Registering again on the same bus takes the new deps; a
 * different bus, a fresh engine's, moves the listening there, as the traffic
 * family's tracking does.
 */
export function registerCallHoldEngine(bus: IEventBus, nextDeps: CallHoldDeps): void {
  deps = nextDeps;

  if (listeningOn === bus) return;

  stopListening?.();
  clearLimit();
  liftPending = false;

  const unsubscribers = [
    bus.subscribe("traffic.pitExitApproaching", handlePitExitApproaching),
    bus.subscribe("traffic.pitExitEnded", handlePitExitEnded),
  ];

  listeningOn = bus;
  stopListening = () => {
    for (const unsubscribe of unsubscribers) unsubscribe();
  };
}

/** @internal Exported for test isolation only. */
export function _resetCallHoldEngine(): void {
  stopListening?.();
  stopListening = null;
  listeningOn = null;
  deps = null;
  clearLimit();
  liftPending = false;
}

/**
 * This file's module state, for the Telemetry Snapshot (issue #1387): a pure
 * read, safe before {@link registerCallHoldEngine}. The hold itself is in the
 * engine's own section, on its bus; `limitRunning` can outlast one an edge
 * ended (module header).
 */
export function readCallHoldDebugState(): { registered: boolean; limitRunning: boolean } {
  return { registered: listeningOn !== null, limitRunning: limitTimer !== null };
}
