import { _resetAudioScenarios, type ContractReport, initializeAudioScenarios } from "@iracedeck/audio-scenarios";
import { _resetEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import { createIracingSimRuntime, wireRaceEngineer } from "@iracedeck/race-engineer-wiring";
import { createFakeStateSource } from "@iracedeck/sim-contract/testing";
import { WITHHELD_CALLOUTS } from "@iracedeck/usage-data/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The session note says roughly how many stops and incidents a race had, so the
// daily summary, which carries an id, must count no callout one of them causes
// or re-arms (#1883), nor one that says how long the race was more finely than
// the summary's length bucket: the two could otherwise be matched. `usage-data`
// holds the list as plain ids, since it knows no catalog; this package is where
// the two meet. It is held to every contract the production registration
// (`wireRaceEngineer`) makes, and nothing passes by default: a callout on an
// event that is not named below fails here until it is withheld or its event is
// named with the reason its callouts may be counted.

/** Every event whose callouts the summary counts, with why they tell nothing of the player's own stops or incidents. */
const COUNTED_EVENTS: Readonly<Record<string, string>> = {
  ...because("the race's caution, the same for everyone in it", [
    "caution.extraLap",
    "caution.fieldCaught",
    "caution.gapOpened",
    "caution.gapStillOpen",
    "caution.lastLapCheckpoint",
    "caution.leaderCaughtPaceCar",
    "caution.lineup.changed",
    "caution.oneLapToGreen",
    "caution.restarted",
    "flag.caution-waving.raised",
    "paceCar.deployed",
    "paceCar.off",
  ]),
  ...because("a flag shown to everyone, or for other cars", [
    "flag.blue.raised",
    "flag.checkered.raised",
    "flag.crossed.raised",
    "flag.debris.raised",
    "flag.green-held.raised",
    "flag.green.raised",
    "flag.one-pace-lap-to-go.raised",
    "flag.red.raised",
    "flag.white-last-lap.raised",
    "flag.white-leader.raised",
    "flag.white.raised",
    "flag.yellow-waving.raised",
    "flag.yellow.cleared",
    "flag.yellow.raised",
  ]),
  ...because("the start, before any stop or incident", [
    "position.startSettled",
    "rollingStart.lineup.changed",
    "rollingStart.pace-car-moving.raised",
    "startLight.countdown.raised",
    "startLight.start-go.raised",
    "startLight.start-ready.raised",
  ]),
  ...because("once in any race driven past its middle, whatever its length", ["race.halfway.crossed"]),
  ...because("the session's own course and the track", [
    "cornerName.approaching",
    "race.finished",
    "sectorStart.approaching",
    "session.changed",
    "track.wetness.changed",
  ]),
  ...because("laps, places and gaps, which move with every car", [
    "fastestLap.set",
    "gap.thresholdCrossed",
    "gap.trendChanged",
    "lap.completed",
    "overtake.completed",
    "overtake.lost",
  ]),
  ...because("another car's stop or penalty", [
    "opponentFlag.flagged",
    "opponentPit.entered",
    "position.pittedCarsPassed",
  ]),
  ...because(
    "other cars nearby, all race long; a stop or an incident of the player's may bring or hold back one, but never numbers them",
    [
      "classNeighbor.offered",
      "closingCar.entered",
      "incidentAhead.raised",
      "traffic.fasterClassClosing",
    ],
  ),
  ...because("race control opens and closes the pits for everyone", ["pitsOpen.changed"]),
  ...because(
    "the driver asks, any number of times and outside a stop too; the translator is silent while the stall flag is set",
    [
      "pitService.toggled",
      "telemetryReadout.requested",
      "tireService.changed",
      "tireService.compoundChanged",
    ],
  ),
  ...because("the spotter's cars alongside", ["pit-crew.spotter-call", "pit-crew.spotter-info"]),
};

function because(reason: string, events: readonly string[]): Record<string, string> {
  return Object.fromEntries(events.map((event) => [event, reason]));
}

/** What decides a contract: its event, or its own id for the ones fired by hand. */
const keyOf = ({ id, event }: Pick<ContractReport, "id" | "event">): string => event ?? id;

/** The contracts neither withheld nor on a counted event. */
function undecided(contracts: readonly Pick<ContractReport, "id" | "event">[]): string[] {
  return contracts
    .filter((contract) => !WITHHELD_CALLOUTS.has(contract.id) && !(keyOf(contract) in COUNTED_EVENTS))
    .map((contract) => `${contract.id} (${keyOf(contract)})`);
}

const silentAudio = new Proxy({}, { get: () => vi.fn() }) as unknown as Parameters<typeof initializeAudioScenarios>[1];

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
      sim: createIracingSimRuntime(createFakeStateSource()),
      voice: { driverNames: [] },
      trafficRejoin: true,
    });
    contracts = engine.contracts();
  });

  afterAll(() => {
    _resetAudioScenarios();
    _resetEventBus();
  });

  it("decides every registered callout", () => {
    expect(contracts.length).toBeGreaterThan(100);
    expect(undecided(contracts)).toEqual([]);
  });

  it("control: a callout on an event nobody has decided fails, however harmless it sounds", () => {
    expect(
      undecided([
        { id: "pit-crew.new-stop-line", event: "pitStop.completed" },
        { id: "pit-crew.new-lead-line", event: "raceLead.taken" as never },
        { id: "pit-crew.new-manual-line", event: null },
        { id: "pit-crew.new-blue-flag-line", event: "flag.blue.raised" },
      ]),
    ).toEqual([
      "pit-crew.new-stop-line (pitStop.completed)",
      "pit-crew.new-lead-line (raceLead.taken)",
      "pit-crew.new-manual-line (pit-crew.new-manual-line)",
    ]);
  });

  it("names no callout and no counted event the catalog does not have", () => {
    const ids = new Set(contracts.map(({ id }) => id));
    const keys = new Set(contracts.map(keyOf));

    expect([...WITHHELD_CALLOUTS].filter((id) => !ids.has(id))).toEqual([]);
    expect(Object.keys(COUNTED_EVENTS).filter((key) => !keys.has(key))).toEqual([]);
  });

  it("withholds no callout on a counted event", () => {
    const both = contracts.filter(
      (contract) => WITHHELD_CALLOUTS.has(contract.id) && keyOf(contract) in COUNTED_EVENTS,
    );

    expect(both.map(({ id }) => id)).toEqual([]);
  });
});
