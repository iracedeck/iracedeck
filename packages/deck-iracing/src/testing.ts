/**
 * Test support for other packages' tests (#1375); never imported by production
 * code. Reached as `@iracedeck/deck-iracing/testing`.
 *
 * `COMMAND_PROGRESS` (#2141): iRacing's half of how far a command has come,
 * for a dial suite that mocks deck-core's commander accessor. Re-exported by
 * relative path, so a mock of the barrel never reaches it.
 *
 * A test that replaces the SDK accessors mocks `@iracedeck/deck-iracing/sdk-singleton`
 * instead of the barrel: this package's own modules read them there too.
 * Nothing here imports `vitest`.
 */
export { COMMAND_PROGRESS, reportFailedPress } from "./command-progress.js";
