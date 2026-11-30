import { homedir } from "node:os";
import { isAbsolute } from "node:path";
import { describe, expect, it } from "vitest";

import { ecosystemFolderName, nonBlank, resolveLocalAppData } from "./local-app-data.js";

describe("ecosystemFolderName", () => {
  it("maps the plugin platform id to a human-readable per-ecosystem folder", () => {
    expect(ecosystemFolderName("stream-deck")).toBe("Stream Deck");
    expect(ecosystemFolderName("mirabox")).toBe("Mirabox");
    expect(ecosystemFolderName("ulanzi")).toBe("Ulanzi");
  });

  it("passes an unknown platform id through so two unknown ecosystems still get separate files", () => {
    expect(ecosystemFolderName("something-new")).toBe("something-new");
  });
});

describe("resolveLocalAppData", () => {
  it("is LOCALAPPDATA when it is set", () => {
    expect(resolveLocalAppData({ LOCALAPPDATA: "C:\\Users\\n\\AppData\\Local", USERPROFILE: "C:\\Users\\x" })).toBe(
      "C:\\Users\\n\\AppData\\Local",
    );
  });

  it("falls back to USERPROFILE\\AppData\\Local when LOCALAPPDATA is unset", () => {
    const p = resolveLocalAppData({ USERPROFILE: "C:\\Users\\n" });

    expect(p.replace(/\\/g, "/")).toBe("C:/Users/n/AppData/Local");
  });

  it("treats a set-but-blank LOCALAPPDATA like an unset one — never a relative path", () => {
    const p = resolveLocalAppData({ LOCALAPPDATA: "  ", USERPROFILE: "C:\\Users\\n" });

    expect(p.replace(/\\/g, "/")).toBe("C:/Users/n/AppData/Local");
  });

  it("treats a set-but-blank USERPROFILE like an unset one", () => {
    const p = resolveLocalAppData({ LOCALAPPDATA: "", USERPROFILE: "\t" });

    expect(isAbsolute(p)).toBe(true);
    expect(p.replace(/\\/g, "/")).toBe(`${homedir().replace(/\\/g, "/")}/AppData/Local`);
  });

  it("stays absolute with BOTH LOCALAPPDATA and USERPROFILE missing — the OS home directory is the last resort", () => {
    const p = resolveLocalAppData({});

    expect(isAbsolute(p)).toBe(true);
    expect(p.replace(/\\/g, "/")).toBe(`${homedir().replace(/\\/g, "/")}/AppData/Local`);
  });
});

describe("nonBlank", () => {
  it("is the value when it is set and not whitespace-only", () => {
    expect(nonBlank("C:\\x")).toBe("C:\\x");
    expect(nonBlank("  padded  ")).toBe("  padded  ");
  });

  it("is undefined for an unset, empty or whitespace-only value", () => {
    expect(nonBlank(undefined)).toBeUndefined();
    expect(nonBlank("")).toBeUndefined();
    expect(nonBlank(" \t\n")).toBeUndefined();
  });
});
