import { DEFAULT_RACE_ENGINEER_VOICE, GlobalSettingsSchema } from "@iracedeck/settings";
import ejs from "ejs";
import { readFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Renders the REAL `partials/race-engineer-settings.ejs` (not a fixture) to pin
 * where the voice controls live: the Race Engineer Voice dropdown stays here,
 * and the voice-pack block (#1034, #1100) does not. Since #1145 that block is
 * `partials/voice-packs.ejs`, the settings window's Voice Packs card, pinned by
 * `voice-packs-partial.test.ts` — so nothing voice-pack related may reappear in
 * this partial on either surface.
 */
const partialsDir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../partials");
const templatePath = path.join(partialsDir, "race-engineer-settings.ejs");

function render(locals: Record<string, unknown>): string {
  return ejs.render(readFileSync(templatePath, "utf-8"), locals, { filename: templatePath });
}

describe("race-engineer-settings voice controls (#1034, #1145)", () => {
  it("renders nothing voice-pack related on either surface — the Voice Packs card owns it (#1145)", () => {
    for (const locals of [{}, { settingsWindow: true }]) {
      const html = render(locals);

      expect(html).not.toContain("ird-voice-pack");
      expect(html).not.toContain("ird-open-voice-packs-folder");
    }
  });

  it("still renders the plain Race Engineer controls on both surfaces", () => {
    for (const locals of [{}, { settingsWindow: true }]) {
      expect(render(locals)).toContain('<ird-voice-select setting="raceEngineerVoice"');
    }
  });

  it("anchors the voice dropdown to `default::default`, so an installed pack cannot win by sorting first", () => {
    // The counterpart of `resolveActiveRaceEngineerVoice`'s anchor: without this
    // attribute the dropdown falls to the first option and disagrees with what
    // the plugin actually plays (issue #1034). The anchor is the managed pack's
    // voice by its composite id, `DEFAULT_RACE_ENGINEER_VOICE` (#1144); a bare
    // `default` would match no option the plugin publishes.
    for (const locals of [{}, { settingsWindow: true }]) {
      expect(render(locals)).toContain(
        `voices="_raceEngineerVoices" labels="_voiceLabels" default="${DEFAULT_RACE_ENGINEER_VOICE}"`,
      );
    }
  });
});

describe("race-engineer-settings, how other drivers are called (#2248)", () => {
  it("offers exactly the values the settings schema takes, with the schema's default", () => {
    const select = /<sdpi-select setting="raceEngineerCallDriversBy" default="(\w+)" global>(.*?)<\/sdpi-select>/s.exec(
      render({ settingsWindow: true }),
    );
    const { raceEngineerCallDriversBy } = GlobalSettingsSchema.shape;
    const offered = [...(select?.[2] ?? "").matchAll(/<option value="(\w+)"/g)].map((match) => match[1]);

    expect(offered).toEqual(["name", "number"]);
    expect(offered.map((value) => raceEngineerCallDriversBy.parse(value))).toEqual(offered);
    expect(select?.[1]).toBe(raceEngineerCallDriversBy.parse(undefined));
  });
});

describe("race-engineer-settings, quiet during a Damage Report (#1996)", () => {
  it("shows the switch checked until it is turned off, as the schema reads it", () => {
    expect(render({ settingsWindow: true })).toContain(
      '<sdpi-checkbox setting="raceEngineerQuietOnDamageReport" label="Quiet during Damage Report" global default="true">',
    );
    expect(GlobalSettingsSchema.parse({}).raceEngineerQuietOnDamageReport).toBe(true);
  });
});

describe("race-engineer-settings, letting a line finish (#1998)", () => {
  it("shows the schema's defaults until they are changed", () => {
    const html = render({ settingsWindow: true });
    const settings = GlobalSettingsSchema.parse({});

    expect(html).toContain(
      `<sdpi-select setting="raceEngineerLetLineFinish" default="${settings.raceEngineerLetLineFinish}" global>`,
    );
    // No `default`: the checkbox reads any value of it as checked.
    expect(html).toContain(
      '<sdpi-checkbox setting="raceEngineerSpotterAlwaysCutsIn" label="Spotter calls always cut in" global></sdpi-checkbox>',
    );
    expect(settings.raceEngineerSpotterAlwaysCutsIn).toBe(false);
  });
});
