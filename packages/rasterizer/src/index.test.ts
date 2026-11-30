import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createSvgRasterizer, loadResvg, ResvgLoadError, type ResvgModule } from "./index.js";

const fontsDir = fileURLToPath(new URL("../fonts", import.meta.url));

// Matches the assembled-icon shape: bg + glow filter + artwork + Arial-bold text.
const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144">
  <defs><filter id="glow"><feGaussianBlur in="SourceGraphic" stdDeviation="6"/></filter></defs>
  <rect width="144" height="144" fill="#1a2733"/>
  <rect x="6" y="6" width="132" height="132" rx="12" fill="none" stroke="#00aaff" stroke-width="7" filter="url(#glow)"/>
  <text x="72" y="120" text-anchor="middle" fill="#ffffff" font-family="Arial, sans-serif" font-size="18" font-weight="bold">FUEL</text>
</svg>`;

const NO_TEXT_SVG = ICON_SVG.replace(/<text[\s\S]*?<\/text>/, "");

describe("createSvgRasterizer", () => {
  it("renders SVG to a PNG buffer at the requested width", async () => {
    const rasterize = createSvgRasterizer({ fontsDir });
    const png = await rasterize(ICON_SVG, 144);
    // PNG magic bytes
    expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    // IHDR width at byte offset 16 (big-endian u32)
    expect(png.readUInt32BE(16)).toBe(144);
    expect(png.readUInt32BE(20)).toBe(144);
  });

  it("scales output to a larger target width", async () => {
    const rasterize = createSvgRasterizer({ fontsDir });
    const png = await rasterize(ICON_SVG, 240);
    expect(png.readUInt32BE(16)).toBe(240);
    expect(png.readUInt32BE(20)).toBe(240);
  });

  it("renders Arial-family text via the bundled Arimo fallback (text changes the output)", async () => {
    const rasterize = createSvgRasterizer({ fontsDir });
    const withText = await rasterize(ICON_SVG, 144);
    const withoutText = await rasterize(NO_TEXT_SVG, 144);
    expect(withText.equals(withoutText)).toBe(false);
  });

  const KNOB_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 176 112" width="176" height="112"><rect width="176" height="112" fill="#123"/></svg>`;

  it("renders a non-square target at exactly its width and height when the drawing has that aspect (#1013)", async () => {
    const rasterize = createSvgRasterizer({ fontsDir });
    const png = await rasterize(KNOB_SVG, 176, 112);
    expect(png.readUInt32BE(16)).toBe(176);
    expect(png.readUInt32BE(20)).toBe(112);
  });

  it("fits a drawing of the wrong aspect inside the target box instead of overflowing it", async () => {
    const rasterize = createSvgRasterizer({ fontsDir });
    // A square icon into a 176×112 box: the height is the binding dimension.
    const png = await rasterize(ICON_SVG, 176, 112);
    expect(png.readUInt32BE(16)).toBe(112);
    expect(png.readUInt32BE(20)).toBe(112);
  });

  it("keeps the width-only call exactly as before", async () => {
    const rasterize = createSvgRasterizer({ fontsDir });
    const png = await rasterize(KNOB_SVG, 176);
    expect(png.readUInt32BE(16)).toBe(176);
    expect(png.readUInt32BE(20)).toBe(112);
  });

  it("throws when the fonts directory is missing", () => {
    const missingFontsDir = fileURLToPath(new URL("../fonts-does-not-exist", import.meta.url));
    expect(() => createSvgRasterizer({ fontsDir: missingFontsDir })).toThrow(/fonts directory not found/i);
  });
});

/** The message Windows gives a `.node` an application control policy refused (#1694's report). */
const BLOCKED =
  "An Application Control policy has blocked this file.\r\n\\\\?\\C:\\Users\\someone\\plugin\\bin\\node_modules\\@resvg\\resvg-js-win32-x64-msvc\\resvgjs.win32-x64-msvc.node";

/** A loader that throws what a blocked binding throws. */
const blocked = (): ResvgModule => {
  throw new Error(BLOCKED);
};

describe("loadResvg (#1694)", () => {
  it("reports native and hands back the module when the load returns", () => {
    const resvg = {} as ResvgModule;

    expect(loadResvg(() => resvg)).toEqual({ resvg, status: { kind: "native" } });
  });

  it("reports load-failed with the thrown message, and no module, when the load throws", () => {
    expect(loadResvg(blocked)).toEqual({ resvg: null, status: { kind: "load-failed", error: BLOCKED } });
  });

  it("keeps a thrown non-Error as its string", () => {
    expect(
      loadResvg(() => {
        throw "error: 4551";
      }).status,
    ).toEqual({ kind: "load-failed", error: "error: 4551" });
  });
});

describe("createSvgRasterizer over a failed load (#1694)", () => {
  it("throws ResvgLoadError carrying the load error's message", () => {
    const create = () => createSvgRasterizer({ fontsDir }, () => loadResvg(blocked));

    expect(create).toThrow(ResvgLoadError);
    expect(create).toThrow(BLOCKED);
  });

  it("reports the load failure before the fonts check, so the log names the real cause", () => {
    const missingFontsDir = fileURLToPath(new URL("../fonts-does-not-exist", import.meta.url));

    expect(() => createSvgRasterizer({ fontsDir: missingFontsDir }, () => loadResvg(blocked))).toThrow(ResvgLoadError);
  });

  it("renders through the module the load handed it", async () => {
    let rendered = 0;
    const fake = {
      renderAsync: async () => {
        rendered += 1;

        return { height: 10, asPng: () => Buffer.from("png") };
      },
    } as unknown as ResvgModule;

    const png = await createSvgRasterizer({ fontsDir }, () => loadResvg(() => fake))(ICON_SVG, 10);

    expect(png.toString()).toBe("png");
    expect(rendered).toBe(1);
  });
});

describe("the module's own resvg load (#1694)", () => {
  afterEach(() => {
    vi.doUnmock("node:module");
    vi.resetModules();
  });

  /** A fresh copy of this module whose `createRequire` counts every specifier it is asked for. */
  async function importCounted(): Promise<{ module: typeof import("./index.js"); required: string[] }> {
    const required: string[] = [];

    vi.resetModules();
    vi.doMock("node:module", async (importOriginal) => {
      const actual = await importOriginal<typeof import("node:module")>();

      return {
        ...actual,
        createRequire: (from: string | URL) => {
          const real = actual.createRequire(from);

          return Object.assign((id: string) => {
            required.push(id);

            return real(id);
          }, real);
        },
      };
    });

    return { module: await import("./index.js"), required };
  }

  it("loads nothing on import, then resvg once on first need, memoized", async () => {
    const { module, required } = await importCounted();

    expect(required).toEqual([]);

    expect(module.getResvgLoadStatus()).toEqual({ kind: "native" });
    expect(required).toEqual(["@resvg/resvg-js"]);

    // A second ask, and a rasterizer, reuse the first load.
    module.getResvgLoadStatus();
    module.createSvgRasterizer({ fontsDir });
    expect(required).toEqual(["@resvg/resvg-js"]);
  });

  it("loads on a first createSvgRasterizer too, and renders with it", async () => {
    const { module, required } = await importCounted();

    const png = await module.createSvgRasterizer({ fontsDir })(ICON_SVG, 144);

    expect(required).toEqual(["@resvg/resvg-js"]);
    expect(png.readUInt32BE(16)).toBe(144);
  });
});
