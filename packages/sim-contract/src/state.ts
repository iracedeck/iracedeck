/**
 * The state a sim fills and every button and callout reads (#714).
 *
 * - A field holds the final answer. Which of a sim's sources counts in which
 *   phase is decided where the field is filled, never by a reader.
 * - `null` is "not available", now or on this car. Never 0 or a sentinel. A
 *   whole state of `null` is "no sim".
 * - Units are fixed: m/s, metres, litres, °C, seconds, rpm, degrees, and shares
 *   as 0 to 1. A bearing is clockwise from north. A setting without a unit is the
 *   number the car shows.
 * - A field is added when a reader needs it, with its entry in
 *   `STATE_FIELDS`. A group is added with its first field.
 */
import type { RaceFlag, UnitSystem } from "@iracedeck/app-constants";

/** What the engine is doing: standing still, turned by the starter, or running by itself. */
export type EngineState = "stopped" | "cranking" | "running";

/** How near DRS is to use: not at all, from the next zone on, now, or in use. */
export type DrsState = "unavailable" | "next-zone" | "ready" | "active";

/**
 * The driver's own car. What moves with it (its speed, gear, engine, heading)
 * is `null` while the driver isn't out in it, a replay on screen included.
 */
export interface CarState {
  /**
   * The sim's own name for the model of the car, the same in every session: to
   * keep something under, not to show. `null` when the sim doesn't say.
   */
  readonly id: string | null;
  /** The number on it, without a `#`. `null` when the sim doesn't say. */
  readonly number: string | null;
  /** Whether the driver is in the car, on the track or in the pits. Watching a replay from there doesn't change it. */
  readonly isDriverIn: boolean | null;
  /** Whether it stands in its own pit stall. */
  readonly isInPitStall: boolean | null;
  /** m/s. */
  readonly speed: number | null;
  /** -1 in reverse, 0 in neutral, then the gear's number. */
  readonly gear: number | null;
  /** Revolutions a minute. */
  readonly engineSpeed: number | null;
  /** `null` while the driver isn't out in the car, as with the ignition. */
  readonly engine: EngineState | null;
  readonly ignitionOn: boolean | null;
  /** °C. */
  readonly waterTemperature: number | null;
  /** °C. */
  readonly oilTemperature: number | null;
  /** Whether the pit limiter holds the car back, or `null` when the car has none. */
  readonly pitLimiterOn: boolean | null;
  /** Whether push to pass is in use, or `null` when the car has none. */
  readonly pushToPassOn: boolean | null;
  /** `null` when the car has none. */
  readonly drs: DrsState | null;
  /** Whether the driver can tear a film off a visor. `null` while the driver isn't out in the car, as with the wipers. */
  readonly hasVisorTearoffs: boolean | null;
  /** Whether the wipers can be switched on and off. */
  readonly hasWiperSwitch: boolean | null;
  /** Whether the wipers can be asked for a single wipe. */
  readonly hasSingleWipe: boolean | null;
  /** Whether traction control is on, or `null` when the car has none or doesn't say. */
  readonly tractionControlOn: boolean | null;
  /** Traction control 1 as the car shows it, or `null` when the car has none. */
  readonly tractionControl1: number | null;
  /** Traction control 2 as the car shows it, or `null` when the car has none. */
  readonly tractionControl2: number | null;
  /** Traction control 3 as the car shows it, or `null` when the car has none. */
  readonly tractionControl3: number | null;
  /** Traction control 4 as the car shows it, or `null` when the car has none. */
  readonly tractionControl4: number | null;
  /** Whether ABS is on, or `null` when the car has none or doesn't say. */
  readonly absOn: boolean | null;
  /** The ABS setting, as the car shows it, or `null` when the car has none. */
  readonly absLevel: number | null;
  /** How much of the braking the front does, in percent, as the car shows it, or `null` when the car has none. */
  readonly brakeBias: number | null;
  /** The fine brake bias setting, in percent, as the car shows it, or `null` when the car has none. */
  readonly brakeBiasFine: number | null;
  /** The peak brake bias, in percent, as the car shows it, or `null` when the car has none. */
  readonly peakBrakeBias: number | null;
  /** The setting of the car's extra brake control, as the car shows it, or `null` when the car has none. */
  readonly brakeMisc: number | null;
  /** The engine braking setting, as the car shows it, or `null` when the car has none. */
  readonly engineBraking: number | null;
  /** The engine power setting, as the car shows it, or `null` when the car has none. */
  readonly enginePower: number | null;
  /** The throttle shape setting, as the car shows it, or `null` when the car has none. */
  readonly throttleShape: number | null;
  /** The launch RPM setting, as the car shows it, or `null` when the car has none. */
  readonly launchRpm: number | null;
  /** The fuel mixture setting, as the car shows it, or `null` when the car has none. */
  readonly fuelMixture: number | null;
  /** The fuel cut position, as the car shows it, or `null` when the car has none. */
  readonly fuelCutPosition: number | null;
  /** The front wing setting, as the car shows it, or `null` when the car has none. */
  readonly frontWing: number | null;
  /** The rear wing setting, as the car shows it, or `null` when the car has none. */
  readonly rearWing: number | null;
  /** The differential's preload setting, as the car shows it, or `null` when the car has none. */
  readonly differentialPreload: number | null;
  /** The differential's setting for the way into a corner, as the car shows it, or `null` when the car has none. */
  readonly differentialEntry: number | null;
  /** The differential's setting for the middle of a corner, as the car shows it, or `null` when the car has none. */
  readonly differentialMiddle: number | null;
  /** The differential's setting for the way out of a corner, as the car shows it, or `null` when the car has none. */
  readonly differentialExit: number | null;
  /** The front anti-roll bar setting, as the car shows it, or `null` when the car has none. */
  readonly frontAntiRollBar: number | null;
  /** The rear anti-roll bar setting, as the car shows it, or `null` when the car has none. */
  readonly rearAntiRollBar: number | null;
  /** The power steering setting, as the car shows it, or `null` when the car has none. */
  readonly powerSteering: number | null;
  /**
   * The force the wheel's feedback tops out at, in newton metres: a lower one is
   * a stronger wheel, since the feedback reaches its full strength sooner.
   */
  readonly steeringMaxForce: number | null;
  /** The page the car's first dash display is on. */
  readonly dashPage1: number | null;
  /** The page the car's second dash display is on. */
  readonly dashPage2: number | null;
  /** How far the left weight jacker is moved from its middle, -1 to 1, or `null` when the car has none. */
  readonly leftWeightJacker: number | null;
  /** How far the right weight jacker is moved from its middle, -1 to 1, or `null` when the car has none. */
  readonly rightWeightJacker: number | null;
  /** The hybrid system's deploy mode, as the car shows it, or `null` when the car has none. */
  readonly hybridDeployMode: number | null;
  /** How strongly the hybrid system recovers energy, as the car shows it, or `null` when the car has none. */
  readonly hybridRegenGain: number | null;
  /** The hybrid system's fixed deploy setting, as the car shows it, or `null` when the car has none. */
  readonly hybridFixedDeploy: number | null;
  /** The kind of tires on the car, as the sim names it, or `null` when it doesn't say. */
  readonly tireCompound: string | null;
  /** The bearing the car's nose points, 0 to 360. */
  readonly heading: number | null;
}

/** The gap to one car. */
export interface GapToCar {
  /** Seconds between the two, or `null` while there is nothing to work it out from yet, and a lap or more apart. */
  readonly seconds: number | null;
  /** Whole laps between the two, 0 on the same lap. */
  readonly laps: number;
  /** Which way the gap is going, or `null` while that can't be told. */
  readonly trend: "closing" | "opening" | "steady" | null;
}

/** Where the driver is among the others. */
export interface RaceState {
  /**
   * The driver's place in the live order, among all cars, or `null` when the
   * order doesn't rank them. What to compare with another car's place; for
   * where the driver stands, read {@link standingOverall}.
   */
  readonly positionOverall: number | null;
  /** The same in the driver's class. */
  readonly positionClass: number | null;
  /**
   * Where the driver stands among all cars, for showing: the starting grid
   * until their first lap of a race, their live place until they finish, the
   * official result from then on, and the official standings outside a race.
   * `null` when that source has no place for them: a driver the live order
   * doesn't rank has none, never the official one instead. `race-model`'s
   * `driverStanding` makes the choice for every sim.
   */
  readonly standingOverall: number | null;
  /** The same in the driver's class. */
  readonly standingClass: number | null;
  /** How many cars are entered, or `null` when the sim doesn't say. */
  readonly carsOverall: number | null;
  /** How many of them are in the driver's class. */
  readonly carsClass: number | null;
  /** Whether more than one class is entered, or `null` when the sim doesn't say. */
  readonly isMultiClass: boolean | null;
  /**
   * The gap to the car ahead: in a race the next one in the driver's class,
   * otherwise the next one on the road. `null` with no such car, and in a
   * race before the green flag.
   */
  readonly gapAhead: GapToCar | null;
  /** The gap to the car behind, chosen the same way. */
  readonly gapBehind: GapToCar | null;
  /**
   * What the driver's rating would gain or lose if the session ended as it
   * stands, or `null` when it can't be estimated or the session doesn't count.
   */
  readonly ratingChange: number | null;
}

/** How wet the track is, from dry to wettest. */
export type TrackWetnessLevel =
  "dry" | "mostly-dry" | "very-lightly-wet" | "lightly-wet" | "moderately-wet" | "very-wet" | "extremely-wet";

/** What a session is for. One of a sort the sim has no name for here counts as a race. */
export type SessionKind = "test" | "practice" | "qualifying" | "warmup" | "race";

/** One car entered in the session. */
export interface SessionEntry {
  /** What the sim tells its cars apart by, the same for as long as the session lasts. */
  readonly id: number;
  /** Its number as it is written. */
  readonly number: string;
  /** Its driver's last name, `null` when the sim gives none. */
  readonly lastName: string | null;
}

/** The session the driver is in. */
export interface SessionState {
  /** `null` when the sim doesn't say. */
  readonly kind: SessionKind | null;
  /** Whether it has gone green: `false` while the cars get in, line up and follow the pace car. */
  readonly hasStarted: boolean | null;
  /** Every car entered, by number, without the pace car and those who only watch; `null` when the sim gives no list. */
  readonly entries: readonly SessionEntry[] | null;
  /** The lap the driver is on, or `null` when the sim has no count for them. */
  readonly lap: number | null;
  /** Seconds the lap under way has taken, or `null` while the driver isn't out in the car. */
  readonly currentLapTime: number | null;
  /** Seconds the driver's last lap took, or `null` before there is one with a time. */
  readonly lastLapTime: number | null;
  /** The driver's best in the session, or `null` before there is one. */
  readonly bestLapTime: number | null;
  /** How many laps the session is, or `null` when no lap count ends it. */
  readonly lapsTotal: number | null;
  /**
   * Laps left, the one under way included, or `null` when no lap count ends
   * the session. In a race they are the laps to the leader's finish, the same
   * for every driver; outside one they are the driver's own.
   */
  readonly lapsRemaining: number | null;
  /** Seconds left, 0 once the clock has run out, or `null` when no clock ends the session. */
  readonly timeRemaining: number | null;
  /**
   * Which of the two ends the session first, or `null` when neither does. With
   * both, it is the laps outside a race while there are any left, and in one
   * until the leader's pace is there to tell the clock by.
   */
  readonly endsOn: "laps" | "time" | null;
  /** The flag shown to the driver, the most important one when there are several, or `null` with none out. */
  readonly flag: RaceFlag | null;
  /** The driver's own incident count, or `null` while a replay is on screen. */
  readonly incidentCount: number | null;
  /** `null` until the sim reports it, as with all the weather below. */
  readonly trackWetness: TrackWetnessLevel | null;
  /** °C. */
  readonly trackTemperature: number | null;
  /** °C. */
  readonly airTemperature: number | null;
  /** m/s. */
  readonly windSpeed: number | null;
  /** The bearing the wind blows from, 0 to 360. */
  readonly windBearing: number | null;
}

/** How the driver has the sim show things. */
export interface DisplayState {
  /** Metric until the sim says otherwise. */
  readonly unitSystem: UnitSystem;
}

/** The fuel on board and what a lap takes. */
export interface FuelState {
  /** Litres in the tank, or `null` when the car doesn't say. */
  readonly level: number | null;
  /** How full the tank is, 0 to 1, or `null` when the car doesn't say. */
  readonly levelShare: number | null;
  /** The litres the tank may hold in this session, or `null` when the sim doesn't say. */
  readonly capacity: number | null;
  /** What a litre of the car's fuel weighs, in kg, or `null` when the sim doesn't say. */
  readonly density: number | null;
  /**
   * Litres used on each of the latest laps that count, oldest first: laps with
   * a stop, a tow or a caution are left out. Average them with `track-data`'s
   * `averageFuelUse`.
   */
  readonly usedPerLap: readonly number[];
}

/** One tire's temperatures in °C across its tread, seen from the car: outside is away from it. */
export interface TireTreadTemperatures {
  readonly outside: number;
  readonly middle: number;
  readonly inside: number;
}

/** What the pit crew can change on its own: one tire, the two of a side, or only all four. */
export type TireChangeGranularity = "corner" | "side" | "all";

/** The pits and the driver's own stops. What is asked for is what the crew does at the next one. */
export interface PitState {
  /**
   * The tires as they came in from the last run, never a live reading, or
   * `null` before the first stop. After a change they are those that came off.
   */
  readonly lastStopTireTemperatures: {
    readonly leftFront: TireTreadTemperatures;
    readonly rightFront: TireTreadTemperatures;
    readonly leftRear: TireTreadTemperatures;
    readonly rightRear: TireTreadTemperatures;
  } | null;
  /**
   * The left rear spring setting asked for at the next stop, in metres, as the
   * sim's own pit screen gives it: from the spring's zero on one car, a change
   * from what is fitted on another. `null` when the car has no such setting.
   */
  readonly leftRearSpring: number | null;
  /** The same for the right rear spring. */
  readonly rightRearSpring: number | null;
  /** The speed limit on the pit road, in m/s, or `null` when the sim doesn't say. */
  readonly speedLimit: number | null;
  /** Whether the crew is at work on the car now, or `null` when the sim doesn't say. */
  readonly isServicing: boolean | null;
  /** Whether fuel is asked for, or `null` when the sim doesn't say, as with all that is asked for below. */
  readonly refuelRequested: boolean | null;
  /** The litres to add. It stays when {@link refuelRequested} goes off, and the stop then adds none. */
  readonly refuelAmount: number | null;
  /** Whether the sim works out the fuel to add by itself. */
  readonly autofuelOn: boolean | null;
  /** Whether it can on this car and in this session. */
  readonly autofuelAvailable: boolean | null;
  /** Whether a new left front tire is asked for. */
  readonly leftFrontTireRequested: boolean | null;
  /** Whether a new right front tire is asked for. */
  readonly rightFrontTireRequested: boolean | null;
  /** Whether a new left rear tire is asked for. */
  readonly leftRearTireRequested: boolean | null;
  /** Whether a new right rear tire is asked for. */
  readonly rightRearTireRequested: boolean | null;
  /** What the crew can change on its own, or `null` when the sim doesn't say. */
  readonly tireChangeGranularity: TireChangeGranularity | null;
  /** The kind of tires a change puts on, one of {@link tireCompounds}. */
  readonly tireCompound: string | null;
  /** The kinds of tires there are for the car, as the sim names them. Empty when it doesn't say. */
  readonly tireCompounds: readonly string[];
  /** Whether a tearoff from the windshield is asked for. */
  readonly tearoffRequested: boolean | null;
  /** Whether a fast repair is asked for. */
  readonly fastRepairRequested: boolean | null;
  /** How many fast repairs are left, or `null` with no limit on them, and when the sim doesn't say. */
  readonly fastRepairsLeft: number | null;
}

/** Whether a step to either side leads anywhere. */
export interface StepsEitherWay {
  readonly back: boolean;
  readonly forward: boolean;
}

/**
 * Where a marker came from: one the driver placed, or one added at an incident
 * of theirs, with how many incidents they had by then (`null` when that isn't
 * known).
 */
export type MarkerOrigin = { readonly kind: "manual" } | { readonly kind: "incident"; readonly count: number | null };

/** One of the markers. */
export interface MarkerPick {
  /** Which of them it is, 1 the first of the recording. */
  readonly number: number;
  /** `null` for a marker of a kind this version doesn't know. */
  readonly origin: MarkerOrigin | null;
}

/** A marker, and how far from it the driver is. */
export interface NearMarker extends MarkerPick {
  /**
   * Whole seconds of the recording to it, rounded up, or to where the driver
   * was when they placed it if that is nearer.
   */
  readonly within: number;
}

/**
 * The moments of the session's recording that were marked, to jump back to. They
 * are iRaceDeck's own: no sim knows of them.
 */
export interface ReplayMarkersState {
  /** Where each is, in seconds into the recording, the first of the recording first. */
  readonly places: readonly number[];
  /** How far into the recording what is on screen is, in seconds: its end when that is the live session. */
  readonly at: number;
  /** Whether another can be added: not while the session isn't recorded. */
  readonly canAdd: boolean;
  /** The number of the one whose moment plays now, or `null`. */
  readonly playing: number | null;
  /** Where the one being reviewed came from, up to ten seconds past it, or `null` with none. */
  readonly reviewed: MarkerOrigin | null;
  /** Where a step either way leads, or `null` when it leads nowhere: never outside a replay. */
  readonly next: MarkerPick | null;
  readonly previous: MarkerPick | null;
  /** The nearest one, or `null` with none. */
  readonly nearest: NearMarker | null;
  /** The nearest one that wasn't added at an incident, or `null` with none. */
  readonly nearestOwn: NearMarker | null;
}

/** The replay on screen. Where a jump is under way, its place is where the jump leads. */
export interface ReplayState {
  /** Whether there is one on screen, rather than the live session. */
  readonly isOnScreen: boolean;
  /**
   * How fast it plays: 1 as it was driven, 0.25 a quarter of it, negative
   * backwards, 0 paused. A speed just asked for counts at once, before the sim
   * reports it. `null` when the sim doesn't say.
   */
  readonly speed: number | null;
  /** Whether it has a race whose start can be jumped to, or `null` when the sim doesn't say. */
  readonly hasRace: boolean | null;
  /** How fast it plays once resumed: the last speed it played at, as {@link speed} is written. `null` when it isn't known. */
  readonly resumeSpeed: number | null;
  /** Seconds into the session it is at, or `null` when that isn't known. */
  readonly time: number | null;
  /** The session it is in, as the sim names it, or `null` when that isn't known. */
  readonly sessionName: string | null;
  /** The lap the car on camera is on, or `null` when that isn't known. A cool-down lap counts on past `lapsTotal`. */
  readonly lap: number | null;
  /** The laps in the session the replay is in, or `null` with no count of them. */
  readonly lapsTotal: number | null;
  /**
   * Whether there is something to step to. `false` for a lap and a session only
   * when it is known that there is none, and for one car's incidents whenever
   * none is known, since only those recorded can be stepped to.
   */
  readonly canStep: {
    readonly lap: StepsEitherWay;
    readonly session: StepsEitherWay;
    /** The car on camera. */
    readonly viewedCar: { readonly incident: StepsEitherWay };
    /** The driver's own car. */
    readonly myCar: { readonly incident: StepsEitherWay };
  };
  /** The steps the sim is still looking for, one after the other: how many are left, negative backwards. `null` with none. */
  readonly search: { readonly for: "lap" | "session" | "incident"; readonly stepsLeft: number } | null;
  /** The markers of the session, in a replay and live alike; `null` while they or the place on screen can't be told. */
  readonly markers: ReplayMarkersState | null;
}

/** The car on camera and the camera it is seen from, in a replay and live alike. */
export interface CameraState {
  /** Its number as it is written, or `null` with no car on camera. */
  readonly carNumber: string | null;
  /**
   * Where it stands, for showing: its place in the race order, or in the
   * official standings outside a race. `null` when it has none or the sim
   * doesn't say for the moment on screen.
   */
  readonly position: number | null;
  /** Whether the driver has a car the camera can go to. */
  readonly canShowMyCar: boolean;
  /** The camera group in use, by name, or `null` while the sim names none. */
  readonly group: string | null;
  /** Every camera group of this session by name, in the order they are stepped through; `null` while that isn't known. */
  readonly groups: readonly string[] | null;
  /** The camera of the group in use, by name, or `null` while the sim names none. */
  readonly subCamera: string | null;
  /**
   * The cameras of the group either side of the one in use, `null` in a group of
   * one. A guide only: the sim itself picks where a step goes.
   */
  readonly subCamerasBeside: { readonly previous: string; readonly next: string } | null;
  /**
   * The cars the camera would go to one step either way, each `null` while that
   * can't be told: the numbers of those behind and ahead on the track, and of
   * the next lower and higher number, and the next better and worse position
   * someone holds. The last car's next is the first. Positions here are of the
   * order the camera steps through, which outside a race is not the standings;
   * `current` is the place in it of the car on camera, `null` when it has none.
   */
  readonly beside: {
    readonly onTrack: { readonly behind: string; readonly ahead: string } | null;
    readonly byNumber: { readonly previous: string; readonly next: string } | null;
    readonly byPosition: {
      readonly previous: number;
      readonly current: number | null;
      readonly next: number;
    } | null;
  };
}

/**
 * Everything a sim says, in groups. One object is one moment: a change is a new
 * object, never a changed one. An object read in the middle of an update is
 * replaced once the update has settled, so compare values, not objects.
 */
export interface SimState {
  readonly race: RaceState;
  readonly session: SessionState;
  readonly display: DisplayState;
  readonly fuel: FuelState;
  readonly pit: PitState;
  readonly car: CarState;
  readonly replay: ReplayState;
  readonly camera: CameraState;
}

/** The name of a {@link SimState} group. */
export type SimStateGroup = keyof SimState;
