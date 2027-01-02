/**
 * A deck over a car whose pit service answers, for the recordings of what the
 * pit service actions send and draw (#2145). Everything between the telemetry,
 * the image and the command is real; the sim's pit screen is
 * {@link PitService}, and a chat message and a key press are noted.
 */
import {
  _resetKeyboard,
  dataUriToSvg,
  type IKeyboardService,
  initializeKeyboard,
  type KeyCombination,
} from "@iracedeck/deck-core";
import { PitSvFlags, type SDKBundle, type TelemetryData } from "@iracedeck/iracing-sdk";
import { raceSessionInfo, raceTicks } from "@iracedeck/sim-events-iracing/testing";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect, vi } from "vitest";

import { type DeckSlot, LiveDeck, type LiveDeckOptions, type SimMemory } from "../shared/live-deck.test-support.js";

/** How long the sim takes to show what it was sent. */
const REFLECTION_MS = 50;
const TICK_MS = 1000 / 60;
const RACE_MOMENT = 300;

/** The macro's names for several tires at once. */
const TIRE_GROUPS: Readonly<Record<string, readonly string[]>> = {
  "!t": ["lf", "rf", "lr", "rr"],
  "!l": ["lf", "lr"],
  "!r": ["rf", "rr"],
};

const TIRE_FLAGS = {
  lf: PitSvFlags.LFTireChange,
  rf: PitSvFlags.RFTireChange,
  lr: PitSvFlags.LRTireChange,
  rr: PitSvFlags.RRTireChange,
} as const;
const ALL_TIRE_FLAGS = Object.values(TIRE_FLAGS).reduce((all, flag) => all | flag, 0);

/** The car in the sim, by what its pit service depends on. */
export interface PitCar {
  readonly path: string;
  readonly tankLtr: number;
  /** The amounts its fuel request can be set to, a whole number of these litres. */
  readonly requestStepLtr: number;
  readonly fuelKgPerLtr?: number;
  readonly compounds?: readonly string[];
  readonly tireChanges?: "corner" | "side" | "all";
  /** Whether autofuel can be used, or `undefined` when the car has none. */
  readonly autofuelEnabled?: boolean;
  readonly fastRepairs?: number;
}

export const METRIC = 1;
export const IMPERIAL = 0;

/** The recorded session with `car` as the driver's. */
function sessionWith({ path, tankLtr, fuelKgPerLtr, compounds }: PitCar): unknown {
  const session = structuredClone(raceSessionInfo()) as { DriverInfo: Record<string, unknown> };
  const [driver] = session.DriverInfo.Drivers as Record<string, unknown>[];

  Object.assign(driver!, { CarPath: path });
  Object.assign(session.DriverInfo, {
    DriverCarFuelMaxLtr: tankLtr,
    DriverCarMaxFuelPct: 1,
    ...(fuelKgPerLtr !== undefined && { DriverCarFuelKgPerLtr: fuelKgPerLtr }),
    ...(compounds && {
      DriverTires: compounds.map((name, index) => ({ TireIndex: index, TireCompoundType: name })),
    }),
  });

  return session;
}

/** What the driver's pit screen says and what the sim makes of a command, `REFLECTION_MS` later. */
export class PitService implements SimMemory {
  connected = true;
  displayUnits: number | undefined = METRIC;
  flags = 0;
  requestLtr = 0;
  levelLtr = 30;
  /** Litres a second, negative while the pump fills the tank. */
  burnLtrPerSecond = 0;
  fittedCompound = 0;
  nextCompound = 0;
  isAutofuelActive = false;
  isServiced = false;
  /** The commands, chat messages and key presses, in the order they went out. */
  sent: string[] = [];
  private readonly tick: TelemetryData;
  private readonly startedAt = Date.now();
  private levelReadAt = Date.now();
  private readonly session: unknown;

  constructor(readonly car: PitCar) {
    this.tick = raceTicks({ from: RACE_MOMENT }).next().value as TelemetryData;
    this.session = sessionWith(car);
  }

  isConnected(): boolean {
    return this.connected;
  }

  getTelemetry(): TelemetryData | null {
    if (!this.connected) return null;

    const now = Date.now();
    const elapsed = now - this.startedAt;

    this.levelLtr = Math.max(0, this.levelLtr - (this.burnLtrPerSecond * (now - this.levelReadAt)) / 1000);
    this.levelReadAt = now;

    const { tireChanges, autofuelEnabled, fastRepairs = 1, tankLtr } = this.car;

    return {
      ...this.tick,
      SessionTick: (this.tick.SessionTick as number) + Math.floor(elapsed / TICK_MS),
      SessionTime: (this.tick.SessionTime as number) + elapsed / 1000,
      DisplayUnits: this.displayUnits,
      PitSvFlags: this.flags,
      PitSvFuel: this.requestLtr,
      PitSvTireCompound: this.nextCompound,
      PlayerTireCompound: this.fittedCompound,
      PitstopActive: this.isServiced,
      FuelLevel: this.levelLtr,
      FuelLevelPct: this.levelLtr / tankLtr,
      FastRepairAvailable: fastRepairs,
      ...(autofuelEnabled !== undefined && {
        dpFuelAutoFillEnabled: autofuelEnabled ? 1 : 0,
        dpFuelAutoFillActive: this.isAutofuelActive ? 1 : 0,
      }),
      ...(tireChanges === "corner" && { dpLFTireChange: 0, dpRFTireChange: 0, dpLRTireChange: 0, dpRRTireChange: 0 }),
      ...(tireChanges === "side" && { dpLTireChange: 0, dpRTireChange: 0 }),
      ...(tireChanges === "all" && { dpTireChange: 0 }),
    } as TelemetryData;
  }

  getSessionInfo(): unknown {
    return this.connected ? this.session : null;
  }

  /** Notes what went out and does it, once the sim would show it. */
  receive(command: string, effect: () => void = () => {}): true {
    this.sent.push(command);
    setTimeout(effect, REFLECTION_MS);

    return true;
  }

  setFlag(flag: number, on: boolean): void {
    this.flags = on ? this.flags | flag : this.flags & ~flag;
  }

  /** The request as the car's pit crew can fill it: 0 keeps the amount there is. */
  requestFuel(liters: number): void {
    const { requestStepLtr, tankLtr } = this.car;

    if (liters > 0) this.requestLtr = Math.min(tankLtr, Math.round(liters / requestStepLtr) * requestStepLtr);

    this.setFlag(PitSvFlags.FuelFill, true);
  }

  /** A pit macro: `#t` asks for every tire, `!` turns what follows round. */
  runMacro(macro: string): void {
    if (macro === "#t") this.setFlag(ALL_TIRE_FLAGS, true);

    const turned = new Set(
      macro
        .replace(/^#/, "")
        .split(" ")
        .flatMap((part) => TIRE_GROUPS[part] ?? part)
        .map((part) => part.replace("!", "")),
    );

    for (const [tire, flag] of Object.entries(TIRE_FLAGS)) if (turned.has(tire)) this.flags ^= flag;
  }
}

/** An image as a short name of its own. */
export const hash = (image: string): string => createHash("sha256").update(image).digest("hex").slice(0, 12);

export const wait = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

/** The bindings the actions tap, each with a key that tells which it was. */
export const KEYS = {
  pitQuickActionsPitSummary: "f1",
  fuelServiceToggleAutofuel: "f2",
  fuelServiceLapMarginIncrease: "f3",
  fuelServiceLapMarginDecrease: "f4",
  blackBoxLapTiming: "f5",
  blackBoxFuel: "f6",
} as const;

export class PitDeck {
  readonly service: PitService;
  readonly deck: LiveDeck;

  constructor(
    slots: readonly DeckSlot[],
    car: PitCar,
    options: Pick<LiveDeckOptions, "boundTo" | "globalSettings"> = {},
  ) {
    this.service = new PitService(car);
    this.deck = new LiveDeck({
      slots,
      advance: wait,
      memory: this.service,
      boundTo: KEYS,
      ...options,
      onInstalled: (bundle) => this.install(bundle),
    });
  }

  /** The sim goes away or comes back, and the plugin sees it. */
  async setConnected(connected: boolean): Promise<void> {
    this.service.connected = connected;
    await wait(12_000);
  }

  /** The commands since the last call. */
  takeSent(): string[] {
    const { sent } = this.service;

    this.service.sent = [];

    return sent;
  }

  /** The texts on a key or dial in their order, and a hash of all of its image. */
  screen(id: string): string {
    const { image } = this.deck.outputs.get(id)!;
    const texts = [...dataUriToSvg(image).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(([, text]) => text);

    return `${texts.join(" | ")} #${hash(image)}`;
  }

  /** What the pit screen asks for. */
  asked(): string {
    const { flags, requestLtr, nextCompound, isAutofuelActive } = this.service;
    const set = Object.entries(PitSvFlags)
      .filter(([, flag]) => typeof flag === "number" && (flags & flag) !== 0)
      .map(([name]) => name);

    return [
      `${requestLtr.toFixed(2)} L`,
      ...set,
      `compound ${nextCompound}`,
      ...(isAutofuelActive ? ["autofuel"] : []),
    ].join(", ");
  }

  private install({ commands }: SDKBundle): void {
    const { service } = this;
    const flag = (name: keyof typeof PitSvFlags & string, on: boolean) => () =>
      service.setFlag(PitSvFlags[name] as number, on);

    Object.assign(commands.pit, {
      clear: () =>
        service.receive("pit.clear", () => {
          service.flags = 0;
        }),
      windshield: () => service.receive("pit.windshield", flag("WindshieldTearoff", true)),
      clearWindshield: () => service.receive("pit.clearWindshield", flag("WindshieldTearoff", false)),
      fastRepair: () => service.receive("pit.fastRepair", flag("FastRepair", true)),
      clearFastRepair: () => service.receive("pit.clearFastRepair", flag("FastRepair", false)),
      fuel: (liters = 0) => service.receive(`pit.fuel ${liters}`, () => service.requestFuel(liters)),
      clearFuel: () => service.receive("pit.clearFuel", flag("FuelFill", false)),
      clearTires: () => service.receive("pit.clearTires", () => service.setFlag(ALL_TIRE_FLAGS, false)),
      tireCompound: (index: number) =>
        service.receive(`pit.tireCompound ${index}`, () => {
          service.nextCompound = index;
        }),
    });
    Object.assign(commands.chat, {
      sendMessage: async (message: string) => service.receive(`chat ${message}`, () => service.runMacro(message)),
    });

    const keyboard: IKeyboardService = initializeKeyboard();

    vi.spyOn(keyboard, "sendKeyCombination").mockImplementation(async (keys: KeyCombination) => this.press(keys.key));
    vi.spyOn(keyboard, "sendKeySequence").mockImplementation(async (sequence) => {
      for (const { key } of sequence) this.press(key);

      return true;
    });
  }

  private press(key: string): true {
    const { service } = this;

    return service.receive(`key ${key}`, () => {
      if (key === KEYS.fuelServiceToggleAutofuel) service.isAutofuelActive = !service.isAutofuelActive;

      if (key === KEYS.fuelServiceLapMarginIncrease) service.requestFuel(service.requestLtr + 2);

      if (key === KEYS.fuelServiceLapMarginDecrease) service.requestFuel(service.requestLtr - 2);
    });
  }
}

export const PIT_CARS = {
  "a car that takes whole liters": {
    path: "liter car",
    tankLtr: 100,
    requestStepLtr: 1,
    fuelKgPerLtr: 0.75,
    compounds: ["Dry", "Wet"],
    tireChanges: "corner",
    autofuelEnabled: true,
  },
  "a car that takes whole gallons": {
    path: "gallon car",
    tankLtr: 45,
    requestStepLtr: 3.785411784,
    compounds: ["Hard"],
    tireChanges: "all",
  },
  "a car on an oval": {
    path: "oval car",
    tankLtr: 68.1,
    requestStepLtr: 0.1,
    fuelKgPerLtr: 0.72,
    compounds: ["Soft", "Medium", "Hard"],
    tireChanges: "side",
    autofuelEnabled: false,
    fastRepairs: 0,
  },
} as const satisfies Record<string, PitCar>;

let running: PitDeck | null = null;

/** Before each test: the fake clock at one moment. */
export function beginPitTest(): void {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 31, 12));
}

export async function startPitDeck(deck: PitDeck): Promise<PitDeck> {
  running = deck;
  await deck.deck.start();
  await wait(500);

  return deck;
}

/** After each test: the running deck off the screen, and everything it set up gone. */
export async function endPitTest(): Promise<void> {
  // Stopping throws what the deck logged as an error, which must not fail the next test as well.
  try {
    await running?.deck.stop();
  } finally {
    running = null;
    _resetKeyboard();
    vi.useRealTimers();
  }
}

export type Settings = Record<string, unknown>;
export type Lines = Record<string, unknown>;

export const slot = (action: unknown, settings: Settings, surface: "key" | "dial" = "key"): DeckSlot => ({
  id: JSON.stringify(settings),
  action: action as never,
  settings,
  surface,
});

/** Everything there is to ask for. */
const EVERYTHING = Object.values(PitSvFlags).reduce<number>(
  (all, flag) => (typeof flag === "number" ? all | flag : all),
  0,
);

/** What the pit screen asks for when a key or dial is used. */
export const ASKED: Readonly<Record<string, (service: PitService) => void>> = {
  nothing: (service) => Object.assign(service, { flags: 0, requestLtr: 0, nextCompound: 0, isAutofuelActive: false }),
  everything: (service) =>
    Object.assign(service, {
      flags: EVERYTHING,
      requestLtr: 5 * service.car.requestStepLtr,
      nextCompound: (service.car.compounds?.length ?? 1) - 1,
      isAutofuelActive: service.car.autofuelEnabled !== undefined,
    }),
  "two tires and some fuel, unarmed": (service) =>
    Object.assign(service, {
      flags: PitSvFlags.LFTireChange | PitSvFlags.LRTireChange,
      requestLtr: 2 * service.car.requestStepLtr,
      nextCompound: 0,
      isAutofuelActive: false,
    }),
};

/** What the key or dial `id` sends and shows from here on, and what is asked for once all is at rest. */
export async function outcome(deck: PitDeck, id: string, restMs = 3_000): Promise<Lines> {
  await wait(120);

  const soon = deck.screen(id);

  await wait(restMs);

  return { sent: deck.takeSent(), soon, atRest: deck.screen(id), asked: deck.asked() };
}

export async function begin(deck: PitDeck, asked: string): Promise<void> {
  ASKED[asked](deck.service);
  await wait(600);
  deck.takeSent();
}

const UPDATE_GOLDEN = process.env.DECK_GOLDEN_UPDATE === "1";

/** A recording beside the test at `testUrl`: each part is held to it, or replaces its own when it is to be updated. */
export class Golden {
  private readonly url: URL;

  constructor(testUrl: string, name: string) {
    this.url = new URL(`./__golden__/${name}.json`, testUrl);
  }

  check(part: string, lines: Lines): void {
    if (UPDATE_GOLDEN) this.write({ ...(existsSync(this.url) && this.read()), [part]: lines });

    expect(lines).toEqual(this.read()[part]);
  }

  private read(): Lines {
    return JSON.parse(readFileSync(this.url, "utf-8")) as Lines;
  }

  private write(recorded: Lines): void {
    mkdirSync(new URL("./", this.url), { recursive: true });
    writeFileSync(this.url, `${JSON.stringify(recorded, null, 2)}\n`);
  }
}
