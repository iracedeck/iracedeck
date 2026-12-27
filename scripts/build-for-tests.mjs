/**
 * Builds what the test suite reads, and nothing else (#2089): run by the test
 * shards in `.github/workflows/ci-test.yml`, before `pnpm test`.
 *
 * The suite runs against sources (`vitest.config.ts` aliases every package to
 * its `src/`), so most of it needs no build at all. A few tests start a script
 * that loads a built package, or read the generated changelog and license data.
 * The packages below, with what they depend on, and the two generators cover
 * those. The `Build everything` job beside the shards builds the rest, so a
 * package that no longer builds still fails the pull request.
 *
 * When a test starts to need another built package it fails in CI and passes on
 * a developer's machine, where everything is built: add the package here.
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import url from "node:url";

/** The packages whose built output a test loads; turbo adds what they depend on. */
export const TEST_BUILD_PACKAGES = [
  "@iracedeck/audio-scenarios",
  "@iracedeck/deck-core",
  "@iracedeck/icon-composer",
  "@iracedeck/voice-packs",
];

/** The root tasks whose generated files a test reads. */
export const TEST_BUILD_GENERATORS = ["generate:changelog-data", "generate:license-data"];

/** The one turbo command that builds both; `//` is turbo's name for the root package. */
export function turboCommand() {
  const filters = ["//", ...TEST_BUILD_PACKAGES].map((name) => `--filter=${name}`);
  return ["pnpm", "exec", "turbo", "run", "build", ...TEST_BUILD_GENERATORS, ...filters].join(" ");
}

if (process.argv[1] && import.meta.url === url.pathToFileURL(path.resolve(process.argv[1])).href) {
  // One string through a shell: on Windows `pnpm` is a `.cmd`, which needs one, and nothing in it is an input.
  process.exitCode = spawnSync(turboCommand(), { stdio: "inherit", shell: true }).status ?? 1;
}
