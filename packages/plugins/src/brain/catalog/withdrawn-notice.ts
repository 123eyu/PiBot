import type { WithdrawnApp } from "./connector-catalog.ts";

/** One system notification: what was stopped, why, and what the person can do. */
export function withdrawnNotice(apps: readonly WithdrawnApp[], language: "zh" | "en") {
  const zh = language === "zh";
  const [only] = apps;
  if (only && apps.length === 1) {
    const reason = only.reason[language].trim().replace(/[。.]+$/u, "");
    return zh
      ? `「${only.name.zh}」已停用：${reason}。${only.fixed ? "修好的版本已经有了，在「连接」里更新。" : "可以在「连接」里查看或删除。"}`
      : `${only.name.en} was turned off: ${reason}. ${only.fixed ? "A fixed version is ready; update it in Connections." : "See or remove it in Connections."}`;
  }
  const names = apps.map((app) => app.name[language]);
  return zh
    ? `${names.map((name) => `「${name}」`).join("、")}已停用，因为这些版本有问题。原因和更新在「连接」里。`
    : `${names.join(", ")} were turned off because of a problem in those versions. See why, and any updates, in Connections.`;
}
