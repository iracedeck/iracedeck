/**
 * Position-readout tests: the reaction gate and bare/full intro logic (issue
 * #603), and — since #1065 — the two overtake readout contracts driven
 * through the real engine with the bundled script narrowed to them. The
 * cross-family behaviour (a readout deferring behind its reaction, the
 * cooldown shared with lap and race-status readouts) is `overtake.test.ts`'s,
 * which registers the whole catalog.
 */
import manifestJson from "@iracedeck/audio-assets/manifest.json" with { type: "json" };
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import { type CalloutScript } from "@iracedeck/callout-script";
import type { IEventBus, SimEventMap, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import { type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CUT_REPLAY, NO_FRAME, type ScenarioContext, type SpeakGate, WEIGHT } from "../../dsl.js";
import type { AudioAssetsManifest, IScenarioEngine } from "../../interpreter.js";
import { _resetAudioScenarios, initializeAudioScenarios, poolMemberPattern } from "../../interpreter.js";
import { familyReferences, frameFragments } from "./family-references.test-util.js";
import { PERMISSIVE_OVERTAKE_GATE } from "./overtake-gate.js";
import {
  _resetPositionReadoutCooldown,
  _setReactionRandom,
  buildOvertakeGainedPositionContract,
  buildOvertakeLostPositionContract,
  buildPositionReadoutSpeakGate,
  canAnnouncePosition,
  commitIntroDecision,
  INTRO_COOLDOWN_MS,
  lapEnteredPitRoad,
  type LivePosition,
  lowerFirst,
  OVERTAKE_POSITION_SCENARIO_IDS,
  playerOnPitRoadOrOutOfCar,
  POSITION_READOUT_COOLDOWN_MS,
  POSITION_READOUT_PIT_ROAD_CLAUSE,
  POSITION_READOUT_SPEAK_GATE_DESCRIPTION,
  type PositionWindowMode,
  REACTION_CHANCE,
  readPositionReadoutDebugState,
  registerPositionReadoutVocabulary,
  shouldReactToOvertake,
  shouldSpeakIntro,
  stampPositionAnnouncement,
  stashSpokenPosition,
  takeReadoutStash,
  tryClaimPositionAnnouncement,
} from "./position-readout.js";

describe("shouldReactToOvertake — random gate, podium-exempt (#603)", () => {
  beforeEach(() => _resetPositionReadoutCooldown());

  it("always reacts for podium positions (P1/P2/P3) regardless of the roll", () => {
    _setReactionRandom(() => 0.99); // would fail the chance gate

    expect(shouldReactToOvertake(1)).toBe(true);
    expect(shouldReactToOvertake(2)).toBe(true);
    expect(shouldReactToOvertake(3)).toBe(true);
  });

  it("reacts for a non-podium position when the roll is under the chance", () => {
    _setReactionRandom(() => REACTION_CHANCE - 0.01);

    expect(shouldReactToOvertake(4)).toBe(true);
    expect(shouldReactToOvertake(15)).toBe(true);
  });

  it("skips the reaction for a non-podium position when the roll is at or over the chance", () => {
    _setReactionRandom(() => REACTION_CHANCE);
    expect(shouldReactToOvertake(4)).toBe(false);

    _setReactionRandom(() => 0.99);
    expect(shouldReactToOvertake(20)).toBe(false);
  });
});

describe("lowerFirst — composing the shared gate sentence onto a qualifier", () => {
  it("lowers the first letter and nothing else", () => {
    expect(lowerFirst("No other readout. Speaking it Starts the window.")).toBe(
      "no other readout. Speaking it Starts the window.",
    );
    expect(lowerFirst("")).toBe("");
  });

  it("turns the shared gate sentence into a clause a qualified gate can end on", () => {
    expect(`In a race, ${lowerFirst(POSITION_READOUT_SPEAK_GATE_DESCRIPTION)}`).toBe(
      "In a race, no other position readout has spoken in the last twenty seconds; speaking this one starts that window.",
    );
  });
});

/** A tick of the player's car, out on track and driving (issue #1722). */
const ON_TRACK = { IsOnTrack: true, OnPitRoad: false, PlayerTrackSurface: TrkLoc.OnTrack } as TelemetryData;

/**
 * The ticks that read the pit lane, each by one of its reads (issue #1722):
 * the translator answers `true` for every one of them (`playerInPitLane`,
 * #1926), and the catalog no longer reads them itself.
 */
const PIT_LANE_TICKS: ReadonlyArray<readonly [string, TelemetryData]> = [
  ["OnPitRoad", { ...ON_TRACK, OnPitRoad: true }],
  ["the pit-stall surface", { ...ON_TRACK, PlayerTrackSurface: TrkLoc.InPitStall }],
  ["the pit-lane surface (AproachingPits)", { ...ON_TRACK, PlayerTrackSurface: TrkLoc.AproachingPits }],
];

/**
 * Each state in which no position readout starts (issue #1722), named for the
 * test titles: the tick, and the translator's pit-lane answer for it
 * (`PitCrewDeps.getPlayerInPitLane`, #1926) — `true` on the three pit-lane
 * ticks, `false` out of the car, where only the tick refuses.
 */
const PIT_ROAD_STATES: ReadonlyArray<readonly [string, TelemetryData, boolean]> = [
  ...PIT_LANE_TICKS.map(([name, tick]) => [name, tick, true] as const),
  ["out of the car (IsOnTrack: false)", { ...ON_TRACK, IsOnTrack: false }, false],
  [
    "the tow or reset tick (NotInWorld, IsOnTrack still true)",
    { ...ON_TRACK, PlayerTrackSurface: TrkLoc.NotInWorld },
    false,
  ],
];

describe("playerOnPitRoadOrOutOfCar — the state no position readout starts in (issue #1722)", () => {
  it("is false with no telemetry and no pit-lane answer — missing data never silences a readout", () => {
    expect(playerOnPitRoadOrOutOfCar(null, null)).toBe(false);
  });

  it("is false for a tick that carries none of the fields it reads", () => {
    expect(playerOnPitRoadOrOutOfCar({} as TelemetryData, null)).toBe(false);
  });

  it("is false out on track, and off the racing surface", () => {
    expect(playerOnPitRoadOrOutOfCar(ON_TRACK, false)).toBe(false);
    expect(playerOnPitRoadOrOutOfCar({ ...ON_TRACK, PlayerTrackSurface: TrkLoc.OffTrack }, false)).toBe(false);
  });

  it.each(PIT_ROAD_STATES)("is true on %s", (_name, telemetry, inPitLane) => {
    expect(playerOnPitRoadOrOutOfCar(telemetry, inPitLane)).toBe(true);
  });

  it("refuses on the pit-lane answer `true` alone, whatever the tick reads or with no tick (#1926)", () => {
    expect(playerOnPitRoadOrOutOfCar(ON_TRACK, true)).toBe(true);
    expect(playerOnPitRoadOrOutOfCar({} as TelemetryData, true)).toBe(true);
    expect(playerOnPitRoadOrOutOfCar(null, true)).toBe(true);
  });

  // The raw read is gone (#1926): a tick that reads the pit lane admits while
  // the translator's answer says otherwise, so the answer is the one rule.
  it.each(PIT_LANE_TICKS)(
    "admits a tick reading %s when the pit-lane answer is false or null (#1926)",
    (_name, tick) => {
      expect(playerOnPitRoadOrOutOfCar(tick, false)).toBe(false);
      expect(playerOnPitRoadOrOutOfCar(tick, null)).toBe(false);
    },
  );

  it("refuses out of the car on its own half, whatever the pit-lane answer", () => {
    for (const inPitLane of [false, null]) {
      expect(playerOnPitRoadOrOutOfCar({ ...ON_TRACK, IsOnTrack: false }, inPitLane)).toBe(true);
      expect(playerOnPitRoadOrOutOfCar({ ...ON_TRACK, PlayerTrackSurface: TrkLoc.NotInWorld }, inPitLane)).toBe(true);
    }
  });

  it("reads each out-of-car field on its own — either one is enough, the others missing", () => {
    expect(playerOnPitRoadOrOutOfCar({ IsOnTrack: false } as TelemetryData, null)).toBe(true);
    expect(playerOnPitRoadOrOutOfCar({ PlayerTrackSurface: TrkLoc.NotInWorld } as TelemetryData, null)).toBe(true);
  });

  it("refuses the tow or reset tick, which keeps IsOnTrack true — but a surface it was not given still admits", () => {
    expect(
      playerOnPitRoadOrOutOfCar(
        {
          IsOnTrack: true,
          OnPitRoad: false,
          PlayerTrackSurface: TrkLoc.NotInWorld,
        } as TelemetryData,
        false,
      ),
    ).toBe(true);
    expect(playerOnPitRoadOrOutOfCar({ IsOnTrack: true, OnPitRoad: false } as TelemetryData, false)).toBe(false);
  });
});

describe("lapEnteredPitRoad — the in lap no lap-completed readout speaks for (issue #1722)", () => {
  type Lap = Parameters<typeof lapEnteredPitRoad>[0];

  it("is true for an in lap, an out lap that came back in included", () => {
    expect(lapEnteredPitRoad({ lap: 5, isBest: false, isInLap: true } as Lap)).toBe(true);
    expect(lapEnteredPitRoad({ lap: 5, isBest: false, isOutLap: true, isInLap: true } as Lap)).toBe(true);
  });

  it("is false for an out lap that ended on track, and for a lap that never touched pit road", () => {
    expect(lapEnteredPitRoad({ lap: 5, isBest: false, isOutLap: true } as Lap)).toBe(false);
    expect(lapEnteredPitRoad({ lap: 5, isBest: false } as Lap)).toBe(false);
  });
});

describe("buildPositionReadoutSpeakGate — the one gate every position readout is built on (issue #1722)", () => {
  let telemetry: TelemetryData | null;
  /** The translator's pit-lane answer (`PitCrewDeps.getPlayerInPitLane`, #1926). */
  let inPitLane: boolean | null;

  /** A fire context for the gate; it reads nothing of it but the intro stash's identity. */
  function ctx(): ScenarioContext {
    return { event: null, telemetry: null, data: null, now: Date.now(), vars: {} };
  }

  beforeEach(() => {
    _resetPositionReadoutCooldown();
    telemetry = ON_TRACK;
    inPitLane = false;
  });

  afterEach(() => _resetPositionReadoutCooldown());

  it("admits on track and claims the shared window", () => {
    const gate = buildPositionReadoutSpeakGate(
      () => telemetry,
      () => inPitLane,
    );

    expect(gate.admit(ctx())).toBe(true);
    expect(canAnnouncePosition()).toBe(false);
  });

  it.each(PIT_ROAD_STATES)("refuses on %s WITHOUT claiming the shared window", (_name, state, answer) => {
    const gate = buildPositionReadoutSpeakGate(
      () => telemetry,
      () => inPitLane,
    );

    telemetry = state;
    inPitLane = answer;
    expect(gate.admit(ctx())).toBe(false);
    expect(canAnnouncePosition()).toBe(true);
  });

  it("reads the pit lane from its pit-lane resolver, not from the tick (#1926)", () => {
    const gate = buildPositionReadoutSpeakGate(
      () => telemetry,
      () => inPitLane,
    );

    // A track tick the translator places in the pit lane refuses…
    inPitLane = true;
    expect(gate.admit(ctx())).toBe(false);
    expect(canAnnouncePosition()).toBe(true);

    // …and a pit-lane tick it does not admits.
    telemetry = { ...ON_TRACK, OnPitRoad: true, PlayerTrackSurface: TrkLoc.InPitStall };
    inPitLane = false;
    expect(gate.admit(ctx())).toBe(true);
  });

  it("admits with no telemetry and no pit-lane answer — the default resolvers' answers", () => {
    telemetry = null;
    inPitLane = null;

    expect(
      buildPositionReadoutSpeakGate(
        () => telemetry,
        () => inPitLane,
      ).admit(ctx()),
    ).toBe(true);
  });

  it("asks pit road before the contract's own refusal, and that refusal before the claim", () => {
    const refuses = vi.fn(() => true);
    const gate = buildPositionReadoutSpeakGate(
      () => telemetry,
      () => inPitLane,
      { refuses },
    );

    telemetry = { ...ON_TRACK, OnPitRoad: true };
    inPitLane = true;
    expect(gate.admit(ctx())).toBe(false);
    expect(refuses).not.toHaveBeenCalled();

    telemetry = ON_TRACK;
    inPitLane = false;
    expect(gate.admit(ctx())).toBe(false);
    expect(refuses).toHaveBeenCalledTimes(1);
    expect(canAnnouncePosition()).toBe(true);
  });

  it("claims nothing for a fire the contract says takes no part in the window, and still refuses it on pit road", () => {
    const gate = buildPositionReadoutSpeakGate(
      () => telemetry,
      () => inPitLane,
      { description: "No window.", window: () => "none" },
    );

    expect(gate.admit(ctx())).toBe(true);
    expect(canAnnouncePosition()).toBe(true);

    telemetry = { ...ON_TRACK, PlayerTrackSurface: TrkLoc.InPitStall };
    inPitLane = true;
    expect(gate.admit(ctx())).toBe(false);
  });

  it("publishes the pit-road clause and the shared window as one sentence by default", () => {
    const { description } = buildPositionReadoutSpeakGate(
      () => null,
      () => null,
    );

    expect(description).toBe(
      "The driver is in the car and off pit road, and no other position readout has spoken in the last twenty seconds; speaking this one starts that window.",
    );
    expect(description.startsWith(POSITION_READOUT_PIT_ROAD_CLAUSE)).toBe(true);
    expect(description).toContain(lowerFirst(POSITION_READOUT_SPEAK_GATE_DESCRIPTION));
  });
});

// ─── The numbered window, the stash and the gate's modes (issue #1861) ─────

/** A fresh fire context; the stash keys on its identity, the vars read its `now`. */
function fireCtx(now = Date.now()): ScenarioContext {
  return { event: null, telemetry: null, data: null, now, vars: {} };
}

/** The window's two values, as the Telemetry Snapshot reads them. */
function windowState(): { at: number; position: number | null } {
  const state = readPositionReadoutDebugState();

  return { at: state.lastPositionAnnouncedAt, position: state.lastPositionAnnouncedPosition };
}

/**
 * The two readout vars, registered against a live position the test sets —
 * the same resolvers the engine calls during an expansion, called by hand.
 */
function readoutVars(getLive: () => LivePosition | null): {
  intro: (ctx: ScenarioContext) => unknown;
  number: (ctx: ScenarioContext) => unknown;
} {
  const vars = new Map<string, (ctx: ScenarioContext) => unknown>();

  registerPositionReadoutVocabulary({ defineVar: (name, resolver) => void vars.set(name, resolver) }, getLive);

  const intro = vars.get("positionReadout.intro");
  const number = vars.get("positionReadout.number");

  if (!intro || !number) throw new Error("the readout vars were not registered");

  return { intro, number };
}

describe("the shared window records a time and a number (issue #1861)", () => {
  const T0 = 1_000_000;

  beforeEach(() => _resetPositionReadoutCooldown());
  afterEach(() => _resetPositionReadoutCooldown());

  it("a claim records its time and number; one refused inside twenty seconds keeps them; one at twenty seconds records its own", () => {
    expect(tryClaimPositionAnnouncement(T0, 6)).toBe(true);
    expect(windowState()).toEqual({ at: T0, position: 6 });

    expect(tryClaimPositionAnnouncement(T0 + 5000, 4)).toBe(false);
    expect(windowState()).toEqual({ at: T0, position: 6 });

    expect(tryClaimPositionAnnouncement(T0 + POSITION_READOUT_COOLDOWN_MS, 4)).toBe(true);
    expect(windowState()).toEqual({ at: T0 + POSITION_READOUT_COOLDOWN_MS, position: 4 });
  });

  it("a claim with no number records null — a line that stated none the code could see", () => {
    expect(tryClaimPositionAnnouncement(T0, null)).toBe(true);
    expect(windowState()).toEqual({ at: T0, position: null });
    expect(canAnnouncePosition(T0 + 1000)).toBe(false);
  });

  it("a stamp records its time and number with the window free", () => {
    stampPositionAnnouncement(T0, 7);

    expect(windowState()).toEqual({ at: T0, position: 7 });
  });

  it("a stamp records over a window another line holds, and the readouts in the next twenty seconds defer to it", () => {
    expect(tryClaimPositionAnnouncement(T0, 6)).toBe(true);

    stampPositionAnnouncement(T0 + 5000, 7);
    expect(windowState()).toEqual({ at: T0 + 5000, position: 7 });

    // Five seconds after the stamp: held.
    expect(tryClaimPositionAnnouncement(T0 + 10_000, 5)).toBe(false);
    expect(windowState()).toEqual({ at: T0 + 5000, position: 7 });

    // Twenty seconds after the claim it replaced: still held, by the stamp.
    expect(tryClaimPositionAnnouncement(T0 + POSITION_READOUT_COOLDOWN_MS, 5)).toBe(false);

    expect(tryClaimPositionAnnouncement(T0 + 5000 + POSITION_READOUT_COOLDOWN_MS, 5)).toBe(true);
    expect(windowState()).toEqual({ at: T0 + 5000 + POSITION_READOUT_COOLDOWN_MS, position: 5 });
  });

  it("reads time 0 and number null before any claim, and again after the reset", () => {
    expect(windowState()).toEqual({ at: 0, position: null });

    tryClaimPositionAnnouncement(T0, 6);
    stashSpokenPosition(fireCtx(), 4);
    _resetPositionReadoutCooldown();

    expect(windowState()).toEqual({ at: 0, position: null });
    expect(readPositionReadoutDebugState().pendingPosition).toBeNull();
    expect(canAnnouncePosition(T0)).toBe(true);
  });

  it("the Snapshot reports the window's number and the stash's, without the fire's context", () => {
    tryClaimPositionAnnouncement(T0, 6);
    stashSpokenPosition(fireCtx(), 4);

    const state = readPositionReadoutDebugState();

    expect(state).toEqual({
      lastPositionAnnouncedAt: T0,
      lastPositionAnnouncedPosition: 6,
      lastIntroAt: 0,
      lastSpokenPosition: 0,
      pendingIntro: null,
      pendingPosition: 4,
    });
    expect(state).not.toHaveProperty("ctx");
  });
});

describe("the per-fire stash — one record, two writers, one taker (issue #1861)", () => {
  let live: LivePosition | null;
  let vars: ReturnType<typeof readoutVars>;

  beforeEach(() => {
    _resetPositionReadoutCooldown();
    live = { position: 6, classPosition: 6, isMultiClass: false };
    vars = readoutVars(() => live);
  });

  afterEach(() => _resetPositionReadoutCooldown());

  it("intro then number for one fire leaves one record with both halves", () => {
    const ctx = fireCtx(9000);

    vars.intro(ctx);
    vars.number(ctx);

    expect(takeReadoutStash(ctx)).toEqual({ intro: { spokeIntro: true, position: 6, at: 9000 }, position: 6 });
  });

  it("number then intro for one fire leaves the same record — the order the resolvers run in does not matter", () => {
    const ctx = fireCtx(9000);

    vars.number(ctx);
    vars.intro(ctx);

    expect(takeReadoutStash(ctx)).toEqual({ intro: { spokeIntro: true, position: 6, at: 9000 }, position: 6 });
  });

  it("a write for another fire replaces the record whole — the orphan an aborted expansion left is dropped", () => {
    const aborted = fireCtx(9000);
    const next = fireCtx(9500);

    vars.intro(aborted);
    vars.number(aborted);
    stashSpokenPosition(next, 7);

    expect(readPositionReadoutDebugState().pendingIntro).toBeNull();
    expect(takeReadoutStash(next)).toEqual({ intro: null, position: 7 });
  });

  it("takeReadoutStash clears the slot: a second take, or one by another fire, finds both halves null", () => {
    const ctx = fireCtx();

    vars.intro(ctx);
    vars.number(ctx);
    expect(takeReadoutStash(ctx).position).toBe(6);
    expect(takeReadoutStash(ctx)).toEqual({ intro: null, position: null });

    // Another fire's take finds nothing of this one's, and clears it anyway.
    const orphaned = fireCtx();

    vars.number(orphaned);
    expect(takeReadoutStash(fireCtx())).toEqual({ intro: null, position: null });
    expect(readPositionReadoutDebugState().pendingPosition).toBeNull();
    expect(takeReadoutStash(orphaned)).toEqual({ intro: null, position: null });
  });

  it("positionReadout.number stashes the number exactly when it returns a pool reference", () => {
    expect(vars.number(fireCtx())).not.toBeNull();
    expect(readPositionReadoutDebugState().pendingPosition).toBe(6);

    _resetPositionReadoutCooldown();

    for (const unknown of [null, { position: 0, classPosition: 0, isMultiClass: false }]) {
      live = unknown;

      expect(vars.number(fireCtx())).toBeNull();
      expect(readPositionReadoutDebugState().pendingPosition).toBeNull();
    }
  });

  it("positionReadout.number stashes the spoken projection — the class position in a multi-class race", () => {
    live = { position: 14, classPosition: 3, isMultiClass: true };

    const ctx = fireCtx();

    vars.number(ctx);

    expect(takeReadoutStash(ctx).position).toBe(3);
  });

  it("positionReadout.number stashes a number past the voice's clips — the expansion's abort leaves an orphan the next gate refuses", () => {
    // The var resolves a reference whatever the voice ships (the manifest
    // check is the engine's), so the stash holds 65; the expansion then
    // aborts, and the next fire's take finds nothing of it (decision 3).
    live = { position: 65, classPosition: 65, isMultiClass: false };

    expect(vars.number(fireCtx())).not.toBeNull();
    expect(readPositionReadoutDebugState().pendingPosition).toBe(65);
    expect(takeReadoutStash(fireCtx())).toEqual({ intro: null, position: null });
  });
});

describe("buildPositionReadoutSpeakGate — the window by mode (issue #1861)", () => {
  const NOW = 2_000_000;

  let telemetry: TelemetryData | null;
  /** The translator's pit-lane answer (#1926). */
  let inPitLane: boolean | null;
  let live: LivePosition | null;
  let vars: ReturnType<typeof readoutVars>;

  /** One fire's expansion: the intro and number vars resolve for its context. */
  function expanded(): ScenarioContext {
    const ctx = fireCtx();

    vars.intro(ctx);
    vars.number(ctx);

    return ctx;
  }

  /** A gate in `mode`, built the way a contract that names one must be: with its own sentence. */
  function gateIn(mode: PositionWindowMode, refuses?: (ctx: ScenarioContext) => boolean): SpeakGate {
    return buildPositionReadoutSpeakGate(
      () => telemetry,
      () => inPitLane,
      {
        description: `Window: ${mode}.`,
        window: () => mode,
        refuses,
      },
    );
  }

  /** Another line took the window five seconds ago, at P3. */
  function windowHeld(): void {
    expect(tryClaimPositionAnnouncement(NOW - 5000, 3)).toBe(true);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    _resetPositionReadoutCooldown();
    telemetry = ON_TRACK;
    inPitLane = false;
    live = { position: 6, classPosition: 6, isMultiClass: false };
    vars = readoutVars(() => live);
  });

  afterEach(() => {
    _resetPositionReadoutCooldown();
    vi.useRealTimers();
  });

  describe('"claim" — the default', () => {
    it("claims with the stashed number and commits the intro", () => {
      expect(
        buildPositionReadoutSpeakGate(
          () => telemetry,
          () => inPitLane,
        ).admit(expanded()),
      ).toBe(true);

      expect(windowState()).toEqual({ at: NOW, position: 6 });
      expect(readPositionReadoutDebugState()).toMatchObject({ lastSpokenPosition: 6, lastIntroAt: NOW });
    });

    it("an explicit claim behaves exactly like the default", () => {
      expect(gateIn("claim").admit(expanded())).toBe(true);

      expect(windowState()).toEqual({ at: NOW, position: 6 });
    });

    it("refuses while the window is held, records nothing, commits no intro and leaves no stash", () => {
      windowHeld();

      expect(
        buildPositionReadoutSpeakGate(
          () => telemetry,
          () => inPitLane,
        ).admit(expanded()),
      ).toBe(false);

      expect(windowState()).toEqual({ at: NOW - 5000, position: 3 });
      expect(readPositionReadoutDebugState()).toMatchObject({
        lastSpokenPosition: 0,
        pendingIntro: null,
        pendingPosition: null,
      });
    });

    it("with no stashed number still claims, and records null — no readout's admission changes", () => {
      expect(
        buildPositionReadoutSpeakGate(
          () => telemetry,
          () => inPitLane,
        ).admit(fireCtx()),
      ).toBe(true);

      expect(windowState()).toEqual({ at: NOW, position: null });
      expect(canAnnouncePosition()).toBe(false);
    });
  });

  describe('"stamp"', () => {
    it("admits over a held window and records the stashed number and the time", () => {
      windowHeld();

      expect(gateIn("stamp").admit(expanded())).toBe(true);

      expect(windowState()).toEqual({ at: NOW, position: 6 });
    });

    it("with no stashed number admits and leaves both values exactly as they were — held or free", () => {
      windowHeld();

      expect(gateIn("stamp").admit(fireCtx())).toBe(true);
      expect(windowState()).toEqual({ at: NOW - 5000, position: 3 });

      _resetPositionReadoutCooldown();

      expect(gateIn("stamp").admit(fireCtx())).toBe(true);
      expect(windowState()).toEqual({ at: 0, position: null });
    });
  });

  describe('"none"', () => {
    it("admits over a held window and records nothing", () => {
      windowHeld();

      expect(gateIn("none").admit(expanded())).toBe(true);

      expect(windowState()).toEqual({ at: NOW - 5000, position: 3 });
    });

    it("admits over a free window and leaves it free", () => {
      expect(gateIn("none").admit(expanded())).toBe(true);

      expect(windowState()).toEqual({ at: 0, position: null });
      expect(canAnnouncePosition()).toBe(true);
    });
  });

  describe.each<PositionWindowMode>(["claim", "stamp", "none"])('in every mode — "%s"', (mode) => {
    const NOTHING_RECORDED = { lastSpokenPosition: 0, lastIntroAt: 0, pendingIntro: null, pendingPosition: null };

    it("commits the intro half on admission", () => {
      expect(gateIn(mode).admit(expanded())).toBe(true);

      expect(readPositionReadoutDebugState()).toMatchObject({ lastSpokenPosition: 6, lastIntroAt: NOW });
    });

    it("a pit-road refusal records nothing, commits nothing and clears the stash", () => {
      telemetry = { ...ON_TRACK, OnPitRoad: true };
      inPitLane = true;

      expect(gateIn(mode).admit(expanded())).toBe(false);

      expect(windowState()).toEqual({ at: 0, position: null });
      expect(readPositionReadoutDebugState()).toMatchObject(NOTHING_RECORDED);
    });

    it("the contract's own refusal records nothing, commits nothing and clears the stash", () => {
      expect(gateIn(mode, () => true).admit(expanded())).toBe(false);

      expect(windowState()).toEqual({ at: 0, position: null });
      expect(readPositionReadoutDebugState()).toMatchObject(NOTHING_RECORDED);
    });

    it("asks the mode only once both refusals have passed, of the fire it is admitting", () => {
      const window = vi.fn((_ctx: ScenarioContext): PositionWindowMode => mode);
      const refused = fireCtx();
      const gate = buildPositionReadoutSpeakGate(
        () => telemetry,
        () => inPitLane,
        {
          description: "Asked.",
          window,
          refuses: (ctx) => ctx === refused,
        },
      );

      telemetry = { ...ON_TRACK, OnPitRoad: true };
      inPitLane = true;
      expect(gate.admit(fireCtx())).toBe(false);

      telemetry = ON_TRACK;
      inPitLane = false;
      expect(gate.admit(refused)).toBe(false);
      expect(window).not.toHaveBeenCalled();

      const ctx = expanded();

      expect(gate.admit(ctx)).toBe(true);
      expect(window).toHaveBeenCalledTimes(1);
      expect(window).toHaveBeenCalledWith(ctx);
    });
  });

  it("a window mode needs its own sentence, since the default describes a claim (type level)", () => {
    const none = (): null => null;
    // @ts-expect-error — `window` requires `description`
    const unstated = buildPositionReadoutSpeakGate(none, none, { window: () => "stamp" });
    const stated = buildPositionReadoutSpeakGate(none, none, { window: () => "stamp", description: "Stamps." });

    expect(unstated.description).toContain("twenty seconds");
    expect(stated.description).toBe("Stamps.");
  });
});

describe("shouldSpeakIntro — bare vs full intro (#603)", () => {
  beforeEach(() => _resetPositionReadoutCooldown());

  const T0 = 1_000_000;

  /**
   * The production pair since #1138: the pure decision runs during expansion,
   * the record is committed by the contract's speak-time gate for a readout
   * that goes on to play. Composed here so one assertion still reads as "does
   * this readout speak its lead-in, and does it become the one the next
   * readout measures from".
   */
  function speakIntro(position: number, now: number): boolean {
    const spokeIntro = shouldSpeakIntro(position, now);

    commitIntroDecision({ spokeIntro, position, at: now });

    return spokeIntro;
  }

  it("speaks the full intro on the first readout", () => {
    expect(speakIntro(5, T0)).toBe(true);
  });

  it("is pure: deciding twice does not record the readout (issue #1138)", () => {
    // The `where:`-never-claims rule one step later. A readout that decides
    // and is then refused at its gate — or aborted at expansion — must leave
    // the next one's decision exactly as it found it.
    expect(shouldSpeakIntro(5, T0)).toBe(true);
    expect(shouldSpeakIntro(4, T0 + 1000)).toBe(true); // still nothing recorded → still the first
  });

  it("drops the intro for a ≤1-position move within the cooldown window", () => {
    expect(speakIntro(5, T0)).toBe(true);
    expect(speakIntro(4, T0 + 1000)).toBe(false); // delta 1, inside 30 s → bare
    expect(speakIntro(4, T0 + 2000)).toBe(false); // same position → bare
  });

  it("restores the full intro once the cooldown elapses", () => {
    expect(speakIntro(5, T0)).toBe(true);
    expect(speakIntro(4, T0 + INTRO_COOLDOWN_MS)).toBe(true);
  });

  it("always uses the full intro for a move of more than one position, even inside the window", () => {
    expect(speakIntro(5, T0)).toBe(true);
    expect(speakIntro(2, T0 + 1000)).toBe(true); // delta 3 > 1 → full
  });

  it("a bare readout still becomes the position the next one measures from", () => {
    // A committed decision records the position whether or not the lead-in
    // was spoken — the 30 s window is only re-armed by an intro.
    expect(speakIntro(5, T0)).toBe(true);
    expect(speakIntro(4, T0 + 1000)).toBe(false); // bare, records P4
    expect(speakIntro(2, T0 + 2000)).toBe(true); // |2 - 4| > 1 → full again
  });
});

// ─── The two readout contracts through the real script (issue #1065) ────────

const mockLogger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  createScope: vi.fn(),
  withLevel: vi.fn(),
};

function createMockBus(): IEventBus & {
  publishEvent: <T extends SimEventName>(name: T, data: SimEventMap[T]["data"]) => void;
} {
  const handlers = new Map<SimEventName, Set<(e: SimEventOf<SimEventName>) => void>>();

  return {
    subscribe: <T extends SimEventName>(name: T, handler: (e: SimEventOf<T>) => void) => {
      let set = handlers.get(name);

      if (!set) {
        set = new Set();
        handlers.set(name, set);
      }

      set.add(handler as (e: SimEventOf<SimEventName>) => void);

      return () => {
        handlers.get(name)?.delete(handler as (e: SimEventOf<SimEventName>) => void);
      };
    },
    unsubscribe: <T extends SimEventName>(name: T, handler: (e: SimEventOf<T>) => void) => {
      handlers.get(name)?.delete(handler as (e: SimEventOf<SimEventName>) => void);
    },
    publish: (event: SimEventOf<SimEventName>) => {
      for (const handler of Array.from(handlers.get(event.event as SimEventName) ?? [])) handler(event);
    },
    publishEvent<T extends SimEventName>(name: T, data: SimEventMap[T]["data"]) {
      this.publish({
        event: name,
        timestamp: Date.now(),
        telemetry: null,
        data: data as never,
      } as SimEventOf<SimEventName>);
    },
  };
}

function flush(audio: FakeAudio, iterations = 20): void {
  for (let i = 0; i < iterations; i++) {
    audio._triggerChannelEnd(AudioChannel.Voice);
    audio._triggerChannelEnd(AudioChannel.SFX);
  }
}

const VOICE = "luca";

const manifest: AudioAssetsManifest = {
  clips: [
    "sfx/IRD-tick-open.mp3",
    "sfx/IRD-tick-close.mp3",
    "sfx/IRD-ambient-pit.mp3",
    // The stand-in line the deferral tests park on the Voice bus.
    "test/blocker.mp3",
    `voice/${VOICE}/position-intro-worse/currently-01.mp3`,
    ...Array.from({ length: 64 }, (_, i) => `voice/${VOICE}/position-number/${i + 1}.mp3`),
  ],
  ambientLoop: "sfx/IRD-ambient-pit.mp3",
  ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
};

const SCRIPT = defaultScript as CalloutScript;

/** The bundled script narrowed to the two readout entries (F7-trap i). */
const READOUT_SCRIPT: CalloutScript = {
  ...SCRIPT,
  scenarios: Object.fromEntries(OVERTAKE_POSITION_SCENARIO_IDS.map((id) => [id, SCRIPT.scenarios[id]])),
  fragments: frameFragments(SCRIPT),
};

const MANIFEST = manifestJson as AudioAssetsManifest;
const BUNDLED_VOICE = "default";

describe("the overtake position readouts through the real script (issue #1065)", () => {
  let bus: ReturnType<typeof createMockBus>;
  let audio: FakeAudio;
  let engine: IScenarioEngine;
  let live: LivePosition | null;
  /** The player's live tick the readouts' pit-road check reads (issue #1722). */
  let telemetry: TelemetryData | null;
  /** The translator's pit-lane answer (#1926). */
  let inPitLane: boolean | null;

  function voicePaths(): string[] {
    return audio._played.filter((p) => p.channel === AudioChannel.Voice).map((p) => p.path);
  }

  /** Publish the gain WITHOUT draining the bus — for the deferral tests. */
  function publishGained(position: number): void {
    bus.publishEvent("overtake.completed", {
      carIdx: 0,
      sustained: 3000,
      position,
      previousPosition: position + 1,
      isLeader: false,
    } as never);
  }

  function fireGained(position: number): void {
    publishGained(position);
    flush(audio);
  }

  /**
   * The pre-#1064 closures' shape: the intro is a REQUIRED step, so a readout
   * whose intro resolves to nothing aborts the whole expansion (issue #835).
   */
  function useRequiredIntroScript(): void {
    engine.setScripts(
      new Map([
        [
          VOICE,
          {
            ...READOUT_SCRIPT,
            scenarios: Object.fromEntries(
              OVERTAKE_POSITION_SCENARIO_IDS.map((id) => [
                id,
                { sequence: ["{{positionReadout.intro}}", "{{positionReadout.number}}"] },
              ]),
            ),
          },
        ],
      ]),
    );
  }

  /** A NORMAL-weight line already on the Voice bus, so a CHATTER readout defers behind it. */
  function startBlocker(): void {
    engine.defineScenario({
      id: "test.blocker",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: WEIGHT.NORMAL,
      frame: NO_FRAME,
      sequence: ["test/blocker.mp3"],
    });
    engine.fire("test.blocker");
  }

  function fireLost(position: number): void {
    bus.publishEvent("overtake.lost", {
      carIdx: 0,
      sustained: 3000,
      position,
      previousPosition: position - 1,
    } as never);
    flush(audio);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    _resetPositionReadoutCooldown();
    live = { position: 5, classPosition: 5, isMultiClass: false };
    telemetry = ON_TRACK;
    inPitLane = false;
    bus = createMockBus();
    audio = createFakeAudio();
    engine = initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => VOICE);
    // The production order (`registerPitCrew`): vocabulary, contracts, script.
    registerPositionReadoutVocabulary(engine, () => live);
    engine.defineContract(
      buildOvertakeGainedPositionContract(
        () => live,
        () => false,
        () => PERMISSIVE_OVERTAKE_GATE,
        () => telemetry,
        () => inPitLane,
      ),
    );
    engine.defineContract(
      buildOvertakeLostPositionContract(
        () => live,
        () => false,
        () => PERMISSIVE_OVERTAKE_GATE,
        () => telemetry,
        () => inPitLane,
      ),
    );
    engine.setScripts(new Map([[VOICE, READOUT_SCRIPT]]));
  });

  afterEach(() => {
    _resetAudioScenarios();
    _resetPositionReadoutCooldown();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it("the first readout speaks the full intro and the LIVE position, inside the radio frame", () => {
    live = { position: 3, classPosition: 3, isMultiClass: false };
    fireGained(5);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/position-intro-worse/currently-01.mp3`,
      `voice/${VOICE}/position-number/3.mp3`,
    ]);
    expect(audio._played.map((p) => p.path)[0]).toBe("sfx/IRD-tick-open.mp3");
  });

  it("a second readout inside the intro window that moved one place speaks the BARE number — the #603 form, optional lead-in (issue #1065)", () => {
    fireGained(5);
    audio._played.length = 0;

    // Past the shared 20 s position cooldown, inside the 30 s intro window.
    vi.advanceTimersByTime(POSITION_READOUT_COOLDOWN_MS + 1000);
    live = { position: 4, classPosition: 4, isMultiClass: false };
    fireGained(4);

    expect(voicePaths()).toEqual([`voice/${VOICE}/position-number/4.mp3`]);
  });

  it("positive control: with the intro REQUIRED — the closures' shape since #835 — the same in-window readout is silent", () => {
    useRequiredIntroScript();

    fireGained(5);
    expect(voicePaths()).toHaveLength(2);
    audio._played.length = 0;

    vi.advanceTimersByTime(POSITION_READOUT_COOLDOWN_MS + 1000);
    live = { position: 4, classPosition: 4, isMultiClass: false };
    fireGained(4);

    // A null required var aborts the whole expansion (issue #835) — nothing
    // plays. This is what the bundled script's optional clause exists to
    // avoid. Until #1137 the abort also burned the shared cooldown, which the
    // `where:` had already claimed; the test below is what pins that gone.
    expect(voicePaths()).toEqual([]);
  });

  it("an aborted expansion leaves the shared position cooldown unclaimed — the next genuine readout still speaks (issue #1137)", () => {
    // Same setup as the positive control above: the intro is REQUIRED and
    // resolves to nothing, so the expansion aborts. The claim is the
    // speak-time gate's now, and an aborting expansion never reaches it.
    useRequiredIntroScript();

    fireGained(5);
    expect(voicePaths()).toHaveLength(2);
    audio._played.length = 0;

    // Past the shared window, inside the intro window, a one-place move: the
    // intro resolves to nothing and the whole readout aborts.
    vi.advanceTimersByTime(POSITION_READOUT_COOLDOWN_MS + 1000);
    live = { position: 4, classPosition: 4, isMultiClass: false };
    fireGained(4);

    expect(voicePaths()).toEqual([]);
    expect(canAnnouncePosition()).toBe(true);

    // A second later — deep inside the twenty seconds the aborted fire used to
    // burn — a readout the script CAN expand (a move of more than one place
    // keeps the intro) still speaks.
    audio._played.length = 0;
    vi.advanceTimersByTime(1000);
    live = { position: 2, classPosition: 2, isMultiClass: false };
    fireLost(2);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/position-intro-worse/currently-01.mp3`,
      `voice/${VOICE}/position-number/2.mp3`,
    ]);
  });

  it("a readout deferred behind a busier line claims the shared window only when it finally speaks (issue #1137)", () => {
    startBlocker();
    publishGained(5);

    // `where:` passed and the fire is waiting for the bus — nothing is claimed
    // yet, because the claim now happens at the speak-time gate.
    expect(canAnnouncePosition()).toBe(true);

    flush(audio);

    expect(voicePaths()).toEqual([
      "test/blocker.mp3",
      `voice/${VOICE}/position-intro-worse/currently-01.mp3`,
      `voice/${VOICE}/position-number/5.mp3`,
    ]);
    expect(canAnnouncePosition()).toBe(false);
  });

  it("a readout whose window another trigger took while it waited is refused at its gate, and cuts nothing (issue #1137)", () => {
    startBlocker();
    publishGained(5);

    // Another trigger's readout (a lap-completed one, in production) speaks
    // while this one waits behind the busier line, taking the shared window.
    expect(tryClaimPositionAnnouncement(Date.now(), 3)).toBe(true);

    flush(audio);

    // The deferred readout replays, re-expands, and is refused at its gate —
    // the position is never spoken twice (issue #651) — while the line that
    // was in flight played through untouched.
    expect(voicePaths()).toEqual(["test/blocker.mp3"]);
  });

  it("a readout refused at its gate stamps no intro tracker — the next accepted one still speaks the lead-in (issue #1138)", () => {
    // The refused readout's expansion resolved the intro var and DECIDED to
    // speak the lead-in; it must not record that, because nobody heard it.
    // Recording it made the next accepted readout — within the 30 s intro
    // window, one place away — speak a bare number with no "We're currently".
    startBlocker();
    publishGained(5);
    expect(tryClaimPositionAnnouncement(Date.now(), 3)).toBe(true); // another trigger takes the window
    flush(audio);

    expect(voicePaths()).toEqual(["test/blocker.mp3"]);

    // The shared window frees up; the intro window has NOT, and the move is
    // one place — exactly the conditions under which a stamped tracker would
    // drop the lead-in.
    audio._played.length = 0;
    vi.advanceTimersByTime(POSITION_READOUT_COOLDOWN_MS);
    live = { position: 4, classPosition: 4, isMultiClass: false };
    fireGained(4);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/position-intro-worse/currently-01.mp3`,
      `voice/${VOICE}/position-number/4.mp3`,
    ]);
  });

  it("an admitted gained or lost readout leaves the window at the live number it spoke (issue #1861)", () => {
    live = { position: 6, classPosition: 6, isMultiClass: false };
    fireGained(6);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/position-intro-worse/currently-01.mp3`,
      `voice/${VOICE}/position-number/6.mp3`,
    ]);
    expect(readPositionReadoutDebugState()).toMatchObject({
      lastPositionAnnouncedAt: Date.now(),
      lastPositionAnnouncedPosition: 6,
      pendingPosition: null,
    });

    vi.advanceTimersByTime(POSITION_READOUT_COOLDOWN_MS);
    live = { position: 7, classPosition: 7, isMultiClass: false };
    fireLost(7);

    expect(readPositionReadoutDebugState()).toMatchObject({
      lastPositionAnnouncedAt: Date.now(),
      lastPositionAnnouncedPosition: 7,
      pendingPosition: null,
    });
  });

  it("a readout admitted, cut and replayed whole records the window once, at its first admission (issue #1861)", () => {
    // The replay re-expands and its number var stashes again. A fire that
    // already passed its gate is asked `readmit`, which takes that stash and
    // records nothing — the window keeps the number and time of the first
    // admission.
    engine.defineScenario({
      id: "test.cutter",
      channel: AudioChannel.Voice,
      bus: AudioBus.Voice,
      weight: WEIGHT.CRITICAL,
      interrupt: true,
      frame: NO_FRAME,
      sequence: ["test/blocker.mp3"],
    });

    const admittedAt = Date.now();

    publishGained(5); // admitted at once on the idle bus: the window records P5
    expect(readPositionReadoutDebugState()).toMatchObject({
      lastPositionAnnouncedAt: admittedAt,
      lastPositionAnnouncedPosition: 5,
    });

    engine.fire("test.cutter"); // cuts the readout; it is stashed for a whole replay
    vi.advanceTimersByTime(2000);
    live = { position: 4, classPosition: 4, isMultiClass: false };
    flush(audio); // the cutter plays
    vi.advanceTimersByTime(CUT_REPLAY.quietMs);
    flush(audio); // after a quiet moment the readout replays whole and says the live P4

    expect(voicePaths()).toContain("test/blocker.mp3");
    expect(voicePaths().at(-1)).toBe(`voice/${VOICE}/position-number/4.mp3`);
    expect(readPositionReadoutDebugState()).toMatchObject({
      lastPositionAnnouncedAt: admittedAt,
      lastPositionAnnouncedPosition: 5,
      pendingPosition: null,
    });

    // The replay's 4 is never recorded.
    vi.advanceTimersByTime(POSITION_READOUT_COOLDOWN_MS);
    live = { position: 3, classPosition: 3, isMultiClass: false };
    fireLost(3);

    expect(readPositionReadoutDebugState()).toMatchObject({
      lastPositionAnnouncedAt: Date.now(),
      lastPositionAnnouncedPosition: 3,
      pendingPosition: null,
    });
  });

  it("a readout that was cut stays silent once the car is in the pit lane, or was heard (issue #2157)", () => {
    let inPitLane = false;
    const { readmit } = buildPositionReadoutSpeakGate(
      () => ({ IsOnTrack: true, PlayerTrackSurface: TrkLoc.OnTrack }) as never,
      () => inPitLane,
    );
    const ctx = { event: null, now: 0 } as never;

    expect(readmit?.(ctx, false)).toBe(true);
    expect(readmit?.(ctx, true)).toBe(false);
    inPitLane = true;
    expect(readmit?.(ctx, false)).toBe(false);
  });

  it("a readout that is lost unheard gives its turn back, unless another line took one since (issue #1995)", () => {
    const gate = buildPositionReadoutSpeakGate(
      () => ({ IsOnTrack: true, PlayerTrackSurface: TrkLoc.OnTrack }) as never,
      () => false,
      { description: "test", window: () => "stamp", givesTurnBack: true },
    );
    const lineOf = (position: number): ScenarioContext => {
      const ctx = { event: { data: {} }, now: 0, vars: {} } as unknown as ScenarioContext;

      stashSpokenPosition(ctx, position);

      return ctx;
    };
    const [first, second] = [lineOf(5), lineOf(4)];

    stashSpokenPosition(first, 5);
    gate.admit(first);
    expect(canAnnouncePosition()).toBe(false);
    gate.release?.(first.event);
    expect(canAnnouncePosition()).toBe(true);

    stashSpokenPosition(first, 5);
    gate.admit(first);
    stashSpokenPosition(second, 4);
    gate.admit(second);
    gate.release?.(first.event);
    expect(readPositionReadoutDebugState().lastPositionAnnouncedPosition).toBe(4);
  });

  it("a readout whose expansion aborts stamps no intro tracker either (issues #835/#1138)", () => {
    // The intro var resolves (and decides) before the number var aborts the
    // whole callout — P65 is past the clips this voice ships. Nothing was
    // heard, so nothing is recorded: the same rule as the refused gate,
    // reached one step earlier.
    live = { position: 65, classPosition: 65, isMultiClass: false };
    fireGained(65);

    expect(voicePaths()).toEqual([]);

    // One place away, inside the intro window: a tracker left by the aborted
    // expansion would drop this readout's lead-in.
    audio._played.length = 0;
    vi.advanceTimersByTime(POSITION_READOUT_COOLDOWN_MS);
    live = { position: 64, classPosition: 64, isMultiClass: false };
    fireGained(64);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/position-intro-worse/currently-01.mp3`,
      `voice/${VOICE}/position-number/64.mp3`,
    ]);
  });

  it("a second readout inside the window that jumped more than one place keeps the full intro", () => {
    fireGained(5);
    audio._played.length = 0;

    vi.advanceTimersByTime(POSITION_READOUT_COOLDOWN_MS + 1000);
    live = { position: 2, classPosition: 2, isMultiClass: false };
    fireLost(2);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/position-intro-worse/currently-01.mp3`,
      `voice/${VOICE}/position-number/2.mp3`,
    ]);
  });

  it("restores the full intro once the intro window has elapsed", () => {
    fireGained(5);
    audio._played.length = 0;

    vi.advanceTimersByTime(INTRO_COOLDOWN_MS);
    live = { position: 4, classPosition: 4, isMultiClass: false };
    fireGained(4);

    expect(voicePaths()).toEqual([
      `voice/${VOICE}/position-intro-worse/currently-01.mp3`,
      `voice/${VOICE}/position-number/4.mp3`,
    ]);
  });

  it("stays silent as a whole when the live position has no clip — never a bare intro (issue #835)", () => {
    live = { position: 99, classPosition: 99, isMultiClass: false };
    fireGained(99);

    expect(voicePaths()).toEqual([]);
  });

  it("keeps every scheduling field verbatim on both contracts and carries no sequence", () => {
    for (const c of [buildOvertakeGainedPositionContract(() => null), buildOvertakeLostPositionContract(() => null)]) {
      expect("sequence" in c).toBe(false);
      expect(c.channel).toBe(AudioChannel.Voice);
      expect(c.bus).toBe(AudioBus.Voice);
      expect(c.base).toBe("voice/{voice}");
      expect(c.weight).toBe(WEIGHT.CHATTER);
      expect(c.queueable).toBe(true);
      expect(c.family).toBe("position-readout");
      expect(c.frame).toBeUndefined();
      // The shared-cooldown claim is a speak-time gate since #1137, described
      // for the pack author reading a readout that sometimes says nothing.
      expect(c.speakGate?.description).toContain("twenty seconds");
    }

    expect(buildOvertakeGainedPositionContract(() => null).when?.event).toBe("overtake.completed");
    expect(buildOvertakeLostPositionContract(() => null).when?.event).toBe("overtake.lost");
  });

  it("publishes the intro and number vars with descriptions naming their groups, and nothing else", () => {
    const { vars, conds, cases } = engine.vocabulary();
    const readoutVars = vars.filter((v) => v.name.startsWith("positionReadout."));

    expect(readoutVars.map((v) => v.name)).toEqual(["positionReadout.intro", "positionReadout.number"]);
    expect(readoutVars.find((v) => v.name === "positionReadout.intro")?.description).toContain("position-intro-worse");
    expect(readoutVars.find((v) => v.name === "positionReadout.number")?.description).toContain("position-number");
    expect(conds.filter((c) => c.name.startsWith("positionReadout."))).toEqual([]);
    expect(cases.filter((c) => c.name.startsWith("positionReadout."))).toEqual([]);
  });

  it("scripts both readouts with a comment, a harness route, an In-sim route and a sequence", () => {
    for (const id of OVERTAKE_POSITION_SCENARIO_IDS) {
      const entry = SCRIPT.scenarios[id];

      expect(entry, `no script entry for ${id}`).toBeDefined();
      expect(entry.comment?.length ?? 0, `${id}: comment`).toBeGreaterThan(0);
      // The gained readout is heard on the two retirement buttons, which seed a race order (#1874).
      expect(entry.test, `${id}: test`).toMatch(
        id === "pit-crew.overtake-gained-position" ? /^Harness → Overtakes → / : /^Harness: mute/,
      );
      expect(entry.test, `${id}: test`).toContain("In-sim:");
      expect(entry.skip).toBeUndefined();
      expect(entry.sequence).toEqual([{ optional: ["{{positionReadout.intro}}"] }, "{{positionReadout.number}}"]);
    }
  });

  it("references only the two vars this family registers and no pool — every clip reaches the script through a var", () => {
    const refs = familyReferences(READOUT_SCRIPT);

    expect(refs.vars).toEqual(["positionReadout.intro", "positionReadout.number"]);
    expect(refs.pools).toEqual([]);
    expect(refs.conds).toEqual([]);
    expect(refs.cases).toEqual([]);
    expect(refs.includes).toEqual([]);
    expect(refs.frames).toEqual([]);
  });

  it("the bundled voice ships the intro clip and the number clips the vars draw from", () => {
    for (const [group, base] of [
      ["position-intro-worse", "currently"],
      ["position-number", "1"],
      ["position-number", "64"],
    ] as const) {
      const pattern = poolMemberPattern(group, base);

      expect(
        MANIFEST.clips.some((clip) => pattern.exec(clip)?.[1] === BUNDLED_VOICE),
        `${group}/${base}`,
      ).toBe(true);
    }
  });

  it("compiles for the test voice with nothing skipped", () => {
    expect(mockLogger.warn).not.toHaveBeenCalled();
    expect(mockLogger.error).not.toHaveBeenCalled();
  });

  describe("silent on pit road and out of the car (issue #1722)", () => {
    const READOUT_P5 = [
      `voice/${VOICE}/position-intro-worse/currently-01.mp3`,
      `voice/${VOICE}/position-number/5.mp3`,
    ];

    it("both readouts play on track — the positive control", () => {
      fireGained(5);
      expect(voicePaths()).toEqual(READOUT_P5);

      // Past the intro window too, so the second readout keeps its lead-in.
      audio._played.length = 0;
      vi.advanceTimersByTime(INTRO_COOLDOWN_MS);
      fireLost(5);
      expect(voicePaths()).toEqual(READOUT_P5);
    });

    it.each(PIT_ROAD_STATES)(
      "neither readout fires on %s, and neither claims the shared window",
      (_name, state, answer) => {
        telemetry = state;
        inPitLane = answer;
        fireGained(5);
        fireLost(5);

        expect(voicePaths()).toEqual([]);
        expect(canAnnouncePosition()).toBe(true);
      },
    );

    it("a refusal does not burn the window — the next readout on track, inside twenty seconds, speaks", () => {
      telemetry = { ...ON_TRACK, OnPitRoad: true };
      inPitLane = true;
      fireGained(5);
      expect(voicePaths()).toEqual([]);

      vi.advanceTimersByTime(1000);
      telemetry = ON_TRACK;
      inPitLane = false;
      fireLost(5);

      expect(voicePaths()).toEqual(READOUT_P5);
    });

    it("a readout queued on track and still waiting when the car reaches pit road is dropped, and never plays after the stop", () => {
      startBlocker();
      publishGained(5);

      // The car turns into the pit lane while the readout waits behind the
      // busier line: the gate drops it when the bus idles.
      telemetry = { ...ON_TRACK, OnPitRoad: true, PlayerTrackSurface: TrkLoc.AproachingPits };
      inPitLane = true;
      flush(audio);

      expect(voicePaths()).toEqual(["test/blocker.mp3"]);
      expect(canAnnouncePosition()).toBe(true);
      // Taken and dropped: the refused readout leaves no intro decision.
      expect(readPositionReadoutDebugState().pendingIntro).toBeNull();
      expect(readPositionReadoutDebugState().lastSpokenPosition).toBe(0);

      // Back on track after the stop: nothing replays — dropped, not held.
      telemetry = ON_TRACK;
      inPitLane = false;
      flush(audio);

      expect(voicePaths()).toEqual(["test/blocker.mp3"]);
    });
  });
});
