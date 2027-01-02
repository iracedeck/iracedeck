/** Every default in key-bindings.json is one the field can read and the plugin can send (#2279). */
import { parseDefaultKeyBinding } from "@iracedeck/app-constants";
import { UNREADABLE_BINDING_DEFAULTS_RESTORED_KEY } from "@iracedeck/settings";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { MEDIA_CAPTURE_UNREADABLE_BINDING_DEFAULTS } from "../actions/media-capture/unreadable-binding-defaults.js";

type BindingRow = { default: string; setting: string; clearedMarker?: string };

const ROWS = Object.values(
  JSON.parse(readFileSync(new URL("../actions/data/key-bindings.json", import.meta.url), "utf8")) as Record<
    string,
    BindingRow[]
  >,
).flat();

describe("the defaults in key-bindings.json", () => {
  // That a key the field can read can also be sent is deck-core's scan-code-map.test.ts.
  it("all name a key iRaceDeck knows", () => {
    const withDefault = ROWS.filter((row) => row.default !== "");

    expect(withDefault.length).toBeGreaterThan(100);
    expect(withDefault.filter((row) => parseDefaultKeyBinding(row.default) === undefined)).toEqual([]);
  });

  it("include what the one-time restore stores, with the marker that keeps it off a Clear", () => {
    for (const [setting, text] of Object.entries(MEDIA_CAPTURE_UNREADABLE_BINDING_DEFAULTS)) {
      expect(ROWS).toContainEqual(
        expect.objectContaining({ setting, default: text, clearedMarker: UNREADABLE_BINDING_DEFAULTS_RESTORED_KEY }),
      );
    }
  });
});
