import type { OfflineModel, offlineAssignStepDefinition } from "@pibot/protocol";
import type { OfflineState } from "../engine-types.ts";
import type { LocalMessage, LocalTopic } from "../store.ts";
import type { ToolOutcome } from "../tools.ts";
import type { FallbackMode, FallbackToolDeps } from "./tools.ts";

export interface TurnOptions {
  key: string;
  botId: string;
  text: string;
  mode: FallbackMode;
  groupId?: string;
  joinTopicId?: string;
  extraSystem?: string;
  /** Routines judge their instructions, never the display label or system prompt. */
  judgeText?: string;
  onJudgment?: (verdict: "can" | "partial" | "cannot") => void;
  extraTools?: ReturnType<typeof offlineAssignStepDefinition>[];
  /** A group round's own tool; returns undefined for every other name. */
  extraRun?: (name: string, args: unknown, signal: AbortSignal) => Promise<ToolOutcome | undefined>;
  toolFilter?: (names: readonly string[]) => readonly string[];
  /** A routine run's topic goes to the computer as soon as it finishes. */
  closeAfter?: boolean;
}

export interface FallbackToolsInput {
  computerId: string;
  botId: string;
  key: string;
  mode: FallbackMode;
  model: OfflineModel;
  credential: { key: string; headers?: Record<string, string> };
  groupId?: string;
  records: { audit: LocalTopic["audit"]; egress: LocalTopic["egress"] };
}

/** The parts owned by the engine rather than any one fallback service. */
export interface FallbackEnginePort {
  getSnapshot(): OfflineState;
  patch(value: Partial<OfflineState>): void;
  turn(options: TurnOptions): Promise<LocalMessage>;
  isBusy(): boolean;
  sync(): Promise<void>;
  currentTopic(computerId: string, botId: string): Promise<string | undefined>;
  fallbackTools(input: FallbackToolsInput): FallbackToolDeps;
}
