import { describe, expect, it } from "vitest";

import { decodeSessionInfoBytes } from "./session-string.js";

describe("decodeSessionInfoBytes (#1916)", () => {
  it("reads valid UTF-8 as UTF-8", () => {
    expect(decodeSessionInfoBytes(Buffer.from('UserName: "Mikko Mäkelé €"', "utf8"))).toBe(
      'UserName: "Mikko Mäkelé €"',
    );
  });

  it("reads bytes that are not UTF-8 as Windows-1252", () => {
    const bytes = Buffer.from([0x4d, 0xe4, 0x6b, 0xe9, 0x20, 0x80, 0x8a, 0x9e, 0x9f]);

    expect(decodeSessionInfoBytes(bytes)).toBe("Mäké €ŠžŸ");
  });

  it("keeps the value of a byte Windows-1252 leaves undefined", () => {
    expect(decodeSessionInfoBytes(Buffer.from([0x81, 0xe9]))).toBe("\u0081é");
  });

  it("reads plain ASCII and an empty buffer unchanged", () => {
    expect(decodeSessionInfoBytes(Buffer.from("TrackName: spa\n"))).toBe("TrackName: spa\n");
    expect(decodeSessionInfoBytes(Buffer.alloc(0))).toBe("");
  });

  it("honours the offset of a view into a larger buffer", () => {
    const whole = Buffer.from([0x41, 0xe9, 0x42]);

    expect(decodeSessionInfoBytes(whole.subarray(1, 2))).toBe("é");
  });
});
