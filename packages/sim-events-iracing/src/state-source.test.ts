import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import { NO_REPLAY } from "@iracedeck/sim-contract";
import { goneSourceProblems, stateProblems } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createIracingStateSource } from "./state-source.js";
import { FakeSdkController, raceSessionInfo, raceTicks } from "./testing.js";
import { _resetSimEventsIracing, initializeSimEventsIracing } from "./translator.js";

const session = raceSessionInfo();
const [tick] = raceTicks({ from: 300, until: 301 });

let controller: FakeSdkController;

beforeEach(() => {
  controller = new FakeSdkController();
  initializeEventBus();
  initializeSimEventsIracing(getEventBus(), controller, silentLogger, { onStepError: "rethrow" });
});

afterEach(() => {
  _resetSimEventsIracing();
  _resetEventBus();
});

describe("createIracingStateSource", () => {
  it("passes the contract every sim must: whole, frozen groups, and null once the sim is gone", () => {
    const source = createIracingStateSource(silentLogger, { replay: NO_REPLAY });

    expect(goneSourceProblems(source)).toEqual([]);

    controller.deliver(tick!, session);
    expect(stateProblems(source.current()!)).toEqual([]);

    controller.disconnect();
    expect(goneSourceProblems(source)).toEqual([]);
  });

  it("tells its listeners of a tick once the state answers for it", () => {
    const source = createIracingStateSource(silentLogger, { replay: NO_REPLAY });
    const seen: (number | null | undefined)[] = [];

    source.subscribe(() => {
      throw new Error("broken");
    });
    source.subscribe(() => seen.push(source.current()?.car.tractionControl1));

    controller.deliver({ ...tick!, dcTractionControl: 3 }, session);
    controller.deliver({ ...tick!, dcTractionControl: 4 }, session);
    controller.disconnect();

    expect(seen).toEqual([3, 4, undefined]);
  });

  it("answers for the tick under way when an event's handler reads it", () => {
    const source = createIracingStateSource(silentLogger, { replay: NO_REPLAY });
    const stale: string[] = [];
    let events = 0;
    let level = 0;

    vi.spyOn(getEventBus(), "publish").mockImplementation(({ event }) => {
      events += 1;

      if (source.current()?.car.tractionControl1 !== level) stale.push(event);
    });

    for (const next of raceTicks({ from: 300, until: 420, everyNth: 12 })) {
      level += 1;
      controller.deliver({ ...next, dcTractionControl: level }, session);
    }

    expect(events).toBeGreaterThan(50);
    expect(stale).toEqual([]);
  });

  it("builds the state again for a live step's events when something read it ahead of the steps", () => {
    const source = createIracingStateSource(silentLogger, { replay: NO_REPLAY });
    const getSessionInfo = controller.getSessionInfo.bind(controller);
    const stale: string[] = [];
    let early: unknown = null;
    let events = 0;

    // The tick asks for the session info ahead of its steps, and so does the state while it is built.
    vi.spyOn(controller, "getSessionInfo").mockImplementation(() => {
      if (early === null) {
        early = "being built";
        early = source.current();
      }

      return getSessionInfo();
    });
    vi.spyOn(getEventBus(), "publish").mockImplementation(({ event }) => {
      events += 1;

      if (source.current() === early) stale.push(event);
    });

    for (const next of raceTicks({ from: 300, until: 420, everyNth: 12 })) {
      early = null;
      controller.deliver(next, session);
    }

    expect(events).toBeGreaterThan(50);
    expect(stale).toEqual([]);
  });

  it("reports a listener's throw", () => {
    const logger = { ...silentLogger, error: vi.fn() };
    const source = createIracingStateSource(logger, { replay: NO_REPLAY });

    source.subscribe(() => {
      throw new Error("broken");
    });
    controller.deliver(tick!, session);

    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
