import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The on-demand half of the instruction budget (#1745). `claude-rules-frontmatter.test.mjs`
// bounds what loads in every session; this bounds what a task loads on top of it when it
// touches a package: every path-scoped rule whose `paths` match one of the package's files,
// plus the package's own CLAUDE.md files. Nothing bounded it before, and the Race Engineer
// path had reached about 630k characters, most of it one append-only rule of worked examples.

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const rulesDir = join(repoRoot, ".claude", "rules");
const examplesIndex = join(rulesDir, "race-engineer-callout-examples.md");
const examplesDir = join(repoRoot, "docs", "race-engineer-callout-examples");

// What a Race Engineer task may load on demand, in characters. The floor is the same device
// as the always-loaded budget's (#1501): the test fails once headroom drops below it, not at
// the edge, so there is room to cut calmly. When it fails, trim what restates a spec or the
// code (`audio-scenarios/CLAUDE.md` first), or move detail into an entry file read on demand;
// never raise the budget or the floor to make it pass.
const RACE_ENGINEER_PACKAGE = "audio-scenarios";
const RACE_ENGINEER_BUDGET = 250_000;
const RACE_ENGINEER_FLOOR = 15_000;

// The ceiling `.claude/CLAUDE.md` states for a package CLAUDE.md: an overview, not a record of
// every decision. `scripts/CLAUDE.md` is held to it too: it loads whole for every task that
// touches a script, exactly as a package's does. No file is above it since #1872, which trimmed
// the five that were when it was set (#1745), so there is no list of exceptions: a file that
// crosses it is trimmed in the change that crosses it, by cutting what restates a spec, a rule
// or the code.
const CLAUDE_MD_CEILING = 40_000;
const SCRIPTS_CLAUDE_MD = "scripts/CLAUDE.md";

/**
 * The `paths` globs of a rule, or null when it has none (it loads in every session). Only the
 * block-list form the repo writes is read; any other spelling of `paths:` throws, because a
 * rule whose globs went unread would drop out of every load silently.
 */
function pathsOf(name, text) {
  if (!text.startsWith("---\n")) return null;
  const lines = text.slice(4, text.indexOf("---", 4)).split("\n");
  const at = lines.findIndex((l) => /^paths:/.test(l));
  if (at === -1) return null;
  if (lines[at].trim() !== "paths:")
    throw new Error(`${name}: write \`paths:\` as a block list, one "- glob" per line`);
  const globs = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() === "" || /^\s*#/.test(line)) continue;
    const item = /^\s*-\s+(?:"([^"]+)"|'([^']+)'|([^\s#"'][^#]*?))\s*(?:#.*)?$/.exec(line);
    if (item) globs.push(item[1] ?? item[2] ?? item[3]);
    else if (/^\S/.test(line))
      break; // the next key
    else throw new Error(`${name}: cannot read the \`paths:\` line ${JSON.stringify(line)}`);
  }
  if (globs.length === 0) throw new Error(`${name}: \`paths:\` lists no glob`);
  return globs;
}

const rules = readdirSync(rulesDir)
  .filter((name) => name.endsWith(".md"))
  .map((name) => {
    const text = readFileSync(join(rulesDir, name), "utf-8").replace(/\r\n/g, "\n");
    return { name, size: text.length, paths: pathsOf(name, text) };
  });
const scopedRules = rules.filter((r) => r.paths !== null);

// The packages' files as git sees them, read once (walking the tree took seconds under a
// full-suite load, #1818): tracked ones, and untracked ones git does not ignore, so a new
// CLAUDE.md counts before it is committed. A tracked file deleted in the tree is skipped.
const packageFiles = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate", "packages"],
  { cwd: repoRoot, encoding: "utf8" },
)
  .split("\0")
  .filter((f) => f !== "" && existsSync(join(repoRoot, f)));

/** The literal head of a glob, up to its first special character: a cheap filter before the real match. */
const literalHead = (glob) => {
  const at = glob.search(/[*?[\]{}()!+@|]/);
  return at === -1 ? glob : glob.slice(0, at);
};

const textOf = (rel) => readFileSync(join(repoRoot, rel), "utf-8").replace(/\r\n/g, "\n");

/**
 * The files `rel` pulls in through `@path` imports, which Claude Code expands wherever the
 * importing file loads (outside code spans and fences, relative to the importing file),
 * transitively. A path is tried from the repo root too, so a doubtful one is counted, not missed.
 */
function importsOf(rel, seen = new Set([rel])) {
  const prose = textOf(rel)
    .replace(/^(```|~~~)[\s\S]*?^\1/gm, "")
    .replace(/`[^`\n]*`/g, "");
  const found = [];
  for (const [, target] of prose.matchAll(/(?:^|[\s(])@([^\s`)\]]+)/g)) {
    const clean = target.replace(/[.,;:]+$/, "");
    const candidates = [posix.join(posix.dirname(rel), clean), posix.normalize(clean)];
    // Any file can be imported (`@package.json` too); only a Markdown one is read for imports of its own.
    const hit = candidates.find(
      (c) => !c.startsWith("..") && statSync(join(repoRoot, c), { throwIfNoEntry: false })?.isFile(),
    );
    if (hit && !seen.has(hit)) {
      seen.add(hit);
      found.push(hit, ...(hit.endsWith(".md") ? importsOf(hit, seen) : []));
    }
  }
  return found;
}

/**
 * Whether `glob` matches any of `files`. A wildcard glob with no slash (`tsconfig*.json`) may
 * match at any depth, as Claude Code documents for `*.md`, so it is tried as `**\/<glob>` too:
 * a budget over-counts rather than misses a rule.
 */
function matchesAny(files, glob) {
  const globs = !glob.includes("/") && literalHead(glob) !== glob ? [glob, `**/${glob}`] : [glob];
  return globs.some((g) => {
    const head = literalHead(g);
    return files.some((f) => f.startsWith(head) && posix.matchesGlob(f, g));
  });
}

/** What a task touching every file of `packages/<pkg>` loads on demand. */
function onDemandLoad(pkg) {
  const files = packageFiles.filter((f) => f.startsWith(`packages/${pkg}/`));
  const matched = scopedRules.filter((r) => r.paths.some((g) => matchesAny(files, g)));
  const loaded = [
    ...matched.map((r) => `.claude/rules/${r.name}`),
    ...files.filter((f) => posix.basename(f) === "CLAUDE.md"),
  ];
  const all = [...new Set(loaded.flatMap((rel) => [rel, ...importsOf(rel)]))];
  const parts = all.map((rel) => ({ name: rel.replace(/^\.claude\/rules\//, ""), size: textOf(rel).length }));
  return { total: parts.reduce((sum, p) => sum + p.size, 0), parts };
}

const packages = [...new Set(packageFiles.map((f) => f.split("/")[1]))];

describe("on-demand instruction load", () => {
  it("can see its inputs", () => {
    // Positive control: the matcher and the walk must find the Race Engineer rules, or every
    // bound below would pass on an empty sum.
    const names = onDemandLoad(RACE_ENGINEER_PACKAGE).parts.map((p) => p.name);
    expect(names).toContain("race-engineer-callouts.md");
    expect(names).toContain("race-engineer-callout-examples.md");
    expect(names).toContain(`packages/${RACE_ENGINEER_PACKAGE}/CLAUDE.md`);
  });

  it(`keeps a Race Engineer task's on-demand load at least ${RACE_ENGINEER_FLOOR} under its ${RACE_ENGINEER_BUDGET}-char budget`, () => {
    const report = packages
      .map((pkg) => ({ pkg, ...onDemandLoad(pkg) }))
      .sort((a, b) => b.total - a.total)
      .map((r) => `${r.pkg} ${r.total}`)
      .join(", ");
    // Logged so the cost stays visible (`--reporter=verbose` shows it on a pass).
    console.info(`on-demand instructions per package: ${report}`);

    const { total, parts } = onDemandLoad(RACE_ENGINEER_PACKAGE);
    const listing = parts
      .sort((a, b) => b.size - a.size)
      .map((p) => `${p.name} (${p.size})`)
      .join(", ");
    console.info(
      `Race Engineer on-demand instructions: ${total} of ${RACE_ENGINEER_BUDGET} chars, ${RACE_ENGINEER_BUDGET - total} headroom`,
    );
    expect(
      total,
      `a Race Engineer task loads ${total} chars on demand, over the ${RACE_ENGINEER_BUDGET - RACE_ENGINEER_FLOOR} line (the ${RACE_ENGINEER_BUDGET} budget less its ${RACE_ENGINEER_FLOOR} floor); trim what restates a spec or the code (#1745): ${listing}`,
    ).toBeLessThanOrEqual(RACE_ENGINEER_BUDGET - RACE_ENGINEER_FLOOR);
  });

  it(`holds every package CLAUDE.md, and the scripts one, to the ${CLAUDE_MD_CEILING}-char ceiling`, () => {
    // Every CLAUDE.md under a package, a nested one too (it loads for its subtree).
    const files = [...packageFiles.filter((f) => posix.basename(f) === "CLAUDE.md"), SCRIPTS_CLAUDE_MD];
    // Positive control: with no exceptions listed, an empty walk would pass.
    expect(files).toContain(`packages/${RACE_ENGINEER_PACKAGE}/CLAUDE.md`);
    const over = files
      .map((name) => ({ name, size: textOf(name).length }))
      .filter((f) => f.size > CLAUDE_MD_CEILING)
      .map((f) => `${f.name} (${f.size})`);
    expect(over, `over the ${CLAUDE_MD_CEILING}-char ceiling: trim what restates a spec, a rule or the code`).toEqual(
      [],
    );
  });

  it("finds nothing in .claude/rules but top-level rule files", () => {
    // Claude Code loads `.claude/rules/` recursively and follows links, while both budget tests
    // read its top-level regular files only, so a subfolder or a link would load unmeasured.
    // Entry files read on demand belong outside it, as `docs/race-engineer-callout-examples/` does.
    const strays = readdirSync(rulesDir, { recursive: true, withFileTypes: true })
      .filter((e) => !(e.isFile() && e.name.endsWith(".md") && e.parentPath === rulesDir))
      .map((e) => join(e.parentPath, e.name));
    expect(strays).toEqual([]);
  });
});

describe("race-engineer-callout-examples index", () => {
  const index = readFileSync(examplesIndex, "utf-8").replace(/\r\n/g, "\n");
  const listed = [...index.matchAll(/^- `(\d+-[a-z0-9-]+\.md)`/gm)].map((m) => m[1]);
  const onDisk = readdirSync(examplesDir).filter((name) => name.endsWith(".md"));

  it("lists each entry file once", () => {
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.filter((name, i) => listed.indexOf(name) !== i)).toEqual([]);
  });

  it("names exactly the entry files in docs/race-engineer-callout-examples/", () => {
    // Every new callout adds an entry file and its index line in the same change; an entry
    // the index does not name is one no reader will ever open.
    expect(
      onDisk.filter((name) => !listed.includes(name)),
      "entry files the index does not list",
    ).toEqual([]);
    expect(
      listed.filter((name) => !onDisk.includes(name)),
      "index lines naming no entry file",
    ).toEqual([]);
  });

  it("only holds entry files named <issue>-<slug>.md", () => {
    expect(readdirSync(examplesDir).filter((name) => !/^\d+-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(name))).toEqual([]);
  });
});
