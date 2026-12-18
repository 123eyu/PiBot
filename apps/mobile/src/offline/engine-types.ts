import type { OfflineFallbackData, OfflineManifest } from "@pibot/protocol";
import type { PhoneDataNative } from "../runtime/runtime.ts";
import type { LocalData } from "../storage/types.ts";
import type { ChatTarget } from "../transport/link-port.ts";
import type { ConnectionStatus, MobilePeer } from "../transport/session.ts";
import type { FallbackJudge, FallbackNotifier, FallbackText } from "./fallback/runtime.ts";
import type { PhoneRoutineRun, QueueItem } from "./fallback/store.ts";
import type { FallbackApproval } from "./fallback/tools.ts";
import type { Stream } from "./loop.ts";
import type { OfflineRunnerDeps, RunnerApproval } from "./runner-tools.ts";
import type { LedgerEntry, LocalTopic, OfflineChoice } from "./store.ts";
import type { OfflineCall } from "./sync.ts";
import type { KeyVault } from "./vault.ts";

/** What the engine reads from the app runtime (MobileRuntime satisfies it). */
export interface OfflineHost {
  getSnapshot(): {
    ready: boolean;
    status: ConnectionStatus;
    selectedId?: string;
    devices: readonly { id: string; publicKey?: string }[];
    peer: MobilePeer | null;
  };
  subscribe(listener: () => void): () => void;
  call: OfflineCall;
  updateBot?: (
    botId: string,
    providerId: string,
    modelId: string,
    signal: AbortSignal,
  ) => Promise<void>;
  getBot?: (
    botId: string,
    signal: AbortSignal,
  ) => Promise<{ updatedAt: string; modelProvider?: string | null; modelId?: string | null }>;
  /** The ordinary outbox; `clientId` keeps a task handed to a host from being sent twice. */
  send?: (target: ChatTarget, text: string, clientId: string) => Promise<void>;
  /** Runs a routine on the host now (a run the phone missed, on the person's request). */
  runRoutine?: (routineId: string, signal: AbortSignal) => Promise<void>;
}
export interface OfflineDeps {
  host: OfflineHost;
  data: LocalData;
  vault: KeyVault;
  phone: PhoneDataNative;
  /** `streamPortable` in the app; the acceptance passes the same function. */
  stream: Stream;
  runnerConnection?: (
    computerId: string,
    target: string,
    signal: AbortSignal,
  ) => ReturnType<OfflineRunnerDeps["connect"]>;
  uuid?: () => string;
  now?: () => Date;
  /** The app's language now (the vendor's own search is asked in it). */
  language?: () => "zh" | "en";
  /** Can the phone do this at all? Undefined: the phone's tools and the model decide. */
  judge?: FallbackJudge;
  notifier?: FallbackNotifier;
  text?: FallbackText;
}
export interface LiveReply {
  /** What the run belongs to: a Bot id, `group:<id>` or `routine:<id>`. */
  key: string;
  botId: string;
  /** A group round: the member working on a step right now. */
  member?: string;
  topicId: string;
  clientId: string;
  startedAt: string;
  tool?: string;
  onRunner?: boolean;
  text: string;
  /** Earlier replies of this run that are already complete, shown as their own messages. */
  parts?: string[];
}
export interface OfflineState {
  runnerApproval?: RunnerApproval;
  runnerOutput?: { botId: string; text: string };
  computerId?: string;
  /**
   * The computer is unreachable (the connection reported offline); kept through the background,
   * cleared once the phone connects or tries the computer again (online / connecting).
   */
  unreachable: boolean;
  manifest?: OfflineManifest;
  /** Bots that can reply on this phone right now (snapshot, delivered key and model all here). */
  ready: readonly string[];
  /** The open offline topic of each Bot, for the chat page. */
  topics: Readonly<Record<string, LocalTopic>>;
  live?: LiveReply;
  /** Closed topics still to go to the computer. */
  waiting: number;
  ledger: readonly LedgerEntry[];
  revision: number;
  choices: readonly OfflineChoice[];
  conflicts: readonly string[];
  /** What the computer gave the phone for standing in (routines, groups, web rules, search). */
  fallback?: OfflineFallbackData;
  /** Tasks waiting for a host, and those a host just got back for. */
  queue: readonly QueueItem[];
  fallbackApproval?: { id: string; key: string; card: FallbackApproval };
  /** Routine runs this phone made (or missed) while no host was reachable. */
  phoneRuns: readonly PhoneRoutineRun[];
}
