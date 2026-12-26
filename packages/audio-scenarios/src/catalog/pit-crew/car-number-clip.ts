/**
 * The one way a spoken car number is addressed (issue #1172), shared by every
 * family that names a car: the caution and rolling-start lineups (#1127,
 * #1167), the opponent flags (#1274), the fastest lap (#1571), the sector
 * comparison (#1572) and the gap callouts.
 */
import { poolRef } from "../../dsl.js";

/** The clip group every car number is spoken from (#1127). Each clip already says "car": `car-number/42` is "car forty-two". */
const CAR_NUMBER_GROUP = "car-number";

/**
 * A car number, exactly as the session spells it (`09` and `9` are different
 * clips), as a `car-number` pool reference; `null` when it is absent or blank.
 */
export function carNumberRef(carNumber: string | null | undefined): string | null {
  return typeof carNumber === "string" && carNumber !== "" ? poolRef(CAR_NUMBER_GROUP, carNumber) : null;
}
