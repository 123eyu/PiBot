import type { createTranslator } from "@pibot/i18n";

/** Planner shorthand has a reader-facing label; a supplied description always takes precedence. */
export function groupAcceptanceLabel(
  item: { id: string; label?: string; programCheck?: { relativeFile: string | null } },
  t: ReturnType<typeof createTranslator>,
) {
  const label =
    item.label ??
    (item.programCheck
      ? t("group.collaboration.programCheck")
      : item.id === "verdict"
        ? t("group.collaboration.reviewVerdict")
        : item.id);
  return item.programCheck?.relativeFile ? `${label} · ${item.programCheck.relativeFile}` : label;
}
