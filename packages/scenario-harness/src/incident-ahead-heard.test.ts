/**
 * What the incident-ahead buttons are HEARD to say (issue #1979), through the
 * harness's whole stack: a corner the player has already reached is not named,
 * so each button puts the player before its corner first, whatever preset the
 * tester applied before it.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { type ClipDurations, useHeardRig } from "./heard-rig.test-util.js";

const CLIP_MS: ClipDurations = [[/\/(incident-ahead|corner-names)\//, 2000]];

const HOT_LAP = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "presets", "telemetry", "hot-lap.json"), "utf8"),
) as Record<string, unknown>;

describe("what the incident-ahead buttons are heard to say (issue #1979)", () => {
  const { boot, apply, press, heard } = useHeardRig(CLIP_MS);

  it.each<readonly [id: string, line: readonly string[]]>([
    ["incident-ahead-corner", ["incident-ahead/in-corner", "corner-names/eau-rouge"]],
    [
      "incident-ahead-corner-multiple",
      ["incident-ahead/in-corner", "corner-names/turn-5", "incident-ahead/multiple-cars"],
    ],
    ["incident-ahead-no-corner", ["incident-ahead/ahead"]],
    ["incident-ahead-no-corner-multiple", ["incident-ahead/ahead", "incident-ahead/multiple-cars"]],
    ["incident-ahead-unrecorded-corner", ["incident-ahead/ahead"]],
    ["incident-ahead-last-corner", ["incident-ahead/ahead"]],
  ])("%s, with the hot-lap preset applied", (id, line) => {
    boot("race");
    apply([{ patch: HOT_LAP, tick: true }]);
    press(id);

    expect(heard()).toEqual(line);
  });
});
