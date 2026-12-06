/**
 * `deploy-usage-endpoint.yml` (#1814, spec section 12).
 *
 * The workflow must end green, deploying nothing, while the maintainer's
 * Google Cloud setup is not done, so a merge before it cannot turn master red;
 * its configuration step is run here for real with bash, absent secret and
 * absent project included. Its push trigger must fire on exactly what the
 * function bundles: this package's files and every workspace package the
 * bundle inlines (read from the bundle's own manifest helper, so inlining
 * another one fails here until the paths follow). And the Hosting rewrite
 * must route `/api/usage/**` to the function without changing what the
 * website's own hosting deploy does.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { INLINED_DEPENDENCIES } from "../packages/usage-endpoint/src/build/runtime-manifest.mjs";
import { BASH, createStepSandbox, readWorkflow, REPO, stepNamed } from "./lib/workflow-step-runner.mjs";

const WORKFLOW = ".github/workflows/deploy-usage-endpoint.yml";
const CONFIG_STEP = "Check the deploy configuration";
const GATE = "steps.config.outputs.deploy == 'true'";

const doc = readWorkflow(WORKFLOW);
const readJson = (rel) => JSON.parse(readFileSync(path.join(REPO, rel), "utf8"));

/** The repository paths whose change changes the deployed bundle. */
function bundledInputs() {
  const inlinedWorkspace = INLINED_DEPENDENCIES.filter((name) => name.startsWith("@iracedeck/")).map((name) =>
    name.slice("@iracedeck/".length),
  );

  return [
    "packages/usage-endpoint/**",
    ...inlinedWorkspace.flatMap((pkg) => [`packages/${pkg}/src/**`, `packages/${pkg}/package.json`]),
  ];
}

it("finds a bash to run the workflow step with", () => {
  expect(BASH).toBeDefined();
});

describe(`${WORKFLOW}: triggers`, () => {
  it("deploys on a push to master touching exactly the endpoint's bundled inputs", () => {
    expect(doc.on.push.branches).toEqual(["master"]);
    expect(bundledInputs()).toContain("packages/usage-report/src/**");
    expect([...doc.on.push.paths].sort()).toEqual(bundledInputs().sort());
  });

  it("is dispatchable from any ref with an intake of open or stop", () => {
    const { intake } = doc.on.workflow_dispatch.inputs;

    expect(intake).toMatchObject({ type: "choice", options: ["open", "stop"], default: "open", required: true });
    expect(doc.on.workflow_dispatch.branches).toBeUndefined();
  });

  it("only reads the repository and never cancels a deploy in flight", () => {
    expect(doc.permissions).toEqual({ contents: "read" });
    expect(doc.concurrency).toEqual({ group: "deploy-usage-endpoint", "cancel-in-progress": false });
  });
});

describe(`${WORKFLOW}: steps`, () => {
  const steps = doc.jobs.deploy.steps;

  it("times out well before the runner's limit, so a stalled deploy cannot hold the group and a pending stop", () => {
    expect(doc.jobs.deploy["timeout-minutes"]).toBe(20);
  });

  it("checks the configuration first, from the environment only", () => {
    const { step, index } = stepNamed(doc, "deploy", CONFIG_STEP);

    expect(index).toBe(0);
    expect(step.id).toBe("config");
    expect(step.if).toBeUndefined();
    expect(step.env).toEqual({
      DEPLOY_KEY: "${{ secrets.USAGE_DEPLOY_SA_KEY }}",
      PROJECT: "${{ vars.USAGE_FIREBASE_PROJECT }}",
      DISPATCHED_INTAKE: "${{ github.event_name == 'workflow_dispatch' && inputs.intake || '' }}",
      INTAKE_VARIABLE: "${{ vars.USAGE_INTAKE }}",
    });
    expect(step.run).not.toContain("${{");
  });

  it("runs every later step only when the configuration says deploy", () => {
    expect(steps.length).toBeGreaterThan(5);

    for (const step of steps.slice(1)) expect(step.if, step.name ?? step.uses).toBe(GATE);
  });

  /**
   * Fails unless the build and the test step both exist and come before
   * Deploy: `stepNamed` throws on a missing step, where an `indexOf` of -1
   * would read as "first".
   */
  function expectBuildAndTestBeforeDeploy(workflow) {
    const deploy = stepNamed(workflow, "deploy", "Deploy").index;

    expect(stepNamed(workflow, "deploy", "Build the endpoint").index).toBeLessThan(deploy);
    expect(stepNamed(workflow, "deploy", "Test the endpoint and its contract").index).toBeLessThan(deploy);
  }

  it("builds and tests the endpoint before it deploys", () => {
    expectBuildAndTestBeforeDeploy(doc);
    expect(stepNamed(doc, "deploy", "Test the endpoint and its contract").step.run).toContain(
      "pnpm test packages/usage-endpoint/",
    );
  });

  it.each(["Build the endpoint", "Test the endpoint and its contract", "Deploy"])(
    "refuses a workflow with no %s step rather than reading its absence as first",
    (missing) => {
      const without = structuredClone(doc);
      without.jobs.deploy.steps = without.jobs.deploy.steps.filter((step) => step.name !== missing);

      expect(() => expectBuildAndTestBeforeDeploy(without)).toThrow();
    },
  );

  it("deploys only the usage function, from the endpoint's own firebase.json, with an exact firebase-tools", () => {
    const { step } = stepNamed(doc, "deploy", "Deploy");

    expect(step.run).toContain("pnpm exec firebase deploy");
    expect(step.run).toContain("--only functions:usage");
    expect(step.run).toContain("--config packages/usage-endpoint/firebase.json");
    expect(step.run).toContain("--non-interactive");
    expect(step.env).toEqual({
      DEPLOY_KEY: "${{ secrets.USAGE_DEPLOY_SA_KEY }}",
      PROJECT: "${{ steps.config.outputs.project }}",
    });
    expect(readJson("package.json").devDependencies["firebase-tools"]).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("writes the intake parameter where the Firebase CLI reads it", () => {
    const { step } = stepNamed(doc, "deploy", "Set the intake parameter");

    expect(step.env).toEqual({ INTAKE: "${{ steps.config.outputs.intake }}" });
    expect(step.run).toContain("USAGE_INTAKE=");
    expect(step.run).toContain("packages/usage-endpoint/dist/.env");
  });
});

describe.skipIf(BASH === undefined)("the configuration step, run", () => {
  const { step } = stepNamed(doc, "deploy", CONFIG_STEP);
  let box;
  let outputs;

  beforeAll(() => {
    box = createStepSandbox("usage-deploy-");
    outputs = mkdtempSync(path.join(tmpdir(), "usage-deploy-out-"));
  });

  afterAll(() => {
    box?.remove();
    rmSync(outputs, { recursive: true, force: true });
  });

  /** Runs the step with `env` (absent keys stay unset) and returns its status, output and GITHUB_OUTPUT lines. */
  function run(env) {
    const outputFile = path.join(outputs, `out-${Math.random().toString(36).slice(2)}`);
    const clean = {
      DEPLOY_KEY: "",
      PROJECT: "",
      DISPATCHED_INTAKE: "",
      INTAKE_VARIABLE: "",
      ...env,
      GITHUB_OUTPUT: outputFile.replaceAll("\\", "/"),
    };
    const { status, output } = box.runStep(step.run, box.work, clean);
    let written = "";

    try {
      written = readFileSync(outputFile, "utf8");
    } catch {
      // Nothing written.
    }

    return {
      status,
      output,
      outputs: Object.fromEntries(
        written
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => line.split("=", 2)),
      ),
    };
  }

  it("ends green with a notice and deploys nothing when the deploy secret is absent", () => {
    const { status, output, outputs } = run({ PROJECT: "iracedeck" });

    expect(status).toBe(0);
    expect(output).toContain("::notice title=Usage endpoint not deployed::The USAGE_DEPLOY_SA_KEY secret is not set.");
    expect(outputs).toEqual({ deploy: "false" });
  });

  it("ends green with a notice and deploys nothing when the project variable is absent", () => {
    const { status, output, outputs } = run({ DEPLOY_KEY: "{}" });

    expect(status).toBe(0);
    expect(output).toContain(
      "::notice title=Usage endpoint not deployed::The USAGE_FIREBASE_PROJECT repository variable",
    );
    expect(outputs).toEqual({ deploy: "false" });
  });

  it("ends green with a notice when neither is set", () => {
    const { status, output, outputs } = run({});

    expect(status).toBe(0);
    expect(output).toContain("::notice");
    expect(outputs).toEqual({ deploy: "false" });
  });

  it("deploys when both are set, with intake open by default (a push with no USAGE_INTAKE variable)", () => {
    const { status, output, outputs } = run({ DEPLOY_KEY: "{}", PROJECT: "iracedeck" });

    expect(status).toBe(0);
    expect(output).not.toContain("::notice");
    expect(outputs).toEqual({ deploy: "true", project: "iracedeck", intake: "open" });
  });

  // The USAGE_INTAKE variable is the off switch's source of truth for every run: a push
  // merged while a deploy runs replaces a pending dispatch in the concurrency group.
  const SET_TO_STOP = "::warning title=Set USAGE_INTAKE to stop::";
  const STAYS_STOPPED = "::warning title=Intake stays stopped::";

  it.each([
    // [what, dispatched ("" is a push), variable ("" is unset), intake deployed, warning]
    ["a push, the variable unset", "", "", "open", null],
    ["a push, the variable open", "", "open", "open", null],
    ["a push, the variable stop", "", "stop", "stop", null],
    ["a dispatch of open, the variable unset", "open", "", "open", null],
    ["a dispatch of open, the variable open", "open", "open", "open", null],
    ["a dispatch of open, the variable stop", "open", "stop", "stop", STAYS_STOPPED],
    ["a dispatch of stop, the variable unset", "stop", "", "stop", SET_TO_STOP],
    ["a dispatch of stop, the variable open", "stop", "open", "stop", SET_TO_STOP],
    ["a dispatch of stop, the variable stop", "stop", "stop", "stop", null],
    ["a dispatch of stop, the variable malformed", "stop", "Stop", "stop", SET_TO_STOP],
  ])("%s: the intake deployed and its warning", (_what, dispatched, variable, intake, warning) => {
    const { status, output, outputs } = run({
      DEPLOY_KEY: "{}",
      PROJECT: "iracedeck",
      DISPATCHED_INTAKE: dispatched,
      INTAKE_VARIABLE: variable,
    });

    expect(status).toBe(0);
    expect(outputs).toEqual({ deploy: "true", project: "iracedeck", intake });

    if (warning === null) expect(output).not.toContain("::warning");
    else expect(output.split("::warning").length - 1, output).toBe(1);

    if (warning !== null) expect(output).toContain(warning);
  });

  it("the warnings say what to set: open first to reopen, stop to keep a dispatched stop", () => {
    const reopen = run({ DEPLOY_KEY: "{}", PROJECT: "iracedeck", DISPATCHED_INTAKE: "open", INTAKE_VARIABLE: "stop" });
    const stop = run({ DEPLOY_KEY: "{}", PROJECT: "iracedeck", DISPATCHED_INTAKE: "stop", INTAKE_VARIABLE: "open" });

    expect(reopen.output).toContain("Set USAGE_INTAKE to open first, then dispatch open again.");
    expect(stop.output).toContain("the next push to master would open it again. Set USAGE_INTAKE to stop.");
  });

  it.each([
    ["a dispatched intake", { DISPATCHED_INTAKE: "paused" }, "::error::The dispatched intake must be open or stop"],
    ["the variable, on a push", { INTAKE_VARIABLE: "paused" }, "::error::The USAGE_INTAKE repository variable"],
    [
      "the variable, on a dispatch of open",
      { DISPATCHED_INTAKE: "open", INTAKE_VARIABLE: "paused" },
      "::error::The USAGE_INTAKE repository variable",
    ],
  ])("fails on %s that is neither open nor stop", (_what, env, error) => {
    const { status, output, outputs } = run({ DEPLOY_KEY: "{}", PROJECT: "iracedeck", ...env });

    expect(status).toBe(1);
    expect(output).toContain(error);
    expect(outputs).toEqual({});
  });

  it("fails on a project variable that is not a project id", () => {
    const { status, output } = run({ DEPLOY_KEY: "{}", PROJECT: "Not A Project; rm -rf /" });

    expect(status).toBe(1);
    expect(output).toContain("::error::USAGE_FIREBASE_PROJECT is not a Google Cloud project id.");
  });

  it("never prints the deploy key", () => {
    const secret = '{"private_key":"sentinel-key-material"}';
    const { output } = run({ DEPLOY_KEY: secret, PROJECT: "iracedeck" });

    expect(output).not.toContain("sentinel-key-material");
  });
});

describe("the Firebase configuration", () => {
  const website = readJson("packages/website/firebase.json");
  const endpoint = readJson("packages/usage-endpoint/firebase.json");

  it("rewrites /api/usage/** on the website to the usage function in europe-west1", () => {
    expect(website.hosting.rewrites).toContainEqual({
      source: "/api/usage/**",
      function: { functionId: "usage", region: "europe-west1" },
    });
  });

  it("has no redirect that Hosting would apply to /api/usage before the rewrite", () => {
    // Hosting applies redirects before rewrites; none of the site's starts under /api.
    expect(website.hosting.redirects.filter((redirect) => redirect.source.startsWith("/api"))).toEqual([]);
  });

  it("leaves the website's firebase.json without functions, so its hosting-only deploy is unchanged", () => {
    expect(Object.keys(website)).toEqual(["hosting"]);
  });

  it("deploys the endpoint's dist/ as its own codebase, leaving node_modules out of the upload", () => {
    expect(endpoint).toEqual({
      functions: [
        {
          source: "dist",
          codebase: "usage",
          ignore: expect.arrayContaining(["node_modules"]),
        },
      ],
    });
  });
});
