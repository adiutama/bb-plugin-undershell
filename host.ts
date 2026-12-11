// Undershell host entry: bb runs it on each host with environments, as the
// server asks (ADR 202612111332).
import { createHostEntry } from "./lib/host-entry";
import { nodeProcessHost } from "./lib/process-host";

export default createHostEntry(nodeProcessHost());
