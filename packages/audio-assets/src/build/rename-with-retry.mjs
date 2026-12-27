import { renameSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

/** What Windows answers a rename onto a file another process has open. */
const BUSY_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);

/** How long to wait before each retry, in ms; copying a clip out of the cache takes far less. */
export const RENAME_RETRY_DELAYS_MS = Object.freeze([50, 200, 1000]);

/**
 * `renameSync`, tried again when the destination is briefly in use (#2088).
 *
 * The scenario harness and `stage:dev-voices` can both fill a cold clip cache
 * at the same time, from two processes the in-process cache lock does not span.
 * Both write the same bytes, so whichever lands last is right; but on Windows
 * a rename fails while the other process is copying that file out.
 *
 * @param {string} from
 * @param {string} to
 * @param {{ rename?: (from: string, to: string) => void; wait?: (ms: number) => Promise<unknown> }} [seams]
 */
export async function renameWithRetry(from, to, { rename = renameSync, wait = sleep } = {}) {
  for (const delay of RENAME_RETRY_DELAYS_MS) {
    try {
      return rename(from, to);
    } catch (err) {
      if (!BUSY_CODES.has(/** @type {NodeJS.ErrnoException} */ (err).code ?? "")) throw err;
    }

    await wait(delay);
  }

  return rename(from, to);
}
