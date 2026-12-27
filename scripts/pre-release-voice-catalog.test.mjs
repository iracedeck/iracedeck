import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { RELEASE_DOWNLOAD_BASE } from "../packages/app-constants/src/voice-pack-catalog-location.ts";
import { RELEASE_DOWNLOAD_BASE as PACKER_DOWNLOAD_BASE } from "../packages/audio-assets/scripts/pack-voice.mjs";
import { preReleaseVoicePackCatalogUrl } from "../packages/voice-packs/src/voice-pack-catalog-base.ts";
import { parseVoicePackCatalog } from "../packages/voice-packs/src/voice-pack-catalog.ts";
import { assertReleaseTag, buildPreReleaseVoiceCatalog, parseArgs } from "./pre-release-voice-catalog.mjs";

const VERSION = "3.12.0-dev.0";

let root;
let entriesDir;
let archivesDir;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "ird-pre-release-catalog-"));
  entriesDir = path.join(root, "catalog");
  archivesDir = path.join(root, "archives");
  mkdirSync(entriesDir);
  mkdirSync(archivesDir);
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A committed entry and the archive it names. */
function writePack(id, content = `the ${id} archive`) {
  const name = `${id}-2.0.2.zip`;
  const entry = {
    id,
    label: id,
    version: "2.0.2",
    voices: [{ id, label: id }],
    bytes: Buffer.byteLength(content),
    sha256: createHash("sha256").update(content).digest("hex"),
    url: `${PACKER_DOWNLOAD_BASE}/voices-${id}-2.0.2/${name}`,
    minPluginVersion: "3.12.0",
  };

  writeFileSync(path.join(entriesDir, `${id}.json`), JSON.stringify(entry));
  writeFileSync(path.join(archivesDir, name), content);

  return entry;
}

const build = (options = {}) => buildPreReleaseVoiceCatalog({ version: VERSION, entriesDir, archivesDir, ...options });

describe("buildPreReleaseVoiceCatalog (#2099)", () => {
  it("changes only where each pack is downloaded from", () => {
    const entries = [writePack("default"), writePack("terse")];

    expect(parseVoicePackCatalog(JSON.parse(build({ tag: `v${VERSION}` })))).toEqual(
      entries.map((entry) => ({
        ...entry,
        url: `https://github.com/iracedeck/iracedeck/releases/download/v${VERSION}/${entry.id}-2.0.2.zip`,
      })),
    );
  });

  it("puts the packs on the release the plugin asks for its catalog", () => {
    writePack("default");
    const [entry] = JSON.parse(build()).packs;

    expect(path.posix.dirname(entry.url)).toBe(path.posix.dirname(preReleaseVoicePackCatalogUrl(VERSION)));
  });

  it("writes nothing for a stable version", () => {
    writePack("default");

    expect(build({ version: "3.12.0", tag: "v3.12.0" })).toBeUndefined();
  });

  it.each(["v3.12.0-dev.1", "v3.12.0", "3.12.0-dev.0"])("refuses the tag %s on this version", (tag) => {
    writePack("default");

    expect(() => build({ tag })).toThrow(/looks for its voices on the release v3\.12\.0-dev\.0/);
  });

  it("refuses a missing archive", () => {
    writePack("default");
    rmSync(path.join(archivesDir, "default-2.0.2.zip"));

    expect(() => build()).toThrow(/default: .*is missing/);
  });

  it("refuses an archive with other bytes", () => {
    writePack("default");
    writeFileSync(path.join(archivesDir, "default-2.0.2.zip"), "The default archive");

    expect(() => build()).toThrow(/default: default-2\.0\.2\.zip .* is not what its entry names/);
  });

  it("refuses an empty catalog, which would leave the plugin with no voice at all", () => {
    expect(() => build()).toThrow(/holds no catalog entry/);
  });

  it("reads the same release address as the packer writes", () => {
    expect(RELEASE_DOWNLOAD_BASE).toBe(PACKER_DOWNLOAD_BASE);
  });
});

describe("assertReleaseTag", () => {
  it.each([
    ["3.12.0-dev.0", "v3.12.0-dev.0"],
    ["3.12.0-rc.1", "v3.12.0-rc.1"],
    ["3.12.0", "v3.12.0"],
  ])("takes %s released as %s", (version, tag) => {
    expect(() => assertReleaseTag(version, tag)).not.toThrow();
  });

  it.each([
    ["3.12.0-rc.1", "v3.12.0-rc.2"],
    ["3.12.0", "v3.12.1"],
    // The plugin's address drops build metadata, so this release would never be asked.
    ["3.12.0-dev.1+abc", "v3.12.0-dev.1+abc"],
    ["3.12.0+build-linux", "v3.12.0+build-linux"],
    ["3.12.0", ""],
  ])("refuses %s released as %j", (version, tag) => {
    expect(() => assertReleaseTag(version, tag)).toThrow(/looks for its voices/);
  });
});

describe("parseArgs", () => {
  it("reads a tag alone, for the check before anything is published", () => {
    expect(parseArgs(["--tag", "v1"]).tag).toBe("v1");
  });

  it("reads the two paths and the tag", () => {
    expect(parseArgs(["--archives", "a", "--out", "b", "--tag", "v1"])).toEqual({
      archivesDir: "a",
      outFile: "b",
      tag: "v1",
    });
    expect(parseArgs(["--archives", "a", "--out", "b"]).tag).toBeUndefined();
  });

  it.each([
    [[]],
    [["--archives", "a"]],
    [["--archives", "a", "--tag", "v1"]],
    [["--archives", "a", "--out"]],
    [["--archives", "--out", "b"]],
    [["--nope", "x"]],
  ])("refuses %j", (argv) => {
    expect(() => parseArgs(argv)).toThrow(/usage/);
  });
});
