import { pollNowView } from "@pibot/client-core";
import { type MethodResults, RpcError, RpcErrorCodes } from "@pibot/protocol";
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { AppState } from "react-native";
import { useLinkState, useRuntime } from "../../runtime/context.tsx";

type Link = ReturnType<typeof useLinkState>;
type Result = MethodResults["inbox.now"];
type Snapshot = {
  peer: Link["peer"];
  value?: Result;
  error?: "failed" | "olderHost";
};

interface NowViewState extends Partial<Snapshot> {
  refresh(): Promise<void> | undefined;
}

export function useNowView(): NowViewState {
  const runtime = useRuntime();
  const { status, peer } = useLinkState();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const poll = useRef<ReturnType<typeof pollNowView> | undefined>(undefined);
  useFocusEffect(
    useCallback(() => {
      if (status !== "online" || !peer) return;
      const sync = (state: typeof AppState.currentState) => {
        poll.current?.stop();
        poll.current =
          state === "active"
            ? pollNowView(
                (signal) => runtime.call("inbox.now", {}, signal, 8000),
                (value) => setSnapshot({ peer, value }),
                (error: unknown) => {
                  const olderHost =
                    error instanceof RpcError && error.code === RpcErrorCodes.methodNotFound;
                  setSnapshot((old) => ({
                    peer,
                    value: old?.peer === peer ? old.value : undefined,
                    error: olderHost ? "olderHost" : "failed",
                  }));
                  if (olderHost) poll.current?.stop();
                },
              )
            : undefined;
      };
      sync(AppState.currentState);
      const appState = AppState.addEventListener("change", sync);
      return () => {
        appState.remove();
        poll.current?.stop();
        poll.current = undefined;
      };
    }, [peer, runtime, status]),
  );
  return {
    ...(status === "online" && snapshot?.peer === peer ? snapshot : undefined),
    refresh: () => poll.current?.refresh(),
  };
}
