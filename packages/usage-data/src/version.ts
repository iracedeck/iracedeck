/**
 * The two questions the client asks of the running plugin version (spec
 * §5.6): is this a development build, which never sends by default, and is it
 * newer than the version the server's off switch stopped, which lifts it.
 *
 * The comparison is SemVer 2.0 precedence, written here rather than taken from
 * the `semver` package so this leaf adds no dependency for one comparison; the
 * tests hold it to the precedence examples of the SemVer specification.
 */

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z.-]+)?$/;

interface ParsedVersion {
  readonly core: readonly [number, number, number];
  readonly prerelease: readonly string[];
}

function parseVersion(version: string): ParsedVersion | null {
  const match = SEMVER.exec(version.trim());

  if (match === null) return null;

  return {
    core: [Number(match[1]), Number(match[2]), Number(match[3])],
    prerelease: match[4] === undefined ? [] : match[4].split("."),
  };
}

const NUMERIC = /^\d+$/;

/** One pre-release identifier against another: numbers numerically and below text, text by code unit. */
function compareIdentifier(a: string, b: string): number {
  const aNumeric = NUMERIC.test(a);
  const bNumeric = NUMERIC.test(b);

  if (aNumeric && bNumeric) return Math.sign(Number(a) - Number(b));

  if (aNumeric) return -1;

  if (bNumeric) return 1;

  return a < b ? -1 : a > b ? 1 : 0;
}

function compareParsed(a: ParsedVersion, b: ParsedVersion): number {
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return Math.sign(a.core[i] - b.core[i]);
  }

  // A version without a pre-release ranks above every pre-release of its core.
  if (a.prerelease.length === 0 || b.prerelease.length === 0) {
    return Math.sign(b.prerelease.length - a.prerelease.length);
  }

  for (let i = 0; i < Math.min(a.prerelease.length, b.prerelease.length); i++) {
    const order = compareIdentifier(a.prerelease[i], b.prerelease[i]);

    if (order !== 0) return order;
  }

  return Math.sign(a.prerelease.length - b.prerelease.length);
}

/**
 * Whether `running` is a newer version than `stopped` by SemVer precedence.
 * When either is no valid version, any difference counts as newer: a build
 * that cannot be ordered is not held to an off switch it may never pass.
 */
export function isNewerVersion(running: string, stopped: string): boolean {
  const a = parseVersion(running);
  const b = parseVersion(stopped);

  if (a === null || b === null) return running !== stopped;

  return compareParsed(a, b) > 0;
}

/**
 * Whether `version` is a development build (`3.11.0-dev.0`): its pre-release
 * starts with `dev`. A version that does not parse counts as one too, so a
 * build of unknown provenance does not send by default.
 */
export function isDevVersion(version: string): boolean {
  const parsed = parseVersion(version);

  return parsed === null || parsed.prerelease[0] === "dev";
}
