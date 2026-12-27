#!/usr/bin/env node
/**
 * Writes the voice catalog a pre-release carries on its own GitHub release
 * (#2099), which a pre-release plugin reads before the website's.
 *
 * Usage: tsx scripts/pre-release-voice-catalog.mjs --archives <dir> --out <file> [--tag <tag>]
 *
 * It is the committed catalog (`packages/audio-assets/catalog/`) with one thing
 * changed: each entry's `url` names the zip attached to the SAME release, since
 * a `-dev` tag publishes no pack anywhere else. Version, size and sha-256 stay
 * the committed ones, so a tester who moves to the final release with unchanged
 * packs has nothing to download.
 *
 * The release's address comes from the function the plugin itself asks with
 * (`preReleaseVoicePackCatalogUrl`), so the two cannot disagree. What could
 * still leave a tester without voices is refused here, before anything is
 * attached: a tag that is not the plugin's version, a zip that is missing, and
 * a zip whose bytes are not its entry's.
 *
 * A stable version gets no such file. The run then writes nothing and succeeds,
 * so the workflow needs no condition of its own around it.
 *
 * Run with tsx: the schema and the address come from the voice-packs TS source
 * (see scripts/lib/voice-catalog-data.mjs), whose dependencies must be built.
 *
 * Design record: docs/superpowers/specs/2026-12-27-issue-2099-pre-release-voice-catalog.md.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";

import { preReleaseVoicePackCatalogUrl } from "../packages/voice-packs/src/voice-pack-catalog-base.ts";
import {
  buildVoiceCatalogData,
  serializeVoiceCatalogData,
  VOICE_CATALOG_ENTRIES_DIR,
} from "./lib/voice-catalog-data.mjs";

const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");

const USAGE = "usage: tsx scripts/pre-release-voice-catalog.mjs --archives <dir> --out <file> [--tag <tag>]";

/**
 * @param {readonly string[]} argv — everything after the script path
 * @returns {{ archivesDir: string; outFile: string; tag: string | undefined }}
 */
export function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const values = {};

  for (let i = 0; i < argv.length; i += 2) {
    const [name, value] = [argv[i], argv[i + 1]];

    if (!["--archives", "--out", "--tag"].includes(name)) throw new Error(`unknown argument "${name}" — ${USAGE}`);
    if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value — ${USAGE}`);

    values[name] = value;
  }

  if (!values["--archives"] || !values["--out"]) throw new Error(USAGE);

  return { archivesDir: values["--archives"], outFile: values["--out"], tag: values["--tag"] };
}

/**
 * The catalog for `version`'s own release, or `undefined` for a stable version.
 *
 * @param {object} options
 * @param {string} options.version — the plugin version the release carries
 * @param {string} [options.tag] — the tag being released; absent on a dry run
 * @param {string} options.entriesDir — the committed catalog entries
 * @param {string} options.archivesDir — the zips this run made
 * @returns {string | undefined} the file's text
 */
export function buildPreReleaseVoiceCatalog({ version, tag, entriesDir, archivesDir }) {
  if (tag !== undefined && tag !== `v${version}`) {
    throw new Error(
      `the tag is ${tag} but the plugin's version is ${version}: the plugin looks for its voices on the release v${version}`,
    );
  }

  const catalogUrl = preReleaseVoicePackCatalogUrl(version);

  if (catalogUrl === undefined) return undefined;

  const data = buildVoiceCatalogData(entriesDir);

  if (data.packs.length === 0) throw new Error(`${entriesDir} holds no catalog entry`);

  const packs = data.packs.map((entry) => {
    const name = path.posix.basename(new URL(entry.url).pathname);
    const archive = path.join(archivesDir, name);

    if (!existsSync(archive)) throw new Error(`${entry.id}: ${archive} is missing, so its catalog entry would 404`);

    const bytes = readFileSync(archive);
    const sha256 = createHash("sha256").update(bytes).digest("hex");

    if (sha256 !== entry.sha256 || bytes.length !== entry.bytes) {
      throw new Error(`${entry.id}: ${name} (sha256 ${sha256}, ${bytes.length} bytes) is not what its entry names`);
    }

    return { ...entry, url: new URL(name, catalogUrl).href };
  });

  return serializeVoiceCatalogData({ ...data, packs });
}

function main() {
  const { archivesDir, outFile, tag } = parseArgs(process.argv.slice(2));
  const { version } = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf-8"));
  const text = buildPreReleaseVoiceCatalog({
    version,
    tag,
    entriesDir: path.join(repoRoot, VOICE_CATALOG_ENTRIES_DIR),
    archivesDir: path.resolve(repoRoot, archivesDir),
  });

  if (text === undefined) {
    console.log(`${version} is a stable version: its voices come from the website's catalog, nothing written`);

    return;
  }

  const file = path.resolve(repoRoot, outFile);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text, "utf-8");
  console.log(`Wrote ${file} for v${version}`);
}

// Run only as the entry script, so a test can import the builder.
if (process.argv[1] && path.resolve(process.argv[1]) === url.fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
