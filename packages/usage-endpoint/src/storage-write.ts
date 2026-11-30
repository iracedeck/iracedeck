/**
 * The BigQuery Storage Write API side of the writer: opens a table's default
 * stream with `@google-cloud/bigquery-storage`'s managed writer and appends
 * JSON rows to it. Only the Firebase adapter imports this module; the writer's
 * logic (`bigquery-writer.ts`) and every test work over {@link TableAppender}.
 *
 * The default stream commits each append at once and needs no stream to be
 * created, finalised or committed. The row descriptor is read from the
 * table's own schema when the table is first opened, so the DDL
 * (`bigquery/tables.sql`) is the one definition of the columns. An append
 * whose response carries an error or a row error rejects with a
 * {@link StorageWriteError}, whose message holds the status code and never a
 * row's content.
 */
import { adapt, managedwriter, protos } from "@google-cloud/bigquery-storage";

import type { EncodedRow, OpenTable, TableAppender } from "./bigquery-writer.js";

/** The JSON writer's row list. */
type JsonRows = Parameters<managedwriter.JSONWriter["appendRows"]>[0];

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
export function createStorageWriteOpener(projectId: string, dataset: string = USAGE_DATASET): StorageWriteOpener {
  const client = new managedwriter.WriterClient({ projectId });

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

    const appender: TableAppender = {
      async append(rows: readonly EncodedRow[]) {
        const result = await writer.appendRows(rows as JsonRows).getResult();

        if (result.error) {
          const code = typeof result.error.code === "number" ? result.error.code : undefined;
          throw new StorageWriteError(`append to ${table} failed (status ${code ?? "unknown"})`, code);
        }

        if (result.rowErrors && result.rowErrors.length > 0) {
          throw new StorageWriteError(`append to ${table} refused ${result.rowErrors.length} row(s)`, undefined);
        }
      },
      close() {
        writer.close();
        connection.close();
      },
    };

    return appender;
  };

  return { open, close: () => client.close() };
}
