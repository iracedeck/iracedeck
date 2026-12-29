// The Template Variables page and every example that uses an `ird` name follow
// the field catalog of `@iracedeck/sim-contract` (#2147).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import * as contract from "../packages/sim-contract/src/index.ts";
import {
  TEMPLATE_VARIABLES_COMMAND,
  TEMPLATE_VARIABLES_PAGE,
  templateVariablesTables,
  withTemplateVariablesTables,
} from "./lib/template-variables-table.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const read = (file) => readFileSync(path.join(ROOT, file), "utf-8");

describe("the tables of ird names", () => {
  it("are up to date on the page", () => {
    const page = read(TEMPLATE_VARIABLES_PAGE);

    expect(
      withTemplateVariablesTables(page, templateVariablesTables(contract)),
      `Run ${TEMPLATE_VARIABLES_COMMAND}`,
    ).toBe(page);
  });

  it("have a row for every value, with both of its units", () => {
    const tables = templateVariablesTables(contract);

    for (const field of Object.keys(contract.STATE_FIELDS)) expect(tables).toContain(`| \`{{ird.${field}}}\` |`);
    expect(tables).toContain("| How fast your car goes | km/h or mph | m/s |");
    expect(tables).toContain("| How full the tank is | % | 0 to 1 |");
    expect(tables).toContain("| a word, such as `Laps` | `'laps'`, `'time'` |");
  });

  it("refuse a group without a heading, and a page without the markers", () => {
    const field = { kind: "count", description: "Something new" };

    expect(() => templateVariablesTables({ ...contract, STATE_FIELDS: { "news.thing": field } })).toThrow(/news/);
    expect(() => withTemplateVariablesTables("# A page", "")).toThrow(/markers/);
  });
});

describe("the examples", () => {
  const files = execFileSync(
    "git",
    ["ls-files", "packages/website/src/content", "packages/*.ejs", "changelog.d/*.md", "README.md"],
    { cwd: ROOT, encoding: "utf-8" },
  )
    .split("\n")
    .filter((file) => /\.(?:mdx?|ejs)$/.test(file));

  const known = new Set(Object.keys(contract.STATE_FIELDS).map((name) => name.toLowerCase()));
  /** The names in `text` that no value has. A template matches a name in any case, so this does too. */
  const unknownIn = (text) =>
    [...text.matchAll(/\bird((?:\.\w+)+)/gi)]
      .map(([name, rest]) => [name, rest.slice(1).toLowerCase()])
      .filter(([, name]) => !known.has(name))
      .map(([name]) => name);

  it("name only values that exist", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.flatMap((file) => unknownIn(read(file)).map((name) => `${file}: ${name}`))).toEqual([]);
  });

  it("are refused for a missing group, a typo in any case or a part too many", () => {
    expect(unknownIn("{{ird.speed}} {{IRD.Car.Spede}} {{ird.car.speed.kmh}}")).toEqual([
      "ird.speed",
      "IRD.Car.Spede",
      "ird.car.speed.kmh",
    ]);
    expect(unknownIn("{{IRD.Car.Speed}} and every `ird.` name")).toEqual([]);
  });
});
