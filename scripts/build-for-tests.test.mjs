import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { TEST_BUILD_GENERATORS, TEST_BUILD_PACKAGES, turboCommand } from "./build-for-tests.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const readJson = (rel) => JSON.parse(readFileSync(path.join(repoRoot, rel), "utf-8"));

describe("build-for-tests (#2089)", () => {
  // Turbo fails on a filter that matches nothing only when every filter does, so a renamed package would be left out.
  it.each(TEST_BUILD_PACKAGES)("%s is a package with a build", (name) => {
    const manifest = `packages/${name.replace("@iracedeck/", "")}/package.json`;

    expect(existsSync(path.join(repoRoot, manifest)), manifest).toBe(true);
    expect(readJson(manifest)).toMatchObject({ name, scripts: { build: expect.any(String) } });
  });

  it.each(TEST_BUILD_GENERATORS)("%s is a root script turbo runs", (name) => {
    expect(readJson("package.json").scripts[name]).toEqual(expect.any(String));
    expect(readFileSync(path.join(repoRoot, "turbo.json"), "utf-8")).toContain(`"//#${name}"`);
  });

  it("asks turbo for the packages and the root's generators in one run", () => {
    expect(turboCommand()).toBe(
      "pnpm exec turbo run build generate:changelog-data generate:license-data --filter=// " +
        "--filter=@iracedeck/audio-scenarios --filter=@iracedeck/deck-core --filter=@iracedeck/icon-composer " +
        "--filter=@iracedeck/voice-packs",
    );
  });
});
