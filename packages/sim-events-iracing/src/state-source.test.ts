import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import { goneSourceProblems, stateProblems } from "@iracedeck/sim-contract/testing";
import { _resetSimEventsIracing, initializeSimEventsIracing } from "@iracedeck/sim-events-iracing";
import { FakeSdkController, raceSessionInfo, raceTicks } from "@iracedeck/sim-events-iracing/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createIracingStateSource } from "./state-source.js";

const session = raceSessionInfo();
const [tick] = raceTicks({ from: 300, until: 301 });

let controller: FakeSdkController;

beforeEach(() => {
  controller = new FakeSdkController();
  initializeEventBus();
  initializeSimEventsIracing(getEventBus(), controller, silentLogger);
});

afterEach(() => {
  _resetSimEventsIracing();
  _resetEventBus();
});

describe("createIracingStateSource", () => {
  it("passes the contract every sim must: whole, frozen groups, and null once the sim is gone", () => {
    const source = createIracingStateSource(silentLogger);

    expect(goneSourceProblems(source)).toEqual([]);

    controller.deliver(tick!, session);
    expect(stateProblems(source.current()!)).toEqual([]);

    controller.disconnect();
    expect(goneSourceProblems(source)).toEqual([]);
  });

  it("tells its listeners of a tick once the state answers for it", () => {
    const source = createIracingStateSource(silentLogger);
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

  it("reports a listener's throw", () => {
    const logger = { ...silentLogger, error: vi.fn() };
    const source = createIracingStateSource(logger);

    source.subscribe(() => {
      throw new Error("broken");
    });
    controller.deliver(tick!, session);

    expect(logger.error).toHaveBeenCalledTimes(1);
  });
});
