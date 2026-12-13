// The shapes of a `bb undershell run` call that Commands knows (LIVE-7,
// LIVE-12). Read by the browser too (lib/live-output.ts), so it imports only
// modules with no Node imports.
import { isQuick, routedCommand } from "./live-commands";

const RUN_PREFIX = "bb undershell run -- ";

/** The suggested run's one word: single-quoted parts and `\'`, as `runCommandFor` writes it. */
const SUGGESTED_WORD = /^(?:'[^']*'|\\')+/;

/**
 * LIVE-7, LIVE-12: the command of a suggested run, `bb undershell run --
 * '<command>'`, followed only by quick parts: the shape the hook lets through
 * (LIVE-3), read by the hook's own check. Null for any other command.
 */
export function runThenQuick(script: string): string | null {
  if (!script.startsWith(RUN_PREFIX) || !isQuick(script)) return null;
  const word = SUGGESTED_WORD.exec(script.slice(RUN_PREFIX.length))?.[0];
  return word ? routedCommand(`${RUN_PREFIX}${word}`) : null;
}
