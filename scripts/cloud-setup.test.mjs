import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  installCodeRabbit,
  installGit,
  installHooks,
  installToolchain,
  link,
  listedSha256,
  pinnedVersions,
  withProjectHooks,
} from "./lib/cloud-setup.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const PROJECT = JSON.parse(readFileSync(path.join(REPO, ".claude", "settings.json"), "utf8"));
const commands = (settings) =>
  Object.values(settings.hooks).flatMap((es) => es.flatMap((e) => e.hooks.map((h) => h.command)));

let dir;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "ird-cloud-setup-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("withProjectHooks", () => {
  it("carries every hook the repository wires, bound to the checkout", () => {
    const out = withProjectHooks({}, PROJECT, "/home/user/iracedeck");
    expect(Object.keys(out.hooks)).toEqual(Object.keys(PROJECT.hooks));
    expect(commands(out)).toHaveLength(commands(PROJECT).length);
    expect(out.hooks.PreToolUse[0]).toMatchObject({
      matcher: "Bash|PowerShell",
      hooks: [{ type: "command", timeout: 60 }],
    });
    expect(out.hooks.PreToolUse[0].hooks[0].command).toBe(
      `export CLAUDE_PROJECT_DIR='/home/user/iracedeck'; ${PROJECT.hooks.PreToolUse[0].hooks[0].command}`,
    );
  });

  it("keeps the user's own settings and hooks, and changes nothing on a second run", () => {
    const own = { matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] };
    const user = { model: "x", hooks: { PreToolUse: [own], Stop: [own] } };
    const once = withProjectHooks(user, PROJECT, "/r");
    expect(once).toMatchObject({ model: "x", hooks: { Stop: [own] } });
    expect(once.hooks.PreToolUse[0]).toEqual(own);
    expect(withProjectHooks(once, PROJECT, "/r")).toEqual(once);
  });

  it("keeps the user's hook that shares an entry with a guard", () => {
    const mine = { type: "command", command: "echo mine" };
    const guard = { type: "command", command: 'node "/old/scripts/claude-hooks/pre-bash.mjs"' };
    const out = withProjectHooks({ hooks: { Stop: [{ matcher: "Bash", hooks: [guard, mine] }] } }, PROJECT, "/r");
    expect(out.hooks.Stop).toEqual([{ matcher: "Bash", hooks: [mine] }]);
  });
});

describe("an installed hook", () => {
  it.skipIf(process.platform === "win32")("runs the checkout's script, whatever characters its path holds", () => {
    const root = path.join(dir, "it's $HOME `x`");
    mkdirSync(path.join(root, "scripts", "claude-hooks"), { recursive: true });
    writeFileSync(
      path.join(root, "scripts", "claude-hooks", "pre-bash.mjs"),
      "console.log(process.env.CLAUDE_PROJECT_DIR)",
    );
    const { command } = withProjectHooks({}, PROJECT, root).hooks.PreToolUse[0].hooks[0];
    expect(execFileSync("sh", ["-c", command], { encoding: "utf8" }).trim()).toBe(root);
  });
});

describe("installHooks", () => {
  it("writes the user settings, and leaves a file it cannot parse alone", () => {
    const file = installHooks({ root: REPO, home: dir });
    expect(commands(JSON.parse(readFileSync(file, "utf8")))).toHaveLength(commands(PROJECT).length);
    writeFileSync(file, "{ broken");
    expect(() => installHooks({ root: REPO, home: dir })).toThrow();
    expect(readFileSync(file, "utf8")).toBe("{ broken");
  });
});

describe("pinnedVersions", () => {
  it("reads the repository's own pins", () => {
    expect(pinnedVersions(REPO)).toEqual({
      node: readFileSync(path.join(REPO, ".nvmrc"), "utf8").trim(),
      pnpm: expect.stringMatching(/^\d+\.\d+\.\d+$/),
    });
  });

  it("drops a hash after the pnpm version, and refuses a range", () => {
    writeFileSync(path.join(dir, ".nvmrc"), "v24.1.0\n");
    writeFileSync(path.join(dir, "package.json"), JSON.stringify({ packageManager: "pnpm@12.6.0+sha512.abc" }));
    expect(pinnedVersions(dir)).toEqual({ node: "24.1.0", pnpm: "12.6.0" });
    writeFileSync(path.join(dir, ".nvmrc"), "24\n");
    expect(() => pinnedVersions(dir)).toThrow(/no exact/);
  });
});

// Creating a symlink takes a privilege on Windows, and the setup only ever runs on Linux.
describe.skipIf(process.platform === "win32")("installToolchain", () => {
  /** A runner that "downloads" `archive` and lists `sum` for it. */
  function fake(sum, cutShort = false) {
    const calls = [];
    const run = (cmd, args) => {
      calls.push([path.basename(cmd), ...args]);
      const out = args.indexOf("--output");
      if (out >= 0) writeFileSync(args[out + 1], "archive");
      if (cmd === "curl" && out < 0) return `${sum}  node-v${pinnedVersions(REPO).node}-linux-x64.tar.gz\n`;
      if (cmd === "tar") {
        mkdirSync(path.join(args.at(-1), `node-v${pinnedVersions(REPO).node}-linux-x64`, "bin"), { recursive: true });
        if (cutShort) throw new Error("tar timed out");
      }
      return "";
    };
    return { calls, run };
  }
  const opts = (run) => ({
    root: REPO,
    toolsDir: path.join(dir, "tools"),
    binDir: path.join(dir, "bin"),
    arch: "x64",
    run,
  });

  it("installs the pinned pnpm into the pinned Node and links both", () => {
    const { calls, run } = fake(createHash("sha256").update("archive").digest("hex"));
    const { node, pnpm } = installToolchain(opts(run));
    expect(calls.at(-1)).toEqual(["npm", "install", "--global", "--no-fund", "--no-audit", `pnpm@${pnpm}`]);
    expect(readlinkSync(path.join(dir, "bin", "node"))).toContain(`node-v${node}-linux-x64`);
    expect(existsSync(path.join(dir, "tools", `node-v${node}-linux-x64.tar.gz`))).toBe(false);
  });

  it("refuses an archive that does not match its checksum, before unpacking it", () => {
    const { calls, run } = fake("0".repeat(64));
    expect(() => installToolchain(opts(run))).toThrow(/does not match/);
    expect(calls.some(([cmd]) => cmd === "tar")).toBe(false);
    expect(existsSync(path.join(dir, "bin"))).toBe(false);
  });

  it("starts over after an unpacking that was cut short", () => {
    const sum = createHash("sha256").update("archive").digest("hex");
    expect(() => installToolchain(opts(fake(sum, true).run))).toThrow(/timed out/);
    const { calls, run } = fake(sum);
    installToolchain(opts(run));
    expect(calls.some(([cmd]) => cmd === "tar")).toBe(true);
  });

  it("refuses an archive nodejs.org lists no checksum for", () => {
    expect(() => listedSha256("abc  other.tar.gz\n", "node.tar.gz")).toThrow(/no checksum/);
  });
});

describe.skipIf(process.platform === "win32")("installGit", () => {
  const opts = (over) => ({
    toolsDir: path.join(dir, "tools"),
    binDir: path.join(dir, "bin"),
    run: () => "git version 9\n",
    ...over,
  });

  it("keeps a git the merge gate can trust", () => {
    installGit(opts({ obeys: () => true }));
    expect(existsSync(path.join(dir, "bin", "git"))).toBe(false);
  });

  it("links one from nixpkgs otherwise", () => {
    expect(installGit(opts({ obeys: () => false }))).toBe("git version 9");
    expect(readlinkSync(path.join(dir, "bin", "git"))).toBe(path.join(dir, "tools", "git", "bin", "git"));
  });
});

describe.skipIf(process.platform === "win32")("link", () => {
  it("replaces a link, and leaves the old one where the new one fails", () => {
    const at = path.join(dir, "git");
    link(dir, "git", "/old");
    link(dir, "git", "/new");
    expect(readlinkSync(at)).toBe("/new");
    mkdirSync(path.join(dir, "git.new"));
    expect(() => link(dir, "git", "/newer")).toThrow();
    expect(readlinkSync(at)).toBe("/new");
  });
});

describe("installCodeRabbit", () => {
  it("runs CodeRabbit's installer into the tools' folder, and reports the version", () => {
    const calls = [];
    const binDir = path.join(dir, "bin");
    const run = (cmd, args, opts) => (calls.push([path.basename(cmd), args, opts]), "1.2.3\n");
    expect(installCodeRabbit({ toolsDir: dir, binDir, run })).toBe("1.2.3");
    const installer = calls[0][1][calls[0][1].indexOf("--output") + 1];
    expect(calls[1]).toEqual(["sh", [installer], { env: { CODERABBIT_INSTALL_DIR: binDir } }]);
    expect(calls[2].slice(0, 2)).toEqual(["coderabbit", ["--version"]]);
  });

  it("runs no installer it could not download", () => {
    const run = (cmd) => {
      if (cmd !== "curl") throw new Error(`ran ${cmd}`);
      throw new Error("curl failed");
    };
    expect(() => installCodeRabbit({ toolsDir: dir, binDir: dir, run })).toThrow(/curl failed/);
  });
});
