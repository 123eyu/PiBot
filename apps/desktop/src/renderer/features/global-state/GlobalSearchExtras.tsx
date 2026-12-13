import type { MethodResults } from "@pibot/protocol";
import { useNavigation, useRpc, useT } from "@pibot/renderer-kit";
import { useRoutineNavigation } from "@pibot/routines/ui";
import { Button, Icon, OneLineText } from "@pibot/ui";
import { useEffect, useState } from "react";

export function GlobalSearchExtras({ query, close }: { query: string; close(): void }) {
  const t = useT();
  const { peer } = useRpc();
  const { openSettings, openWorkspace, openAudit, openPage } = useNavigation();
  const { openRoutines } = useRoutineNavigation();
  const [inbox, setInbox] = useState<MethodResults["inbox.list"]>([]);
  const [routines, setRoutines] = useState<MethodResults["routines.list"]>([]);
  useEffect(() => {
    if (!peer) return;
    const lifetime = new AbortController();
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(5000)]);
    void peer.call("inbox.list", { limit: 50 }, { signal }).then(setInbox, () => {
      // Shortcuts and chat search remain available when the Inbox is still loading.
    });
    void peer.call("routines.list", { limit: 100 }, { signal }).then(setRoutines, () => {
      // The main routine page can surface the read failure itself.
    });
    return () => lifetime.abort();
  }, [peer]);
  const includes = (label: string) => label.toLocaleLowerCase().includes(query.toLocaleLowerCase());
  const shortcuts = [
    [t("settings.title"), () => openSettings("general")],
    [t("workspace.inbox"), () => openWorkspace({ name: "inbox" })],
    [t("activity.routines"), () => openRoutines()],
    [t("audit.title"), () => openAudit()],
    [t("workspace.connectApps"), () => openPage("connectors")],
  ] as const;
  const matches = shortcuts.filter(([title]) => includes(title));
  const routineMatches = query ? routines.filter((item) => includes(item.name)) : [];
  const pending = query
    ? inbox.flatMap((item) => {
        const title =
          item.kind === "approval"
            ? item.approval.title
            : item.kind === "personal_todo"
              ? item.todo.title
              : undefined;
        return title && includes(title) ? [{ cursor: item.cursor, title }] : [];
      })
    : [];
  function go(open: () => void) {
    close();
    open();
  }
  return (
    <>
      {!!matches.length && (
        <section aria-label={t("globalNotice.destinations")}>
          <h2>{t("globalNotice.destinations")}</h2>
          {matches.map(([title, open]) => (
            <Button key={title} variant="ghost" onClick={() => go(open)}>
              <Icon name="chevronRight" size={14} />
              <OneLineText>{title}</OneLineText>
            </Button>
          ))}
        </section>
      )}
      {!!pending.length && (
        <section aria-label={t("workspace.inbox")}>
          <h2>{t("workspace.inbox")}</h2>
          {pending.map(({ cursor, title }) => (
            <Button
              key={cursor}
              variant="ghost"
              onClick={() => go(() => openWorkspace({ name: "inbox", cursor }))}
            >
              <OneLineText>{title}</OneLineText>
            </Button>
          ))}
        </section>
      )}
      {!!routineMatches.length && (
        <section aria-label={t("activity.routines")}>
          <h2>{t("activity.routines")}</h2>
          {routineMatches.map(({ id, name }) => (
            <Button key={id} variant="ghost" onClick={() => go(() => openRoutines(id))}>
              <OneLineText>{name}</OneLineText>
            </Button>
          ))}
        </section>
      )}
    </>
  );
}
