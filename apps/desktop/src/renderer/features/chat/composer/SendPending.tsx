import { useT } from "@pibot/renderer-kit";
import { useEffect, useState } from "react";
import styles from "../chat.module.css";

export function SendPending({ pending }: { pending: boolean }) {
  const t = useT();
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    setVisible(false);
    if (!pending) return;
    const timer = setTimeout(() => setVisible(true), 1000);
    return () => clearTimeout(timer);
  }, [pending]);
  return pending && visible ? (
    <p className={styles.composerNotice} data-message-sending role="status">
      {t("messages.sending")}
    </p>
  ) : null;
}
