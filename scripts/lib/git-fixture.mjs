/**
 * Git fixture repositories for tests, built with as few git processes as the
 * history allows (#1818).
 *
 * Why it exists: on Windows each git spawn costs 30–60 ms alone and several
 * times that while the full suite runs, and every `git commit` also starts a
 * detached `git maintenance run --auto` child. Tests that built their fixture
 * history from chains of `init`/`add`/`commit`/`checkout`/`tag` calls, rebuilt
 * for every test, spent most of their time budget on setup and timed out under
 * load. Here a whole history — commits, branches, tags — is one
 * `git fast-import` stream, and the config every fixture repository carries
 * turns automatic maintenance and gc off, so no commit or fetch in it starts a
 * background process.
 *
 * The rule a consumer follows:
 *
 * 1. Build the template once, in a `beforeAll`: `createGitFixture(dir)`, then
 *    `init` → `writeHistory` (→ `clone` for a remote).
 * 2. Copy it per test with `copyRepo`, which spawns nothing, rewriting any
 *    path the copy must not share with the template (a remote URL) through
 *    `setGitConfig`, which spawns nothing either.
 * 3. The spawns left in a test are then the code under test's own.
 *
 * Identity, dates and config are fixed, so the same history always has the
 * same shas. Every commit, from the stream or from the caller's own `git
 * commit` under `env`, carries the one date `FIXTURE_DATE`: equal dates never
 * skew, while increasing ones would, the moment a caller's commit followed a
 * streamed one. The flip side is that two commits with the same tree, parents
 * and message are the same commit.
 *
 * A template must not hold a linked worktree or an `objects/info/alternates`
 * file: both record absolute paths that a copy would share with its template.
 * `clone` uses `--local`, which hardlinks objects instead of writing alternates.
 */
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

/** The author, committer and tagger of every fixture commit. */
export const FIXTURE_IDENTITY = Object.freeze({ name: "Fixture", email: "fixture@example.invalid" });

/** The one date of every fixture commit, in git's internal format. */
export const FIXTURE_DATE = "1700000000 +0000";

/**
 * The config every fixture repository carries and the fixture environment's
 * global config holds: nothing that starts a background process on a commit,
 * fetch or push, nothing that signs, and no line-ending conversion.
 */
export const FIXTURE_CONFIG = Object.freeze({
  "user.name": FIXTURE_IDENTITY.name,
  "user.email": FIXTURE_IDENTITY.email,
  "maintenance.auto": "false",
  "maintenance.autoDetach": "false",
  "gc.auto": "0",
  "gc.autoDetach": "false",
  "receive.autoGc": "false",
  "fetch.writeCommitGraph": "false",
  "core.fsmonitor": "false",
  "core.autocrlf": "false",
  "commit.gpgsign": "false",
  "tag.gpgsign": "false",
  "init.defaultBranch": "master",
  "advice.detachedHead": "false",
});

/**
 * A fixture context rooted at `dir` (created when missing): the environment
 * every git spawn of the fixture uses, and the operations that build
 * repositories with it.
 *
 * `env` is `base` without any `GIT_*` variable (a hook running the suite must
 * not leak its repository in), plus a global config file written to
 * `<dir>/fixture.gitconfig` holding `FIXTURE_CONFIG` and `config`, no system
 * config, and the fixture identity and date. It is the object every spawn
 * here reads, so a key set on it later applies to them too. `config` is also
 * written into the config of every repository `init` and `clone` make, so a
 * repository keeps it when copied, and under an environment that is not this
 * one — the code under test's own.
 *
 * @param {string} dir
 * @param {{ config?: Record<string, string>, base?: NodeJS.ProcessEnv }} [options]
 */
export function createGitFixture(dir, { config = {}, base = process.env } = {}) {
  mkdirSync(dir, { recursive: true });
  const repoConfig = { ...FIXTURE_CONFIG, ...config };
  const configFile = path.join(dir, "fixture.gitconfig");
  writeFileSync(configFile, formatGitConfig(repoConfig));

  /** @type {NodeJS.ProcessEnv} */
  const env = {};
  for (const [key, value] of Object.entries(base)) if (!key.startsWith("GIT_")) env[key] = value;
  Object.assign(env, {
    GIT_CONFIG_GLOBAL: configFile,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: FIXTURE_IDENTITY.name,
    GIT_AUTHOR_EMAIL: FIXTURE_IDENTITY.email,
    GIT_AUTHOR_DATE: FIXTURE_DATE,
    GIT_COMMITTER_NAME: FIXTURE_IDENTITY.name,
    GIT_COMMITTER_EMAIL: FIXTURE_IDENTITY.email,
    GIT_COMMITTER_DATE: FIXTURE_DATE,
  });

  let scratch = 0;

  /** Runs git in `cwd` under `env`; returns its trimmed stdout, or throws with its stderr. */
  function git(cwd, ...args) {
    return run(cwd, args).toString("utf8").trim();
  }

  /** @param {string} cwd @param {string[]} args @param {Buffer} [input] */
  function run(cwd, args, input) {
    const result = spawnSync("git", args, { cwd, env, input, maxBuffer: 64 * 1024 * 1024 });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed in ${cwd} (exit ${result.status}):\n${result.stderr}`);
    }
    return result.stdout;
  }

  return {
    dir,
    env,
    configFile,
    git,

    /**
     * Creates a repository at `repoDir` on branch `branch` (one spawn) and
     * writes the fixture config into it. Returns `repoDir`.
     *
     * @param {string} repoDir
     * @param {{ bare?: boolean, branch?: string, config?: Record<string, string> }} [options]
     */
    init(repoDir, { bare = false, branch = "master", config: extra = {} } = {}) {
      mkdirSync(repoDir, { recursive: true });
      run(repoDir, ["init", "-q", ...(bare ? ["--bare"] : []), "-b", branch, repoDir]);
      setGitConfig(repoDir, { ...repoConfig, ...extra });
      return repoDir;
    },

    /**
     * Writes `history` into the repository at `repoDir` with one `git
     * fast-import` and returns each commit's sha by its name.
     *
     * Commits are written in order. Each lands on `commit.branch` (default
     * `history.branch`, default `master`); its parent is `commit.parent`, or
     * the previous commit on the same branch in this history, or none (a root
     * commit). `commit.parents` lists a merge's parents, first parent first;
     * the merge's tree starts from the first parent's. A parent is a commit
     * name from this history or a full sha already in the repository.
     * `commit.files` maps a path to its content, or to `null` to delete it;
     * `commit.replaceTree` empties the parent's tree first. `commit.name`
     * defaults to `commit.message` and `commit.message` to `commit.name`.
     *
     * `history.branches` and `history.tags` point a branch or a lightweight
     * tag at a commit (a name or a sha); `history.head` points `HEAD` at a
     * branch. Refs are force-updated: a fixture says exactly where each ref is.
     *
     * Options: `checkout` (default: whether the repository has a work tree)
     * resets the index and work tree to `HEAD` — one more spawn; without it
     * the index of a non-bare repository is left as it was, which is right
     * only when `HEAD` did not move. `loose` leaves the new objects loose
     * instead of in a pack — fast-import then starts one `git unpack-objects`
     * — so a test can delete one object.
     *
     * @param {string} repoDir
     * @param {History} history
     * @param {{ checkout?: boolean, loose?: boolean }} [options]
     * @returns {Record<string, string>}
     */
    writeHistory(repoDir, history, { checkout, loose = false } = {}) {
      const gitDir = gitDirOf(repoDir);
      const bare = gitDir === path.resolve(repoDir);
      const doCheckout = checkout ?? !bare;
      if (doCheckout && bare) throw new Error(`cannot check out into the bare repository ${repoDir}`);

      const { stream, names } = fastImportStream(history);
      const marksFile = path.join(dir, `marks-${process.pid}-${++scratch}.txt`);
      // fast-import unpacks an import of fewer objects than its unpackLimit (default 100) by
      // starting `git unpack-objects`: 0 keeps every import in its pack, the largest int unpacks all.
      const unpackLimit = loose ? 2 ** 31 - 1 : 0;
      try {
        run(
          repoDir,
          [
            "-c",
            `fastimport.unpackLimit=${unpackLimit}`,
            "fast-import",
            "--quiet",
            "--done",
            "--force",
            `--export-marks=${marksFile}`,
          ],
          stream,
        );
        const shas = readMarks(marksFile, names);

        if (history.head !== undefined) writeFileSync(path.join(gitDir, "HEAD"), `ref: refs/heads/${history.head}\n`);
        if (doCheckout) run(repoDir, ["read-tree", "--reset", "-u", "HEAD"]);
        return shas;
      } finally {
        rmSync(marksFile, { force: true });
      }
    },

    /**
     * Clones `src` to `dest` with `--local` (objects hardlinked, no pack
     * transport; a non-bare clone checks out its `HEAD`), and writes the
     * fixture config into the clone. Two git processes: the clone, and the
     * `upload-pack` it starts to list the refs. Returns `dest`.
     *
     * @param {string} src
     * @param {string} dest
     * @param {{ bare?: boolean, config?: Record<string, string> }} [options]
     */
    clone(src, dest, { bare = false, config: extra = {} } = {}) {
      mkdirSync(path.dirname(dest), { recursive: true });
      run(path.dirname(dest), ["clone", "-q", "--local", ...(bare ? ["--bare"] : []), "--", src, dest]);
      setGitConfig(dest, { ...repoConfig, ...extra });
      return dest;
    },
  };
}

/**
 * @typedef {object} Commit
 * @property {string} [name] The key of its sha in the result; defaults to `message`.
 * @property {string} [message] Defaults to `name`.
 * @property {string} [branch] Defaults to the history's `branch`.
 * @property {string} [parent] A commit name from this history or a full sha.
 * @property {string[]} [parents] A merge's parents, first parent first.
 * @property {boolean} [replaceTree] Start from an empty tree instead of the parent's.
 * @property {Record<string, string | Buffer | null>} [files] Path to content; `null` deletes.
 *
 * @typedef {object} History
 * @property {Commit[]} commits
 * @property {string} [branch] The branch of a commit that names none; default `master`.
 * @property {Record<string, string>} [branches] Branch name to commit name or sha.
 * @property {Record<string, string>} [tags] Lightweight tag name to commit name or sha.
 * @property {string} [head] The branch `HEAD` points at afterwards.
 */

const SHA = /^[0-9a-f]{40}$/;

/**
 * The `git fast-import` stream for `history`, and the commit names in mark
 * order (mark `:n` is `names[n - 1]`). Pure: exported so the stream's shape is
 * testable without git.
 *
 * @param {History} history
 * @returns {{ stream: Buffer, names: string[] }}
 */
export function fastImportStream(history) {
  const chunks = [];
  const text = (line) => chunks.push(Buffer.from(line, "utf8"));
  const data = (content) => {
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    text(`data ${bytes.length}\n`);
    chunks.push(bytes);
    text("\n");
  };
  const person = `${FIXTURE_IDENTITY.name} <${FIXTURE_IDENTITY.email}> ${FIXTURE_DATE}`;

  /** @type {Map<string, number>} */
  const marks = new Map();
  const names = [];
  const ref = (target) => {
    if (marks.has(target)) return `:${marks.get(target)}`;
    if (SHA.test(target)) return target;
    throw new Error(`"${target}" is neither a commit of this history nor a full sha`);
  };

  for (const commit of history.commits) {
    const name = commit.name ?? commit.message;
    const message = commit.message ?? commit.name;
    if (name === undefined) throw new Error("a fixture commit needs a name or a message");
    if (marks.has(name)) throw new Error(`two fixture commits are named "${name}"; give one a distinct name`);
    if (commit.parent !== undefined && commit.parents !== undefined) {
      throw new Error(`commit "${name}" gives both parent and parents`);
    }
    const parents = commit.parents ?? (commit.parent === undefined ? [] : [commit.parent]);
    const parentRefs = parents.map(ref);
    marks.set(name, names.push(name));

    text(`commit refs/heads/${commit.branch ?? history.branch ?? "master"}\n`);
    text(`mark :${marks.get(name)}\n`);
    text(`author ${person}\n`);
    text(`committer ${person}\n`);
    data(message.endsWith("\n") ? message : `${message}\n`);
    if (parentRefs.length > 0) text(`from ${parentRefs[0]}\n`);
    for (const merge of parentRefs.slice(1)) text(`merge ${merge}\n`);
    if (commit.replaceTree) text("deleteall\n");
    for (const [file, content] of Object.entries(commit.files ?? {})) {
      if (content === null) {
        text(`D ${quotePath(file)}\n`);
      } else {
        text(`M 100644 inline ${quotePath(file)}\n`);
        data(content);
      }
    }
    text("\n");
  }
  for (const [branch, target] of Object.entries(history.branches ?? {}))
    text(`reset refs/heads/${branch}\nfrom ${ref(target)}\n\n`);
  for (const [tag, target] of Object.entries(history.tags ?? {}))
    text(`reset refs/tags/${tag}\nfrom ${ref(target)}\n\n`);
  text("done\n");

  return { stream: Buffer.concat(chunks), names };
}

/** A path as fast-import reads it: C-quoted when it starts with a quote or holds a line break. */
function quotePath(file) {
  if (!file.startsWith('"') && !/[\n\r]/.test(file)) return file;
  return `"${file.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\n", "\\n").replaceAll("\r", "\\r")}"`;
}

/** The sha of each named commit, from fast-import's exported marks. */
function readMarks(file, names) {
  /** @type {Record<string, string>} */
  const shas = {};
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const match = /^:(\d+) ([0-9a-f]{40})$/.exec(line.trim());
    if (match) shas[names[Number(match[1]) - 1]] = match[2];
  }
  for (const name of names) if (shas[name] === undefined) throw new Error(`fast-import exported no mark for "${name}"`);
  return shas;
}

/**
 * The git directory of the repository at `repoDir`: its `.git` directory, or
 * `repoDir` itself when it is bare. A `.git` file (a linked worktree or a
 * submodule) is refused: its config lives elsewhere.
 */
export function gitDirOf(repoDir) {
  const root = path.resolve(repoDir);
  const dotGit = path.join(root, ".git");
  if (existsSync(dotGit)) {
    if (statSync(dotGit).isDirectory()) return dotGit;
    throw new Error(`${repoDir} is a linked worktree or submodule; a fixture repository has a .git directory`);
  }
  if (existsSync(path.join(root, "HEAD")) && existsSync(path.join(root, "config"))) return root;
  throw new Error(`${repoDir} is not a git repository`);
}

/**
 * Copies the repository at `src` (work tree and all) to `dest`, which must
 * not exist yet, and then sets `config` in the copy as `setGitConfig` does —
 * typically a remote URL that must name the copy's remote, not the
 * template's. Spawns nothing. Returns `dest`.
 *
 * @param {string} src
 * @param {string} dest
 * @param {Record<string, string | null>} [config]
 */
export function copyRepo(src, dest, config = {}) {
  if (existsSync(dest)) throw new Error(`${dest} already exists; copy a template into a fresh directory`);
  cpSync(src, dest, { recursive: true });
  if (Object.keys(config).length > 0) setGitConfig(dest, config);
  return dest;
}

/**
 * Sets each `key` (`section.name` or `section.subsection.name`, e.g.
 * `remote.origin.url`) to its value in the config file of the repository at
 * `repoDir`, through the file system: an existing value is replaced (every
 * other value of a multi-valued key dropped), a missing one added to its
 * section, and `null` removes the key. Section and key names compare without
 * case, a subsection with it, as git compares them. Spawns nothing.
 *
 * @param {string} repoDir
 * @param {Record<string, string | null>} entries
 */
export function setGitConfig(repoDir, entries) {
  const file = path.join(gitDirOf(repoDir), "config");
  const original = existsSync(file) ? readFileSync(file, "utf8") : "";
  writeFileSync(file, updateGitConfig(original, entries));
}

/** `text`, a git config file, with `entries` set as `setGitConfig` describes. Pure. */
export function updateGitConfig(text, entries) {
  const lines = text === "" ? [] : text.replace(/\r?\n$/, "").split(/\r?\n/);
  for (const [key, value] of Object.entries(entries)) {
    const { section, subsection, name } = parseKey(key);
    const inSection = (header) =>
      header !== undefined && header.section === section && header.subsection === subsection;
    let header;
    let firstHeader = -1;
    let written = false;
    const kept = [];
    for (const line of lines) {
      const parsed = parseHeader(line);
      if (parsed !== undefined) {
        header = parsed;
        if (inSection(header) && firstHeader === -1) firstHeader = kept.length;
        kept.push(line);
        continue;
      }
      const match = /^\s*([A-Za-z][A-Za-z0-9-]*)\s*(?:=|$)/.exec(line);
      if (inSection(header) && match && match[1].toLowerCase() === name) {
        if (value !== null && !written) {
          kept.push(`\t${name} = ${quoteValue(value)}`);
          written = true;
        }
        continue;
      }
      kept.push(line);
    }
    if (value !== null && !written) {
      if (firstHeader === -1) kept.push(formatHeader(section, subsection), `\t${name} = ${quoteValue(value)}`);
      else kept.splice(firstHeader + 1, 0, `\t${name} = ${quoteValue(value)}`);
    }
    lines.splice(0, lines.length, ...kept);
  }
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/** A git config file holding `entries`, grouped by section. Pure. */
export function formatGitConfig(entries) {
  return updateGitConfig("", entries);
}

function parseKey(key) {
  const first = key.indexOf(".");
  const last = key.lastIndexOf(".");
  if (first <= 0 || last === key.length - 1) throw new Error(`"${key}" is not a config key of the form section.name`);
  return {
    section: key.slice(0, first).toLowerCase(),
    subsection: first === last ? undefined : key.slice(first + 1, last),
    name: key.slice(last + 1).toLowerCase(),
  };
}

function parseHeader(line) {
  const match = /^\s*\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line);
  if (!match) return undefined;
  const [, rawSection, rawSubsection] = match;
  if (rawSubsection !== undefined) {
    return { section: rawSection.toLowerCase(), subsection: rawSubsection.replace(/\\(.)/g, "$1") };
  }
  // The deprecated `[section.subsection]` form: the subsection is lowercased.
  const dot = rawSection.indexOf(".");
  if (dot === -1) return { section: rawSection.toLowerCase(), subsection: undefined };
  return { section: rawSection.slice(0, dot).toLowerCase(), subsection: rawSection.slice(dot + 1).toLowerCase() };
}

function formatHeader(section, subsection) {
  if (subsection === undefined) return `[${section}]`;
  return `[${section} "${subsection.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"]`;
}

function quoteValue(value) {
  const escaped = String(value)
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t");
  return `"${escaped}"`;
}
