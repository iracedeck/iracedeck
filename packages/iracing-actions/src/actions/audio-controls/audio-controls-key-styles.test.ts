/**
 * Paired +/− key styles on the Audio Controls volume keys (#1453): the
 * fresh-key seed, the render path through the shared volume module, the level
 * following a global-settings change, and hold-to-repeat. Runs the real
 * renderer (deck-core's icon helpers and the real icons) with real zod
 * settings, so the drawn SVG is what a deck shows.
 */
import { dataUriToSvg } from "@iracedeck/deck-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextSettingsActionBase } from "../../shared/context-settings-action.test-support.js";
import { passThroughDialFunnel } from "../../shared/dial-funnel.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { parseAudioControlsSettings } from "./audio-controls-settings.js";
import {
  AudioControls,
  describeAudioVolumeKey,
  generateAudioControlsSvg,
  renderAudioControlsIcon,
} from "./audio-controls.js";
import { migrateSpotterMuteToSkipCall } from "./migrate-spotter-mute-to-skip-call.js";

const { mockTapBinding, mockIsBindingMissing, levels, enabled, mockStepBy } = vi.hoisted(() => {
  const levels = { "race-engineer": 50, radar: 50 };
  const enabled = { "race-engineer": true, radar: true };

  return {
    mockTapBinding: vi.fn(async (_key: string) => true),
    mockIsBindingMissing: vi.fn((_keys?: string | readonly string[] | null) => false),
    levels,
    enabled,
    // Mirrors audio-volume's clamped 5 % step: a step at a limit leaves the level as it was.
    mockStepBy: (bus: "race-engineer" | "radar") =>
      vi.fn((steps: number) => {
        levels[bus] = Math.max(0, Math.min(100, levels[bus] + steps * 5));

        return levels[bus];
      }),
  };
});

const { stepRaceEngineerVolumeBy, stepRadarVolumeBy } = vi.hoisted(() => ({
  stepRaceEngineerVolumeBy: vi.fn(),
  stepRadarVolumeBy: vi.fn(),
}));

vi.mock("../../audio/audio-volume.js", () => ({
  stepRaceEngineerVolumeBy,
  stepRadarVolumeBy,
  readRaceEngineerVolume: () => levels["race-engineer"],
  readRadarVolume: () => levels.radar,
  isRaceEngineerEnabled: () => enabled["race-engineer"],
  isRadarEnabled: () => enabled.radar,
}));

vi.mock("../../audio/feature-gates.js", () => ({
  toggleRaceEngineerFeature: vi.fn(),
  toggleRadarFeature: vi.fn(),
}));

// The tick (#1455) is counted, not played: every hold-repeat step goes
// through performVolumeStep, so each sent iRacing step ticks; an iRaceDeck
// step ticks inside the (mocked) step helper, never here.
const { mockTick } = vi.hoisted(() => ({ mockTick: vi.fn() }));

vi.mock("../../audio/volume-tick.js", () => ({ tickIRacingVolumeStep: mockTick }));

const STAMP = "9.9.9";

vi.mock("@iracedeck/deck-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/deck-core")>();
  const { z } = await import("zod");

  return {
    ...actual,
    // REAL zod semantics for the action's own fields; the CommonSettings base fields are absent.
    CommonSettings: { extend: (shape: never) => z.object(shape).passthrough() },
    // The settings half is the shared fake base, on the REAL ContextSettings
    // (#1761, #1794): the seed and the migration under test merge onto the
    // newest record, and the base's addedWithVersion stamp is written as
    // BaseAction writes it.
    ConnectionStateAwareAction: class MockConnectionStateAwareAction
      extends (await import("../../shared/context-settings-action.test-support.js")).ContextSettingsActionBase
    {
      setDialImage = passThroughDialFunnel().setDialImage;
      setDialNameCard = passThroughDialFunnel().setDialNameCard;
      logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      setKeyImage = vi.fn().mockResolvedValue(undefined);
      setRegenerateCallback = vi.fn();
      updateKeyImage = vi.fn().mockResolvedValue(true);
      tapBinding = mockTapBinding;
      holdBinding = vi.fn().mockResolvedValue(undefined);
      releaseBinding = vi.fn().mockResolvedValue(undefined);
      isBindingMissing = mockIsBindingMissing;
    },
    getDualPressThresholdMs: () => 500,
    getGlobalTitleSettings: () => ({}),
    getGlobalBorderSettings: () => ({}),
    getGlobalGraphicSettings: () => ({}),
  };
});

vi.mock("@iracedeck/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/settings")>()),
  getGlobalColors: () => ({}),
  onGlobalSettingsChange: vi.fn(() => () => {}),
}));

function keyAction(id = "key-1") {
  return {
    id,
    isDial: () => false,
    isKey: () => true,
    dialCanvas: () => null,
    setTitle: vi.fn().mockResolvedValue(undefined),
    setImage: vi.fn().mockResolvedValue(undefined),
    setSettings: vi.fn().mockResolvedValue(undefined),
  };
}

function dialAction(id = "dial-1") {
  return {
    ...keyAction(id),
    isDial: () => true,
    isKey: () => false,
    setDialCanvas: vi.fn().mockResolvedValue(undefined),
    setFeedback: vi.fn().mockResolvedValue(undefined),
    setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
    setTriggerDescription: vi.fn().mockResolvedValue(undefined),
  };
}

function event(action: ReturnType<typeof keyAction>, settings: Record<string, unknown>) {
  return { action, payload: { settings } } as never;
}

const settings = (raw: Record<string, unknown>) => parseAudioControlsSettings(raw);
const svgOf = (uri: string) => dataUriToSvg(uri);

const VOLUME_PAIRS = [
  ["master", "volume-up", "MASTER", "+"],
  ["master", "volume-down", "MASTER", "−"],
  ["voice-chat", "volume-up", "VOICE", "+"],
  ["voice-chat", "volume-down", "VOICE", "−"],
  ["race-engineer", "volume-up", "ENGINEER", "+"],
  ["race-engineer", "volume-down", "ENGINEER", "−"],
  ["radar", "volume-up", "RADAR", "+"],
  ["radar", "volume-down", "RADAR", "−"],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  levels["race-engineer"] = 50;
  levels.radar = 50;
  enabled["race-engineer"] = true;
  enabled.radar = true;
  stepRaceEngineerVolumeBy.mockImplementation(mockStepBy("race-engineer"));
  stepRadarVolumeBy.mockImplementation(mockStepBy("radar"));
  mockTapBinding.mockImplementation(async () => true);
  mockIsBindingMissing.mockImplementation(() => false);
});

describe("settings", () => {
  it("defaults a keypad key to Legacy and Auto, and degrades unknown values", () => {
    expect(settings({})).toMatchObject({ keyStyle: "legacy", pairPosition: "auto" });
    expect(settings({ keyStyle: "from-the-future", pairPosition: "diagonal", category: "master" })).toMatchObject({
      keyStyle: "legacy",
      pairPosition: "auto",
      category: "master",
    });
  });
});

describe("fresh-key seed", () => {
  beforeEach(() => {
    ContextSettingsActionBase.stampVersion = STAMP;
  });

  afterEach(() => {
    ContextSettingsActionBase.stampVersion = undefined;
  });

  it("seeds a fresh keypad key with Split in the base's addedWithVersion stamp's own write (#1928)", async () => {
    const action = new AudioControls();
    const key = keyAction();
    await action.onWillAppear(event(key, {}));

    expect(key.setSettings.mock.calls).toEqual([[{ addedWithVersion: STAMP, keyStyle: "split" }]]);
  });

  it("writes no keyStyle for a fresh key appearing without a stamp", async () => {
    // Production always stamps; the seed rides the stamp's write, so a key the base does not stamp gets none.
    ContextSettingsActionBase.stampVersion = undefined;
    const action = new AudioControls();
    const key = keyAction();
    await action.onWillAppear(event(key, {}));

    expect(key.setSettings).not.toHaveBeenCalled();
  });

  it("does not seed a configured key", async () => {
    const action = new AudioControls();
    const key = keyAction();
    await action.onWillAppear(event(key, { category: "master", action: "volume-up" }));

    expect(key.setSettings.mock.calls).toEqual([
      [{ category: "master", action: "volume-up", addedWithVersion: STAMP }],
    ]);
  });

  it("does not seed a dial", async () => {
    const action = new AudioControls();
    const dial = dialAction();
    await action.onWillAppear(event(dial, {}));

    expect(dial.setSettings.mock.calls).toEqual([[{ addedWithVersion: STAMP }]]);
  });

  it("still runs the #1015 migration, after the stamp and onto it", async () => {
    const action = new AudioControls();
    const dial = dialAction();
    await action.onWillAppear(event(dial, { dial: { category: "spotter", pressAction: "mute-unmute" } }));

    expect(dial.setSettings.mock.calls).toEqual([
      [{ dial: { category: "spotter", pressAction: "mute-unmute" }, addedWithVersion: STAMP }],
      [{ dial: { category: "spotter", pressAction: "skip-call" }, addedWithVersion: STAMP }],
    ]);
  });
});

describe("describeAudioVolumeKey", () => {
  it("describes the eight volume keys and nothing else", () => {
    for (const [category, act, label] of VOLUME_PAIRS) {
      expect(describeAudioVolumeKey({ category, action: act })).toMatchObject({ label });
    }

    expect(describeAudioVolumeKey({ category: "push-to-talk", action: "volume-up" })).toBeNull();
    expect(describeAudioVolumeKey({ category: "voice-chat", action: "mute" })).toBeNull();
    expect(describeAudioVolumeKey({ category: "voice-chat", action: "mute-driver" })).toBeNull();
    expect(describeAudioVolumeKey({ category: "radar", action: "mute" })).toBeNull();
  });

  it("gives a level reader to iRaceDeck's own volumes only", () => {
    expect(describeAudioVolumeKey({ category: "master", action: "volume-up" })?.readLevel).toBeUndefined();
    expect(describeAudioVolumeKey({ category: "voice-chat", action: "volume-up" })?.readLevel).toBeUndefined();
    expect(describeAudioVolumeKey({ category: "radar", action: "volume-up" })?.readLevel?.()).toEqual({
      level: 50,
      enabled: true,
    });
  });
});

describe("renderAudioControlsIcon", () => {
  it.each(VOLUME_PAIRS)("draws %s %s through the shared volume module", (category, act, label, glyph) => {
    const svg = svgOf(renderAudioControlsIcon(settings({ category, action: act, keyStyle: "split" })));
    expect(svg).toContain(`>${label}<`);
    expect(svg).toContain(`>${glyph}</text>`);
    expect(svg).not.toContain("VOL UP");
    expect(svg).not.toContain("VOL DOWN");
  });

  it("draws a Legacy volume key with its existing icon", () => {
    const s = settings({ category: "master", action: "volume-up", keyStyle: "legacy" });
    expect(renderAudioControlsIcon(s)).toBe(generateAudioControlsSvg(s));
  });

  it("draws every other pair with its existing icon, whatever its stored style", () => {
    for (const raw of [
      { category: "push-to-talk" },
      { category: "voice-chat", action: "mute" },
      { category: "voice-chat", action: "mute-driver" },
    ]) {
      const s = settings({ ...raw, keyStyle: "split" });
      expect(renderAudioControlsIcon(s)).toBe(generateAudioControlsSvg(s));
    }
  });

  it("keeps the #1196 warning icon on an unavailable pair", () => {
    const s = settings({ category: "radar", action: "mute", keyStyle: "split" });
    expect(renderAudioControlsIcon(s)).toBe(generateAudioControlsSvg(s));
    expect(svgOf(renderAudioControlsIcon(s))).toBe(svgOf(generateAudioControlsSvg(s, true)));
  });

  it("draws Split on Master as Big +/− with its label (no value)", () => {
    const svg = svgOf(
      renderAudioControlsIcon(settings({ category: "master", action: "volume-up", keyStyle: "split" })),
    );
    const bigGlyph = svgOf(
      renderAudioControlsIcon(settings({ category: "master", action: "volume-up", keyStyle: "big-glyph" })),
    );
    expect(svg).toBe(bigGlyph);
    expect(svg).toContain(">MASTER<");
  });

  it("shows the Race Engineer level, and OFF while the Race Engineer is off", () => {
    const s = settings({ category: "race-engineer", action: "volume-up", keyStyle: "split" });
    levels["race-engineer"] = 55;
    expect(svgOf(renderAudioControlsIcon(s))).toContain(">55</text>");

    enabled["race-engineer"] = false;
    expect(svgOf(renderAudioControlsIcon(s))).toContain(">OFF</text>");
  });
});

describe("the key on the deck", () => {
  it("re-renders a Race Engineer key's level on a global-settings change (the base runs the regenerate callback)", async () => {
    const action = new AudioControls();
    const key = keyAction();
    await action.onWillAppear(event(key, { category: "race-engineer", action: "volume-down", keyStyle: "split" }));

    const regenerate = vi.mocked(action["setRegenerateCallback"]).mock.calls[0][1] as () => string;
    expect(svgOf(regenerate())).toContain(">50</text>");

    levels["race-engineer"] = 65;
    expect(svgOf(regenerate())).toContain(">65</text>");

    enabled["race-engineer"] = false;
    expect(svgOf(regenerate())).toContain(">OFF</text>");
  });

  it("shows the #612 missing-binding overlay on a Master key in a paired style", async () => {
    mockIsBindingMissing.mockImplementation((keys) => keys === "audioMasterVolumeUp");
    const action = new AudioControls();
    const key = keyAction();
    const raw = { category: "master", action: "volume-up", keyStyle: "joined-pill" };
    await action.onWillAppear(event(key, raw));

    const shown = vi.mocked(action["setKeyImage"]).mock.calls[0][1];
    expect(shown).toBe(renderAudioControlsIcon(settings(raw), true));
    expect(shown).not.toBe(renderAudioControlsIcon(settings(raw), false));
  });
});

describe("hold to repeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function press(action: AudioControls, raw: Record<string, unknown>, holdForMs: number) {
    const key = keyAction();
    await action.onKeyDown(event(key, raw));
    await vi.advanceTimersByTimeAsync(holdForMs);
    await action.onKeyUp(event(key, raw));
    await vi.advanceTimersByTimeAsync(2000);
  }

  it("a quick tap on a Master key steps once", async () => {
    await press(new AudioControls(), { category: "master", action: "volume-up", keyStyle: "split" }, 100);
    expect(mockTapBinding).toHaveBeenCalledTimes(1);
  });

  it("a held Master key taps its binding again every step until released", async () => {
    // threshold 500 ms, then a step every 150 ms: repeats at 650, 800, 950.
    await press(new AudioControls(), { category: "master", action: "volume-down", keyStyle: "split" }, 1000);
    expect(mockTapBinding).toHaveBeenCalledTimes(4);
    expect(new Set(mockTapBinding.mock.calls.map((c) => c[0]))).toEqual(new Set(["audioMasterVolumeDown"]));
  });

  it("a held Voice Chat key ticks the press and every repeat step (#1455)", async () => {
    await press(new AudioControls(), { category: "voice-chat", action: "volume-up", keyStyle: "split" }, 1000);
    expect(mockTapBinding).toHaveBeenCalledTimes(4);
    expect(mockTick.mock.calls).toEqual([["up"], ["up"], ["up"], ["up"]]);
  });

  it("a held Master key whose tap is not sent neither repeats nor ticks (#1455)", async () => {
    mockTapBinding.mockImplementation(async () => false);
    await press(new AudioControls(), { category: "master", action: "volume-up", keyStyle: "split" }, 1000);
    expect(mockTick).not.toHaveBeenCalled();
  });

  it("a held Radar key leaves its ticks to the step helper (#1455)", async () => {
    await press(new AudioControls(), { category: "radar", action: "volume-down", keyStyle: "split" }, 1000);
    expect(stepRadarVolumeBy).toHaveBeenCalledTimes(4);
    expect(mockTick).not.toHaveBeenCalled();
  });

  it("a held Legacy key steps once", async () => {
    await press(new AudioControls(), { category: "master", action: "volume-up", keyStyle: "legacy" }, 1000);
    expect(mockTapBinding).toHaveBeenCalledTimes(1);
  });

  it("a held Radar key steps the level 5 % at a time", async () => {
    await press(new AudioControls(), { category: "radar", action: "volume-up", keyStyle: "edge-chevrons" }, 1000);
    expect(stepRadarVolumeBy).toHaveBeenCalledTimes(4);
    expect(stepRadarVolumeBy.mock.calls.every((c) => c[0] === 1)).toBe(true);
    expect(levels.radar).toBe(70);
  });

  it("stops repeating once the level reaches its limit", async () => {
    levels.radar = 90;
    await press(new AudioControls(), { category: "radar", action: "volume-up", keyStyle: "split" }, 3000);
    // 90 → 95 (press), → 100 (repeat), then a step that leaves it at 100 ends the repeat.
    expect(stepRadarVolumeBy).toHaveBeenCalledTimes(3);
    expect(levels.radar).toBe(100);
  });

  it("stops repeating when a settings change arrives mid-hold", async () => {
    const action = new AudioControls();
    const key = keyAction();
    const raw = { category: "master", action: "volume-up", keyStyle: "split" };
    await action.onKeyDown(event(key, raw));
    await vi.advanceTimersByTimeAsync(700);
    await action.onDidReceiveSettings(event(key, raw));
    const calls = mockTapBinding.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(mockTapBinding).toHaveBeenCalledTimes(calls);
  });
});

// #1794 WI 2: a fresh keypad key's keyStyle rides the stamp's write
// (`firstAppearanceUpdate`, #1928), the #1015 migration is written after
// `super.onWillAppear` onto the newest record (`migrationUpdate` +
// `updateSettings`), and both surfaces read the record after the writes. Each
// race runs over a host whose sends settle at once and one whose sends settle
// only when released: a synthetic delayed settlement, which keeps the handler
// parked in its awaited write while newer events queue behind it, so a PI
// change can arrive before the plugin's write is reflected.
describe("settings writes onto the newest record (#1928)", () => {
  const LEGACY_DIAL = { category: "spotter", pressAction: "mute-unmute" };
  const MIGRATED_DIAL = { category: "spotter", pressAction: "skip-call" };
  const MASTER_UP = { category: "master", action: "volume-up" };

  afterEach(() => {
    ContextSettingsActionBase.stampVersion = undefined;
  });

  /** The image the key last drew: a Master volume key draws its key style, so the image tells the styles apart. */
  function lastDrawn(action: AudioControls): string {
    return vi.mocked(action["setKeyImage"]).mock.lastCall?.[1] as string;
  }

  const drawnAs = (raw: Record<string, unknown>) => renderAudioControlsIcon(settings(raw));

  /** The dial surface, its lifecycle members spied (they draw through the host, which the mock base lacks). */
  function spyDialSurface(action: AudioControls) {
    const surface = action["dialSurface"];

    return {
      willAppear: vi.spyOn(surface, "willAppear").mockResolvedValue(undefined),
      didReceiveSettings: vi.spyOn(surface, "didReceiveSettings").mockResolvedValue(undefined),
    };
  }

  it("draws a Master volume key's styles apart, so the image assertions below can tell them apart", () => {
    expect(drawnAs({ ...MASTER_UP, keyStyle: "split" })).not.toBe(drawnAs(MASTER_UP));
    expect(drawnAs({ ...MASTER_UP, keyStyle: "edge-chevrons" })).not.toBe(drawnAs(MASTER_UP));
  });

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    describe("keypad keyStyle seed", () => {
      it("a fresh key with a PI change during the appear ends with the change plus split", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new AudioControls();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite(MASTER_UP);
        await host.drain();

        expect(host.stored).toEqual({ ...MASTER_UP, keyStyle: "split", addedWithVersion: STAMP });
        expect(action["getContextSettings"](host.context.id)).toEqual(host.stored);
        // Drawn from the record: the PI's payload carried no keyStyle.
        expect(lastDrawn(action)).toBe(drawnAs({ ...MASTER_UP, keyStyle: "split" }));
        host.expectNoHandlerErrors();
      });

      it("a PI whole-form write without the seed, after the seed was written, gets it back", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new AudioControls();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        await host.drain();

        expect(host.sent).toEqual([{ keyStyle: "split", addedWithVersion: STAMP }]);

        // The PI's view predates the seed.
        host.piWrite(MASTER_UP);
        await host.drain();

        expect(host.sent).toEqual([
          { keyStyle: "split", addedWithVersion: STAMP },
          { ...MASTER_UP, keyStyle: "split", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ ...MASTER_UP, keyStyle: "split", addedWithVersion: STAMP });
        expect(lastDrawn(action)).toBe(drawnAs({ ...MASTER_UP, keyStyle: "split" }));
        host.expectNoHandlerErrors();
      });

      it("never seeds a key delivered with settings but no keyStyle, across appearances and settings events", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new AudioControls();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ category: "radar", action: "volume-down" });
        await host.drain();
        host.piWrite(MASTER_UP);
        await host.drain();
        host.disappear();
        host.appear(MASTER_UP);
        host.piWrite({ ...MASTER_UP, pairPosition: "top" });
        await host.drain();

        // Every write only stamps what the host delivered or the PI wrote: none adds a keyStyle.
        expect(host.sent).toEqual([
          { category: "radar", action: "volume-down", addedWithVersion: STAMP },
          { ...MASTER_UP, addedWithVersion: STAMP },
          // The second appearance waits behind the disappear; its stamp lands on the PI change that arrived meanwhile.
          { ...MASTER_UP, pairPosition: "top", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ ...MASTER_UP, pairPosition: "top", addedWithVersion: STAMP });
        expect(lastDrawn(action)).toBe(drawnAs({ ...MASTER_UP, pairPosition: "top" }));
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("never overwrites a stored keyStyle", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new AudioControls();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ ...MASTER_UP, keyStyle: "legacy" });
        host.piWrite({ ...MASTER_UP, keyStyle: "edge-chevrons" });
        await host.drain();

        expect(host.sent).toEqual([
          { ...MASTER_UP, keyStyle: "legacy", addedWithVersion: STAMP },
          { ...MASTER_UP, keyStyle: "edge-chevrons", addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ ...MASTER_UP, keyStyle: "edge-chevrons", addedWithVersion: STAMP });
        expect(lastDrawn(action)).toBe(drawnAs({ ...MASTER_UP, keyStyle: "edge-chevrons" }));
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("keeps a style the user picked in a PI change during a fresh key's appear", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new AudioControls();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite({ keyStyle: "legacy" });
        await host.drain();
        // A later whole-form write keeps the user's pick too.
        host.piWrite({ keyStyle: "legacy", ...MASTER_UP });
        await host.drain();

        expect(host.sent).toEqual([
          // The appear runs before the PI change arrives, so the fresh key is seeded first; the user's pick replaces it.
          { addedWithVersion: STAMP, keyStyle: "split" },
          { keyStyle: "legacy", addedWithVersion: STAMP },
          { keyStyle: "legacy", ...MASTER_UP, addedWithVersion: STAMP },
        ]);
        expect(host.stored).toEqual({ keyStyle: "legacy", ...MASTER_UP, addedWithVersion: STAMP });
        expect(lastDrawn(action)).toBe(drawnAs({ ...MASTER_UP, keyStyle: "legacy" }));
        // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
        expect(action["logger"].warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("keeps both the stamp and the seed through one appearance", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new AudioControls();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        await host.drain();

        expect(host.sent).toEqual([{ addedWithVersion: STAMP, keyStyle: "split" }]);
        expect(host.stored).toEqual({ addedWithVersion: STAMP, keyStyle: "split" });
        host.expectNoHandlerErrors();
      });

      it("keeps the stamp, the seed and a PI change made during the appear", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new AudioControls();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite(MASTER_UP);
        await host.drain();

        expect(host.stored).toEqual({ ...MASTER_UP, keyStyle: "split", addedWithVersion: STAMP });
        expect(lastDrawn(action)).toBe(drawnAs({ ...MASTER_UP, keyStyle: "split" }));
        host.expectNoHandlerErrors();
      });

      it("never seeds a fresh dial", async () => {
        const action = new AudioControls();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({});
        await host.drain();

        expect(host.sent).toEqual([]);
        expect(surface.willAppear).toHaveBeenCalledExactlyOnceWith(host.context, settings({}));
        host.expectNoHandlerErrors();
      });
    });

    describe("#1015 spotter Mute / Unmute migration", () => {
      it("writes no migration for a fresh dial, nor for the transient pair a later settings event carries", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new AudioControls();
        spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({});
        await host.drain();

        expect(host.sent).toEqual([{ addedWithVersion: STAMP }]);

        // A Mode switch in the PI saves `dial.category` first: the legacy pair
        // arrives for a moment, from a view older than the stamp.
        host.piWrite({ dial: LEGACY_DIAL });
        await host.drain();

        // The held stamp comes back; the pair is left for the PI to move on.
        expect(host.sent).toEqual([{ addedWithVersion: STAMP }, { dial: LEGACY_DIAL, addedWithVersion: STAMP }]);
        expect(host.stored).toEqual({ dial: LEGACY_DIAL, addedWithVersion: STAMP });
        host.expectNoHandlerErrors();
      });

      it("keeps both the stamp and the migration through one appearance (#1243)", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new AudioControls();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ category: "voice-chat", dial: LEGACY_DIAL });
        await host.drain();

        expect(host.stored).toEqual({ category: "voice-chat", dial: MIGRATED_DIAL, addedWithVersion: STAMP });
        // The surface is handed the record: the payload carried no stamp.
        expect(surface.willAppear).toHaveBeenCalledExactlyOnceWith(
          host.context,
          expect.objectContaining({ addedWithVersion: STAMP, dial: MIGRATED_DIAL }),
        );
        host.expectNoHandlerErrors();
      });

      it("re-applies the migration onto a PI change made during the appear, keeping the change", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new AudioControls();
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        // The PI writes its whole form from its own view: the legacy pair, no stamp.
        host.appear({ category: "voice-chat", dial: LEGACY_DIAL });
        const sentBeforeChange = host.sent.length;
        host.piWrite({ category: "master", dial: LEGACY_DIAL });
        await host.drain();

        const expected = { category: "master", dial: MIGRATED_DIAL, addedWithVersion: STAMP };

        expect(host.stored).toEqual(expected);
        expect(action["getContextSettings"](host.context.id)).toEqual(expected);
        // No write after the change carries the appear's older object back.
        expect(host.sent.slice(sentBeforeChange).filter((written) => written.category !== "master")).toEqual([]);
        expect(host.sent.at(-1)).toEqual(expected);
        expect(surface.didReceiveSettings).toHaveBeenLastCalledWith(
          host.context,
          expect.objectContaining({ category: "master", addedWithVersion: STAMP, dial: MIGRATED_DIAL }),
        );
        host.expectNoHandlerErrors();
      });

      it("a parked appear migration re-run on a PI object whose pair changed writes nothing", async () => {
        const action = new AudioControls();
        spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });
        const moved = { dial: { category: "voice-chat", pressAction: "mute-unmute" } };

        host.appear({ dial: LEGACY_DIAL });
        host.piWrite(moved);
        await host.drain();

        expect(host.sent).toEqual([]);
        expect(host.stored).toEqual(moved);
        host.expectNoHandlerErrors();
      });

      it("never migrates the legacy pair a settings event carries on an appeared dial", async () => {
        const action = new AudioControls();
        spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ dial: { category: "voice-chat", pressAction: "mute-unmute" } });
        await host.drain();
        host.piWrite({ dial: LEGACY_DIAL });
        await host.drain();

        expect(host.sent).toEqual([]);
        expect(host.stored).toEqual({ dial: LEGACY_DIAL });
        host.expectNoHandlerErrors();
      });

      it("migrates a keypad instance's stored dial half, keeping the stamp, and seeds nothing", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new AudioControls();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ ...MASTER_UP, dial: LEGACY_DIAL });
        await host.drain();

        expect(host.stored).toEqual({ ...MASTER_UP, dial: MIGRATED_DIAL, addedWithVersion: STAMP });
        expect(lastDrawn(action)).toBe(drawnAs(MASTER_UP));
        host.expectNoHandlerErrors();
      });
    });
  });

  /** The migration's own fixtures (`migrate-spotter-mute-to-skip-call.test.ts`), plus stamped and styled keys. */
  const FIXTURES: Record<string, unknown>[] = [
    { dial: LEGACY_DIAL },
    {
      category: "voice-chat",
      action: "mute",
      futureRootKey: { nested: true },
      dial: { ...LEGACY_DIAL, futureDialKey: 7 },
    },
    ...["voice-chat", "master", "race-engineer", "radar"].map((category) => ({
      dial: { category, pressAction: "mute-unmute" },
    })),
    ...["push-to-talk", "mute-driver", "skip-call", "none"].map((pressAction) => ({
      dial: { category: "spotter", pressAction },
    })),
    { category: "voice-chat", action: "mute" },
    { category: "spotter", pressAction: "mute-unmute" },
    { dial: "spotter" },
    {},
    { dial: LEGACY_DIAL, addedWithVersion: "3.3.0" },
    { dial: LEGACY_DIAL, addedWithVersion: "" },
    { dial: LEGACY_DIAL, addedWithVersion: null },
    { dial: LEGACY_DIAL, keyStyle: "legacy" },
  ];

  /**
   * `delivered` with the plugin's own writes added where it lacks them: the
   * `addedWithVersion` stamp at the current version (a stored `null` or `""`
   * counts as no stamp) and the keypad's `keyStyle` seed.
   */
  function withPluginWrites(delivered: Record<string, unknown>): Record<string, unknown> {
    const stamp = delivered.addedWithVersion;

    return {
      keyStyle: "split",
      ...delivered,
      ...(stamp === undefined || stamp === null || stamp === "" ? { addedWithVersion: STAMP } : {}),
    };
  }

  it("a plugin write never changes the migration's answer", () => {
    for (const delivered of FIXTURES) {
      expect(migrateSpotterMuteToSkipCall(withPluginWrites(delivered)).changed, JSON.stringify(delivered)).toBe(
        migrateSpotterMuteToSkipCall(delivered).changed,
      );
    }
  });

  it("the migration never deletes a held seed's keys", () => {
    for (const delivered of FIXTURES) {
      const held = { ...delivered, keyStyle: "split", addedWithVersion: STAMP };

      expect(migrateSpotterMuteToSkipCall(held).migrated, JSON.stringify(delivered)).toMatchObject({
        keyStyle: "split",
        addedWithVersion: STAMP,
      });
    }
  });
});
