/**
 * Paired +/− key styles on Spotter Louder / Quieter (#1453): the fresh-key
 * seed, the render path through the shared volume module, the `.catch` on
 * `control`, and hold-to-repeat. Runs the real renderer with real zod
 * settings.
 */
import { dataUriToSvg } from "@iracedeck/deck-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextSettingsActionBase } from "../../shared/context-settings-action.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import {
  AiSpotterControls,
  AiSpotterControlsSettings,
  describeSpotterVolumeKey,
  generateAiSpotterControlsSvg,
  renderAiSpotterControlsIcon,
} from "./ai-spotter-controls.js";

const { mockTapBinding, mockIsBindingMissing } = vi.hoisted(() => ({
  mockTapBinding: vi.fn(async (_key: string) => true),
  mockIsBindingMissing: vi.fn((_keys?: string | readonly string[] | null) => false),
}));

// The tick (#1455) is counted, not played: every hold-repeat step goes
// through performVolumeStep, so each one ticks.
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
    // (#1761, #1794): the seed under test merges onto the newest record, and
    // the base's addedWithVersion stamp is written as BaseAction writes it.
    ConnectionStateAwareAction: class MockConnectionStateAwareAction
      extends (await import("../../shared/context-settings-action.test-support.js")).ContextSettingsActionBase
    {
      logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      setKeyImage = vi.fn().mockResolvedValue(undefined);
      setRegenerateCallback = vi.fn();
      tapBinding = mockTapBinding;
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
}));

function keyAction(id = "key-1") {
  return {
    id,
    isDial: () => false,
    isKey: () => true,
    setTitle: vi.fn().mockResolvedValue(undefined),
    setImage: vi.fn().mockResolvedValue(undefined),
    setSettings: vi.fn().mockResolvedValue(undefined),
  };
}

function event(action: ReturnType<typeof keyAction>, settings: Record<string, unknown>) {
  return { action, payload: { settings } } as never;
}

const settings = (raw: Record<string, unknown>) => AiSpotterControlsSettings.parse(raw);
const svgOf = (uri: string) => dataUriToSvg(uri);

beforeEach(() => {
  vi.clearAllMocks();
  mockTapBinding.mockImplementation(async () => true);
  mockIsBindingMissing.mockImplementation(() => false);
});

describe("settings", () => {
  it("defaults to Legacy and Auto", () => {
    expect(settings({})).toMatchObject({ control: "damage-report", keyStyle: "legacy", pairPosition: "auto" });
  });

  it("an unknown stored control lands on Damage Report and keeps the key style", () => {
    expect(settings({ control: "from-the-future", keyStyle: "joined-pill", pairPosition: "top" })).toMatchObject({
      control: "damage-report",
      keyStyle: "joined-pill",
      pairPosition: "top",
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

  it("seeds a fresh key with Split in the base's addedWithVersion stamp's own write (#1928)", async () => {
    const key = keyAction();
    await new AiSpotterControls().onWillAppear(event(key, {}));

    expect(key.setSettings.mock.calls).toEqual([[{ addedWithVersion: STAMP, keyStyle: "split" }]]);
  });

  it("writes no keyStyle for a fresh key appearing without a stamp", async () => {
    // Production always stamps; the seed rides the stamp's write, so a key the base does not stamp gets none.
    ContextSettingsActionBase.stampVersion = undefined;
    const key = keyAction();
    await new AiSpotterControls().onWillAppear(event(key, {}));

    expect(key.setSettings).not.toHaveBeenCalled();
  });

  it("does not seed a configured key", async () => {
    const key = keyAction();
    await new AiSpotterControls().onWillAppear(event(key, { control: "louder" }));

    expect(key.setSettings.mock.calls).toEqual([[{ control: "louder", addedWithVersion: STAMP }]]);
  });
});

describe("renderAiSpotterControlsIcon", () => {
  it("describes Louder and Quieter as the volume pair and nothing else", () => {
    expect(describeSpotterVolumeKey("louder")).toEqual({ label: "SPOTTER", direction: "increase" });
    expect(describeSpotterVolumeKey("quieter")).toEqual({ label: "SPOTTER", direction: "decrease" });

    for (const control of [
      "damage-report",
      "weather-report",
      "toggle-report-laps",
      "announce-leader",
      "silence",
    ] as const) {
      expect(describeSpotterVolumeKey(control)).toBeNull();
    }
  });

  it("draws Split on Louder as Big + with the SPOTTER label (iRacing reports no spotter volume)", () => {
    const svg = svgOf(renderAiSpotterControlsIcon(settings({ control: "louder", keyStyle: "split" })));
    expect(svg).toBe(svgOf(renderAiSpotterControlsIcon(settings({ control: "louder", keyStyle: "big-glyph" }))));
    expect(svg).toContain(">SPOTTER<");
    expect(svg).toContain(">+</text>");
  });

  it("draws Joined pill on Quieter as Pill end", () => {
    const svg = svgOf(renderAiSpotterControlsIcon(settings({ control: "quieter", keyStyle: "joined-pill" })));
    expect(svg).toBe(svgOf(renderAiSpotterControlsIcon(settings({ control: "quieter", keyStyle: "pill-end" }))));
    expect(svg).toContain(">−</text>");
  });

  it("draws a Legacy volume key, the report keys and Skip Spotter Call with their existing icons", () => {
    for (const raw of [
      { control: "louder", keyStyle: "legacy" },
      { control: "damage-report", keyStyle: "split" },
      { control: "announce-leader", keyStyle: "split" },
      { control: "silence", keyStyle: "split" },
    ]) {
      const s = settings(raw);
      expect(renderAiSpotterControlsIcon(s)).toBe(generateAiSpotterControlsSvg(s));
    }
  });

  it("shows the #612 missing-binding overlay on the key", async () => {
    mockIsBindingMissing.mockImplementation((keys) => keys === "spotterLouder");
    const action = new AiSpotterControls();
    const raw = { control: "louder", keyStyle: "split" };
    await action.onWillAppear(event(keyAction(), raw));

    const shown = vi.mocked(action["setKeyImage"]).mock.calls[0][1];
    expect(shown).toBe(renderAiSpotterControlsIcon(settings(raw), true));
    expect(shown).not.toBe(renderAiSpotterControlsIcon(settings(raw), false));
  });
});

describe("hold to repeat", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function press(raw: Record<string, unknown>, holdForMs: number) {
    const action = new AiSpotterControls();
    const key = keyAction();
    await action.onKeyDown(event(key, raw));
    await vi.advanceTimersByTimeAsync(holdForMs);
    await action.onKeyUp(event(key, raw));
    await vi.advanceTimersByTimeAsync(2000);
  }

  it("a quick tap steps once", async () => {
    await press({ control: "louder", keyStyle: "split" }, 100);
    expect(mockTapBinding).toHaveBeenCalledTimes(1);
  });

  it("a held Louder key taps its binding again every step until released", async () => {
    // threshold 500 ms, then a step every 150 ms: repeats at 650, 800, 950.
    await press({ control: "louder", keyStyle: "pill-end" }, 1000);
    expect(mockTapBinding).toHaveBeenCalledTimes(4);
    expect(new Set(mockTapBinding.mock.calls.map((c) => c[0]))).toEqual(new Set(["spotterLouder"]));
  });

  it("ticks once for the press and once for every repeat step (#1455)", async () => {
    await press({ control: "quieter", keyStyle: "split" }, 1000);
    expect(mockTapBinding).toHaveBeenCalledTimes(4);
    expect(mockTick.mock.calls).toEqual([["down"], ["down"], ["down"], ["down"]]);
  });

  it("a held report key never ticks (#1455)", async () => {
    await press({ control: "announce-leader", keyStyle: "split" }, 1000);
    expect(mockTick).not.toHaveBeenCalled();
  });

  it("a held Legacy key steps once", async () => {
    await press({ control: "quieter", keyStyle: "legacy" }, 1000);
    expect(mockTapBinding).toHaveBeenCalledTimes(1);
  });

  it("a held report key taps once, whatever its stored style", async () => {
    await press({ control: "damage-report", keyStyle: "split" }, 1000);
    expect(mockTapBinding).toHaveBeenCalledTimes(1);
  });
});

// #1794 WI 2: a fresh key's keyStyle rides the `addedWithVersion` stamp's own
// write (`firstAppearanceUpdate`, #1928), so the two land together, and the
// action reads the record after its writes. Each case runs over a host whose
// sends settle at once and one whose sends settle only when released: a
// synthetic delayed settlement, which keeps the handler parked in its awaited
// write while newer events queue behind it, so a PI change can arrive before
// the plugin's write is reflected.
describe("settings writes onto the newest record (#1928)", () => {
  afterEach(() => {
    ContextSettingsActionBase.stampVersion = undefined;
  });

  /** The image the key last drew: Spotter Louder draws its key style, so the image tells the styles apart. */
  function lastDrawn(action: AiSpotterControls): string {
    return vi.mocked(action["setKeyImage"]).mock.lastCall?.[1] as string;
  }

  const drawnAs = (raw: Record<string, unknown>) => renderAiSpotterControlsIcon(settings(raw));

  it("draws Spotter Louder's styles apart, so the image assertions below can tell them apart", () => {
    expect(drawnAs({ control: "louder", keyStyle: "split" })).not.toBe(drawnAs({ control: "louder" }));
    expect(drawnAs({ control: "louder", keyStyle: "edge-chevrons" })).not.toBe(drawnAs({ control: "louder" }));
  });

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    it("a fresh key with a PI change during the appear ends with the change plus split", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const action = new AiSpotterControls();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      host.piWrite({ control: "louder" });
      await host.drain();

      expect(host.stored).toEqual({ control: "louder", keyStyle: "split", addedWithVersion: STAMP });
      expect(action["getContextSettings"](host.context.id)).toEqual(host.stored);
      // Drawn from the record: the PI's payload carried no keyStyle.
      expect(lastDrawn(action)).toBe(drawnAs({ control: "louder", keyStyle: "split" }));
      host.expectNoHandlerErrors();
    });

    it("a PI whole-form write without the seed, after the seed was written, gets it back", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const action = new AiSpotterControls();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      await host.drain();

      expect(host.sent).toEqual([{ keyStyle: "split", addedWithVersion: STAMP }]);

      // The PI's view predates the seed.
      host.piWrite({ control: "louder" });
      await host.drain();

      expect(host.sent).toEqual([
        { keyStyle: "split", addedWithVersion: STAMP },
        { control: "louder", keyStyle: "split", addedWithVersion: STAMP },
      ]);
      expect(host.stored).toEqual({ control: "louder", keyStyle: "split", addedWithVersion: STAMP });
      expect(lastDrawn(action)).toBe(drawnAs({ control: "louder", keyStyle: "split" }));
      host.expectNoHandlerErrors();
    });

    it("never seeds a key delivered with settings but no keyStyle, across appearances and settings events", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const action = new AiSpotterControls();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({ control: "quieter" });
      await host.drain();
      host.piWrite({ control: "louder" });
      await host.drain();
      host.disappear();
      host.appear({ control: "louder" });
      host.piWrite({ control: "louder", pairPosition: "top" });
      await host.drain();

      // Every write only stamps what the host delivered or the PI wrote: none adds a keyStyle.
      expect(host.sent).toEqual([
        { control: "quieter", addedWithVersion: STAMP },
        { control: "louder", addedWithVersion: STAMP },
        // The second appearance waits behind the disappear; its stamp lands on the PI change that arrived meanwhile.
        { control: "louder", pairPosition: "top", addedWithVersion: STAMP },
      ]);
      expect(host.stored).toEqual({ control: "louder", pairPosition: "top", addedWithVersion: STAMP });
      expect(lastDrawn(action)).toBe(drawnAs({ control: "louder", pairPosition: "top" }));
      // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
      expect(action["logger"].warn).not.toHaveBeenCalled();
      host.expectNoHandlerErrors();
    });

    it("never overwrites a stored keyStyle", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const action = new AiSpotterControls();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({ control: "louder", keyStyle: "legacy" });
      host.piWrite({ control: "louder", keyStyle: "edge-chevrons" });
      await host.drain();

      expect(host.sent).toEqual([
        { control: "louder", keyStyle: "legacy", addedWithVersion: STAMP },
        { control: "louder", keyStyle: "edge-chevrons", addedWithVersion: STAMP },
      ]);
      expect(host.stored).toEqual({ control: "louder", keyStyle: "edge-chevrons", addedWithVersion: STAMP });
      expect(lastDrawn(action)).toBe(drawnAs({ control: "louder", keyStyle: "edge-chevrons" }));
      // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
      expect(action["logger"].warn).not.toHaveBeenCalled();
      host.expectNoHandlerErrors();
    });

    it("keeps a style the user picked in a PI change during a fresh key's appear", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const action = new AiSpotterControls();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      host.piWrite({ keyStyle: "legacy" });
      await host.drain();
      // A later whole-form write keeps the user's pick too.
      host.piWrite({ keyStyle: "legacy", control: "louder" });
      await host.drain();

      expect(host.sent).toEqual([
        // The appear runs before the PI change arrives, so the fresh key is seeded first; the user's pick replaces it.
        { addedWithVersion: STAMP, keyStyle: "split" },
        { keyStyle: "legacy", addedWithVersion: STAMP },
        { keyStyle: "legacy", control: "louder", addedWithVersion: STAMP },
      ]);
      expect(host.stored).toEqual({ keyStyle: "legacy", control: "louder", addedWithVersion: STAMP });
      expect(lastDrawn(action)).toBe(drawnAs({ control: "louder", keyStyle: "legacy" }));
      // The stamp's write kept its first-appearance fields: no seed tried to change a stored keyStyle.
      expect(action["logger"].warn).not.toHaveBeenCalled();
      host.expectNoHandlerErrors();
    });

    it("keeps both the stamp and the seed through one appearance", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const action = new AiSpotterControls();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      await host.drain();

      expect(host.sent).toEqual([{ addedWithVersion: STAMP, keyStyle: "split" }]);
      expect(host.stored).toEqual({ addedWithVersion: STAMP, keyStyle: "split" });
      host.expectNoHandlerErrors();
    });

    it("keeps the stamp, the seed and a PI change made during the appear", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const action = new AiSpotterControls();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      host.piWrite({ control: "louder" });
      await host.drain();

      expect(host.stored).toEqual({ control: "louder", keyStyle: "split", addedWithVersion: STAMP });
      expect(lastDrawn(action)).toBe(drawnAs({ control: "louder", keyStyle: "split" }));
      host.expectNoHandlerErrors();
    });

    it("keeps the stamp and the seed after a PI whole-form write that lacks both", async () => {
      ContextSettingsActionBase.stampVersion = STAMP;
      const action = new AiSpotterControls();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      await host.drain();
      host.piWrite({ control: "louder" });
      await host.drain();

      expect(host.stored).toEqual({ control: "louder", keyStyle: "split", addedWithVersion: STAMP });
      expect(lastDrawn(action)).toBe(drawnAs({ control: "louder", keyStyle: "split" }));
      host.expectNoHandlerErrors();
    });
  });
});
