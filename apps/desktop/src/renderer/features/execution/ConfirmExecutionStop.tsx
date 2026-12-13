import { useT } from "@pibot/renderer-kit";
import { StopConfirmation } from "@pibot/ui";
import type { ComponentProps } from "react";

export function ConfirmExecutionStop({
  task,
  ...props
}: Pick<ComponentProps<typeof StopConfirmation>, "trigger" | "onStop"> & { task?: boolean }) {
  const t = useT();
  return (
    <StopConfirmation
      {...props}
      title={t(task ? "execution.confirmStopTask" : "background.confirmStop")}
      consequence={t(task ? "execution.stopTaskConsequence" : "background.stopConsequence")}
      keepLabel={t("background.keepRunning")}
      stopLabel={t("background.stop")}
    />
  );
}
