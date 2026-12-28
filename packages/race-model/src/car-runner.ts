/**
 * Runs the part of a step that is one car's, so that the caller can keep one
 * car's throw from the rest of the field.
 *
 * @returns Whether it ran to its end; false = it threw, and the caller caught it
 */
export type CarRunner = (unit: () => void) => boolean;

/** Catches nothing: the default, so that a test of a step stays loud. */
export const runCarDirectly: CarRunner = (unit) => {
  unit();

  return true;
};
