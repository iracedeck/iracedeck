import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import url from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGitFixture } from "./lib/git-fixture.mjs";
import { readWorkflow } from "./lib/workflow-step-runner.mjs";
import { decide, isSpecOnly } from "./spec-only-change.mjs";

const SPECS = "docs/superpowers/specs";

describe("isSpecOnly (#2089)", () => {
  it.each([
    [true, "one spec", [`${SPECS}/a.md`]],
    [true, "specs in a folder of their own", [`${SPECS}/a.md`, `${SPECS}/2026/b.md`]],
    [false, "a spec beside code", [`${SPECS}/a.md`, "scripts/a.mjs"]],
    [false, "a file under specs/ that is no Markdown", [`${SPECS}/a.json`]],
    [false, "a path that only ends like a spec's", [`packages/x/${SPECS}/a.md`]],
    [false, "nothing at all", []],
  ])("%s for %s", (expected, _, files) => {
    expect(isSpecOnly(files)).toBe(expected);
  });
});

describe("spec-only-change on a pull request's merge commit (#2089)", () => {
  let root;
  let repo;
  let fx;
  let shas;

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "ird-spec-only-"));
    fx = createGitFixture(root);
    repo = path.join(root, "repo");
    fx.init(repo);

    // Each entry is one pull request: a branch off `base`, merged into a master that has moved since.
    const pulls = {
      specs: { [`${SPECS}/new ä.md`]: "new\n", [`${SPECS}/old.md`]: "amended\n" },
      mixed: { [`${SPECS}/new.md`]: "new\n", "scripts/a.mjs": "code\n" },
      deleted: { [`${SPECS}/old.md`]: null },
      moved: { "scripts/a.mjs": null, [`${SPECS}/a.md`]: "a file long enough for git to call it renamed\n" },
      bytes: { [`${SPECS}/new.md`]: "a \x01 byte\n" },
      empty: {},
    };
    shas = fx.writeHistory(
      repo,
      {
        commits: [
          {
            name: "base",
            files: {
              [`${SPECS}/old.md`]: "old\n",
              "scripts/a.mjs": "a file long enough for git to call it renamed\n",
            },
          },
          { name: "master", files: { "scripts/landed-meanwhile.mjs": "b\n" } },
          ...Object.entries(pulls).flatMap(([name, files]) => [
            { name: `${name} head`, branch: name, parent: "base", files },
            { name, branch: `${name}-merge`, parents: ["master", `${name} head`], files },
          ]),
        ],
      },
      { checkout: false },
    );
  }, 60_000);

  afterAll(() => root && rmSync(root, { recursive: true, force: true }));

  const at = (sha, dir = repo) => writeFileSync(path.join(dir, ".git", "HEAD"), `${sha}\n`);
  const decideAt = (name) => {
    at(shas[name]);
    return decide({ event: "pull_request", base: "master", cwd: repo });
  };

  it.each(["specs", "deleted"])("skips the run when only specs change (%s)", (name) => {
    expect(decideAt(name)).toMatchObject({ run: false });
  });

  it.each(["mixed", "moved", "empty"])("runs everything for any other change (%s)", (name) => {
    expect(decideAt(name)).toMatchObject({ run: true, reason: "more than specs change" });
  });

  it("runs everything for a spec with a raw control byte, which only the test suite would report", () => {
    expect(decideAt("bytes")).toMatchObject({ run: true, reason: expect.stringContaining(`${SPECS}/new.md`) });
  });

  it("runs everything when HEAD is not a merge, or its parents were not fetched", () => {
    expect(decideAt("specs head")).toMatchObject({ run: true, reason: expect.stringContaining("cannot tell") });

    const shallow = path.join(root, "shallow");
    const { status, stderr } = spawnSync(
      "git",
      ["clone", "-q", "--depth=1", "--branch=specs-merge", url.pathToFileURL(repo).href, shallow],
      { encoding: "utf8", env: fx.env },
    );
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(decide({ event: "pull_request", base: "master", cwd: shallow })).toMatchObject({
      run: true,
      reason: expect.stringContaining("cannot tell"),
    });
  });

  it("runs everything against another base, whose checks would outlive a change of base to master", () => {
    at(shas.specs);
    expect(decide({ event: "pull_request", base: "release/3.12", cwd: repo })).toMatchObject({ run: true });
  });

  it("runs everything on a push, whatever it changes", () => {
    at(shas.specs);
    expect(decide({ event: "push", cwd: repo })).toMatchObject({ run: true });
  });

  it("writes the answer as a step output", () => {
    at(shas.specs);
    const output = path.join(root, "github-output");
    writeFileSync(output, "");
    const { status } = spawnSync(process.execPath, [path.resolve(import.meta.dirname, "spec-only-change.mjs")], {
      cwd: repo,
      env: { ...fx.env, GITHUB_EVENT_NAME: "pull_request", GITHUB_BASE_REF: "master", GITHUB_OUTPUT: output },
    });

    expect(status).toBe(0);
    expect(readFileSync(output, "utf8")).toBe("run=false\n");
  });
});

describe("the CI workflows ask first (#2089)", () => {
  const CONDITION = "steps.scope.outputs.run != 'false'";
  const jobs = ["test", "lint", "format", "typecheck"].flatMap((name) => {
    const file = `.github/workflows/ci-${name}.yml`;
    return Object.entries(readWorkflow(file).jobs).map(([id, job]) => [`${file} ${id}`, job]);
  });
  const working = jobs.filter(([, job]) => job.steps.some((step) => step.uses?.startsWith("actions/checkout@")));

  it("in every job but the gate, which reads only the others' results", () => {
    expect(working).toHaveLength(5);
    expect(jobs.filter((job) => !working.includes(job)).map(([name]) => name)).toEqual([
      ".github/workflows/ci-test.yml gate",
    ]);
  });

  it.each(working)("%s: checks out the merge's parents, asks, and puts the answer on every later step", (_, job) => {
    const [checkout, ask, ...rest] = job.steps;

    expect(checkout.with["fetch-depth"]).toBe(2);
    expect(ask).toMatchObject({ id: "scope", run: "node scripts/spec-only-change.mjs" });
    expect(ask.if).toBeUndefined();
    expect(rest.length).toBeGreaterThan(0);
    for (const step of rest) {
      const conditions = String(step.if).split(" && ");
      expect(conditions[0], step.name ?? step.run ?? step.uses).toBe(CONDITION);
      expect(step.if).not.toContain("||");
    }
  });

  it("the build job runs every test that asks for a full build, and says it is one", () => {
    const { build, test } = readWorkflow(".github/workflows/ci-test.yml").jobs;
    const { stdout } = spawnSync("git", ["grep", "-l", "process.env.IRACEDECK_FULL_BUILD", "--", "*.test.*"], {
      cwd: path.resolve(import.meta.dirname, ".."),
      encoding: "utf8",
    });
    const asking = stdout.split("\n").filter((file) => file && file !== "scripts/spec-only-change.test.mjs");
    const step = build.steps.find(({ env }) => env?.IRACEDECK_FULL_BUILD);

    expect(asking.length).toBeGreaterThanOrEqual(3);
    expect(step.run.split(" ")).toEqual(expect.arrayContaining(asking));
    expect(build.steps.indexOf(step)).toBeGreaterThan(build.steps.findIndex(({ run }) => run === "pnpm build"));
    expect(JSON.stringify(test)).not.toContain("IRACEDECK_FULL_BUILD");
  });

  it("Run tests needs the build and the shards, and runs whatever became of them", () => {
    const { gate } = readWorkflow(".github/workflows/ci-test.yml").jobs;

    expect(gate).toMatchObject({ name: "Run tests", if: "always()" });
    expect([...gate.needs].sort()).toEqual(["build", "test"]);
  });
});
