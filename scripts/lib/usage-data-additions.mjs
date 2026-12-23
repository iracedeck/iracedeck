// Holds the usage-data additions to what is really collected and to what the
// Privacy page says (#1980). The user's yes covers later additions because each
// one is told, so an addition nobody lists breaks a published promise.
//
// Pure: `scripts/usage-data-additions.test.mjs` hands it the report schemas'
// key paths, the list (`packages/usage-data/src/additions.ts`) and the page.

const SECTION = "### What has been added";
const FIRST_RELEASE = "3.11.0";
const NOTHING_YET = `Nothing yet. Usage data first came with iRaceDeck ${FIRST_RELEASE}.`;
const SINCE = `Usage data first came with iRaceDeck ${FIRST_RELEASE}.`;

/**
 * Every key path of the report envelope as 3.11.0, the first release with
 * usage data, shipped it. Frozen once 3.11.0 is out: a later field is listed
 * in `USAGE_DATA_ADDITIONS`, never here.
 */
export const BASELINE_FIELDS = Object.freeze([
  "schema",
  "installReports",
  "installReports.installId",
  "installReports.date",
  "installReports.build",
  "installReports.build.pluginVersion",
  "installReports.build.channel",
  "installReports.build.platform",
  "installReports.build.host",
  "installReports.build.host.name",
  "installReports.build.host.version",
  "installReports.build.windows",
  "installReports.build.arch",
  "installReports.sim",
  "installReports.devices",
  "installReports.devices.model",
  "installReports.devices.decks",
  "installReports.layout",
  "installReports.layout.action",
  "installReports.layout.mode",
  "installReports.layout.surface",
  "installReports.layout.contexts",
  "installReports.presses",
  "installReports.presses.action",
  "installReports.presses.mode",
  "installReports.presses.surface",
  "installReports.presses.length",
  "installReports.presses.count",
  "installReports.dialTicks",
  "installReports.dialTicks.action",
  "installReports.dialTicks.mode",
  "installReports.dialTicks.length",
  "installReports.dialTicks.ticks",
  "installReports.callouts",
  "installReports.callouts.callout",
  "installReports.callouts.length",
  "installReports.callouts.count",
  "installReports.minutes",
  "installReports.minutes.plugin",
  "installReports.minutes.sim",
  "installReports.sessions",
  "installReports.sessions.byKind",
  "installReports.sessions.byKind.kind",
  "installReports.sessions.byKind.count",
  "installReports.sessions.byScheduled",
  "installReports.sessions.byScheduled.scheduled",
  "installReports.sessions.byScheduled.count",
  "installReports.traits",
  "installReports.traits.raceLength",
  "installReports.traits.eventMix",
  "installReports.traits.team",
  "installReports.settings",
  "installReports.actionSettings",
  "installReports.actionSettings.action",
  "installReports.actionSettings.path",
  "installReports.actionSettings.value",
  "installReports.actionSettings.contexts",
  "installReports.bindings",
  "installReports.voicePack",
  "installReports.displayUnits",
  "installReports.nativeAddons",
  "installReports.nativeAddons.addon",
  "installReports.nativeAddons.kind",
  "installReports.errors",
  "installReports.errors.kind",
  "installReports.errors.count",
  "sessionReports",
  "sessionReports.week",
  "sessionReports.sim",
  "sessionReports.eventType",
  "sessionReports.kind",
  "sessionReports.team",
  "sessionReports.scheduled",
  "sessionReports.scheduledLaps",
  "sessionReports.driven",
  "sessionReports.track",
  "sessionReports.track.id",
  "sessionReports.track.name",
  "sessionReports.track.config",
  "sessionReports.car",
  "sessionReports.car.id",
  "sessionReports.carClass",
]);

/** @typedef {{ version: string, text: string, fields: readonly string[] }} Addition */

/**
 * The body the Privacy page's "What has been added" section must have.
 *
 * @param {readonly Addition[]} additions
 * @returns {string}
 */
export function additionsSectionBody(additions) {
  if (additions.length === 0) return NOTHING_YET;

  return [...additions.map(({ version, text }) => `- **${version}:** ${text}`), "", SINCE].join("\n");
}

/** @param {string} version */
function core(version) {
  return version.split("-")[0].split(".").map(Number);
}

/** Below, equal to or above zero as `a` is an older, the same or a newer release than `b`. */
function compareReleases(a, b) {
  const [x, y] = [core(a), core(b)];

  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

/** The section's body on the page, or `undefined` when the page has not exactly one such section. */
function sectionOn(page) {
  const parts = page.replaceAll("\r\n", "\n").split(`\n${SECTION}\n`);

  return parts.length === 2 ? parts[1].split(/^#{2,3} /m)[0].trim() : undefined;
}

/**
 * Everything wrong with the list, one sentence each; empty when the reports,
 * the list and the page agree.
 *
 * @param {object} input
 * @param {readonly string[]} input.fields - Every key path the report envelope has today, every version of it.
 * @param {readonly Addition[]} input.additions
 * @param {string} input.privacyPage - The Privacy page's Markdown.
 * @param {string} input.version - The repository's version.
 * @returns {string[]}
 */
export function additionProblems({ fields, additions, privacyPage, version }) {
  const problems = [];
  const collected = new Set(fields);
  const told = new Set([...BASELINE_FIELDS, ...additions.flatMap((addition) => addition.fields)]);

  for (const field of collected) {
    if (!told.has(field)) problems.push(`${field} is collected, but no entry of USAGE_DATA_ADDITIONS names it`);
  }

  for (const field of BASELINE_FIELDS) {
    if (!collected.has(field)) problems.push(`${field} shipped in ${FIRST_RELEASE}, but no report has it`);
  }

  additions.forEach((addition, index) => {
    const name = `the ${addition.version} addition "${addition.text}"`;

    if (!/^\d+\.\d+\.\d+$/.test(addition.version)) {
      problems.push(`${name}: the version is a release, X.Y.Z`);
    } else if (compareReleases(addition.version, FIRST_RELEASE) <= 0) {
      problems.push(`${name}: an addition is newer than ${FIRST_RELEASE}`);
    } else if (version.includes("-") && compareReleases(addition.version, version) > 0) {
      // Between a stable release and the next bump the repository still names
      // the released version, so what comes next cannot be bounded by it.
      problems.push(`${name}: the version is newer than this build's, ${version}`);
    }

    if (index > 0 && compareReleases(addition.version, additions[index - 1].version) > 0) {
      problems.push(`${name}: the list is newest first`);
    }

    // The page renders Markdown and the settings card plain text, so only text both show alike will do.
    if (!/^[A-Z][^<>{}[\]`*_\\\n]*\.$/.test(addition.text)) {
      problems.push(`${name}: the text is one plain sentence, with no Markdown`);
    }

    if (addition.fields.length === 0) problems.push(`${name}: it names no field`);

    for (const field of addition.fields) {
      if (!collected.has(field)) problems.push(`${name}: no report has the field ${field}`);
    }
  });

  const expected = additionsSectionBody(additions);
  const actual = sectionOn(privacyPage);

  if (actual === undefined) problems.push(`the Privacy page needs exactly one "${SECTION}" section`);
  else if (actual !== expected) {
    problems.push(`the Privacy page's "${SECTION}" section must read:\n${expected}\nbut reads:\n${actual}`);
  }

  return problems;
}
