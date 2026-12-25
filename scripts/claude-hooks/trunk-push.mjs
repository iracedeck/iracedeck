/**
 * Whether a `git push` goes over the deploy key and needs Niklas's go (#2011).
 *
 * GitHub's rules on `master` and the `v*` tags let one actor past: the deploy
 * key on his PC, which git uses for the SSH remote `trunk`. The key is in the
 * repository's shared config, so every session on that PC can push with it, and
 * GitHub refuses none of it. What a session may push unasked is what the rules
 * let it commit to `master`: specs, and nothing else.
 *
 * Pure: the caller reads the command's words, the remote and the new commits.
 *
 * Spec: `docs/superpowers/specs/2026-12-25-issue-2011-protect-master.md`.
 */
import { MAIN_BRANCH, SPEC_DIR } from "./lib.mjs";
import { HOME_REPO } from "./rules-post.mjs";

/** The remote whose pushes use the deploy key, by name where git cannot say its URL. */
export const TRUNK = "trunk";

/** This repository over anything but HTTPS: git hands every SSH connection the key, whatever the remote is called. */
const KEYED_URL = new RegExp(String.raw`^(?!https?:).*[:/]${HOME_REPO}(?:\.git)?/?$`, "i");

/** The options of a push that change neither what it pushes nor how GitHub takes it. */
const PLAIN = new Set([
  "-u",
  "--set-upstream",
  "-q",
  "--quiet",
  "-v",
  "--verbose",
  "--progress",
  "--porcelain",
  "--atomic",
]);

/** `git push` options whose value is the next word when not attached with `=`; `--repo` is read apart. */
const VALUED = new Set(["-o", "--push-option", "--receive-pack", "--exec"]);

/** The refspecs that push `master` to `master` from any branch, and those that do where it is checked out. */
const HEADS = `(?:refs/heads/|heads/)?${MAIN_BRANCH}`;
const MASTER_REF = new RegExp(`^${HEADS}(?::${HEADS})?$`);
const HEAD_REF = new RegExp(`^(?:HEAD|@)(?::${HEADS})?$`);

/** Whether a push to the remote named or written as `name`, whose push URLs git gives as `urls`, uses the key. */
export const usesKey = (name, urls) => name === TRUNK || [name, ...(urls ?? [])].some((u) => KEYED_URL.test(u ?? ""));

/**
 * The push whose words (`{ word, known }`, the verb and redirections left out)
 * are `words`: null when it needs no go, or why it does. `ctx` answers for the
 * tree it runs in: `remote(name)`, the `{ name, urls }` it pushes to, `name`
 * undefined for the one git picks; `branch()`; and `news()`, the files the
 * commits of `master` that `origin/master` lacks change, `undefined` when that
 * cannot be read. `words` is undefined for a push the hook cannot read.
 */
export function trunkPushReason(words, ctx) {
  if (!words) return "the hook cannot read this push";
  const positional = [];
  const options = [];
  let repo;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w.word === "--repo") repo = words[++i];
    else if (w.word.startsWith("--repo=")) repo = { word: w.word.slice(7), known: w.known };
    else if (VALUED.has(w.word)) options.push(words[i++]);
    else if (w.word.startsWith("-") && w.word !== "-") options.push(w);
    else positional.push(w);
  }
  const [named = repo, ...refs] = positional;
  if (named && !named.known) return "the hook cannot tell which remote it pushes to";
  const { name, urls } = ctx.remote(named?.word) ?? { name: named?.word };
  if (!usesKey(name, urls)) return null;
  if (options.some((o) => o.word === "--dry-run" || o.word === "-n") && !options.some((o) => o.word === "--no-dry-run"))
    return null;

  const odd = options.find((o) => !o.known || !PLAIN.has(o.word));
  if (odd) return `it carries \`${odd.word}\``;
  const onMaster = () => ctx.branch() === MAIN_BRANCH;
  const other = refs.find((r) => !r.known || !(MASTER_REF.test(r.word) || (HEAD_REF.test(r.word) && onMaster())));
  if (other) return `it pushes \`${other.word}\`, not \`${MAIN_BRANCH}\` alone`;
  if (!refs.length && !onMaster()) return `it pushes the current branch, which is not \`${MAIN_BRANCH}\``;
  const files = ctx.news();
  if (!files) return `the hook cannot read what is new on \`${MAIN_BRANCH}\``;
  const code = files.find((f) => !(f.startsWith(SPEC_DIR) && f.endsWith(".md")));
  return code === undefined ? null : `its new commits change \`${code}\`, which is no spec`;
}
