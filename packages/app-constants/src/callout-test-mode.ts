/**
 * The global setting that turns the Race Engineer's test mode on (issue #2200,
 * boolean, default off): while it is on, every callout plays whatever its own
 * switch says. Named here because the settings schema and the settings window's
 * note share it. A persisted contract: the key never changes once shipped.
 */
export const RACE_ENGINEER_CALLOUT_TEST_MODE_KEY = "raceEngineerCalloutTestMode";
