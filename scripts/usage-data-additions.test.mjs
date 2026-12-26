// One yes covers later additions to usage data only because every addition is
// told (#1980): this fails when a report collects a field that neither 3.11.0
// had nor `USAGE_DATA_ADDITIONS` names, and when the Privacy page does not list
// exactly those additions.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { USAGE_DATA_ADDITIONS } from "../packages/usage-data/src/additions.ts";
import { UsageEnvelopeSchema } from "../packages/usage-report/src/envelope.ts";
import { CountSchema } from "../packages/usage-report/src/fields.ts";
import { SessionReportV1Schema } from "../packages/usage-report/src/session-report.ts";
import { schemaKeyPaths } from "../packages/usage-report/src/test-fixtures.ts";
import { PRIVACY_PAGE } from "./lib/pane-page-data.mjs";
import { additionProblems, additionsSectionBody, BASELINE_FIELDS } from "./lib/usage-data-additions.mjs";

const repoRoot = path.resolve(import.meta.dirname, "..");
const read = (file) => readFileSync(path.join(repoRoot, file), "utf-8");

const FIELDS = [...new Set(schemaKeyPaths(UsageEnvelopeSchema))];
const PAGE = read(PRIVACY_PAGE.sourcePath);
const { version: VERSION } = JSON.parse(read("package.json"));

describe("the real list, reports and Privacy page", () => {
  it("agree", () => {
    expect(
      additionProblems({ fields: FIELDS, additions: USAGE_DATA_ADDITIONS, privacyPage: PAGE, version: VERSION }),
    ).toEqual([]);
  });
});

describe("a planted addition", () => {
  // What 3.11.0 shipped and a session report with one field more, read from the
  // schema as the real one is. Not today's fields: the real additions would
  // each need an entry here too.
  const planted = [
    ...new Set([
      ...BASELINE_FIELDS,
      ...schemaKeyPaths(SessionReportV1Schema.extend({ refuelStops: CountSchema }), "sessionReports"),
    ]),
  ];
  const entry = {
    version: "3.12.0",
    text: "The session note says how many times you refuelled.",
    fields: ["sessionReports.refuelStops"],
  };
  const pageWith = (additions) =>
    `## Usage data\n\n### What has been added\n\n${additionsSectionBody(additions)}\n\n## Next\n\nText.\n`;
  const check = (overrides = {}) => {
    const additions = overrides.additions ?? [entry];

    return additionProblems({
      fields: planted,
      additions,
      privacyPage: pageWith(additions),
      version: "3.13.0-dev.0",
      ...overrides,
    });
  };

  it("passes when the list and the page both name it", () => {
    expect(check()).toEqual([]);
    expect(pageWith([entry])).toContain("- **3.12.0:** The session note says how many times you refuelled.\n");
  });

  it("passes for the next release while the repository still names the last stable one", () => {
    expect(check({ additions: [{ ...entry, version: "3.13.0" }], version: "3.12.0" })).toEqual([]);
  });

  it("fails unlisted, naming the field", () => {
    expect(check({ additions: [] })).toEqual([
      "sessionReports.refuelStops is collected, but no entry of USAGE_DATA_ADDITIONS names it",
    ]);
  });

  it("fails when the page does not list it", () => {
    expect(check({ privacyPage: pageWith([]) })).toEqual([expect.stringContaining("section must read")]);
  });

  it("fails when the page lists one the code does not", () => {
    expect(check({ fields: BASELINE_FIELDS, additions: [], privacyPage: pageWith([entry]) })).toEqual([
      expect.stringContaining("section must read"),
    ]);
  });

  it.each([
    ["no such section", "## Usage data\n\nText.\n"],
    ["two of them", `${pageWith([entry])}${pageWith([entry])}`],
  ])("fails on a page with %s", (_name, privacyPage) => {
    expect(check({ privacyPage })).toEqual([expect.stringContaining("needs exactly one")]);
  });

  it("fails when a field 3.11.0 shipped is gone", () => {
    expect(check({ fields: planted.filter((field) => field !== "sessionReports.kind") })).toEqual([
      "sessionReports.kind shipped in 3.11.0, but no report has it",
    ]);
  });

  it.each([
    ["a pre-release version", { version: "3.12.0-rc.1" }, "is a release"],
    ["the first release", { version: "3.11.0" }, "newer than 3.11.0"],
    ["a version not built yet", { version: "3.14.0" }, "newer than this build's"],
    ["Markdown in the text", { text: "The **session** note." }, "no Markdown"],
    ["a text that is no sentence", { text: "refuel stops" }, "one plain sentence"],
    ["a field no report has", { fields: [...entry.fields, "sessionReports.gone"] }, "no report has the field"],
  ])("fails on %s", (_name, change, message) => {
    expect(check({ additions: [{ ...entry, ...change }] })).toEqual([expect.stringContaining(message)]);
  });

  it("fails on an entry that names no field", () => {
    expect(check({ additions: [entry, { ...entry, fields: [] }] })).toEqual([
      expect.stringContaining("names no field"),
    ]);
  });

  it("fails when the list is not newest first", () => {
    expect(check({ additions: [entry, { ...entry, version: "3.13.0" }] })).toEqual([
      expect.stringContaining("newest first"),
    ]);
  });
});
