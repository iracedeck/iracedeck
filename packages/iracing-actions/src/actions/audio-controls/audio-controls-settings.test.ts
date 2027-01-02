import { describe, expect, it, vi } from "vitest";

import { DIAL_PRESS_ACTIONS, isInternalAudioCategory, parseAudioControlsSettings } from "./audio-controls-settings.js";

// Real zod semantics for the extended schema (defaults + the `dial` prefault).
vi.mock("@iracedeck/deck-core", async () => {
  const { z } = await import("zod");

  return {
    CommonSettings: { extend: (shape: never) => z.object(shape).passthrough() },
  };
});

describe("audio-controls settings", () => {
  it("parses empty settings to full defaults including the dial prefault", () => {
    const s = parseAudioControlsSettings({});
    expect(s.category).toBe("push-to-talk");
    expect(s.action).toBe("volume-up");
    expect(s.dial).toEqual({ category: "voice-chat", pressAction: "none" });
  });

  it("parses a missing dial key the same as an empty dial object", () => {
    expect(parseAudioControlsSettings({ category: "master" }).dial).toEqual(
      parseAudioControlsSettings({ category: "master", dial: {} }).dial,
    );
  });

  it("falls back to full defaults when the object itself can't be parsed", () => {
    // The per-field .catch guards the action's own enums; a non-object (or a
    // malformed CommonSettings field) still fails the parse outright, and the
    // action must keep working on defaults rather than throw.
    const s = parseAudioControlsSettings("not an object");
    expect(s.category).toBe("push-to-talk");
    expect(s.action).toBe("volume-up");
    expect(s.dial).toEqual({ category: "voice-chat", pressAction: "none" });
  });

  it("keeps persisted dial fields and defaults the rest", () => {
    const s = parseAudioControlsSettings({ dial: { category: "radar" } });
    expect(s.dial.category).toBe("radar");
    expect(s.dial.pressAction).toBe("none");
  });

  it("keeps the rest of the instance when a keypad field holds an unknown value", () => {
    // The two surfaces share one settings blob: an unrecognized keypad value
    // (e.g. a profile written by a newer build) must not wipe the dial half.
    const s = parseAudioControlsSettings({
      category: "not-a-category",
      dial: { category: "spotter", pressAction: "skip-call" },
    });
    expect(s.category).toBe("push-to-talk");
    expect(s.dial.category).toBe("spotter");
    expect(s.dial.pressAction).toBe("skip-call");
  });

  it("keeps the rest of the instance when a dial field holds an unknown value", () => {
    // A dial configured on a newer build (or a hand-edited profile) must not
    // reset the whole instance — only the offending field falls back.
    const s = parseAudioControlsSettings({
      category: "master",
      action: "volume-down",
      dial: { category: "bogus", pressAction: "push-to-talk" },
    });
    expect(s.dial.category).toBe("voice-chat");
    expect(s.dial.pressAction).toBe("push-to-talk");
    expect(s.category).toBe("master");
    expect(s.action).toBe("volume-down");
  });

  it("accepts the spotter dial category (#809)", () => {
    const s = parseAudioControlsSettings({ dial: { category: "spotter", pressAction: "skip-call" } });
    expect(s.dial).toEqual({ category: "spotter", pressAction: "skip-call" });
  });

  describe("Mute a Driver (#863)", () => {
    it("parses mute-driver on the keypad action axis", () => {
      const s = parseAudioControlsSettings({ category: "voice-chat", action: "mute-driver" });
      expect(s.category).toBe("voice-chat");
      expect(s.action).toBe("mute-driver");
    });

    it("parses mute-driver on the dial press axis", () => {
      expect(DIAL_PRESS_ACTIONS).toContain("mute-driver");
      const s = parseAudioControlsSettings({ dial: { category: "voice-chat", pressAction: "mute-driver" } });
      expect(s.dial).toEqual({ category: "voice-chat", pressAction: "mute-driver" });
    });

    it("keeps per-field .catch degradation around the new value on both axes", () => {
      // An unknown keypad action degrades only that field; the dial press
      // holding the new value survives — and vice versa.
      const keypadBad = parseAudioControlsSettings({
        category: "voice-chat",
        action: "not-an-action",
        dial: { category: "voice-chat", pressAction: "mute-driver" },
      });
      expect(keypadBad.action).toBe("volume-up");
      expect(keypadBad.dial.pressAction).toBe("mute-driver");

      const dialBad = parseAudioControlsSettings({
        category: "voice-chat",
        action: "mute-driver",
        dial: { category: "voice-chat", pressAction: "not-a-press" },
      });
      expect(dialBad.action).toBe("mute-driver");
      expect(dialBad.dial.pressAction).toBe("none");
    });
  });

  describe("Skip Spotter Call (#1015)", () => {
    it("parses skip-call on the dial press axis", () => {
      expect(DIAL_PRESS_ACTIONS).toContain("skip-call");
      const s = parseAudioControlsSettings({ dial: { category: "spotter", pressAction: "skip-call" } });
      expect(s.dial).toEqual({ category: "spotter", pressAction: "skip-call" });
    });
  });

  describe("isInternalAudioCategory", () => {
    it("is true only for the plugin-audio categories, on either surface", () => {
      expect(isInternalAudioCategory("race-engineer")).toBe(true);
      expect(isInternalAudioCategory("radar")).toBe(true);
      expect(isInternalAudioCategory("voice-chat")).toBe(false);
      expect(isInternalAudioCategory("master")).toBe(false);
      expect(isInternalAudioCategory("spotter")).toBe(false);
      expect(isInternalAudioCategory("push-to-talk")).toBe(false);
    });
  });
});
