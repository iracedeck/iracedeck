/**
 * The names in the Your Name list that are not anybody's first name (#2181):
 * ways to be addressed for a user whose own name is not recorded. They are
 * listed first, under their own heading, so such a user finds them.
 *
 * Keys as `_driverNames` lists them. The list only sorts names into groups:
 * which names exist is still decided by the clips the installed voices have,
 * and a name missing here is listed as an ordinary name. A new generic name is
 * one entry here beside its clips.
 */
export const GENERIC_DRIVER_NAMES: readonly string[] = Object.freeze(["boss", "champ", "driver", "mate"]);

/** Whether `name`, a key of the Your Name list, is one of {@link GENERIC_DRIVER_NAMES}. */
export function isGenericDriverName(name: string): boolean {
  return GENERIC_DRIVER_NAMES.includes(name);
}
