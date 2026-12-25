import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { resolveOutputPath } from "./output-path.js";

const typedIn = resolve("/repo");
const packageDir = resolve("/repo/packages/iracing-sdk");

describe("resolveOutputPath", () => {
  it("resolves a relative path against the folder the command was typed in", () => {
    expect(resolveOutputPath("local", typedIn, packageDir)).toBe(resolve("/repo/local"));
  });

  it("falls back to the working directory when pnpm did not start the CLI", () => {
    expect(resolveOutputPath("local", "", packageDir)).toBe(resolve(packageDir, "local"));
  });

  it("keeps an absolute path as it is", () => {
    const absolute = resolve("/captures/fuel");

    expect(resolveOutputPath(absolute, typedIn, packageDir)).toBe(absolute);
  });
});
