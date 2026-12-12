import { streamPortable } from "@pibot/agent/portable";
import { toBuiltinLanguage } from "@pibot/i18n";
import { fetch } from "expo/fetch";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { cancelLocal, scheduleLocal } from "../push/local.ts";
import { useLanguage, useRuntime, useText } from "../runtime/context.tsx";
import type { MobileRuntime } from "../runtime/runtime.ts";
import { OfflineEngine } from "./engine.ts";
import { phoneJudge } from "./fallback/judgment.ts";
import { FallbackStore } from "./fallback/store.ts";
import { runnerConnection } from "./runner-connection.ts";
import { OfflineStore } from "./store.ts";
import type { OfflineCall } from "./sync.ts";
import { nativeVault } from "./vault-native.ts";

const Context = createContext<OfflineEngine | null>(null);
const call =
  (runtime: MobileRuntime): OfflineCall =>
  (method, params, signal, timeoutMs) =>
    runtime.call(method, params, signal, timeoutMs);

/** One offline engine per app runtime; it syncs while online and replies while offline. */
export function OfflineProvider({ children }: { children: ReactNode }) {
  const runtime = useRuntime();
  // Notices and fixed replies follow the app's language at the moment they are made.
  const t = useText();
  const language = toBuiltinLanguage(useLanguage());
  const words = useRef({ t, language });
  words.current = { t, language };
  // One engine per runtime, created before the first render so the app never blinks without it.
  const [engine] = useState(() => {
    // The judge's stores are read-only views; the engine retains the single write lane.
    const store = new OfflineStore(runtime.storage.data);
    const fallback = new FallbackStore(runtime.storage.data, store);
    return new OfflineEngine({
      host: {
        getSnapshot: runtime.getSnapshot,
        subscribe: runtime.subscribe,
        call: call(runtime),
        updateBot: async (botId, providerId, modelId, signal) => {
          await runtime.call("bots.update", { botId, modelProvider: providerId, modelId }, signal);
        },
        getBot: async (botId, signal) =>
          (await runtime.call("bots.profile", { botId }, signal)).bot,
        runRoutine: async (id, signal) => {
          await runtime.call("routines.runNow", { id }, signal);
        },
        send: (target, text, clientId) =>
          runtime.send(target, text, undefined, undefined, clientId),
      },
      notifier: { schedule: scheduleLocal, cancel: cancelLocal },
      text: (key, vars) => words.current.t(key, vars),
      language: () => words.current.language,
      data: runtime.storage.data,
      vault: nativeVault,
      runnerConnection: runnerConnection(runtime.storage, nativeVault),
      judge: phoneJudge({ host: runtime, fallback, store, vault: nativeVault, fetch }),
      phone: runtime.phone,
      stream: streamPortable,
    });
  });
  useEffect(() => {
    engine.start();
    return () => {
      void engine.stop();
    };
  }, [engine]);
  return <Context.Provider value={engine}>{children}</Context.Provider>;
}
export function useOfflineEngine() {
  const engine = useContext(Context);
  if (!engine) throw new Error("offline_engine_unavailable");
  return engine;
}
export function useOffline() {
  const engine = useOfflineEngine();
  return useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot);
}
