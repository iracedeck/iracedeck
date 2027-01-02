import { tickSimVolumeStep } from "@iracedeck/audio-feedback";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { keepQuietForDamageReport } from "../../audio/spotter-report-quiet.js";
import { eventOf, keyContext, lastImage, textsOf } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { AI_SPOTTER_COMMANDS } from "./ai-spotter-controls-commands.js";
import { AiSpotterControls, AiSpotterControlsSettings } from "./ai-spotter-controls.js";

vi.mock("../../audio/spotter-report-quiet.js", () => ({ keepQuietForDamageReport: vi.fn() }));
vi.mock("@iracedeck/audio-feedback", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/audio-feedback")>()),
  tickSimVolumeStep: vi.fn(),
}));

// What every control draws and taps is in `moved-actions.replay.test.ts`.

const VERSION = "3.14.0";
const REPORTS = Object.keys(AI_SPOTTER_COMMANDS).filter((control) => control !== "louder" && control !== "quieter");

let deck: NeutralDeck;
let action: AiSpotterControls;

beforeEach(async () => {
  vi.mocked(tickSimVolumeStep).mockClear();
  deck = await NeutralDeck.start({ version: VERSION });
  action = new AiSpotterControls(silentLogger);
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
});

describe("the settings", () => {
  it("fall back to Damage Report for a control this version doesn't know, and keep the key style", () => {
    expect(
      AiSpotterControlsSettings.parse({ control: "from-the-future", keyStyle: "joined-pill", pairPosition: "top" }),
    ).toMatchObject({ control: "damage-report", keyStyle: "joined-pill", pairPosition: "top" });
  });
});

describe("the tick of a volume step (#1455)", () => {
  it.each([
    ["louder", "up"],
    ["quieter", "down"],
  ])("sounds once for %s", async (control, way) => {
    await action.onKeyDown(eventOf(keyContext(), { control }));

    expect(vi.mocked(tickSimVolumeStep).mock.calls).toEqual([[way]]);
  });

  it("is silent for a step that was not sent", async () => {
    deck.tap.mockResolvedValue(false);

    await action.onKeyDown(eventOf(keyContext(), { control: "louder" }));

    expect(deck.tap).toHaveBeenCalledTimes(1);
    expect(tickSimVolumeStep).not.toHaveBeenCalled();
  });

  it.each(REPORTS)("is silent for %s, which is no step", async (control) => {
    await action.onKeyDown(eventOf(keyContext(), { control }));

    expect(deck.tap).toHaveBeenCalledTimes(1);
    expect(tickSimVolumeStep).not.toHaveBeenCalled();
  });

  it("is the press sound of its key; every other control has the ordinary one (#269)", () => {
    const shapeOf = (control: string) => action.keyPressShape(eventOf(keyContext(), { control }));

    expect(["louder", "quieter"].map(shapeOf)).toEqual([{ kind: "none" }, { kind: "none" }]);
    expect(REPORTS.map(shapeOf)).toEqual(REPORTS.map(() => ({ kind: "tap" })));
  });
});

describe("the engineer's quiet for a damage report (#1996)", () => {
  async function quietsFor(control: string, sent: boolean): Promise<number> {
    vi.mocked(keepQuietForDamageReport).mockClear();
    deck.tap.mockResolvedValue(sent);
    await action.onKeyDown(eventOf(keyContext(), { control }));

    return vi.mocked(keepQuietForDamageReport).mock.calls.length;
  }

  it("starts only when the report was sent", async () => {
    expect(await quietsFor("damage-report", true)).toBe(1);
    expect(await quietsFor("damage-report", false)).toBe(0);
  });

  it.each(REPORTS.filter((control) => control !== "damage-report"))("does not start for %s", async (control) => {
    expect(await quietsFor(control, true)).toBe(0);
  });
});

describe("holding a key (#1453)", () => {
  /** How often the key's binding is tapped while it is held for two seconds. */
  async function tapsInTwoSeconds(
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

  it("repeats a volume step, with a tick for each, in every style but Legacy", async () => {
    expect(await tapsInTwoSeconds({ control: "louder", keyStyle: "split" })).toBeGreaterThan(2);
    expect(vi.mocked(tickSimVolumeStep).mock.calls).toHaveLength(deck.tap.mock.calls.length);
  });

  it.each([
    ["a Legacy key", { control: "louder", keyStyle: "legacy" }],
    ["a control that is no step", { control: "silence", keyStyle: "split" }],
  ])("sends %s once", async (_name, settings) => {
    expect(await tapsInTwoSeconds(settings)).toBe(1);
  });

  it("stops when the key's settings change, and when it goes away", async () => {
    const settings = { control: "louder", keyStyle: "split" };

    expect(await tapsInTwoSeconds(settings, (key) => action.onDidReceiveSettings(eventOf(key, settings)))).toBe(1);

    deck.tap.mockClear();
    expect(await tapsInTwoSeconds(settings, (key) => action.onWillDisappear(eventOf(key, settings)))).toBe(1);
  });
});

describe("a volume key's style (#1453)", () => {
  async function textsFor(settings: Record<string, unknown>): Promise<string[]> {
    const key = keyContext();

    await action.onWillAppear(eventOf(key, settings));

    return textsOf(lastImage(key));
  }

  it("names the spotter instead of a value, which no sim reports", async () => {
    expect(await textsFor({ control: "louder", keyStyle: "split" })).toContain("SPOTTER");
    expect(await textsFor({ control: "louder", keyStyle: "legacy" })).toEqual(["VOL UP", "SPOTTER"]);
  });

  it("draws nothing on a key that is no volume step", async () => {
    expect(await textsFor({ control: "silence", keyStyle: "split" })).toEqual(["SKIP CALL", "SPOTTER"]);
  });

  it("is Split on a new key, stored with its version in one write (#1928)", async () => {
    const host = new OrderedActionHost(action);

    host.appear({});
    await host.drain();

    expect(host.sent).toEqual([{ addedWithVersion: VERSION, keyStyle: "split" }]);
  });

  it("stays what it was on a key that was set up before", async () => {
    const host = new OrderedActionHost(action);

    host.appear({ control: "louder" });
    await host.drain();

    expect(host.stored).toEqual({ control: "louder", addedWithVersion: VERSION });
  });

  it.each([
    ["is kept through a change of another setting while the key appears", { control: "quieter" }, "split"],
    ["gives way to the user's own choice", { control: "quieter", keyStyle: "joined-pill" }, "joined-pill"],
  ])("%s", async (_name, change, keyStyle) => {
    const host = new OrderedActionHost(action, { holdSends: true });

    host.appear({});
    host.piWrite(change);
    await host.drain();

    expect(host.stored).toEqual({ control: "quieter", keyStyle, addedWithVersion: VERSION });
    host.expectNoHandlerErrors();
  });
});
