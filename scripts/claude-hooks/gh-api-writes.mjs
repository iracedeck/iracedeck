/**
 * The guards on `gh api` spellings of what the `gh pr`, `gh issue` and
 * `git push` guards judge (#2004). Where GraphQL is refused, as in a cloud
 * thread, `gh pr merge` and `gh pr create` cannot run and `gh api` is the only
 * spelling there is, so a guard that reads only the first is no guard. Pure:
 * `rules-bash.mjs` finds each `gh api` command and hands its words here.
 *
 * What it does not see: an endpoint a variable holds whole, and a payload
 * `--input` reads from a file. The CI check on a PR (`scripts/pr-rules.mjs`)
 * covers a title that arrives that way.
 */
import { isPrTitle, prTitleProblem } from "../lib/pr-title.mjs";
import { ghFlags } from "./rules-post.mjs";

/** `gh api`'s flags that take a value (`gh api --help`, gh 2.92), for {@link ghFlags}. */
const API_FLAGS = {
  valueShort: "FHfpqtX",
  valueLong: new Set([
    "--cache",
    "--field",
    "--header",
    "--hostname",
    "--input",
    "--jq",
    "--method",
    "--preview",
    "--raw-field",
    "--template",
  ]),
};
const FIELD_FLAGS = new Set(["-f", "-F", "--field", "--raw-field"]);
const METHOD_FLAGS = new Set(["-X", "--method"]);

/** What a refused API merge is told to run instead. */
const MERGE_REFUSED =
  "A merge goes through the merge gate, which this call skips (#2004): run `node scripts/merge-pr.mjs <pr>`, which judges approval, checks and CodeRabbit's review at the current head and then merges, or `gh pr merge` where that works.";
const AT_FILING =
  "An issue gets its milestone and assignee when implementation STARTS, never at filing (.claude/rules/issue-workflow.md).";

/** The GraphQL mutations that merge, or arm a merge. */
export const GRAPHQL_MERGE = /\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch)\b/;
/** A merge endpoint anywhere in a call whose words cannot be read. */
const MERGE_MENTION = /\/pulls\/[^/\s]+\/(?:merge|ccr\/auto_merge)\b|\/merges\b/i;

/**
 * One `gh api` call as gh reads its words (`{ raw, word, known }`): `endpoint`,
 * below its `repos/<owner>/<repo>/` when it has one, without a query string;
 * `method`, the explicit one or else gh's default, POST with a field or
 * `--input` and GET without; and `fields`, `[name, value]` pairs in order.
 */
export function readApiCall(words) {
  let endpoint;
  let method;
  let body = false;
  const fields = [];
  for (const { word, flag, value } of ghFlags(words, API_FLAGS)) {
    if (flag === undefined) endpoint ??= word.word;
    else if (METHOD_FLAGS.has(flag)) method = value?.text.toUpperCase();
    else if (flag === "--input") body = true;
    else if (FIELD_FLAGS.has(flag)) {
      body = true;
      const [, name, text] = /^([^=]*)=?([\s\S]*)$/.exec(value?.text ?? "");
      fields.push([name, text]);
    }
  }
  const path = (endpoint ?? "").replace(/^https?:\/\/[^/]+/i, "").replace(/^\/+|[?#].*$/g, "");
  return { endpoint: path.replace(/^repos\/[^/]+\/[^/]+\//i, ""), method: method ?? (body ? "POST" : "GET"), fields };
}

/**
 * The verdict on one `gh api` call: a deny string, `{ ask }`, or `null`.
 * `words` are its own words, `undefined` when the lexer is unsure of them;
 * `text` is the text a GraphQL mutation or an unreadable endpoint is looked
 * for in. A read is never refused.
 */
export function apiWriteVerdict(words, text) {
  if (!words) return MERGE_MENTION.test(text) || GRAPHQL_MERGE.test(text) ? MERGE_REFUSED : null;
  const { endpoint, method, fields } = readApiCall(words);
  if (/^graphql$/i.test(endpoint)) return GRAPHQL_MERGE.test(text) ? MERGE_REFUSED : null;
  if (method === "GET") return null;
  // A DELETE here takes auto-merge off a PR, which merges nothing.
  if (method === "DELETE") return null;
  if (/^(?:pulls\/.+\/(?:merge|ccr\/auto_merge)|merges)\/?$/i.test(endpoint)) return MERGE_REFUSED;
  if (/^pulls(?:\/[^/]+)?\/?$/i.test(endpoint)) {
    const title = fields.findLast(([name]) => name === "title")?.[1];
    return title !== undefined && !isPrTitle(title) ? prTitleProblem(title) : null;
  }
  const namesTag = fields.some(([name, value]) => name === "ref" && /^refs\/tags\//.test(value));
  if (
    /^(?:git\/refs\/tags\/.+|git\/tags|releases)\/?$/i.test(endpoint) ||
    (/^git\/refs\/?$/i.test(endpoint) && namesTag)
  )
    return { ask: "Creating or moving a tag, or creating a release, cuts a release. The maintainer confirms." };
  if (/^issues\/?$/i.test(endpoint) && fields.some(([name]) => /^(?:milestone|assignees?(?:\[\])?)$/.test(name)))
    return AT_FILING;
  return null;
}
