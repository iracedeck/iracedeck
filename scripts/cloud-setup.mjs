/**
 * `node scripts/cloud-setup.mjs --cloud`: prepares a cloud container for work
 * on this repository (#2004). The setup script of the cloud environment runs it
 * before a session starts; the steps are in `lib/cloud-setup.mjs`. Without the
 * flag it changes nothing: it writes to the home directory, and a developer's
 * machine runs the repository's own hooks already.
 *
 * It always exits 0, because a setup script that fails stops the session from
 * starting at all. Each step stands alone and says what went wrong, and the
 * `cloud-thread` skill has a thread check its tools. The guards are written but
 * not called in a project thread (see `lib/cloud-setup.mjs`).
 */
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { gitObeysNoRenames } from "./claude-hooks/merge-gate-reads.mjs";
import { installCodeRabbit, installGit, installHooks, installToolchain } from "./lib/cloud-setup.mjs";

const root = path.resolve(import.meta.dirname, "..");
const home = os.homedir();
const toolsDir = path.join(home, ".local", "share", "iracedeck-cloud");
const binDir = path.join(home, ".local", "bin");

/** Runs a command and returns its output; throws with its error output when it fails. */
function run(cmd, args, { env, cwd } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: "utf8", timeout: 180_000 });
  if (r.error || r.status !== 0)
    throw new Error(`${path.basename(cmd)} failed: ${r.error?.message ?? (r.stderr || r.stdout).trim().slice(-500)}`);
  return r.stdout;
}

function step(name, act) {
  try {
    console.log(`[cloud-setup] ${name}: ${act()}`);
  } catch (error) {
    console.log(`[cloud-setup] ${name}: FAILED, ${error.message}`);
  }
}

if (!process.argv.includes("--cloud")) {
  console.log("[cloud-setup] For a cloud container only: run it there with --cloud. Nothing was changed.");
} else {
  // The guards first: they are what must not be missing if a later step runs out of time.
  step("command guards", () => installHooks({ root, home }));
  step("Node and pnpm", () => {
    const { node, pnpm } = installToolchain({ root, toolsDir, binDir, arch: os.arch(), run });
    return `Node ${node}, pnpm ${pnpm}`;
  });
  step("git", () => installGit({ toolsDir, binDir, run, obeys: gitObeysNoRenames }));
  step("dependencies", () => {
    run(path.join(binDir, "pnpm"), ["install", "--frozen-lockfile"], {
      cwd: root,
      env: { PATH: `${binDir}${path.delimiter}${process.env.PATH}` },
    });
    return "installed";
  });
  step("CodeRabbit CLI", () => installCodeRabbit({ toolsDir, binDir, run }));
}
