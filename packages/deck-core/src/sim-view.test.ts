/**
 * The one check that decides whether a key or a dial is drawn (#714), through
 * the real `BaseAction`: what a view shows, when it runs and what is sent.
 */
import type { ILogger } from "@iracedeck/logger";
import { type CarState, one, SIM_INTENTS, type SimRouteTable, type SimState } from "@iracedeck/sim-contract";
import { createFakeStateSource, type FakeStateSource, simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BaseAction } from "./base-action.js";
import { type DialCanvasProfile, SD_PLUS_STRIP_CANVAS } from "./dial-canvas.js";
import { createFakeSimConnection, type FakeSimConnection } from "./fake-sim-connection.test-support.js";
import { _resetSimCommander, createRoutedCommander, initializeSimCommander } from "./sim-commander.js";
import { _resetSimConnection, initializeSimConnection } from "./sim-connection.js";
import { _resetSimState, initializeSimState } from "./sim-state.js";
import type { KeyLook, LocalHandle, SimDialView, SimKeyView } from "./sim-view.js";
import type {
  IDeckActionContext,
  IDeckDidReceiveSettingsEvent,
  IDeckWillAppearEvent,
  IDeckWillDisappearEvent,
} from "./types.js";

const { settings, settingsListeners, bound } = vi.hoisted(() => ({
  settings: { current: {} as Record<string, unknown> },
  settingsListeners: [] as (() => void)[],
  bound: { current: true },
}));

vi.mock("./binding-dispatcher.js", () => ({
  getBindingDispatcher: () => ({ isConfigured: () => bound.current }),
}));

vi.mock("@iracedeck/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/settings")>()),
  getGlobalSettings: () => settings.current,
  onGlobalSettingsChange: (listener: () => void) => {
    settingsListeners.push(listener);

    return () => {};
  },
}));

interface Settings {
  readonly slot?: 1 | 2;
  readonly colorOverrides?: { readonly textColor?: string };
  readonly titleOverrides?: { readonly titleText?: string };
}

type Raw = Record<string, unknown>;
type Shown = Record<string, unknown>;

/** Draws what it was given, so a test reads it back. */
const drawn = (shown: unknown, look: KeyLook): string =>
  JSON.stringify({ shown, color: look.colorOverrides?.textColor, title: look.titleOverrides?.resolvedText });

/** Shows the chosen slot, and slot 3 only while that one is 0. */
const view = vi.fn((ird: SimState | null, { slot = 1 }: Settings, local: unknown): Shown => {
  if (!ird) return { value: "---", local };

  const value = slot === 1 ? ird.car.tractionControl1 : ird.car.tractionControl2;

  return value === 0
    ? { value: "off", other: ird.car.tractionControl3, local }
    : { value: Math.floor(value ?? -1), local };
});
const draw = vi.fn((shown: Shown, _settings: Settings, look: KeyLook) => drawn(shown, look));

const keyView: SimKeyView<Settings, Shown> = { readSettings: (stored) => stored as Settings, view, draw };

class ViewAction extends BaseAction<Raw> {
  protected override readonly keyView: SimKeyView;
  protected override readonly dialView?: SimDialView;

  constructor(views: { key?: SimKeyView<Settings, Shown>; dial?: SimDialView } = {}, logger?: ILogger) {
    super(logger);
    this.keyView = (views.key ?? keyView) as SimKeyView;
    this.dialView = views.dial;
  }

  setLocal(contextId: string, local: unknown): void {
    this.setViewLocal(contextId, local);
  }

  shown(contextId: string): unknown {
    return this.getViewShown(contextId);
  }

  write(ev: IDeckWillAppearEvent<Raw>, change: Raw): Promise<boolean> {
    return this.updateSettings(ev, (current) => ({ ...current, ...change }));
  }

  state(): SimState | null {
    return this.simState();
  }
}

let source: FakeStateSource;
let connection: FakeSimConnection;

const carNow = (values: Partial<CarState>): SimState => simState({ car: values });
/** One update of the sim, 16 ms after the last. */
const update = async (values: Partial<CarState> | null): Promise<void> => {
  await vi.advanceTimersByTimeAsync(16);
  source.set(values && carNow(values));
};

interface Device {
  readonly images: string[];
  readonly context: IDeckActionContext;
}

function device(id: string, canvas: DialCanvasProfile | null = null): Device {
  const images: string[] = [];
  const send = async (image: string): Promise<void> => {
    images.push(image);
  };
  const isDial = canvas !== null;

  return {
    images,
    context: {
      id,
      isKey: () => !isDial,
      isDial: () => isDial,
      setImage: isDial ? async () => {} : send,
      setTitle: async () => {},
      setSettings: async () => {},
      dialCanvas: () => canvas,
      setDialCanvas: send,
    } as unknown as IDeckActionContext,
  };
}

const appear = (action: BaseAction<Raw>, { context }: Device, stored: Raw = {}): Promise<void> =>
  action.onWillAppear(eventOf(context, stored));
const eventOf = (action: IDeckActionContext, stored: Raw): IDeckWillAppearEvent<Raw> => ({
  action,
  payload: { settings: stored },
});
const receive = (action: BaseAction<Raw>, { context }: Device, stored: Raw): Promise<void> =>
  action.onDidReceiveSettings(eventOf(context, stored) as IDeckDidReceiveSettingsEvent<Raw>);
const shownOf = (image: string | undefined): unknown => (JSON.parse(image ?? "{}") as { shown?: unknown }).shown;

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 });
  vi.clearAllMocks();
  settings.current = {};
  bound.current = true;
  source = createFakeStateSource(carNow({ tractionControl1: 5 }));
  connection = createFakeSimConnection();
  initializeSimState(source);
  initializeSimConnection(connection.connection);

  const routes = Object.fromEntries(SIM_INTENTS.map((intent) => [intent, { method: "binding", binding: intent }]));

  initializeSimCommander(createRoutedCommander(routes as SimRouteTable, {} as never, console as unknown as ILogger));
});
afterEach(() => {
  _resetSimState();
  _resetSimConnection();
  _resetSimCommander();
  settingsListeners.length = 0;
  vi.useRealTimers();
});

describe("a key drawn from a view", () => {
  it("is drawn once when it appears, and not again while nothing it read changes", async () => {
    const key = device("a");

    await appear(new ViewAction(), key);

    for (let tick = 0; tick < 60; tick++) await update({ tractionControl1: 5, tractionControl2: tick });

    await vi.advanceTimersByTimeAsync(1000);

    expect(key.images.map(shownOf)).toEqual([{ value: 5 }]);
    expect(view).toHaveBeenCalledTimes(1);
  });

  it("runs the view when a value it read changes, and draws only when what it shows does", async () => {
    const key = device("a");

    await appear(new ViewAction(), key);
    await update({ tractionControl1: 5.5 });

    expect(view).toHaveBeenCalledTimes(2);
    expect(key.images).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(200);
    await update({ tractionControl1: 6 });

    expect(key.images.map(shownOf)).toEqual([{ value: 5 }, { value: 6 }]);
  });

  it("draws at most ten times a second, and always the last change", async () => {
    const key = device("a");

    await appear(new ViewAction(), key);

    for (let value = 6; value <= 65; value++) await update({ tractionControl1: value });

    expect(key.images.length).toBeLessThanOrEqual(12);

    await vi.advanceTimersByTimeAsync(100);

    expect(shownOf(key.images.at(-1))).toEqual({ value: 65 });
  });

  it("draws nothing for a change inside the limit that went back", async () => {
    const key = device("a");

    await appear(new ViewAction(), key);
    await update({ tractionControl1: 6 });
    await update({ tractionControl1: 7 });
    await update({ tractionControl1: 6 });
    await vi.advanceTimersByTimeAsync(200);

    expect(key.images.map(shownOf)).toEqual([{ value: 5 }, { value: 6 }]);
  });

  it("waits for the values of the branch the view took last", async () => {
    const key = device("a");

    await appear(new ViewAction(), key);
    await update({ tractionControl1: 0, tractionControl3: 1 });
    await vi.advanceTimersByTimeAsync(200);
    await update({ tractionControl1: 0, tractionControl3: 2 });

    expect(key.images.map(shownOf)).toEqual([{ value: 5 }, { value: "off", other: 1 }, { value: "off", other: 2 }]);
  });

  it("follows the sim going and coming back", async () => {
    const key = device("a");

    await appear(new ViewAction(), key);
    await update(null);
    await vi.advanceTimersByTimeAsync(200);
    await update({ tractionControl1: 5 });

    expect(key.images.map(shownOf)).toEqual([{ value: 5 }, { value: "---" }, { value: 5 }]);
  });

  it("is drawn for new settings and for a plugin-wide setting even when it shows the same", async () => {
    const key = device("a");
    const action = new ViewAction();

    await appear(action, key, { slot: 1 });
    await receive(action, key, { slot: 1 });

    expect(key.images).toHaveLength(2);

    settingsListeners.at(-1)!();

    expect(key.images).toHaveLength(3);
    expect(new Set(key.images).size).toBe(1);
  });

  it("is drawn in a new colour though it shows the same, and for settings the plugin writes itself", async () => {
    const key = device("a");
    const action = new ViewAction();

    await appear(action, key);
    await receive(action, key, { colorOverrides: { textColor: "#ff0000" } });
    await action.write(eventOf(key.context, {}), { colorOverrides: { textColor: "#00ff00" } });

    expect(key.images.map((image) => (JSON.parse(image) as { color?: string }).color)).toEqual([
      undefined,
      "#ff0000",
      "#00ff00",
    ]);
  });

  it("keeps each key of an action apart", async () => {
    const [one, two] = [device("a"), device("b")];
    const action = new ViewAction();

    await appear(action, one, { slot: 1 });
    await appear(action, two, { slot: 2 });
    await update({ tractionControl1: 5, tractionControl2: 9 });

    expect(one.images.map(shownOf)).toEqual([{ value: 5 }]);
    expect(two.images.map(shownOf)).toEqual([{ value: -1 }, { value: 9 }]);
  });

  it("stops with the key: no late drawing, and no listener left once the last has gone", async () => {
    const key = device("a");
    const action = new ViewAction();

    await appear(action, key);
    await update({ tractionControl1: 6 });
    await update({ tractionControl1: 7 });
    await action.onWillDisappear(eventOf(key.context, {}) as IDeckWillDisappearEvent<Raw>);
    await vi.advanceTimersByTimeAsync(500);

    expect(key.images).toHaveLength(2);
    expect(source.listenerCount()).toBe(0);
  });

  it("fills in a templated title, and draws it again when only that changes", async () => {
    const key = device("a");
    const title = { titleOverrides: { titleText: "Lap {{self.lap}}" } };

    connection.setVariables({ "self.lap": 1 });
    await appear(new ViewAction(), key, title);
    await vi.advanceTimersByTimeAsync(200);
    connection.tick();
    connection.setVariables({ "self.lap": 2 });
    await vi.advanceTimersByTimeAsync(200);
    connection.tick();

    expect(key.images.map((image) => (JSON.parse(image) as { title?: string }).title)).toEqual(["Lap 1", "Lap 2"]);
  });

  it("reads the stored settings for the key they are on, so a view can tell two apart", async () => {
    const readSettings = vi.fn((stored: unknown) => stored as Settings);
    const action = new ViewAction({ key: { ...keyView, readSettings } });

    source.set(carNow({}));
    await appear(action, device("a"), { slot: 1 });
    await appear(action, device("b"), { slot: 2 });

    expect(readSettings).toHaveBeenCalledWith({ slot: 1 }, "a");
    expect(readSettings).toHaveBeenCalledWith({ slot: 2 }, "b");
  });

  describe("text of the user's own", () => {
    const textView: SimKeyView<Raw, null, unknown, "body"> = {
      readSettings: (stored) => stored as Raw,
      texts: ({ body = "" }) => ({ body: body as string }),
      view: () => null,
      draw: (_shown, _settings, look, { body }) =>
        `${look.titleOverrides?.resolvedText ?? ""}|${body.hasSource ? body.text : "---"}`,
    };
    const textAction = () => new ViewAction({ key: textView as unknown as SimKeyView<Settings, Shown> });
    const titled = (titleText: string) => ({ titleOverrides: { titleText } });

    it("is filled in like the title, and draws the key when a neutral value in either changes", async () => {
      const key = device("a");

      source.set(carNow({ tractionControl1: 5, tractionControl2: 1 }));
      await appear(textAction(), key, {
        ...titled("TC {{ird.car.tractionControl1}}"),
        body: "{{IRD.Car.TractionControl2}}",
      });
      await vi.advanceTimersByTimeAsync(200);
      await update({ tractionControl1: 6, tractionControl2: 1 });
      await vi.advanceTimersByTimeAsync(200);
      await update({ tractionControl1: 6, tractionControl2: 2 });

      expect(key.images).toEqual(["TC 5|1", "TC 6|1", "TC 6|2"]);
    });

    it("is not looked at again while the neutral values it read stay the same", async () => {
      const key = device("a");
      const resolve = vi.spyOn(textView, "texts");

      source.set(carNow({ tractionControl1: 5 }));
      await appear(textAction(), key, { body: "{{ird.car.tractionControl1}}" });
      resolve.mockClear();
      await update({ tractionControl1: 5, tractionControl3: 1 });
      connection.tick();
      await vi.advanceTimersByTimeAsync(500);

      expect(resolve).not.toHaveBeenCalled();
      expect(connection.subscribers.has("__template_refresh__")).toBe(false);

      await update({ tractionControl1: 6 });

      expect(resolve).toHaveBeenCalledOnce();
    });

    it("is blank while its value can't be read, comes back with it, and stops no other key", async () => {
      const failing = device("a");
      const other = device("b");
      const action = textAction();
      const setRace = async (race: () => SimState["race"], speed: number) => {
        source.set({
          ...simState({ car: { speed } }),
          get race() {
            return race();
          },
        });
        await vi.advanceTimersByTimeAsync(200);
      };
      const at = (positionClass: number) => () => simState({ race: { positionClass } }).race;

      await setRace(at(3), 10);
      await appear(action, failing, { body: "P{{ird.race.positionClass}}" });
      await appear(action, other, { body: "{{= ird.car.speed }}" });
      await setRace(() => {
        throw new Error("no order");
      }, 20);
      await setRace(at(4), 30);

      expect(failing.images).toEqual(["|P3", "|P", "|P4"]);
      expect(other.images).toEqual(["|10", "|20", "|30"]);
    });

    it("says when the sim has gone and come back, with no variable in it", async () => {
      const key = device("a");

      source.set(carNow({}));
      await appear(textAction(), key, { body: "plain" });
      await vi.advanceTimersByTimeAsync(200);
      await update(null);
      await vi.advanceTimersByTimeAsync(200);
      await update({});

      expect(key.images).toEqual(["|plain", "|---", "|plain"]);
    });

    it("is looked at once for an update that brings a neutral and an older value", async () => {
      const key = device("a");
      const resolve = vi.spyOn(textView, "texts");

      connection.setVariables({ "self.lap": 1 });
      source.set(carNow({ tractionControl1: 5 }));
      await appear(textAction(), key, { body: "{{ird.car.tractionControl1}} {{self.lap}}" });
      await vi.advanceTimersByTimeAsync(200);
      resolve.mockClear();
      connection.setVariables({ "self.lap": 2 });
      source.set(carNow({ tractionControl1: 6 }));
      connection.tick();
      await vi.advanceTimersByTimeAsync(500);

      expect(resolve).toHaveBeenCalledOnce();
      expect(key.images).toEqual(["|5 1", "|6 2"]);
    });

    it("draws a mixed text for a neutral value that changes with no tick, as on a paused replay", async () => {
      const key = device("a");

      connection.setVariables({ "self.lap": 1 });
      source.set(simState({ replay: { speed: 1 } }));
      await appear(textAction(), key, { body: "{{ird.replay.speed}} {{self.lap}}" });
      await vi.advanceTimersByTimeAsync(200);
      source.set(simState({ replay: { speed: 0 } }));
      await vi.advanceTimersByTimeAsync(0);

      expect(key.images).toEqual(["|1 1", "|0 1"]);
    });

    it("sends nothing when it changes and the image does not show it", async () => {
      const key = device("a");
      const draw = vi.fn(() => "the same");

      source.set(carNow({ tractionControl1: 5 }));
      await appear(new ViewAction({ key: { ...textView, draw } as unknown as SimKeyView<Settings, Shown> }), key, {
        body: "{{ird.car.tractionControl1}}",
      });
      await vi.advanceTimersByTimeAsync(200);
      await update({ tractionControl1: 6 });

      expect(draw).toHaveBeenCalledTimes(2);
      expect(key.images).toEqual(["the same"]);
    });

    it("stops following the templates with its key", async () => {
      const key = device("a");
      const action = textAction();

      await appear(action, key, { body: "{{self.lap}}" });
      expect(connection.subscribers.has("__template_refresh__")).toBe(true);

      await action.onWillDisappear(eventOf(key.context, {}) as IDeckWillDisappearEvent<Raw>);
      expect(connection.subscribers.has("__template_refresh__")).toBe(false);
    });
  });

  it("says whether a binding its mode needs is missing", async () => {
    const seen: boolean[] = [];
    const action = new ViewAction({
      key: {
        ...keyView,
        needs: ({ slot }) => (slot === 1 ? one("tractionControl.toggle") : null),
        draw: (_shown, _settings, look) => {
          seen.push(look.bindingMissing);

          return "";
        },
      },
    });

    bound.current = false;
    await appear(action, device("a"), { slot: 1 });
    await appear(action, device("b"), { slot: 2 });

    expect(seen).toEqual([true, false]);
  });

  it("keeps what a key last showed, for a press that does what it says", async () => {
    const key = device("a");
    const action = new ViewAction();

    expect(action.shown("a")).toBeUndefined();
    await appear(action, key);
    await update({ tractionControl1: 6 });
    expect(action.shown("a")).toMatchObject({ value: 6 });

    // Too soon after the last image, so the key still says six.
    await update({ tractionControl1: 7 });
    expect(shownOf(key.images.at(-1)!)).toEqual({ value: 6 });
    expect(action.shown("a")).toMatchObject({ value: 6 });

    await action.onWillDisappear(eventOf(key.context, {}) as IDeckWillDisappearEvent<Raw>);
    expect(action.shown("a")).toBeUndefined();
  });

  it("draws a key at once for a change in what the action remembers, limit or no limit", async () => {
    const key = device("a");
    const action = new ViewAction();

    await appear(action, key);
    await update({ tractionControl1: 6 });
    action.setLocal("a", "flash");
    action.setLocal("a", "flash");
    action.setLocal("a", undefined);

    expect(key.images.slice(2).map(shownOf)).toEqual([{ value: 6, local: "flash" }, { value: 6 }]);

    expect(() => action.setLocal("gone", "flash")).not.toThrow();
  });

  it("keeps a dial to ten images a second through a fast spin, and ends on the last of it", async () => {
    const dial = device("a", SD_PLUS_STRIP_CANVAS);
    const action = new ViewAction({ dial: keyView as unknown as SimDialView });

    await appear(action, dial);
    await vi.advanceTimersByTimeAsync(1_000);
    dial.images.length = 0;

    // A detent every 10 ms, for half a second.
    for (let detent = 1; detent <= 50; detent += 1) {
      action.setLocal("a", detent);

      // The first shows at once.
      if (detent === 1) expect(dial.images.map(shownOf)).toMatchObject([{ local: 1 }]);

      await vi.advanceTimersByTimeAsync(10);
    }

    await vi.advanceTimersByTimeAsync(100);
    expect(dial.images.length).toBeLessThanOrEqual(6);
    expect(shownOf(dial.images.at(-1)!)).toMatchObject({ local: 50 });
  });

  it("forgets what the action remembered under the old settings before it draws the new ones", async () => {
    const key = device("a");
    const action = new ViewAction();

    await appear(action, key);
    action.setLocal("a", "flash");
    key.images.length = 0;
    await receive(action, key, {});

    expect(key.images.length).toBeGreaterThan(0);

    for (const image of key.images) expect(shownOf(image)).not.toHaveProperty("local");
  });

  it("starts from what its view says goes on already, in the first image and in the first for new settings", async () => {
    const key = device("a");
    const startingLocal = vi.fn((contextId: string, { slot }: Settings) => `${contextId} ${slot}`);
    const action = new ViewAction({ key: { ...keyView, startingLocal } });

    await appear(action, key, { slot: 1 });
    expect(shownOf(key.images[0])).toMatchObject({ local: "a 1" });

    action.setLocal("a", "flash");
    key.images.length = 0;
    await receive(action, key, { slot: 2 });
    expect(shownOf(key.images[0])).toMatchObject({ local: "a 2" });
  });

  it("offers the current state to code that runs later", async () => {
    const action = new ViewAction();

    expect(action.state()).toBe(source.current());
    await update(null);
    expect(action.state()).toBeNull();
  });
});

describe("a view that goes wrong", () => {
  const spyLogger = (): ILogger =>
    ({ trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) as unknown as ILogger;

  it("keeps the image when the view throws, warns once and draws again when it works", async () => {
    const logger = spyLogger();
    const key = device("a");
    const other = device("b");
    const action = new ViewAction(
      {
        key: {
          ...keyView,
          view: (ird, { slot }) => {
            const value = ird!.car.tractionControl1!;

            if (slot === 1 && value > 5) throw new Error("too high");

            return { value };
          },
        },
      },
      logger,
    );

    await appear(action, key, { slot: 1 });
    await appear(action, other, { slot: 2 });

    for (const value of [6, 7, 4]) {
      await vi.advanceTimersByTimeAsync(200);
      await update({ tractionControl1: value });
    }

    expect(key.images.map(shownOf)).toEqual([{ value: 5 }, { value: 4 }]);
    expect(other.images).toHaveLength(4);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("too high"));
  });

  it("draws new settings it could not draw at first, even when they show the same", async () => {
    const key = device("a");
    const action = new ViewAction(
      {
        key: {
          ...keyView,
          view: (ird) => {
            if (ird!.car.tractionControl1! > 5) throw new Error("too high");

            return { value: 1 };
          },
        },
      },
      spyLogger(),
    );

    await appear(action, key, { slot: 1 });
    await update({ tractionControl1: 6 });
    await receive(action, key, { slot: 2 });
    await vi.advanceTimersByTimeAsync(200);
    key.images.length = 0;

    await update({ tractionControl1: 5 });
    expect(key.images).toHaveLength(1);
  });

  it("sends an image the device refused again with the next update", async () => {
    const key = device("a");
    const action = new ViewAction();

    vi.spyOn(key.context, "setImage").mockRejectedValueOnce(new Error("socket closed"));
    await appear(action, key);
    expect(key.images).toHaveLength(0);

    for (let tick = 0; tick < 3; tick++) await update({ tractionControl1: 5, tractionControl2: tick });

    await vi.advanceTimersByTimeAsync(200);
    expect(key.images.map(shownOf)).toEqual([{ value: 5 }]);
  });

  it("sends an image refused on a plugin-wide redraw again with the next update", async () => {
    const key = device("a");

    await appear(new ViewAction(), key);
    vi.spyOn(key.context, "setImage").mockRejectedValueOnce(new Error("socket closed"));
    settingsListeners.at(-1)!();
    await vi.advanceTimersByTimeAsync(200);
    expect(key.images).toHaveLength(1);

    await update({ tractionControl1: 5 });
    await vi.advanceTimersByTimeAsync(200);
    expect(key.images).toHaveLength(2);
  });

  it("sends an image refused when a flag's flash ended again with the next update", async () => {
    const key = device("a");

    await appear(new ViewAction(), key, { flagsOverlay: true });
    connection.state.flags = [{ label: "YELLOW", color: "#ffff00", textColor: "#000000", pulse: false }];
    connection.tick();
    await vi.advanceTimersByTimeAsync(0);
    key.images.length = 0;

    vi.spyOn(key.context, "setImage").mockRejectedValueOnce(new Error("socket closed"));
    connection.state.flags = [];
    connection.tick();
    await vi.advanceTimersByTimeAsync(200);
    expect(key.images).toEqual([]);

    await update({ tractionControl1: 5 });
    await vi.advanceTimersByTimeAsync(200);
    expect(key.images.map(shownOf)).toEqual([{ value: 5 }]);
  });

  it("keeps the view of a newer appearance when the disappear of the one before comes late", async () => {
    const key = device("a");
    const action = new ViewAction();
    const ended = { hasAppearanceEnded: () => true };

    await appear(action, key);
    await action.onWillDisappear({ ...eventOf(key.context, {}), ...ended } as IDeckWillDisappearEvent<Raw>);
    await update({ tractionControl1: 6 });
    await vi.advanceTimersByTimeAsync(200);

    expect(key.images.map(shownOf)).toEqual([{ value: 5 }, { value: 6 }]);
  });

  it("keeps what the view remembers when settings of an earlier appearance come late", async () => {
    const key = device("a");
    const action = new ViewAction();
    const ended = { hasAppearanceEnded: () => true };

    await appear(action, key);
    action.setLocal("a", "flash");
    await action.onDidReceiveSettings({
      ...eventOf(key.context, { slot: 2 }),
      ...ended,
    } as IDeckDidReceiveSettingsEvent<Raw>);

    expect(key.images.map(shownOf)).toEqual([{ value: 5 }, { value: 5, local: "flash" }]);
  });

  it("opens no view for an appear that comes after its own disappear", async () => {
    const key = device("a");

    await new ViewAction().onWillAppear({ ...eventOf(key.context, {}), hasAppearanceEnded: () => true });
    await update({ tractionControl1: 6 });

    expect(key.images).toEqual([]);
    expect(source.listenerCount()).toBe(0);
  });

  it("warns once of an onState that keeps failing while the key draws, and of a drawing that fails after", async () => {
    const logger = spyLogger();
    const key = device("a");
    const action = new ViewAction(
      {
        key: {
          ...keyView,
          view: (ird) => {
            const value = ird!.car.tractionControl1!;

            if (value > 8) throw new Error("too high");

            return { value };
          },
          onState: (ird) => {
            throw new Error(`no flash for ${ird!.car.tractionControl1}`);
          },
        },
      },
      logger,
    );

    await appear(action, key);

    for (const value of [6, 7, 8]) {
      await vi.advanceTimersByTimeAsync(200);
      await update({ tractionControl1: value });
    }

    expect(logger.warn).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(200);
    await update({ tractionControl1: 9 });
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  it("fails one that keeps its ird, rather than let it draw from values nobody noted", async () => {
    const logger = spyLogger();
    const key = device("a");
    let kept: SimState | null = null;
    const action = new ViewAction(
      {
        key: {
          ...keyView,
          view: (ird) => {
            kept = ird;

            return {};
          },
          draw: () => String(kept!.car.tractionControl1),
        },
      },
      logger,
    );

    await appear(action, key);

    expect(key.images).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("don't keep it"));
  });
});

describe("onState", () => {
  /** Shows "NEW" while the action remembers it, set by a rise of slot 1. */
  const watching = (onState: SimKeyView<Settings, Shown, string>["onState"]): ViewAction =>
    new ViewAction({
      key: { ...keyView, view: (_ird, _settings, local) => ({ local }), onState } as SimKeyView<Settings, Shown>,
    });

  it("sees a value that was there for one update, inside the limit", async () => {
    const key = device("a");
    const flash = vi.fn(
      (ird: SimState | null, previous: SimState | null, _settings: Settings, at: LocalHandle<string>) => {
        if ((ird?.car.tractionControl1 ?? 0) > (previous?.car.tractionControl1 ?? 0))
          at.setLocal(`NEW ${at.contextId}`);
      },
    );

    await appear(watching(flash), key);
    await update({ tractionControl1: 5 });
    await update({ tractionControl1: 5 });

    expect(flash).toHaveBeenCalledTimes(1);

    await update({ tractionControl1: 6 });
    await update({ tractionControl1: 5 });
    await vi.advanceTimersByTimeAsync(500);

    expect(flash).toHaveBeenCalledTimes(3);
    expect(key.images.map(shownOf)).toEqual([{}, { local: "NEW a" }]);
  });

  it("may keep its handle for a timer, which does nothing once the key has new settings or has come back", async () => {
    const key = device("a");
    const handles: LocalHandle<string>[] = [];
    const action = watching((_ird, _previous, _settings, at) => {
      handles.push(at);
      at.setLocal("NEW");
    });

    await appear(action, key);
    await receive(action, key, {});
    handles[0].setLocal("late");
    expect([handles[0].local, handles[1].local]).toEqual([undefined, "NEW"]);

    await action.onWillDisappear(eventOf(key.context, {}));
    await appear(action, key);
    handles[1].setLocal("late");
    expect([handles[1].local, handles[2].local]).toEqual([undefined, "NEW"]);
  });

  it("gets the same state twice when the key appears and for new settings, and draws that once", async () => {
    const key = device("a");
    const calls: boolean[] = [];
    const action = watching((ird, previous, _settings, at) => {
      calls.push(ird === previous);
      at.setLocal("ready");
    });

    await appear(action, key);
    await receive(action, key, { slot: 2 });
    await update({ tractionControl1: 6 });

    expect(calls).toEqual([true, true]);
    expect(key.images.map(shownOf)).toEqual([{ local: "ready" }, { local: "ready" }]);
  });

  it("waits for a value it read only from the previous state", async () => {
    const run = vi.fn((ird: SimState | null, previous: SimState | null) => {
      if (previous !== ird) void previous?.car.tractionControl2;

      void ird?.car.tractionControl1;
    });

    await appear(watching(run), device("a"));
    await update({ tractionControl1: 6, tractionControl2: 1 });
    await update({ tractionControl1: 6, tractionControl2: 2 });

    expect(run).toHaveBeenCalledTimes(3);
  });

  it("still draws the key when it throws", async () => {
    const key = device("a");

    await appear(
      watching(() => {
        throw new Error("broken");
      }),
      key,
    );

    expect(key.images).toHaveLength(1);
  });
});

describe("a dial drawn from a view", () => {
  const dialView = (seen: DialCanvasProfile[] = []): SimDialView =>
    ({
      readSettings: (stored) => stored,
      view: (ird) => ({ value: ird?.car.tractionControl1 }),
      draw: (shown, _settings, look) => {
        seen.push(look.canvas);

        return JSON.stringify({ shown });
      },
    }) satisfies SimDialView;

  it("is drawn on its own screen by the same rules, a plugin-wide setting included", async () => {
    const seen: DialCanvasProfile[] = [];
    const dial = device("d", SD_PLUS_STRIP_CANVAS);
    const action = new ViewAction({ dial: dialView(seen) });

    await appear(action, dial);
    await update({ tractionControl1: 5, tractionControl2: 1 });
    await update({ tractionControl1: 6 });
    await receive(action, dial, {});
    settingsListeners.at(-1)!();
    await vi.advanceTimersByTimeAsync(100);

    expect(dial.images.map(shownOf)).toEqual([{ value: 5 }, { value: 6 }, { value: 6 }, { value: 6 }]);
    expect(new Set(seen)).toEqual(new Set([SD_PLUS_STRIP_CANVAS]));
    expect(view).not.toHaveBeenCalled();
  });

  it("is drawn at most ten times a second for plugin-wide settings, the last one included", async () => {
    const dial = device("d", SD_PLUS_STRIP_CANVAS);

    await appear(new ViewAction({ dial: dialView() }), dial);
    dial.images.length = 0;

    for (let change = 0; change < 20; change++) {
      settingsListeners.at(-1)!();
      await vi.advanceTimersByTimeAsync(10);
    }

    await vi.advanceTimersByTimeAsync(1000);
    expect(dial.images).toHaveLength(3);
  });

  it("does not keep the action waiting for a first image that is slow or fails", async () => {
    const dial = device("d", SD_PLUS_STRIP_CANVAS);
    const action = new ViewAction({ dial: dialView() });
    const send = vi.spyOn(dial.context, "setDialCanvas");

    send.mockRejectedValueOnce(new Error("gone"));
    await expect(appear(action, dial)).resolves.toBeUndefined();

    send.mockReturnValueOnce(new Promise(() => {}));
    await expect(receive(action, dial, {})).resolves.toBeUndefined();
  });

  it("is left to the action when that has a view for its keys alone", async () => {
    const dial = device("d", SD_PLUS_STRIP_CANVAS);

    await appear(new ViewAction(), dial);
    await update({ tractionControl1: 6 });

    expect(dial.images).toEqual([]);
    expect(source.listenerCount()).toBe(0);
  });
});
