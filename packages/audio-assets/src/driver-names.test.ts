import {
  CLOSE_DRIVER_NAMES,
  DRIVER_NAME_ALIASES,
  DRIVER_NAME_GROUPS,
  stripTakeSuffix,
} from "@iracedeck/callout-script";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { audioAssetsPath, VOICE_PACKS } from "./build/index.mjs";
import { loadVoiceConfigs, type VoiceConfig } from "./generate/config.ts";
import { findDriverNameAliasEntries } from "./generate/driver-name-aliases.ts";

// Driver names in the first-party voices (#1580, #2178). A name is one take in
// `names`. A spelling spoken as another listed name plays that name's clip:
// either an alias (`DRIVER_NAME_ALIASES`) or, for another driver, a close name
// (`CLOSE_DRIVER_NAMES`). So every first-party voice records each canonical of
// both maps and no spelling from either: a missing canonical silences every
// spelling of it as well, and a clip for a mapped spelling is one the map never
// plays. A third-party pack may record such a spelling (the plugin plays its
// own clips then) or whole greetings per name, so these are rules for our
// configs, never for `lint:pack`.

const configs = loadVoiceConfigs(path.join(audioAssetsPath, "configs"));
const firstPartyVoices = VOICE_PACKS.flatMap((pack) => [...pack.voices]);
const mapped = { ...DRIVER_NAME_ALIASES, ...CLOSE_DRIVER_NAMES };
const canonicals = [...new Set(Object.values(mapped))].sort();

type Groups = Pick<VoiceConfig, "groups">;

/** Every canonical the voice records no `names` entry for. */
function missingCanonicals(voice: Groups): string[] {
  const recorded = new Set((voice.groups.names ?? []).map((entry) => stripTakeSuffix(entry.name)));

  return canonicals.filter((canonical) => !recorded.has(canonical));
}

/** Every `<group>/<entry>` recording a mapped spelling, with its canonical. */
function mappedEntries(voice: Groups): string[] {
  return findDriverNameAliasEntries(voice, mapped).map(
    ({ group, name, canonical }) => `${group}/${name} (→ ${canonical})`,
  );
}

/** The groups of whole greetings per name the voice has. */
function greetingGroups(voice: Groups): string[] {
  return DRIVER_NAME_GROUPS.filter((group) => group !== "names" && Object.hasOwn(voice.groups, group));
}

/** Every `names` entry whose text does not end in the comma it is recorded with. */
function withoutComma(voice: Groups): string[] {
  return (voice.groups.names ?? []).filter((entry) => !entry.text.endsWith(",")).map((entry) => entry.name);
}

describe("driver names in the first-party voices (#1580, #2178)", () => {
  it("finds a config for every first-party voice", () => {
    expect(firstPartyVoices.length).toBeGreaterThan(0);
    expect(firstPartyVoices.filter((voice) => !configs.has(voice))).toEqual([]);
    expect(canonicals.length).toBeGreaterThan(0);
  });

  it.each(firstPartyVoices)("%s records every canonical of both maps", (voiceId) => {
    expect(missingCanonicals(configs.get(voiceId)!)).toEqual([]);
  });

  it.each(firstPartyVoices)("%s records no spelling of either map", (voiceId) => {
    expect(mappedEntries(configs.get(voiceId)!)).toEqual([]);
  });

  it.each(firstPartyVoices)("%s records a name once, as it sounds at the start of a sentence", (voiceId) => {
    expect(greetingGroups(configs.get(voiceId)!)).toEqual([]);
    expect(withoutComma(configs.get(voiceId)!)).toEqual([]);
  });

  it("gives every first-party voice the same names", () => {
    const [first, ...others] = firstPartyVoices.map((voiceId) => configs.get(voiceId)!.groups.names);

    for (const names of others) expect(names).toEqual(first);
  });

  // Positive controls: each rule fails on the config it guards, edited the one
  // way it exists to catch, so a green run above is not a check that cannot fail.
  describe("each rule fails when broken", () => {
    const groups = configs.get(firstPartyVoices[0])!.groups;
    const names = groups.names ?? [];

    it.each([
      ["an alias", "geoff", "names/geoff (→ jeff)"],
      ["a close name", "tomi", "names/tomi (→ tommy)"],
    ])("%s recorded as a name of its own", (_label, name, expected) => {
      expect(mappedEntries({ groups: { ...groups, names: [...names, { ...names[0], name }] } })).toEqual([expected]);
    });

    it("a canonical removed", () => {
      const without = { groups: { ...groups, names: names.filter((entry) => entry.name !== "jeff") } };

      expect(missingCanonicals(without)).toEqual(["jeff"]);
    });

    it("a greeting group back, and a name without its comma", () => {
      const broken = { groups: { ...groups, "race-end-greeting": names, names: [{ ...names[0], text: "Adam" }] } };

      expect(greetingGroups(broken)).toEqual(["race-end-greeting"]);
      expect(withoutComma(broken)).toEqual([names[0].name]);
    });
  });
});
