/**
 * The deployed entry: Firebase loads `dist/index.js` (this module, bundled)
 * and deploys each export as a function. `usage` is the one function, the
 * Hosting rewrite's `functionId`.
 */
export { usage } from "./function.js";
