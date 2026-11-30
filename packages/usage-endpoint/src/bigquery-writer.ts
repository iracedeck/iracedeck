/**
 * The BigQuery {@link UsageWriter} (spec §9): each call appends its rows to
 * one table through a {@link TableAppender}, which the Firebase adapter opens
 * on the Storage Write API's default stream (`storage-write.ts`). This module
 * imports no Google package, so its logic is tested over a fake appender.
 *
 * - **One appender per table, opened on first use and reused** by the
 *   requests an instance serves. An append that fails closes it and forgets
 *   it, so the next request opens a fresh one rather than writing into a
 *   broken connection; the failure itself reaches the handler, which answers
 *   `503`.
 * - **DATE columns are encoded as dates.** Rows carry `YYYY-MM-DD` strings
 *   (`rows.ts`); the Storage Write API's JSON encoder writes a DATE from a
 *   `Date`, so each table's {@link DATE_COLUMNS} are converted at UTC
 *   midnight here and nothing else is touched.
 */
import {
  DATE_COLUMNS,
  type ErasureRow,
  type InstallRow,
  type SessionRow,
  USAGE_TABLES,
  type UsageTable,
} from "./rows.js";
import type { UsageWriter } from "./writer.js";

/** A row as the Storage Write API's JSON encoder takes it. */
export type EncodedRow = Record<string, unknown>;

/** Appends rows to one table; rejects when they were not stored. */
export interface TableAppender {
  append(rows: readonly EncodedRow[]): Promise<void>;
  close(): void;
}

export type OpenTable = (table: UsageTable) => Promise<TableAppender>;

/** A row of `table` with its DATE columns turned into `Date`s at UTC midnight. */
export function encodeRow(table: UsageTable, row: object): EncodedRow {
  const encoded: EncodedRow = { ...row };

  for (const column of DATE_COLUMNS[table]) {
    const value = encoded[column];

    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      throw new TypeError(`${table}.${column} is not a YYYY-MM-DD date`);
    }

    encoded[column] = new Date(`${value}T00:00:00Z`);
  }

  return encoded;
}

export type BigQueryWriter = UsageWriter & {
  /** Closes every open appender. */
  close(): void;
};

/** The writer over `openTable`. */
export function createBigQueryWriter(openTable: OpenTable): BigQueryWriter {
  const open = new Map<UsageTable, Promise<TableAppender>>();

  const appenderFor = (table: UsageTable): Promise<TableAppender> => {
    let appender = open.get(table);

    if (appender === undefined) {
      appender = openTable(table);
      open.set(table, appender);
      // A table that failed to open is opened again by the next request.
      appender.catch(() => {
        if (open.get(table) === appender) open.delete(table);
      });
    }

    return appender;
  };

  const append = async (table: UsageTable, rows: readonly object[]): Promise<void> => {
    if (rows.length === 0) return;

    const encoded = rows.map((row) => encodeRow(table, row));
    const pending = appenderFor(table);
    const appender = await pending;

    try {
      await appender.append(encoded);
    } catch (error) {
      if (open.get(table) === pending) open.delete(table);

      try {
        appender.close();
      } catch {
        // Closing a broken connection may throw too; the append's failure is the one to report.
      }

      throw error;
    }
  };

  return {
    appendInstallRows: (rows: readonly InstallRow[]) => append(USAGE_TABLES.install, rows),
    appendSessionRows: (rows: readonly SessionRow[]) => append(USAGE_TABLES.session, rows),
    appendErasures: (rows: readonly ErasureRow[]) => append(USAGE_TABLES.erasures, rows),
    close() {
      const appenders = [...open.values()];
      open.clear();

      // A throwing close must not become an unhandled rejection, which would
      // take the instance down; there is nobody left to report it to.
      for (const pending of appenders) {
        pending.then(
          (appender) => {
            try {
              appender.close();
            } catch {
              // Closing a broken connection may throw; it is being dropped anyway.
            }
          },
          () => undefined,
        );
      }
    },
  };
}
