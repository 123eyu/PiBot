import type { RoutinePatch } from "@pibot/protocol";
import { type ShellDialog, useNavigation } from "@pibot/renderer-kit";
import { useCallback } from "react";

export interface RoutineOverlay {
  key: string;
  id?: string;
  botId?: string;
  /** New-task prefill, e.g. 「做成调度任务」 from a skill. */
  initial?: RoutinePrefill;
  /** Open directly into the delete confirmation for an existing routine. */
  confirmDelete?: boolean;
}
export interface RoutinePrefill {
  name?: string;
  instructions?: string;
  /** Omitted: the editor's default schedule (every day at 08:30). */
  triggers?: RoutinePatch["triggers"];
  notify?: RoutinePatch["notify"];
  /** A check-first check; a web check may come with an empty URL for the person to fill. */
  check?: RoutinePatch["check"];
}

const owner = "routines";
type Dialog = ShellDialog & { state: Omit<RoutineOverlay, "key"> };
const isRoutineDialog = (dialog: ShellDialog | undefined): dialog is Dialog =>
  dialog?.owner === owner;

/** The routines page and task editor, on top of the shell's generic page/dialog/revision API. */
export function useRoutineNavigation() {
  const { openPage, dialog, showDialog, closeDialog, revisions, bumpRevision } = useNavigation();
  const openRoutines = useCallback(
    (
      routineId?: string,
      botId?: string,
      initial?: RoutinePrefill,
      options?: { confirmDelete?: boolean },
    ) => {
      if (!routineId) {
        openPage("routines");
        return;
      }
      const id = routineId === "new" ? undefined : routineId;
      const confirmDelete = id ? options?.confirmDelete : undefined;
      // Repeated requests for the same task keep its draft and the original focus owner.
      showDialog((current) =>
        isRoutineDialog(current) &&
        current.state.id === id &&
        (id !== undefined || current.state.botId === botId) &&
        !initial &&
        !confirmDelete
          ? current
          : {
              owner,
              key: crypto.randomUUID(),
              state: {
                id,
                botId,
                ...(initial && !id ? { initial } : {}),
                ...(confirmDelete ? { confirmDelete } : {}),
              },
            },
      );
    },
    [openPage, showDialog],
  );
  const routinesChanged = useCallback(() => bumpRevision(owner), [bumpRevision]);
  const routineOverlay: RoutineOverlay | undefined = isRoutineDialog(dialog)
    ? { key: dialog.key, ...dialog.state }
    : undefined;
  return {
    openRoutines,
    routineOverlay,
    closeRoutineDialog: closeDialog,
    routineRevision: revisions[owner] ?? 0,
    routinesChanged,
  };
}
