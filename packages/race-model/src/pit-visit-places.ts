/**
 * What a visit to the pits did to the player's place, counted car by car
 * (#1756, #2027).
 *
 * The places lost are the cars that went from behind the player to ahead,
 * minus those that went from ahead to behind. A car that could not be compared
 * is left out, so a loss or a gain can be a place off. "No places lost" is a
 * stronger claim, which one unseen car makes false, so two more numbers say
 * how much a zero is worth: for how many of the cars that were behind, the only
 * ones that can cost a place, the outcome is certain, and how many may have
 * cost one without certainty.
 *
 * The caller follows the visit and says who was where. It hands over
 * competitors only: never the player, a pace car or a spectator.
 */

/** One competitor the race order ranked when the visit began. */
export type PitVisitRival = {
  /** Whether it was behind the player when the visit began. */
  wasBehind: boolean;
  /** Its class when the visit began; `null` when the sim gave none. */
  classBefore: number | null;
  /** Its class now; `null` when the sim gives none. */
  classNow: number | null;
  /** Its place in the race order now, 1-based; `0` when it has none. */
  placeNow: number;
  /** Whether the same entrant still has the slot; `null` when that can't be told. */
  sameEntrant: boolean | null;
  /** Whether it was followed for the whole visit; `false` when a replay watched meanwhile hid what became of it. */
  followed: boolean;
};

export type PitVisitPlacesInput = {
  /** The player's place in the same order now, 1-based. */
  playerPlace: number;
  /** The player's class when the visit began; `null` when the sim gave none. */
  playerClassBefore: number | null;
  /** The player's class now; `null` when the sim gives none. */
  playerClassNow: number | null;
  isMultiClass: boolean;
  rivals: readonly PitVisitRival[];
};

export type PitVisitPlaces = {
  /** Net places lost: negative for a net gain. In the player's class in a multi-class race. */
  placesLost: number;
  /** Cars that went from behind the player to ahead. */
  lost: number;
  /** Cars that went from ahead of the player to behind. */
  gained: number;
  /**
   * Cars behind the player before the visit whose outcome is certain. Stricter
   * than what `placesLost` compares: a car whose class before the visit is
   * unknown can count in `lost` and still be uncounted here.
   */
  carsBehindCounted: number;
  /** Cars behind the player before the visit that may have cost a place, without certainty. */
  carsBehindUncounted: number;
};

/** Count what the visit did to the player's place (see the module header). */
export function comparePitVisitPlaces(input: PitVisitPlacesInput): PitVisitPlaces {
  const { playerPlace, rivals } = input;
  let lost = 0;
  let gained = 0;
  let carsBehindCounted = 0;
  let carsBehindUncounted = 0;

  for (const rival of rivals) {
    if (isCompared(rival, input)) {
      if (rival.wasBehind && rival.placeNow < playerPlace) lost++;
      else if (!rival.wasBehind && rival.placeNow > playerPlace) gained++;
    }

    if (!rival.wasBehind || cannotHaveCostAPlace(rival, input)) continue;

    if (isKnown(rival, input)) carsBehindCounted++;
    else if (!isSurelyStillBehind(rival, playerPlace)) carsBehindUncounted++;
  }

  return { placesLost: lost - gained, lost, gained, carsBehindCounted, carsBehindUncounted };
}

/**
 * Whether `placesLost` compares the car: the same entrant, followed, in the
 * order now and in the player's class now. Any number is a class here, a
 * negative one included. Two classes that differ rule a car out whatever
 * `isMultiClass` says, and a missing one only in a multi-class race.
 */
function isCompared(rival: PitVisitRival, { playerClassNow, isMultiClass }: PitVisitPlacesInput): boolean {
  if (!rival.followed || rival.sameEntrant !== true || rival.placeNow <= 0) return false;

  if (rival.classNow === null || playerClassNow === null) return !isMultiClass;

  return rival.classNow === playerClassNow;
}

/** Whether the car can't have cost the player a place: gone from the order, another entrant now, or in another class from the start. */
function cannotHaveCostAPlace(rival: PitVisitRival, { playerClassBefore, isMultiClass }: PitVisitPlacesInput): boolean {
  if (rival.placeNow <= 0 || rival.sameEntrant === false) return true;

  return (
    isMultiClass &&
    isReadableClass(rival.classBefore) &&
    isReadableClass(playerClassBefore) &&
    rival.classBefore !== playerClassBefore
  );
}

/**
 * Whether what became of the car is certain: compared, with a class that could
 * be read on both sides of the visit and is the player's on both. A car that
 * left the world can read a negative class while the order still ranks it, so a
 * negative class is no reading here.
 */
function isKnown(rival: PitVisitRival, input: PitVisitPlacesInput): boolean {
  return (
    isCompared(rival, input) &&
    isReadableClass(rival.classBefore) &&
    isReadableClass(rival.classNow) &&
    rival.classBefore === rival.classNow &&
    rival.classBefore === input.playerClassBefore
  );
}

/**
 * Whether the car is behind the player now whatever else can't be told of it.
 * The order keeps a car that left the race at its last place, and such a car
 * can lose its class and its name, which would otherwise make every later
 * visit unsure. A car nobody followed is no such case: its place may be wrong.
 */
function isSurelyStillBehind(rival: PitVisitRival, playerPlace: number): boolean {
  return rival.followed && rival.placeNow > playerPlace;
}

function isReadableClass(value: number | null): value is number {
  return value !== null && value >= 0;
}
