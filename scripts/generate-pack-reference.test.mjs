// Freshness of the pack-author reference (issue #1066): the committed
// pack-reference.json is what the sources build today. Rebuilt through the
// same module as the generator, off the BUILT `@iracedeck/audio-scenarios`
// dist — CI runs `pnpm build` before `pnpm test`; locally, a missing dist
// fails with a message naming the command.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { importAudioScenarios } from "./lib/catalog-engine.mjs";
import {
  buildPackReferenceData,
  BUNDLED_SCRIPT_PATH,
  PACK_REFERENCE_GENERATE_COMMAND,
  PACK_REFERENCE_PATH,
  packReferenceWithheld,
  serializePackReferenceData,
} from "./lib/pack-reference-data.mjs";

const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");

/** Every bundled callout is a `pit-crew.*` id; the script keys are the whole set the reference must publish. */
const CALLOUT_ID_PREFIX = "pit-crew.";

/**
 * Importing the built audio-scenarios package and rebuilding the whole
 * reference takes about a second alone and ran past Vitest's 5 s per-test
 * default under the full suite's parallel load (#1108, #1190). It runs once,
 * in this file's beforeAll, with this budget of its own (#1818).
 */
const PACK_REFERENCE_SETUP_TIMEOUT_MS = 60_000;

/**
 * Hands back a getter for a value computed in the beforeAll. A computation
 * that threw makes the getter rethrow the same error, so the failure lands on
 * the test that reads the value, with its message, rather than on every test
 * in the file.
 */
function deferred() {
  let read = () => {
    throw new Error(
      `this value was never computed: the beforeAll did not reach it (it timed out after ${PACK_REFERENCE_SETUP_TIMEOUT_MS} ms), or has not run yet`,
    );
  };
  return {
    get: () => read(),
    async compute(work) {
      try {
        const value = await work();
        read = () => value;
      } catch (error) {
        read = () => {
          throw error;
        };
      }
    },
  };
}

describe("pack-reference.json", () => {
  const distExists = deferred();
  const builderType = deferred();
  const expected = deferred();
  const withheld = deferred();

  beforeAll(async () => {
    await distExists.compute(() => existsSync(path.join(repoRoot, "packages/audio-scenarios/dist/index.js")));
    await builderType.compute(async () => typeof (await importAudioScenarios()).buildPackReference);
    await expected.compute(async () => serializePackReferenceData(await buildPackReferenceData()));
    // The withheld features come from the built pit-crew catalog: when it is missing, name the fix rather than
    // failing with a bare module-not-found.
    await withheld.compute(() => {
      if (!existsSync(path.join(repoRoot, "packages/audio-scenarios/dist/catalog/pit-crew/index.js"))) {
        throw new Error(
          "packages/audio-scenarios/dist is missing its pit-crew catalog — this test reads the BUILT package. Run `pnpm build` first.",
        );
      }

      return packReferenceWithheld();
    });
  }, PACK_REFERENCE_SETUP_TIMEOUT_MS);

  it("matches what the catalog, the bundled script and the bundled voice build", () => {
    expect(
      distExists.get(),
      "packages/audio-scenarios/dist is missing — this test reads the BUILT package. Run `pnpm build` first.",
    ).toBe(true);
    // A dist that exists but predates the builder would otherwise fail below
    // with a bare TypeError; name the fix instead.
    expect(
      builderType.get(),
      "packages/audio-scenarios/dist is stale — it has no `buildPackReference`. Run `pnpm build` first.",
    ).toBe("function");

    const committed = readFileSync(path.join(repoRoot, PACK_REFERENCE_PATH), "utf-8");

    expect(
      committed,
      `${PACK_REFERENCE_PATH} is out of date with the catalog, ${BUNDLED_SCRIPT_PATH} or the bundled voice. Run \`${PACK_REFERENCE_GENERATE_COMMAND}\` and commit the result.`,
    ).toBe(expected.get());
    // READ THE MESSAGE before calling this test flaky. The assertion above
    // ("is out of date … Run …") is a real stale artifact: what a clip's text,
    // a contract description or a vocabulary change looks like when the
    // regenerate step was forgotten. A timeout is a starved machine and says
    // nothing about the artifact; since #1190 it can only come from the
    // beforeAll ("Hook timed out" / "never computed"), never from this test.
    // Both were once seen on one afternoon, on two branches, under this one
    // test name, and the timeout nearly bought the stale one a pass (#1108).
  });

  it("publishes exactly the callouts the bundled script scripts, but those a release build does not carry (#1113)", () => {
    const committed = JSON.parse(readFileSync(path.join(repoRoot, PACK_REFERENCE_PATH), "utf-8"));
    const script = JSON.parse(readFileSync(path.join(repoRoot, BUNDLED_SCRIPT_PATH), "utf-8"));
    const withheldContracts = new Set(withheld.get().contracts);
    const scripted = Object.keys(script.scenarios).filter((id) => id.startsWith(CALLOUT_ID_PREFIX));
    const published = scripted.filter((id) => !withheldContracts.has(id));

    // The withheld callouts keep their script entries (the spec keeps them): every one is scripted.
    expect(scripted).toEqual(expect.arrayContaining([...withheldContracts]));
    expect(published.length).toBeGreaterThan(0);
    expect(committed.callouts).toHaveLength(published.length);
    expect(committed.callouts.map((c) => c.id).sort()).toEqual(published.sort());
  });

  // The rejoin traffic warnings do not ship (#1113, the spec's fourth
  // amendment): every plugin has `trafficRejoin` off, so a pack author sees the
  // pit-exit calls only — no rejoin callout, var, condition, case or line.
  it("describes no rejoin traffic warning while every plugin ships trafficRejoin off", () => {
    const committed = JSON.parse(readFileSync(path.join(repoRoot, PACK_REFERENCE_PATH), "utf-8"));
    const vocabulary = [...committed.vocabulary.vars, ...committed.vocabulary.conds, ...committed.vocabulary.cases];
    const traffic = committed.recordingScript.find((g) => g.group === "traffic");

    expect(withheld.get().contracts).toEqual(expect.arrayContaining(["pit-crew.traffic-rejoin-near-first"]));
    expect(committed.callouts.filter((c) => c.id.startsWith("pit-crew.traffic-")).map((c) => c.id)).toEqual([
      "pit-crew.traffic-pit-exit-clear",
      "pit-crew.traffic-pit-exit-merge",
      "pit-crew.traffic-pit-exit-traffic",
    ]);
    expect(vocabulary.filter((v) => /rejoin/i.test(v.name)).map((v) => v.name)).toEqual([]);
    expect(traffic.lines.map((l) => l.base)).toEqual(["pit-exit-clear", "pit-exit-merge", "pit-exit-traffic"]);
    expect(traffic.lines.flatMap((l) => [...l.usedBy, ...l.viaVar]).filter((name) => /rejoin/i.test(name))).toEqual([]);
    expect(JSON.stringify(committed.callouts)).not.toMatch(/rejoin/i);
  });

  it("gives every callout the one sentence on when it fires", () => {
    const committed = JSON.parse(readFileSync(path.join(repoRoot, PACK_REFERENCE_PATH), "utf-8"));
    const undescribed = committed.callouts.filter((c) => c.description.trim() === "").map((c) => c.id);

    expect(undescribed, "callouts with an empty description").toEqual([]);
  });
});
