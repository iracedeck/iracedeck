import { DEFAULT_REPLAY_MARKER_VIEW, REPLAY_MARKER_VIEWS } from "@iracedeck/app-constants";
import { readFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The marker jump cameras (#2023) are declared once in
 * `@iracedeck/app-constants`; the Replay card's `<sdpi-select>` writes them out
 * by hand because an `.ejs` file cannot import. An option the schema does not
 * accept would be stored and read back as the default, so the markup is pinned here,
 * as `replay-jump-playback-constants.test.ts` pins its neighbour.
 */
const partialsDir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../partials");
const partial = readFileSync(path.join(partialsDir, "global-common-replay.ejs"), "utf-8");
const select = /<sdpi-select[^>]*setting="replayMarkerView"[\s\S]*?<\/sdpi-select>/.exec(partial)?.[0] ?? "";

describe("global-common-replay.ejs marker jump camera (#2023)", () => {
  it("binds a global select to the setting, pre-selecting the schema's default", () => {
    expect(select).toMatch(/<sdpi-select[^>]*\sglobal[\s>]/);
    expect(select).toContain(`default="${DEFAULT_REPLAY_MARKER_VIEW}"`);
  });

  it("offers exactly the views the schema accepts, in their declared order", () => {
    const offered = [...select.matchAll(/<option value="([\w-]+)"/g)].map((m) => m[1]);

    expect(offered).toEqual([...REPLAY_MARKER_VIEWS]);
  });
});
