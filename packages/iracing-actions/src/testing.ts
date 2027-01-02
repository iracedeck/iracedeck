/**
 * Test support for other packages' tests (#1814); never imported by production
 * code. Reached as `@iracedeck/iracing-actions/testing`.
 *
 * The usage catalog's lookups by registration: the whole catalog, whether a
 * key is one of its keys, and the descriptor of a registration UUID. A
 * registration takes its descriptor by literal key (`usageDescriptor`, on the
 * barrel); only the tests that hold every registration of every host to a
 * descriptor and back look one up by UUID, here and in `iracing-runtime`'s
 * `actions.test.ts`. Keeping them off the barrel keeps this package's
 * production code to a type-only import of `@iracedeck/usage-data`.
 * Nothing here imports `vitest`.
 */
import { type UsageActionDescriptor, usageKeyOf } from "@iracedeck/usage-data";

import { USAGE_CATALOG, type UsageCatalogKey } from "./actions/usage-catalog.js";

export { USAGE_CATALOG };

/** Whether `key` is an action key of the catalog: an own key, never an inherited name. */
export function isUsageCatalogKey(key: string): key is UsageCatalogKey {
  return Object.hasOwn(USAGE_CATALOG, key);
}

/** The descriptor of the action registered under `uuid`, or `undefined` for an unknown one. */
export function usageDescriptorFor(uuid: string): UsageActionDescriptor | undefined {
  const key = usageKeyOf(uuid);

  return isUsageCatalogKey(key) ? USAGE_CATALOG[key] : undefined;
}
