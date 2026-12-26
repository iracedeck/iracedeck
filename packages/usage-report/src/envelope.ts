/**
 * The request and response bodies (spec §3): the report envelope, the erase
 * request and the endpoint's answer.
 *
 * **Versioning.** A body carries `schema`, and every body schema is a
 * discriminated union on it. A change to a report's shape is a new version
 * added beside the old one as another member; the endpoint accepts every
 * version it ever accepted, and a version is never edited after a release
 * ships it. A new value in a slug-shaped field is not a new version; a new
 * member of a closed enum is.
 */
import { z } from "zod";

import { InstallIdSchema, uniqueArray } from "./fields.js";
import { InstallReportV1Schema } from "./install-report.js";
import { SessionReportV1Schema, SessionReportV2Schema } from "./session-report.js";

/** The most install reports one envelope carries (a week's backlog and a day). */
export const MAX_INSTALL_REPORTS = 8;

/** The most session reports one envelope carries, and the client's queue cap. */
export const MAX_SESSION_REPORTS = 100;

/** The endpoint's body cap: its handler refuses a larger body with `413` before it parses it. */
export const MAX_ENVELOPE_BYTES = 256 * 1024;

/**
 * The client packs an envelope until its encoded body reaches this; the rest
 * waits for the next day. Below {@link MAX_ENVELOPE_BYTES}, so a packed body
 * never meets the endpoint's cap.
 */
export const ENVELOPE_PACKING_BYTES = 200 * 1024;

/** The most install ids one erase request names. */
export const MAX_ERASE_INSTALL_IDS = 16;

/**
 * The rows of one request across each other: every install report carries the
 * same install id, since two ids in one request would link them (the reason a
 * reset drops the queued reports of the old id, spec §5.7), and no date
 * twice, since an install has one report per UTC day.
 */
function oneInstallPerEnvelope(
  envelope: { installReports: ReadonlyArray<{ installId: string; date: string }> },
  ctx: z.RefinementCtx,
): void {
  const [first] = envelope.installReports;
  const dates = new Set<string>();

  envelope.installReports.forEach((report, index) => {
    if (report.installId !== first.installId) {
      ctx.addIssue({
        code: "custom",
        message: "install reports of one envelope carry one install id",
        path: ["installReports", index, "installId"],
      });
    }

    if (dates.has(report.date)) {
      ctx.addIssue({
        code: "custom",
        message: `two install reports for ${report.date}`,
        path: ["installReports", index, "date"],
      });
    }

    dates.add(report.date);
  });
}

/** The report envelope, schema 1. */
export const UsageEnvelopeV1Schema = z
  .object({
    schema: z.literal(1),
    installReports: z.array(InstallReportV1Schema).max(MAX_INSTALL_REPORTS),
    sessionReports: z.array(SessionReportV1Schema).max(MAX_SESSION_REPORTS),
  })
  .strict()
  .superRefine(oneInstallPerEnvelope);

/** The report envelope, schema 2 (#1883): the session reports are version 2, the install reports unchanged. */
export const UsageEnvelopeV2Schema = z
  .object({
    schema: z.literal(2),
    installReports: z.array(InstallReportV1Schema).max(MAX_INSTALL_REPORTS),
    sessionReports: z.array(SessionReportV2Schema).max(MAX_SESSION_REPORTS),
  })
  .strict()
  .superRefine(oneInstallPerEnvelope);

/** Every envelope version the endpoint accepts. */
export const UsageEnvelopeSchema = z.discriminatedUnion("schema", [UsageEnvelopeV1Schema, UsageEnvelopeV2Schema]);

export type UsageEnvelopeV1 = z.output<typeof UsageEnvelopeV1Schema>;
export type UsageEnvelopeV2 = z.output<typeof UsageEnvelopeV2Schema>;
export type UsageEnvelope = z.output<typeof UsageEnvelopeSchema>;

/** The erase request, schema 1: every install id this install still remembers. */
export const UsageEraseRequestV1Schema = z
  .object({
    schema: z.literal(1),
    installIds: uniqueArray(InstallIdSchema, MAX_ERASE_INSTALL_IDS, (id) => id).min(1),
  })
  .strict();

/** Every erase request version the endpoint accepts. */
export const UsageEraseRequestSchema = z.discriminatedUnion("schema", [UsageEraseRequestV1Schema]);

export type UsageEraseRequestV1 = z.output<typeof UsageEraseRequestV1Schema>;
export type UsageEraseRequest = z.output<typeof UsageEraseRequestSchema>;

/**
 * The endpoint's answer to a report or an erase. `stop: true` is the off
 * switch. Not `.strict()`, unlike every request body: the client only reads
 * these two keys, and refusing a key a later endpoint adds would turn every
 * old client's accepted send into a failure it retries daily.
 */
export const UsageResponseSchema = z.object({
  accepted: z.boolean(),
  stop: z.literal(true).optional(),
});

export type UsageResponse = z.output<typeof UsageResponseSchema>;
