/**
 * The context edges (issue #1759, `2026-11-29-issue-1759-pause-and-replay-silence.md`
 * decision 8): the three bus events after which what was waiting for a bus
 * is no longer about the sim on screen, subscribed in one place and handed to
 * the scheduler, which owns the state they change.
 *
 *   - `session.changed` — a new session: every queue cleared
 *     (`clearForContextChange("session changed")`).
 *   - `sim.liveViewChanged` with `to: true` — the live car view left the
 *     screen (a replay opened, the driver out of the car): every queue
 *     cleared except the `keepOnLiveViewExit` fires, the playing line left to
 *     finish (`"live view left"`). `to: false` does nothing: the view the
 *     driver went to is not held silent, so there is nothing to lift.
 *   - `sim.pauseChanged` — `to: true` cuts every bus and refuses every fire
 *     (`cutForPause`); `to: false` lifts the refusal and replays nothing
 *     (`endPause`).
 *
 * The facade builds this in its constructor before any module that
 * subscribes, so on each of the three events these handlers run before any
 * catalog engine's or contract's (the bus dispatches in subscription order):
 * the briefs a `session.changed` triggers are deferred into a cleared queue,
 * not cleared by it. It holds no state; the one disposer it returns is the
 * facade's `unsubscribeContextEdges`.
 */
import type { IEventBus } from "@iracedeck/event-bus";

import type { Scheduler } from "./scheduler.js";

/** What the context edges call on the scheduler — only the members they use. */
export type ContextEdgesScheduler = Pick<Scheduler, "clearForContextChange" | "cutForPause" | "endPause">;

/**
 * Subscribe the three context edges on `eventBus`, each calling `scheduler`.
 * Returns the one function that unsubscribes all three.
 */
export function subscribeContextEdges(eventBus: IEventBus, scheduler: ContextEdgesScheduler): () => void {
  const unsubscribes = [
    eventBus.subscribe("session.changed", () => scheduler.clearForContextChange("session changed")),
    eventBus.subscribe("sim.liveViewChanged", (e) => {
      if (e.data.to) scheduler.clearForContextChange("live view left");
    }),
    eventBus.subscribe("sim.pauseChanged", (e) => {
      if (e.data.to) scheduler.cutForPause();
      else scheduler.endPause();
    }),
  ];

  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
