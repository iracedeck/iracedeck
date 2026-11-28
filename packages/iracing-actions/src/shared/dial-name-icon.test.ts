import { describe, expect, it, vi } from "vitest";

import { renderDialNameIcon } from "./dial-name-icon.js";

vi.mock("@iracedeck/deck-core", () => ({
  escapeXml: (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
  svgToDataUri: (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`,
}));

const ARGS = { line1: "SETUP", line2: "FUEL", backgroundColor: "#1a2a3a" };

function decode(uri: string): string {
  return decodeURIComponent(uri.slice("data:image/svg+xml,".length));
}

describe("renderDialNameIcon (#1013, #1670)", () => {
  it("renders a data URI", () => {
    expect(renderDialNameIcon(ARGS)).toMatch(/^data:image\/svg\+xml,/);
  });

  it("draws the two lines on the action's background colour", () => {
    const svg = decode(renderDialNameIcon(ARGS));

    expect(svg).toContain(">SETUP<");
    expect(svg).toContain(">FUEL<");
    expect(svg).toContain('fill="#1a2a3a"');
  });

  it("escapes the strings so a caller cannot break the markup", () => {
    const svg = decode(renderDialNameIcon({ line1: "A<B", line2: "C&D", backgroundColor: '"x' }));

    expect(svg).toContain(">A&lt;B<");
    expect(svg).toContain(">C&amp;D<");
    expect(svg).toContain('fill="&quot;x"');
  });
});
