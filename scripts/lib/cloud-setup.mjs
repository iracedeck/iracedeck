/**
 * What `scripts/cloud-setup.mjs` does to a cloud container (#2004): the pinned
 * Node and pnpm, a git the merge gate can trust, the dependencies, the
 * CodeRabbit CLI, and the command guards. Every function takes its runner and paths, so the tests need
 * no network and touch no home directory.
 *
 * The guards need installing because a project's cloud thread does not run a
 * repository's own hooks: it reads `CLAUDE.md`, the rules, the skills and the
 * agents, and leaves `.claude/settings.json` alone. The same hooks written into
 * the user's settings are the container's, not the repository's. As of
 * 2026-12-25 a project thread does not call those either, so nothing may rely
 * on them there; the step stays for when Claude Code calls them.
 */
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/** What marks a hook command as one of the repository's guards. */
const GUARD_SCRIPTS = "/scripts/claude-hooks/";

/** Quotes a value for the POSIX shell a hook command runs in. */
const shellQuote = (value) => `'${value.replaceAll("'", String.raw`'\''`)}'`;

/**
 * User settings carrying the repository's hooks: `user` with every key it has,
 * its own hooks included, and the hooks of `project` (`.claude/settings.json`)
 * with `$CLAUDE_PROJECT_DIR` set to the checkout, which a thread need not do.
 * Each command is left as written, so no character of the path is read as
 * shell. The hooks an earlier run installed are replaced, one by one, so
 * running it again changes nothing.
 */
export function withProjectHooks(user, project, root) {
  const hooks = {};
  for (const [event, entries] of Object.entries(user.hooks ?? {})) {
    const kept = entries.flatMap((e) => {
      const own = (e.hooks ?? []).filter((h) => !h.command?.includes(GUARD_SCRIPTS));
      return own.length === (e.hooks ?? []).length ? [e] : own.length ? [{ ...e, hooks: own }] : [];
    });
    if (kept.length) hooks[event] = kept;
  }
  const bind = (hook) => ({
    ...hook,
    command: `export CLAUDE_PROJECT_DIR=${shellQuote(root)}; ${hook.command}`,
  });
  for (const [event, entries] of Object.entries(project.hooks ?? {}))
    hooks[event] = [...(hooks[event] ?? []), ...entries.map((e) => ({ ...e, hooks: e.hooks.map(bind) }))];
  return { ...user, hooks };
}

/** Writes {@link withProjectHooks} to `<home>/.claude/settings.json`; throws rather than overwrite one it cannot parse. */
export function installHooks({ root, home }) {
  const file = path.join(home, ".claude", "settings.json");
  const user = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const project = JSON.parse(readFileSync(path.join(root, ".claude", "settings.json"), "utf8"));
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(withProjectHooks(user, project, root), null, 2)}\n`);
  return file;
}

/** The versions the repository pins: Node's in `.nvmrc`, pnpm's in `packageManager` (without a hash after `+`). */
export function pinnedVersions(root) {
  const node = readFileSync(path.join(root, ".nvmrc"), "utf8").trim().replace(/^v/, "");
  const { packageManager } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const pnpm = /^pnpm@(\d+\.\d+\.\d+)/.exec(packageManager ?? "")?.[1];
  if (!/^\d+\.\d+\.\d+$/.test(node) || !pnpm) throw new Error("the repository pins no exact Node or pnpm version");
  return { node, pnpm };
}

/** The sha256 `SHASUMS256.txt` lists for `file`, or a throw when it lists none. */
export function listedSha256(sums, file) {
  const line = sums.split("\n").find((l) => l.trim().split(/\s+/)[1] === file);
  if (!line) throw new Error(`nodejs.org lists no checksum for ${file}`);
  return line.trim().split(/\s+/)[0];
}

/** Points `<binDir>/<name>` at `target`, replacing what was there in one step: a link that fails leaves it as it was. */
export function link(binDir, name, target) {
  mkdirSync(binDir, { recursive: true });
  const at = path.join(binDir, name);
  const made = `${at}.new`;
  rmSync(made, { force: true });
  symlinkSync(target, made);
  renameSync(made, at);
}

/**
 * Installs the pinned Node from nodejs.org, checked against its published
 * checksum, and the pinned pnpm into it, and links both into `binDir`, which
 * is ahead of the container's own on `PATH`. The container's Node 22 with a
 * pnpm that fetches its pinned self fails there with "Exec format error".
 */
export function installToolchain({ root, toolsDir, binDir, arch, run }) {
  const { node, pnpm } = pinnedVersions(root);
  const name = `node-v${node}-linux-${arch}`;
  const home = path.join(toolsDir, name);
  if (!existsSync(path.join(home, "bin", "node"))) {
    mkdirSync(toolsDir, { recursive: true });
    const archive = path.join(toolsDir, `${name}.tar.gz`);
    const from = `https://nodejs.org/dist/v${node}`;
    const curl = ["--fail", "--silent", "--show-error", "--location", "--retry", "3"];
    run("curl", [...curl, "--output", archive, `${from}/${name}.tar.gz`]);
    const wanted = listedSha256(run("curl", [...curl, `${from}/SHASUMS256.txt`]), `${name}.tar.gz`);
    const got = createHash("sha256").update(readFileSync(archive)).digest("hex");
    if (got !== wanted) throw new Error(`${name}.tar.gz does not match its published checksum`);
    // Into a directory of its own, moved once whole, so a run cut short leaves nothing that looks installed.
    const unpacked = mkdtempSync(path.join(toolsDir, "unpack-"));
    run("tar", ["-xzf", archive, "-C", unpacked]);
    rmSync(home, { recursive: true, force: true });
    renameSync(path.join(unpacked, name), home);
    rmSync(unpacked, { recursive: true, force: true });
    rmSync(archive);
  }
  const bin = path.join(home, "bin");
  const env = { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  run(path.join(bin, "npm"), ["install", "--global", "--no-fund", "--no-audit", `pnpm@${pnpm}`], { env });
  for (const tool of ["node", "npm", "npx", "pnpm", "pnpx"]) link(binDir, tool, path.join(bin, tool));
  return { node, pnpm };
}

/**
 * A git whose `merge-tree` obeys `-X no-renames`, which the merge gate's
 * pure-rebase check needs (`gitObeysNoRenames` in `merge-gate-reads.mjs`):
 * the container's own when it does, else the newest from nixpkgs, linked into
 * `binDir`. `obeys` is that check.
 */
export function installGit({ toolsDir, binDir, run, obeys }) {
  if (obeys()) return "the container's own";
  mkdirSync(toolsDir, { recursive: true });
  const out = path.join(toolsDir, "git");
  const features = ["--extra-experimental-features", "nix-command flakes"];
  run("nix", [...features, "build", "--out-link", out, "nixpkgs#gitMinimal"]);
  link(binDir, "git", path.join(out, "bin", "git"));
  return run(path.join(out, "bin", "git"), ["--version"]).trim();
}

/**
 * The CodeRabbit CLI (`coderabbit`) in `binDir`, for the review round before a
 * PR. Its installer checks CodeRabbit's signature on what it downloads. The key
 * a review needs is the environment's and is no part of this.
 */
export function installCodeRabbit({ toolsDir, binDir, run }) {
  mkdirSync(toolsDir, { recursive: true });
  const installer = path.join(toolsDir, "coderabbit-install.sh");
  const from = "https://cli.coderabbit.ai/install.sh";
  run("curl", ["--fail", "--silent", "--show-error", "--location", "--retry", "3", "--output", installer, from]);
  run("sh", [installer], { env: { CODERABBIT_INSTALL_DIR: binDir } });
  return run(path.join(binDir, "coderabbit"), ["--version"]).trim();
}
