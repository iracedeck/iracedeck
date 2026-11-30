/**
 * `pnpm run dev`: the dev server on 127.0.0.1, printing every row.
 * `USAGE_DEV_PORT` moves the port; `USAGE_INTAKE=stop` answers with the off switch.
 */
import { DEV_SERVER_PORT, startDevServer } from "./dev-server.js";
import { intakeOf } from "./function-options.js";

const port = Number(process.env.USAGE_DEV_PORT ?? DEV_SERVER_PORT);
const intake = intakeOf(process.env.USAGE_INTAKE ?? "open");
const { url } = await startDevServer({ port, config: { intake } });

console.log(`usage endpoint dev server on ${url} (intake ${intake})`);
console.log(`  POST ${url}/api/usage/report  and  ${url}/api/usage/erase`);
