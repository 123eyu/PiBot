import type { LocalToolCall, LocalToolDefinition, LocalToolResult } from "@pibot/agent";
import { BotsRepo, ConversationToolGroupsRepo } from "@pibot/storage";
import type { ToolRunContext } from "../../core/local-types.ts";
import { developmentRole } from "../../core/personas/development-roles.ts";
import type { LocalService } from "../../local-service.ts";
import { mentionsLevels } from "../levels/level-words.ts";
import { desktopRequest } from "./desktop-request.ts";

/** How recently the Bot must have operated the computer for a new chat to start with its tools. */
const COMPUTER_RECENT_MS = 6 * 60 * 60 * 1000;

/** Per-run preference snapshot, never a source of permissions or reusable tool permits. */
export class ToolGroupHistory {
  private recent: string[];
  private active: readonly string[] = [];
  private readonly repo: ConversationToolGroupsRepo;
  private readonly scoped: boolean;
  constructor(
    private readonly local: LocalService,
    private readonly context: ToolRunContext,
  ) {
    this.repo = new ConversationToolGroupsRepo(local.deps.db);
    this.scoped = !!context.conversationId && !context.routineRunId && !context.executionTaskId;
    this.recent = this.scoped ? this.repo.recent(context.botId, context.conversationId ?? "") : [];
    // A role that writes or reviews code starts with code navigation, because
    // discovering the review group first would cost a turn on every fresh conversation. The Bot's
    // role is a mark only, so it can never widen what policy allows for a single call.
    const bot = new BotsRepo(local.deps.db).get(context.botId);
    this.initialReview = developmentRole(bot?.role?.id);
    this.initialComputer =
      this.scoped &&
      !this.recent.length &&
      (!!desktopRequest(context.memoryQuery) || this.computerRecently());
    // One small tool: "turn it down to 30" is then one call, not a search for the tool first.
    this.initialLevels = this.scoped && mentionsLevels(context.memoryQuery, bot ? [bot.name] : []);
  }
  private readonly initialReview: boolean;
  private readonly initialComputer: boolean;
  private readonly initialLevels: boolean;
  /**
   * A new conversation whose request is about something open on this computer, or of a Bot that
   * has just been operating it, starts with the computer tools. Otherwise the first turn of every such chat went to tool_discover: in the
   * computer-use trial that turn cost 2.4-9.3 s (its reasoning included) of 18-23 s tasks. The
   * tools add ~4-5k tokens to the prompt, which are read from the prompt cache after the first
   * request. Visibility only: the run's catalog, filtered by its permissions, decides whether the
   * group can load at all, and every call is still authorized.
   */
  private computerRecently() {
    try {
      const since = new Date(Date.now() - COMPUTER_RECENT_MS).toISOString();
      return this.repo.usedRecently(this.context.botId, "computer", since);
    } catch {
      return false;
    }
  }
  initial() {
    // Undefined permits bounded legacy JSONL recovery; unattended/child runs never inherit it.
    return this.scoped && !this.recent.length ? undefined : this.recent;
  }
  /**
   * The groups a run starts with besides `initial()`: code navigation for a development role, and
   * the computer tools for a new chat that needs them (`computerRecently`), and the volume
   * for a request that names it. Offered separately from
   * `initial()` so that `undefined` keeps its meaning (legacy recovery) instead of being replaced
   * by a list that silently drops it.
   */
  always() {
    return [
      ...(this.initialReview ? ["review"] : []),
      ...(this.initialComputer ? ["computer"] : []),
      ...(this.initialLevels ? ["levels"] : []),
    ];
  }
  /** Whether this run starts with the computer tools without having asked for them. */
  get computerPreloaded() {
    return this.initialComputer;
  }
  setActive(groups: readonly string[]) {
    this.active = [...groups];
    // The next turn may not name the volume: a list that shrinks again loses the prompt cache.
    // Without a remembered list the session file is what the next turn starts from.
    if (
      !this.initialLevels ||
      !groups.includes("levels") ||
      !this.recent.length ||
      this.recent.length >= 3 ||
      this.recent.includes("levels")
    )
      return;
    this.recent = [...this.recent, "levels"];
    this.save();
  }
  snapshot(definitions: readonly LocalToolDefinition[]) {
    return {
      active: [...this.active],
      available: [...new Set(definitions.flatMap((tool) => tool.loadGroup?.id ?? []))],
    };
  }
  remember(
    call: LocalToolCall,
    result: LocalToolResult,
    definitions: readonly LocalToolDefinition[],
  ) {
    if (!this.scoped || result.isError || this.context.signal.aborted) return;
    const names = new Set(call.tool === "tool_discover" ? result.loadedTools : [call.tool]);
    const touched = [
      ...new Set(
        definitions.flatMap((tool) =>
          tool.loadGroup && names.has(tool.name) ? [tool.loadGroup.id] : [],
        ),
      ),
    ];
    if (!touched.length) return;
    this.recent = [...new Set([...touched, ...this.recent])].slice(0, 3);
    this.save();
  }
  private save() {
    try {
      this.repo.remember(
        this.context.messageId,
        this.context.botId,
        this.context.conversationId ?? "",
        this.recent,
      );
    } catch {
      // A lost visibility hint must not turn a completed side effect into a retryable tool error.
      this.local.deps.logger.warn(
        JSON.stringify({
          module: "tool-groups",
          event: "remember_failed",
          botId: this.context.botId,
          runId: this.context.runId,
        }),
      );
    }
  }
}
