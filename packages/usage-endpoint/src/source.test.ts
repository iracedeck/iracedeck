/**
 * Source checks: the endpoint validates with `@iracedeck/usage-report`'s
 * schemas and defines none of its own (spec §2: the plugin and the endpoint
 * must not be able to disagree about what a valid report is).
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = import.meta.dirname;

/** Every non-test TypeScript source of the package, as [file, text]. */
function sources(): Array<[string, string]> {
  return readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.endsWith("test-fixtures.ts"))
    .map((file) => [file.replaceAll("\\", "/"), readFileSync(join(SRC, file), "utf8")]);
}

/** The ways a source could define a schema of its own. */
function schemaDefinitions(text: string): string[] {
  return [
    ...text.matchAll(/from\s+["']zod(?:\/[^"']*)?["']/g),
    ...text.matchAll(/require\(\s*["']zod/g),
    ...text.matchAll(/\bz\.(?:object|string|number|array|union|literal|enum|record|discriminatedUnion)\(/g),
  ].map((match) => match[0]);
}

describe("the endpoint's schemas", () => {
  it("finds the package's sources", () => {
    expect(sources().map(([file]) => file)).toEqual(expect.arrayContaining(["handler.ts", "rows.ts"]));
  });

  it("positive control: the detector finds a schema defined in place", () => {
    expect(schemaDefinitions('import { z } from "zod";\nconst S = z.object({});')).toEqual([
      'from "zod"',
      "z.object(",
    ]);
  });

  it("defines no schema and imports no zod", () => {
    const found = sources().flatMap(([file, text]) => schemaDefinitions(text).map((match) => `${file}: ${match}`));

    expect(found).toEqual([]);
  });

  it("validates both request bodies with usage-report's schemas", () => {
    const handler = readFileSync(join(SRC, "handler.ts"), "utf8");
    const imported = /import\s*\{([^}]*)\}\s*from\s*"@iracedeck\/usage-report"/.exec(handler)?.[1] ?? "";

    expect(imported).toMatch(/\bUsageEnvelopeSchema\b/);
    expect(imported).toMatch(/\bUsageEraseRequestSchema\b/);
    expect(imported).toMatch(/\bMAX_ENVELOPE_BYTES\b/);
    expect(handler).toMatch(/UsageEnvelopeSchema\.safeParse\(/);
    expect(handler).toMatch(/UsageEraseRequestSchema\.safeParse\(/);
  });
});
