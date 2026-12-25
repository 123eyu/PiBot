import type {
  Api,
  AssistantMessageEvent,
  AssistantMessageEventStream,
  Model,
  Provider,
  ProviderResponse,
  StreamOptions,
} from "@earendil-works/pi-ai";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { FAST_ROUTE_ALIAS, FAST_ROUTE_MODEL, isFastRouteModel } from "@pibot/protocol-base";
import { isRouteFailure } from "../core/errors.ts";
import { classified, failed, hasOutput } from "./retry-stream.ts";

/**
 * Only these two providers, in this order. Without `allow_fallbacks: false` OpenRouter would move
 * a failed request to another provider by itself, and the reply could not say that it did; Pi Bot
 * goes to the normal route on its own (fastFirst) and notes it.
 *
 * OpenRouter documents that an explicit `order` takes the place of sticky routing, so the Bot's
 * session key (provider-affinity.ts) does not choose the provider here. It is still sent: the fixed
 * order already tries the same provider first, and switching off goes back to the key at once.
 */
const FAST_ROUTE = {
  order: ["fireworks/ultrafast", "particle-ai/us/fast"],
  allow_fallbacks: false,
};
/** After a request that got no answer: the same two, the other one first. */
const FAST_ROUTE_TURNED = { ...FAST_ROUTE, order: FAST_ROUTE.order.toReversed() };

/**
 * The model a request really uses: with "Faster" on, the moving alias stands for the tested
 * version. Callers resolve it before they read limits, prices or the name, so those all describe
 * the model that answers. Kept as chosen when the catalog does not list the version; the request
 * still names it (withFastRoute) and goes to the normal route if OpenRouter has dropped it.
 */
export function modelInUse<T extends Model<Api>>(
  model: T,
  models: readonly T[],
  enabled: boolean | undefined,
): T {
  if (!enabled || model.provider !== FAST_ROUTE_MODEL.provider || model.id !== FAST_ROUTE_ALIAS)
    return model;
  return (
    models.find(
      (entry) => entry.provider === FAST_ROUTE_MODEL.provider && entry.id === FAST_ROUTE_MODEL.id,
    ) ?? model
  );
}

/**
 * The model list keeps the alias as its own choice, under its own id, but with the facts of the
 * version it stands for and that version in its name.
 */
export function listedModel<T extends Model<Api>>(
  model: T,
  models: readonly T[],
  enabled: boolean | undefined,
): T {
  const used = modelInUse(model, models, enabled);
  if (used === model) return model;
  const version = used.name.slice(used.name.indexOf(": ") + 1).trim();
  return { ...used, id: model.id, name: `${model.name} (${version})` };
}

/** How long a failure of the fast providers sends requests straight to the normal route. */
const REST_MS = 5 * 60_000;

/**
 * Remembers that the fast providers could not answer, so that not every request tries twice.
 * Shared by all requests of the app: a runtime is rebuilt whenever a key or the catalog changes.
 */
export class FastRouteHealth {
  private restingUntil = 0;
  constructor(private readonly now: () => number = () => performance.now()) {}
  get resting(): boolean {
    return this.now() < this.restingUntil;
  }
  failed(): void {
    this.restingUntil = this.now() + REST_MS;
  }
}

/** Travels with the request options, through every wrapper between a reply and its provider. */
const NORMAL_ROUTE = Symbol("normalRoute");
const START = Symbol("start");
/** The second fast provider first, or no fast one at all because neither gave an answer. */
type RouteStart = "turned" | "normal";
interface RouteReport {
  [NORMAL_ROUTE]?: () => void;
  [START]?: RouteStart;
}

/** Asks to be told when a request uses the normal route because the fast one could not answer. */
export function reportNormalRoute<T extends object>(
  options: T,
  report: () => void,
  start?: RouteStart,
): T {
  return Object.assign(options, { [NORMAL_ROUTE]: report, [START]: start });
}

/**
 * Tries the fast route first for every text request to its model: replies, summaries and helper
 * calls alike, since all of them can carry the conversation. The switch is read per request, so
 * turning it off ends the route with the next one; while it is off the model passes through
 * untouched. The normal route is the model exactly as it was asked for.
 */
export function withFastRoute(
  provider: Provider,
  enabled: () => boolean,
  health: FastRouteHealth,
  used?: () => void,
): Provider {
  if (provider.id !== FAST_ROUTE_MODEL.provider) return provider;
  const routed = <T extends Model<Api>>(model: T, turned: boolean): T => {
    const used = modelInUse<Model<Api>>(model, provider.getModels(), true);
    return {
      ...model,
      ...used,
      id: FAST_ROUTE_MODEL.id,
      compat: { ...used.compat, openRouterRouting: turned ? FAST_ROUTE_TURNED : FAST_ROUTE },
    };
  };
  const send = <T extends Model<Api>, O extends StreamOptions>(
    model: T,
    options: O | undefined,
    open: (model: T, options: O | undefined) => AssistantMessageEventStream,
  ): AssistantMessageEventStream => {
    if (!isFastRouteModel(model) || !enabled()) return open(model, options);
    const asked = options as (O & RouteReport) | undefined;
    const report = asked?.[NORMAL_ROUTE];
    if (asked?.[START] === "normal") health.failed();
    if (health.resting) {
      report?.();
      return open(model, options);
    }
    try {
      used?.();
    } catch {
      // Telling the user about the route must not cost them the reply; the next request tries again.
    }
    return fastFirst(model, options, {
      fast: (options) => open(routed(model, asked?.[START] === "turned"), options),
      normal: () => {
        health.failed();
        report?.();
        return open(model, options);
      },
    });
  };
  return {
    ...provider,
    stream: (model, context, options) =>
      send(model, options, (model, options) => provider.stream(model, context, options)),
    streamSimple: (model, context, options) =>
      send(model, options, (model, options) => provider.streamSimple(model, context, options)),
  };
}

/**
 * One request over the fast route and, if its providers fail before any output or tool call has
 * arrived, once more over the normal one. After the first output the response stays with the
 * provider that began it: repeating it could show text twice or run a tool call twice.
 */
function fastFirst<O extends StreamOptions>(
  model: Model<Api>,
  options: O | undefined,
  route: {
    fast(options: O): AssistantMessageEventStream;
    normal(): AssistantMessageEventStream;
  },
): AssistantMessageEventStream {
  const output = createAssistantMessageEventStream();
  const signal = options?.signal;
  let response: { value: ProviderResponse; model: Model<Api> } | undefined;
  let started = false;
  const forward = async (stream: AssistantMessageEventStream) => {
    for await (const event of stream) {
      if (event.type === "start") {
        if (started) continue;
        started = true;
      }
      output.push(event);
    }
    // A stream may end with a result and no closing event.
    output.end(await stream.result());
  };
  const pump = async () => {
    let observed = false;
    /** Block starts without content yet; the normal route would announce the same blocks again. */
    const held: AssistantMessageEvent[] = [];
    let ended: AssistantMessageEvent | undefined;
    let error: unknown;
    try {
      const stream = route.fast({
        ...options,
        // An error response is passed on only when it is the final one: the caller reads the
        // status and the wait it asks for as those of the whole request.
        onResponse: async (value: ProviderResponse, used: Model<Api>) => {
          response = { value, model: used };
          if (value.status < 400) await options?.onResponse?.(value, used);
        },
      } as O);
      for await (const event of stream) {
        if (event.type === "error") {
          ended = event;
          break;
        }
        if (event.type === "start") {
          started = true;
          output.push(event);
          continue;
        }
        observed ||=
          event.type === "done" ||
          event.type === "toolcall_start" ||
          event.type === "toolcall_end" ||
          ("delta" in event && event.delta.length > 0) ||
          hasOutput(event.partial);
        held.push(event);
        if (observed) for (const event of held.splice(0)) output.push(event);
      }
      if (!ended) {
        output.end(await stream.result());
        return;
      }
      if (ended.type === "error") {
        observed ||= hasOutput(ended.error);
        error = ended.error.errorMessage;
        if (ended.reason === "aborted") observed = true;
      }
    } catch (caught) {
      error = caught;
    }
    if (!observed && !signal?.aborted) {
      const failure = classified(error, response?.value.status);
      // OpenRouter answered and the connection then ended without a word: that is the provider
      // behind it. Without any response it is this computer's network, on either route.
      const silent = failure.code === "network" && response !== undefined;
      if (isRouteFailure(failure) || silent) {
        await forward(route.normal());
        return;
      }
    }
    if (response && response.value.status >= 400)
      await options?.onResponse?.(response.value, response.model);
    for (const event of held) output.push(event);
    output.push(
      ended ?? {
        type: "error",
        reason: signal?.aborted ? "aborted" : "error",
        error: failed(model, signal?.aborted ? { name: "AbortError" } : error),
      },
    );
  };
  void pump()
    .catch((error: unknown) => {
      output.push({ type: "error", reason: "error", error: failed(model, error) });
    })
    .finally(() => output.end());
  return output;
}
