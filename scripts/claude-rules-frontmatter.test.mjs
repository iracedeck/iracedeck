import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// scripts/claude-rules-frontmatter.test.mjs lives in scripts/, so the repo root is one up.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const rulesDir = join(repoRoot, ".claude", "rules");

// What every session, and every agent a session starts, loads before it does anything (#2112).
// Three trims of what the files say (#1658, #1745, #1872) each filled up again, because a trim
// does not change when a file loads. So the core holds what every session needs and what stops
// harm nothing else stops; the rest is a path-scoped rule or a skill (`instruction-files.md`).
// When this fails, move something out. Never raise the limit to pass.
const ALWAYS_LOADED_LIMIT = 45_000;

const rules = readdirSync(rulesDir)
  .filter((name) => name.endsWith(".md"))
  .map((name) => ({ name, text: readFileSync(join(rulesDir, name), "utf-8").replace(/\r\n/g, "\n") }));

/**
 * The frontmatter as Claude Code's loader reads it: from a leading `---` line to
 * the next `---` ANYWHERE — including inside a markdown table row. Returns null
 * when the file has no frontmatter.
 */
function frontmatterOf(text) {
  if (!text.startsWith("---\n")) return null;
  const end = text.indexOf("---", 4);
  return { body: text.slice(4, end), closesCleanly: text[end - 1] === "\n" && text.slice(end, end + 4) === "---\n" };
}

describe(".claude/rules frontmatter", () => {
  it.each(rules.map((r) => [r.name, r.text]))("%s closes its frontmatter on its own line", (_name, text) => {
    // A lone leading `---` used to swallow everything up to the first table row,
    // so whole sections of seven rules never reached Claude.
    const fm = frontmatterOf(text);
    if (fm === null) return;
    expect(fm.closesCleanly).toBe(true);
    expect(fm.body.trim()).not.toBe("");
    expect(fm.body).not.toMatch(/^#/m);
  });

  it(`keeps the always-loaded instructions within ${ALWAYS_LOADED_LIMIT} chars`, () => {
    const always = rules.filter((r) => !frontmatterOf(r.text)?.body.includes("paths:"));
    const claudeMd = readFileSync(join(repoRoot, ".claude", "CLAUDE.md"), "utf-8").replace(/\r\n/g, "\n");
    const total = always.reduce((sum, r) => sum + r.text.length, claudeMd.length);
    const listing = always.map((r) => `${r.name} (${r.text.length})`).join(", ");
    // Logged so the margin can be checked before it runs out (#1465): the default
    // reporter hides it on a pass, `--reporter=verbose` shows it, and a failure names it.
    console.info(
      `always-loaded instructions: ${total} of ${ALWAYS_LOADED_LIMIT} chars, ${ALWAYS_LOADED_LIMIT - total} headroom`,
    );
    expect(
      total,
      `always loaded: ${total} chars, ${total - ALWAYS_LOADED_LIMIT} over; move what is not needed in every session into a path-scoped rule or a skill (instruction-files.md). CLAUDE.md (${claudeMd.length}), ${listing}`,
    ).toBeLessThanOrEqual(ALWAYS_LOADED_LIMIT);
  });
});
