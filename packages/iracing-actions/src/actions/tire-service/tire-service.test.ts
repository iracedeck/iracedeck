import { dataUriToSvg, migrateLegacyActionToMode, migrationUpdate } from "@iracedeck/deck-core";
import { getCommands } from "@iracedeck/deck-iracing";
import { silentLogger } from "@iracedeck/logger";
import type { PitState, SendOutcome } from "@iracedeck/sim-contract";
import { createFakeCommander } from "@iracedeck/sim-contract/testing";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { tireDefaultsSeed, tireToggleModeFields } from "./tire-service-settings.js";
import { TireService } from "./tire-service.js";

/** The pit macros are typed into iRacing's chat by the action itself. */
const sendMessage = vi.hoisted(() => vi.fn(async (_macro: string) => true));

vi.mock("@iracedeck/deck-iracing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-iracing")>()),
  getCommands: () => ({ chat: { sendMessage } }) as unknown as ReturnType<typeof getCommands>,
}));

let deck: NeutralDeck;

beforeEach(async () => {
  sendMessage.mockClear();
  deck = await NeutralDeck.start();
});

afterEach(() => deck.stop());

/** The four tires the next stop changes, by the letters of the set. */
function requested(...on: string[]): Partial<PitState> {
  return {
    leftFrontTireRequested: on.includes("lf"),
    rightFrontTireRequested: on.includes("rf"),
    leftRearTireRequested: on.includes("lr"),
    rightRearTireRequested: on.includes("rr"),
  };
}

const ALL_FOUR = ["lf", "rf", "lr", "rr"];

// What every mode draws and sends over iRacing is in `pit-service.replay.test.ts`.
describe("what a press asks for", () => {
  const commander = createFakeCommander();
  const logger = { ...silentLogger, info: vi.fn(), warn: vi.fn() };

  beforeEach(async () => {
    deck.stop();
    commander.sent.length = 0;
    logger.info.mockClear();
    logger.warn.mockClear();
    deck = await NeutralDeck.start({ commander });
  });

  /** Everything sent: the intents in order, and the macros in order. */
  async function press(settings: Record<string, unknown>, pit: Partial<PitState> | null, on: "key" | "dial" = "key") {
    const action = new TireService(logger);
    const ev = { action: { id: "it" }, payload: { settings } } as never;

    deck.state(pit && { pit });
    await (on === "key" ? action.onKeyDown(ev) : action.onDialDown(ev));

    return {
      intents: commander.sent.map(({ intent, value }) => (value === undefined ? intent : [intent, value])),
      macros: sendMessage.mock.calls.map(([macro]) => macro),
    };
  }

  describe.each(["key", "dial"] as const)("on a %s", (on) => {
    it.each([{ mode: "change-all-tires" }, {}])("%j types the change-all macro", async (settings) => {
      expect(await press(settings, {}, on)).toEqual({ intents: [], macros: ["#t"] });
    });

    it("clear-tires asks for no tires", async () => {
      expect(await press({ mode: "clear-tires" }, {}, on)).toEqual({ intents: ["pit.clearTires"], macros: [] });
      expect(commander.sent[0].origin).toEqual({ contextId: "it" });
    });

    it.each([
      ["select", ["lf", "rf", "lr", "rr"], ["pit.clearTires"]],
      ["select", ["rf", "rr"], []],
      ["toggle", ["lf", "rf", "lr", "rr"], []],
      // No stamp: a key from before the choice existed.
      [undefined, ["lf", "rf", "lr", "rr"], []],
    ])("toggle-tires as %s with %j asked for sends %j before its macro", async (toggleMode, asked, intents) => {
      const settings = { mode: "toggle-tires", toggleMode, tires: ["rf", "rr"] };

      expect(await press(settings, requested(...asked), on)).toEqual({ intents, macros: ["#!r"] });
    });
  });

  it("waits for the clear before it types the macro", async () => {
    let clear: (outcome: SendOutcome) => void = () => {};
    const send = vi.spyOn(commander, "send").mockReturnValue(new Promise((done) => (clear = done)));
    const settings = { mode: "toggle-tires", toggleMode: "select", tires: ["rf", "rr"] };
    const pressing = press(settings, requested(...ALL_FOUR));

    await Promise.resolve();
    expect(send).toHaveBeenCalledOnce();
    expect(sendMessage).not.toHaveBeenCalled();

    clear("sent");
    expect((await pressing).macros).toEqual(["#!r"]);
    send.mockRestore();
  });

  it("sends no macro when the clear before it did not go out", async () => {
    commander.outcome = "not-sent";

    const settings = { mode: "toggle-tires", toggleMode: "select", tires: ["lf"] };

    expect((await press(settings, requested("rf"))).macros).toEqual([]);

    commander.outcome = "sent";
  });

  it.each([
    [["Hard", "Wet"], "Hard", "Wet"],
    [["Hard", "Wet"], "Wet", "Hard"],
    [["Soft", "Medium", "Hard"], "Medium", "Hard"],
    [["Soft", "Medium", "Hard"], "Hard", "Soft"],
    [["Dry"], "Dry", "Dry"],
    [["Soft", "Hard"], null, "Soft"],
  ])("change-compound over %j goes on from %s to %s", async (tireCompounds, tireCompound, next) => {
    expect((await press({ mode: "change-compound" }, { tireCompounds, tireCompound })).intents).toEqual([
      ["pit.setTireCompound", next],
    ]);
  });

  it("change-compound asks for nothing while the sim names no tires", async () => {
    expect((await press({ mode: "change-compound" }, {})).intents).toEqual([]);
  });

  it.each(["change-all-tires", "clear-tires", "change-compound", "toggle-tires"])(
    "%s asks for nothing without the sim",
    async (mode) => {
      expect(await press({ mode, tires: ALL_FOUR }, null)).toEqual({ intents: [], macros: [] });
    },
  );

  describe("on a car whose tires are not changed one by one (#954)", () => {
    const EXPANDED_LOG = "Tire request expanded to the car's tire-change granularity";
    const CLEAR = ["pit.clearTires"];

    it.each([
      ["all", "select", ["lf"], [], CLEAR, "#!t"],
      // Comparing the raw ["lf"] against four checked tires would clear on every press.
      ["all", "select", ["lf"], ALL_FOUR, [], "#!t"],
      ["side", "select", ["rr"], [], CLEAR, "#!r"],
      ["side", "toggle", ["lf"], [], [], "#!l"],
    ] as const)(
      "%s, %s: %j with %j asked for sends %j and %s",
      async (granularity, toggleMode, tires, on, intents, macro) => {
        const settings = { mode: "toggle-tires", toggleMode, tires };

        expect(await press(settings, { ...requested(...on), tireChangeGranularity: granularity })).toEqual({
          intents,
          macros: [macro],
        });
        expect(logger.info).toHaveBeenCalledWith(EXPANDED_LOG);
      },
    );

    it.each(["corner", null] as const)("%s sends the set as it is", async (tireChangeGranularity) => {
      const settings = { mode: "toggle-tires", toggleMode: "select", tires: ["lf"] };

      expect((await press(settings, { tireChangeGranularity })).macros).toEqual(["#!lf"]);
      expect(logger.info).not.toHaveBeenCalledWith(EXPANDED_LOG);
    });
  });

  it("warns and sends nothing when no tires are configured", async () => {
    const settings = { mode: "toggle-tires", toggleMode: "select", tires: [] };

    expect(await press(settings, { ...requested("lf"), tireChangeGranularity: "all" })).toEqual({
      intents: [],
      macros: [],
    });
    expect(logger.warn).toHaveBeenCalledWith("No tires configured");
  });
});

describe("the toggle key's image", () => {
  it("is drawn again when the car's granularity changes, and not for an update that changes nothing", async () => {
    const images: string[] = [];
    const action = new TireService(silentLogger);

    deck.state({ pit: requested() });
    await action.onWillAppear({
      action: {
        id: "key",
        isKey: () => true,
        isDial: () => false,
        dialCanvas: () => null,
        setTitle: async () => {},
        setImage: async (image: string) => void images.push(dataUriToSvg(image)),
        setSettings: async () => {},
      },
      payload: { settings: { mode: "toggle-tires", toggleMode: "select", tires: ["lf"] } },
      isSuperseded: () => false,
      hasAppearanceEnded: () => false,
    } as never);

    /** Number of tires drawn as configured but off (red). */
    const redTires = () => images.at(-1)!.match(/fill="#FF4444"/g)?.length;

    expect(redTires()).toBe(1);

    const drawn = images.length;

    deck.state({ pit: requested() });
    await vi.waitFor(() => expect(images).toHaveLength(drawn));

    deck.state({ pit: { ...requested(), tireChangeGranularity: "all" } });
    await vi.waitFor(() => expect(images.length).toBeGreaterThan(drawn));
    expect(redTires()).toBe(4);
  });
});

// ── Settings writes onto the newest record (#1928) ──────────────────
//
// #1794 WI 2: the action -> mode rename goes through `migrationUpdate`, an
// unstamped key's `toggleMode` rides the stamp's write
// (`firstAppearanceUpdate`) and the other defaults go through `seedSettings`,
// each decided on the delivered payload and applied onto the newest record, and
// the action reads the record after its writes. Each race runs over a host
// whose sends settle at once and one whose sends settle only when released: a
// synthetic delayed settlement, which keeps the handler parked in its awaited
// write while newer events queue behind it, so a PI change can arrive before
// the plugin's write is reflected.

/** The version the plugin stamps today: this package's own. */
const CURRENT_VERSION = (
  JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }
).version;

describe("Tire Service writes onto the newest record (#1928)", () => {
  let logger = { ...silentLogger, warn: vi.fn() };

  beforeEach(() => {
    logger = { ...silentLogger, warn: vi.fn() };
  });

  /** The action in a plugin that stamps new keys with its version. */
  async function stamped(): Promise<TireService> {
    deck.stop();
    deck = await NeutralDeck.start({ version: CURRENT_VERSION });

    return new TireService(logger);
  }

  /** The settings the key draws from and a press reads. */
  function drawn(action: TireService, host: OrderedActionHost) {
    return action["getContextSettings"](host.context.id);
  }

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    it("gives a pre-stamp key with data toggle, although the record now holds the stamp", async () => {
      const action = await stamped();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({ mode: "toggle-tires", tires: ["lf", "rf"] });
      await host.drain();

      expect(host.stored).toEqual({
        mode: "toggle-tires",
        tires: ["lf", "rf"],
        addedWithVersion: CURRENT_VERSION,
        toggleMode: "toggle",
      });
      expect(drawn(action, host)).toMatchObject({ toggleMode: "toggle" });
      host.expectNoHandlerErrors();
    });

    // #1928's second read: a toggleMode written apart from the stamp is
    // dropped when the appearance ends while the stamp's send is awaited
    // (#1824), and the next appearance reads the key as stamped.
    it("stores toggle with the stamp when a pre-stamp key's appearance ends while the stamp's send is awaited", async () => {
      const action = await stamped();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({ mode: "toggle-tires" });
      // A page, folder or profile flip, before the stamp's send settles.
      host.disappear();
      await host.drain();

      expect(host.stored).toEqual({ mode: "toggle-tires", addedWithVersion: CURRENT_VERSION, toggleMode: "toggle" });

      host.appear(host.stored ?? {});
      await host.drain();

      expect(host.stored).toEqual({
        mode: "toggle-tires",
        addedWithVersion: CURRENT_VERSION,
        toggleMode: "toggle",
        tires: ALL_FOUR,
      });
      expect(drawn(action, host)).toMatchObject({ toggleMode: "toggle" });
      host.expectNoHandlerErrors();
    });

    it("gives a fresh key select and all four tires, keeping a PI change made during the appear", async () => {
      const action = await stamped();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      host.piWrite({ mode: "toggle-tires", tires: ["lf", "rf"] });
      await host.drain();

      expect(host.stored).toEqual({
        mode: "toggle-tires",
        tires: ["lf", "rf"],
        toggleMode: "select",
        addedWithVersion: CURRENT_VERSION,
      });
      expect(action["getContextSettings"](host.context.id)).toEqual(host.stored);
      // Drawn from the record: the PI's payload carried no toggleMode.
      expect(drawn(action, host)).toMatchObject({ mode: "toggle-tires", tires: ["lf", "rf"], toggleMode: "select" });
      host.expectNoHandlerErrors();
    });

    it("gives the defaults back to a PI whole-form write without them, after they were written", async () => {
      const action = await stamped();
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      await host.drain();

      // select in the stamp's own write, then the tires seed.
      expect(host.sent).toEqual([
        { addedWithVersion: CURRENT_VERSION, toggleMode: "select" },
        { addedWithVersion: CURRENT_VERSION, toggleMode: "select", tires: ALL_FOUR },
      ]);

      // The PI's view predates the seed and the stamp.
      host.piWrite({ mode: "change-compound" });
      await host.drain();

      expect(host.stored).toEqual({
        mode: "change-compound",
        tires: ALL_FOUR,
        toggleMode: "select",
        addedWithVersion: CURRENT_VERSION,
      });
      expect(drawn(action, host)).toMatchObject({ mode: "change-compound", toggleMode: "select" });
      host.expectNoHandlerErrors();
    });

    it("never re-seeds a stored tires: [], on its appearance or after the user unticks every box", async () => {
      const action = new TireService(logger);
      const host = new OrderedActionHost(action, { holdSends });

      host.appear({});
      await host.drain();
      // The user unticks every tire.
      host.piWrite({ tires: [], toggleMode: "select" });
      await host.drain();

      expect(host.stored).toEqual({ tires: [], toggleMode: "select" });

      host.disappear();
      host.appear({ mode: "toggle-tires", tires: [], toggleMode: "select" });
      host.piWrite({ mode: "toggle-tires", tires: [] });
      await host.drain();

      // No stamp here, so no toggleMode: it rides the stamp's write (#1928).
      expect(host.sent).toEqual([{ tires: ALL_FOUR }]);
      expect(host.stored).toEqual({ mode: "toggle-tires", tires: [] });
      expect(drawn(action, host)?.tires).toEqual([]);
      host.expectNoHandlerErrors();
    });

    it("lands the rename and the defaults of the old single write, keeping a PI change made during the appear", async () => {
      const action = await stamped();
      const host = new OrderedActionHost(action, { holdSends });
      const legacy = { action: "toggle-tires", lf: true, rf: false, lr: true, rr: false };
      const titleOverrides = { titleText: "MINE" };

      // The PI writes its whole form from its own view: the legacy key, no stamp.
      host.appear(legacy);
      host.piWrite({ ...legacy, titleOverrides });
      await host.drain();

      expect(host.stored).toEqual({
        mode: "toggle-tires",
        lf: true,
        rf: false,
        lr: true,
        rr: false,
        titleOverrides,
        tires: ["lf", "lr"],
        toggleMode: "toggle",
        addedWithVersion: CURRENT_VERSION,
      });
      expect(drawn(action, host)).toMatchObject({ mode: "toggle-tires", tires: ["lf", "lr"], toggleMode: "toggle" });
      host.expectNoHandlerErrors();
    });

    // A stored null or "" toggleMode fails the schema, which parses the key to
    // Change All Tires; the defaults fill it as master's appear handler did.
    describe.each([
      ['""', ""],
      ["null", null],
    ] as const)("a key stored with toggleMode %s", (_case, blank) => {
      it("gets toggle in the stamp's write when it has no stamp, its tires intact", async () => {
        const action = await stamped();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ mode: "toggle-tires", tires: ["lf"], toggleMode: blank });
        await host.drain();

        expect(host.sent).toEqual([
          { mode: "toggle-tires", tires: ["lf"], toggleMode: "toggle", addedWithVersion: CURRENT_VERSION },
        ]);
        expect(host.stored).toEqual({
          mode: "toggle-tires",
          tires: ["lf"],
          toggleMode: "toggle",
          addedWithVersion: CURRENT_VERSION,
        });
        expect(drawn(action, host)).toMatchObject({ mode: "toggle-tires", tires: ["lf"], toggleMode: "toggle" });
        // The add-only check accepted the fill: nothing was refused or left out.
        expect(logger.warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it.each([
        ["no stamp", {}],
        ["a stamp", { addedWithVersion: "1.20.0" }],
      ])("with %s sends its own tire's macro on a press, not the change-all macro", async (_label, stamp) => {
        const action = await stamped();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ mode: "toggle-tires", tires: ["lf"], toggleMode: blank, ...stamp });
        await host.drain();
        deck.state({ pit: requested("lf") });
        // The host delivers its stored settings with the press.
        await action.onKeyDown({ action: host.context, payload: { settings: host.stored ?? {} } } as never);

        expect(sendMessage).toHaveBeenCalledExactlyOnceWith("#!lf");
        expect(logger.warn).not.toHaveBeenCalled();
      });

      it("gets select from the plain seed when it has a stamp, its tires intact", async () => {
        const action = await stamped();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ mode: "toggle-tires", tires: ["lf"], toggleMode: blank, addedWithVersion: "1.20.0" });
        await host.drain();

        expect(host.sent).toEqual([
          { mode: "toggle-tires", tires: ["lf"], toggleMode: "select", addedWithVersion: "1.20.0" },
        ]);
        expect(host.stored).toEqual({
          mode: "toggle-tires",
          tires: ["lf"],
          toggleMode: "select",
          addedWithVersion: "1.20.0",
        });
        expect(drawn(action, host)).toMatchObject({ mode: "toggle-tires", tires: ["lf"], toggleMode: "select" });
        expect(logger.warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });

      it("keeps the toggleMode the user picked in a PI change during the appear", async () => {
        const action = await stamped();
        const host = new OrderedActionHost(action, { holdSends });

        for (const stored of [
          { mode: "toggle-tires", tires: ["lf"], toggleMode: blank },
          { mode: "toggle-tires", tires: ["lf"], toggleMode: blank, addedWithVersion: "1.20.0" },
        ]) {
          host.appear(stored);
          host.piWrite({ ...stored, toggleMode: "select" });
          await host.drain();

          expect(host.stored, JSON.stringify(stored)).toEqual({
            mode: "toggle-tires",
            tires: ["lf"],
            toggleMode: "select",
            addedWithVersion: stored.addedWithVersion ?? CURRENT_VERSION,
          });
          expect(drawn(action, host)?.toggleMode, JSON.stringify(stored)).toBe("select");

          host.disappear();
          await host.drain();
        }

        expect(logger.warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });
    });

    it("writes nothing on a fully configured key, across its appearance and settings events", async () => {
      const action = await stamped();
      const host = new OrderedActionHost(action, { holdSends });
      const stored = { mode: "toggle-tires", tires: ["rr"], toggleMode: "toggle", addedWithVersion: "1.20.0" };

      host.appear(stored);
      host.piWrite({ ...stored, tires: ["lr", "rr"] });
      await host.drain();

      expect(host.sent).toEqual([]);
      expect(drawn(action, host)?.tires).toEqual(["lr", "rr"]);
      host.expectNoHandlerErrors();
    });
  });

  it("the rename never answers differently once the plugin's own writes are in the settings", () => {
    /** `delivered` with the stamp at the current version and the seeded keys, each where it lacks them. */
    function withPluginWrites(delivered: Record<string, unknown>): Record<string, unknown> {
      const stamp = delivered.addedWithVersion;
      const unstamped = stamp === undefined || stamp === null || stamp === "";
      // The stamp's write carries tireToggleModeFields' toggleMode (#1928).
      const fields = unstamped ? tireToggleModeFields(delivered) : undefined;
      const bare = unstamped ? { ...delivered, addedWithVersion: CURRENT_VERSION } : { ...delivered };
      const stamped = fields?.update(bare) ?? bare;
      const seed = tireDefaultsSeed(delivered);

      return seed?.update(stamped) ?? stamped;
    }

    const fixtures: Record<string, unknown>[] = [
      {},
      { action: "toggle-tires" },
      { action: "toggle-tires", lf: true, rf: false, lr: true, rr: false },
      { action: "change-compound", tires: ["lf"], toggleMode: "select" },
      { action: "toggle-tires", mode: "clear-tires" },
      { mode: "toggle-tires", tires: [] },
      { action: "toggle-tires", addedWithVersion: "1.12.0" },
      { action: "toggle-tires", addedWithVersion: "" },
    ];

    for (const delivered of fixtures) {
      expect(migrateLegacyActionToMode(withPluginWrites(delivered)).changed, JSON.stringify(delivered)).toBe(
        migrateLegacyActionToMode(delivered).changed,
      );
    }
  });

  it("the rename never deletes a held seed's keys", () => {
    const seeded = { tires: [], toggleMode: "toggle", addedWithVersion: CURRENT_VERSION };
    const record = { action: "toggle-tires", lf: true, ...seeded };
    const update = migrationUpdate(record, migrateLegacyActionToMode);

    expect(update?.(record)).toEqual({ mode: "toggle-tires", lf: true, ...seeded });
  });
});
