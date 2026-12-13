import type { BuiltinRoleView } from "@pibot/protocol";
import { hostPlatform, useNavigation, useT } from "@pibot/renderer-kit";
import { Button, Icon, OneLineText } from "@pibot/ui";
import { useState } from "react";
import styles from "./builtin.module.css";

interface PlainPermItem {
  id: string;
  title: string;
  subtitle: string;
  locked?: boolean;
}

export interface PlainPermissionGroups {
  auto: PlainPermItem[];
  ask: PlainPermItem[];
  never: PlainPermItem[];
}

export function parseNormLines(norms: string): string[] {
  return norms
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)、])\s*/, "").trim())
    .filter(Boolean);
}

/** Translates a role's permission overrides into plain-language groups for the confirmation sub-page. */
export function buildPlainPermissions(
  role: Pick<BuiltinRoleView, "id" | "permissionOverrides"> | "custom",
  t: ReturnType<typeof useT>,
  platform = hostPlatform(),
): PlainPermissionGroups {
  const overrides = role === "custom" ? {} : role.permissionOverrides;
  const win = platform === "win32";
  const auto: PlainPermItem[] = [
    {
      id: "workspace",
      title: t("builtin.role.permWorkspaceTitle"),
      subtitle: t("builtin.role.permWorkspaceSub"),
    },
  ];
  const ask: PlainPermItem[] = [];
  const never: PlainPermItem[] = [];

  // Web browsing
  const web = overrides.web;
  if (web === "never") {
    never.push({
      id: "web",
      title: t("builtin.role.permWebNeverTitle"),
      subtitle: t("builtin.role.permWebNeverSub"),
    });
  } else if (web === "ask") {
    ask.push({
      id: "web",
      title: t("builtin.role.permWebAskTitle"),
      subtitle: t("builtin.role.permWebAskSub"),
    });
  } else {
    auto.push({
      id: "web",
      title: t("builtin.role.permWebAutoTitle"),
      subtitle: t("builtin.role.permWebAutoSub"),
    });
  }

  // Send out
  const sendOut = overrides.send_out ?? "ask";
  if (sendOut === "never") {
    never.push({
      id: "send_out",
      title: t("builtin.role.permSendNeverTitle"),
      subtitle: t("builtin.role.permSendNeverSub"),
    });
  } else {
    ask.push({
      id: "send_out",
      title: t("builtin.role.permSendAskTitle"),
      subtitle: t("builtin.role.permSendAskSub"),
    });
  }

  // Connected apps
  const connector = overrides.connector ?? "ask";
  if (connector === "never") {
    never.push({
      id: "connector",
      title: t("builtin.role.permConnectorNeverTitle"),
      subtitle: t("builtin.role.permConnectorNeverSub"),
    });
  } else {
    ask.push({
      id: "connector",
      title: t("builtin.role.permConnectorAskTitle"),
      subtitle: t("builtin.role.permConnectorAskSub"),
    });
  }

  // Reading files outside workspace always asks by default
  ask.push({
    id: "outside_read",
    title: t("builtin.role.permOutsideReadTitle"),
    subtitle: t("builtin.role.permOutsideReadSub"),
  });

  // Commands (Windows never auto-runs commands because there is no command sandbox)
  const cmd = overrides.run_command ?? "ask";
  if (cmd === "never") {
    never.push({
      id: "run_command",
      title: t("builtin.role.permCmdNeverTitle"),
      subtitle: t("builtin.role.permCmdNeverSub"),
    });
  } else if (cmd === "always" && !win) {
    auto.push({
      id: "run_command",
      title: t("builtin.role.permCmdAutoTitle"),
      subtitle: t("builtin.role.permCmdAutoSub"),
    });
  } else {
    ask.push({
      id: "run_command",
      title: t("builtin.role.permCmdAskTitle"),
      subtitle: t(win ? "builtin.role.permCmdAskWinSub" : "builtin.role.permCmdAskSub"),
    });
  }

  // Computer use
  const computer = overrides.computer ?? "never";
  if (computer === "never") {
    never.push({
      id: "computer",
      title: t("builtin.role.permComputerNeverTitle"),
      subtitle: t("builtin.role.permComputerNeverSub"),
    });
  } else {
    ask.push({
      id: "computer",
      title: t("builtin.role.permComputerAskTitle"),
      subtitle: t("builtin.role.permComputerAskSub"),
    });
  }

  // Hard guardrail (always shown with a lock icon)
  never.push({
    id: "hard_limit",
    title: t(
      role !== "custom" && role.id === "finance-assistant"
        ? "builtin.role.permHardLimitFinance"
        : "builtin.role.permHardLimitDefault",
    ),
    subtitle: t("builtin.role.permHardLimitSub"),
    locked: true,
  });

  return { auto, ask, never };
}

export function plainPermissionSummary(
  role: Pick<BuiltinRoleView, "permissionOverrides">,
  t: ReturnType<typeof useT>,
  platform = hostPlatform(),
): string {
  const parts: string[] = [];
  if (role.permissionOverrides.send_out !== "never") {
    parts.push(t("builtin.role.canSummarySendAsk"));
  }
  const cmd = role.permissionOverrides.run_command;
  if (cmd === "never") {
    parts.push(t("builtin.role.canSummaryCmdNever"));
  } else if (cmd === "always" && platform !== "win32") {
    parts.push(t("builtin.role.canSummaryCmdAuto"));
  } else {
    parts.push(t("builtin.role.canSummaryCmdAsk"));
  }
  parts.push(t("builtin.role.canSummaryLater"));
  return parts.join(" · ");
}

export function RolePermissionsSubPage({
  target,
  backLabel,
  onBack,
  onEditPermissions,
}: {
  target: BuiltinRoleView | "custom";
  backLabel: string;
  onBack(): void;
  onEditPermissions?(): void;
}) {
  const t = useT();
  const { openSettings } = useNavigation();
  const platform = hostPlatform();
  const groups = buildPlainPermissions(target, t, platform);
  const handleEdit = () => {
    if (onEditPermissions) onEditPermissions();
    else openSettings("permissions");
  };

  return (
    <div className={styles.subPage}>
      <div className={styles.subHeader}>
        <button type="button" className={styles.backLink} onClick={onBack}>
          <Icon name="back" size={14} />
          <OneLineText>{backLabel}</OneLineText>
        </button>
        <h2 className={styles.subTitle}>{t("builtin.role.permissions")}</h2>
        <span className={styles.subSpacer} aria-hidden="true" />
      </div>

      <p className={styles.note}>
        {target === "custom"
          ? t("builtin.role.permissionsSubIntroCustom")
          : t("builtin.role.permissionsSubIntro", { role: target.name })}
      </p>

      <div className={styles.permSection}>
        <h3 className={styles.permSectionTitle}>{t("builtin.role.permGroupAuto")}</h3>
        <div className={styles.groupedCard}>
          {groups.auto.map((item) => (
            <div key={item.id} className={styles.permItemRow}>
              <span className={styles.permBadge} data-kind="ok" aria-hidden="true">
                <Icon name="check" size={12} />
              </span>
              <span className={styles.permItemText}>
                <strong>{item.title}</strong>
                <span>{item.subtitle}</span>
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className={styles.permSection}>
        <h3 className={styles.permSectionTitle}>{t("builtin.role.permGroupAsk")}</h3>
        <div className={styles.groupedCard}>
          {groups.ask.map((item) => (
            <div key={item.id} className={styles.permItemRow}>
              <span className={styles.permBadge} data-kind="ask" aria-hidden="true">
                <Icon name="info" size={12} />
              </span>
              <span className={styles.permItemText}>
                <strong>{item.title}</strong>
                <span>{item.subtitle}</span>
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className={styles.permSection}>
        <h3 className={styles.permSectionTitle}>{t("builtin.role.permGroupNever")}</h3>
        <div className={styles.groupedCard}>
          {groups.never.map((item) => (
            <div key={item.id} className={styles.permItemRow}>
              <span
                className={styles.permBadge}
                data-kind={item.locked ? "lock" : "never"}
                aria-hidden="true"
              >
                <Icon name={item.locked ? "lock" : "close"} size={12} />
              </span>
              <span className={styles.permItemText}>
                <strong>{item.title}</strong>
                <span>{item.subtitle}</span>
              </span>
            </div>
          ))}
        </div>
      </div>

      <div className={styles.subFooter}>
        <p className={styles.note}>
          {t(
            platform === "win32"
              ? "builtin.role.permissionsNote.win32"
              : "builtin.role.permissionsNote",
          )}
        </p>
        <Button variant="secondary" onClick={handleEdit}>
          <OneLineText>{t("builtin.role.editPermissions")}</OneLineText>
        </Button>
      </div>
    </div>
  );
}

export function RoleSkillsSubPage({
  role,
  backLabel,
  onBack,
}: {
  role: BuiltinRoleView;
  backLabel: string;
  onBack(): void;
}) {
  const t = useT();
  return (
    <div className={styles.subPage}>
      <div className={styles.subHeader}>
        <button type="button" className={styles.backLink} onClick={onBack}>
          <Icon name="back" size={14} />
          <OneLineText>{backLabel}</OneLineText>
        </button>
        <h2 className={styles.subTitle}>
          {role.skills.length
            ? t("builtin.role.skills", { count: role.skills.length })
            : t("builtin.role.noSkills")}
        </h2>
        <span className={styles.subSpacer} aria-hidden="true" />
      </div>

      <p className={styles.note}>{t("builtin.role.skillsSubIntro")}</p>

      {role.skills.length > 0 ? (
        <div className={styles.groupedCard}>
          {role.skills.map((skill) => (
            <div key={skill.id} className={styles.permItemRow}>
              <span className={styles.permBadge} data-kind="ok" aria-hidden="true">
                <Icon name="check" size={12} />
              </span>
              <span className={styles.permItemText}>
                <strong>
                  {skill.name}
                  {skill.scripts > 0 && ` · ${t("builtin.role.scripts", { count: skill.scripts })}`}
                </strong>
                <span>{skill.description}</span>
              </span>
            </div>
          ))}
        </div>
      ) : (
        <p className={styles.note}>{t("builtin.role.noSkills")}</p>
      )}

      <p className={styles.note}>{t("builtin.role.skillsLocalOnly")}</p>
    </div>
  );
}

export function RoleNormsSubPage({
  role,
  backLabel,
  onBack,
}: {
  role: BuiltinRoleView;
  backLabel: string;
  onBack(): void;
}) {
  const t = useT();
  const [copied, setCopied] = useState(false);
  const lines = parseNormLines(role.norms).map((text, position) => ({
    num: position + 1,
    text,
    key: `${position + 1}:${text.slice(0, 32)}`,
  }));

  const copyAll = () => {
    void navigator.clipboard?.writeText(role.norms).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    });
  };

  return (
    <div className={styles.subPage}>
      <div className={styles.subHeader}>
        <button type="button" className={styles.backLink} onClick={onBack}>
          <Icon name="back" size={14} />
          <OneLineText>{backLabel}</OneLineText>
        </button>
        <h2 className={styles.subTitle}>{t("builtin.role.normsCount", { count: lines.length })}</h2>
        <span className={styles.subSpacer} aria-hidden="true" />
      </div>

      <p className={styles.note}>{t("builtin.role.normsSubIntro")}</p>

      <ol className={`${styles.groupedCard} ${styles.normsList}`}>
        {lines.map((item) => (
          <li key={item.key} className={styles.normRow}>
            <span className={styles.normIndex}>{item.num}</span>
            <span className={styles.normText}>{item.text}</span>
          </li>
        ))}
      </ol>

      <div className={styles.subCopyRow}>
        <Button variant="secondary" onClick={copyAll}>
          <Icon name={copied ? "check" : "copy"} size={14} />
          <OneLineText>{t(copied ? "builtin.role.copied" : "builtin.role.copyAll")}</OneLineText>
        </Button>
      </div>
    </div>
  );
}
