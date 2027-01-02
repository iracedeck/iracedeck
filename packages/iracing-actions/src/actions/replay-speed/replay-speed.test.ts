import { DEPRECATIONS, matchDeprecations } from "@iracedeck/app-constants";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { pressReplayCommand } from "@iracedeck/replay-engine";
import { cursorTestEvent, type ReplayCursorProbe, stageReplayCursorProbe } from "@iracedeck/replay-engine/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { passThroughDialFunnel } from "../../shared/dial-funnel.test-support.js";
import { engineOverDeck } from "../../shared/replay-engine-deck.test-support.js";
import { REPLAY_SPEED_UUID, ReplaySpeed, replaySpeedFace } from "./replay-speed.js";

vi.mock("@iracedeck/icons/replay-speed/increase.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/replay-speed/decrease.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));

vi.mock("@iracedeck/deck-iracing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-iracing")>()),
  getCommands: vi.fn(() => ({
    replay: {
      play: vi.fn(() => true),
      fastForward: vi.fn(() => true),
      rewind: vi.fn(() => true),
    },
  })),
}));

vi.mock("@iracedeck/deck-core", async () => ({
  // The real schema base, so the settings parse through real zod: what one
  // invalid field does to the rest of a key's settings is under test (#1850).
  CommonSettings: (await import("@iracedeck/deck-core/testing")).CommonSettings,
  ConnectionStateAwareAction: class MockConnectionStateAwareAction {
    async onWillAppear(): Promise<void> {}
    async onDidReceiveSettings(): Promise<void> {}
    setDialImage = passThroughDialFunnel().setDialImage;
    setDialNameCard = passThroughDialFunnel().setDialNameCard;
    logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    sdkController = { subscribe: vi.fn(), unsubscribe: vi.fn() };
    setDeprecations = vi.fn();
  },
  generateBorderParts: vi.fn(() => ({ defs: "", rects: "" })),
  getGlobalBorderSettings: vi.fn(() => ({})),
  getGlobalGraphicSettings: vi.fn(() => ({})),
  LogLevel: { Info: 2 },
  getGlobalTitleSettings: vi.fn(() => ({})),
  resolveIconColors: vi.fn((_svg, _global, _overrides) => ({})),
  resolveBorderSettings: vi.fn((_svg: unknown, _global: unknown, _overrides?: unknown, _stateColor?: string) => ({
    enabled: false,
    borderWidth: 7,
    borderColor: "#00aaff",
    glowEnabled: true,
    glowWidth: 18,
  })),
  resolveGraphicSettings: vi.fn(() => ({ scale: 1 })),
  resolveTitleSettings: vi.fn((_svg: unknown, _global: unknown, _overrides: unknown, defaultTitle?: string) => ({
    showTitle: true,
    showGraphics: true,
    titleText: defaultTitle ?? "",
    bold: true,
    fontSize: 18,
    position: "bottom" as const,
    customPosition: 0,
  })),
  assembleIcon: vi.fn(
    ({ graphicSvg, title }: { graphicSvg: string; colors: unknown; title: { titleText: string } }) => {
      const encoded = encodeURIComponent(`<svg>${graphicSvg}${title?.titleText ?? ""}</svg>`);

      return `data:image/svg+xml,${encoded}`;
    },
  ),
}));

vi.mock("@iracedeck/settings", () => ({
  getGlobalSettings: vi.fn(() => ({})),
  getGlobalColors: vi.fn(() => ({})),
}));

// The engine over this file's deck-iracing mocks (#1467). Every reset goes through
// resetEngine, which resets each engine module and configures the engine again.
const { configureEngine, resetEngine } = engineOverDeck();

configureEngine();

const REPLAY_READING = {
  IsReplayPlaying: true,
  ReplayFrameNum: 2000,
  ReplayFrameNumEnd: 200000,
  ReplayPlaySpeed: 0,
  ReplayPlaySlowMotion: false,
  SessionNum: 0,
} as TelemetryData;

describe("ReplaySpeed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetEngine();
  });

  it.each([
    ["increase", "REPLAY\nFASTER"],
    ["decrease", "REPLAY\nSLOWER"],
  ] as const)("shows its icon and its title for %s", (direction, title) => {
    const face = replaySpeedFace({ direction });

    expect(face.title).toBe(title);
    expect(face.iconSvg).toContain("svg");
  });

  describe("every command takes the replay cursor first (#1334)", () => {
    const COMMANDS = ["play", "fastForward", "rewind"] as const;
    let probe: ReplayCursorProbe<(typeof COMMANDS)[number]>;
    let action: ReplaySpeed;

    beforeEach(async () => {
      probe = stageReplayCursorProbe(COMMANDS);
      const { getCommands } = await import("@iracedeck/deck-iracing");
      vi.mocked(getCommands).mockReturnValue({ replay: probe.replay } as any);
      action = new ReplaySpeed();
    });

    it.each([
      ["increase", "fastForward"],
      ["decrease", "rewind"],
    ] as const)("%s stops the walk and clears the landing before sending %s", async (mode, sentCommand) => {
      await action.onKeyDown(cursorTestEvent({ direction: mode }) as any);

      probe.expectTakenBefore(`replay-speed-${mode}`, sentCommand);
    });

    it("a key on a deprecated mode presses exactly as before once its deprecation rules are installed (#1813)", async () => {
      const rules = DEPRECATIONS.filter((rule) => rule.actionUuids.includes(REPLAY_SPEED_UUID));
      const settings = { direction: "increase" };
      action.setDeprecations(rules);

      expect(matchDeprecations(rules, "key", settings)).not.toEqual([]);
      await action.onKeyDown(cursorTestEvent(settings) as any);

      probe.expectTakenBefore("replay-speed-increase", "fastForward");
    });

    it("a dial press resets the speed, taking the cursor first", async () => {
      await action.onDialDown(cursorTestEvent({}) as any);

      probe.expectTakenBefore("replay-speed-reset", "play");
    });

    it("a dial turn takes the cursor as the direction it resolved to", async () => {
      await action.onDialRotate(cursorTestEvent({}, 1) as any);

      probe.expectTakenBefore("replay-speed-increase", "fastForward");
    });

    it("a zero-tick dial turn carries no direction: nothing is sent and the walk stands", async () => {
      await action.onDialRotate(cursorTestEvent({}, 0) as any);

      probe.expectUntouched();
    });
  });

  describe("one invalid setting keeps the key's Mode (#1850)", () => {
    const COMMANDS = ["play", "fastForward", "rewind"] as const;
    let probe: ReplayCursorProbe<(typeof COMMANDS)[number]>;
    let action: ReplaySpeed;

    beforeEach(async () => {
      probe = stageReplayCursorProbe(COMMANDS);
      const { getCommands } = await import("@iracedeck/deck-iracing");
      vi.mocked(getCommands).mockReturnValue({ replay: probe.replay } as any);
      action = new ReplaySpeed();
    });

    it("a Slower key with an invalid title font size still slows the replay", async () => {
      await action.onKeyDown(cursorTestEvent({ direction: "decrease", titleOverrides: { fontSize: 3 } }) as any);

      probe.expectTakenBefore("replay-speed-decrease", "rewind");
    });

    it("a Slower key with an invalid title font size still shows the Slower icon", () => {
      const face = replaySpeedFace(
        (action["keyView"] as any).readSettings({ direction: "decrease", titleOverrides: { fontSize: 3 } }, "ctx-1"),
      );

      expect(face).toEqual(replaySpeedFace({ direction: "decrease" }));
    });
  });

  describe("behind another surface's position jump (#1430)", () => {
    it("a dial press resetting to Play during a jump is held: only the jump goes out", async () => {
      const replay = {
        setPlayPosition: vi.fn(() => true),
        play: vi.fn(() => true),
        nextFrame: vi.fn(() => true),
        prevFrame: vi.fn(() => true),
        goToStart: vi.fn(() => true),
        goToEnd: vi.fn(() => true),
        nextLap: vi.fn(() => true),
      };
      const { getCommands } = await import("@iracedeck/deck-iracing");
      vi.mocked(getCommands).mockReturnValue({ replay } as any);
      configureEngine({ readTelemetry: () => REPLAY_READING, inReplay: () => true });

      pressReplayCommand({ kind: "jump", frame: 160000 }, { by: "marker" });
      await new ReplaySpeed().onDialDown(cursorTestEvent({}) as any);

      expect(replay.play).not.toHaveBeenCalled();
      expect(replay.setPlayPosition).toHaveBeenCalledTimes(1);
    });
  });
});
