import { tickSimVolumeStep } from "@iracedeck/audio-feedback";
import { _resetAudio } from "@iracedeck/audio-service";
import { BINDING_WARNING_GLYPH } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { getGlobalSettings } from "@iracedeck/settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { eventOf, keyContext, lastImage, textsOf } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { initializeSilentAudio } from "../../shared/silent-audio.test-support.js";
import { AudioControls } from "./audio-controls.js";
import { migrateSpotterMuteToSkipCall } from "./migrate-spotter-mute-to-skip-call.js";

vi.mock("@iracedeck/audio-feedback", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/audio-feedback")>()),
  tickSimVolumeStep: vi.fn(),
  playVolumeTick: vi.fn(),
}));

// What every key and dial draws and sends is in `moved-actions.replay.test.ts`, the dial's own in `audio-dial-surface.test.ts`.

const VERSION = "3.14.0";
const UP = { category: "master", action: "volume-up" };
const VOICE_UP = { category: "voice-chat", action: "volume-up" };
const RADAR_UP = { category: "radar", action: "volume-up" };

let deck: NeutralDeck;
let action: AudioControls;

beforeEach(async () => {
  vi.mocked(tickSimVolumeStep).mockClear();
  deck = await NeutralDeck.start({ version: VERSION });
  initializeSilentAudio();
  action = new AudioControls(silentLogger);
});

afterEach(() => {
  deck.stop();
  _resetAudio();
  vi.useRealTimers();
});

const press = (settings: Record<string, unknown>) => action.onKeyDown(eventOf(keyContext(), settings));

async function imageOf(settings: Record<string, unknown>): Promise<string> {
  const key = keyContext();

  // Stamped already, so that it is no new key.
  await action.onWillAppear(eventOf(key, { addedWithVersion: VERSION, ...settings }));

  return lastImage(key);
}

const textsFor = async (settings: Record<string, unknown>) => textsOf(await imageOf(settings));

describe("a volume step", () => {
  it.each([
    [UP, "up"],
    [{ ...VOICE_UP, action: "volume-down" }, "down"],
  ])("%j ticks once, %s, when it went out (#1455)", async (settings, way) => {
    await press(settings);

    expect(vi.mocked(tickSimVolumeStep).mock.calls).toEqual([[way]]);
  });

  it("is silent when it did not, and when it is no step", async () => {
    await press({ category: "voice-chat", action: "mute" });
    deck.tap.mockResolvedValue(false);
    await press(UP);

    expect(deck.tap).toHaveBeenCalledTimes(2);
    expect(tickSimVolumeStep).not.toHaveBeenCalled();
  });

  it("of iRaceDeck's own sounds sends nothing, and leaves the tick to the level (#590)", async () => {
    deck.set({ radarVolume: 40, raceEngineerVolume: 60 });

    await press(RADAR_UP);
    await press({ category: "race-engineer", action: "volume-down" });

    expect(getGlobalSettings()).toMatchObject({ radarVolume: 45, raceEngineerVolume: 55 });
    expect(deck.tap).not.toHaveBeenCalled();
    expect(tickSimVolumeStep).not.toHaveBeenCalled();
  });
});

describe("a stored pair the settings page never writes (#1196)", () => {
  const PAIRS = ["master", "race-engineer", "radar"].flatMap((category) =>
    ["mute", "mute-driver"].map((act) => ({ category, action: act })),
  );

  it.each(PAIRS)("$category + $action does nothing, and makes no sound", async (settings) => {
    deck.set({ radarVolume: 40, raceEngineerVolume: 40 });
    await press(settings);

    expect(deck.tap).not.toHaveBeenCalled();
    expect(getGlobalSettings()).toMatchObject({ radarVolume: 40, raceEngineerVolume: 40 });
    expect(action.keyPressShape(eventOf(keyContext(), settings))).toEqual({ kind: "none" });
  });

  it("says what is stored, with the warning whatever is bound", async () => {
    deck.bind("audioVoiceChatMute", "audioMasterVolumeUp");

    expect(await textsFor({ category: "radar", action: "mute" })).toEqual(["MUTE", "RADAR"]);
    expect(await textsFor({ category: "master", action: "mute-driver" })).toEqual(["MUTE DRIVER", "MASTER"]);

    expect(await imageOf({ category: "master", action: "mute" })).toContain(BINDING_WARNING_GLYPH);
    expect(await imageOf({ category: "voice-chat", action: "mute" })).not.toContain(BINDING_WARNING_GLYPH);
  });
});

describe("Push to Talk", () => {
  it("lasts for as long as the key is down, and makes no sound the microphone would send along", async () => {
    const settings = { category: "push-to-talk" };

    await press(settings);

    expect(deck.hold.mock.calls).toEqual([["key", "audioControlsPushToTalk"]]);
    expect(deck.tap).not.toHaveBeenCalled();
    expect(action.keyPressShape(eventOf(keyContext(), settings))).toEqual({ kind: "none" });
  });
});

describe("the press sounds (#269)", () => {
  it.each([
    [{ ...UP, keyStyle: "legacy" }, "none"],
    [{ ...RADAR_UP, keyStyle: "split" }, "none"],
    [{ category: "voice-chat", action: "mute" }, "tap"],
    [{ category: "voice-chat", action: "mute-driver" }, "tap"],
  ])("%j: %s", (settings, kind) => {
    expect(action.keyPressShape(eventOf(keyContext(), settings))).toEqual({ kind });
  });
});

describe("holding a key (#1453)", () => {
  /** How often the volume steps while the key is held for two seconds. */
  async function stepsInTwoSeconds(
    settings: Record<string, unknown>,
    meanwhile?: (key: ReturnType<typeof keyContext>) => Promise<void>,
  ): Promise<number> {
    vi.useFakeTimers();
    const key = keyContext();

    await action.onWillAppear(eventOf(key, settings));
    await action.onKeyDown(eventOf(key, settings));
    await meanwhile?.(key);
    await vi.advanceTimersByTimeAsync(2_000);
    await action.onKeyUp(eventOf(key, settings));

    const taps = deck.tap.mock.calls.length;

    await vi.advanceTimersByTimeAsync(2_000);
    expect(deck.tap, "the release ends it").toHaveBeenCalledTimes(taps);

    return taps;
  }

  it("repeats a step, with a tick for each, in every style but Legacy", async () => {
    expect(await stepsInTwoSeconds({ ...VOICE_UP, keyStyle: "edge-chevrons" })).toBeGreaterThan(2);
    expect(vi.mocked(tickSimVolumeStep).mock.calls).toHaveLength(deck.tap.mock.calls.length);
  });

  it.each([
    ["a Legacy key", { ...UP, keyStyle: "legacy" }],
    ["a mute", { category: "voice-chat", action: "mute", keyStyle: "split" }],
  ])("does what %s is for once", async (_name, settings) => {
    expect(await stepsInTwoSeconds(settings)).toBe(1);
  });

  it("stops when the key's settings change, and when it goes away", async () => {
    const settings = { ...UP, keyStyle: "split" };

    expect(await stepsInTwoSeconds(settings, (key) => action.onDidReceiveSettings(eventOf(key, settings)))).toBe(1);

    deck.tap.mockClear();
    expect(await stepsInTwoSeconds(settings, (key) => action.onWillDisappear(eventOf(key, settings)))).toBe(1);
  });

  it("takes iRaceDeck's own level to its end", async () => {
    deck.set({ radarVolume: 90 });

    await stepsInTwoSeconds({ ...RADAR_UP, keyStyle: "split" });

    expect(getGlobalSettings().radarVolume).toBe(100);
  });
});

describe("a volume key's style (#1453)", () => {
  it("shows the level of iRaceDeck's own sounds, as it changes, and OFF while they are off", async () => {
    const key = keyContext();

    deck.set({ radarVolume: 40, pitCrewRadarEnabled: true });
    await action.onWillAppear(eventOf(key, { ...RADAR_UP, keyStyle: "split", addedWithVersion: VERSION }));
    expect(textsOf(lastImage(key))).toContain("40");

    await press(RADAR_UP);
    expect(textsOf(lastImage(key))).toContain("45");

    deck.set({ pitCrewRadarEnabled: false });
    expect(textsOf(lastImage(key))).toContain("OFF");
  });

  it("has no level of the sim's own to show, and names the volume instead", async () => {
    expect(await textsFor({ ...UP, keyStyle: "split" })).toEqual(["+", "MASTER"]);
    expect(await textsFor({ ...VOICE_UP, action: "volume-down", keyStyle: "split" })).toEqual(["−", "VOICE"]);
  });

  it("changes nothing on a key that is no volume key", async () => {
    const mute = { category: "voice-chat", action: "mute" };

    expect(await imageOf({ ...mute, keyStyle: "split" })).toBe(await imageOf(mute));
  });
});

describe.each([
  ["at once", false],
  ["when released", true],
] as const)("what is stored, over a host whose sends settle %s (#1794)", (_case, holdSends) => {
  const OLD_DIAL = { category: "spotter", pressAction: "mute-unmute" };
  const NEW_DIAL = { category: "spotter", pressAction: "skip-call" };

  async function storedAfter(
    surface: "key" | "dial",
    ...steps: ((host: OrderedActionHost) => void)[]
  ): Promise<OrderedActionHost> {
    const host = new OrderedActionHost(action, { surface, holdSends });

    for (const step of steps) step(host);

    await host.drain();
    host.expectNoHandlerErrors();

    return host;
  }

  it("a new key starts with the Split style, in the write of its version stamp (#1928)", async () => {
    const host = await storedAfter("key", (its) => its.appear({}));

    expect(host.sent).toEqual([{ keyStyle: "split", addedWithVersion: VERSION }]);
  });

  it("one that was set up meanwhile keeps both", async () => {
    const host = await storedAfter(
      "key",
      (its) => its.appear({}),
      (its) => its.piWrite(UP),
    );

    expect(host.stored).toEqual({ ...UP, keyStyle: "split", addedWithVersion: VERSION });
  });

  it.each([
    ["an old key", "key", UP],
    ["a new dial", "dial", {}],
  ] as const)("%s gets no style", async (_name, surface, delivered) => {
    const host = await storedAfter(surface, (its) => its.appear({ ...delivered }));

    expect(host.stored).toEqual({ ...delivered, addedWithVersion: VERSION });
  });

  it.each(["key", "dial"] as const)(
    "a %s with the old mute of the spotter gets Skip Spotter Call (#1015)",
    async (on) => {
      const host = await storedAfter(on, (its) => its.appear({ ...UP, dial: OLD_DIAL }));

      expect(host.stored).toEqual({ ...UP, dial: NEW_DIAL, addedWithVersion: VERSION });
    },
  );

  it("a change made meanwhile is kept, and migrated too", async () => {
    const host = await storedAfter(
      "dial",
      (its) => its.appear({ ...VOICE_UP, dial: OLD_DIAL }),
      (its) => its.piWrite({ ...UP, dial: OLD_DIAL }),
    );

    expect(host.stored).toEqual({ ...UP, dial: NEW_DIAL, addedWithVersion: VERSION });
  });

  it("leaves the old pair alone that the settings page writes while its Mode changes (#1243)", async () => {
    const host = await storedAfter("dial", (its) => its.appear({ dial: { category: "voice-chat" } }));

    host.piWrite({ dial: OLD_DIAL });
    await host.drain();

    expect(host.stored).toEqual({ dial: OLD_DIAL, addedWithVersion: VERSION });
  });
});

it("the migration's answer does not depend on what the plugin itself stores (#1929)", () => {
  const own = { keyStyle: "split", addedWithVersion: VERSION };

  for (const pressAction of ["mute-unmute", "skip-call"]) {
    const delivered = { dial: { category: "spotter", pressAction } };
    const { changed, migrated } = migrateSpotterMuteToSkipCall({ ...delivered, ...own });

    expect(changed).toBe(migrateSpotterMuteToSkipCall(delivered).changed);
    expect(migrated).toMatchObject(own);
  }
});
