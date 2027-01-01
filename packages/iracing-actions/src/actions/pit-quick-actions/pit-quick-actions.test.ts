import { dataUriToSvg, migrateLegacyActionToMode } from "@iracedeck/deck-core";
import { BORDER_DEFAULTS, parseIconTitleDefaults } from "@iracedeck/icon-composer";
import { silentLogger } from "@iracedeck/logger";
import { createFakeCommander } from "@iracedeck/sim-contract/testing";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import windshieldTemplate from "../../../icons/pit-quick-actions-windshield.svg";
import { boldTextWidth } from "../../shared/dial-text-width.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { PitQuickActions } from "./pit-quick-actions.js";

/** The side of the square every key is drawn in (the templates' viewBox). */
const KEY_SIZE = 144;

let deck: NeutralDeck;

beforeEach(async () => {
  deck = await NeutralDeck.start();
});

afterEach(() => deck.stop());

/** A key on the deck: its events, and the images it was sent. */
function key(action: PitQuickActions, settings: Record<string, unknown>) {
  const images: string[] = [];
  const ev = {
    action: {
      id: "key",
      isKey: () => true,
      isDial: () => false,
      dialCanvas: () => null,
      setTitle: async () => {},
      setImage: async (image: string) => void images.push(dataUriToSvg(image)),
      setSettings: async () => {},
    },
    payload: { settings },
    isSuperseded: () => false,
    hasAppearanceEnded: () => false,
  } as never;

  return {
    images,
    appear: () => action.onWillAppear(ev),
    press: () => action.onKeyDown(ev),
    pressDial: () => action.onDialDown(ev),
  };
}

// What every mode draws and sends over iRacing is in `pit-service.replay.test.ts`.
describe("what a press asks for", () => {
  const commander = createFakeCommander();

  beforeEach(async () => {
    deck.stop();
    commander.sent.length = 0;
    deck = await NeutralDeck.start({ commander });
  });

  const asked = () => commander.sent.map(({ intent }) => intent);

  it.each([
    ["clear-all-checkboxes", "pit.clearAll"],
    ["pit-summary", "pit.toggleSummary"],
    [undefined, "pit.clearAll"],
  ])("%s asks for %s, with or without the sim", async (mode, intent) => {
    const { press, pressDial } = key(new PitQuickActions(silentLogger), { mode });

    await press();
    await pressDial();

    expect(commander.sent).toEqual([intent, intent].map((it) => ({ intent: it, origin: { contextId: "key" } })));
  });

  it.each([
    ["windshield-tearoff", "tearoffRequested", "pit.requestTearoff", "pit.cancelTearoff"],
    ["request-fast-repair", "fastRepairRequested", "pit.requestFastRepair", "pit.cancelFastRepair"],
  ])("%s turns round what the sim says now", async (mode, field, request, cancel) => {
    const { press, pressDial } = key(new PitQuickActions(silentLogger), { mode });

    deck.state({ pit: { [field]: false } });
    await press();
    deck.state({ pit: { [field]: true } });
    await pressDial();
    deck.state({ pit: { [field]: null } });
    await press();

    expect(asked()).toEqual([request, cancel, request]);
  });

  it.each(["windshield-tearoff", "request-fast-repair"])("%s asks for nothing without the sim", async (mode) => {
    deck.state(null);
    await key(new PitQuickActions(silentLogger), { mode }).press();

    expect(asked()).toEqual([]);
  });
});

describe("what a key shows", () => {
  const BAR = />(ON|OFF|N\/A)</;

  async function shown(settings: Record<string, unknown>, pit: Record<string, unknown> | null) {
    const { images, appear } = key(new PitQuickActions(silentLogger), settings);

    deck.state(pit && { pit });
    await appear();

    return images.at(-1)!;
  }

  it.each([
    ["windshield-tearoff", { tearoffRequested: true }, "ON"],
    ["windshield-tearoff", { tearoffRequested: false }, "OFF"],
    ["windshield-tearoff", {}, "N/A"],
    ["windshield-tearoff", null, "N/A"],
    ["request-fast-repair", { fastRepairRequested: true, fastRepairsLeft: 1 }, "ON"],
    ["request-fast-repair", { fastRepairRequested: false, fastRepairsLeft: null }, "OFF"],
    ["request-fast-repair", { fastRepairRequested: true, fastRepairsLeft: 0 }, "N/A"],
    ["request-fast-repair", null, "N/A"],
  ])("%s with %j is %s", async (mode, pit, text) => {
    expect(BAR.exec(await shown({ mode }, pit))?.[1]).toBe(text);
  });

  it.each(["clear-all-checkboxes", "pit-summary"])("%s has no status bar", async (mode) => {
    expect(await shown({ mode }, { tearoffRequested: true, fastRepairRequested: true })).not.toMatch(BAR);
  });

  it("warns on Pit Summary alone until its key is set (#1970)", async () => {
    const warned = [];

    for (const mode of ["clear-all-checkboxes", "windshield-tearoff", "request-fast-repair", "pit-summary"]) {
      if ((await shown({ mode }, {})).includes("<polygon")) warned.push(mode);
    }

    expect(warned).toEqual(["pit-summary"]);

    deck.bind("pitQuickActionsPitSummary");
    expect(await shown({ mode: "pit-summary" }, {})).not.toContain("<polygon");
  });

  // The template's own size, which its `locked` list keeps over the global Title Settings.
  it("keeps the windshield template's title inside a key's border at its default size (#2101)", () => {
    const { text, fontSize } = parseIconTitleDefaults(windshieldTemplate);

    expect(fontSize).toBe(10);

    const inside = KEY_SIZE - 2 * BORDER_DEFAULTS.borderWidth;

    for (const line of text!.split("\n")) {
      // The composer draws a title at twice its Property Inspector size.
      expect(boldTextWidth(line, fontSize! * 2), line).toBeLessThan(inside);
    }
  });
});

// ── Settings writes onto the newest record (#1928) ──────────────────

describe("Pit Quick Actions writes its action-to-mode migration onto the newest settings (#1928)", () => {
  /** The version the plugin stamps today: this package's own. */
  const CURRENT_VERSION = (
    JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }
  ).version;

  /**
   * `delivered` with the plugin's own writes added where it lacks them: the
   * `addedWithVersion` stamp at the current version (a stored `null` or `""`
   * counts as no stamp, as the base's stamp rule reads it). Pit Quick Actions seeds
   * nothing.
   */
  function withPluginWrites(delivered: Record<string, unknown>): Record<string, unknown> {
    const stamp = delivered.addedWithVersion;

    return {
      ...delivered,
      ...(stamp === undefined || stamp === null || stamp === "" ? { addedWithVersion: CURRENT_VERSION } : {}),
    };
  }

  /** The action in a plugin that stamps new keys with its version. */
  async function stamped(): Promise<PitQuickActions> {
    deck.stop();
    deck = await NeutralDeck.start({ version: CURRENT_VERSION });

    return new PitQuickActions(silentLogger);
  }

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    it("writes nothing for a fresh key, on its appearance or a later settings event", async () => {
      const host = new OrderedActionHost(new PitQuickActions(silentLogger), { holdSends });

      host.appear({});
      await host.drain();
      host.piWrite({ mode: "request-fast-repair" });
      await host.drain();

      expect(host.sent).toEqual([]);
      host.expectNoHandlerErrors();
    });

    it("keeps both the stamp and the migration through one appearance (#1243)", async () => {
      const host = new OrderedActionHost(await stamped(), { holdSends });

      host.appear({ action: "windshield-tearoff" });
      await host.drain();

      expect(host.stored).toEqual({ mode: "windshield-tearoff", addedWithVersion: CURRENT_VERSION });
      host.expectNoHandlerErrors();
    });

    it("re-applies the migration onto a Property Inspector change made during the appearance, keeping the change", async () => {
      const action = await stamped();
      const host = new OrderedActionHost(action, { holdSends });
      const titleOverrides = { titleText: "MINE" };

      // The key appears; while its handler runs, the user edits the title.
      // The PI writes its whole form from its own view: the legacy key, no stamp.
      host.appear({ action: "windshield-tearoff" });
      const sentBeforeChange = host.sent.length;
      host.piWrite({ action: "windshield-tearoff", titleOverrides });
      await host.drain();

      const expected = { mode: "windshield-tearoff", titleOverrides, addedWithVersion: CURRENT_VERSION };

      // Nothing written after the change drops it again.
      expect(host.sent.slice(sentBeforeChange).filter((written) => written.titleOverrides === undefined)).toEqual([]);
      expect(host.stored).toEqual(expected);
      expect(action["getContextSettings"](host.context.id)).toEqual(expected);
      host.expectNoHandlerErrors();
    });

    it("never reverts a Mode the Property Inspector picked during the appearance", async () => {
      const action = await stamped();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({ action: "windshield-tearoff" });
      const sentBeforeChange = host.sent.length;
      // The PI keeps the legacy key it was handed and adds the Mode picked.
      host.piWrite({ action: "windshield-tearoff", mode: "request-fast-repair" });
      await host.drain();

      expect(host.sent.slice(sentBeforeChange).filter((written) => written.mode !== "request-fast-repair")).toEqual([]);
      expect(action["getContextSettings"](host.context.id)).toMatchObject({ mode: "request-fast-repair" });
      expect(host.stored).toMatchObject({ mode: "request-fast-repair" });
      host.expectNoHandlerErrors();
    });
  });

  it("never answers differently once the plugin's own writes are in the settings", () => {
    // deck-core's migrate-legacy-action fixtures, plus stamped and blank-stamp keys.
    const fixtures: Record<string, unknown>[] = [
      { action: "windshield-tearoff" },
      { action: "windshield-tearoff", titleOverrides: { titleText: "X" } },
      { action: "windshield-tearoff", mode: "request-fast-repair" },
      { mode: "request-fast-repair" },
      {},
      { action: "windshield-tearoff", addedWithVersion: "1.10.0" },
      { mode: "request-fast-repair", addedWithVersion: "1.10.0" },
      { action: "windshield-tearoff", addedWithVersion: "" },
    ];

    for (const delivered of fixtures) {
      expect(migrateLegacyActionToMode(withPluginWrites(delivered)).changed, JSON.stringify(delivered)).toBe(
        migrateLegacyActionToMode(delivered).changed,
      );
    }
  });
});
