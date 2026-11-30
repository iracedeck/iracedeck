-- The scheduled erase (spec section 10): run daily as a BigQuery scheduled query
-- in the project's europe-west1 location, by the maintainer's setup (the CI
-- deploy identity never needs it).
--
-- Deletes every install row of an id tombstoned at least two days ago. The wait
-- keeps the statement clear of BigQuery's restriction on DML over freshly
-- streamed rows: the client stops writing under an id the moment it erases it,
-- so after two days no row for that id can be fresh. It runs over all
-- tombstones each day, so a straggling row that arrived after the erase is
-- deleted too. Erased ids vanish from usage.v_install_reports at once.
--
-- The report_date range is install_reports' required partition filter; it
-- covers every partition the table can still hold (730-day expiry).

DELETE FROM `usage.install_reports`
WHERE report_date >= DATE_SUB(CURRENT_DATE(), INTERVAL 731 DAY)
  AND install_id IN (
    SELECT install_id
    FROM `usage.erasures`
    WHERE requested_date <= DATE_SUB(CURRENT_DATE(), INTERVAL 2 DAY)
  );
