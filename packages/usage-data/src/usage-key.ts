/**
 * The action key an action's counts are reported under (spec §5.3): derived
 * from its registration UUID, never declared, so it cannot drift from the
 * UUID, which is already a published contract.
 */

/**
 * The last dot-separated segment of an action's UUID:
 * `com.iracedeck.sd.core.fuel-service` → `fuel-service`. A UUID without a dot
 * is its own key. Whether the result is a valid wire slug is checked where the
 * report is built, and a key that is not one is left out of it.
 */
export function usageKeyOf(uuid: string): string {
  const lastDot = uuid.lastIndexOf(".");

  return lastDot === -1 ? uuid : uuid.slice(lastDot + 1);
}
