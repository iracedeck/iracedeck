import { resolve } from "node:path";

/**
 * Resolves an `--output` / `--output-dir` value against the folder the command
 * was typed in (#1870).
 *
 * pnpm runs a filtered script from the package's own folder and passes the
 * folder it was started in as `INIT_CWD`. A nested `pnpm --filter`, which is
 * what the root `telemetry-watch` / `telemetry-snapshot` scripts are, starts in
 * the workspace root, so their `--output-dir=local` is the root `local/`.
 * Without pnpm there is no `INIT_CWD`, and the working directory is the answer.
 */
export function resolveOutputPath(
  target: string,
  initCwd: string | undefined = process.env.INIT_CWD,
  cwd: string = process.cwd(),
): string {
  return resolve(initCwd || cwd, target);
}
