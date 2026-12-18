import type { RoutineCheckNoiseSuggestion } from "@pibot/protocol";
import { useRpc, useSettings } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useRoutineAction } from "../shell/remote.ts";
import styles from "../shell/routines.module.css";

/**
 * Plain-language suggestion shown after a web check reports 1–2 line changes 3 times in a row.
 * Button order keeps the non-committal choice ("Keep watching") on the left and the primary
 * action ("Ignore this line") on the right.
 */
export function CheckNoiseStrip({
  routineId,
  suggestion,
  disabled = false,
  onDone,
}: {
  routineId: string;
  suggestion: RoutineCheckNoiseSuggestion;
  disabled?: boolean;
  onDone?(): void;
}) {
  const { peer } = useRpc();
  const { t } = useSettings();
  const action = useRoutineAction();

  const resolve = (choice: "ignore" | "keep") => {
    if (!peer || disabled || action.disabled) return;
    void action
      .run(() => peer.call("routines.checkNoise.resolve", { id: routineId, action: choice }))
      .then((result) => {
        if (result) onDone?.();
      });
  };

  return (
    <div role="status" className={styles.checkNoiseStrip}>
      <p className={styles.checkNoiseText}>
        {t("routines.checkFirst.noiseSuggestion", { sample: suggestion.sample })}
      </p>
      <div className={styles.checkNoiseActions}>
        <Button
          variant="secondary"
          disabled={disabled || action.disabled}
          onClick={() => resolve("keep")}
        >
          {t("routines.checkFirst.noiseKeep")}
        </Button>
        <Button disabled={disabled || action.disabled} onClick={() => resolve("ignore")}>
          {t("routines.checkFirst.noiseIgnore")}
        </Button>
      </div>
      {action.error && (
        <p role="alert" className={styles.error}>
          {t(action.error)}
        </p>
      )}
    </div>
  );
}
