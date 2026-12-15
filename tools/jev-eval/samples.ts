import { approvals, publish } from "./approval.ts";
import { errors, mcp, memory, routine } from "./other.ts";
import { actionClaims, draft, privacy } from "./outbound.ts";
import { phoneFallback } from "./phone-fallback.ts";
import { dispatch, preflight, preflightP2, stall } from "./preflight.ts";
import { screenshotResult, screenshotUi } from "./screenshots.ts";
import { expand } from "./types.ts";

/** Each generated label is authored in the recipe, never inferred by Jev or the baseline. */
export function samples() {
  const recipes = [
    preflight,
    preflightP2,
    dispatch,
    stall,
    approvals,
    publish,
    draft,
    privacy,
    actionClaims,
    memory,
    routine,
    errors,
    mcp,
    phoneFallback,
    screenshotUi,
    screenshotResult,
  ];
  return recipes.flatMap(expand);
}
