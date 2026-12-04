import type { createTranslator } from "@pibot/i18n";
import { type Approval, credentialSiteLabel, type RoutinePreauthInput } from "@pibot/protocol";

/**
 * The card's title and facts in the current UI language. brain writes both languages;
 * approvals created before that only have the text of the language they were made in.
 */
export function approvalText(approval: Approval, language: "zh" | "en") {
  return approval.localized?.[language] ?? { title: approval.title, facts: approval.facts };
}

/** Plain-language summary of the narrowed scope remembered when pre-authorizing a routine step. */
export function routinePreauthScopeText(
  operation: RoutinePreauthInput,
  t: ReturnType<typeof createTranslator>,
  providerName?: string,
): string {
  const { category, scope } = operation;
  if (scope.kind === "folder") {
    return t(category === "list_dir" ? "routines.scope.listFolder" : "routines.scope.readFolder", {
      path: scope.path,
    });
  }
  if (scope.kind === "workplace") {
    return t("routines.scope.writeFolder", { root: scope.root });
  }
  if (scope.kind === "programs") {
    const scriptFile = scope.programs
      .find((item) => item.startsWith("script-file:"))
      ?.slice("script-file:".length);
    if (scriptFile || scope.programs.some((item) => item.startsWith("script:"))) {
      return t("routines.scope.script", { script: scriptFile || "script" });
    }
    const programs = scope.programs.filter((item) => !item.startsWith("script-file:")).join(", ");
    return t("routines.scope.programs", { root: scope.root, programs });
  }
  if (scope.kind === "domain") {
    return t("routines.scope.domain", { domain: scope.domain });
  }
  if (scope.kind === "submit") {
    return t("routines.scope.submit", { domain: scope.domain });
  }
  if (scope.kind === "login") {
    return t("routines.scope.login", { site: credentialSiteLabel(scope.site) });
  }
  if (scope.kind === "paid_image") {
    return t("routines.scope.paidImage", {
      model: `${providerName || scope.provider} / ${scope.model}`,
    });
  }
  if (scope.kind === "apps") {
    return t("routines.scope.apps", { apps: scope.apps.join(", ") });
  }
  if (scope.kind === "connector") {
    return t("routines.scope.connector", { connector: scope.connectorId });
  }
  if (scope.kind === "send_target") {
    return t("routines.scope.sendTarget", { tool: scope.tool, target: scope.target });
  }
  return "";
}
