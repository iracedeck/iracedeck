/**
 * The BigQuery Storage Write API side of the writer: opens a table's default
 * stream with `@google-cloud/bigquery-storage`'s managed writer and appends
 * JSON rows to it. Only the Firebase adapter imports this module; the writer's
 * logic (`bigquery-writer.ts`) and every test work over {@link TableAppender}.
 *
 * The default stream commits each append at once and needs no stream to be
 * created, finalised or committed. The row descriptor is read from the
 * table's own schema when the table is first opened, so the DDL
 * (`bigquery/schema.sql`) is the one definition of the columns. An append
 * whose response carries an error or a row error rejects with a
 * {@link StorageWriteError}, whose message holds the status code and never a
 * row's content.
 *
 * The connection's `error` event always has a listener here. The managed
 * writer emits a connection error it does not retry itself, and with no
 * listener that emit throws out of the gRPC stream as an uncaught exception,
 * which would end the function's process. Such an error rejects the append on
 * its way and breaks the appender, so the next append fails at once and the
 * writer opens a fresh one; an error the managed writer retries itself is
 * left to it, as it was with no listener.
 */
import { adapt, managedwriter, protos } from "@google-cloud/bigquery-storage";

import type { EncodedRow, OpenTable, TableAppender } from "./bigquery-writer.js";

/** The JSON writer's row list. */
type JsonRows = Parameters<managedwriter.JSONWriter["appendRows"]>[0];

/**
 * The status codes the managed writer retries itself, reconnecting on the
 * next write (its `isRetryableError`, `@google-cloud/bigquery-storage` 6.3.0):
 * CANCELLED, DEADLINE_EXCEEDED, ABORTED, INTERNAL, UNAVAILABLE.
 */
const RETRIED_BY_THE_WRITER: ReadonlySet<number> = new Set([1, 4, 10, 13, 14]);

/** The dataset every table lives in (spec §9). */
export const USAGE_DATASET = "usage";

/** An append the Storage Write API refused. `code` is the gRPC status code when it gave one. */
export class StorageWriteError extends Error {
  override readonly name = "StorageWriteError";

  constructor(
    message: string,
    readonly code: number | undefined,
  ) {
    super(message);
  }
}

export type StorageWriteOpener = {
  open: OpenTable;
  /** Closes the client and every connection it opened. */
  close(): void;
};

/** An {@link OpenTable} over the default streams of `projects/<projectId>/datasets/<dataset>`. */
export function createStorageWriteOpener(
  projectId: string,
  dataset: string = USAGE_DATASET,
  /** The managed writer's client; one for `projectId` by default (test hook). */
  client: managedwriter.WriterClient = new managedwriter.WriterClient({ projectId }),
): StorageWriteOpener {
  const open: OpenTable = async (table) => {
    const destinationTable = `projects/${projectId}/datasets/${dataset}/tables/${table}`;
    const stream = await client.getWriteStream({
      streamId: `${destinationTable}/streams/_default`,
      view: protos.google.cloud.bigquery.storage.v1.WriteStreamView.FULL,
    });

    if (!stream.tableSchema) throw new StorageWriteError(`no schema for ${table}`, undefined);

    const protoDescriptor = adapt.convertStorageSchemaToProto2Descriptor(stream.tableSchema, "root");
    const connection = await client.createStreamConnection({
      streamId: managedwriter.DefaultStream,
      destinationTable,
    });
    const writer = new managedwriter.JSONWriter({ connection, protoDescriptor });
    /** The connection error that broke this appender; every later append fails with it. */
    let broken: StorageWriteError | null = null;
    /** The appends on their way, each failed by a connection error. */
    const inFlight = new Set<(error: StorageWriteError) => void>();
    let closing = false;

    const closeNow = (): void => {
      writer.close();
      connection.close();
    };

    // Before any append: an `error` with no listener throws out of the stream.
    connection.onConnectionError((error) => {
      const code = typeof error?.code === "number" ? error.code : undefined;

      if (code !== undefined && RETRIED_BY_THE_WRITER.has(code)) return;

      broken ??= new StorageWriteError(`the connection to ${table} failed (status ${code ?? "unknown"})`, code);

      for (const fail of [...inFlight]) fail(broken);
    });

    const appender: TableAppender = {
      async append(rows: readonly EncodedRow[]) {
        if (broken !== null) throw broken;

        let fail: (error: StorageWriteError) => void = () => {};
        const failed = new Promise<never>((_resolve, reject) => {
          fail = reject;
        });

        inFlight.add(fail);

        let result: Awaited<ReturnType<ReturnType<managedwriter.JSONWriter["appendRows"]>["getResult"]>>;

        try {
          result = await Promise.race([writer.appendRows(rows as JsonRows).getResult(), failed]);
        } finally {
          inFlight.delete(fail);

          if (closing && inFlight.size === 0) {
            try {
              closeNow();
            } catch {
              // Closing a broken connection may throw; the append's own outcome is the one to report.
            }
          }
        }

        if (result.error) {
          const code = typeof result.error.code === "number" ? result.error.code : undefined;
          throw new StorageWriteError(`append to ${table} failed (status ${code ?? "unknown"})`, code);
        }

        if (result.rowErrors && result.rowErrors.length > 0) {
          throw new StorageWriteError(`append to ${table} refused ${result.rowErrors.length} row(s)`, undefined);
        }
      },
      // The writer closes an appender whose append failed, and other requests
      // may still have appends on it: it takes no further one, and the
      // connection closes once those have their answer. Closed under them, they
      // would wait out their request's timeout for rows that may be written.
      close() {
        if (closing) return;

        closing = true;
        broken ??= new StorageWriteError(`the connection to ${table} was closed`, undefined);

        if (inFlight.size === 0) closeNow();
      },
    };

    return appender;
  };

  return { open, close: () => client.close() };
}
