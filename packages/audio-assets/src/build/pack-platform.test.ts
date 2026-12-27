import { describe, expect, it } from "vitest";

import { PACK_PLATFORM, packPlatformProblem } from "./pack-platform.mjs";

describe("packPlatformProblem (#2088)", () => {
  it("accepts the platform the release makes packs on", () => {
    expect(packPlatformProblem({ ...PACK_PLATFORM })).toBeNull();
  });

  it.each([
    { platform: "win32", arch: "x64" },
    { platform: "darwin", arch: "arm64" },
    { platform: "linux", arch: "arm64" },
  ])("refuses $platform $arch, naming it and where to run instead", (host) => {
    const problem = packPlatformProblem(host);

    expect(problem).toContain(`${host.platform} ${host.arch}`);
    expect(problem).toContain("WSL");
  });
});
