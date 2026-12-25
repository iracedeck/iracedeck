/**
 * The guards on `gh api` spellings of what the `gh pr`, `gh issue` and
 * `git push` guards judge (#2004). Where GraphQL is refused, as in a cloud
 * thread, `gh pr merge` and `gh pr create` cannot run and `gh api` is the only
 * spelling there is, so a guard that reads only the first is no guard. Pure:
 * `rules-bash.mjs` finds each `gh api` command and hands its words here.
 *
 * What it does not see: an endpoint a variable holds the end of on anything but
 * a PUT; a merge that a splitting part of an endpoint (`pulls/$N`) brings from
 * outside the command; a PR title or a tag that a splitting value adds, and an owner field in
 * one the command itself does not spell, as for `gh issue create`; and a
 * payload `--input` reads from a file. The CI check on a PR
 * (`scripts/pr-rules.mjs`) covers a title that arrives in any of these ways.
 */
import { isPrTitle, prTitleProblem } from "../lib/pr-title.mjs";
import { ghFlags } from "./rules-post.mjs";
import { onlyExpansions, splitsUnquoted } from "./shell-lexer.mjs";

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
const UNREADABLE_PUT =
  "The last part of this PUT's endpoint is only known when it runs, so the guard cannot tell a merge from anything else (#2004): write it out.";
const UNQUOTED_ENDPOINT =
  'An unquoted variable in the endpoint can bring flags of its own, `-X PUT` among them, so the guard cannot tell a merge from a read (#2004): quote it, or write the call out where it is `"$@"` or an array, which split quoted too. A merge goes through `node scripts/merge-pr.mjs <pr>`.';
const UNREADABLE_TITLE =
  "The guard cannot read a PR title from a file or a variable (#2004): write it out in the command, as `-f title='<type>(<scope>): <description> (#<issue>)'`.";
export const AT_FILING =
  "An issue gets its milestone and assignee when implementation STARTS, never at filing (.claude/rules/issue-workflow.md).";

/** The GraphQL mutations that merge, or arm a merge. */
export const GRAPHQL_MERGE = /\b(?:mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|mergeBranch)\b/;
/** The GraphQL mutations that make, move or delete a ref, a tag's among them. */
const GRAPHQL_REF = /\b(?:createRef|updateRefs?|deleteRef)\b/g;
/** A `name` argument in GraphQL text, and the branch it spells out, if it does. */
const GRAPHQL_NAME = /\bname\s*:\s*(\\?"refs\/heads\/)?/g;
/** The GraphQL spellings of filing an issue, and of setting its milestone or assignees. */
const GRAPHQL_FILES = /\bcreateIssue\b/;
const GRAPHQL_OWNS = /\b(?:milestoneId|assigneeIds|addAssigneesToAssignable|replaceActorsForAssignable)\b/;
/** An owner field spelled as `-f` / `-F` takes it, not as a query string does (`?milestone=3`). */
const OWNER_FIELD_MENTION = /(?:^|[\s"']|-[fF])(?:milestone|assignees?(?:\[\])?)=/;
/** A merge endpoint anywhere in a call whose words cannot be read. */
const MERGE_MENTION = /\/(?:merges?|ccr\/auto_merge)\b/i;

/** What a write of a tag, or of a release, is asked about with. */
const TAG_ASK = {
  ask: "Creating, moving or deleting a tag, or writing a release, can cut a release. The maintainer confirms.",
};

/**
 * Whether GraphQL text writes a ref that may be a tag: any of the mutations but
 * a `createRef` whose name is a spelled-out branch, since the others take the
 * ref by an id that does not say, and a name from a variable says nothing.
 */
function mayWriteTag(text) {
  const writes = text.match(GRAPHQL_REF) ?? [];
  if (!writes.length) return false;
  const names = [...text.matchAll(GRAPHQL_NAME)];
  return writes.some((w) => w !== "createRef") || names.length < writes.length || names.some(([, branch]) => !branch);
}

/**
 * One `gh api` call as gh reads its words (`{ raw, word, known }`): `paths`,
 * every operand without its host, query string and outer slashes; `method`,
 * the explicit one or else gh's default, POST with a field or `--input` and
 * GET without; `fields`, `[name, value]` pairs in order; `openEnded`, when an
 * operand's last segment holds an expansion; `splits`, the operands' raw text
 * where the shell may split one into more words; and `uncertain`, when
 * a word may be flags at run time. gh takes one operand, so a second one means
 * that (`gh api $FLAGS repos/…`), and either may then be the endpoint; so does
 * a flag's value the shell may split (`-H $HEADERS`, {@link splitsUnquoted}).
 */
export function readApiCall(words) {
  const operands = [];
  const fields = [];
  let method;
  let body = false;
  let uncertain = false;
  let last = -1;
  for (const { word, flag, value, expands } of ghFlags(words, API_FLAGS)) {
    last = words.indexOf(value?.word ?? word);
    if (value && splitsUnquoted(value.word.raw)) uncertain = true;
    if (expands) uncertain = true;
    else if (flag === undefined) operands.push(word);
    else if (METHOD_FLAGS.has(flag)) method = value?.text.toUpperCase();
    else if (flag === "--input") body = true;
    else if (FIELD_FLAGS.has(flag)) {
      body = true;
      const [, name, text] = /^([^=]*)=?([\s\S]*)$/.exec(value?.text ?? "");
      fields.push([name, text]);
    }
  }
  // The walk ends at a `--`; what follows it is operands only.
  operands.push(...words.slice(last + 2));
  return {
    paths: operands.map(({ word }) =>
      word
        .replace(/^https?:\/\/[^/]+/i, "")
        .replace(/[?#].*$/, "")
        .replace(/^\/+|\/+$/g, ""),
    ),
    splits: operands.map(({ raw }) => raw).filter(splitsUnquoted),
    openEnded: operands.some(({ word, known }) => known === false && /[$\x60)][^/]*$/.test(word)),
    method: method ?? (body ? "POST" : "GET"),
    fields,
    uncertain: uncertain || operands.length > 1,
  };
}

/**
 * The verdict on one `gh api` call: a deny string, `{ ask }`, or `null`.
 * `words` are its own words, `undefined` when the lexer is unsure of them;
 * `text` is the text a GraphQL mutation or an unreadable endpoint is looked
 * for in. A read is never refused, unless its words may turn out to be flags.
 *
 * An endpoint is told by how it ends, so a variable ahead of that
 * (`repos/$REPO/pulls/7/merge`, `$PR_URL/merge`) hides nothing.
 */
export function apiWriteVerdict(words, text) {
  if (!words) return MERGE_MENTION.test(text) || GRAPHQL_MERGE.test(text) ? MERGE_REFUSED : null;
  const { paths, method, fields, uncertain, openEnded, splits } = readApiCall(words);
  const ends = (re) => paths.some((p) => re.test(p));
  if (GRAPHQL_MERGE.test(text) && (uncertain || ends(/^graphql$/i))) return MERGE_REFUSED;
  // A DELETE takes auto-merge off a PR, which merges nothing.
  if ((uncertain || !/^(?:GET|DELETE)$/.test(method)) && ends(/(?:^|\/)(?:merges?|ccr\/auto_merge)$/i))
    return MERGE_REFUSED;
  // A split endpoint is refused where it could be the whole call, or where the
  // command spells a merge it could hold; `pulls/$N` alone is an everyday read.
  if (splits.some(onlyExpansions) || (splits.length && MERGE_MENTION.test(text))) return UNQUOTED_ENDPOINT;
  if ((uncertain || ends(/^graphql$/i)) && mayWriteTag(text)) return TAG_ASK;
  if (method === "GET") return null;
  if (openEnded && !/^(?:POST|PATCH|DELETE)$/.test(method)) return UNREADABLE_PUT;
  // Any ref but a spelled-out branch, since a variable may hold a tag; publishing a draft release makes its tag.
  const namesTag = fields.some(([name, value]) => name === "ref" && !/^refs\/heads\//.test(value));
  if (
    ends(/(?:^|\/)(?:git\/refs\/tags\/.+|git\/tags|releases(?:\/(?!generate-notes$).+)?)$/i) ||
    (namesTag && ends(/(?:^|\/)git\/refs$/i))
  )
    return TAG_ASK;
  if (method === "DELETE") return null;
  if (ends(/(?:^|\/)pulls(?:\/[^/]+)?$/i)) {
    const title = fields.findLast(([name]) => name === "title")?.[1];
    if (title === undefined || isPrTitle(title)) return null;
    // `-F title=@file`, or a title from a variable: the guard reads the command, not what fills it.
    return /^@|[$\x60]/.test(title) ? UNREADABLE_TITLE : prTitleProblem(title);
  }
  return null;
}

/**
 * What a `gh api` call does to an issue's owner: `files` when it creates an
 * issue, `owns` when it sets a milestone or an assignee, on that issue or on
 * another. The rule refuses the two in one command, whichever calls they are.
 * Where a word may be flags at run time, an owner field spelled in `text`, the
 * whole command, counts as this call's (`T='x -F milestone=3'; … -f title=$T`),
 * as `namesOwner` in `rules-bash.mjs` reads the `gh issue create` spelling.
 */
export function apiIssueRole(words, text) {
  if (!words) return { files: false, owns: false };
  const { paths, method, fields, uncertain } = readApiCall(words);
  const mayOwn = uncertain && OWNER_FIELD_MENTION.test(text);
  if (/^(?:GET|DELETE)$/.test(method) && !mayOwn) return { files: false, owns: false };
  const ends = (re) => paths.some((p) => re.test(p));
  if (ends(/^graphql$/i)) return { files: GRAPHQL_FILES.test(text), owns: GRAPHQL_OWNS.test(text) };
  const files = ends(/(?:^|\/)issues$/i);
  const named = mayOwn || fields.some(([name]) => /^(?:milestone|assignees?(?:\[\])?)$/.test(name));
  return { files, owns: ends(/(?:^|\/)issues\/.+\/assignees$/i) || (named && ends(/(?:^|\/)issues(?:\/[^/]+)?$/i)) };
}
