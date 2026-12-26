/*
 * An approval card in conversation mode: what is read out about it, and what the live island shows.
 * What cannot be said in full and truthfully is not read out.
 */
import { approvalFactText, connectorToolLabel, toolDisplayName } from "@pibot/client-core";
import {
  type Approval,
  computerCardText,
  type IslandRule,
  islandRule,
  narrowestComputerAnswer,
  spokenBasis,
} from "@pibot/protocol";
import type { useT } from "@pibot/renderer-kit";
import { VOICE_SPEAK_MAX_CHARS } from "../../../shared/voice.ts";
import { safeToSay } from "./conversation-text.ts";

export interface ApprovalAsk {
  id: string;
  /** The card as it was put to them; the answer is void if anything in it has changed. */
  read: string;
  line: string;
  /** What a yes would do, whole, as shown on the live island; absent when that cannot be. */
  text?: string;
  /** Allowing it on the island takes a second click. */
  risky: boolean;
  /** All of it was put into the line. */
  told: boolean;
}

/** Notes of the cards for looking at files (`personalFileText`, `broadListingText` and the like). */
const ABOUT_REMEMBERING =
  /^(?:只允许这一次的话，|If you allow it once, |这一项每次都会问，|This is asked every time |记住授权的实际范围|Actual scope of remembered permission|注意：.*记住它|Note: .*Remembering it )/;

type Why = Extract<IslandRule, { where: "window" }>["why"];

/** Cut short, hidden, or with characters that change how a text looks. */
const NOT_WHOLE = /…|\.\.\.$|\[REDACTED\]|\[密钥 |\p{Cf}/u;

function contentOf(
  approval: Approval,
  language: "zh" | "en",
  draft: string | undefined,
  t: ReturnType<typeof useT>,
) {
  if (approval.computer) return computerCardText(approval)?.[language];
  const shown = approval.localized?.[language];
  const { title, facts } = shown ?? approval;
  const lead = shown?.lead;
  const parts = [title.replace(/[?？]$/u, "")];
  if (approval.command && !title.includes(approval.command)) parts.push(approval.command);
  if (approval.draft && approval.draft.operation !== "calendar_create") {
    if (draft === undefined) return undefined;
    const { connectorName, target, tool, identity } = approval.draft;
    const label = connectorToolLabel({ tool }, language, t);
    parts.push(
      ...(connectorName ? [connectorName] : []),
      label === tool ? toolDisplayName(tool, t) : label,
      identity === "user" ? t("draft.userNote") : t("draft.bot"),
      `${t("draft.target")} ${target}`,
      draft,
    );
  }
  const looks = /^(?:read_file|list_dir)$/.test(approval.category) && !approval.action;
  // An outward step's fixed sentence lists every kind there is; its title names the button.
  if (approval.outward && !approval.outward.asked) parts.push(t("voice.conversation.say.notYours"));
  else if (lead) parts.push(lead);
  for (const fact of facts) {
    if (fact.value === approval.command) continue;
    // What remembering would mean: the yes on the island is for this once.
    if (looks && fact.kind === "warning" && ABOUT_REMEMBERING.test(fact.value)) continue;
    const value = approvalFactText(fact, t);
    const label =
      fact.label ??
      (fact.kind === "warning" && !fact.labelKey
        ? undefined
        : t(`facts.${fact.labelKey ?? fact.kind}`));
    parts.push(label ? `${label} ${value}` : value);
  }
  for (const { label, value } of approval.outward?.fields ?? [])
    parts.push(`${label ?? t("facts.filled")} ${value}`);
  // The warning the card shows on top of itself.
  const source = approval.afterUntrustedSource;
  if (source) parts.push(t("approval.afterUntrusted", { source }));
  return parts.join(language === "zh" ? "，" : ", ");
}

export function approvalAsk(
  approval: Approval,
  options: {
    t: ReturnType<typeof useT>;
    language: "zh" | "en";
    botName: string;
    /** The text of a message to be sent, which the card itself does not carry. */
    draft?: string | undefined;
    /** The voice would leave something out of it. */
    gaps?: boolean;
  },
): ApprovalAsk {
  const { t, language, botName: bot } = options;
  const rule = islandRule(approval);
  const base = {
    id: approval.id,
    read: spokenBasis(approval),
    risky: rule.where === "island" && rule.risky,
  };
  const untold = (why: Why, shown?: string): ApprovalAsk => ({
    ...base,
    ...(shown ? { text: shown } : {}),
    line: t(`voice.conversation.say.click.${why}`, { bot }),
    told: false,
  });
  // The same time to listen: a Chinese character takes about as long as two Latin letters.
  const most = language === "zh" ? VOICE_SPEAK_MAX_CHARS / 2 : VOICE_SPEAK_MAX_CHARS;
  if (rule.where === "window") {
    // Not said, but short enough to be read on the island, where it takes two clicks.
    const shown = approval.command ? contentOf(approval, language, undefined, t) : undefined;
    return shown && shown.length <= most && !NOT_WHOLE.test(shown) && safeToSay(shown, true)
      ? { ...untold(rule.why, shown), risky: true }
      : untold(rule.why);
  }
  if (approval.computer && !narrowestComputerAnswer(approval)) return untold("choice");
  const text = contentOf(approval, language, options.draft, t);
  if (!text) return untold(approval.computer ? "choice" : "long");
  const line = t("voice.conversation.say.ask", { bot, text });
  // Whom it goes to is said in full, an address too.
  if (NOT_WHOLE.test(text) || !safeToSay(text, true) || line.length > most) return untold("long");
  return options.gaps ? untold("long", text) : { ...base, line, text, told: true };
}
