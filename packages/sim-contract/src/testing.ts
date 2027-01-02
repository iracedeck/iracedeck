/**
 * Test support for every sim's package (#714); never imported by production
 * code. Reached as `@iracedeck/sim-contract/testing`. Nothing here imports
 * `vitest`: each check returns what is wrong, and a test expects none.
 */
import {
  type CommandProgress,
  NO_PROGRESS,
  type ProgressChange,
  type SendOptions,
  type SendOutcome,
  type SimCommander,
  type SimRouteTable,
} from "./commander.js";
import { SIM_INTENTS, type SimIntent } from "./intents.js";
import { STATE_FIELDS, STRUCTURED_FIELDS } from "./state-fields.js";
import { type SimStateSource, UNKNOWN_CAMERA, UNKNOWN_REPLAY } from "./state-source.js";
import type {
  CameraState,
  CarState,
  DisplayState,
  FuelState,
  PitState,
  RaceState,
  ReplayState,
  SessionState,
  SimState,
  SimStateGroup,
} from "./state.js";

/** What a sim's route table gets wrong: an intent with no answer, or a binding the settings don't know. */
export function routeTableProblems(table: SimRouteTable, isKnownBinding: (key: string) => boolean): string[] {
  const listed = new Set<string>(SIM_INTENTS);
  const extra = Object.keys(table).filter((intent) => !listed.has(intent));

  return [
    ...extra.map((intent) => `"${intent}" is no intent`),
    ...SIM_INTENTS.flatMap((intent) => {
      const route = table[intent] as SimRouteTable[typeof intent] | undefined;

      if (!route) return [`"${intent}" has no answer`];

      return route.method === "binding" && !isKnownBinding(route.binding)
        ? [`"${intent}" names the binding "${route.binding}", which the settings don't know`]
        : [];
    }),
  ];
}

/**
 * What a state gets wrong: something not frozen at any depth, a field the contract has and
 * the state lacks or the other way round, or a value a reader must never see
 * (`undefined`, `NaN`, an infinity).
 */
export function stateProblems(state: SimState): string[] {
  const problems: string[] = [];
  const paths = new Set<string>([...Object.keys(STATE_FIELDS), ...Object.keys(STRUCTURED_FIELDS)]);
  const seen = new Set<string>();

  const check = (path: string, value: unknown): void => {
    if (typeof value === "object" && value !== null) {
      if (!Object.isFrozen(value)) problems.push(`"${path}" is not frozen`);

      for (const [key, own] of Object.entries(value)) check(`${path}.${key}`, own);
    } else if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) {
      problems.push(`"${path}" is ${String(value)}, not a value or null`);
    }
  };

  if (!Object.isFrozen(state)) problems.push("the state is not frozen");

  for (const [group, fields] of Object.entries(state) as [string, object][]) {
    check(group, fields);

    for (const field of Object.keys(fields)) {
      const path = `${group}.${field}`;

      seen.add(path);

      if (!paths.has(path)) problems.push(`"${path}" is not in the contract`);
    }
  }

  return [...problems, ...[...paths].filter((path) => !seen.has(path)).map((path) => `"${path}" is missing`)];
}

/**
 * What a source gets wrong with its sim gone: it must say `null` rather than
 * throw or hand out the last state. Call it with the sim's telemetry ended.
 */
export function goneSourceProblems(source: SimStateSource): string[] {
  try {
    return source.current() === null ? [] : ["the state is not null with no sim"];
  } catch (error) {
    return [`reading the state with no sim threw: ${String(error)}`];
  }
}

/** A state source a test drives. */
export interface FakeStateSource extends SimStateSource {
  /** Replaces the state and tells every listener, as one update of a sim does. `null` is the sim gone. */
  set(next: SimState | null): void;
  /** How many are listening. */
  listenerCount(): number;
}

/** A car with nothing on it but what `values` names. */
export function carState(values: Partial<CarState> = {}): CarState {
  return Object.freeze({
    id: null,
    number: null,
    isDriverIn: null,
    isInPitStall: null,
    speed: null,
    gear: null,
    engineSpeed: null,
    engine: null,
    ignitionOn: null,
    waterTemperature: null,
    oilTemperature: null,
    pitLimiterOn: null,
    pushToPassOn: null,
    drs: null,
    hasVisorTearoffs: null,
    hasWiperSwitch: null,
    hasSingleWipe: null,
    tractionControlOn: null,
    tractionControl1: null,
    tractionControl2: null,
    tractionControl3: null,
    tractionControl4: null,
    absOn: null,
    absLevel: null,
    brakeBias: null,
    brakeBiasFine: null,
    peakBrakeBias: null,
    brakeMisc: null,
    engineBraking: null,
    enginePower: null,
    throttleShape: null,
    launchRpm: null,
    fuelMixture: null,
    fuelCutPosition: null,
    frontWing: null,
    rearWing: null,
    differentialPreload: null,
    differentialEntry: null,
    differentialMiddle: null,
    differentialExit: null,
    frontAntiRollBar: null,
    rearAntiRollBar: null,
    powerSteering: null,
    steeringMaxForce: null,
    dashPage1: null,
    dashPage2: null,
    leftWeightJacker: null,
    rightWeightJacker: null,
    hybridDeployMode: null,
    hybridRegenGain: null,
    hybridFixedDeploy: null,
    tireCompound: null,
    heading: null,
    ...values,
  });
}

/** A copy of `value`, frozen with every object in it. */
function frozen<Value>(value: Value): Value {
  const freeze = (part: unknown): void => {
    if (typeof part === "object" && part !== null) Object.values(Object.freeze(part)).forEach(freeze);
  };
  const copy = structuredClone(value);

  freeze(copy);

  return copy;
}

/** A replay the sim says nothing about but what `values` names. */
export function replayState(values: Partial<ReplayState> = {}): ReplayState {
  return frozen({ ...UNKNOWN_REPLAY, ...values });
}

/** A camera the sim says nothing about but what `values` names. */
export function cameraState(values: Partial<CameraState> = {}): CameraState {
  return frozen({ ...UNKNOWN_CAMERA, ...values });
}

/** A race the sim says nothing about but what `values` names. */
export function raceState(values: Partial<RaceState> = {}): RaceState {
  return Object.freeze({
    positionOverall: null,
    positionClass: null,
    standingOverall: null,
    standingClass: null,
    carsOverall: null,
    carsClass: null,
    isMultiClass: null,
    gapAhead: null,
    gapBehind: null,
    ratingChange: null,
    ...values,
  });
}

/** A session the sim says nothing about but what `values` names. */
export function sessionState(values: Partial<SessionState> = {}): SessionState {
  return Object.freeze({
    kind: null,
    hasStarted: null,
    entries: null,
    lap: null,
    currentLapTime: null,
    lastLapTime: null,
    bestLapTime: null,
    lapsTotal: null,
    lapsRemaining: null,
    timeRemaining: null,
    endsOn: null,
    flag: null,
    incidentCount: null,
    trackWetness: null,
    trackTemperature: null,
    airTemperature: null,
    windSpeed: null,
    windBearing: null,
    ...values,
  });
}

/** A display in metric units but for what `values` names. */
export function displayState(values: Partial<DisplayState> = {}): DisplayState {
  return Object.freeze({ unitSystem: "metric", ...values });
}

/** A tank the sim says nothing about, with no lap driven, but what `values` names. */
export function fuelState(values: Partial<FuelState> = {}): FuelState {
  return Object.freeze({
    level: null,
    levelShare: null,
    capacity: null,
    density: null,
    usedPerLap: Object.freeze([]),
    ...values,
  });
}

/** Pits the sim says nothing about, with no stop made, but what `values` names. */
export function pitState(values: Partial<PitState> = {}): PitState {
  return frozen({
    lastStopTireTemperatures: null,
    leftRearSpring: null,
    rightRearSpring: null,
    speedLimit: null,
    isServicing: null,
    refuelRequested: null,
    refuelAmount: null,
    autofuelOn: null,
    autofuelAvailable: null,
    leftFrontTireRequested: null,
    rightFrontTireRequested: null,
    leftRearTireRequested: null,
    rightRearTireRequested: null,
    tireChangeGranularity: null,
    tireCompound: null,
    tireCompounds: [],
    tearoffRequested: null,
    fastRepairRequested: null,
    fastRepairsLeft: null,
    ...values,
  });
}

/** A frozen state the sim says nothing in but what `groups` names, each with only the fields a test is about. */
export function simState({
  race,
  session,
  display,
  fuel,
  pit,
  car,
  replay,
  camera,
}: { readonly [Group in SimStateGroup]?: Partial<SimState[Group]> } = {}): SimState {
  return Object.freeze({
    race: raceState(race),
    session: sessionState(session),
    display: displayState(display),
    fuel: fuelState(fuel),
    pit: pitState(pit),
    car: carState(car),
    replay: replayState(replay),
    camera: cameraState(camera),
  });
}

/** A source that holds what the test gives it. */
export function createFakeStateSource(initial: SimState | null = null): FakeStateSource {
  const listeners = new Set<() => void>();
  let state = initial;

  return {
    current: () => state,
    subscribe: (listener) => {
      const own = (): void => listener();

      listeners.add(own);

      return () => {
        listeners.delete(own);
      };
    },
    set: (next) => {
      state = next;

      for (const listener of [...listeners]) listener();
    },
    listenerCount: () => listeners.size,
  };
}

/** A command a {@link FakeCommander} was asked for. */
export interface FakeSend extends SendOptions {
  readonly intent: SimIntent;
  readonly value?: unknown;
}

/** A commander that sends nothing and keeps what it was asked for. */
export interface FakeCommander extends SimCommander {
  /** Everything asked for, oldest first. */
  readonly sent: FakeSend[];
  /** What comes of the next commands; `sent` at first. */
  outcome: SendOutcome;
  /** Says how far a key's or dial's commands have come, and whether one failed. */
  tell(contextId: string, progress: Partial<CommandProgress>, hasFailed?: boolean): void;
}

/** A commander of a sim with a command of its own for every intent. */
export function createFakeCommander(): FakeCommander {
  const listeners = new Set<(change: ProgressChange) => void>();
  const progressOf = new Map<string, CommandProgress>();
  const sent: FakeSend[] = [];

  return {
    sent,
    outcome: "sent",
    routeOf: () => ({ method: "api" }),
    send(intent, options) {
      sent.push({ intent, ...options });

      return Promise.resolve(this.outcome);
    },
    release: () => Promise.resolve(),
    progressOf: (contextId) => progressOf.get(contextId) ?? NO_PROGRESS,
    onProgress: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    tell: (contextId, change, hasFailed = false) => {
      const progress = { ...NO_PROGRESS, ...change };

      progressOf.set(contextId, progress);

      for (const listener of [...listeners]) listener({ contextId, progress, hasFailed });
    },
  };
}
