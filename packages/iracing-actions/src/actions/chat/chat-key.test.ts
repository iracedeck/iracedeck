/** What a Chat key shows, over the real deck-core and a state the test sets (#2147). */
import { _resetSimConnection } from "@iracedeck/deck-core";
import { createFakeSimConnection, initializeSimConnection } from "@iracedeck/deck-core/testing";
import { dataUriToSvg } from "@iracedeck/icon-composer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { Chat } from "./chat.js";

let deck: NeutralDeck;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  initializeSimConnection(createFakeSimConnection().connection);
  deck = await NeutralDeck.start();
});

afterEach(() => {
  deck.stop();
  _resetSimConnection();
  vi.useRealTimers();
});

async function appear(settings: Record<string, unknown>): Promise<string[]> {
  const images: string[] = [];
  const key = {
    id: "key",
    isDial: () => false,
    isKey: () => true,
    dialCanvas: () => null,
    setTitle: async () => {},
    setImage: async (image: string) => void images.push(dataUriToSvg(image)),
    setSettings: async () => {},
  };

  await new Chat().onWillAppear({
    action: key,
    payload: { settings: { addedWithVersion: "9.9.9", ...settings } },
  } as never);
  await vi.advanceTimersByTimeAsync(200);

  return images;
}

describe("a Chat key", () => {
  it("shows its text with the variables filled in, and again when one has changed", async () => {
    deck.state({ race: { positionClass: 3 } });
    const images = await appear({ mode: "send-message", keyText: "NOW P{{ird.race.positionClass}}" });

    deck.state({ race: { positionClass: 3, carsClass: 20 } });
    await vi.advanceTimersByTimeAsync(200);
    deck.state({ race: { positionClass: 4 } });
    await vi.advanceTimersByTimeAsync(200);

    expect(images).toHaveLength(2);
    expect(images[0]).toContain("NOW P3");
    expect(images[1]).toContain("NOW P4");
  });

  it("shows the message when its own text comes out empty", async () => {
    deck.state({ race: { positionClass: 3 } });

    const images = await appear({ mode: "send-message", message: "P{{ird.race.positionClass}}", keyText: "" });

    expect(images.at(-1)).toContain("P3");
  });

  it("warns while Whisper has no key, and no longer once it has", async () => {
    const images = await appear({ mode: "whisper" });

    deck.bind("chatWhisper");
    await vi.advanceTimersByTimeAsync(200);

    expect(images).toHaveLength(2);
    expect(images[1]).not.toBe(images[0]);
  });
});
