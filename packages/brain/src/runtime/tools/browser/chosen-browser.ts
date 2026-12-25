import type { LocalToolCall } from "@pibot/agent";
import { PERSON_BROWSER_NAMES, type PersonBrowser } from "@pibot/protocol-base";
import type { ToolRunContext } from "../../../core/local-types.ts";
import type { LocalService } from "../../../local-service.ts";

/**
 * Which of the person's browsers a conversation uses: the one they named, or the one its pages
 * went to. Only the browser's id, in memory; after a restart a conversation starts with the
 * default browser again.
 */
const choices = new WeakMap<object, Map<string, PersonBrowser>>();
const MAX_CONVERSATIONS = 256;

function place(local: LocalService, context: ToolRunContext) {
  let map = choices.get(local.deps.db);
  if (!map) {
    map = new Map();
    choices.set(local.deps.db, map);
  }
  const key = context.conversationId
    ? JSON.stringify([context.conversationId, context.threadId ?? null])
    : undefined;
  return { map, key };
}

export function chosenBrowser(
  local: LocalService,
  context: ToolRunContext,
): PersonBrowser | undefined {
  const { map, key } = place(local, context);
  return key ? map.get(key) : undefined;
}

/** `undefined` forgets the choice, so the next page goes to the default browser. */
export function chooseBrowser(
  local: LocalService,
  context: ToolRunContext,
  browser: PersonBrowser | undefined,
) {
  const { map, key } = place(local, context);
  if (!key) return;
  // Set again at the end: the conversation used longest ago makes room.
  map.delete(key);
  if (!browser) return;
  if (map.size >= MAX_CONVERSATIONS) map.delete(map.keys().next().value ?? "");
  map.set(key, browser);
}

/** A browser by its app ID on each platform, or by the name `open_app` takes. */
const APPS: readonly [RegExp, PersonBrowser][] = [
  [
    /^com\.google\.chrome$|^chrome\.exe$|^google-chrome|^(?:google )?chrome$|^谷歌浏览器$/,
    "chrome",
  ],
  [/^com\.microsoft\.edgemac$|^msedge\.exe$|^microsoft-edge|^(?:microsoft )?edge$/, "edge"],
  [
    /^org\.mozilla\.firefox$|^firefox(?:\.exe|_firefox|-esr)?(?:\.desktop)?$|^(?:mozilla )?firefox$|^火狐(?:浏览器)?$/,
    "firefox",
  ],
  [/^com\.brave\.browser$|^brave\.exe$|^brave-browser|^brave(?: browser)?$/, "brave"],
  [/^org\.chromium\.chromium$|^chromium(?:\.exe|-browser|_chromium)?(?:\.desktop)?$/, "chromium"],
  [/^com\.apple\.safari$|^safari(?:浏览器)?$/, "safari"],
  [/^com\.citrolabs\.ego|^ego lite$/, "ego"],
];

export function browserOfApp(app: unknown): PersonBrowser | undefined {
  if (typeof app !== "string") return undefined;
  const name = app.trim().toLowerCase();
  return APPS.find(([pattern]) => pattern.test(name))?.[1];
}

/** A browser opened with the computer tools is the one this conversation uses from then on. */
export function noteOpenedBrowser(
  local: LocalService,
  context: ToolRunContext,
  call: LocalToolCall,
) {
  let app: unknown;
  if (call.tool === "open_app") app = call.input.app;
  else if (call.tool === "ui_action" && Array.isArray(call.input.actions))
    app = call.input.actions.findLast(
      (step: { action?: unknown; app?: unknown } | null) =>
        step?.action === "open" && browserOfApp(step.app),
    )?.app;
  const browser = browserOfApp(app);
  if (browser) chooseBrowser(local, context, browser);
}

export const browserName = (browser: PersonBrowser) => PERSON_BROWSER_NAMES[browser];
