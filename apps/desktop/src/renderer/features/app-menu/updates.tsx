import type { DesktopUpdateAction, DesktopUpdateState, MethodResults } from "@pibot/protocol";
import { useRpc, useRpcEvent, useT } from "@pibot/renderer-kit";
import { Button, OneLineText } from "@pibot/ui";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppDialog } from "./AppDialog.tsx";
import { openWebsite } from "./AppPanels.tsx";

import styles from "./app-menu.module.css";

const SKIPPED_VERSION_KEY = "pibot.updates.skippedVersion";

function readSkippedVersion(): string | undefined {
  try {
    return localStorage.getItem(SKIPPED_VERSION_KEY) || undefined;
  } catch {
    return undefined;
  }
}

type Running = MethodResults["inbox.now"]["running"];
type RestartPrompt = { version: string; running?: Running };
type Fallback = { busy: boolean; failed: boolean; result?: MethodResults["app.checkUpdates"] };
interface UpdatesValue {
  /** Undefined until the desktop main process answers. */
  state?: DesktopUpdateState;
  /** The bridge did not answer; the panel falls back to the brain's manifest check. */
  bridgeFailed: boolean;
  /** Development runs: the brain's stable.json check, which only links to the download. */
  fallback: Fallback;
  run(action: DesktopUpdateAction): void;
  check(): void;
  askInstall(): void;
  waitingToInstall: boolean;
  cancelWait(): void;
  /** Opens this platform's installer download (or the website) in the default browser. */
  openDownload(): Promise<void>;
  /** True after the user has explicitly checked for updates in this session. */
  checkedManually: boolean;
  /** The updates panel shows the same content, so the corner notice waits while it is open. */
  holdNotice(): () => void;
  noticeHeld: boolean;
  /** Version the user explicitly chose to skip; suppresses update notices for that version. */
  skippedVersion?: string;
  skipVersion(version: string): void;
  clearSkippedVersion(): void;
}
const UpdatesContext = createContext<UpdatesValue | null>(null);

export function useUpdates() {
  const value = useOptionalUpdates();
  if (!value) throw new Error("UpdatesProvider missing");
  return value;
}

export function useOptionalUpdates() {
  return useContext(UpdatesContext);
}

export function UpdatesProvider({ children }: { children: ReactNode }) {
  const { peer } = useRpc();
  const t = useT();
  const [state, setState] = useState<DesktopUpdateState>();
  const [bridgeFailed, setBridgeFailed] = useState(false);
  const [held, setHeld] = useState(0);
  const [skippedVersion, setSkippedVersion] = useState<string | undefined>(readSkippedVersion);
  const [checkedManually, setCheckedManually] = useState(false);
  const [fallback, setFallback] = useState<Fallback>({ busy: false, failed: false });
  const fallbackRequest = useRef(0);
  const [prompt, setPrompt] = useState<RestartPrompt>();
  const [waiting, setWaiting] = useState<string>();
  const [runRevision, setRunRevision] = useState(0);
  const latest = useRef({ state, peer, count: undefined as number | undefined, revision: 0 });
  if (latest.current.peer !== peer) latest.current.count = undefined;
  latest.current.state = state;
  latest.current.peer = peer;
  useRpcEvent("runtime.activeRuns", ({ count }) => {
    latest.current.count = count;
    setRunRevision(++latest.current.revision);
  });
  useEffect(() => {
    let pushed = false,
      alive = true;
    const bridge = window.pibot.updates;
    // Every change is pushed; request replies could arrive after a newer push, so only the
    // initial read uses one, and only until the first push.
    const off = bridge.onState((next) => {
      pushed = true;
      setState(next);
    });
    void bridge.run("state").then(
      (next) => {
        if (alive && !pushed) setState(next);
      },
      () => {
        if (alive) setBridgeFailed(true);
      },
    );
    return () => {
      alive = false;
      off();
    };
  }, []);
  const clearSkippedVersion = useCallback(() => {
    setSkippedVersion(undefined);
    try {
      localStorage.removeItem(SKIPPED_VERSION_KEY);
    } catch {
      // Ignoring local storage errors keeps in-memory state consistent.
    }
  }, []);
  const run = useCallback(
    (action: DesktopUpdateAction) => {
      if (action === "download" || action === "install") clearSkippedVersion();
      void window.pibot.updates.run(action).then(
        () => setBridgeFailed(false),
        () => setBridgeFailed(true),
      );
    },
    [clearSkippedVersion],
  );
  const skipVersion = useCallback(
    (version: string) => {
      if (!version) return;
      setSkippedVersion(version);
      try {
        localStorage.setItem(SKIPPED_VERSION_KEY, version);
      } catch {
        // Optional local preference; in-memory suppression still applies this session.
      }
      run("dismiss");
    },
    [run],
  );
  const askInstall = useCallback(() => {
    const version = state?.phase === "downloaded" ? state.version : undefined;
    if (!version) return;
    const settle = (running?: Running) => {
      if (latest.current.state?.phase !== "downloaded" || latest.current.state.version !== version)
        return;
      // A newer count can add a run the read snapshot did not include.
      if (running?.length === 0 && !latest.current.count) {
        run("install");
      } else setPrompt({ version, running });
    };
    if (!peer) settle();
    else
      void peer.call("inbox.now", {}, { timeoutMs: 5000 }).then(
        (result) => latest.current.peer === peer && settle(result.running),
        () => settle(),
      );
  }, [peer, run, state]);
  const waitingToInstall = !!waiting && state?.phase === "downloaded" && state.version === waiting;
  const cancelWait = useCallback(() => setWaiting(undefined), []);
  useEffect(() => {
    if (!waitingToInstall || !peer) return;
    const revision = runRevision;
    const signal = new AbortController();
    const recheck = () => {
      void peer.call("inbox.now", {}, { signal: signal.signal, timeoutMs: 5000 }).then(
        ({ running }) => {
          if (
            signal.signal.aborted ||
            latest.current.peer !== peer ||
            latest.current.revision !== revision ||
            latest.current.state?.phase !== "downloaded" ||
            latest.current.state.version !== waiting ||
            running.length > 0 ||
            (latest.current.count ?? 0) > 0
          )
            return;
          cancelWait();
          run("install");
        },
        () => {
          /* The next run change or reconnect rechecks the wait. */
        },
      );
    };
    recheck();
    // Listen for owner-run changes, and also account for runs invisible to older progress events.
    const poll = setInterval(recheck, 10000);
    return () => {
      signal.abort();
      clearInterval(poll);
    };
  }, [cancelWait, peer, run, runRevision, waiting, waitingToInstall]);
  const legacy = state?.reason === "dev" || (!state && bridgeFailed);
  const check = useCallback(() => {
    setCheckedManually(true);
    if (!legacy) {
      run("check");
      return;
    }
    const request = ++fallbackRequest.current;
    setFallback({ busy: true, failed: false });
    const finish = (next: Fallback) => {
      if (fallbackRequest.current === request) setFallback(next);
    };
    if (!peer) finish({ busy: false, failed: true });
    else
      void peer.call("app.checkUpdates", undefined, { timeoutMs: 25000 }).then(
        (result) => finish({ busy: false, failed: false, result }),
        () => finish({ busy: false, failed: true }),
      );
  }, [legacy, peer, run]);
  const openDownload = useCallback(async () => {
    if (!peer) throw new Error("app_offline");
    // stable.json names the installer for this platform; the website is the fallback.
    const result = await peer
      .call("app.checkUpdates", undefined, { timeoutMs: 25000 })
      .catch(() => undefined);
    await openWebsite(peer, result?.status === "available" ? result.url : undefined);
  }, [peer]);
  const holdNotice = useCallback(() => {
    setHeld((count) => count + 1);
    return () => setHeld((count) => count - 1);
  }, []);
  const value = useMemo(
    () => ({
      state,
      bridgeFailed,
      fallback,
      run,
      check,
      askInstall,
      waitingToInstall,
      cancelWait,
      openDownload,
      checkedManually,
      holdNotice,
      noticeHeld: held > 0,
      skippedVersion,
      skipVersion,
      clearSkippedVersion,
    }),
    [
      state,
      bridgeFailed,
      fallback,
      run,
      check,
      askInstall,
      waitingToInstall,
      cancelWait,
      openDownload,
      checkedManually,
      holdNotice,
      held,
      skippedVersion,
      skipVersion,
      clearSkippedVersion,
    ],
  );
  const close = () => setPrompt(undefined);
  return (
    <UpdatesContext.Provider value={value}>
      {children}
      {prompt && state?.phase === "downloaded" && state.version === prompt.version && (
        <AppDialog title={t("globalNotice.updateBusy")} close={close}>
          <p>
            {t(
              prompt.running?.length
                ? "globalNotice.updateBusyNote"
                : "globalNotice.updateBusyUnknown",
            )}
          </p>
          {prompt.running && prompt.running.length > 0 && (
            <ul className={styles.updateRuns}>
              {prompt.running.map((run) => (
                <li key={run.id}>
                  <OneLineText>{run.title ?? run.botName}</OneLineText>
                </li>
              ))}
            </ul>
          )}
          <div className={styles.actions}>
            <Button variant="ghost" onClick={close}>
              {t("globalNotice.updateLater")}
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                close();
                cancelWait();
                run("install");
              }}
            >
              {t("globalNotice.updateNow")}
            </Button>
            <Button
              onClick={() => {
                setWaiting(prompt.version);
                close();
              }}
            >
              {t("globalNotice.updateWait")}
            </Button>
          </div>
        </AppDialog>
      )}
    </UpdatesContext.Provider>
  );
}
