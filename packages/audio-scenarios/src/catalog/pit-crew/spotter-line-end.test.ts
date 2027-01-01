/**
 * The spotter's calls while a line that is almost done is left to finish
 * (issue #1998), through the real engine: what is said is settled when the
 * line ends, from what the driver had been told by then.
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import type { CalloutScript } from "@iracedeck/callout-script";
import { _resetEventBus, type IEventBus, initializeEventBus, type RadarState } from "@iracedeck/event-bus";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_FRAME, WEIGHT } from "../../dsl.js";
import { _resetAudioScenarios, getScenarioEngine, initializeAudioScenarios } from "../../interpreter.js";
import {
  _resetSpotterEngine,
  registerSpotterEngine,
  SPOTTER_CALL_SCENARIO_ID,
  SPOTTER_CLEAR_FALLBACK_MS,
  SPOTTER_CLIP_BASES,
  SPOTTER_INFO_SCENARIO_ID,
  SPOTTER_STILL_THERE_DEFAULT_MS,
} from "./spotter-engine.js";

const LINE = "test/line.mp3";
const SPOTTER = { frame: NO_FRAME, sequence: ["{{spotterClip}}"] };
const SCRIPT = {
  schema: 1,
  frames: {},
  pools: {},
  fragments: {},
  scenarios: {
    [SPOTTER_CALL_SCENARIO_ID]: SPOTTER,
    [SPOTTER_INFO_SCENARIO_ID]: SPOTTER,
  },
} as unknown as CalloutScript;

let bus: IEventBus;
let audio: FakeAudio;
let radar: RadarState;
let alwaysCutsIn: boolean;
let gap: number | null;

const clips = (): string[] =>
  audio._played
    .filter((p) => p.channel === AudioChannel.Voice)
    .map((p) => p.path.replace(/^(voice\/v\/spotter|test)\/|\.mp3$/g, ""));
const go = (to: RadarState): void => {
  const from = radar;
  radar = to;
  bus.publish({ event: "radar.changed", timestamp: Date.now(), telemetry: null, data: { from, to } } as never);
};
const lineEnds = (): void => audio._triggerChannelEnd(AudioChannel.Voice);
const waiting = (): string | null => getScenarioEngine().waitingForLineEnd(AudioBus.Voice);

beforeEach(() => {
  vi.useFakeTimers();
  _resetAudioScenarios();
  _resetSpotterEngine();
  _resetEventBus();
  bus = initializeEventBus();
  audio = createFakeAudio();
  audio.getChannelTimeLeftMs.mockReturnValue(900);
  radar = "clear";
  alwaysCutsIn = false;
  gap = null;
  const engine = initializeAudioScenarios(
    bus,
    audio,
    {
      clips: [LINE, ...SPOTTER_CLIP_BASES.map((base) => `voice/v/spotter/${base}.mp3`)],
      ambientLoop: "",
      ticks: { open: "", close: "" },
    } as never,
    undefined,
    () => "v",
    undefined,
    () => 1000,
  );
  registerSpotterEngine(bus, {
    getMasterEnabled: () => true,
    getCarsEnabled: () => true,
    getStillThereEnabled: () => true,
    getStillThereIntervalMs: () => SPOTTER_STILL_THERE_DEFAULT_MS,
    getTrackDirection: () => "neutral",
    getNearestCarGapMeters: () => gap,
    getLatestTelemetry: () => ({}) as TelemetryData,
    getSessionClass: () => null,
    getAlwaysCutsIn: () => alwaysCutsIn,
  });
  engine.defineScenario({
    id: "test.line",
    bus: AudioBus.Voice,
    channel: AudioChannel.Voice,
    weight: WEIGHT.CHATTER,
    sequence: [LINE],
  });
  engine.setScripts(new Map([["v", SCRIPT]]));
  engine.fire("test.line");
  expect(clips()).toEqual(["line"]);
});

afterEach(() => {
  _resetSpotterEngine();
  _resetAudioScenarios();
  _resetEventBus();
  vi.useRealTimers();
});

describe("a spotter call waiting for a line to end (issue #1998)", () => {
  it("plays when the line ends", () => {
    go("left");
    expect(clips()).toEqual(["line"]);

    lineEnds();
    expect(clips()).toEqual(["line", "car-left"]);
  });

  it("says what is alongside by then, from what the driver was told", () => {
    go("left");
    go("both");
    go("right");
    lineEnds();

    // Never told of a car on the left, so it is not "Clear left, car right".
    expect(clips()).toEqual(["line", "car-right"]);
  });

  it("says nothing of a car that came and went", () => {
    go("left");
    go("clear");
    expect(waiting()).toBeNull();
    lineEnds();
    vi.advanceTimersByTime(10_000);

    expect(clips()).toEqual(["line"]);
    expect(getScenarioEngine().describeState().buses[0].holds).toEqual([]);
  });

  it("still says it is clear of a car the driver had been told of", () => {
    go("left");
    lineEnds();
    lineEnds();
    getScenarioEngine().fire("test.line"); // kept off by the floor
    vi.advanceTimersByTime(SPOTTER_STILL_THERE_DEFAULT_MS); // the reminder plays
    expect(clips()).toHaveLength(3);

    go("two-left"); // waits for the reminder's last words
    expect(waiting()).toBe(SPOTTER_CALL_SCENARIO_ID);
    go("clear");
    vi.advanceTimersByTime(SPOTTER_CLEAR_FALLBACK_MS);
    lineEnds();

    expect(clips().at(-1)).toBe("clear");
    expect(clips()).not.toContain("two-cars-left");
  });

  it("takes back a waiting Clear when the car is there again, and says nothing new", () => {
    audio.getChannelTimeLeftMs.mockReturnValue(null);
    go("left");
    lineEnds();
    getScenarioEngine().releaseFocus(AudioBus.Voice, "spotter");
    getScenarioEngine().fire("test.line");
    audio.getChannelTimeLeftMs.mockReturnValue(900);

    go("clear");
    expect(waiting()).toBe(SPOTTER_INFO_SCENARIO_ID);
    go("left");
    expect(waiting()).toBeNull();
    lineEnds();

    expect(clips()).toEqual(["line", "car-left", "line"]);
  });

  it.each([3, null])("says it is clear after its own late call, when the car went during that (gap %s)", (meters) => {
    gap = meters;
    go("left");
    lineEnds();
    go("clear");
    vi.advanceTimersByTime(SPOTTER_CLEAR_FALLBACK_MS);
    expect(clips()).toEqual(["line", "car-left"]);

    lineEnds();
    vi.advanceTimersByTime(SPOTTER_CLEAR_FALLBACK_MS);
    expect(clips()).toEqual(["line", "car-left", "clear"]);
  });

  it("is not replaced by the still-there reminder", () => {
    audio.getChannelTimeLeftMs.mockReturnValue(1000);
    vi.advanceTimersByTime(0);
    go("left");
    // A line that takes longer than it said, and a reminder due meanwhile.
    vi.advanceTimersByTime(1499);
    expect(waiting()).toBe(SPOTTER_CALL_SCENARIO_ID);
    lineEnds();

    expect(clips()).toEqual(["line", "car-left"]);
  });

  it("cuts in when the user has the spotter always do so", () => {
    alwaysCutsIn = true;
    go("left");

    expect(clips()).toEqual(["line", "car-left"]);
  });
});
