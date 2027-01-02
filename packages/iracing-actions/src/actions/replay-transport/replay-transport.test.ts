import { DEPRECATIONS, matchDeprecations } from "@iracedeck/app-constants";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { pressReplayCommand } from "@iracedeck/replay-engine";
import { cursorTestEvent, type ReplayCursorProbe, stageReplayCursorProbe } from "@iracedeck/replay-engine/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { passThroughDialFunnel } from "../../shared/dial-funnel.test-support.js";
import { engineOverDeck } from "../../shared/replay-engine-deck.test-support.js";
import { REPLAY_TRANSPORT_UUID, ReplayTransport, replayTransportFace } from "./replay-transport.js";

vi.mock("@iracedeck/icons/replay-transport/play.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/replay-transport/pause.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/replay-transport/stop.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/replay-transport/fast-forward.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/replay-transport/rewind.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/replay-transport/slow-motion.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/replay-transport/frame-forward.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));
vi.mock("@iracedeck/icons/replay-transport/frame-backward.svg", () => ({
  default: '<svg xmlns="http://www.w3.org/2000/svg">{{mainLabel}} {{subLabel}}</svg>',
}));

vi.mock("@iracedeck/deck-iracing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-iracing")>()),
  getCommands: vi.fn(() => ({
    replay: {
      play: vi.fn(() => true),
      pause: vi.fn(() => true),
      fastForward: vi.fn(() => true),
      rewind: vi.fn(() => true),
      slowMotion: vi.fn(() => true),
      nextFrame: vi.fn(() => true),
      prevFrame: vi.fn(() => true),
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

describe("ReplayTransport", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetEngine();
  });

  it.each([
    ["play", "PLAY"],
    ["pause", "PAUSE"],
    ["stop", "STOP"],
    ["fast-forward", "FAST\nFORWARD"],
    ["rewind", "REWIND"],
    ["slow-motion", "SLOW\nMOTION"],
    ["frame-forward", "FRAME FWD"],
    ["frame-backward", "FRAME BACK"],
  ] as const)("shows its icon and its title for %s", (transport, title) => {
    const face = replayTransportFace({ transport });

    expect(face.title).toBe(title);
    expect(face.iconSvg).toContain("svg");
  });

  describe("every command takes the replay cursor first (#1334)", () => {
    const COMMANDS = ["play", "pause", "fastForward", "rewind", "slowMotion", "nextFrame", "prevFrame"] as const;
    let probe: ReplayCursorProbe<(typeof COMMANDS)[number]>;
    let action: ReplayTransport;

    beforeEach(async () => {
      probe = stageReplayCursorProbe(COMMANDS);
      const { getCommands } = await import("@iracedeck/deck-iracing");
      vi.mocked(getCommands).mockReturnValue({ replay: probe.replay } as any);
      action = new ReplayTransport();
    });

    it.each([
      ["play", "play"],
      ["pause", "pause"],
      ["stop", "pause"],
      ["fast-forward", "fastForward"],
      ["rewind", "rewind"],
      ["slow-motion", "slowMotion"],
      ["frame-forward", "nextFrame"],
      ["frame-backward", "prevFrame"],
    ] as const)("%s stops the walk and clears the landing before sending %s", async (mode, sentCommand) => {
      await action.onKeyDown(cursorTestEvent({ transport: mode }) as any);

      probe.expectTakenBefore(`replay-transport-${mode}`, sentCommand);
    });

    it("a key on a deprecated mode presses exactly as before once its deprecation rules are installed (#1813)", async () => {
      const rules = DEPRECATIONS.filter((rule) => rule.actionUuids.includes(REPLAY_TRANSPORT_UUID));
      const settings = { transport: "play" };
      action.setDeprecations(rules);

      expect(matchDeprecations(rules, "key", settings)).not.toEqual([]);
      await action.onKeyDown(cursorTestEvent(settings) as any);

      probe.expectTakenBefore("replay-transport-play", "play");
    });

    it("a dial press plays, taking the cursor first", async () => {
      await action.onDialDown(cursorTestEvent({}) as any);

      probe.expectTakenBefore("replay-transport-play", "play");
    });

    it("a dial turn takes the cursor as the frame step it resolved to", async () => {
      await action.onDialRotate(cursorTestEvent({}, -1) as any);

      probe.expectTakenBefore("replay-transport-frame-backward", "prevFrame");
    });

    it("a zero-tick dial turn carries no direction: nothing is sent and the walk stands", async () => {
      await action.onDialRotate(cursorTestEvent({}, 0) as any);

      probe.expectUntouched();
    });
  });

  describe("one invalid setting keeps the key's Mode (#1850)", () => {
    const COMMANDS = ["play", "rewind"] as const;
    let probe: ReplayCursorProbe<(typeof COMMANDS)[number]>;
    let action: ReplayTransport;

    beforeEach(async () => {
      probe = stageReplayCursorProbe(COMMANDS);
      const { getCommands } = await import("@iracedeck/deck-iracing");
      vi.mocked(getCommands).mockReturnValue({ replay: probe.replay } as any);
      action = new ReplayTransport();
    });

    it("a Rewind key with an invalid title position still rewinds", async () => {
      await action.onKeyDown(cursorTestEvent({ transport: "rewind", titleOverrides: { customPosition: 500 } }) as any);

      probe.expectTakenBefore("replay-transport-rewind", "rewind");
    });

    it("a Rewind key with an invalid title position still shows the Rewind icon", () => {
      const face = replayTransportFace(
        (action["keyView"] as any).readSettings(
          { transport: "rewind", titleOverrides: { customPosition: 500 } },
          "ctx-1",
        ),
      );

      expect(face).toEqual(replayTransportFace({ transport: "rewind" }));
    });
  });

  describe("behind another surface's position jump (#1430)", () => {
    it("a frame step pressed during a jump is not sent bare: it retargets the jump by one frame", async () => {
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
      await new ReplayTransport().onKeyDown(cursorTestEvent({ transport: "frame-forward" }) as any);

      expect(replay.nextFrame).not.toHaveBeenCalled();
      expect(replay.setPlayPosition).toHaveBeenCalledTimes(2);
      expect(replay.setPlayPosition).toHaveBeenLastCalledWith(expect.anything(), 160001);
    });
  });
});
