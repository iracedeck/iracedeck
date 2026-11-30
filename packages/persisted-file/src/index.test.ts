import { describe, expect, it } from "vitest";

import * as persistedFile from "./index.js";

describe("@iracedeck/persisted-file's surface", () => {
  it("exports exactly the spec's names, and never the internal helpers", () => {
    expect(Object.keys(persistedFile).sort()).toEqual(
      [
        "WRITE_RETRY_DELAYS_MS",
        "ecosystemFolderName",
        "isoStamp",
        "nodePersistedFileIo",
        "nonBlank",
        "preserveAside",
        "resolveLocalAppData",
        "sweepStaleTemps",
        "writeFileAtomic",
        "writeFileAtomicSync",
      ].sort(),
    );
  });

  it("keeps the settings store's retry schedule", () => {
    expect(persistedFile.WRITE_RETRY_DELAYS_MS).toEqual([1_000, 2_000, 5_000, 10_000, 30_000]);
  });
});
