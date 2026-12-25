import type { Api, Model } from "@earendil-works/pi-ai";
import { isFastRouteModel } from "@pibot/protocol-base";
import type { AnswerLimit } from "./retry-stream.ts";

/**
 * The fast route's limit. A first answer usually comes within 1.2 s, but on a busy day the provider
 * took up to 13.7 s and then did answer: cancelling such a request only queues it again.
 */
const FAST_ROUTE_MS = 20_000;
/**
 * The one try over the normal route after the fast one stayed silent; of 219 measured answers there
 * the slowest took 4.2 s. Requests that use the normal route from the start have no such limit.
 */
const NORMAL_AFTER_FAST_MS = 60_000;

/** For measurements: the limit in milliseconds for every OpenRouter model. Off unless set. */
const MEASURED_MS = Number(process.env.PIBOT_FIRST_ANSWER_MS) || 0;

/**
 * The limit for a route known to answer at once; nothing for all others, which keep the SDK's
 * own five minutes. Never for local servers and custom endpoints: loading a model takes minutes.
 */
export function answerLimit(
  model: Model<Api>,
  fastRoute: boolean,
  /** Whether the request is still on the fast route; the normal one may need longer. */
  stillFast: () => boolean,
): AnswerLimit | undefined {
  if (fastRoute && isFastRouteModel(model))
    return { ms: FAST_ROUTE_MS, applies: stillFast, otherRouteMs: NORMAL_AFTER_FAST_MS };
  if (MEASURED_MS < 1_000 || model.provider !== "openrouter") return undefined;
  return { ms: MEASURED_MS, applies: () => true };
}
