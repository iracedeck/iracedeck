import { describe, expect, it } from "vitest";

import {
  ENVELOPE_PACKING_BYTES,
  MAX_ENVELOPE_BYTES,
  MAX_ERASE_INSTALL_IDS,
  MAX_INSTALL_REPORTS,
  MAX_SESSION_REPORTS,
  UsageEnvelopeSchema,
  UsageEraseRequestSchema,
  UsageResponseSchema,
} from "./envelope.js";
import {
  AN_INSTALL_ID,
  validEnvelope,
  validEnvelopeV2,
  validInstallReport,
  validSessionReport,
  validSessionReportV2,
} from "./test-fixtures.js";

const parses = (envelope: unknown): boolean => UsageEnvelopeSchema.safeParse(envelope).success;

/** One install's report for the `index`-th day before the fixture's date. */
const reportForDay = (index: number): Record<string, unknown> => ({
  ...validInstallReport(),
  date: `2026-11-${String(29 - index).padStart(2, "0")}`,
});

/** The `index`-th distinct valid UUID v4. */
const uuid = (index: number): string => `${index.toString(16).padStart(8, "0")}-e2bb-4255-8caf-4136c566a962`;

describe("UsageEnvelopeSchema", () => {
  it("accepts the valid fixture and returns it unchanged", () => {
    expect(UsageEnvelopeSchema.parse(validEnvelope())).toEqual(validEnvelope());
  });

  it("accepts an envelope with nothing in it", () => {
    expect(parses({ schema: 1, installReports: [], sessionReports: [] })).toBe(true);
  });

  it.each([3, 0, "1", undefined])("refuses schema %j", (schema) => {
    expect(parses({ ...validEnvelope(), schema })).toBe(false);
    expect(parses({ ...validEnvelopeV2(), schema })).toBe(false);
  });

  it("refuses an unknown key", () => {
    expect(parses({ ...validEnvelope(), requestId: "abc" })).toBe(false);
  });

  it(`accepts ${MAX_INSTALL_REPORTS} install reports and refuses one more`, () => {
    const reports = Array.from({ length: MAX_INSTALL_REPORTS + 1 }, (_, index) => reportForDay(index));

    expect(parses({ ...validEnvelope(), installReports: reports.slice(0, MAX_INSTALL_REPORTS) })).toBe(true);
    expect(parses({ ...validEnvelope(), installReports: reports })).toBe(false);
  });

  it(`accepts ${MAX_SESSION_REPORTS} session reports and refuses one more`, () => {
    const reports = Array.from({ length: MAX_SESSION_REPORTS + 1 }, () => validSessionReport());

    expect(parses({ ...validEnvelope(), sessionReports: reports.slice(0, MAX_SESSION_REPORTS) })).toBe(true);
    expect(parses({ ...validEnvelope(), sessionReports: reports })).toBe(false);
  });

  it("refuses a session report in the install list and an install report in the session list", () => {
    expect(parses({ ...validEnvelope(), installReports: [validSessionReport()] })).toBe(false);
    expect(parses({ ...validEnvelope(), sessionReports: [validInstallReport()] })).toBe(false);
  });

  it("refuses an envelope whose session report carries an install id", () => {
    expect(
      parses({ ...validEnvelope(), sessionReports: [{ ...validSessionReport(), installId: AN_INSTALL_ID }] }),
    ).toBe(false);
  });

  it("refuses install reports of two install ids in one envelope", () => {
    const other = { ...reportForDay(1), installId: uuid(7) };

    // Control: the same two days under one id are accepted.
    expect(parses({ ...validEnvelope(), installReports: [reportForDay(0), reportForDay(1)] })).toBe(true);
    expect(parses({ ...validEnvelope(), installReports: [reportForDay(0), other] })).toBe(false);
  });

  it("refuses two install reports for the same date", () => {
    expect(parses({ ...validEnvelope(), installReports: [reportForDay(2), reportForDay(2)] })).toBe(false);
  });

  it("lets session reports repeat freely: they carry no id and no date of their own", () => {
    expect(parses({ ...validEnvelope(), sessionReports: [validSessionReport(), validSessionReport()] })).toBe(true);
  });

  it("caps the body at 256 KiB and packs below it", () => {
    expect(MAX_ENVELOPE_BYTES).toBe(256 * 1024);
    expect(ENVELOPE_PACKING_BYTES).toBe(200 * 1024);
    expect(ENVELOPE_PACKING_BYTES).toBeLessThan(MAX_ENVELOPE_BYTES);
  });

  it("fits a full envelope of typical reports inside the packing size", () => {
    const envelope = {
      schema: 1,
      installReports: Array.from({ length: MAX_INSTALL_REPORTS }, (_, index) => reportForDay(index)),
      sessionReports: Array.from({ length: MAX_SESSION_REPORTS }, () => validSessionReport()),
    };

    expect(parses(envelope)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(envelope)).length).toBeLessThan(ENVELOPE_PACKING_BYTES);
  });
});

describe("UsageEnvelopeSchema, schema 2 (#1883)", () => {
  it("accepts the valid fixture and returns it unchanged", () => {
    expect(UsageEnvelopeSchema.parse(validEnvelopeV2())).toEqual(validEnvelopeV2());
  });

  it("refuses a session report of the other version, either way round", () => {
    expect(parses({ ...validEnvelopeV2(), sessionReports: [validSessionReport()] })).toBe(false);
    expect(parses({ ...validEnvelope(), sessionReports: [validSessionReportV2()] })).toBe(false);
  });

  it("refuses an unknown key and a second install, as schema 1 does", () => {
    const other = { ...reportForDay(1), installId: uuid(7) };

    expect(parses({ ...validEnvelopeV2(), requestId: "abc" })).toBe(false);
    expect(parses({ ...validEnvelopeV2(), installReports: [reportForDay(0), other] })).toBe(false);
  });

  it("fits a full envelope of typical reports inside the packing size", () => {
    const envelope = {
      schema: 2,
      installReports: Array.from({ length: MAX_INSTALL_REPORTS }, (_, index) => reportForDay(index)),
      sessionReports: Array.from({ length: MAX_SESSION_REPORTS }, () => validSessionReportV2()),
    };

    expect(parses(envelope)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(envelope)).length).toBeLessThan(ENVELOPE_PACKING_BYTES);
  });
});

describe("UsageEraseRequestSchema", () => {
  const erase = (installIds: unknown): boolean => UsageEraseRequestSchema.safeParse({ schema: 1, installIds }).success;

  it(`accepts 1 to ${MAX_ERASE_INSTALL_IDS} install ids`, () => {
    expect(erase([AN_INSTALL_ID])).toBe(true);
    expect(erase(Array.from({ length: MAX_ERASE_INSTALL_IDS }, (_, index) => uuid(index)))).toBe(true);
  });

  it("refuses none, too many and a repeated id", () => {
    expect(erase([])).toBe(false);
    expect(erase(Array.from({ length: MAX_ERASE_INSTALL_IDS + 1 }, (_, index) => uuid(index)))).toBe(false);
    expect(erase([AN_INSTALL_ID, AN_INSTALL_ID])).toBe(false);
  });

  it.each([AN_INSTALL_ID.toUpperCase(), "3b241101-e2bb-1255-8caf-4136c566a962", "", 42])("refuses the id %j", (id) => {
    expect(erase([id])).toBe(false);
  });

  it("refuses another schema version and an unknown key", () => {
    expect(UsageEraseRequestSchema.safeParse({ schema: 2, installIds: [AN_INSTALL_ID] }).success).toBe(false);
    expect(UsageEraseRequestSchema.safeParse({ schema: 1, installIds: [AN_INSTALL_ID], all: true }).success).toBe(
      false,
    );
  });
});

describe("UsageResponseSchema", () => {
  it.each([{ accepted: true }, { accepted: false }, { accepted: false, stop: true }])("accepts %j", (response) => {
    expect(UsageResponseSchema.parse(response)).toEqual(response);
  });

  it.each([{}, { accepted: "yes" }, { accepted: false, stop: false }, { stop: true }])("refuses %j", (response) => {
    expect(UsageResponseSchema.safeParse(response).success).toBe(false);
  });

  it("drops a key a later endpoint may add rather than refusing the answer", () => {
    expect(UsageResponseSchema.parse({ accepted: true, retryAfterDays: 2 })).toEqual({ accepted: true });
  });
});
