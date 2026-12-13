import type { Routine } from "@pibot/protocol";
import { useRpc, useSettings } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useState } from "react";
import { useRoutineAction } from "../shell/remote.ts";
import styles from "../shell/routines.module.css";
import { type CheckAccessCard, CheckAccessConfirmModal } from "./CheckAccessConfirmModal.tsx";

/**
 * "Allow reading…" on a check's failure notice: the routine's site became "ask every time", or its
 * address is on the local network. The card is judged afresh from the saved check; once allowed,
 * the answer is saved with the routine and the check runs again right away.
 */
export function CheckAccessAllowButton({
  routine,
  onDone,
}: {
  routine: Pick<Routine, "id" | "botId" | "check">;
  onDone?(): void;
}) {
  const { t } = useSettings();
  const { peer } = useRpc();
  const action = useRoutineAction();
  const [card, setCard] = useState<CheckAccessCard>();
  const [refusal, setRefusal] = useState<string>();
  const check = routine.check;
  if (!check || check.kind === "command") return null;

  const open = () => {
    if (!peer) return;
    setRefusal(undefined);
    void action.run(async () => {
      const needs = await peer.call("routines.checkAccess", {
        botId: routine.botId,
        routineId: routine.id,
        check,
      });
      if (needs.status === "confirm") setCard(needs);
      else if (needs.status === "refused")
        setRefusal(t(`routines.checkFirst.error.${needs.reason}`));
      // Nothing to answer any more (the site setting changed back): just check again.
      else await peer.call("routines.checkNow", { id: routine.id, wakeOnChange: true });
    });
  };

  const confirm = () => {
    if (!peer) return;
    void action
      .run(async () => {
        await peer.call("routines.checkAccess.grant", { id: routine.id });
        await peer.call("routines.checkNow", { id: routine.id, wakeOnChange: true });
        return true;
      })
      .then((done) => {
        if (!done) return;
        setCard(undefined);
        onDone?.();
      });
  };
  const failure = action.error ? t(action.error) : refusal;

  return (
    <>
      <Button disabled={action.disabled} onClick={open}>
        {t("routines.checkFirst.allowAccess")}
      </Button>
      {failure && !card && (
        <span role="alert" className={styles.error}>
          {failure}
        </span>
      )}
      {card && (
        <CheckAccessConfirmModal
          needs={card}
          busy={action.busy}
          {...(failure ? { error: failure } : {})}
          onConfirm={confirm}
          onCancel={() => setCard(undefined)}
        />
      )}
    </>
  );
}
