import {
  type InstalledApp,
  type InstantCommand,
  matchIntent,
  warmIntentGrammar,
} from "./intent-grammar.ts";
import { INTENT_PACKS } from "./intent-packs.ts";

export type { InstalledApp, InstantCommand } from "./intent-grammar.ts";
export { appNameKey } from "./intent-grammar.ts";

/**
 * Messages that are one fixed computer command and nothing else ("往下滚一下", "open Safari
 * please"), which can run without a model call. Volume commands go through `levelCommand` so
 * computer and audio routing stay separate.
 */
export function instantCommand(
  message: string,
  botNames?: readonly string[],
  installedApps?: readonly InstalledApp[],
): InstantCommand | undefined {
  const match = matchIntent(message, botNames, INTENT_PACKS, installedApps);
  return match && match.kind !== "volume" ? match : undefined;
}

/** Warms the default intent packs once so startup absorbs first-use regex compilation. */
export function warmIntentMatchers(): void {
  warmIntentGrammar(INTENT_PACKS);
}
