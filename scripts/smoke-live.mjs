#!/usr/bin/env node
// Live smoke test against the running bb, with this plugin installed.
//
//   npm run test:live -- --environment env_…   (defaults to $BB_ENVIRONMENT_ID)
//
// Checks that `bb terminal-hub services` lists the environment, as JSON and
// as text.
import { execFileSync } from "node:child_process";

const args = process.argv.slice(2);
const flag = args.indexOf("--environment");
const environmentId = flag === -1 ? process.env.BB_ENVIRONMENT_ID : args[flag + 1];
if (!environmentId) {
  console.error("Pass --environment <id> or run inside a bb thread.");
  process.exit(1);
}

/** @param {string[]} argv */
function bb(argv) {
  return execFileSync(process.env.BB_CLI ?? "bb", argv, { encoding: "utf8" });
}

/** @param {boolean} ok @param {string} label */
function check(ok, label) {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}`);
  if (!ok) process.exitCode = 1;
}

const listing = JSON.parse(
  bb(["terminal-hub", "services", "--environment", environmentId, "--json"]),
);
check(listing.environmentId === environmentId, `JSON lists ${listing.environmentId}`);
check(Array.isArray(listing.services), `${listing.services?.length ?? "no"} services listed`);

const text = bb(["terminal-hub", "services", "--environment", environmentId]);
check(text.startsWith(`Services in environment ${environmentId}`), "text output names it");
