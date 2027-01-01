/**
 * What each single value of the state is: its kind, its unit, how many
 * decimals it is shown with, and one line for the docs (#714). A `Record`
 * over every path, so a field without an entry fails the build.
 */
import { RACE_FLAG_LOOKS, type UnitSystem } from "@iracedeck/app-constants";

import type {
  DrsState,
  EngineState,
  SessionKind,
  SessionState,
  SimState,
  TireChangeGranularity,
  TrackWetnessLevel,
} from "./state.js";

/** The single values a field can hold. */
type SingleValue = number | string | boolean | null;

/** The path of every single value under `T`: `car.tractionControl1`. A list or a nested object is no single value. */
type SingleValuePath<T> = {
  [Group in keyof T & string]: {
    [Field in keyof T[Group] & string]: T[Group][Field] extends SingleValue ? `${Group}.${Field}` : never;
  }[keyof T[Group] & string];
}[keyof T & string];

/** The path of every field that is a list or an object, or `null` in place of one. */
export type StructuredFieldPath = Exclude<
  { [Group in keyof SimState & string]: `${Group}.${keyof SimState[Group] & string}` }[keyof SimState & string],
  StateFieldPath
>;

/** The path of every single value of the state. */
export type StateFieldPath = SingleValuePath<SimState>;

/** What a value is, which decides how it is written for a reader. */
export type StateField =
  | {
      /** A number the car shows, without a unit. */
      readonly kind: "setting";
      /** The unit of the value itself, or `null` for a value without one. */
      readonly unit: string | null;
      /** The most decimals it is shown with. */
      readonly decimals: number;
      readonly description: string;
    }
  | {
      /** Whether something is so. */
      readonly kind: "flag";
      readonly description: string;
    }
  | {
      /** A whole number of something: laps, cars, a place in the order. */
      readonly kind: "count";
      readonly description: string;
    }
  | {
      /** A whole number that says which way it goes too: a gain or a loss. */
      readonly kind: "change";
      readonly description: string;
    }
  | {
      /** A gear: -1 reverse, 0 neutral, then 1 and up. */
      readonly kind: "gear";
      readonly description: string;
    }
  | {
      /** One of a few words. */
      readonly kind: "choice";
      /** The words, as an expression gets them. */
      readonly choices: readonly string[];
      readonly description: string;
    }
  | {
      /**
       * A measured value in the unit its kind always has: seconds for a clock
       * and for a lap time, °C, m/s, rpm, litres, 0 to 1, degrees clockwise from
       * north, or metres for a length of a few millimetres.
       */
      readonly kind:
        | "duration"
        | "lap-time"
        | "temperature"
        | "speed"
        | "engine-speed"
        | "volume"
        | "share"
        /** From -1 to 1, 0 in the middle. */
        | "signed-share"
        | "bearing"
        | "small-length";
      readonly description: string;
    }
  | {
      /** A name the sim gives, shown as it is. */
      readonly kind: "text";
      readonly description: string;
    }
  | {
      /** How fast a replay plays, 1 as it was driven. */
      readonly kind: "playback-speed";
      readonly description: string;
    };

function tractionControl(slot: number): StateField {
  return { kind: "setting", unit: null, decimals: 1, description: `Traction control ${slot}, as the car shows it` };
}

/** A choice among the keys of `choices`, a `Record` so that none can be left out. */
function choice<T extends string>(description: string, choices: Readonly<Record<T, unknown>>): StateField {
  return { kind: "choice", choices: Object.keys(choices), description };
}

const TRACK_WETNESS_LEVELS: Readonly<Record<TrackWetnessLevel, true>> = {
  dry: true,
  "mostly-dry": true,
  "very-lightly-wet": true,
  "lightly-wet": true,
  "moderately-wet": true,
  "very-wet": true,
  "extremely-wet": true,
};

/** Every field with more than one value in it, for the checks: none is a value a key or a text can show as it is. */
export const STRUCTURED_FIELDS: Readonly<Record<StructuredFieldPath, true>> = {
  "race.gapAhead": true,
  "race.gapBehind": true,
  "session.entries": true,
  "fuel.usedPerLap": true,
  "pit.lastStopTireTemperatures": true,
  "pit.tireCompounds": true,
  "replay.canStep": true,
  "replay.search": true,
  "replay.markers": true,
  "camera.groups": true,
  "camera.subCamerasBeside": true,
  "camera.beside": true,
};

export const STATE_FIELDS: Readonly<Record<StateFieldPath, StateField>> = {
  "race.positionOverall": { kind: "count", description: "Live position among all cars" },
  "race.positionClass": { kind: "count", description: "Live position in your class" },
  "race.standingOverall": {
    kind: "count",
    description: "Where you stand among all cars: the grid before the start, live in the race, the result after it",
  },
  "race.standingClass": {
    kind: "count",
    description: "Where you stand in your class: the grid before the start, live in the race, the result after it",
  },
  "race.carsOverall": { kind: "count", description: "Cars entered" },
  "race.carsClass": { kind: "count", description: "Cars entered in your class" },
  "race.isMultiClass": { kind: "flag", description: "Whether more than one class is entered" },
  "race.ratingChange": { kind: "change", description: "What your rating would change if the session ended now" },
  "session.kind": choice<SessionKind>("What the session is for", {
    test: true,
    practice: true,
    qualifying: true,
    warmup: true,
    race: true,
  }),
  "session.hasStarted": { kind: "flag", description: "Whether the session has gone green" },
  "session.lap": { kind: "count", description: "The lap you are on" },
  "session.currentLapTime": { kind: "lap-time", description: "How long the lap you are on has taken so far" },
  "session.lastLapTime": { kind: "lap-time", description: "Your last lap time" },
  "session.bestLapTime": { kind: "lap-time", description: "Your best lap time in the session" },
  "session.lapsTotal": { kind: "count", description: "Laps in the session" },
  "session.lapsRemaining": {
    kind: "count",
    description: "Laps left, the one under way included; in a race, until the leader finishes",
  },
  "session.timeRemaining": { kind: "duration", description: "Time left in the session" },
  "session.endsOn": choice<NonNullable<SessionState["endsOn"]>>("What ends the session first", {
    laps: true,
    time: true,
  }),
  "session.flag": choice("The most important flag shown to you", RACE_FLAG_LOOKS),
  "session.incidentCount": { kind: "count", description: "Your own incidents" },
  "session.trackWetness": choice("How wet the track is", TRACK_WETNESS_LEVELS),
  "session.trackTemperature": { kind: "temperature", description: "Track temperature" },
  "session.airTemperature": { kind: "temperature", description: "Air temperature" },
  "session.windSpeed": { kind: "speed", description: "Wind speed" },
  "session.windBearing": { kind: "bearing", description: "Where the wind blows from" },
  "display.unitSystem": choice<UnitSystem>("The units you have the sim show", { metric: true, imperial: true }),
  "fuel.level": { kind: "volume", description: "Fuel in the tank" },
  "fuel.levelShare": { kind: "share", description: "How full the tank is" },
  "fuel.capacity": { kind: "volume", description: "Fuel the tank may hold in the session" },
  "fuel.density": { kind: "setting", unit: "kg/liter", decimals: 3, description: "What the car's fuel weighs" },
  "pit.leftRearSpring": {
    kind: "small-length",
    description: "Left rear spring setting for the next stop",
  },
  "pit.rightRearSpring": {
    kind: "small-length",
    description: "Right rear spring setting for the next stop",
  },
  "pit.speedLimit": { kind: "speed", description: "The speed limit on the pit road" },
  "pit.isServicing": { kind: "flag", description: "Whether the pit crew is at work on your car" },
  "pit.refuelRequested": { kind: "flag", description: "Whether the next stop adds fuel" },
  "pit.refuelAmount": { kind: "volume", description: "Fuel to add at the next stop" },
  "pit.autofuelOn": { kind: "flag", description: "Whether the sim works out the fuel to add" },
  "pit.autofuelAvailable": { kind: "flag", description: "Whether the sim can work out the fuel to add for your car" },
  "pit.leftFrontTireRequested": { kind: "flag", description: "Whether the next stop changes the left front tire" },
  "pit.rightFrontTireRequested": { kind: "flag", description: "Whether the next stop changes the right front tire" },
  "pit.leftRearTireRequested": { kind: "flag", description: "Whether the next stop changes the left rear tire" },
  "pit.rightRearTireRequested": { kind: "flag", description: "Whether the next stop changes the right rear tire" },
  "pit.tireChangeGranularity": choice<TireChangeGranularity>("What the pit crew can change on its own", {
    corner: true,
    side: true,
    all: true,
  }),
  "pit.tireCompound": { kind: "text", description: "The tires a change at the next stop puts on" },
  "pit.tearoffRequested": { kind: "flag", description: "Whether the next stop pulls a windshield tearoff" },
  "pit.fastRepairRequested": { kind: "flag", description: "Whether the next stop makes a fast repair" },
  "pit.fastRepairsLeft": { kind: "count", description: "Fast repairs left, empty with no limit on them" },
  "car.id": { kind: "text", description: "The sim's own name for the model of your car" },
  "car.number": { kind: "text", description: "The number on your car" },
  "car.isDriverIn": { kind: "flag", description: "Whether you are in your car" },
  "car.isInPitStall": { kind: "flag", description: "Whether your car stands in its pit stall" },
  "car.speed": { kind: "speed", description: "How fast your car goes" },
  "car.gear": { kind: "gear", description: "The gear your car is in" },
  "car.engineSpeed": { kind: "engine-speed", description: "How fast the engine turns" },
  "car.engine": choice<EngineState>("What your engine is doing", { stopped: true, cranking: true, running: true }),
  "car.ignitionOn": { kind: "flag", description: "Whether the ignition is on" },
  "car.waterTemperature": { kind: "temperature", description: "Engine water temperature" },
  "car.oilTemperature": { kind: "temperature", description: "Engine oil temperature" },
  "car.heading": { kind: "bearing", description: "Where your car's nose points" },
  "car.pitLimiterOn": { kind: "flag", description: "Whether your pit limiter is on" },
  "car.pushToPassOn": { kind: "flag", description: "Whether you are using push to pass" },
  "car.drs": choice<DrsState>("How near DRS is to use", {
    unavailable: true,
    "next-zone": true,
    ready: true,
    active: true,
  }),
  "car.hasVisorTearoffs": { kind: "flag", description: "Whether your car has a visor to tear a film off" },
  "car.hasWiperSwitch": { kind: "flag", description: "Whether your car's wipers can be switched on and off" },
  "car.hasSingleWipe": { kind: "flag", description: "Whether your car's wipers can wipe once" },
  "car.tractionControlOn": { kind: "flag", description: "Whether traction control is on" },
  "car.tractionControl1": tractionControl(1),
  "car.tractionControl2": tractionControl(2),
  "car.tractionControl3": tractionControl(3),
  "car.tractionControl4": tractionControl(4),
  "car.absOn": { kind: "flag", description: "Whether ABS is on" },
  "car.absLevel": { kind: "setting", unit: null, decimals: 0, description: "The ABS setting, as the car shows it" },
  "car.brakeBias": { kind: "setting", unit: "%", decimals: 1, description: "Front brake bias, as the car shows it" },
  "car.brakeBiasFine": { kind: "setting", unit: "%", decimals: 1, description: "Fine brake bias, as the car shows it" },
  "car.peakBrakeBias": { kind: "setting", unit: "%", decimals: 1, description: "Peak brake bias, as the car shows it" },
  "car.brakeMisc": {
    kind: "setting",
    unit: null,
    decimals: 0,
    description: "The car's extra brake control, as the car shows it",
  },
  "car.engineBraking": { kind: "setting", unit: null, decimals: 0, description: "Engine braking, as the car shows it" },
  "car.enginePower": { kind: "setting", unit: null, decimals: 0, description: "Engine power, as the car shows it" },
  "car.throttleShape": { kind: "setting", unit: null, decimals: 0, description: "Throttle shape, as the car shows it" },
  "car.launchRpm": { kind: "setting", unit: null, decimals: 0, description: "Launch RPM, as the car shows it" },
  "car.fuelMixture": { kind: "setting", unit: null, decimals: 0, description: "Fuel mixture, as the car shows it" },
  "car.fuelCutPosition": {
    kind: "setting",
    unit: null,
    decimals: 0,
    description: "Fuel cut position, as the car shows it",
  },
  "car.frontWing": { kind: "setting", unit: null, decimals: 0, description: "Front wing, as the car shows it" },
  "car.rearWing": { kind: "setting", unit: null, decimals: 0, description: "Rear wing, as the car shows it" },
  "car.differentialPreload": {
    kind: "setting",
    unit: null,
    decimals: 0,
    description: "Differential preload, as the car shows it",
  },
  "car.differentialEntry": {
    kind: "setting",
    unit: null,
    decimals: 0,
    description: "Differential entry, as the car shows it",
  },
  "car.differentialMiddle": {
    kind: "setting",
    unit: null,
    decimals: 0,
    description: "Differential middle, as the car shows it",
  },
  "car.differentialExit": {
    kind: "setting",
    unit: null,
    decimals: 0,
    description: "Differential exit, as the car shows it",
  },
  "car.frontAntiRollBar": {
    kind: "setting",
    unit: null,
    decimals: 0,
    description: "Front anti-roll bar, as the car shows it",
  },
  "car.rearAntiRollBar": {
    kind: "setting",
    unit: null,
    decimals: 0,
    description: "Rear anti-roll bar, as the car shows it",
  },
  "car.powerSteering": { kind: "setting", unit: null, decimals: 0, description: "Power steering, as the car shows it" },
  "car.steeringMaxForce": {
    kind: "setting",
    unit: "Nm",
    decimals: 1,
    description: "The force your wheel's feedback tops out at",
  },
  "car.dashPage1": { kind: "setting", unit: null, decimals: 0, description: "The page of your first dash display" },
  "car.dashPage2": { kind: "setting", unit: null, decimals: 0, description: "The page of your second dash display" },
  "car.leftWeightJacker": {
    kind: "signed-share",
    description: "How far the left weight jacker is moved, negative the other way",
  },
  "car.rightWeightJacker": {
    kind: "signed-share",
    description: "How far the right weight jacker is moved, negative the other way",
  },
  "car.hybridDeployMode": {
    kind: "setting",
    unit: null,
    decimals: 0,
    description: "Hybrid deploy mode, as the car shows it",
  },
  "car.hybridRegenGain": {
    kind: "setting",
    unit: null,
    decimals: 0,
    description: "Hybrid regeneration gain, as the car shows it",
  },
  "car.hybridFixedDeploy": {
    kind: "setting",
    unit: null,
    decimals: 0,
    description: "Hybrid fixed deploy, as the car shows it",
  },
  "car.tireCompound": { kind: "text", description: "The tires on your car" },
  "replay.speed": { kind: "playback-speed", description: "How fast the replay plays, 1 as it was driven and 0 paused" },
  "replay.hasRace": { kind: "flag", description: "Whether the replay has a race in it" },
  "replay.isOnScreen": { kind: "flag", description: "Whether a replay is on screen" },
  "replay.resumeSpeed": {
    kind: "playback-speed",
    description: "How fast the replay plays once resumed, negative backwards",
  },
  "replay.time": { kind: "duration", description: "Where in the session the replay is" },
  "replay.sessionName": { kind: "text", description: "The session the replay is in" },
  "replay.lap": { kind: "count", description: "The lap the car on camera is on in the replay" },
  "replay.lapsTotal": { kind: "count", description: "Laps in the session the replay is in" },
  "camera.carNumber": { kind: "text", description: "The number of the car on camera" },
  "camera.position": { kind: "count", description: "Where the car on camera stands among all cars" },
  "camera.canShowMyCar": { kind: "flag", description: "Whether you have a car the camera can go to" },
  "camera.group": { kind: "text", description: "The camera group in use, such as TV1" },
  "camera.subCamera": { kind: "text", description: "The camera of that group in use" },
};
