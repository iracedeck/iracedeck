/**
 * The pass-through dial funnel (#1670) forwards and gates as `BaseAction`'s
 * real one does, and works from inside a `vi.mock("@iracedeck/deck-core", …)`
 * factory, the way the action tests use it.
 */
import { ConnectionStateAwareAction, type DialCanvasProfile, type IDeckActionContext } from "@iracedeck/deck-core";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

import { type DialFunnel, PASS_THROUGH_DIAL_NAME_CARD, passThroughDialFunnel } from "./dial-funnel.test-support.js";

// The documented factory pattern, in the shape most action tests have: a
// factory that defines only the names it stands in for (no `DIAL_NAME_CARD`,
// no profiles) and imports the helper inside itself. Were the helper to load
// `@iracedeck/deck-core` at run time, it would meet this mock.
vi.mock("@iracedeck/deck-core", async () => {
  const { passThroughDialFunnel: makeFunnel } = await import("./dial-funnel.test-support.js");
  const funnel = makeFunnel();

  return {
    ConnectionStateAwareAction: class MockConnectionStateAwareAction {
      setDialImage = funnel.setDialImage;
      setDialNameCard = funnel.setDialNameCard;
    },
  };
});

// The hardware profiles, written out because the mock above has none.
const SD_PLUS_STRIP_CANVAS: DialCanvasProfile = { id: "sd-plus-strip", width: 200, height: 100 };
const STREAM_DOCK_KNOB_CANVAS: DialCanvasProfile = { id: "stream-dock-knob", width: 176, height: 112 };

/** A dial context on `canvas`; `null` stands for a key, an Information area or a Ulanzi dial. */
function fakeDial(canvas: DialCanvasProfile | null): IDeckActionContext {
  return {
    id: "ctx-dial",
    isKey: () => canvas === null,
    isDial: () => canvas !== null,
    setImage: vi.fn().mockResolvedValue(undefined),
    setTitle: vi.fn().mockResolvedValue(undefined),
    setSettings: vi.fn().mockResolvedValue(undefined),
    setFeedback: vi.fn().mockResolvedValue(undefined),
    setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
    setTriggerDescription: vi.fn().mockResolvedValue(undefined),
    dialCanvas: () => canvas,
    setDialCanvas: vi.fn().mockResolvedValue(undefined),
    sendToPropertyInspector: async () => undefined,
  };
}

const FRAME = "data:image/svg+xml;base64,ZnJhbWU=";
const NAME_CARD = "data:image/svg+xml;base64,bmFtZQ==";

describe("passThroughDialFunnel (#1670)", () => {
  describe("setDialImage", () => {
    it.each([
      { name: "Stream Deck+ strip", canvas: SD_PLUS_STRIP_CANVAS },
      { name: "Stream Dock knob", canvas: STREAM_DOCK_KNOB_CANVAS },
    ])("forwards the image unchanged on the $name", async ({ canvas }) => {
      const dial = fakeDial(canvas);

      await passThroughDialFunnel().setDialImage(dial, FRAME);

      expect(vi.mocked(dial.setDialCanvas).mock.calls).toEqual([[FRAME]]);
      expect(dial.setImage).not.toHaveBeenCalled();
    });

    it("sends nothing where the context has no dial canvas", async () => {
      const context = fakeDial(null);

      await passThroughDialFunnel().setDialImage(context, FRAME);

      expect(context.setDialCanvas).not.toHaveBeenCalled();
    });

    it("lets a rejection reach the caller", async () => {
      const dial = fakeDial(SD_PLUS_STRIP_CANVAS);
      vi.mocked(dial.setDialCanvas).mockRejectedValueOnce(new Error("host gone"));

      await expect(passThroughDialFunnel().setDialImage(dial, FRAME)).rejects.toThrow("host gone");
    });
  });

  describe("setDialNameCard", () => {
    it("sends the card on the Stream Deck+ strip", () => {
      const dial = fakeDial(SD_PLUS_STRIP_CANVAS);

      passThroughDialFunnel().setDialNameCard(dial, NAME_CARD);

      expect(vi.mocked(dial.setImage).mock.calls).toEqual([[NAME_CARD]]);
      expect(dial.setDialCanvas).not.toHaveBeenCalled();
    });

    it.each([
      { name: "a Stream Dock knob", canvas: STREAM_DOCK_KNOB_CANVAS },
      { name: "a context with no dial canvas", canvas: null },
    ])("sends nothing on $name", ({ canvas }) => {
      const context = fakeDial(canvas);

      passThroughDialFunnel().setDialNameCard(context, NAME_CARD);

      expect(context.setImage).not.toHaveBeenCalled();
      expect(context.setDialCanvas).not.toHaveBeenCalled();
    });

    it("swallows a rejection, as the real funnel does", async () => {
      // A plain function, not a `vi.fn()`: a spy attaches its own handler to
      // every promise it returns (to record `settledResults`), which would hide
      // an unhandled rejection from this test.
      const sent: string[] = [];
      const dial: IDeckActionContext = {
        ...fakeDial(SD_PLUS_STRIP_CANVAS),
        setImage: (image: string) => {
          sent.push(image);

          return Promise.reject(new Error("host gone"));
        },
      };
      const unhandled: unknown[] = [];
      const record = (reason: unknown): void => {
        unhandled.push(reason);
      };
      process.on("unhandledRejection", record);

      try {
        expect(() => passThroughDialFunnel().setDialNameCard(dial, NAME_CARD)).not.toThrow();
        // Node reports an unhandled rejection after the microtask queue drains.
        await new Promise((resolve) => setTimeout(resolve, 0));
      } finally {
        process.off("unhandledRejection", record);
      }

      expect(sent).toEqual([NAME_CARD]);
      expect(unhandled).toEqual([]);
    });
  });

  it("holds the same name-card gate as deck-core's DIAL_NAME_CARD", async () => {
    const actual = await vi.importActual<typeof import("@iracedeck/deck-core")>("@iracedeck/deck-core");

    expect(PASS_THROUGH_DIAL_NAME_CARD).toEqual(actual.DIAL_NAME_CARD);
  });

  it("imports nothing at run time, so loading it never meets a deck-core mock", () => {
    // The factory test below still passes with a run-time import of
    // `DIAL_NAME_CARD` (tried once: there the helper is first loaded from
    // inside the factory). A surface test that imports the helper statically
    // while mocking deck-core without that name would break, so the property
    // is checked on the source itself.
    const source = readFileSync(new URL("./dial-funnel.test-support.ts", import.meta.url), "utf8");
    const imports = source.split("\n").filter((line) => /^import\b/.test(line));

    expect(imports.length).toBeGreaterThan(0);
    expect(imports.filter((line) => !/^import type\b/.test(line))).toEqual([]);
  });

  it("has members that work detached, with no `this`", async () => {
    const { setDialImage, setDialNameCard } = passThroughDialFunnel();
    const dial = fakeDial(SD_PLUS_STRIP_CANVAS);

    await setDialImage(dial, FRAME);
    setDialNameCard(dial, NAME_CARD);

    expect(dial.setDialCanvas).toHaveBeenCalledWith(FRAME);
    expect(dial.setImage).toHaveBeenCalledWith(NAME_CARD);
  });

  it("serves a mocked ConnectionStateAwareAction from inside a vi.mock factory", async () => {
    const mocked = new (ConnectionStateAwareAction as unknown as new () => DialFunnel)();
    const strip = fakeDial(SD_PLUS_STRIP_CANVAS);
    const knob = fakeDial(STREAM_DOCK_KNOB_CANVAS);

    await mocked.setDialImage(knob, FRAME);
    mocked.setDialNameCard(knob, NAME_CARD);
    mocked.setDialNameCard(strip, NAME_CARD);

    expect(knob.setDialCanvas).toHaveBeenCalledWith(FRAME);
    expect(knob.setImage).not.toHaveBeenCalled();
    expect(strip.setImage).toHaveBeenCalledWith(NAME_CARD);
  });
});
