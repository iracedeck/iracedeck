/** The keys and dials a test puts on the deck, and the events a host sends for them. */
import { dataUriToSvg } from "@iracedeck/deck-core";
import { vi } from "vitest";

export const STRIP = { id: "sd-plus-strip", width: 200, height: 100 } as const;
export const KNOB = { id: "stream-dock-knob", width: 176, height: 112 } as const;

type Canvas = typeof STRIP | typeof KNOB | null;

const spy = () => vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);

function context(id: string, isDial: boolean, canvas: Canvas) {
  return {
    id,
    isKey: () => !isDial,
    isDial: () => isDial,
    dialCanvas: () => canvas,
    setDialCanvas: spy(),
    setImage: spy(),
    setTitle: spy(),
    setSettings: spy(),
    setFeedback: spy(),
    setTriggerDescription: spy(),
  };
}

export type TestContext = ReturnType<typeof context>;

export const keyContext = (id = "key"): TestContext => context(id, false, null);
export const dialContext = (id = "dial", canvas: Canvas = STRIP): TestContext => context(id, true, canvas);

/** The last image a key, or a dial's own screen, was sent. */
export function lastImage(ctx: TestContext): string {
  const sent = ctx.isDial() ? ctx.setDialCanvas : ctx.setImage;

  return dataUriToSvg(sent.mock.calls.at(-1)?.[0] as string);
}

/** The words an image shows, line by line. */
export const textsOf = (svg: string): string[] =>
  [...svg.matchAll(/>([^<>]+)<\/(?:text|tspan)>/g)].map(([, text]) => text.trim()).filter(Boolean);

type Settings = Record<string, unknown>;

/** Any lifecycle or press event. Typed `never`, so that it fits every action's own. */
export const eventOf = (action: TestContext, settings: Settings = {}): never =>
  ({ action, payload: { settings }, isSuperseded: () => false, hasAppearanceEnded: () => false }) as never;

export const turnOf = (action: TestContext, settings: Settings, ticks: number, pressed = false): never =>
  ({ action, payload: { settings, ticks, pressed } }) as never;

export const touchOf = (action: TestContext, settings: Settings, hold: boolean): never =>
  ({ action, payload: { settings, tapPos: [0, 0], hold } }) as never;
