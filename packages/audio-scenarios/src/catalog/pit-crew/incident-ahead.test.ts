/**
 * Incident-ahead callout tests (issue #1979): the contract, its vocabulary
 * and speak-time gate on their own, then each bundled voice's real script
 * entry on a real engine, over a fixture manifest that ships the family's
 * clips, so nothing here waits for the recorded ones.
 */
import defaultScript from "@iracedeck/audio-assets/voice/default/callouts.json" with { type: "json" };
import shawnScript from "@iracedeck/audio-assets/voice/shawn/callouts.json" with { type: "json" };
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { createFakeAudio, type FakeAudio } from "@iracedeck/audio-service/testing";
import type { CalloutScript } from "@iracedeck/callout-script";
import type { IEventBus, SessionClass, SimEventName, SimEventOf } from "@iracedeck/event-bus";
import { Flags, SessionState, TrkLoc } from "@iracedeck/iracing-sdk";
import type { TelemetryData } from "@iracedeck/sim-events-iracing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ScenarioContext } from "../../dsl.js";
import { poolRef, WEIGHT } from "../../dsl.js";
import type { AudioAssetsManifest, IScenarioEngine } from "../../interpreter.js";
import { _resetAudioScenarios, initializeAudioScenarios } from "../../interpreter.js";
import { descriptionNamesGroup } from "../../reference/pack-reference.js";
import { familyReferences } from "./family-references.test-util.js";
import {
  buildIncidentAheadContract,
  INCIDENT_AHEAD_CLIP_SOURCES,
  INCIDENT_AHEAD_SCENARIO_IDS,
  type IncidentAheadDeps,
  incidentStillAhead,
  registerIncidentAheadVocabulary,
} from "./incident-ahead.js";

type IncidentEvent = SimEventOf<"incidentAhead.raised">;
type IncidentData = IncidentEvent["data"];

const SCENARIO_ID = "pit-crew.incident-ahead";
const CAR = 7;

const mockLogger = {
  trace: vi.fn(),
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  createScope: vi.fn(),
  withLevel: vi.fn(),
};

function incidentEvent(overrides: Partial<IncidentData> = {}): IncidentEvent {
  return {
    event: "incidentAhead.raised",
    timestamp: 0,
    telemetry: null,
    data: {
      carIdx: CAR,
      carCount: 1,
      distanceMeters: 640,
      cornersAhead: 1,
      corner: { name: "Eau Rouge", slug: "eau-rouge", startPct: 0.28 },
      trigger: "crash",
      ...overrides,
    },
  } as unknown as IncidentEvent;
}

function ctxOf(event: SimEventOf<SimEventName> | null): ScenarioContext {
  return { event, telemetry: null, data: event?.data ?? null, now: 0, vars: {} };
}

/** A tick with the player at `player` and the incident's car at `car`. */
function tick(player: number, car: number, SessionFlags = 0): TelemetryData {
  const CarIdxLapDistPct = Array.from({ length: 64 }, () => -1);

  CarIdxLapDistPct[CAR] = car;

  return { LapDistPct: player, CarIdxLapDistPct, SessionFlags } as unknown as TelemetryData;
}

const RACE = { category: "race", soloQualifying: false } as SessionClass;

const depsAt = (
  telemetry: TelemetryData | null,
  inPitLane: boolean | null = null,
  raceFinished = false,
  sessionClass: SessionClass | null = RACE,
): IncidentAheadDeps => ({
  getLatestTelemetry: () => telemetry,
  getPlayerInPitLane: () => inPitLane,
  getRaceFinishedFired: () => raceFinished,
  getSessionClass: () => sessionClass,
});

describe("the incident-ahead contract", () => {
  it("is a safety line that waits its turn, never cuts another and shares no family", () => {
    const c = buildIncidentAheadContract(depsAt(null));

    expect(c.id).toBe(SCENARIO_ID);
    expect(c.when?.event).toBe("incidentAhead.raised");
    expect(c.when?.where).toBeUndefined();
    expect(c.channel).toBe(AudioChannel.Voice);
    expect(c.bus).toBe(AudioBus.Voice);
    expect(c.weight).toBe(WEIGHT.SAFETY);
    expect(c.interrupt).toBe(false);
    expect(c.queueable).toBe(true);
    expect(c.family).toBeUndefined();
    expect(c.supersedeGroup).toBeNull();
    expect(c.speakGate?.readmit).toBeDefined();
    expect("sequence" in c).toBe(false);
  });
});

describe("incidentStillAhead", () => {
  const admits = (telemetry: TelemetryData | null, event: IncidentEvent | null = incidentEvent()): boolean =>
    incidentStillAhead(ctxOf(event), depsAt(telemetry));

  it("admits an incident ahead of the player, over the start/finish line too", () => {
    expect(admits(tick(0.2, 0.3))).toBe(true);
    expect(admits(tick(0.95, 0.05))).toBe(true);
  });

  it("refuses once the player has passed the car, over the start/finish line too", () => {
    expect(admits(tick(0.31, 0.3))).toBe(false);
    expect(admits(tick(0.02, 0.97))).toBe(false);
  });

  it("judges by the place the car stopped at too, when it has driven on ahead of the player", () => {
    const raised = { ...incidentEvent(), telemetry: tick(0.2, 0.3) } as IncidentEvent;

    expect(admits(tick(0.29, 0.35), raised)).toBe(true);
    expect(admits(tick(0.31, 0.35), raised)).toBe(false);
  });

  it("refuses once the player is within three seconds of the place, at their speed now", () => {
    // Raised 640 m ahead over a tenth of the lap, so 0.02 of it is 128 m.
    const raised = { ...incidentEvent(), telemetry: tick(0.2, 0.3) } as IncidentEvent;
    const at = (player: number, Speed: number): TelemetryData => ({ ...tick(player, 0.3), Speed }) as TelemetryData;

    expect(admits(at(0.2, 60), raised)).toBe(true);
    expect(admits(at(0.28, 40), raised)).toBe(true);
    expect(admits(at(0.28, 45), raised)).toBe(false);
    expect(admits(at(0.28, 45))).toBe(true);
  });

  it("still warns of the others when the first of several cars was towed to its pit stall far round the lap", () => {
    const raised = { ...incidentEvent({ carCount: 2 }), telemetry: tick(0.2, 0.3) } as IncidentEvent;

    expect(admits(tick(0.2, 0.98), raised)).toBe(true);
  });

  it("refuses in the pit lane", () => {
    const ahead = tick(0.2, 0.3);

    expect(incidentStillAhead(ctxOf(incidentEvent()), depsAt(ahead, false))).toBe(true);
    expect(incidentStillAhead(ctxOf(incidentEvent()), depsAt(ahead, true))).toBe(false);
  });

  it("goes on after the leader's finish, until the player's own or the cool-down (issue #2114)", () => {
    const at = (state: SessionState): TelemetryData => ({ ...tick(0.2, 0.3), SessionState: state }) as TelemetryData;
    const finished = (state: SessionState): boolean =>
      incidentStillAhead(ctxOf(incidentEvent()), depsAt(at(state), false, true));

    expect(admits(at(SessionState.Racing))).toBe(true);
    expect(admits(at(SessionState.Checkered))).toBe(true);
    expect(finished(SessionState.Checkered)).toBe(false);
    expect(admits(at(SessionState.CoolDown))).toBe(false);
  });

  it("drops a waiting call about a place past the line once the leader has finished", () => {
    const raised = { ...incidentEvent(), telemetry: tick(0.95, 0.04) } as IncidentEvent;
    const at = (player: number, state: SessionState): TelemetryData =>
      ({ ...tick(player, 0.04), SessionState: state }) as TelemetryData;

    expect(admits(at(0.96, SessionState.Racing), raised)).toBe(true);
    expect(admits(at(0.96, SessionState.Checkered), raised)).toBe(false);
    // The player has finished too, and the lap has not been counted yet.
    expect(admits(at(0.001, SessionState.Checkered), raised)).toBe(false);
  });

  it("ends with the session where there is no race to finish", () => {
    const at = (state: SessionState): TelemetryData => ({ ...tick(0.2, 0.3), SessionState: state }) as TelemetryData;

    for (const category of ["practice", "qualifying"] as const) {
      const session = { category, soloQualifying: false } as SessionClass;
      const heard = (state: SessionState): boolean =>
        incidentStillAhead(ctxOf(incidentEvent()), depsAt(at(state), false, false, session));

      expect(heard(SessionState.Racing)).toBe(true);
      expect(heard(SessionState.Checkered)).toBe(false);
    }
  });

  it("refuses when the only car there was towed or reached the pits, not while others may still stand there", () => {
    const at = (key: string, value: unknown): TelemetryData =>
      ({ ...tick(0.2, 0.3), [key]: Array.from({ length: 64 }, () => value) }) as unknown as TelemetryData;

    expect(admits(at("CarIdxTrackSurface", TrkLoc.OffTrack))).toBe(true);
    expect(admits(at("CarIdxTrackSurface", TrkLoc.NotInWorld))).toBe(false);
    expect(admits(at("CarIdxOnPitRoad", true))).toBe(false);
    expect(admits(at("CarIdxTrackSurface", TrkLoc.NotInWorld), incidentEvent({ carCount: 2 }))).toBe(true);
  });

  it.each([
    ["yellow", Flags.Yellow],
    ["waving yellow", Flags.YellowWaving],
    ["caution", Flags.Caution],
    ["waving caution", Flags.CautionWaving],
  ])("refuses while a %s is out", (_name, flag) => {
    expect(admits(tick(0.2, 0.3, flag))).toBe(false);
  });

  it("admits when nothing disproves the call: no telemetry, an unreadable position or no event", () => {
    expect(admits(null)).toBe(true);
    expect(admits({ SessionFlags: 0 } as unknown as TelemetryData)).toBe(true);
    expect(admits(tick(0.31, -1))).toBe(true);
    expect(admits(tick(-1, 0.3))).toBe(true);
    expect(admits(tick(0.31, 0.3), null)).toBe(true);
  });
});

describe("registerIncidentAheadVocabulary", () => {
  const vars = new Map<string, (ctx: ScenarioContext) => unknown>();
  const conds = new Map<string, (ctx: ScenarioContext) => boolean>();
  const descriptions = new Map<string, string>();
  let telemetry: TelemetryData | null;

  beforeEach(() => {
    vars.clear();
    conds.clear();
    descriptions.clear();
    telemetry = null;
    registerIncidentAheadVocabulary(
      {
        defineVar: vi.fn((name: string, fn: (ctx: ScenarioContext) => unknown, description?: string) => {
          vars.set(name, fn);
          descriptions.set(name, description ?? "");
        }),
        defineCond: vi.fn((name: string, fn: (ctx: ScenarioContext) => boolean, description?: string) => {
          conds.set(name, fn);
          descriptions.set(name, description ?? "");
        }),
        recordedBases: (group: string) => new Set(group === "corner-names" ? ["eau-rouge"] : []),
      } as unknown as IScenarioEngine,
      {
        getLatestTelemetry: () => telemetry,
        getPlayerInPitLane: () => null,
        getRaceFinishedFired: () => false,
        getSessionClass: () => RACE,
      },
    );
  });

  it("registers exactly the corner var and the two conditions, each described in full", () => {
    expect([...vars.keys()]).toEqual(["incidentAhead.corner"]);
    expect([...conds.keys()]).toEqual(["incidentAhead.cornerNamed", "incidentAhead.multipleCars"]);

    for (const [name, description] of descriptions) expect(description.endsWith("."), name).toBe(true);

    expect(descriptionNamesGroup(descriptions.get("incidentAhead.corner")!, "corner-names")).toBe(true);
  });

  it("incidentAhead.corner is the corner-names pool of the incident's corner, or null without one", () => {
    const corner = vars.get("incidentAhead.corner")!;

    expect(corner(ctxOf(incidentEvent()))).toEqual(poolRef("corner-names", "eau-rouge"));
    expect(corner(ctxOf(incidentEvent({ corner: null })))).toBeNull();
    expect(corner(ctxOf(null))).toBeNull();
  });

  it("incidentAhead.cornerNamed needs both a known corner and a clip for it", () => {
    const named = conds.get("incidentAhead.cornerNamed")!;

    expect(named(ctxOf(incidentEvent()))).toBe(true);
    expect(named(ctxOf(incidentEvent({ corner: { name: "Raidillon", slug: "raidillon", startPct: 0.28 } })))).toBe(
      false,
    );
    expect(named(ctxOf(incidentEvent({ corner: null })))).toBe(false);
    // The corner the player is in or has just left.
    expect(named(ctxOf(incidentEvent({ cornersAhead: 0 })))).toBe(false);
    expect(named(ctxOf(null))).toBe(false);
  });

  it("a corner the player has reached while the call waited is not named", () => {
    const named = conds.get("incidentAhead.cornerNamed")!;

    telemetry = tick(0.27, 0.35);
    expect(named(ctxOf(incidentEvent()))).toBe(true);

    telemetry = tick(0.29, 0.35);
    expect(named(ctxOf(incidentEvent()))).toBe(false);
    expect(vars.get("incidentAhead.corner")!(ctxOf(incidentEvent()))).toBeNull();
  });

  it("incidentAhead.multipleCars starts at two cars", () => {
    const multiple = conds.get("incidentAhead.multipleCars")!;

    expect(multiple(ctxOf(incidentEvent({ carCount: 1 })))).toBe(false);
    expect(multiple(ctxOf(incidentEvent({ carCount: 2 })))).toBe(true);
    expect(multiple(ctxOf(null))).toBe(false);
  });
});

describe.each([
  ["default", defaultScript as CalloutScript],
  ["shawn", shawnScript as CalloutScript],
])("the %s voice's incident-ahead entry", (_name, script) => {
  const VOICE = "luca";
  const clip = (path: string): string => `voice/${VOICE}/${path}-01.mp3`;
  const IN_CORNER = clip("incident-ahead/in-corner");
  const AHEAD = clip("incident-ahead/ahead");
  const MULTIPLE = clip("incident-ahead/multiple-cars");
  const EAU_ROUGE = clip("corner-names/eau-rouge");
  const manifest: AudioAssetsManifest = {
    clips: [
      "sfx/IRD-tick-open.mp3",
      "sfx/IRD-tick-close.mp3",
      "sfx/IRD-ambient-pit.mp3",
      IN_CORNER,
      AHEAD,
      MULTIPLE,
      EAU_ROUGE,
    ],
    ambientLoop: "sfx/IRD-ambient-pit.mp3",
    ticks: { open: "sfx/IRD-tick-open.mp3", close: "sfx/IRD-tick-close.mp3" },
  };

  let audio: FakeAudio;
  let engine: IScenarioEngine;
  let publish: (event: IncidentEvent) => void;
  let telemetry: TelemetryData | null;

  beforeEach(() => {
    const handlers = new Set<(event: IncidentEvent) => void>();
    const bus = {
      subscribe: (name: string, handler: (event: IncidentEvent) => void) => {
        if (name === "incidentAhead.raised") handlers.add(handler);

        return () => handlers.delete(handler);
      },
      unsubscribe: vi.fn(),
      publish: vi.fn(),
    } as unknown as IEventBus;

    publish = (event) => handlers.forEach((handler) => handler(event));
    telemetry = null;
    audio = createFakeAudio();

    engine = initializeAudioScenarios(bus, audio, manifest, mockLogger as never, () => VOICE);

    const deps = {
      getLatestTelemetry: () => telemetry,
      getPlayerInPitLane: () => null,
      getRaceFinishedFired: () => false,
      getSessionClass: () => RACE,
    };

    registerIncidentAheadVocabulary(engine, deps);
    engine.defineContract(buildIncidentAheadContract(deps));
    engine.setScripts(
      new Map([
        [
          VOICE,
          {
            ...script,
            scenarios: Object.fromEntries(INCIDENT_AHEAD_SCENARIO_IDS.map((id) => [id, script.scenarios[id]])),
            fragments: {},
          },
        ],
      ]),
    );
  });

  afterEach(() => {
    _resetAudioScenarios();
    vi.clearAllMocks();
  });

  function endChannels(): void {
    audio._triggerChannelEnd(AudioChannel.Voice);
    audio._triggerChannelEnd(AudioChannel.SFX);
    audio._triggerChannelEnd(AudioChannel.Ambient);
  }

  function finishAll(): void {
    for (let i = 0; i < 20; i++) endChannels();
  }

  /** The voice clips one incident plays, the radio frame left out. */
  function spoken(overrides: Partial<IncidentData> = {}): string[] {
    audio._played.length = 0;
    publish({ ...incidentEvent(overrides), timestamp: Date.now() });

    finishAll();

    return audio._played.map((p) => p.path).filter((path) => path.startsWith("voice/"));
  }

  it("names the corner", () => {
    expect(spoken()).toEqual([IN_CORNER, EAU_ROUGE]);
  });

  it("adds that several cars are involved, with and without a corner name", () => {
    expect(spoken({ carCount: 3 })).toEqual([IN_CORNER, EAU_ROUGE, MULTIPLE]);
    expect(spoken({ carCount: 3, corner: null })).toEqual([AHEAD, MULTIPLE]);
  });

  it("still warns, in the line without a name, on a track without corner data and for a corner without a clip", () => {
    expect(spoken({ corner: null, cornersAhead: null })).toEqual([AHEAD]);
    expect(spoken({ corner: { name: "Raidillon", slug: "raidillon", startPct: 0.28 } })).toEqual([AHEAD]);
  });

  it("says nothing under a yellow or about a car already passed", () => {
    telemetry = tick(0.2, 0.3, Flags.Yellow);
    expect(spoken()).toEqual([]);

    telemetry = tick(0.31, 0.3);
    expect(spoken()).toEqual([]);

    telemetry = tick(0.2, 0.3);
    expect(spoken()).toEqual([IN_CORNER, EAU_ROUGE]);
  });

  /** Every voice clip played so far, in order. */
  const voiceClips = (): string[] => audio._played.map((p) => p.path).filter((path) => path.startsWith("voice/"));

  it("speaks two incidents that waited together, in the order they were raised", () => {
    engine.playClips("test.line", [MULTIPLE], { weight: WEIGHT.SAFETY, whenBusy: "interrupt" });
    publish(incidentEvent());
    publish(incidentEvent({ carIdx: 9, corner: null, cornersAhead: null }));
    finishAll();

    expect(voiceClips()).toEqual([MULTIPLE, IN_CORNER, EAU_ROUGE, AHEAD]);
  });

  it("speaks the second waiting incident when the first is refused", () => {
    engine.playClips("test.line", [MULTIPLE], { weight: WEIGHT.SAFETY, whenBusy: "interrupt" });
    publish({ ...incidentEvent(), telemetry: tick(0.2, 0.3) });
    publish({ ...incidentEvent({ carIdx: 9, corner: null, cornersAhead: null }), telemetry: tick(0.2, 0.3) });
    // Only the first incident's car has been towed.
    const surfaces = Array.from({ length: 64 }, () => TrkLoc.OffTrack);
    surfaces[CAR] = TrkLoc.NotInWorld;
    telemetry = { ...tick(0.2, 0.3), CarIdxTrackSurface: surfaces } as unknown as TelemetryData;
    finishAll();

    expect(voiceClips()).toEqual([MULTIPLE, AHEAD]);
  });

  it.each([
    ["replays a warning another line cut", 0, true],
    ["drops a cut warning once a yellow is out", Flags.Yellow, false],
  ])("%s", (_title, flags, replayed) => {
    publish(incidentEvent());

    // Past the radio-open tick, so the first clip is on the air.
    for (let i = 0; i < 5 && !voiceClips().includes(IN_CORNER); i++) endChannels();

    engine.playClips("test.spotter", [MULTIPLE], { weight: 120, whenBusy: "interrupt" });
    telemetry = tick(0.2, 0.3, flags);
    finishAll();

    expect(voiceClips()).toEqual([IN_CORNER, MULTIPLE, ...(replayed ? [IN_CORNER, EAU_ROUGE] : [])]);
  });

  it("addresses exactly the family's clip sources and vocabulary, and says how to hear it", () => {
    const entry = script.scenarios[SCENARIO_ID];
    const refs = familyReferences({ ...script, scenarios: { [SCENARIO_ID]: entry }, fragments: {} });

    expect([...refs.pools].sort()).toEqual(INCIDENT_AHEAD_CLIP_SOURCES.map((s) => `${s.group}/${s.base}`).sort());
    expect(refs.vars).toEqual(["incidentAhead.corner"]);
    expect([...refs.conds].sort()).toEqual(["incidentAhead.cornerNamed", "incidentAhead.multipleCars"]);
    expect(entry.comment?.length ?? 0).toBeGreaterThan(0);
    expect(entry.test).toMatch(/^Harness → Incident Ahead → /);
    expect(entry.skip).toBeUndefined();
  });
});
