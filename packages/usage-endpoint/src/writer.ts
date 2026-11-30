/**
 * Where the handler's rows go. The BigQuery implementation is
 * `bigquery-writer.ts`; the dev server prints rows (`dev-server.ts`) and the
 * tests record them. The handler and its tests import only this interface, so
 * nothing but the Firebase adapter ever loads a Google package.
 *
 * Each call is one write: the handler calls `appendInstallRows` and then,
 * separately, `appendSessionRows` (spec §8 step 6), so no write holds both
 * kinds of row. A call rejects when the rows were not stored.
 */
import type { ErasureRow, InstallRow, SessionRow } from "./rows.js";

export interface UsageWriter {
  appendInstallRows(rows: readonly InstallRow[]): Promise<void>;
  appendSessionRows(rows: readonly SessionRow[]): Promise<void>;
  appendErasures(rows: readonly ErasureRow[]): Promise<void>;
}
