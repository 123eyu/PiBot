import { appNameKey, type ComputerRunContext } from "@pibot/brain/kit";
import {
  AppChoicePauseSchema,
  AppChoiceSchema,
  type ComputerApp,
  type MethodParams,
  QUESTION_DISMISSED,
  QUESTION_PASSED_OVER,
  RpcError,
  sameAppId,
} from "@pibot/computer-use-contract/full";
import { BotsRepo, ConversationsRepo, MessagesRepo, RunsRepo, transaction } from "@pibot/storage";
import type { ComputerContext } from "../../context.ts";

// Similarity only proposes choices. It is never enough to grant or operate an app.
export function similarApps(installed: ComputerApp[], wanted: string) {
  const key = (text: string) => appNameKey(text).replace(/[\s._-]+/gu, "");
  const target = key(wanted);
  if (!target || wanted.length > 80) return [];
  const seen = new Set<string>();
  const matches: ComputerApp[] = [];
  for (const { id, name } of installed) {
    const label = key(name);
    if (!label || seen.has(id.toLowerCase())) continue;
    if (label.includes(target) || target.includes(label) || nearSpelling(label, target)) {
      matches.push({ id, name });
      seen.add(id.toLowerCase());
      if (matches.length > 5) return [];
    }
  }
  return matches;
}

/** A missing, extra, mistyped or transposed letter in a longer name. */
function nearSpelling(a: string, b: string) {
  if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length !== b.length)
    return a.slice(i + Number(a.length > b.length)) === b.slice(i + Number(b.length > a.length));
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && b[i] === a[i + 1] && a.slice(i + 2) === b.slice(i + 2))
  );
}

const LIFETIME = 30 * 60_000;
interface Offer {
  botId: string;
  conversationId: string;
  wanted: string;
  apps: ComputerApp[];
  /** Where the topic worked then: these apps are this computer's, not those of a runner. */
  place: string;
  at: number;
}

const unavailable = () => new RpcError(-32602, "question_unavailable");

/** Only the desktop pick can turn a position in this snapshot into an app identity. */
export class AppChoices {
  private readonly offers = new Map<string, Offer>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  // Keep the run marked after withdrawal so a later tool cannot ask again.
  private readonly active = new Map<string, (() => void) | null>();
  private readonly pending = new Set<string>();
  private readonly bindings = new Map<
    string,
    { botId: string; conversationId: string; wanted: string; app: ComputerApp }
  >();

  /** Names one app was found by without being called that ("Word"): the run keeps to that app. */
  private readonly called = new Map<string, Map<string, ComputerApp>>();

  constructor(private readonly local: ComputerContext) {}

  keep(runId: string, name: string, app: ComputerApp) {
    const names = this.called.get(runId) ?? new Map<string, ComputerApp>();
    this.called.set(runId, names.set(appNameKey(name), app));
  }

  offer(context: ComputerRunContext, wanted: string, apps: ComputerApp[]) {
    const { botId, conversationId, runId } = context;
    const choice = AppChoiceSchema.safeParse({ wanted, count: apps.length });
    if (
      !conversationId ||
      !choice.success ||
      this.active.has(runId) ||
      this.offers.has(runId) ||
      this.local.deps.redactor.redact(wanted) !== wanted
    )
      return false;
    const turn = this.local.appChoiceTurn(context);
    if (!turn) return false;
    this.active.set(runId, () => {
      if (turn.paused?.appChoice === choice.data) turn.paused = undefined;
    });
    this.offers.set(runId, {
      botId,
      conversationId,
      wanted,
      apps,
      place: this.place(conversationId),
      at: Date.now(),
    });
    this.timers.set(runId, setTimeout(() => this.close(runId), LIFETIME).unref());
    turn.paused = { reason: "needs_user", summary: "", appChoice: choice.data };
    return true;
  }

  private place(conversationId: string) {
    const topic = new ConversationsRepo(this.local.deps.db).get(conversationId);
    return JSON.stringify([topic?.workplaceFolderId, topic?.workplaceRevision]);
  }

  has(runId: string) {
    const offer = this.offers.get(runId);
    if (!offer) return false;
    if (Date.now() - offer.at < LIFETIME) return true;
    this.close(runId);
    return false;
  }

  close(runId: string) {
    const withdraw = this.active.get(runId);
    if (withdraw) {
      withdraw();
      this.active.set(runId, null);
    }
    this.offers.delete(runId);
    clearTimeout(this.timers.get(runId));
    this.timers.delete(runId);
  }

  stop(botId?: string) {
    for (const [id, offer] of this.offers) if (!botId || offer.botId === botId) this.close(id);
  }

  ended(runId: string) {
    this.active.delete(runId);
    this.bindings.delete(runId);
    this.called.delete(runId);
  }

  dispose() {
    for (const id of this.offers.keys()) this.close(id);
    this.active.clear();
    this.bindings.clear();
    this.called.clear();
  }

  hasBinding(runId: string) {
    return this.bindings.has(runId);
  }

  /** The one app this name stands for in this run, whatever is installed or renamed meanwhile. */
  boundId(context: ComputerRunContext, raw: string) {
    const key = appNameKey(raw);
    const binding = this.bindings.get(context.runId);
    // What they picked comes before any name found by rule.
    if (
      binding &&
      binding.botId === context.botId &&
      binding.conversationId === context.conversationId &&
      !context.executionTaskId &&
      !context.runWorkplace?.boundary.location?.target.startsWith("runner:")
    ) {
      const { wanted, app } = binding;
      if (sameAppId(app.id, raw.trim()) || [wanted, app.name].some((n) => appNameKey(n) === key))
        return app.id;
    }
    return this.called.get(context.runId)?.get(key)?.id;
  }

  private read(messageId: string) {
    const { db } = this.local.deps;
    const message = new MessagesRepo(db).get(messageId);
    const usage = message?.usage;
    if (
      message?.role !== "assistant" ||
      message.status !== "done" ||
      !message.runId ||
      !usage ||
      typeof usage !== "object" ||
      Array.isArray(usage)
    )
      return;
    const pause = AppChoicePauseSchema.safeParse(usage.executionPause);
    if (!pause.success) return;
    const run = new RunsRepo(db).get(message.runId);
    const chat = new ConversationsRepo(db).get(message.conversationId);
    const bot = message.botId && new BotsRepo(db).get(message.botId);
    if (
      !bot ||
      bot.archivedAt ||
      chat?.kind !== "dm" ||
      chat.botId !== bot.id ||
      chat.archivedAt ||
      run?.kind !== "chat" ||
      run.origin !== "desktop" ||
      run.status !== "done" ||
      run.botId !== bot.id ||
      run.conversationId !== chat.id ||
      run.messageId !== messageId
    )
      return;
    return { run, usage, pause: pause.data };
  }

  private current(messageId: string) {
    const card = this.read(messageId);
    if (!card) throw unavailable();
    const { run, pause } = card;
    if (pause.answer && pause.answer.text !== QUESTION_PASSED_OVER)
      throw new RpcError(-32602, "question_already_answered");
    if (pause.answer || new MessagesRepo(this.local.deps.db).hasUserAfter(messageId)) {
      this.close(run.id);
      throw new RpcError(-32602, "question_changed");
    }
    const offer = this.offers.get(run.id);
    if (
      !offer ||
      !this.has(run.id) ||
      offer.botId !== run.botId ||
      offer.conversationId !== run.conversationId ||
      offer.place !== this.place(offer.conversationId) ||
      offer.wanted !== pause.appChoice.wanted ||
      offer.apps.length !== pause.appChoice.count
    )
      throw unavailable();
    return { ...card, offer };
  }

  get(messageId: string) {
    try {
      const { apps } = this.current(messageId).offer;
      return {
        apps: apps.map(({ id, name }) => ({
          name,
          ...(apps.some((other) => other.name === name && other.id !== id) ? { hint: id } : {}),
        })),
      };
    } catch (error) {
      if (error instanceof RpcError && error.code === -32602) return { apps: [] };
      throw error;
    }
  }

  private announce({ botId, conversationId }: Offer) {
    this.local.deps.peer.emit("inbox.changed", {});
    this.local.deps.peer.emit("execution.question.answered", {
      botId,
      conversationIds: [conversationId],
    });
  }

  userMessage(conversationId: string) {
    const { db } = this.local.deps;
    for (const [id, offer] of this.offers) {
      if (offer.conversationId !== conversationId) continue;
      this.close(id);
      // The message is saved and has to run whatever becomes of the old card, which is over anyway.
      try {
        const messageId = new RunsRepo(db).get(id)?.messageId;
        const card = messageId && this.read(messageId);
        if (!card || card.pause.answer) continue;
        this.answer(messageId, card, QUESTION_PASSED_OVER);
        this.announce(offer);
      } catch {
        this.local.deps.logger.warn(
          JSON.stringify({ module: "computer-grants", event: "app_choice_not_marked", runId: id }),
        );
      }
    }
  }

  private answer(
    messageId: string,
    card: NonNullable<ReturnType<AppChoices["read"]>>,
    text: string,
  ) {
    new MessagesRepo(this.local.deps.db).update(messageId, {
      usage: {
        ...card.usage,
        executionPause: { ...card.pause, answer: { text, answeredAt: new Date().toISOString() } },
      },
    });
  }

  async pick(
    { messageId, pick, spoken }: MethodParams["computer.appChoice.pick"],
    signal: AbortSignal,
  ) {
    const { run, offer } = this.current(messageId);
    // A no still stops a pick that is only being prepared: its own check then finds it answered.
    if (pick !== null && this.pending.has(messageId)) throw new RpcError(-32011, "question_busy");
    const app = pick === null ? undefined : offer.apps[pick];
    // Speech closes a card, and never picks.
    if (pick !== null && (!app || spoken)) throw unavailable();
    const check = () => {
      signal.throwIfAborted();
      const card = this.current(messageId);
      if (card.offer !== offer) throw new RpcError(-32602, "question_changed");
      return card;
    };
    const commit = () => this.answer(messageId, check(), app?.name ?? QUESTION_DISMISSED);
    this.pending.add(messageId);
    try {
      if (app) {
        const { botId, conversationId, wanted } = offer;
        await this.local.confirmAppChoice({
          botId,
          conversationId,
          wanted,
          messageId,
          name: app.name,
          spoken,
          signal: AbortSignal.any([
            signal,
            this.local.shutdown.signal,
            AbortSignal.timeout(30_000),
          ]),
          check,
          commit,
          accepted: (id) => {
            this.close(run.id);
            this.bindings.set(id, { botId, conversationId, wanted, app });
          },
        });
      } else {
        transaction(this.local.deps.db, commit);
        this.close(run.id);
      }
      this.announce(offer);
      return { ok: true as const };
    } catch (error) {
      if (
        error instanceof RpcError &&
        error.code === -32602 &&
        ["question_changed", "question_already_answered", "question_unavailable"].includes(
          error.message,
        )
      )
        throw error;
      if (error instanceof RpcError && error.code === -32011)
        throw new RpcError(-32011, "question_busy");
      if (error instanceof RpcError) throw unavailable();
      throw error;
    } finally {
      this.pending.delete(messageId);
    }
  }
}
