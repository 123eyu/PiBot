import { toolEffectClass } from "@pibot/agent";
import type { PreparedTool, ToolRunContext } from "../../../core/local-types.ts";
import type { LocalService } from "../../../local-service.ts";
import { composerKey } from "./browser-publish.ts";

/** What reaches nobody and is undone by the next step. */
const ORDINARY: ReadonlySet<string> = new Set([
  "browser_open",
  "browser_back",
  "browser_close",
  "browser_type",
  "browser_select",
  "browser_keys",
  "device_levels",
  "reveal_in_folder",
]);

/** How much is at stake with this call if the person's "um" was a "stop" after all. */
export function speechStep(local: LocalService, context: ToolRunContext, prepared: PreparedTool) {
  const { tool, input } = prepared.call;
  if (tool === "browser_click") {
    const browser = composerKey(local, context, "");
    const tab = prepared.browserPage?.tab;
    const { ref, target } = input as {
      ref?: string;
      target?: { role?: string; name?: string; text?: string };
    };
    const element = target ?? (ref ? local.browserComposer.named(browser, tab, ref) : undefined);
    if (!element) return "outward" as const;
    // A control named by its text alone may be a button.
    const role = element.role || "button";
    const name = element.name ?? (element as { text?: string }).text;
    const waiting = tab
      ? local.browserComposer.entries(`${browser}${tab}`)
      : local.browserComposer.anywhere(browser);
    return { press: { role, name }, wrote: waiting.length > 0 };
  }
  // Enter in a form submits it.
  return ORDINARY.has(tool) && toolEffectClass(tool, input) !== "external" ? "ordinary" : "outward";
}
