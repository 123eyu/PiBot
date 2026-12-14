import type { MethodParams, WslStatus } from "@pibot/protocol";
import { hostPlatform, useRpc } from "@pibot/renderer-kit";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

type Action = Exclude<
  MethodParams["permissions.wslIsolation"],
  { action: "status" } | { action: "cancel" }
>;
interface Isolation {
  status?: WslStatus;
  failed: boolean;
  /** True only during an active setup/install/uninstall mutation, not a read-only refresh. */
  busy: boolean;
  /** True while a read-only status refresh is in flight. */
  checking: boolean;
  reload(refresh?: true): void;
  run(action: Action): Promise<WslStatus | undefined>;
  cancel(): Promise<WslStatus | undefined>;
}

const Context = createContext<Isolation | undefined>(undefined);

export function useWslIsolation() {
  return useContext(Context);
}

export function WslIsolationProvider({ children }: { children: ReactNode }) {
  if (hostPlatform() !== "win32") return children;
  return <WindowsState>{children}</WindowsState>;
}

function WindowsState({ children }: { children: ReactNode }) {
  const { peer, state } = useRpc();
  const [status, setStatus] = useState<WslStatus>();
  const [failed, setFailed] = useState(false);
  const [running, setRunning] = useState(false);
  const [checking, setChecking] = useState(false);
  const active = useRef(false);
  const read = useRef<AbortController | undefined>(undefined);
  const operation = useRef<AbortController | undefined>(undefined);
  const reload = useCallback(
    (refresh?: true) => {
      if (!peer || state !== "ready" || operation.current) return;
      read.current?.abort();
      const owner = new AbortController();
      read.current = owner;
      if (refresh) setChecking(true);
      void peer
        .call(
          "permissions.wslIsolation",
          { action: "status", refresh },
          {
            signal: owner.signal,
            timeoutMs: 130_000,
          },
        )
        .then(
          (result) => {
            if (owner.signal.aborted) return;
            setStatus(result);
            setFailed(false);
          },
          () => {
            if (!owner.signal.aborted) setFailed(true);
          },
        )
        .finally(() => {
          if (read.current === owner && !owner.signal.aborted) setChecking(false);
        });
    },
    [peer, state],
  );

  useEffect(() => {
    active.current = true;
    setStatus(undefined);
    setFailed(false);
    setRunning(false);
    setChecking(false);
    const off = peer?.on("permissions.wslIsolation.changed", () => reload());
    const focus = () => reload();
    window.addEventListener("focus", focus);
    reload();
    return () => {
      active.current = false;
      read.current?.abort();
      operation.current?.abort();
      operation.current = undefined;
      off?.();
      window.removeEventListener("focus", focus);
    };
  }, [peer, reload]);

  async function run(action: Action) {
    if (!peer || state !== "ready" || operation.current || status?.busy) return;
    const owner = new AbortController();
    operation.current = owner;
    read.current?.abort();
    setChecking(false);
    setRunning(true);
    setFailed(false);
    try {
      const result = await peer.call("permissions.wslIsolation", action, {
        signal: owner.signal,
        timeoutMs: 17 * 60_000,
      });
      if (owner.signal.aborted) return;
      setStatus(result);
      return result;
    } catch {
      if (!owner.signal.aborted) setFailed(true);
    } finally {
      if (operation.current === owner) {
        operation.current = undefined;
        if (active.current) setRunning(false);
      }
    }
  }

  async function cancel() {
    if (!peer || state !== "ready") return;
    try {
      const result = await peer.call(
        "permissions.wslIsolation",
        { action: "cancel" },
        { timeoutMs: 30_000 },
      );
      if (active.current) setStatus(result);
      return result;
    } catch {
      if (active.current) setFailed(true);
    }
  }

  return (
    <Context.Provider
      value={{
        status,
        failed,
        busy: running || !!status?.busy,
        checking,
        reload,
        run,
        cancel,
      }}
    >
      {children}
    </Context.Provider>
  );
}
