import { routineCheckSummaryText } from "@pibot/client-core";
import type { createTranslator, Language } from "@pibot/i18n";
import type { Routine } from "@pibot/protocol";
import { appTriggerText } from "../triggers/app-trigger-text.ts";
import { cronText } from "../triggers/cron.ts";
import { onceText } from "../triggers/once.ts";

/** Compact history stays plain text; strip presentation syntax without enabling HTML or links. */
export function routineSummary(text: string): string {
  return text
    .replace(/```[^\n]*\n?|```|~~~[^\n]*\n?|~~~/gu, "")
    .replace(/!?(\[([^\]\n]*)\])\([^\n)]*\)/gu, "$2")
    .replace(/(^|\n)\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gu, "$1")
    .replace(/(\*\*|__|~~|`)([^\n]+?)\1/gu, "$2")
    .replace(/(?<!\w)([*_])([^\n]+?)\1(?!\w)/gu, "$2")
    .trim();
}

/** Single-line summary of a routine's check-first schedule and/or triggers (works when triggers is []). */
export function routineScheduleSummary(
  routine: Pick<Routine, "check" | "triggers">,
  language: Language,
  t: ReturnType<typeof createTranslator>,
): string {
  const parts: string[] = [];
  if (routine.check) parts.push(routineCheckSummaryText(routine.check, t));
  for (const trigger of routine.triggers) {
    if (trigger.config.kind === "cron") {
      parts.push(cronText(trigger.config.expr, trigger.config.timezone, language));
    } else if (trigger.config.kind === "once") {
      parts.push(
        `${t("routines.once")} · ${onceText(trigger.config.at, trigger.config.timezone, language)}`,
      );
    } else if (trigger.config.kind === "folder") {
      parts.push(`${t("routines.onChange")} · ${trigger.config.path}`);
    } else {
      const text = appTriggerText(trigger.config, t);
      if (text) parts.push(text);
    }
  }
  return parts.join(" / ");
}
