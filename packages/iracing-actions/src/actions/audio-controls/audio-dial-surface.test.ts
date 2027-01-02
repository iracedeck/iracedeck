import { tickSimVolumeStep } from "@iracedeck/audio-feedback";
import { _resetAudio } from "@iracedeck/audio-service";
import { BINDING_WARNING_GLYPH } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { getGlobalSettings } from "@iracedeck/settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  dialContext,
  eventOf,
  KNOB,
  lastImage,
  STRIP,
  type TestContext,
  textsOf,
  turnOf,
} from "../../shared/deck-events.test-support.js";
import { describeLateInput } from "../../shared/dial-late-input.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { initializeSilentAudio } from "../../shared/silent-audio.test-support.js";
import { AudioControls } from "./audio-controls.js";

vi.mock("@iracedeck/audio-feedback", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/audio-feedback")>()),
  tickSimVolumeStep: vi.fn(),
  playVolumeTick: vi.fn(),
}));

// What every turn and press sends is in `moved-actions.replay.test.ts` too, and what is stored in `audio-controls.test.ts`.

const TALK = { dial: { category: "voice-chat", pressAction: "push-to-talk" } };
/** Longer than a dial waits between two images. */
const NEXT_IMAGE_MS = 120;

let deck: NeutralDeck;
let action: AudioControls;

beforeEach(async () => {
  vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", true);
  vi.useFakeTimers();
  vi.mocked(tickSimVolumeStep).mockClear();
  deck = await NeutralDeck.start();
  deck.set({ radarVolume: 40, raceEngineerVolume: 60, pitCrewRadarEnabled: true, pitCrewRaceEngineerEnabled: true });
  initializeSilentAudio();
  action = new AudioControls(silentLogger);
});

afterEach(() => {
  deck.stop();
  _resetAudio();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const withDial = (category: string, pressAction = "none") => ({ dial: { category, pressAction } });

async function appear(settings: Record<string, unknown>, dial: TestContext = dialContext()): Promise<TestContext> {
  await action.onWillAppear(eventOf(dial, settings));

  return dial;
}

async function shownOn(dial: TestContext): Promise<string[]> {
  await vi.advanceTimersByTimeAsync(NEXT_IMAGE_MS);

  return textsOf(lastImage(dial));
}

async function press(settings: Record<string, unknown>): Promise<void> {
  const dial = await appear(settings);

  await action.onDialDown(eventOf(dial, settings));
}

describe("the host's hints", () => {
  it.each([
    ["voice-chat", "push-to-talk", { rotate: "Adjust voice chat volume", push: "Push to talk (hold)" }],
    ["voice-chat", "mute-driver", { rotate: "Adjust voice chat volume", push: "Mute a driver" }],
    ["spotter", "skip-call", { rotate: "Adjust spotter volume", push: "Skip spotter call" }],
    ["race-engineer", "mute-unmute", { rotate: "Adjust Race Engineer volume", push: "Mute / unmute" }],
    ["radar", "none", { rotate: "Adjust radar volume" }],
    // Stored for a Mode that doesn't offer it: a hint would promise something (#1196).
    ["master", "mute-driver", { rotate: "Adjust master volume" }],
  ])("%s with %s", async (category, pressAction, hints) => {
    const dial = await appear(withDial(category, pressAction));

    expect(dial.setTriggerDescription).toHaveBeenLastCalledWith(hints);
  });

  it("follow new settings", async () => {
    const dial = await appear(withDial("radar"));

    await action.onDidReceiveSettings(eventOf(dial, withDial("master")));

    expect(dial.setTriggerDescription).toHaveBeenLastCalledWith({ rotate: "Adjust master volume" });
  });
});

describe("a turn", () => {
  it("steps a volume of the sim's once per detent, five at most, with a tick for each that went out (#1455)", async () => {
    const settings = withDial("spotter");
    const dial = await appear(settings);

    await action.onDialRotate(turnOf(dial, settings, -9));
    expect(deck.tap.mock.calls).toEqual(Array.from({ length: 5 }, () => ["spotterQuieter"]));
    expect(vi.mocked(tickSimVolumeStep).mock.calls).toEqual(Array.from({ length: 5 }, () => ["down"]));

    deck.tap.mockResolvedValueOnce(false);
    await action.onDialRotate(turnOf(dial, settings, 2));
    expect(vi.mocked(tickSimVolumeStep).mock.calls.slice(5)).toEqual([["up"]]);
  });

  it("moves the level of one of iRaceDeck's own sounds by every detent, and shows it", async () => {
    const settings = withDial("race-engineer");
    const dial = await appear(settings);

    expect(await shownOn(dial)).toEqual(["RACE ENGINEER", "60"]);

    await action.onDialRotate(turnOf(dial, settings, 7));

    expect(await shownOn(dial)).toEqual(["RACE ENGINEER", "95"]);
    expect(deck.tap).not.toHaveBeenCalled();
    expect(tickSimVolumeStep).not.toHaveBeenCalled();
  });
});

describe("a press", () => {
  it.each([
    ["voice-chat", "mute-unmute", ["audioVoiceChatMute"]],
    ["voice-chat", "mute-driver", ["audioVoiceChatMuteDriver"]],
    ["spotter", "skip-call", ["spotterSilence"]],
    ["voice-chat", "none", []],
    // Stored for a Mode that doesn't offer it (#1196).
    ["master", "mute-unmute", []],
    ["voice-chat", "skip-call", []],
    ["radar", "mute-driver", []],
  ])("on %s with %s sends %j as it goes down, and sounds only if it does something", async (category, act, sent) => {
    const settings = withDial(category, act);

    await press(settings);

    expect(deck.tap.mock.calls.flat()).toEqual(sent);
    expect(action.dialPressShape(eventOf(dialContext(), settings))).toEqual({ kind: sent.length ? "tap" : "none" });
  });

  it.each([
    ["radar", "pitCrewRadarEnabled", "RADAR"],
    ["race-engineer", "pitCrewRaceEngineerEnabled", "RACE ENGINEER"],
  ])("switches %s off", async (category, setting, label) => {
    const settings = withDial(category, "mute-unmute");
    const dial = await appear(settings);

    await action.onDialDown(eventOf(dial, settings));

    expect((getGlobalSettings() as Record<string, unknown>)[setting]).toBe(false);
    expect(await shownOn(dial)).toEqual([label, "OFF"]);
    expect(deck.tap).not.toHaveBeenCalled();
  });
});

describe("Push to Talk", () => {
  it("says ON AIR for as long as the dial is down, new settings or not, and makes no sound", async () => {
    const dial = await appear(TALK);

    await action.onDialDown(eventOf(dial, TALK));
    expect(deck.hold.mock.calls).toEqual([["dial", "audioControlsPushToTalk"]]);
    expect(await shownOn(dial)).toContain("ON AIR");

    await action.onDidReceiveSettings(eventOf(dial, { dial: { ...TALK.dial, category: "master" } }));
    expect(await shownOn(dial)).toContain("ON AIR");

    await action.onDialUp(eventOf(dial, TALK));
    expect(await shownOn(dial)).toContain("MASTER");
    expect(action.dialPressShape(eventOf(dial, TALK))).toEqual({ kind: "none" });
  });

  it("stops saying so when the sim closes under a dial that is still held", async () => {
    const dial = await appear(TALK);

    await action.onDialDown(eventOf(dial, TALK));
    expect(await shownOn(dial)).toContain("ON AIR");

    await deck.closeSim();

    expect(deck.release).toHaveBeenCalledWith("dial");
    expect(await shownOn(dial)).not.toContain("ON AIR");
  });

  it("does not say so when nothing went out", async () => {
    deck.hold.mockResolvedValue(false);
    const dial = await appear(TALK);

    await action.onDialDown(eventOf(dial, TALK));

    expect(await shownOn(dial)).not.toContain("ON AIR");
  });

  it("does not say so once the dial was let go before it went out", async () => {
    let finish!: (sent: boolean) => void;

    deck.hold.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const dial = await appear(TALK);
    const pressed = action.onDialDown(eventOf(dial, TALK));

    await action.onDialUp(eventOf(dial, TALK));
    finish(true);
    await pressed;

    expect(await shownOn(dial)).not.toContain("ON AIR");
  });

  it("forgets a press whose dial left the screen before it went out", async () => {
    let finish!: (sent: boolean) => void;

    deck.hold.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const dial = await appear(TALK);
    const pressed = action.onDialDown(eventOf(dial, TALK));

    await action.onWillDisappear(eventOf(dial, TALK));
    await appear(TALK, dial);
    finish(true);
    await pressed;

    expect(await shownOn(dial)).not.toContain("ON AIR");
  });

  it("goes by the newest press, whatever comes of an earlier one", async () => {
    let finish!: (sent: boolean) => void;

    deck.hold.mockReturnValueOnce(new Promise((resolve) => (finish = resolve))).mockResolvedValue(false);
    const dial = await appear(TALK);
    const first = action.onDialDown(eventOf(dial, TALK));

    await action.onDialUp(eventOf(dial, TALK));
    const second = action.onDialDown(eventOf(dial, TALK));

    finish(true);
    await Promise.all([first, second]);

    expect(await shownOn(dial)).not.toContain("ON AIR");
  });

  it("sends nothing on a knob that never reports its release, and warns", async () => {
    vi.stubGlobal("__FEATURE_DIAL_EXTENDED_GESTURES__", false);
    bindEverything();
    const dial = await appear(TALK, dialContext("dial", KNOB));

    await action.onDialDown(eventOf(dial, TALK));

    expect(deck.hold).not.toHaveBeenCalled();
    expect(dial.setTriggerDescription).not.toHaveBeenCalled();
    expect(lastImage(dial)).toContain(BINDING_WARNING_GLYPH);
  });
});

function bindEverything(): void {
  deck.bind("audioVoiceChatVolumeUp", "audioVoiceChatVolumeDown", "audioControlsPushToTalk", "audioVoiceChatMute");
  deck.bind("audioMasterVolumeUp", "audioMasterVolumeDown", "spotterLouder", "spotterQuieter");
}

describe("the missing-binding warning", () => {
  it.each([
    ["everything set", "voice-chat", "mute-unmute", false],
    ["the press's own key unset", "voice-chat", "mute-driver", true],
    ["a press the Mode doesn't offer (#1196)", "master", "mute-unmute", true],
    ["one of iRaceDeck's own sounds", "radar", "mute-unmute", false],
  ])("with %s", async (_case, category, pressAction, isShown) => {
    bindEverything();

    for (const canvas of [STRIP, KNOB]) {
      const dial = await appear(withDial(category, pressAction), dialContext(canvas.id, canvas));

      expect(lastImage(dial).includes(BINDING_WARNING_GLYPH)).toBe(isShown);
    }
  });

  it("shows for one of the two keys a turn needs", async () => {
    deck.bind("spotterLouder");

    expect(lastImage(await appear(withDial("spotter")))).toContain(BINDING_WARNING_GLYPH);
  });
});

describeLateInput({
  appear: (id) => appear(TALK, dialContext(id)),
  disappear: (ctx) => action.onWillDisappear(eventOf(ctx, TALK)),
  rotate: (ctx) => action.onDialRotate(turnOf(ctx, TALK, 1)),
  down: (ctx) => action.onDialDown(eventOf(ctx, TALK)),
  up: (ctx) => action.onDialUp(eventOf(ctx, TALK)),
  noTouchTap: "Audio Controls has no touch gesture: its dial surface declares no touchTap",
  contexts: () => action["dialSurface"]["contextsState"],
  sent: (ctx) => ({
    tapBinding: deck.tap,
    holdBinding: deck.hold,
    setDialCanvas: ctx.setDialCanvas,
    setFeedback: ctx.setFeedback,
    setImage: ctx.setImage,
    setTriggerDescription: ctx.setTriggerDescription,
    setSettings: ctx.setSettings,
  }),
});
