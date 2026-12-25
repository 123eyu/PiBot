import type { ComputerHandoffNotice } from "@pibot/protocol-base";

type Ask = NonNullable<ComputerHandoffNotice["ask"]>;
type UserStepKey =
  | "computerHandoff.islandTitle.user_step"
  | "computerHandoff.userStep.titleReason"
  | `computerHandoff.userStep.do.${Ask["need"]}`
  | "computerHandoff.userStep.next"
  | "computerHandoff.userStep.nextAuto";

/**
 * The three lines of a "needs you" card, from fixed templates plus the app name and the Bot's
 * own capped words: what happened, what to do, what the Bot does after. Chat, inbox, island and
 * the system notification all word it here, so they never disagree.
 */
export function userStepLines(
  ask: Ask | undefined,
  vars: { app: string; name: string },
  t: (key: UserStepKey, values: Record<string, string>) => string,
) {
  const need = ask?.need ?? "other";
  return {
    title: ask?.reason
      ? t("computerHandoff.userStep.titleReason", { ...vars, reason: ask.reason })
      : t("computerHandoff.islandTitle.user_step", vars),
    todo: t(`computerHandoff.userStep.do.${need}`, vars),
    after: ask?.next
      ? t("computerHandoff.userStep.next", { ...vars, next: ask.next })
      : t("computerHandoff.userStep.nextAuto", vars),
  };
}
