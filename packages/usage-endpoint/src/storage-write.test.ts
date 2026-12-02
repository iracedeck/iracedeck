import { managedwriter, protos } from "@google-cloud/bigquery-storage";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

import { createStorageWriteOpener, StorageWriteError } from "./storage-write.js";

const { Type, Mode } = protos.google.cloud.bigquery.storage.v1.TableFieldSchema;

/**
 * The gRPC bidi stream the managed writer's `StreamConnection` writes to: it
 * records each request and lets a test emit what the server would.
 */
class FakeDuplex extends EventEmitter {
  destroyed = false;
  closed = false;
  readonly written: unknown[] = [];

  write(request: unknown, callback?: (error?: Error | null) => void): boolean {
    this.written.push(request);
    callback?.(null);

    return true;
  }

  end(): void {
    this.closed = true;
  }

  destroy(): void {
    this.destroyed = true;
  }
}

/** A gRPC error as the stream emits one: a message and a numeric status code. */
function grpcError(code: number): Error {
  return Object.assign(new Error(`status ${code}`), { code });
}

/**
 * A real managed `WriterClient` and its real `StreamConnection` and JSON
 * writer, over a fake transport (`setClient`): only the network is faked, so
 * the library's own error handling is what the appender meets.
 */
function openerOverFakeTransport() {
  const streams: FakeDuplex[] = [];
  const transport = {
    initialize: async () => {},
    getWriteStream: async () => [
      {
        tableSchema: { fields: [{ name: "n", type: Type.INT64, mode: Mode.NULLABLE }] },
      },
    ],
    appendRows: () => {
      const stream = new FakeDuplex();

      streams.push(stream);

      return stream;
    },
    close: async () => {},
  };
  const client = new managedwriter.WriterClient({ projectId: "p" });

  client.setClient(transport as unknown as Parameters<typeof client.setClient>[0]);

  return { opener: createStorageWriteOpener("p", "usage", client), streams };
}

// INVALID_ARGUMENT: not one the managed writer retries.
const NOT_RETRIED = 3;

describe("closing the Storage Write appender", () => {
  it("waits for the appends of other requests, and takes no further one", async () => {
    const { opener, streams } = openerOverFakeTransport();
    const appender = await opener.open("install_reports");
    const first = appender.append([{ n: 1 }]);
    const second = appender.append([{ n: 2 }]);
    const failed = first.then(
      () => null,
      (error: unknown) => error,
    );

    streams[0].emit("data", { error: { code: 3, message: "refused" } });
    expect(await failed).toBeInstanceOf(StorageWriteError);
    // What the writer does with an appender whose append failed.
    appender.close();

    expect(streams[0].closed || streams[0].destroyed).toBe(false);
    await expect(appender.append([{ n: 3 }])).rejects.toBeInstanceOf(StorageWriteError);

    streams[0].emit("data", {});
    await expect(second).resolves.toBeUndefined();
    expect(streams[0].closed || streams[0].destroyed).toBe(true);
  });

  it("closes at once, and once, with no append on its way", async () => {
    const { opener, streams } = openerOverFakeTransport();
    const appender = await opener.open("install_reports");

    appender.close();
    appender.close();

    expect(streams[0].closed || streams[0].destroyed).toBe(true);
  });
});

describe("the Storage Write appender's connection errors", () => {
  it("an error while an append is on its way rejects that append, and nothing is thrown out of the stream", async () => {
    const { opener, streams } = openerOverFakeTransport();
    const appender = await opener.open("install_reports");
    const pending = appender.append([{ n: 1 }]);
    const settled = pending.then(
      () => "resolved",
      (error: unknown) => error,
    );

    expect(streams[0].written).toHaveLength(1);
    expect(() => streams[0].emit("error", grpcError(NOT_RETRIED))).not.toThrow();
    await expect(settled).resolves.toBeInstanceOf(Error);
  });

  it("an error with no append on its way breaks the appender, so the next append fails and the writer reopens", async () => {
    const { opener, streams } = openerOverFakeTransport();
    const appender = await opener.open("install_reports");

    expect(() => streams[0].emit("error", grpcError(NOT_RETRIED))).not.toThrow();

    const failure = await appender.append([{ n: 1 }]).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(StorageWriteError);
    expect((failure as StorageWriteError).code).toBe(NOT_RETRIED);
    // Nothing was sent into the broken connection.
    expect(streams.flatMap((stream) => stream.written)).toEqual([]);
  });

  it("an error the managed writer retries itself is left to it: the appender stays usable", async () => {
    const { opener, streams } = openerOverFakeTransport();
    const appender = await opener.open("install_reports");
    // UNAVAILABLE, with no append on its way: the writer reconnects on the next write.
    const UNAVAILABLE = 14;

    expect(() => streams[0].emit("error", grpcError(UNAVAILABLE))).not.toThrow();

    const pending = appender.append([{ n: 1 }]);

    expect(streams.flatMap((stream) => stream.written)).toHaveLength(1);
    // The server's answer accepts it.
    streams.at(-1)!.emit("data", {});
    await expect(pending).resolves.toBeUndefined();
  });
});
