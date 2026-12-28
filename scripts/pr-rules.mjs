/**
 * The CI check behind two rules the command guards hold only where they run
 * (#2004): a PR title is a complete conventional subject with its issue
 * number, and a spec never rides on a feature branch: it reaches `master` as a
 * commit of its own, or as a spec pull request, which changes specs and nothing
 * else (#2011). There the sections the commit guard asks of a new spec are asked
 * here. A cloud thread, another contributor or the GitHub page reaches a PR past
 * every guard, and this does not. Run by `.github/workflows/pr-rules.yml` on a `pull_request` event.
 *
 * Exempt: Dependabot, whose titles carry no issue, and a merge between `master`
 * and a `release/*` branch of this repository (`claude-hooks/branch-merge.mjs`),
 * which carries whatever the one holds, specs included. One into a release branch
 * leaves that branch its own version, in every file that carries it, and brings no
 * spec `master` does not have (#2113).
 *
 * The title is read from GitHub, not from the event: a run repeats its event
 * when it is run again, so only then does a re-run after the title is fixed
 * clear the red one, which an `edited` run beside it does not.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { branchMergeKind, isReleaseBranch, syncBranchFor } from "./claude-hooks/branch-merge.mjs";
import { ghJson, MAIN_BRANCH, SPEC_DIR } from "./claude-hooks/lib.mjs";
import { missingSpecParts } from "./claude-hooks/spec-sections.mjs";
import { isPrTitle, isSpecPrTitle, prTitleProblem } from "./lib/pr-title.mjs";
import { discoverVersionedFiles, pluginManifestRelPaths } from "./lib/version-discovery.mjs";

const PER_PAGE = 100;
/** GitHub lists at most 3000 of a PR's files. */
const MAX_PAGES = 30;

/** Which kind of branch merge this PR (as the REST API gives it) is, `undefined` for an ordinary one. */
function mergeKind(pr) {
  const isCrossRepository = !pr.head?.repo?.full_name || pr.head.repo.full_name !== pr.base?.repo?.full_name;
  return branchMergeKind({ headRefName: pr.head?.ref, baseRefName: pr.base?.ref, isCrossRepository });
}

/** Whether the rules on titles and specs leave this PR alone. */
export const isExempt = (pr) => pr.user?.login === "dependabot[bot]" || Boolean(mergeKind(pr));

/** Every file under `root` that carries the repository's version, with the one it has, as a release bumps them. */
export function versionsIn(root) {
  const found = (candidatesFor, versionField) =>
    discoverVersionedFiles(root, { candidatesFor, versionField }).map(({ rel, data }) => [rel, data[versionField]]);
  return [
    ["package.json", JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version],
    ...found((name) => [`packages/${name}/package.json`], "version"),
    ...found((name) => pluginManifestRelPaths(root, name), "Version"),
  ];
}

/**
 * What is wrong with the versions a branch merge leaves on the release `branch`,
 * or `undefined`. git takes `master`'s next version without a conflict as long as
 * the release branch has not changed its own, and the branch would then build and
 * release under it. `was` is the branch's version before the merge and `versions`
 * what {@link versionsIn} finds after it. A manifest holds the numbers alone, with
 * the build's behind them on some decks (`lib/manifest-version.mjs`).
 */
export function versionProblem(branch, was, versions) {
  const numbers = was.replace(/[-+].*$/, "");
  const keeps = ([file, is]) =>
    file.endsWith("package.json") ? is === was : is === numbers || is.startsWith(`${numbers}.`);
  const changed = versions.filter((v) => !keeps(v)).map(([file, is]) => `${file} (${is})`);
  if (!changed.length) return undefined;
  const more = changed.length > 5 ? ` and ${changed.length - 5} more` : "";
  return `This merge would take ${branch} off its version ${was} in ${changed.slice(0, 5).join(", ")}${more}. A release branch keeps its own: restore every version file on a sync branch such as \`${syncBranchFor(branch)}\` (.claude/skills/release/SKILL.md).`;
}

/**
 * What is wrong with the specs a branch merge brings to a release branch, or
 * `undefined`: each it adds or changes comes from `master`, where it was asked for
 * its sections. Every argument maps the file names in the specs folder to git's ids
 * of their contents: after the merge, before it, and on `master`.
 */
export function specProblem(merged, base, main) {
  const stray = [...merged].filter(
    ([name, id]) => name.endsWith(".md") && id !== base.get(name) && id !== main.get(name),
  );
  if (!stray.length) return undefined;
  return `A spec goes to ${MAIN_BRANCH} first, and a sync only brings it along as it is there now (.claude/rules/specs-and-plans.md): ${stray.map(([name]) => SPEC_DIR + name).join(", ")}`;
}

/** git's id of a file's contents. */
const blobId = (bytes) => createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

/** The files in the specs folder under `root`, as {@link specProblem} takes them. */
function specsIn(root) {
  const files = readdirSync(path.join(root, SPEC_DIR), { withFileTypes: true }).filter((entry) => entry.isFile());
  return new Map(files.map(({ name }) => [name, blobId(readFileSync(path.join(root, SPEC_DIR, name)))]));
}

/**
 * What is wrong with a merge into the release `branch`, one line each. `root` holds
 * the merge result, `mergeSha`. The branch is read as it was when GitHub made that
 * commit, its first parent: a run that is repeated later has the same merge
 * checked out, while the branch may have been released since.
 */
export function releaseMergeProblems({ read, repo, branch, root, mergeSha }) {
  const must = (value, what) => {
    if (value === undefined) throw new Error(`could not read ${what}`);
    return value;
  };
  const parents = read(`repos/${repo}/git/commits/${mergeSha}`)?.parents;
  const before = must(parents?.length === 2 ? parents[0].sha : undefined, `the parents of the merge ${mergeSha}`);
  const file = must(read(`repos/${repo}/contents/package.json?ref=${before}`)?.content, `the version of ${branch}`);
  const { version } = JSON.parse(Buffer.from(file, "base64").toString("utf8"));
  const specsAt = (ref) => {
    const folder = encodeURIComponent(`${ref}:${SPEC_DIR.replace(/\/$/, "")}`);
    const tree = must(read(`repos/${repo}/git/trees/${folder}`)?.tree, `the specs of ${ref}`);
    return new Map(tree.map((entry) => [entry.path, entry.sha]));
  };
  return [
    versionProblem(branch, version, versionsIn(root)),
    specProblem(specsIn(root), specsAt(before), specsAt(MAIN_BRANCH)),
  ].filter(Boolean);
}

/** Whether `file` is a spec document: Markdown directly in the specs folder. */
const isSpec = (file) => file.startsWith(SPEC_DIR) && /^[^/]+\.md$/.test(file.slice(SPEC_DIR.length));

/** A closing keyword with its issue, as GitHub reads one in a PR's description. */
const CLOSES =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:[\w.-]+\/[\w.-]+)?(?:#|https:\/\/github\.com\/\S+\/issues\/)\d+/i;

/**
 * What is wrong with a PR, one line each. `body` is its description,
 * `messages` its commits' messages (a squash merge writes them to `master` with
 * the title, where they close an issue as the description does), `files` every
 * path it touches, `base` the branch it targets, `added` the paths that are new,
 * and `textOf` gives a file's text at the head.
 */
export function prProblems({ title, body, messages = [], files, base, added = [], textOf }) {
  const problems = [];
  if (!isPrTitle(title)) problems.push(prTitleProblem(title));
  const specs = files.filter((f) => f.startsWith(SPEC_DIR));
  if (!specs.length) {
    // Anywhere in the title: `.coderabbit.yaml` tells a spec pull request by that text wherever it stands.
    if (/docs\(specs\):/i.test(title ?? ""))
      problems.push('"docs(specs):" in a title marks a spec pull request, and this one changes no spec.');
    return problems;
  }
  if (!files.every(isSpec) || base !== MAIN_BRANCH) {
    problems.push(
      `A spec goes to ${MAIN_BRANCH} on its own, never with other changes or to another branch (.claude/rules/specs-and-plans.md): ${specs.join(", ")}`,
    );
    return problems;
  }
  if (!isSpecPrTitle(title)) problems.push('A spec pull request is titled "docs(specs): <summary> (#<issue>)".');
  const closes = [title, body, ...messages].map((text) => CLOSES.exec(text ?? "")).find(Boolean);
  if (closes)
    problems.push(
      `"${closes[0]}" would close the issue before its work begins: write "Related to #<issue>" in a spec pull request, its commits included.`,
    );
  for (const file of added) {
    const missing = missingSpecParts(textOf(file));
    if (missing.length)
      problems.push(`${file} is missing ${missing.join(" and ")} (.claude/rules/specs-and-plans.md).`);
  }
  return problems;
}

/**
 * Every path the PR touches, both sides of a rename, and which are new, a rename's target included; throws when a page cannot
 * be read, or when GitHub lists fewer files than the `count` the PR changes.
 * `read` takes an API path and returns its JSON.
 */
export function prFiles(read, repo, number, count) {
  const files = [];
  const added = [];
  let listed = 0;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const got = read(`repos/${repo}/pulls/${number}/files?per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(got)) throw new Error(`could not read page ${page} of the files PR #${number} changes`);
    files.push(...got.flatMap((f) => [f.filename, f.previous_filename].filter(Boolean)));
    added.push(...got.filter((f) => ["added", "renamed", "copied"].includes(f.status)).map((f) => f.filename));
    listed += got.length;
    if (got.length < PER_PAGE) break;
  }
  if (!(listed >= count)) throw new Error(`GitHub lists ${listed} of the ${count} files PR #${number} changes`);
  return { files, added };
}

/**
 * The messages of a PR's commits. `count` is the PR's own commit count: GitHub
 * lists at most 250, so a longer PR throws rather than be judged by half of
 * them, as a page that cannot be read does.
 */
export function prMessages(read, repo, number, count) {
  const messages = [];
  for (let page = 1; ; page++) {
    const got = read(`repos/${repo}/pulls/${number}/commits?per_page=${PER_PAGE}&page=${page}`);
    if (!Array.isArray(got)) throw new Error(`could not read page ${page} of the commits of PR #${number}`);
    messages.push(...got.map((c) => c.commit.message));
    if (got.length < PER_PAGE) break;
  }
  if (!(messages.length >= count))
    throw new Error(`GitHub lists ${messages.length} of the ${count} commits of PR #${number}`);
  return messages;
}

function main() {
  const { number, repository } = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8"));
  const read = (at) => ghJson(["api", at], process.cwd(), { maxBuffer: 64 * 1024 * 1024 });
  const pr = read(`repos/${repository.full_name}/pulls/${number}`);
  if (!pr) throw new Error(`could not read PR #${number}`);
  // The workflow has the PR's merge result checked out.
  const root = path.join(import.meta.dirname, "..");
  const merged = (file) => readFileSync(path.join(root, file), "utf8");
  if (isExempt(pr)) {
    const branch = pr.base.ref;
    const repo = repository.full_name;
    const intoRelease = mergeKind(pr) && isReleaseBranch(branch);
    const problems = intoRelease
      ? releaseMergeProblems({ read, repo, branch, root, mergeSha: process.env.GITHUB_SHA })
      : [];
    for (const p of problems) console.log(`::error::${p}`);
    if (!problems.length)
      console.log(`PR #${number} is Dependabot's, or merges master and a release branch: nothing else to check.`);
    return problems.length ? 1 : 0;
  }
  const { files, added } = prFiles(read, repository.full_name, number, pr.changed_files);
  // Read for a spec pull request alone, which has a handful.
  const messages = files.some((f) => f.startsWith(SPEC_DIR))
    ? prMessages(read, repository.full_name, number, pr.commits)
    : [];
  const problems = prProblems({
    title: pr.title,
    body: pr.body,
    messages,
    files,
    base: pr.base.ref,
    added,
    textOf: merged,
  });
  for (const p of problems) console.log(`::error::${p.replaceAll("%", "%25").replaceAll("\n", "%0A")}`);
  if (problems.length)
    console.log("After fixing a title or a description, re-run this failed job: the red check stays until then.");
  else console.log(`PR #${number}: the title is in form, and any spec is on its own.`);
  return problems.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
