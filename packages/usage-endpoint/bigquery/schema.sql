-- Opt-in usage data (#1814): the dataset, its three tables and its two views
-- (spec section 9). Applied by the maintainer, never by CI (the deploy identity
-- holds no dataset-admin rights), from the repository root:
--
--   bq query --project_id=<project> --location=europe-west1 --use_legacy_sql=false < packages/usage-endpoint/bigquery/schema.sql
--
-- Every statement is idempotent (IF NOT EXISTS / OR REPLACE), so the file can be
-- re-applied. A column change is a new schema version (spec section 3): add the
-- column here with ALTER TABLE in the same change, and the writer picks it up
-- from the table's schema on its next connection.
--
-- The invariant (spec section 1): no row of one report table can be joined to
-- a row of the other. session_reports has no id, no request id, no timestamp
-- and no count column; packages/usage-endpoint/src/bigquery-ddl.test.ts holds
-- that, and holds the columns to the rows the endpoint writes (src/rows.ts).

CREATE SCHEMA IF NOT EXISTS `usage`
OPTIONS (
  location = 'europe-west1',
  -- The minimum. Bounds the one place BigQuery itself records a row's write
  -- time (the APPENDS change history) to two days.
  max_time_travel_hours = 48,
  description = 'Opt-in usage data from iRaceDeck (#1814). Query through the views.'
);

-- One row per install and UTC day: pseudonymous, under the random install id.
CREATE TABLE IF NOT EXISTS `usage.install_reports` (
  schema INT64 NOT NULL,
  install_id STRING NOT NULL,
  report_date DATE NOT NULL,
  build STRUCT<
    plugin_version STRING NOT NULL,
    channel STRING NOT NULL,
    platform STRING NOT NULL,
    host STRUCT<name STRING NOT NULL, version STRING>,
    windows STRING NOT NULL,
    arch STRING NOT NULL
  > NOT NULL,
  sim STRING NOT NULL,
  devices ARRAY<STRUCT<model STRING NOT NULL, decks INT64 NOT NULL>>,
  layout ARRAY<STRUCT<action STRING NOT NULL, mode STRING NOT NULL, surface STRING NOT NULL, contexts INT64 NOT NULL>>,
  presses ARRAY<STRUCT<action STRING NOT NULL, mode STRING NOT NULL, surface STRING NOT NULL, length STRING NOT NULL, count INT64 NOT NULL>>,
  dial_ticks ARRAY<STRUCT<action STRING NOT NULL, mode STRING NOT NULL, length STRING NOT NULL, ticks INT64 NOT NULL>>,
  callouts ARRAY<STRUCT<callout STRING NOT NULL, length STRING NOT NULL, count INT64 NOT NULL>>,
  minutes STRUCT<plugin INT64 NOT NULL, sim INT64 NOT NULL> NOT NULL,
  sessions STRUCT<
    by_kind ARRAY<STRUCT<kind STRING NOT NULL, count INT64 NOT NULL>>,
    by_scheduled ARRAY<STRUCT<scheduled STRING NOT NULL, count INT64 NOT NULL>>
  > NOT NULL,
  traits STRUCT<race_length STRING NOT NULL, event_mix STRING NOT NULL, team STRING NOT NULL> NOT NULL,
  settings JSON NOT NULL,
  action_settings JSON NOT NULL,
  bindings JSON NOT NULL,
  voice_pack STRING NOT NULL,
  display_units STRING NOT NULL,
  native_addons ARRAY<STRUCT<addon STRING NOT NULL, kind STRING NOT NULL>>,
  errors ARRAY<STRUCT<kind STRING NOT NULL, count INT64 NOT NULL>>
)
PARTITION BY report_date
CLUSTER BY install_id
OPTIONS (
  partition_expiration_days = 730,
  require_partition_filter = TRUE,
  description = 'Daily install reports, pseudonymous. Erasable by install_id (usage.erasures).'
);

-- One row per reported sim session: anonymous. Only what was raced, by ISO week.
-- A session_reports created before #1933 (string driven, no driven_minutes or
-- scheduled_laps) held only test rows and is dropped, then created again by
-- re-applying this file: IF NOT EXISTS keeps an old table as it is. Do it with
-- intake stopped across the deploy (usage-endpoint CLAUDE.md, checklist step
-- 3): an endpoint writing to a table of the other shape stores its rows
-- without an error.
--
--   DROP TABLE usage.session_reports
CREATE TABLE IF NOT EXISTS `usage.session_reports` (
  schema INT64 NOT NULL,
  week DATE NOT NULL,
  sim STRING NOT NULL,
  event_type STRING NOT NULL,
  kind STRING NOT NULL,
  team BOOL NOT NULL,
  -- 'minutes' when the session had a time limit, then in scheduled_minutes
  -- (a multiple of 5, from 5 to 10080); else 'laps-only' or 'unlimited', with
  -- scheduled_minutes null. The session's own length, shared by everyone in
  -- it, not a count.
  scheduled STRING NOT NULL,
  scheduled_minutes INT64,
  -- The session's lap limit in whole laps (1 to 10000), null when it has none.
  -- The session's own, shared by everyone in it, not a count of laps driven.
  scheduled_laps INT64,
  -- 'minutes' when the player's car was on track for a minute or more, then in
  -- driven_minutes (rounded up to a multiple of 5, from 5 to 10080); else
  -- 'none', with driven_minutes null. This session's own fact, not a count.
  driven STRING NOT NULL,
  driven_minutes INT64,
  track_id STRING NOT NULL,
  track_name STRING NOT NULL,
  track_config STRING NOT NULL,
  car_id STRING,
  car_class STRING NOT NULL
)
PARTITION BY week
CLUSTER BY sim, track_id, car_id
OPTIONS (
  partition_expiration_days = 730,
  require_partition_filter = TRUE,
  description = 'Session reports, anonymous: no id, timestamp or count of any kind. Never joined to install_reports.'
);

-- Schema 2 (#1883): roughly how a race went for the player. Closed ranges, never
-- a number: 'none', '1', '2' or '3+' stops, and 'none', '1-2' or '3+' incidents.
-- Null when the sim did not say, for a session that is not a race and for a
-- schema 1 row. Apply before the endpoint that writes them is deployed.
ALTER TABLE `usage.session_reports`
  ADD COLUMN IF NOT EXISTS race_events_refuel_stops STRING,
  ADD COLUMN IF NOT EXISTS race_events_tire_stops STRING,
  ADD COLUMN IF NOT EXISTS race_events_incidents1x STRING,
  ADD COLUMN IF NOT EXISTS race_events_incidents2x STRING,
  ADD COLUMN IF NOT EXISTS race_events_incidents4x STRING;

-- One tombstone per erased install id; the scheduled erase (erase.sql) deletes
-- the id's install rows two days later, and the views hide them at once.
CREATE TABLE IF NOT EXISTS `usage.erasures` (
  install_id STRING NOT NULL,
  requested_date DATE NOT NULL
)
PARTITION BY requested_date
CLUSTER BY install_id
OPTIONS (
  partition_expiration_days = 760,
  description = 'Erasure tombstones; outlive every install row they cover.'
);

-- Install reports without erased ids, one row per install and date (a client
-- retrying after a half-failed write can store a day twice). Filter on
-- report_date: it is a key of the window, so the filter reaches the table's
-- required partition filter.
CREATE OR REPLACE VIEW `usage.v_install_reports`
OPTIONS (description = 'install_reports without erased ids, one row per install and date.')
AS
SELECT r.*
FROM `usage.install_reports` AS r
WHERE NOT EXISTS (SELECT 1 FROM `usage.erasures` AS e WHERE e.install_id = r.install_id)
QUALIFY ROW_NUMBER() OVER (PARTITION BY r.install_id, r.report_date ORDER BY r.schema DESC) = 1;

-- Session reports, as stored; filter on week.
CREATE OR REPLACE VIEW `usage.v_session_reports`
OPTIONS (description = 'session_reports, as stored.')
AS
SELECT s.*
FROM `usage.session_reports` AS s;
