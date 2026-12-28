/**
 * What each single value of the state is: its kind, its unit, how many
 * decimals it is shown with, and one line for the docs (#714). A `Record`
 * over every path, so a field without an entry fails the build.
 */
import type { SimState } from "./state.js";

/** The single values a field can hold. */
type SingleValue = number | string | boolean | null;

/** The path of every single value under `T`: `car.tractionControl1`. A list or a nested object is no single value. */
type SingleValuePath<T> = {
  [Group in keyof T & string]: {
    [Field in keyof T[Group] & string]: T[Group][Field] extends SingleValue ? `${Group}.${Field}` : never;
  }[keyof T[Group] & string];
}[keyof T & string];

/** The path of every single value of the state. */
export type StateFieldPath = SingleValuePath<SimState>;

export interface StateField {
  /** What the value is, which decides how it is written for a reader. `setting` is a number the car shows, without a unit. */
  readonly kind: "setting";
  /** The unit of the value itself, or `null` for a value without one. */
  readonly unit: string | null;
  /** The most decimals it is shown with. */
  readonly decimals: number;
  readonly description: string;
}

function tractionControl(slot: number): StateField {
  return { kind: "setting", unit: null, decimals: 1, description: `Traction control ${slot}, as the car shows it` };
}

export const STATE_FIELDS: Readonly<Record<StateFieldPath, StateField>> = {
  "car.tractionControl1": tractionControl(1),
  "car.tractionControl2": tractionControl(2),
  "car.tractionControl3": tractionControl(3),
  "car.tractionControl4": tractionControl(4),
};
