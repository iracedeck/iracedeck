/** A number iRacing reports, or `null` where the car or the session has none. */
export function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
