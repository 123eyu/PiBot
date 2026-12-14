import { Button } from "@pibot/ui";
import { Overlay } from "../../dialogs/Overlay.tsx";
import { useT } from "../../settings/context.ts";

export function FolderSensitivityConfirmation({
  name,
  close,
  confirm,
}: {
  name: string;
  close(): void;
  confirm(): void;
}) {
  const t = useT();
  return (
    <Overlay
      icon="folder"
      tone="amber"
      title={t("folders.clearSensitive", { name })}
      close={close}
      footer={
        <>
          <Button data-dialog-initial-focus variant="secondary" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button onClick={confirm}>{t("folders.clearSensitiveButton")}</Button>
        </>
      }
    >
      <p>{t("folders.clearSensitiveHint")}</p>
    </Overlay>
  );
}
