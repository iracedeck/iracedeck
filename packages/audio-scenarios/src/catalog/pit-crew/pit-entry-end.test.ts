/**
 * The calls made on the way into the pits, when the driver stays out after all
 * (issue #2034): the real contracts through both bundled scripts, so what is
 * heard is the shipped `pit-entry` frame.
 */
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import shawnScript from "@iracedeck/audio-assets/voice/shawn/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import { type CalloutScript, collectScriptReferences } from "@iracedeck/callout-script";
import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import type { PitReadbackSnapshot, SimEventMap, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NO_FRAME, WEIGHT } from "../../dsl.js";
import { _resetAudioScenarios, initializeAudioScenarios, type IScenarioEngine } from "../../interpreter.js";
import { frameFragments } from "./family-references.test-util.js";
import { buildNoLimiterContracts, registerNoLimiterVocabulary } from "./no-limiter.js";
import { PIT_ENTRY_ENDS_ON } from "./pit-entry-end.js";
import { buildPitLimiter } from "./pit-limiter.js";
import { PIT_READBACK_CONTRACTS, registerReadbackVocabulary } from "./readback.js";

const VOICE = "test";
const OPEN = "sfx/IRD-tick-open.mp3";
const CLOSE = "sfx/IRD-tick-close.mp3";
const BLOCKER = `voice/${VOICE}/blocker.mp3`;
const clip = (base: string): string => `voice/${VOICE}/${base}-01.mp3`;
const REMINDER = clip("pit-readback/opener-entry-limiter");
const MIND_THE_LIMIT = clip("pit-limiter/entry");
const PLAN = clip("pit-readback/empty-fallback");
const TAKEN_BACK = clip("radio/not-pitting");
const NEVER_MIND = clip("radio/never-mind");

const ENTRY_IDS = ["pit-crew.limiter-entry", "pit-crew.no-limiter-entry", "pit-crew.pit-readback-entry"];

let audio: FakeAudio;
let engine: IScenarioEngine;
let telemetry: TelemetryData;
let limiterEngaged: boolean;

const withLimiter = { dcPitSpeedLimiterToggle: false, EngineWarnings: 0, OnPitRoad: false } as unknown as TelemetryData;
const noLimiter = { EngineWarnings: 0, OnPitRoad: false } as unknown as TelemetryData;

/** The three entry calls and the exit readback, of a voice's own script. */
function narrowed(script: CalloutScript): CalloutScript {
  const ids = [...ENTRY_IDS, "pit-crew.pit-readback-exit"];

  return {
    ...script,
    scenarios: Object.fromEntries(ids.map((id) => [id, script.scenarios[id]])),
    fragments: { ...frameFragments(script), "readback-body": script.fragments!["readback-body"] },
  };
}

function setUp(script: CalloutScript): void {
  const pools = new Set([...collectScriptReferences(script).pools]);

  initializeEventBus(silentLogger);
  audio = createFakeAudio();
  engine = initializeAudioScenarios(
    getEventBus(),
    audio,
    {
      clips: [OPEN, CLOSE, "sfx/IRD-ambient-pit.mp3", BLOCKER, ...[...pools].map(clip)],
      ambientLoop: "sfx/IRD-ambient-pit.mp3",
      ticks: { open: OPEN, close: CLOSE },
    },
    silentLogger,
    () => VOICE,
  );

  const limiter = buildPitLimiter({
    getLatestTelemetry: () => telemetry,
    getPlayerInPitStall: () => false,
    getReadbackSnapshot: () => ({ hasPitLimiter: telemetry !== noLimiter, limiterEngaged }) as PitReadbackSnapshot,
  });

  limiter.registerVocabulary(engine);
  registerNoLimiterVocabulary(engine, () => null);
  registerReadbackVocabulary(engine, () => null);

  for (const contract of [
    ...limiter.contracts,
    ...buildNoLimiterContracts({ getPlayerInPitStall: () => false }),
    ...PIT_READBACK_CONTRACTS,
  ]) {
    if (script.scenarios[contract.id]) engine.defineContract(contract);
  }

  engine.setScripts(new Map([[VOICE, script]]));
}

function publish<T extends SimEventName>(event: T, data: SimEventMap[T]["data"]): void {
  getEventBus().publish({ event, timestamp: 0, telemetry, data } as unknown as SimEventOf<T>);
}

/** The two events of a pit entry, in the sim's order. */
function driveIn(): void {
  publish("pitLane.approaching", {});
  publish("pitService.readbackRequested", { reason: "entry" });
}

const stayOut = (): void => publish("pitLane.entryAbandoned", {});
const openingDone = (): void => audio._triggerChannelEnd(AudioChannel.SFX);
const clipDone = (): void => audio._triggerChannelEnd(AudioChannel.Voice);

function flush(): void {
  for (let i = 0; i < 40; i++) {
    clipDone();
    openingDone();
  }
}

const spoken = (): string[] => audio._played.filter((p) => p.channel === AudioChannel.Voice).map((p) => p.path);

function interruptWith(path: string): void {
  engine.defineScenario({
    id: "test.blocker",
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    weight: WEIGHT.CRITICAL,
    interrupt: true,
    frame: NO_FRAME,
    sequence: [path],
  });
  engine.fire("test.blocker");
}

describe.each([
  ["default", defaultScript as CalloutScript],
  ["shawn", shawnScript as CalloutScript],
])("the driver stays out after all, in the %s voice (issue #2034)", (_voice, bundled) => {
  const script = narrowed(bundled);

  beforeEach(() => {
    telemetry = withLimiter;
    limiterEngaged = false;
    setUp(script);
  });

  afterEach(() => {
    _resetAudioScenarios();
    _resetEventBus();
  });

  it("taking the pits, the reminder and the plan are heard whole", () => {
    driveIn();
    flush();

    expect(spoken()[0]).toBe(REMINDER);
    expect(spoken()).toContain(PLAN);
    expect(spoken()).not.toContain(TAKEN_BACK);
  });

  it("cuts the reminder being spoken, says so once, and drops the plan behind it", () => {
    driveIn();
    openingDone();
    stayOut();
    flush();

    expect(spoken()).toEqual([REMINDER, TAKEN_BACK]);
    expect(audio._played.at(-1)?.path).toBe(CLOSE);
  });

  it("cuts the plan being spoken, with the limiter already on", () => {
    limiterEngaged = true;
    driveIn();
    openingDone();

    const heard = spoken();

    stayOut();
    flush();

    expect(heard).toHaveLength(1);
    expect(heard).not.toContain(REMINDER);
    expect(spoken()).toEqual([...heard, TAKEN_BACK]);
  });

  it("gives one dismissal on a car with no limiter too", () => {
    telemetry = noLimiter;
    driveIn();
    openingDone();
    stayOut();
    flush();

    expect(spoken()).toEqual([MIND_THE_LIMIT, TAKEN_BACK]);
  });

  it("is silent when it comes during the opening click", () => {
    driveIn();
    stayOut();
    flush();

    expect(audio._played.map((p) => p.path)).toEqual([OPEN]);
  });

  it("drops both while they wait for the radio, without a word", () => {
    interruptWith(BLOCKER);
    driveIn();
    stayOut();
    flush();

    expect(spoken()).toEqual([BLOCKER]);
  });

  it("drops a line another call has cut, without a word", () => {
    driveIn();
    openingDone();
    interruptWith(BLOCKER);
    stayOut();
    flush();

    expect(spoken()).toEqual([REMINDER, BLOCKER]);
  });

  it("says nothing more once the plan has been heard", () => {
    driveIn();
    flush();

    const heard = spoken();

    stayOut();
    flush();

    expect(spoken()).toEqual(heard);
  });

  it("leaves the exit readback alone", () => {
    publish("pitService.readbackRequested", { reason: "exit" });
    openingDone();
    stayOut();
    flush();

    expect(spoken()).not.toContain(TAKEN_BACK);
    expect(spoken()).not.toContain(NEVER_MIND);
    expect(spoken()).toContain(PLAN);
  });

  it("is cut with its own words in a pack that has no pit-entry frame", () => {
    _resetAudioScenarios();
    _resetEventBus();

    const scenarios = Object.fromEntries(
      Object.entries(script.scenarios).map(([id, { frame: _frame, ...entry }]) => [id, entry]),
    );

    setUp({ ...script, scenarios, frames: { radio: script.frames!.radio } });
    driveIn();
    openingDone();
    stayOut();
    flush();

    expect(spoken()).toEqual([REMINDER, NEVER_MIND]);
  });
});

describe("the contracts that end when the driver stays out (issue #2034)", () => {
  it("are the three calls made on the way in, and no other of their families", () => {
    const contracts = [
      ...buildPitLimiter({
        getLatestTelemetry: () => null,
        getPlayerInPitStall: () => null,
        getReadbackSnapshot: () => null,
      }).contracts,
      ...buildNoLimiterContracts({ getPlayerInPitStall: () => null }),
      ...PIT_READBACK_CONTRACTS,
    ];

    expect(contracts.filter((c) => c.endsOn === PIT_ENTRY_ENDS_ON).map((c) => c.id)).toEqual(ENTRY_IDS);
  });
});
