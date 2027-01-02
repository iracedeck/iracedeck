/**
 * @iracedeck/plugin-runtime/testing
 *
 * What a product's own startup test needs (#2293): the call recorder, the
 * `vi.mock` factories over it, and a host whose calls it records. Never
 * imported by shipped code (`scripts/testing-entries-test-only.test.mjs`).
 */
export * from "./test-support/fake-host.js";
export * from "./test-support/fake-product.js";
export * from "./test-support/module-mocks.js";
export * from "./test-support/recorder.js";
