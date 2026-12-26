/**
 * The committed DDL (`bigquery/schema.sql`, `bigquery/erase.sql`) against
 * spec §9 and §10 and against the rows the endpoint writes: the partition
 * expiry and required partition filter of both report tables, the session
 * table's lack of any id, timestamp or count column, and every table's
 * columns equal, name for name and type for type, to what `rows.ts` maps a
 * report onto.
 */
import { InstallReportV1Schema, SessionReportV1Schema, SessionReportV2Schema } from "@iracedeck/usage-report";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { DATE_COLUMNS, toErasureRow, toInstallRow, toSessionRow, USAGE_TABLES } from "./rows.js";
import { INSTALL_ID, installReport, sessionReport, sessionReportV2 } from "./test-fixtures.js";

const BIGQUERY_DIR = join(import.meta.dirname, "..", "bigquery");
const SCHEMA_SQL = readFileSync(join(BIGQUERY_DIR, "schema.sql"), "utf8");
const ERASE_SQL = readFileSync(join(BIGQUERY_DIR, "erase.sql"), "utf8");

// ---------------------------------------------------------------------------
// A parser for the DDL's own subset
// ---------------------------------------------------------------------------

type ColumnType =
  | { kind: "scalar"; name: string; required: boolean }
  | { kind: "array"; element: ColumnType }
  | { kind: "struct"; fields: Column[]; required: boolean };

type Column = { name: string; type: ColumnType };

type Table = {
  name: string;
  columns: Column[];
  partitionBy: string;
  clusterBy: string[];
  options: string;
};

/** The SQL without `--` comments. */
function stripComments(sql: string): string {
  return sql
    .split("\n")
    .map((line) => line.replace(/--.*$/, ""))
    .join("\n");
}

/** `text` split on `separator` where no `<>` or `()` is open. */
function splitTopLevel(text: string, separator = ","): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";

  for (const char of text) {
    if (char === "<" || char === "(") depth += 1;

    if (char === ">" || char === ")") depth -= 1;

    if (char === separator && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else {
      current += char;
    }
  }

  if (current.trim() !== "") parts.push(current.trim());

  return parts;
}

function parseType(text: string): ColumnType {
  const trimmed = text.trim().replace(/\s+/g, " ");
  const required = / NOT NULL$/i.test(trimmed);
  const bare = trimmed.replace(/ NOT NULL$/i, "").trim();

  if (/^ARRAY</i.test(bare)) return { kind: "array", element: parseType(bare.slice(6, -1)) };

  if (/^STRUCT</i.test(bare)) return { kind: "struct", fields: parseColumns(bare.slice(7, -1)), required };

  return { kind: "scalar", name: bare.toUpperCase(), required };
}

function parseColumns(text: string): Column[] {
  return splitTopLevel(text).map((definition) => {
    const [, name, type] = /^(\w+)\s+([\s\S]+)$/.exec(definition.trim()) ?? [];

    if (!name || !type) throw new Error(`cannot read column: ${definition}`);

    return { name, type: parseType(type) };
  });
}

/** Each `ALTER TABLE` of the DDL: the table and the columns it adds, every one with `IF NOT EXISTS`. */
function parseAddedColumns(sql: string): Array<{ table: string; columns: Column[] }> {
  return [...stripComments(sql).matchAll(/ALTER TABLE `usage\.(\w+)`([\s\S]*?);/g)].map(([, table, body]) => ({
    table,
    columns: splitTopLevel(body).flatMap((clause) => {
      const [, definition] = /^ADD COLUMN IF NOT EXISTS\s+([\s\S]+)$/.exec(clause) ?? [];

      if (!definition) throw new Error(`cannot read ALTER TABLE clause: ${clause}`);

      return parseColumns(definition);
    }),
  }));
}

/** Every table as the whole file leaves it: created, then with its added columns. */
function parseTables(sql: string): Map<string, Table> {
  const tables = new Map<string, Table>();
  const pattern =
    /CREATE TABLE IF NOT EXISTS `usage\.(\w+)` \(([\s\S]*?)\)\s*PARTITION BY (\w+)\s*(?:CLUSTER BY ([\w, ]+?))?\s*OPTIONS \(([\s\S]*?)\);/g;

  for (const match of stripComments(sql).matchAll(pattern)) {
    const [, name, columns, partitionBy, clusterBy, options] = match;
    tables.set(name, {
      name,
      columns: parseColumns(columns),
      partitionBy,
      clusterBy: clusterBy ? clusterBy.split(",").map((column) => column.trim()) : [],
      options,
    });
  }

  for (const { table, columns } of parseAddedColumns(sql)) {
    const target = tables.get(table);

    if (!target) throw new Error(`ALTER TABLE names no table of the file: ${table}`);

    target.columns.push(...columns);
  }

  return tables;
}

function option(table: Table, key: string): string | undefined {
  return new RegExp(`\\b${key}\\s*=\\s*([\\w.]+)`, "i").exec(table.options)?.[1];
}

// ---------------------------------------------------------------------------
// Types against the rows the endpoint writes
// ---------------------------------------------------------------------------

/** Every way `value` does not fit `type`, as paths. */
function misfits(type: ColumnType, value: unknown, path: string): string[] {
  if (value === null || value === undefined) {
    const required = type.kind === "array" ? false : type.required;

    return required ? [`${path}: null in a NOT NULL column`] : [];
  }

  if (type.kind === "array") {
    if (!Array.isArray(value)) return [`${path}: not an array`];

    if (value.length === 0) return [`${path}: empty in the fixture, so its element type is unchecked`];

    return value.flatMap((entry, index) => misfits(type.element, entry, `${path}[${index}]`));
  }

  if (type.kind === "struct") {
    if (typeof value !== "object" || Array.isArray(value)) return [`${path}: not an object`];

    return columnMisfits(type.fields, value as Record<string, unknown>, path);
  }

  const fits: Record<string, (v: unknown) => boolean> = {
    STRING: (v) => typeof v === "string",
    INT64: (v) => Number.isInteger(v),
    BOOL: (v) => typeof v === "boolean",
    DATE: (v) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v),
    JSON: (v) => {
      if (typeof v !== "string") return false;

      try {
        JSON.parse(v);

        return true;
      } catch {
        return false;
      }
    },
  };
  const check = fits[type.name];

  if (!check) return [`${path}: type ${type.name} is not one the rows use`];

  return check(value) ? [] : [`${path}: ${JSON.stringify(value)} is not ${type.name}`];
}

function columnMisfits(columns: readonly Column[], row: Record<string, unknown>, path = ""): string[] {
  const at = (name: string) => (path === "" ? name : `${path}.${name}`);
  const names = columns.map((column) => column.name);
  const extra = Object.keys(row)
    .filter((key) => !names.includes(key))
    .map((key) => `${at(key)}: written but no column`);
  const missing = names.filter((name) => !(name in row)).map((name) => `${at(name)}: column never written`);

  return [
    ...extra,
    ...missing,
    ...columns
      .filter((column) => column.name in row)
      .flatMap((column) => misfits(column.type, row[column.name], at(column.name))),
  ];
}

// ---------------------------------------------------------------------------
// The session table's invariant
// ---------------------------------------------------------------------------

/** The sim's own ids of a track and a car: the only id-shaped columns a session row may have. */
const SIM_OBJECT_ID_COLUMNS = ["track_id", "car_id"];

/**
 * The count-shaped columns a session row may have, each a fact of the session
 * itself rather than a usage count: its scheduled length in minutes and its
 * lap limit (shared by everyone in it), and the minutes the player's car was
 * on track in it (#1933), as the session report carries them. Every other
 * count-shaped column is refused, laps driven among them, which is
 * deliberately not collected.
 */
const SESSION_FACT_COLUMNS = ["scheduled_minutes", "scheduled_laps", "driven_minutes"];

/** Every column of a session table that could link a row to an install, a request or a time, or count anything. */
function sessionLinkageColumns(columns: readonly Column[]): string[] {
  const found: string[] = [];
  const visit = (column: Column, path: string) => {
    const name = path === "" ? column.name : `${path}.${column.name}`;
    const scalar = column.type.kind === "scalar" ? column.type.name : undefined;

    if (/(^|_)id$|install|request|uuid/i.test(column.name) && !SIM_OBJECT_ID_COLUMNS.includes(name)) {
      found.push(`${name}: an id`);
    }

    if (scalar && /^(TIMESTAMP|DATETIME|TIME)$/.test(scalar)) found.push(`${name}: a timestamp`);

    if (/time|_at$|created|inserted|written|received/i.test(column.name)) found.push(`${name}: a time`);

    if (/count|ticks|presses|callouts|minutes|laps|errors/i.test(column.name) && !SESSION_FACT_COLUMNS.includes(name)) {
      found.push(`${name}: a count`);
    }

    if (column.type.kind === "array") found.push(`${name}: a repeated field`);

    if (column.type.kind === "struct") for (const field of column.type.fields) visit(field, name);
  };

  for (const column of columns) visit(column, "");

  return found;
}

/** `camelCase` as `snake_case`. */
const snake = (key: string): string => key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

type ZodDef = {
  type: string;
  shape?: Record<string, { _zod: { def: ZodDef } }>;
  innerType?: { _zod: { def: ZodDef } };
};

/**
 * A report field stored as more than one column, as a word and its minutes
 * (`rows.ts`): the scheduled length (`minutes`, `laps-only`, `unlimited`) and
 * the driven time (`minutes`, `none`, #1933).
 */
const SPLIT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  scheduled: ["scheduled", "scheduled_minutes"],
  driven: ["driven", "driven_minutes"],
};

/**
 * The newest session report's fields as the table's columns: nested objects flattened
 * as `<field>_<key>`, a {@link SPLIT_FIELDS} field as its columns.
 */
function sessionReportColumns(): string[] {
  const shape = (SessionReportV2Schema._zod.def as unknown as ZodDef).shape ?? {};

  return Object.entries(shape).flatMap(([key, schema]) => {
    const split = SPLIT_FIELDS[key];

    if (split) return [...split];

    let def = schema._zod.def;

    while (def.type === "nullable" || def.type === "optional") def = def.innerType?._zod.def ?? def;

    if (def.type === "object") return Object.keys(def.shape ?? {}).map((sub) => `${snake(key)}_${snake(sub)}`);

    return [snake(key)];
  });
}

// ---------------------------------------------------------------------------

const tables = parseTables(SCHEMA_SQL);
const table = (name: string): Table => {
  const found = tables.get(name);

  if (!found) throw new Error(`schema.sql has no table ${name}`);

  return found;
};

describe("bigquery/schema.sql", () => {
  it("creates exactly the tables the endpoint writes", () => {
    expect([...tables.keys()].sort()).toEqual(Object.values(USAGE_TABLES).sort());
  });

  it("creates dataset usage in europe-west1 with the minimum time-travel window", () => {
    const dataset = /CREATE SCHEMA IF NOT EXISTS `usage`\s*OPTIONS \(([\s\S]*?)\);/.exec(
      stripComments(SCHEMA_SQL),
    )?.[1];

    expect(dataset).toMatch(/location\s*=\s*'europe-west1'/);
    expect(dataset).toMatch(/max_time_travel_hours\s*=\s*48\b/);
  });

  describe.each([
    ["install_reports", "report_date", ["install_id"]],
    ["session_reports", "week", ["sim", "track_id", "car_id"]],
  ])("%s", (name, partitionBy, clusterBy) => {
    it(`is partitioned by ${partitionBy}, clustered by ${clusterBy.join(", ")}, expires partitions after 730 days and requires a partition filter`, () => {
      expect(table(name).partitionBy).toBe(partitionBy);
      expect(table(name).clusterBy).toEqual(clusterBy);
      expect(option(table(name), "partition_expiration_days")).toBe("730");
      expect(option(table(name), "require_partition_filter")?.toUpperCase()).toBe("TRUE");
    });
  });

  it("erasures is partitioned by requested_date, clustered by install_id and outlives the reports (760 days)", () => {
    expect(table("erasures").partitionBy).toBe("requested_date");
    expect(table("erasures").clusterBy).toEqual(["install_id"]);
    expect(option(table("erasures"), "partition_expiration_days")).toBe("760");
  });

  it("types every DATE column the writer encodes as a date as DATE, and nothing else", () => {
    for (const [name, columns] of Object.entries(DATE_COLUMNS)) {
      const dates = table(name)
        .columns.filter((column) => column.type.kind === "scalar" && column.type.name === "DATE")
        .map((column) => column.name);

      expect(dates, name).toEqual(columns);
    }
  });

  it("install_reports has a column, of the right type, for every field of the install row and no other", () => {
    const row = toInstallRow(1, InstallReportV1Schema.parse(installReport()));

    expect(columnMisfits(table("install_reports").columns, row)).toEqual([]);
  });

  it("positive control: the column check finds a missing, an extra and a mistyped field", () => {
    const row = toInstallRow(1, InstallReportV1Schema.parse(installReport()));
    const { voice_pack: _, ...withoutVoicePack } = row;
    const broken = {
      ...withoutVoicePack,
      extra: 1,
      minutes: { plugin: "240", sim: 120 },
      presses: [{ ...row.presses[0], surface: undefined }],
    };

    expect(columnMisfits(table("install_reports").columns, broken)).toEqual(
      expect.arrayContaining([
        "extra: written but no column",
        "voice_pack: column never written",
        'minutes.plugin: "240" is not INT64',
        "presses[0].surface: null in a NOT NULL column",
      ]),
    );
  });

  it("install_reports keeps the count arrays as REPEATED RECORD and settings, action settings and bindings as JSON", () => {
    const byName = new Map(table("install_reports").columns.map((column) => [column.name, column.type]));

    for (const name of ["devices", "layout", "presses", "dial_ticks", "callouts", "native_addons", "errors"]) {
      expect(byName.get(name), name).toMatchObject({ kind: "array", element: { kind: "struct" } });
    }

    for (const name of ["settings", "action_settings", "bindings"]) {
      expect(byName.get(name), name).toEqual({ kind: "scalar", name: "JSON", required: true });
    }
  });

  it("session_reports has a column, of the right type, for every field of the session row and no other", () => {
    const row = toSessionRow(1, SessionReportV1Schema.parse(sessionReport()));
    const nullCar = toSessionRow(1, SessionReportV1Schema.parse(sessionReport({ car: null })));
    const lapsOnly = toSessionRow(
      1,
      SessionReportV1Schema.parse(sessionReport({ scheduled: "laps-only", scheduledLaps: 30 })),
    );
    const notDriven = toSessionRow(1, SessionReportV1Schema.parse(sessionReport({ driven: "none" })));

    expect(row).toMatchObject({ scheduled_minutes: 30, scheduled_laps: null, driven_minutes: 25 });
    expect(lapsOnly).toMatchObject({ scheduled_minutes: null, scheduled_laps: 30 });
    expect(notDriven).toMatchObject({ driven: "none", driven_minutes: null });
    expect(columnMisfits(table("session_reports").columns, row)).toEqual([]);
    expect(columnMisfits(table("session_reports").columns, nullCar)).toEqual([]);
    expect(columnMisfits(table("session_reports").columns, lapsOnly)).toEqual([]);
    expect(columnMisfits(table("session_reports").columns, notDriven)).toEqual([]);
  });

  it("session_reports takes a schema 2 race's row and a schema 2 session without race events (#1883)", () => {
    const race = toSessionRow(2, SessionReportV2Schema.parse(sessionReportV2()));
    const practice = toSessionRow(
      2,
      SessionReportV2Schema.parse(sessionReportV2({ kind: "practice", raceEvents: null })),
    );

    expect(race).toMatchObject({ race_events_refuel_stops: "1", race_events_incidents4x: null });
    expect(columnMisfits(table("session_reports").columns, race)).toEqual([]);
    expect(columnMisfits(table("session_reports").columns, practice)).toEqual([]);
  });

  it("adds the race events as nullable columns, so the live table takes them and a schema 1 row fits (#1883)", () => {
    const added = parseAddedColumns(SCHEMA_SQL);

    expect(added.map(({ table }) => table)).toEqual(["session_reports"]);
    expect(added[0].columns).toEqual(
      ["refuel_stops", "tire_stops", "incidents1x", "incidents2x", "incidents4x"].map((name) => ({
        name: `race_events_${name}`,
        type: { kind: "scalar", name: "STRING", required: false },
      })),
    );
  });

  it("creates each view after the columns it selects are added: SELECT * is fixed when a view is created", () => {
    const sql = stripComments(SCHEMA_SQL);

    expect(sql.lastIndexOf("ALTER TABLE")).toBeGreaterThan(-1);
    expect(sql.indexOf("CREATE OR REPLACE VIEW")).toBeGreaterThan(sql.lastIndexOf("ALTER TABLE"));
  });

  it("session_reports' columns are the session report's fields, flattened, and its schema version", () => {
    expect(
      table("session_reports")
        .columns.map((column) => column.name)
        .sort(),
    ).toEqual(["schema", ...sessionReportColumns()].sort());
  });

  it("positive control: the linkage detector finds an id, a timestamp and a count planted in a session table, and admits only the session's own facts", () => {
    const planted = parseColumns(
      "install_id STRING, request_id STRING, written_at TIMESTAMP, ingested DATETIME, presses ARRAY<STRUCT<action STRING, count INT64>>, laps_driven INT64, press_minutes INT64, track_id STRING, car_id STRING, scheduled_minutes INT64, scheduled_laps INT64, driven_minutes INT64",
    );

    expect(sessionLinkageColumns(planted)).toEqual(
      expect.arrayContaining([
        "install_id: an id",
        "request_id: an id",
        "written_at: a time",
        "ingested: a timestamp",
        "presses: a count",
        "presses: a repeated field",
        "laps_driven: a count",
        "press_minutes: a count",
      ]),
    );

    for (const admitted of ["track_id", "car_id", "scheduled_minutes", "scheduled_laps", "driven_minutes"]) {
      expect(
        sessionLinkageColumns(planted).some((problem) => problem.startsWith(`${admitted}:`)),
        admitted,
      ).toBe(false);
    }
  });

  it("session_reports has no id, request id, timestamp or count column", () => {
    expect(sessionLinkageColumns(table("session_reports").columns)).toEqual([]);
  });

  it("erasures holds the tombstone the endpoint writes", () => {
    expect(columnMisfits(table("erasures").columns, toErasureRow(INSTALL_ID, "2026-12-02"))).toEqual([]);
  });

  it("v_install_reports excludes erased ids and keeps one row per install and date", () => {
    const view =
      /CREATE OR REPLACE VIEW `usage\.v_install_reports`[\s\S]*?;/.exec(stripComments(SCHEMA_SQL))?.[0] ?? "";

    expect(view).toMatch(/FROM `usage\.install_reports`/);
    expect(view).toMatch(/NOT EXISTS \(SELECT 1 FROM `usage\.erasures` AS e WHERE e\.install_id = r\.install_id\)/);
    expect(view).toMatch(/QUALIFY ROW_NUMBER\(\) OVER \(PARTITION BY r\.install_id, r\.report_date\b[^)]*\) = 1/);
  });

  it("v_session_reports reads session_reports and joins nothing", () => {
    const view =
      /CREATE OR REPLACE VIEW `usage\.v_session_reports`[\s\S]*?;/.exec(stripComments(SCHEMA_SQL))?.[0] ?? "";

    expect(view).toMatch(/FROM `usage\.session_reports`/);
    expect(view).not.toMatch(/JOIN|install_reports|erasures/i);
  });
});

describe("bigquery/erase.sql", () => {
  const sql = stripComments(ERASE_SQL);

  it("deletes the install rows of ids tombstoned at least two days ago", () => {
    expect(sql).toMatch(/DELETE FROM `usage\.install_reports`/);
    expect(sql).toMatch(
      /install_id IN \(\s*SELECT install_id\s+FROM `usage\.erasures`\s+WHERE requested_date <= DATE_SUB\(CURRENT_DATE\(\), INTERVAL 2 DAY\)\s*\)/,
    );
  });

  it("carries install_reports' required partition filter over every partition it can hold", () => {
    const days = Number(/report_date >= DATE_SUB\(CURRENT_DATE\(\), INTERVAL (\d+) DAY\)/.exec(sql)?.[1]);

    expect(days).toBeGreaterThan(Number(option(table("install_reports"), "partition_expiration_days")));
  });

  it("touches no other table", () => {
    expect(sql).not.toMatch(/session_reports/);
    expect(sql.match(/\b(DELETE|UPDATE|INSERT|MERGE)\b/g)).toEqual(["DELETE"]);
  });
});
