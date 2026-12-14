import { hostPlatform, useNavigation, useT } from "@pibot/renderer-kit";
import { Button, SegmentedControl } from "@pibot/ui";
import styles from "../agents/agents.module.css";

export function RunModeControl({
  unisolated,
  strict,
  disabled,
  change,
}: {
  unisolated: boolean;
  strict: boolean;
  disabled?: boolean;
  change(value: boolean): void;
}) {
  const t = useT();
  const windows = hostPlatform() === "win32";
  const { openSettings } = useNavigation();
  return (
    <>
      <SegmentedControl
        label={t("externalAgents.create.run")}
        value={unisolated ? "unisolated" : windows ? "" : "sandbox"}
        disabled={disabled}
        options={[
          { value: "sandbox", label: t("externalAgents.create.modeSandbox"), disabled: windows },
          {
            value: "unisolated",
            label: t("externalAgents.create.modeWindows"),
            disabled: strict,
          },
        ]}
        onValueChange={(value) => change(value === "unisolated")}
      />
      {strict && (
        <div className={styles.stack}>
          <p className={styles.note}>{t("externalAgents.unisolated.strict")}</p>
          <Button
            variant="ghost"
            onClick={() => openSettings("permissions", "permissions-advanced")}
          >
            {t("externalAgents.unisolated.openSettings")}
          </Button>
        </div>
      )}
    </>
  );
}
