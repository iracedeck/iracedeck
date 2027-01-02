import { createFakeAudio } from "@iracedeck/audio-service/testing";
import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import { Flags, type SessionInfo, type TelemetryData } from "@iracedeck/iracing-sdk";
import { silentLogger } from "@iracedeck/logger";
import {
  isOvalTrack,
  type PaceLineup,
  parseTrackLengthMeters,
  resolveIsMultiClass,
  resolvePaceLineup,
  resolvePlayerCarIdx,
} from "@iracedeck/sim-events-iracing";
import type { FastifyInstance } from "fastify";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MockPlatformAdapter } from "./mock-platform-adapter.js";
import { MockSDKController } from "./mock-sdk-controller.js";
import { AT_RACING_SPEED, SCENARIO_SHORTCUTS } from "./scenario-shortcuts.js";
import { createServer } from "./server.js";
import {
  checkShortcutPreconditions,
  type HarnessPreconditionState,
  type ShortcutPrecondition,
} from "./shortcut-preconditions.js";

// Pass-through spies on the translator's own readers (issue #1127 review): a
// precondition must ASK them rather than restate their rules, and only a spy
// can tell the two apart — a restatement answers every table below identically.
vi.mock("@iracedeck/sim-events-iracing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/sim-events-iracing")>();

  return {
    ...actual,
    resolvePlayerCarIdx: vi.fn(actual.resolvePlayerCarIdx),
    resolveIsMultiClass: vi.fn(actual.resolveIsMultiClass),
    resolvePaceLineup: vi.fn(actual.resolvePaceLineup),
    isOvalTrack: vi.fn(actual.isOvalTrack),
    parseTrackLengthMeters: vi.fn(actual.parseTrackLengthMeters),
  };
});

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** The ids that must refuse to run without a session preset (issue #1127; the catch-up button since #1168). */
const CAUTION_SHORTCUT_IDS = [
  "flag-caution-restart",
  "flag-caution-lineup-change",
  "flag-caution-extra-lap",
  "flag-caution-catch-up",
  "flag-caution-leader-caught",
];

/** The caution button that also refuses to run while the mock SDK is disconnected (issue #1168). */
const CATCH_UP_SHORTCUT_ID = "flag-caution-catch-up";

/** The leader-caught button, which refuses disconnected as well (issue #1170). */
const LEADER_CAUGHT_SHORTCUT_ID = "flag-caution-leader-caught";

/** The caution buttons that measure a distance, and seed no race order the position call reads. */
const MEASURING_SHORTCUT_IDS = [CATCH_UP_SHORTCUT_ID, LEADER_CAUGHT_SHORTCUT_ID];

/** The rejoin train, which writes the player into the field at index 7 (issue #1113). */
const TRAFFIC_TRAIN_SHORTCUT_ID = "traffic-rejoin-train";

/** The whole-formation run, which needs its grid read on an OVAL (issue #1167). */
const FORMATION_SHORTCUT_ID = "rolling-start-formation";

/** The formation's three calls on their own, which need the grid read as a grid and no more. */
const FORMATION_CALL_SHORTCUT_IDS = [
  "rolling-start-pace-car-moving",
  "rolling-start-lineup-changed",
  "flag-one-lap-to-green",
];

/** Every session preset the harness ships, by name — read from the folder, so a new one is judged too. */
const SESSION_PRESETS = readdirSync(join(PACKAGE_ROOT, "presets", "session"))
  .filter((file) => file.endsWith(".json"))
  .map((file) => file.slice(0, -".json".length));

/** The session presets that are a race on the 18-car roster with car 7 as yours. */
const RACE_PRESETS = [
  "race",
  "race-car-numbers",
  "race-clipped-pit-entry",
  "race-multi-class",
  "race-multi-class-start",
  "race-oval",
];

/** Those with two car classes, the second also with a pace car for each. */
const MULTI_CLASS_PRESETS = ["race-multi-class", "race-multi-class-start"];

/** The mock SDK's boot telemetry: session 0, and nothing a precondition reads beyond that. */
const BOOT_TELEMETRY = new MockSDKController().getState().telemetry;

/**
 * The ids that must refuse to run while the mock SDK is disconnected (#1349):
 * every shortcut that sets the car up for the overtake gate. Which shortcuts
 * those are is pinned in `scenario-shortcuts.test.ts`.
 */
const GATED_SHORTCUT_IDS = SCENARIO_SHORTCUTS.filter((s) => s.telemetrySequence?.[0] === AT_RACING_SPEED).map(
  (s) => s.id,
);

/** A connected harness holding `sessionInfo` — isolates the session-preset rule from the connection one. */
function connectedWith(sessionInfo: Record<string, unknown> | null): HarnessPreconditionState {
  return {
    sessionInfo,
    isConnected: true,
    telemetry: BOOT_TELEMETRY,
    translatorTelemetry: BOOT_TELEMETRY,
    playerFinalLapStarted: false,
    translatorSubSessionId: null,
    positionReadoutFree: true,
  };
}

/** The harness as it boots: no session preset, mock SDK disconnected. */
const AT_BOOT: HarnessPreconditionState = {
  sessionInfo: null,
  isConnected: false,
  telemetry: BOOT_TELEMETRY,
  translatorTelemetry: null,
  playerFinalLapStarted: null,
  translatorSubSessionId: null,
  positionReadoutFree: true,
};

function readSessionPreset(name: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(PACKAGE_ROOT, "presets", "session", `${name}.json`), "utf8")) as Record<
    string,
    unknown
  >;
}

function requiresOf(id: string): readonly ShortcutPrecondition[] | undefined {
  return SCENARIO_SHORTCUTS.find((s) => s.id === id)?.requires;
}

/** The session preset `id`'s own preconditions ask for: a retirement button seeds an order for a roster (#1874), the rest take any. */
function presetFor(id: string): string {
  return requiresOf(id)?.includes("multi-class-roster") ? "race-multi-class" : "race";
}

/** A closing-car (#2064) or briefing (#1117) shortcut, whose line is heard in a race only. */
function isRaceOnly(id: string): boolean {
  return id.startsWith("closing-car-") || id.startsWith("briefing-");
}

describe("checkShortcutPreconditions", () => {
  it("refuses a caution shortcut when no session info is applied", () => {
    // The failure this exists to replace: the sequence runs, the flag lines
    // play, and every lineup line is silently dropped because
    // `resolvePaceLineup` cannot read `DriverInfo.DriverCarIdx`.
    for (const id of CAUTION_SHORTCUT_IDS) {
      const refusal = checkShortcutPreconditions(requiresOf(id), connectedWith(null));

      expect(refusal, `"${id}" ran with no session info`).toEqual(expect.stringContaining("session preset"));
    }
  });

  it("permits a caution shortcut once a session preset naming the player's car is applied", () => {
    for (const id of CAUTION_SHORTCUT_IDS) {
      expect(
        checkShortcutPreconditions(requiresOf(id), connectedWith(readSessionPreset("race"))),
        `"${id}" on race`,
      ).toBeNull();
      expect(
        checkShortcutPreconditions(requiresOf(id), connectedWith(readSessionPreset("race-oval"))),
        `"${id}" on race-oval`,
      ).toBeNull();
    }
  });

  it("refuses a caution button that seeds a race order where the position call would go missing (#1874)", () => {
    const seeding = CAUTION_SHORTCUT_IDS.filter((id) => !MEASURING_SHORTCUT_IDS.includes(id));

    for (const id of seeding) {
      for (const preset of ["race-multi-class", "practice"]) {
        const refusal = checkShortcutPreconditions(requiresOf(id), connectedWith(readSessionPreset(preset)));

        expect(refusal, `"${id}" on ${preset}`).toContain('"race" or "race-oval" session preset');
      }
    }
  });

  it("asks the lineup resolver itself whether the session names the player — never a restated rule", () => {
    // The read this precondition gets ahead of is `resolvePlayerCarIdx` in the
    // translator's `diff/pace-lineup.ts`. A copy of its rule here would drift
    // the moment that one tightened and admit the half-silent run anyway, so
    // the check has to BE that function: called with the session, and obeyed.
    const sessionInfo = { DriverInfo: { DriverCarIdx: 7 } };

    vi.mocked(resolvePlayerCarIdx).mockClear();
    expect(checkShortcutPreconditions(["player-car-index"], connectedWith(sessionInfo))).toBeNull();
    expect(vi.mocked(resolvePlayerCarIdx)).toHaveBeenCalledWith(sessionInfo);

    // A session the resolver rejects is refused here too, whatever it holds —
    // the resolver's verdict is the rule, not the shape of `DriverCarIdx`.
    vi.mocked(resolvePlayerCarIdx).mockReturnValueOnce(null);
    expect(checkShortcutPreconditions(["player-car-index"], connectedWith(sessionInfo))).not.toBeNull();

    // And the real resolver's own refusals hold through it.
    for (const refused of [{}, { DriverInfo: { DriverCarIdx: -1 } }, { DriverInfo: { DriverCarIdx: "7" } }]) {
      expect(
        checkShortcutPreconditions(["player-car-index"], connectedWith(refused)),
        JSON.stringify(refused),
      ).not.toBeNull();
    }
  });

  it("permits a shortcut that declares no preconditions, whatever the harness holds", () => {
    // The ~dozen shortcuts that set up everything they need are untouched by
    // this: no `requires`, no refusal, not even with an empty harness.
    const plain = SCENARIO_SHORTCUTS.filter((s) => s.requires === undefined);

    expect(plain.length).toBeGreaterThan(0);

    for (const shortcut of plain) {
      expect(checkShortcutPreconditions(shortcut.requires, AT_BOOT), `"${shortcut.id}"`).toBeNull();
    }
  });

  it("names both what is missing and how to fix it", () => {
    // The message is the whole point — it is shown verbatim to a tester who
    // would otherwise be listening for audio that was never going to play.
    const refusal = checkShortcutPreconditions(["player-car-index"], connectedWith(null)) ?? "";

    expect(refusal).toContain("DriverInfo.DriverCarIdx");
    expect(refusal).toContain("race");
  });

  it("refuses an overtake, gap or closing-car shortcut while the mock SDK is disconnected, naming the toggle (#1349)", () => {
    // The gate these buttons set the car up for reads the translator's latest
    // telemetry, which a disconnected translator never receives: the line
    // would be refused by its own gate while the button looked as if it ran.
    // A session preset does not help, so this holds with one applied.
    expect(GATED_SHORTCUT_IDS).toHaveLength(30);

    for (const id of GATED_SHORTCUT_IDS) {
      const refusal = checkShortcutPreconditions(requiresOf(id), {
        sessionInfo: readSessionPreset(presetFor(id)),
        isConnected: false,
        telemetry: BOOT_TELEMETRY,
        translatorTelemetry: null,
        playerFinalLapStarted: null,
        translatorSubSessionId: null,
        positionReadoutFree: true,
      });

      expect(refusal, `"${id}" ran disconnected`).toEqual(expect.stringContaining("Connect the mock SDK"));
      expect(refusal).toContain("Connected");
    }
  });

  it("permits an overtake or gap shortcut once the mock SDK is connected, with no session preset but for the retirement and race-only ones (#1874)", () => {
    const retirement = ["overtake-gained-retirement", "overtake-gained-class-retirement"];

    for (const id of GATED_SHORTCUT_IDS) {
      const refusal = checkShortcutPreconditions(requiresOf(id), connectedWith(null));

      expect(refusal === null, `"${id}": ${refusal}`).toBe(!retirement.includes(id) && !isRaceOnly(id));
    }
  });

  it("refuses a closing-car or briefing shortcut outside a race, where its line is silent (#2064, #1117)", () => {
    const raceOnly = GATED_SHORTCUT_IDS.filter(isRaceOnly);

    expect(raceOnly).toHaveLength(13);

    for (const id of raceOnly) {
      for (const preset of ["practice", "qualifying"]) {
        const refusal = checkShortcutPreconditions(requiresOf(id), connectedWith(readSessionPreset(preset)));

        expect(refusal, `"${id}" on ${preset}`).toContain('"race" or "race-oval" session preset');
      }

      expect(
        checkShortcutPreconditions(requiresOf(id), connectedWith(readSessionPreset("race-multi-class"))),
        `"${id}" on race-multi-class`,
      ).toBeNull();
    }
  });

  it("refuses the catch-up shortcut while the mock SDK is disconnected, on the right session too (#1168)", () => {
    // Both its calls are the translator's decision and are gated on the
    // translator's state when they speak. Disconnected, the translator sees no
    // ticks: the button would be accepted, run for a minute, and play nothing.
    // The session is asked for first, since without one no connection helps.
    expect(requiresOf(CATCH_UP_SHORTCUT_ID)).toEqual(["player-car-index", "track-length", "sdk-connected"]);
    expect(checkShortcutPreconditions(requiresOf(CATCH_UP_SHORTCUT_ID), AT_BOOT)).toEqual(
      expect.stringContaining("session preset"),
    );

    for (const preset of ["race", "race-oval"]) {
      const refusal = checkShortcutPreconditions(requiresOf(CATCH_UP_SHORTCUT_ID), {
        sessionInfo: readSessionPreset(preset),
        isConnected: false,
        telemetry: BOOT_TELEMETRY,
        translatorTelemetry: null,
        playerFinalLapStarted: null,
        translatorSubSessionId: null,
        positionReadoutFree: true,
      });

      expect(refusal, `ran disconnected on ${preset}`).toEqual(expect.stringContaining("Connect the mock SDK"));
      expect(refusal).toContain("catch-up");
      expect(
        checkShortcutPreconditions(requiresOf(CATCH_UP_SHORTCUT_ID), connectedWith(readSessionPreset(preset))),
      ).toBeNull();
    }
  });
});

describe("the pace-car-gap precondition (issue #1170)", () => {
  it("lets the leader-caught shortcut run on the race presets, connected, and nowhere else", () => {
    expect(requiresOf(LEADER_CAUGHT_SHORTCUT_ID)).toEqual(["player-car-index", "pace-car-gap", "sdk-connected"]);

    for (const preset of SESSION_PRESETS) {
      const refusal = checkShortcutPreconditions(
        requiresOf(LEADER_CAUGHT_SHORTCUT_ID),
        connectedWith(readSessionPreset(preset)),
      );

      // "race-multi-class-start" names another pace car than the one the button moves.
      expect(refusal === null, `on ${preset}: ${refusal}`).toBe(
        RACE_PRESETS.includes(preset) && preset !== "race-multi-class-start",
      );
    }

    expect(
      checkShortcutPreconditions(requiresOf(LEADER_CAUGHT_SHORTCUT_ID), {
        ...connectedWith(readSessionPreset("race")),
        isConnected: false,
      }),
    ).toContain("Connect the mock SDK");
  });

  it("needs the pace car in the slot the button moves, and a track length", () => {
    const race = readSessionPreset("race") as Record<string, Record<string, unknown>>;
    const withPaceCar = (PaceCarIdx: number) => ({ ...race, DriverInfo: { ...race.DriverInfo, PaceCarIdx } });
    const { TrackLength: _dropped, ...weekendWithoutLength } = race.WeekendInfo;

    expect(checkShortcutPreconditions(["pace-car-gap"], connectedWith(withPaceCar(0)))).toBeNull();
    expect(checkShortcutPreconditions(["pace-car-gap"], connectedWith(withPaceCar(17)))).toContain("PaceCarIdx");
    expect(
      checkShortcutPreconditions(["pace-car-gap"], connectedWith({ ...race, WeekendInfo: weekendWithoutLength })),
    ).toContain("TrackLength");
  });

  it("refuses a lap on which the leader's steps would land on the wrong side of the catch", () => {
    const race = readSessionPreset("race") as Record<string, Record<string, unknown>>;
    const refusalAt = (TrackLength: string) =>
      checkShortcutPreconditions(
        ["pace-car-gap"],
        connectedWith({ ...race, WeekendInfo: { ...race.WeekendInfo, TrackLength } }),
      );

    expect(refusalAt("1.00 km")).toContain("wrong side");
    // Inside the distance by the four decimals the button's lap fractions carry.
    expect(refusalAt("2.928 km")).toContain("wrong side");
    expect(refusalAt("2.38 km")).toBeNull();
    expect(refusalAt("5.00 km")).toContain("wrong side");
  });
});

describe("the track-length precondition (issue #1168)", () => {
  /** Whether a preset's session info carries the field at all — read off the file, so the table below is not typed in. */
  const carriesTrackLength = (preset: string): boolean =>
    typeof (readSessionPreset(preset).WeekendInfo as Record<string, unknown> | undefined)?.TrackLength === "string";

  it.each(SESSION_PRESETS)("permits a session exactly when it carries a track length (%s)", (preset) => {
    // The catch-up button's gap is a lap fraction times the track length.
    // Without one the translator measures no gap on any tick: the caution
    // plays for a minute and neither catch-up call is in it.
    const refusal = checkShortcutPreconditions(["track-length"], connectedWith(readSessionPreset(preset)));

    expect(refusal === null, `on ${preset}: ${refusal}`).toBe(carriesTrackLength(preset));
  });

  it("holds on the race presets and on none of the others, so neither answer is a constant", () => {
    expect(SESSION_PRESETS.filter(carriesTrackLength).sort()).toEqual(RACE_PRESETS);
    expect(SESSION_PRESETS.length).toBeGreaterThan(2);
  });

  it.each(SESSION_PRESETS)("lets the catch-up shortcut run on exactly the race presets (%s)", (preset) => {
    // All three of its preconditions together, connected: a preset that names
    // a player car and no track length (`practice`) passed before this rule
    // and ran the minute for nothing.
    const refusal = checkShortcutPreconditions(
      requiresOf(CATCH_UP_SHORTCUT_ID),
      connectedWith(readSessionPreset(preset)),
    );

    expect(refusal === null, `on ${preset}: ${refusal}`).toBe(RACE_PRESETS.includes(preset));
  });

  it("refuses a race session whose track length is missing or unreadable, and says what to load", () => {
    const race = readSessionPreset("race");
    const { TrackLength: _dropped, ...weekendWithoutLength } = race.WeekendInfo as Record<string, unknown>;
    const withLength = (TrackLength: unknown): Record<string, unknown> => ({
      ...race,
      WeekendInfo: { ...weekendWithoutLength, TrackLength },
    });
    const without = { ...race, WeekendInfo: weekendWithoutLength };

    // Everything else the button asks for is there: only the length decides.
    expect(checkShortcutPreconditions(["player-car-index", "sdk-connected"], connectedWith(without))).toBeNull();

    const refusal = checkShortcutPreconditions(requiresOf(CATCH_UP_SHORTCUT_ID), connectedWith(without)) ?? "";

    expect(refusal).toContain("WeekendInfo.TrackLength");
    expect(refusal).toContain('"race" or "race-oval" session preset');
    expect(refusal).toContain("catch-up");

    for (const unusable of ["", "long", "0 km", 2.38, null]) {
      expect(
        checkShortcutPreconditions(["track-length"], connectedWith(withLength(unusable))),
        JSON.stringify(unusable),
      ).not.toBeNull();
    }

    // The two units the sim writes.
    for (const usable of ["2.38 km", "1.50 miles", "0.875 mi"]) {
      expect(checkShortcutPreconditions(["track-length"], connectedWith(withLength(usable))), usable).toBeNull();
    }
  });

  it("asks the translator's own track-length parse — never a restated one", () => {
    // What counts as a usable length is whatever the diff that divides by it
    // can read. A copy of that parse here would drift the day a unit was added.
    const sessionInfo = readSessionPreset("race");

    vi.mocked(parseTrackLengthMeters).mockClear();
    expect(checkShortcutPreconditions(["track-length"], connectedWith(sessionInfo))).toBeNull();
    expect(vi.mocked(parseTrackLengthMeters)).toHaveBeenCalledWith(sessionInfo);

    // Its verdict is the rule, whatever the session holds.
    vi.mocked(parseTrackLengthMeters).mockReturnValueOnce(null);
    expect(checkShortcutPreconditions(["track-length"], connectedWith(sessionInfo))).not.toBeNull();

    vi.mocked(parseTrackLengthMeters).mockReturnValueOnce(2000);
    expect(checkShortcutPreconditions(["track-length"], connectedWith({}))).toBeNull();
  });
});

describe("the no-yellow-shown precondition (issue #1871)", () => {
  const withFlags = (SessionFlags: number): HarnessPreconditionState => ({
    ...connectedWith(null),
    translatorTelemetry: { ...BOOT_TELEMETRY, SessionFlags } as TelemetryData,
  });

  it("refuses Yellow Cleared while the translator sees a yellow or caution, whose speak gate would drop the line", () => {
    const requires = requiresOf("flag-yellow-cleared");

    for (const bit of [Flags.Yellow, Flags.YellowWaving, Flags.Caution, Flags.CautionWaving]) {
      expect(checkShortcutPreconditions(requires, withFlags(bit)), String(bit)).toContain("SessionFlags to 0");
    }

    expect(checkShortcutPreconditions(requires, withFlags(Flags.Servicible))).toBeNull();
  });

  it("runs while disconnected, where the gate reads no telemetry and speaks", () => {
    expect(checkShortcutPreconditions(requiresOf("flag-yellow-cleared"), AT_BOOT)).toBeNull();
  });

  it("writes no flags of its own — clearing a yellow would make the translator publish a second clear", () => {
    expect(SCENARIO_SHORTCUTS.find((s) => s.id === "flag-yellow-cleared")).not.toHaveProperty("telemetryPatch");
  });
});

describe("the traffic-player-car precondition (issue #1113)", () => {
  /** The player's car a preset names, read off the file, so the table below is not typed in. */
  const playerCarOf = (preset: string): unknown =>
    (readSessionPreset(preset).DriverInfo as Record<string, unknown> | undefined)?.DriverCarIdx;

  it.each(SESSION_PRESETS)("lets the rejoin train run exactly when the session names car 7 as yours (%s)", (preset) => {
    // The train writes the player into the field at index 7; on a session
    // naming another car the detector reads an empty slot as the player and
    // the whole run is silent.
    const refusal = checkShortcutPreconditions(
      requiresOf(TRAFFIC_TRAIN_SHORTCUT_ID),
      connectedWith(readSessionPreset(preset)),
    );

    expect(refusal === null, `on ${preset}: ${refusal}`).toBe(playerCarOf(preset) === 7);
  });

  it("holds on the race presets and on none of the others, so neither answer is a constant", () => {
    expect(SESSION_PRESETS.filter((preset) => playerCarOf(preset) === 7).sort()).toEqual(RACE_PRESETS);
    expect(SESSION_PRESETS.filter((preset) => playerCarOf(preset) !== 7).length).toBeGreaterThan(0);
  });

  it("refuses a session naming another car, and one naming none, saying which car the run puts you in", () => {
    for (const sessionInfo of [{ DriverInfo: { DriverCarIdx: 0 } }, null]) {
      const refusal = checkShortcutPreconditions(["traffic-player-car"], connectedWith(sessionInfo));

      expect(refusal).toEqual(expect.stringContaining("index 7"));
    }
  });

  it("asks the translator's resolver which car is the player's — never a restated rule", () => {
    const sessionInfo = { DriverInfo: { DriverCarIdx: 7 } };

    vi.mocked(resolvePlayerCarIdx).mockClear();
    expect(checkShortcutPreconditions(["traffic-player-car"], connectedWith(sessionInfo))).toBeNull();
    expect(resolvePlayerCarIdx).toHaveBeenCalledWith(sessionInfo);

    vi.mocked(resolvePlayerCarIdx).mockReturnValueOnce(3);
    expect(checkShortcutPreconditions(["traffic-player-car"], connectedWith(sessionInfo))).not.toBeNull();
  });
});

describe("the race-preset-roster precondition (issue #1925)", () => {
  const playerCarOf = (preset: string): unknown =>
    (readSessionPreset(preset).DriverInfo as Record<string, unknown> | undefined)?.DriverCarIdx;
  const startReviewIds = SCENARIO_SHORTCUTS.filter((s) => s.event === "position.startSettled").map((s) => s.id);

  it("is declared by the nine start review buttons", () => {
    expect(startReviewIds.length).toBe(9);

    for (const id of startReviewIds) expect(requiresOf(id), id).toContain("race-preset-roster");
  });

  it("is declared by every bus-event button that seeds a race order, whose roster the order is indexed for (#1952)", () => {
    const seeding = SCENARIO_SHORTCUTS.filter(
      (s) =>
        s.event !== undefined &&
        (s.telemetrySequence ?? []).some(({ patch }) => Array.isArray(patch.CarIdxLapCompleted)),
    );

    // The nine start reviews, seven pit stops, two pitted-cars, three race-lap and two retirement buttons.
    expect(seeding.length).toBe(23);

    // An order that carries the cars' classes is indexed for the multi-class roster (#1874).
    for (const s of seeding) {
      const classed = (s.telemetrySequence ?? []).some(({ patch }) => Array.isArray(patch.CarIdxClass));

      expect(s.requires, s.id).toContain(classed ? "multi-class-roster" : "race-preset-roster");
    }
  });

  it.each(SESSION_PRESETS)(
    "lets a start review button run exactly when a single-class session names car 7 as yours (%s)",
    (preset) => {
      const refusal = checkShortcutPreconditions(
        requiresOf(startReviewIds[0]),
        connectedWith(readSessionPreset(preset)),
      );

      expect(refusal === null, `on ${preset}: ${refusal}`).toBe(
        playerCarOf(preset) === 7 && !MULTI_CLASS_PRESETS.includes(preset),
      );
    },
  );

  it("refuses a session naming another car, and one naming none, naming the presets", () => {
    for (const sessionInfo of [{ DriverInfo: { DriverCarIdx: 0 } }, null]) {
      const refusal = checkShortcutPreconditions(["race-preset-roster"], connectedWith(sessionInfo));

      expect(refusal).toEqual(expect.stringContaining('"race" or "race-oval"'));
      expect(refusal).toEqual(expect.stringContaining("index 7"));
    }
  });
});

describe("the multi-class-roster precondition (issue #1874)", () => {
  const CLASS_BUTTON = "overtake-gained-class-retirement";

  it.each(SESSION_PRESETS)("lets the class retirement button run on the multi-class presets alone (%s)", (preset) => {
    const refusal = checkShortcutPreconditions(requiresOf(CLASS_BUTTON), connectedWith(readSessionPreset(preset)));

    expect(refusal === null, `on ${preset}: ${refusal}`).toBe(MULTI_CLASS_PRESETS.includes(preset));

    if (refusal !== null) expect(refusal).toContain('"race-multi-class" session preset');
  });

  it("asks the translator's own reader whether the session has classes, and refuses another car as yours", () => {
    const sessionInfo = readSessionPreset("race-multi-class");

    vi.mocked(resolveIsMultiClass).mockClear();
    checkShortcutPreconditions(["multi-class-roster"], connectedWith(sessionInfo));
    expect(resolveIsMultiClass).toHaveBeenCalledWith(sessionInfo);

    vi.mocked(resolvePlayerCarIdx).mockReturnValueOnce(3);
    expect(checkShortcutPreconditions(["multi-class-roster"], connectedWith(sessionInfo))).not.toBeNull();
  });
});

describe("the multi-class-start-roster precondition (issue #2074)", () => {
  it.each(SESSION_PRESETS)("lets the multi-class start run only where each class has its pace car (%s)", (preset) => {
    const refusal = checkShortcutPreconditions(
      requiresOf("rolling-start-multi-class"),
      connectedWith(readSessionPreset(preset)),
    );

    expect(refusal === null, `on ${preset}: ${refusal}`).toBe(preset === "race-multi-class-start");

    if (refusal !== null) expect(refusal).toContain('"race-multi-class-start" session preset');
  });
});

describe("the multi-class-start-roster precondition's pace cars", () => {
  it("asks for the two the grid moves, by index", () => {
    const race = readSessionPreset("race-multi-class-start");
    const refusalFor = (paceCars: number[]): string | null => {
      const Drivers = paceCars.map((CarIdx) => ({ CarIdx, CarIsPaceCar: 1 }));

      return checkShortcutPreconditions(
        ["multi-class-start-roster"],
        connectedWith({ ...race, DriverInfo: { DriverCarIdx: 7, Drivers } }),
      );
    };

    expect(refusalFor([0, 18])).toBeNull();
    expect(refusalFor([1, 18])).not.toBeNull();
    expect(refusalFor([0, 17])).not.toBeNull();
    expect(refusalFor([0, 17, 18])).not.toBeNull();
  });
});

describe("the multi-class-start-roster precondition outside a race", () => {
  it.each(["Practice", "Heat Race"])("refuses the same roster in a %s", (SessionType) => {
    const race = readSessionPreset("race-multi-class-start");
    const other = { ...race, SessionInfo: { Sessions: [{ SessionNum: 0, SessionType }] } };

    expect(checkShortcutPreconditions(["multi-class-start-roster"], connectedWith(race))).toBeNull();
    expect(checkShortcutPreconditions(["multi-class-start-roster"], connectedWith(other))).not.toBeNull();
  });
});

describe("the position-readout-free precondition (issue #1952)", () => {
  it("refuses inside the shared position window, saying how long to wait, and permits outside it", () => {
    const race = connectedWith(readSessionPreset("race"));
    const refusal = checkShortcutPreconditions(requiresOf("race-status-leader"), {
      ...race,
      positionReadoutFree: false,
    });

    expect(refusal).toContain("20 seconds");
    expect(checkShortcutPreconditions(requiresOf("race-status-leader"), race)).toBeNull();
  });
});

describe("the rolling-start preconditions (issue #1167)", () => {
  it("refuses every rolling-start shortcut with no session preset, naming the two that work", () => {
    // The formation calls are race-only, and read the driver list for the car
    // to form up behind: with no session they are silent to the last one.
    for (const id of [FORMATION_SHORTCUT_ID, ...FORMATION_CALL_SHORTCUT_IDS]) {
      const refusal = checkShortcutPreconditions(requiresOf(id), connectedWith(null));

      expect(refusal, `"${id}" ran with no session info`).toEqual(expect.stringContaining("session preset"));
      expect(refusal).toContain("race-oval");
    }
  });

  it.each(SESSION_PRESETS)("permits the formation's three calls on exactly the race presets (%s)", (preset) => {
    // `practice` names a player car, which is all `player-car-index` asks;
    // here it is refused, because no formation call speaks outside a race.
    // So is the start with two pace cars, one of which this grid leaves parked.
    const isRace = RACE_PRESETS.includes(preset) && preset !== "race-multi-class-start";

    for (const id of FORMATION_CALL_SHORTCUT_IDS) {
      const refusal = checkShortcutPreconditions(requiresOf(id), connectedWith(readSessionPreset(preset)));

      expect(refusal === null, `"${id}" on ${preset}: ${refusal}`).toBe(isRace);
    }
  });

  it.each(SESSION_PRESETS)("permits the whole formation on the oval race preset alone (%s)", (preset) => {
    // Unlike the caution buttons, which run on a road course and merely lose
    // the lane: the lane wording is what this button is for.
    const refusal = checkShortcutPreconditions(
      requiresOf(FORMATION_SHORTCUT_ID),
      connectedWith(readSessionPreset(preset)),
    );

    expect(refusal === null, `on ${preset}: ${refusal}`).toBe(preset === "race-oval");

    if (preset !== "race-oval") expect(refusal).toContain('"race-oval" session preset');
  });

  it("refuses every rolling-start shortcut while the mock SDK is disconnected, even on the right preset", () => {
    // Their callouts ask the translator whether a formation is running, and a
    // translator that sees no ticks never opens one.
    for (const id of [FORMATION_SHORTCUT_ID, ...FORMATION_CALL_SHORTCUT_IDS]) {
      const refusal = checkShortcutPreconditions(requiresOf(id), {
        sessionInfo: readSessionPreset("race-oval"),
        isConnected: false,
        telemetry: BOOT_TELEMETRY,
        translatorTelemetry: null,
        playerFinalLapStarted: null,
        translatorSubSessionId: null,
        positionReadoutFree: true,
      });

      expect(refusal, `"${id}" ran disconnected`).toEqual(expect.stringContaining("Connect the mock SDK"));
      expect(refusal).toContain("formation");
    }
  });

  it("asks the translator's lineup reader and its oval reader — never restated rules", () => {
    // The grid frame is five rules at once, and "is this an oval" a sixth; a
    // copy of any here would drift the day the reader tightened. So the check
    // has to BE those functions: called with the session, and obeyed.
    const sessionInfo = readSessionPreset("race-oval");

    vi.mocked(resolvePaceLineup).mockClear();
    vi.mocked(isOvalTrack).mockClear();
    expect(checkShortcutPreconditions(["rolling-start-oval-grid"], connectedWith(sessionInfo))).toBeNull();
    expect(vi.mocked(isOvalTrack)).toHaveBeenCalledWith(sessionInfo);
    expect(vi.mocked(resolvePaceLineup)).toHaveBeenCalledWith(expect.anything(), sessionInfo, true);

    // The lineup the reader was asked about is the buttons' own grid, in the
    // session the mock is in: the pace car without a row, the player at
    // line 0 row 3.
    const asked = vi.mocked(resolvePaceLineup).mock.calls[0][0] as Record<string, unknown>;

    expect(asked.SessionNum).toBe(BOOT_TELEMETRY.SessionNum);
    expect((asked.CarIdxPaceRow as number[])[0]).toBe(-1);
    expect([(asked.CarIdxPaceLine as number[])[7], (asked.CarIdxPaceRow as number[])[7]]).toEqual([0, 3]);

    // Whatever the session holds, the readers' verdict is the rule. No lineup:
    // refused. A grid with no lane: the calls run, the whole formation does not.
    vi.mocked(resolvePaceLineup).mockReturnValueOnce(null);
    expect(checkShortcutPreconditions(["rolling-start-grid"], connectedWith(sessionInfo))).not.toBeNull();

    const noLane = { anchor: "grid", line: null } as PaceLineup;

    vi.mocked(resolvePaceLineup).mockReturnValueOnce(noLane).mockReturnValueOnce(noLane);
    expect(checkShortcutPreconditions(["rolling-start-grid"], connectedWith(sessionInfo))).toBeNull();
    expect(checkShortcutPreconditions(["rolling-start-oval-grid"], connectedWith(sessionInfo))).not.toBeNull();

    // A lineup read in the caution's frame, or in none, is not a grid.
    for (const anchor of ["pace-car", null] as const) {
      vi.mocked(resolvePaceLineup).mockReturnValueOnce({ anchor, line: "inside" } as PaceLineup);
      expect(
        checkShortcutPreconditions(["rolling-start-grid"], connectedWith(sessionInfo)),
        `${anchor}`,
      ).not.toBeNull();
    }
  });

  it("judges the session the mock is IN, not the first one the session info lists", () => {
    // Whether a session is a race is a question about one entry of the session
    // list. A weekend with practice ahead of the race is refused while the
    // mock sits in the practice and permitted once it is in the race.
    const weekend = readSessionPreset("race-oval");
    const sessions = (weekend.SessionInfo as { Sessions: Record<string, unknown>[] }).Sessions;

    expect(sessions).toHaveLength(1);

    const sessionInfo = {
      ...weekend,
      SessionInfo: {
        Sessions: [
          { ...sessions[0], SessionNum: 0, SessionType: "Practice" },
          { ...sessions[0], SessionNum: 1 },
        ],
      },
    };
    const inSession = (SessionNum: number): HarnessPreconditionState => ({
      sessionInfo,
      isConnected: true,
      telemetry: { ...BOOT_TELEMETRY, SessionNum } as TelemetryData,
      translatorTelemetry: { ...BOOT_TELEMETRY, SessionNum } as TelemetryData,
      playerFinalLapStarted: false,
      translatorSubSessionId: null,
      positionReadoutFree: true,
    });

    expect(checkShortcutPreconditions(["rolling-start-oval-grid"], inSession(0))).not.toBeNull();
    expect(checkShortcutPreconditions(["rolling-start-oval-grid"], inSession(1))).toBeNull();
  });
});

describe("POST /api/shortcut/start", () => {
  let app: FastifyInstance;
  let controller: MockSDKController;

  beforeEach(async () => {
    initializeEventBus(silentLogger);
    controller = new MockSDKController({ onSubscriberError: "rethrow" });
    app = await createServer({
      controller,
      adapter: {} as unknown as MockPlatformAdapter,
      bus: getEventBus(),
      audio: createFakeAudio(),
      packageRoot: PACKAGE_ROOT,
      logger: silentLogger,
      refreshAudioAssets: async () => {},
      wipeAudioCache: async () => {},
    });
  });

  afterEach(async () => {
    await app.close();
    _resetEventBus();
  });

  async function start(id: string): Promise<{ statusCode: number; error?: string }> {
    const res = await app.inject({ method: "POST", url: "/api/shortcut/start", payload: { id } });

    return {
      statusCode: res.statusCode,
      error: res.statusCode === 204 ? undefined : (res.json() as { error?: string }).error,
    };
  }

  /** The session preset the button's own preconditions ask for, applied. */
  function applyPresetFor(id: string): void {
    controller.setSessionInfo(readSessionPreset(presetFor(id)) as unknown as SessionInfo);
  }

  it("refuses a caution shortcut with the reason when no session preset is applied", async () => {
    // Asserted at the ROUTE, not only at the pure check: this is the one call
    // that means "a shortcut is starting", so a check the route forgot to make
    // would leave the button running half-silent exactly as before.
    for (const id of CAUTION_SHORTCUT_IDS) {
      const res = await start(id);

      expect(res.statusCode, `"${id}" was not refused`).toBe(409);
      expect(res.error).toEqual(expect.stringContaining("session preset"));
    }
  });

  it("permits a caution shortcut once the race session preset is applied — the catch-up one once connected too", async () => {
    controller.setSessionInfo(readSessionPreset("race") as unknown as SessionInfo);

    for (const id of CAUTION_SHORTCUT_IDS.filter((caution) => !MEASURING_SHORTCUT_IDS.includes(caution))) {
      expect((await start(id)).statusCode, `"${id}" was refused`).toBe(204);
    }

    // The right session, still disconnected, as the harness boots: the three
    // older buttons run (their own descriptions ask for the connection), and
    // the catch-up one is refused, because a minute of nothing is what it
    // would otherwise be (#1168).
    const disconnected = await start(CATCH_UP_SHORTCUT_ID);

    expect(disconnected.statusCode).toBe(409);
    expect(disconnected.error).toEqual(expect.stringContaining("Connect the mock SDK"));

    controller.setConnected(true);

    expect((await start(CATCH_UP_SHORTCUT_ID)).statusCode).toBe(204);
  });

  it("refuses the catch-up shortcut on a race session with no track length, naming the field (#1168)", async () => {
    const race = readSessionPreset("race");
    const { TrackLength: _dropped, ...weekendWithoutLength } = race.WeekendInfo as Record<string, unknown>;

    controller.setSessionInfo({ ...race, WeekendInfo: weekendWithoutLength } as unknown as SessionInfo);
    controller.setConnected(true);

    const res = await start(CATCH_UP_SHORTCUT_ID);

    expect(res.statusCode).toBe(409);
    expect(res.error).toContain("WeekendInfo.TrackLength");

    // Its three older siblings measure no distance and run there as before.
    for (const id of CAUTION_SHORTCUT_IDS.filter((caution) => !MEASURING_SHORTCUT_IDS.includes(caution))) {
      expect((await start(id)).statusCode, `"${id}" was refused`).toBe(204);
    }
  });

  it("refuses an overtake, gap or closing-car shortcut with the reason while the mock SDK is disconnected (#1349)", async () => {
    // The harness boots disconnected, so this is the first press of the day.
    for (const id of GATED_SHORTCUT_IDS) {
      applyPresetFor(id);

      const res = await start(id);

      expect(res.statusCode, `"${id}" was not refused`).toBe(409);
      expect(res.error).toEqual(expect.stringContaining("Connect the mock SDK"));
    }
  });

  it("permits an overtake, gap or closing-car shortcut once the mock SDK is connected", async () => {
    controller.setConnected(true);

    for (const id of GATED_SHORTCUT_IDS) {
      applyPresetFor(id);

      expect((await start(id)).statusCode, `"${id}" was refused`).toBe(204);
    }
  });

  it("refuses the rolling-start shortcuts as the harness boots, then on the wrong session, then lets them run (#1167)", async () => {
    const all = [FORMATION_SHORTCUT_ID, ...FORMATION_CALL_SHORTCUT_IDS];

    // No session preset, disconnected: the session is asked for first.
    for (const id of all) {
      const res = await start(id);

      expect(res.statusCode, `"${id}" was not refused`).toBe(409);
      expect(res.error).toEqual(expect.stringContaining("session preset"));
    }

    // The right session, still disconnected.
    controller.setSessionInfo(readSessionPreset("race-oval") as unknown as SessionInfo);

    for (const id of all) {
      const res = await start(id);

      expect(res.statusCode, `"${id}" was not refused`).toBe(409);
      expect(res.error).toEqual(expect.stringContaining("Connect the mock SDK"));
    }

    controller.setConnected(true);

    for (const id of all) expect((await start(id)).statusCode, `"${id}" was refused`).toBe(204);

    // A road course: the calls run, the whole formation is refused by name.
    controller.setSessionInfo(readSessionPreset("race") as unknown as SessionInfo);

    for (const id of FORMATION_CALL_SHORTCUT_IDS) {
      expect((await start(id)).statusCode, `"${id}" was refused`).toBe(204);
    }

    const onRoad = await start(FORMATION_SHORTCUT_ID);

    expect(onRoad.statusCode).toBe(409);
    expect(onRoad.error).toContain("race-oval");
  });

  it("hands the rolling-start check the session the mock is in (#1167)", async () => {
    // The route passes the mock's live telemetry, so a session number patched
    // through `/api/telemetry` decides which entry of the session list is read.
    const weekend = readSessionPreset("race-oval");
    const sessions = (weekend.SessionInfo as { Sessions: Record<string, unknown>[] }).Sessions;

    controller.setSessionInfo({
      ...weekend,
      SessionInfo: {
        Sessions: [
          { ...sessions[0], SessionNum: 0, SessionType: "Practice" },
          { ...sessions[0], SessionNum: 1 },
        ],
      },
    } as unknown as SessionInfo);
    controller.setConnected(true);

    expect((await start(FORMATION_SHORTCUT_ID)).statusCode).toBe(409);

    controller.mutateTelemetry({ SessionNum: 1 });

    expect((await start(FORMATION_SHORTCUT_ID)).statusCode).toBe(204);
  });

  it("permits an ordinary shortcut with nothing set up at all", async () => {
    const plain = SCENARIO_SHORTCUTS.find((s) => s.requires === undefined);

    expect(plain).toBeDefined();
    expect((await start(plain?.id ?? "")).statusCode).toBe(204);
  });

  it("rejects an unknown id rather than silently permitting it", async () => {
    const res = await start("no-such-shortcut");

    expect(res.statusCode).toBe(400);
    expect(res.error).toContain("no-such-shortcut");
  });

  it("refuses the rejoin train on a connected session naming another car than 7, before any telemetry is written (#1113)", async () => {
    controller.setSessionInfo(readSessionPreset("practice") as unknown as SessionInfo);
    controller.setConnected(true);

    // The refusal is the whole answer: the route writes nothing, so a refused
    // shortcut leaves the mock's telemetry exactly as the tester set it.
    const before = structuredClone(controller.getState().telemetry);
    const writes = vi.spyOn(controller, "mutateTelemetry");
    const refused = await start(TRAFFIC_TRAIN_SHORTCUT_ID);

    expect(refused.statusCode).toBe(409);
    expect(refused.error).toEqual(expect.stringContaining("index 7"));
    expect(writes).not.toHaveBeenCalled();
    expect(controller.getState().telemetry).toEqual(before);

    controller.setSessionInfo(readSessionPreset("race") as unknown as SessionInfo);

    expect((await start(TRAFFIC_TRAIN_SHORTCUT_ID)).statusCode).toBe(204);
  });
});
