/**
 * Pit Crew's radio check (#554) on the real deck-core, settings and scenario
 * engine: when the engineer answers that the sim is there, and with what.
 */
import {
  _resetAudioScenarios,
  HOLDS_FOR_A_COMING_CALL,
  initializeAudioScenarios,
  type IScenarioEngine,
  WEIGHT,
} from "@iracedeck/audio-scenarios";
import { _resetAudio, AudioChannel, getAudio } from "@iracedeck/audio-service";
import { _resetEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";

import { _resetFeatureGateSync } from "../../audio/feature-gates.js";
import { eventOf, keyContext } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { initializeSilentAudio } from "../../shared/silent-audio.test-support.js";
import { _setLastTelemetryConnectedForTests, PitCrew, RADIO_CHECK_CLIPS_ID } from "./pit-crew.js";

const NAME_CLIP = "voice/default/names/niklas.mp3";
const RADIO_CHECK_CLIP = "voice/default/toggle/radio-check-01.mp3";
const PLAYED = "Telemetry connected — playing radio check";

let deck: NeutralDeck;
let action: PitCrew;
let playOnChannel: MockInstance<ReturnType<typeof getAudio>["playOnChannel"]>;

beforeEach(async () => {
  _setLastTelemetryConnectedForTests(null);
  _resetFeatureGateSync();
  deck = await NeutralDeck.start();
  initializeSilentAudio();
  playOnChannel = vi.spyOn(getAudio(), "playOnChannel").mockReturnValue(true);
  action = newAction();
  deck.set({
    pitCrewRaceEngineerEnabled: true,
    raceEngineerVoice: "default",
    driverName: "niklas",
    _raceEngineerVoices: JSON.stringify(["default", "other"]),
    _driverNames: JSON.stringify(["niklas", "driver"]),
  });
});

afterEach(() => {
  deck.stop();
  _resetAudioScenarios();
  _resetEventBus();
  _resetAudio();
});

const newAction = (): PitCrew => new PitCrew({ ...silentLogger, info: vi.fn(), debug: vi.fn() });

/** Starts the scenario engine over these clips. What it is asked to play is the answer. */
function startEngine(clips: readonly string[] = [NAME_CLIP, RADIO_CHECK_CLIP]) {
  const engine = initializeAudioScenarios(initializeEventBus(silentLogger), getAudio(), {
    clips: [...clips],
    ambientLoop: "",
    ticks: { open: "", close: "" },
  });

  return vi.spyOn(engine, "playClips").mockReturnValue("playing");
}

const show = (id: string, on: PitCrew = action): Promise<void> => on.onWillAppear(eventOf(keyContext(id), {}));

describe("through the Race Engineer's scheduler (#1696)", () => {
  let playClips: MockInstance<IScenarioEngine["playClips"]>;

  beforeEach(() => {
    playClips = startEngine();
  });

  it("plays the driver's name and the check once the sim is there", async () => {
    await show("one");
    expect(playClips).not.toHaveBeenCalled();

    deck.car({});

    expect(playClips).toHaveBeenCalledExactlyOnceWith(RADIO_CHECK_CLIPS_ID, [NAME_CLIP, RADIO_CHECK_CLIP], {
      weight: WEIGHT.NORMAL,
      whenBusy: "skip",
      // Nor does the hold before a pit-exit call keep it back (#1999).
      passes: HOLDS_FOR_A_COMING_CALL,
    });
    expect(playOnChannel).not.toHaveBeenCalled();
    expect(action["logger"].info).toHaveBeenCalledWith(PLAYED);
  });

  it("plays as the key appears when the sim was there before it", async () => {
    deck.car({});

    await show("one");

    expect(playClips).toHaveBeenCalledOnce();
  });

  it("is left out while the engineer holds the radio", async () => {
    playClips.mockReturnValue("bus-busy");
    await show("one");

    deck.car({});

    expect(playClips).toHaveBeenCalledOnce();
    expect(playOnChannel).not.toHaveBeenCalled();
    expect(action["logger"].debug).toHaveBeenCalledWith("Radio check skipped — the engineer holds the radio");
    expect(action["logger"].info).not.toHaveBeenCalledWith(PLAYED);
  });

  it("plays once per connection, whatever the sim then reports", async () => {
    await show("one");

    deck.car({});
    deck.car({ gear: 1 });
    deck.car({ gear: 2 });
    expect(playClips).toHaveBeenCalledOnce();

    deck.car(null);
    deck.car({});
    expect(playClips).toHaveBeenCalledTimes(2);
  });

  it("plays once for two instances of the action", async () => {
    await show("one");
    await show("two", newAction());

    deck.car({});

    expect(playClips).toHaveBeenCalledOnce();
  });

  it("stays silent with the Race Engineer off, and does not catch up when it is switched on", async () => {
    deck.set({ pitCrewRaceEngineerEnabled: false });
    await show("one");

    deck.car({});
    deck.set({ pitCrewRaceEngineerEnabled: true });
    deck.car({ gear: 1 });

    expect(playClips).not.toHaveBeenCalled();
    expect(playOnChannel).not.toHaveBeenCalled();
  });

  it.each([
    ["with the check switched off", { calloutEnabledTelemetryConnectRadioCheck: false }, "opt-in is off"],
    ["without a voice", { _raceEngineerVoices: "[]" }, "no voice available"],
    ["without a driver's name", { _driverNames: "[]" }, "no driver name available"],
  ])("stays silent %s", async (_, settings, reason) => {
    deck.set(settings);
    await show("one");

    deck.car({});

    expect(action["logger"].debug).toHaveBeenCalledWith(`Radio check skipped — ${reason}`);
    expect(playClips).not.toHaveBeenCalled();
    expect(playOnChannel).not.toHaveBeenCalled();
  });
});

it("opens with the name clip the voice has, a take included (#1173)", async () => {
  const playClips = startEngine(["voice/other/names/niklas-01.mp3", "voice/other/toggle/radio-check-01.mp3"]);

  deck.set({ raceEngineerVoice: "other" });
  await show("one");

  deck.car({});

  expect(playClips.mock.calls[0]?.[1]).toEqual([
    "voice/other/names/niklas-01.mp3",
    "voice/other/toggle/radio-check-01.mp3",
  ]);
});

it("plays straight onto the Voice channel without the scenario engine", async () => {
  const onChannelComplete = vi.spyOn(getAudio(), "onChannelComplete");

  await show("one");

  deck.car({});

  expect(playOnChannel).toHaveBeenCalledExactlyOnceWith(AudioChannel.Voice, NAME_CLIP);
  expect(action["logger"].info).toHaveBeenCalledWith(PLAYED);

  // The mixer tells that the first clip is over.
  onChannelComplete.mock.calls.at(-1)?.[1]?.();

  expect(playOnChannel).toHaveBeenLastCalledWith(AudioChannel.Voice, RADIO_CHECK_CLIP);
});
