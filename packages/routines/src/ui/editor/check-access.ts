import type { RoutineCheck } from "@pibot/protocol";
import type { CheckAccessCard } from "./CheckAccessConfirmModal.tsx";

/** The check with the person's answer to its access card (the brain re-judges it on save). */
export function withCheckAccess(check: RoutineCheck, card: CheckAccessCard): RoutineCheck {
  if (check.kind === "command") return check;
  const kept = check.access?.url === check.url && check.access.origin === card.origin;
  return {
    ...check,
    access: {
      url: check.url,
      origin: card.origin,
      local: card.local || (kept && !!check.access?.local),
      background: card.background || (kept && !!check.access?.background),
    },
  };
}
