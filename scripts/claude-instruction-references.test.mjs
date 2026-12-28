import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

// The core only points: a step names a skill, a skill names the file beside it, a rule names
// another rule (#2112). A pointer to a file that moved sends a session nowhere, in silence, so
// every Markdown page, repository script and skill an instruction file names has to exist.

const repoRoot = join(import.meta.dirname, "..");

const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate"], {
  cwd: repoRoot,
  encoding: "utf8",
  maxBuffer: 64 * 1024 * 1024,
})
  .split("\0")
  .filter((f) => f !== "" && existsSync(join(repoRoot, f)));
const known = new Set(files);
const skills = new Set(files.flatMap((f) => /^\.claude\/skills\/([^/]+)\/SKILL\.md$/.exec(f)?.[1] ?? []));

const isInstruction = (f) =>
  /^\.claude\/.+\.md$/.test(f) ||
  /^packages\/[^/]+\/CLAUDE\.md$/.test(f) ||
  f === "scripts/CLAUDE.md" ||
  f === "REVIEW.md";
const instructionFiles = files.filter(isInstruction);

const markdownNames = new Set(files.filter((f) => f.endsWith(".md")).map((f) => posix.basename(f)));
// File names used as an example, or of a file that lives outside the repository.
const EXAMPLES = new Set([
  "1345-session-info-cpu.md",
  "404.md",
  "notes.md",
  "scripts/local/gen-ulanzi-manifest.mjs",
]);
// Skills Claude Code or a plugin brings.
const SKILLS_ELSEWHERE = new Set(["/code-review", "artifact-design"]);

// Where a path may start: the repository, or a root the prose leaves out (a package by its folder,
// a file of the website, a page of the site).
const ROOTS = ["", "packages", "packages/website", "packages/website/src/content/docs"];

/** Whether `target`, as written in `from`, names a file of this repository. */
function resolves(from, target) {
  if (target.includes("/")) return [...ROOTS, posix.dirname(from)].some((root) => known.has(posix.join(root, target)));
  // A bare name: the prose around it says where, so any file of that name will do.
  return markdownNames.has(target);
}

/** The dangling pointers in one instruction file's text. */
function danglingIn(from, text) {
  const prose = text.replace(/^(```|~~~)[\s\S]*?^\1/gm, "");
  const found = [];
  for (const [, raw] of prose.matchAll(/`([^`\n]+)`/g)) {
    const target = raw.replace(/^@/, "");
    // A glob, a placeholder, a command or a URL names no one file.
    if (/[*<>{}\s$:…]/.test(target)) continue;
    const isBareName = /^[^/.][^/]*\.md$/.test(target);
    const isPagePath = /^[^/].*\/[^/]+\.mdx?$/.test(target);
    const isScript = /^scripts\/[^ ]+\.mjs$/.test(target);
    if ((isPagePath || isBareName || isScript) && !EXAMPLES.has(target) && !resolves(from, target)) found.push(target);
  }
  for (const [, name] of prose.matchAll(/`([a-z/][a-z0-9-]*)`(?: |-)skill\b/g))
    if (!skills.has(name) && !SKILLS_ELSEWHERE.has(name)) found.push(`${name} skill`);
  return found;
}

describe("what the instruction files point at", () => {
  let dangling;
  beforeAll(() => {
    dangling = instructionFiles.flatMap((f) =>
      danglingIn(f, readFileSync(join(repoRoot, f), "utf8").replace(/\r\n/g, "\n")).map((t) => `${f}: ${t}`),
    );
  }, 60_000);

  it("can see its inputs", () => {
    expect(instructionFiles).toEqual(expect.arrayContaining([".claude/CLAUDE.md", "REVIEW.md"]));
    expect(skills.has("review-process")).toBe(true);
  });

  it("exists", () => {
    expect(dangling).toEqual([]);
  });

  it("would catch each kind of dangling pointer", () => {
    const from = ".claude/rules/x.md";
    expect(danglingIn(from, "see `code-review.md`, `@.claude/rules/gone.md` and `scripts/gone.mjs`")).toEqual([
      "code-review.md",
      ".claude/rules/gone.md",
      "scripts/gone.mjs",
    ]);
    expect(danglingIn(from, "the `gone` skill, the `review-process` skill")).toEqual(["gone skill"]);
    expect(danglingIn(from, "read `docs/gone.md` and `docs/PRODUCT.md`")).toEqual(["docs/gone.md"]);
    expect(danglingIn(from, "`gates.md`, `testing.md`, `specs/<n>.md`, `**/*.md`")).toEqual([]);
  });
});
