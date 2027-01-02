import { migrateLegacyActionToMode } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { createFakeCommander } from "@iracedeck/sim-contract/testing";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { dialContext, eventOf, keyContext } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { MediaCapture } from "./media-capture.js";

// What every mode draws and sends over iRacing is in `moved-actions.replay.test.ts`.

let deck: NeutralDeck;

beforeEach(async () => {
  deck = await NeutralDeck.start();
});

afterEach(() => deck.stop());

describe("what a press asks for", () => {
  it.each([
    [{ mode: "take-screenshot" }, "media.takeScreenshot"],
    // A key from before the setting was renamed.
    [{ action: "reload-all-textures" }, "media.reloadAllTextures"],
    [{}, "media.toggleVideo"],
  ])("%j asks for %s, from a key and from a dial's button", async (settings, intent) => {
    const commander = createFakeCommander();

    deck.stop();
    deck = await NeutralDeck.start({ commander });

    const action = new MediaCapture(silentLogger);

    await action.onKeyDown(eventOf(keyContext(), settings));
    await action.onDialDown(eventOf(dialContext(), settings));

    expect(commander.sent.map((sent) => sent.intent)).toEqual([intent, intent]);
  });
});

describe("Media Capture writes its action-to-mode migration onto the newest settings (#1928)", () => {
  /** The version the plugin stamps today: this package's own. */
  const CURRENT_VERSION = (
    JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }
  ).version;

  /**
   * `delivered` with the plugin's own writes added where it lacks them: the
   * `addedWithVersion` stamp at the current version (a stored `null` or `""`
   * counts as no stamp, as the base's stamp rule reads it). Media Capture seeds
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
  async function stamped(): Promise<MediaCapture> {
    deck.stop();
    deck = await NeutralDeck.start({ version: CURRENT_VERSION });

    return new MediaCapture(silentLogger);
  }

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    it("writes nothing for a fresh key, on its appearance or a later settings event", async () => {
      const host = new OrderedActionHost(new MediaCapture(silentLogger), { holdSends });

      host.appear({});
      await host.drain();
      host.piWrite({ mode: "start-stop-video" });
      await host.drain();

      expect(host.sent).toEqual([]);
      host.expectNoHandlerErrors();
    });

    it("keeps both the stamp and the migration through one appearance (#1243)", async () => {
      const host = new OrderedActionHost(await stamped(), { holdSends });

      host.appear({ action: "take-screenshot" });
      await host.drain();

      expect(host.stored).toEqual({ mode: "take-screenshot", addedWithVersion: CURRENT_VERSION });
      host.expectNoHandlerErrors();
    });

    it("re-applies the migration onto a Property Inspector change made during the appearance, keeping the change", async () => {
      const action = await stamped();
      const host = new OrderedActionHost(action, { holdSends });
      const titleOverrides = { titleText: "MINE" };

      // The key appears; while its handler runs, the user edits the title.
      // The PI writes its whole form from its own view: the legacy key, no stamp.
      host.appear({ action: "take-screenshot" });
      const sentBeforeChange = host.sent.length;
      host.piWrite({ action: "take-screenshot", titleOverrides });
      await host.drain();

      const expected = { mode: "take-screenshot", titleOverrides, addedWithVersion: CURRENT_VERSION };

      // Nothing written after the change drops it again.
      expect(host.sent.slice(sentBeforeChange).filter((written) => written.titleOverrides === undefined)).toEqual([]);
      expect(host.stored).toEqual(expected);
      expect(action["getContextSettings"](host.context.id)).toEqual(expected);
      host.expectNoHandlerErrors();
    });

    it("never reverts a Mode the Property Inspector picked during the appearance", async () => {
      const action = await stamped();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({ action: "take-screenshot" });
      const sentBeforeChange = host.sent.length;
      // The PI keeps the legacy key it was handed and adds the Mode picked.
      host.piWrite({ action: "take-screenshot", mode: "start-stop-video" });
      await host.drain();

      expect(host.sent.slice(sentBeforeChange).filter((written) => written.mode !== "start-stop-video")).toEqual([]);
      expect(action["getContextSettings"](host.context.id)).toMatchObject({ mode: "start-stop-video" });
      expect(host.stored).toMatchObject({ mode: "start-stop-video" });
      host.expectNoHandlerErrors();
    });
  });

  it("never answers differently once the plugin's own writes are in the settings", () => {
    // deck-core's migrate-legacy-action fixtures, plus stamped and blank-stamp keys.
    const fixtures: Record<string, unknown>[] = [
      { action: "take-screenshot" },
      { action: "take-screenshot", titleOverrides: { titleText: "X" } },
      { action: "take-screenshot", mode: "start-stop-video" },
      { mode: "start-stop-video" },
      {},
      { action: "take-screenshot", addedWithVersion: "1.10.0" },
      { mode: "start-stop-video", addedWithVersion: "1.10.0" },
      { action: "take-screenshot", addedWithVersion: "" },
    ];

    for (const delivered of fixtures) {
      expect(migrateLegacyActionToMode(withPluginWrites(delivered)).changed, JSON.stringify(delivered)).toBe(
        migrateLegacyActionToMode(delivered).changed,
      );
    }
  });
});
