#!/usr/bin/env node
/**
 * Writes the tables of the `ird` names into the website's Template Variables
 * page (#2147), from the field catalog of `@iracedeck/sim-contract`.
 *
 * Run with tsx so the TypeScript catalog imports resolve:
 *   pnpm generate:template-variables
 * A freshness test (generate-template-variables.test.mjs) fails if the page
 * drifts from the catalog.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import * as contract from "../packages/sim-contract/src/index.ts";
import {
  TEMPLATE_VARIABLES_PAGE,
  templateVariablesTables,
  withTemplateVariablesTables,
} from "./lib/template-variables-table.mjs";

const page = path.resolve(import.meta.dirname, "..", TEMPLATE_VARIABLES_PAGE);

writeFileSync(page, withTemplateVariablesTables(readFileSync(page, "utf-8"), templateVariablesTables(contract)));

console.log(`Generated the ird names in ${page}: ${Object.keys(contract.STATE_FIELDS).length} variables`);
