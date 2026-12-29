import { useEffect, useRef } from "react";
import { type LinkState, useMobileSelector } from "../../runtime/context.tsx";

/** Only chats need to reconcile after a successful replay. A new peer or full resync already
 * reloads them. Also cover a kept peer becoming interactive again without a transport change. */
export function useChatRecovery(link: LinkState, recover: () => void) {
  const recovery = useMobileSelector((s) => s.chatRecovery);
  const previous = useRef({ link, recovery });
  useEffect(() => {
    const last = previous.current;
    previous.current = { link, recovery };
    if (
      link.peer &&
      link.status === "online" &&
      link.selectedId === last.link.selectedId &&
      link.peer === last.link.peer &&
      link.refreshVersion === last.link.refreshVersion &&
      (last.link.status !== "online" || recovery !== last.recovery)
    )
      recover();
  }, [link, recovery, recover]);
}
