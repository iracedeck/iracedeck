/**
 * @iracedeck/iracing-runtime
 *
 * What makes a deck plugin an iRacing one (#2293): the product the three
 * plugins hand `@iracedeck/plugin-runtime`'s `startPlugin`. It only puts
 * iRacing's packages together; a startup phase's logic never moves in here.
 */
export { STREAM_DECK_ACTIONS } from "./actions.js";
export { iracingProduct } from "./product.js";
