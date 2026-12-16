import { useEffect, useRef } from "react";
import { KeychainErrorCard } from "../KeychainErrorCard.tsx";
import { isKeychainErrorKey, isKeychainTimeoutKey } from "../keychain-error.ts";
import styles from "./setup.module.css";
import type { useTask } from "./use-task.ts";

export function TaskStatus({
  task,
}: {
  task: Pick<ReturnType<typeof useTask>, "error" | "success"> &
    Partial<Pick<ReturnType<typeof useTask>, "errorKey" | "busy" | "retry">>;
}) {
  const keychain = isKeychainErrorKey(task.errorKey);
  const timeout = isKeychainTimeoutKey(task.errorKey);
  const statusRef = useRef<HTMLDivElement>(null);
  const errorSignal = keychain ? task.errorKey : task.error;
  // Errors can appear after pressing Save at the bottom of a tall form; keep them visible.
  useEffect(() => {
    if (!errorSignal) return;
    const node = statusRef.current;
    if (node && typeof node.scrollIntoView === "function")
      node.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [errorSignal]);
  if (!errorSignal && !task.success) return null;
  return (
    <div ref={statusRef}>
      {keychain ? (
        <KeychainErrorCard onRetry={task.retry} busy={task.busy} timeout={timeout} />
      ) : (
        task.error && (
          <p role="alert" className={styles.error}>
            {task.error}
          </p>
        )
      )}
      {task.success && (
        <p role="status" className={styles.success}>
          {task.success}
        </p>
      )}
    </div>
  );
}
