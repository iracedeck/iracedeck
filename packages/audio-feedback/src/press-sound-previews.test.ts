import { type ILogger, silentLogger } from "@iracedeck/logger";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { isPressSoundPreviewKind, runPressSoundPreview } from "./press-sound-previews.js";
import { playPressSound } from "./press-sounds.js";

vi.mock("./press-sounds.js", () => ({ playPressSound: vi.fn() }));

const logger: ILogger = { ...silentLogger, info: vi.fn() };

describe("press sound previews (#269)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each([
    ["press-tap", "tap", "tap"],
    ["press-long", "long", "long press"],
  ] as const)("%s plays the %s press sound through the player", (kind, sound, name) => {
    runPressSoundPreview(kind, logger);

    expect(vi.mocked(playPressSound).mock.calls).toEqual([[sound]]);
    expect(logger.info).toHaveBeenCalledWith(`Playing press sound test: ${name}`);
  });

  it("accepts its two kinds and nothing else a page could send", () => {
    expect(isPressSoundPreviewKind("press-tap")).toBe(true);
    expect(isPressSoundPreviewKind("press-long")).toBe(true);

    for (const value of ["radar", "press", "tap", "Press-Tap", " press-tap", "toString", "", 42, null, undefined]) {
      expect(isPressSoundPreviewKind(value)).toBe(false);
    }
  });
});
