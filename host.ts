// Undershell host entry: bb runs it on each host with environments, as the
// server asks (ADR 202612111332).
import { homedir } from "node:os";
import { createHostEntry } from "./lib/host-entry";
import { readSettingsFile, runHookCommand } from "./lib/live-guards";
import { nodeProcessHost } from "./lib/process-host";

export default createHostEntry(nodeProcessHost(), {
  home: homedir(),
  runHook: runHookCommand,
  readSettings: readSettingsFile,
});
