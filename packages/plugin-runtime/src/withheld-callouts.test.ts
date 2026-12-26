import { _resetAudioScenarios, type ContractReport, initializeAudioScenarios } from "@iracedeck/audio-scenarios";
import { _resetEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import { createIracingSimRuntime, wireRaceEngineer } from "@iracedeck/race-engineer-wiring";
import { WITHHELD_CALLOUTS } from "@iracedeck/usage-data/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The session note says roughly how many stops and incidents a race had, so the
// daily summary, which carries an id, must count no callout one of them
// triggers (#1883): the two could otherwise be matched. `usage-data` holds the
// list as plain ids, since it knows no catalog; this package is where the two
// meet. It is held to every contract the production registration
// (`wireRaceEngineer`) makes, never a hand-picked list: a new callout on an
// event that sounds like a stop or an incident fails here until it is withheld,
// or its event is named below with the reason its callouts may be counted.

/** An event that may tell of the player's own stop or incident; every contract on one needs a decision. */
const SUSPECT_EVENT = /pit|tire|limiter|incident|damage|refuel|rejoin/i;

/** The suspect events whose callouts the summary still counts, each with why. */
const COUNTED_EVENTS: Readonly<Record<string, string>> = {
  "pitService.toggled": "the driver asks for a service, any number of times and outside a stop too",
  "pitService.autoFuelSwitched": "the driver switches autofuel, any number of times and outside a stop too",
  "tireService.changed": "the driver asks for tires, any number of times and outside a stop too",
  "tireService.compoundChanged": "the driver chooses a compound, any number of times and outside a stop too",
  "pitsOpen.changed": "race control opens and closes the pits for everyone",
  "opponentPit.entered": "another car's stop",
  "position.pittedCarsPassed": "other cars' stops",
  "damage.repairNeeded.raised": "the car's repair state, which no incident value decides",
  "traffic.rejoin": "a car standing beside the track, incident or not; behind a development flag (#1113)",
};

/** The contracts fired by hand rather than by an event, whose trigger this check cannot read: the spotter's cars alongside. */
const EVENTLESS = ["pit-crew.spotter-call", "pit-crew.spotter-info"];

const silentAudio = new Proxy({}, { get: () => vi.fn() }) as unknown as Parameters<typeof initializeAudioScenarios>[1];

/** The contracts on a suspect event that are neither withheld nor on a counted event, and the undecided eventless ones. */
function undecided(contracts: readonly Pick<ContractReport, "id" | "event">[]): string[] {
  return contracts
    .filter(({ id, event }) => {
      if (WITHHELD_CALLOUTS.has(id)) return false;

      return event === null ? !EVENTLESS.includes(id) : SUSPECT_EVENT.test(event) && !(event in COUNTED_EVENTS);
    })
    .map(({ id, event }) => `${id} (${event ?? "no event"})`);
}

describe("the callouts the daily summary withholds, against the registered catalog (#1883)", () => {
  let contracts: readonly ContractReport[];

  beforeAll(() => {
    const bus = initializeEventBus(silentLogger);
    const engine = initializeAudioScenarios(
      bus,
      silentAudio,
      { clips: [], ambientLoop: "", ticks: { open: "", close: "" } },
      silentLogger,
    );

    // The development flag's lines too: they are decided before they ship.
    wireRaceEngineer(bus, {
      logger: silentLogger,
      sim: createIracingSimRuntime(),
      voice: { driverNames: [] },
      trafficRejoin: true,
    });
    contracts = engine.contracts();
  });

  afterAll(() => {
    _resetAudioScenarios();
    _resetEventBus();
  });

  it("decides every callout on an event that may tell of a stop or an incident", () => {
    expect(contracts.length).toBeGreaterThan(100);
    expect(undecided(contracts)).toEqual([]);
  });

  it("control: finds a new callout on a stop or an incident, and one with no event", () => {
    expect(
      undecided([
        { id: "pit-crew.new-stop-line", event: "pitStop.completed" },
        { id: "pit-crew.new-incident-line", event: "incident.occurred" },
        { id: "pit-crew.new-manual-line", event: null },
        { id: "pit-crew.new-flag-line", event: "flag.blue.raised" },
      ]),
    ).toEqual([
      "pit-crew.new-stop-line (pitStop.completed)",
      "pit-crew.new-incident-line (incident.occurred)",
      "pit-crew.new-manual-line (no event)",
    ]);
  });

  it("names no callout and no counted event the catalog does not have", () => {
    const ids = new Set(contracts.map(({ id }) => id));
    const events = new Set(contracts.map(({ event }) => event));

    expect([...WITHHELD_CALLOUTS].filter((id) => !ids.has(id))).toEqual([]);
    expect(Object.keys(COUNTED_EVENTS).filter((event) => !events.has(event as never))).toEqual([]);
    expect(EVENTLESS.filter((id) => !ids.has(id))).toEqual([]);
  });

  it("withholds no callout on a counted event", () => {
    const both = contracts.filter(
      ({ id, event }) => WITHHELD_CALLOUTS.has(id) && event !== null && event in COUNTED_EVENTS,
    );

    expect(both.map(({ id }) => id)).toEqual([]);
  });
});
