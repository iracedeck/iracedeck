import { describe, expect, it, vi } from "vitest";

import { registerTrackVocabulary } from "./track.js";

/** The one condition the family registers, with the resolver it was handed. */
function registerWith(getOvalTrack: () => boolean | null) {
  const defineCond = vi.fn<Parameters<typeof registerTrackVocabulary>[0]["defineCond"]>();

  registerTrackVocabulary({ defineCond }, getOvalTrack);
  expect(defineCond).toHaveBeenCalledTimes(1);

  const [name, predicate, description] = defineCond.mock.calls[0]!;

  return { name, isOval: () => (predicate as () => boolean)(), description };
}

describe("registerTrackVocabulary (issue #934)", () => {
  it("registers track.isOval with a description for the published reference", () => {
    const { name, description } = registerWith(() => true);

    expect(name).toBe("track.isOval");
    expect(description).not.toBe("");
  });

  it.each([
    [true, true],
    [false, false],
    [null, false],
  ])("a track answering %s reads %s", (answer, expected) => {
    expect(registerWith(() => answer).isOval()).toBe(expected);
  });

  it("reads the track every time it is asked", () => {
    let oval: boolean | null = null;
    const { isOval } = registerWith(() => oval);

    expect(isOval()).toBe(false);
    oval = true;
    expect(isOval()).toBe(true);
  });
});
