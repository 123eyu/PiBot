import type { LocalToolResult } from "@pibot/agent";
import {
  COMPUTER_MUTED,
  type LevelsFailure,
  type LevelsReply,
  type LevelsRequest,
  type SoundOutput,
} from "@pibot/protocol-base";
import { BotsRepo, ChatAdditionsRepo, MessagesRepo, RunsRepo } from "@pibot/storage";
import type { ToolRunContext } from "../../core/local-types.ts";
import { laterWords, personWords } from "../../core/person-words.ts";
import type { LocalService } from "../../local-service.ts";
import { ownTurn, spokenRun } from "../tools/browser/spoken-browser.ts";
import type { DeviceLevelsArgs } from "./level-tool.ts";
import { levelCommand, namedLevels } from "./level-words.ts";

/** Louder than this only when the person said the number themselves: ears and speakers. */
const LOUD = 80;
/** What "a bit" is, for the fixed commands. */
const STEP = 10;
/** Devices have steps of their own: this near is what was asked for. */
const NEAR = 3;

type Language = "zh" | "en";
type Call = (request: LevelsRequest) => Promise<LevelsReply>;

/**
 * Only for what the person asked in their own chat at this computer: not from their phone, also
 * not once they added something to the task from there. `deviceLevels` checks again, because a
 * running task keeps the tools it started with.
 */
export function levelsOffered(local: LocalService, context: ToolRunContext): boolean {
  return (
    !!local.deps.host.levels &&
    !!ownTurn(local, context) &&
    !new ChatAdditionsRepo(local.deps.db).fromPhone(context.runId)
  );
}

/** "Mute for a minute": nothing here would undo it again. */
const FOR_A_TIME =
  /\bfor (?:a|an|one|two|three|five|ten|\d+|the|some|now|just)\b|\b(?:until|till)\b|一会|片刻|(?:[\d一二两三四五六七八九十几半]+个?)(?:秒|分钟|小时|钟头)|直到/iu;

/** The fixed command these spoken words are, as a tool call; undefined leaves it to the model. */
export function instantLevel(
  local: LocalService,
  context: ToolRunContext,
  message: string,
): { tool: "device_levels"; input: DeviceLevelsArgs } | undefined {
  const name = new BotsRepo(local.deps.db).get(context.botId)?.name;
  const change = levelCommand(message, name ? [name] : []);
  // Typed, the same words may be about a video or a recording the talk is about.
  if (
    !change ||
    FOR_A_TIME.test(message.normalize("NFKC").replace(/\s+/g, " ")) ||
    !spokenRun(local, context)
  )
    return undefined;
  // Right after a question these words may be the answer to it.
  if (questionOpen(local, context)) return undefined;
  return {
    tool: "device_levels",
    input: {
      action: "set",
      ...(typeof change === "object"
        ? { level: change.set }
        : change === "mute" || change === "unmute"
          ? { muted: change === "mute" }
          : { step: change === "up" ? STEP : -STEP }),
    },
  };
}

/** Whether the run before this message ended with a choice card that nobody has answered. */
function questionOpen(local: LocalService, context: ToolRunContext): boolean {
  if (!context.conversationId) return false;
  const { db } = local.deps;
  const previous = new RunsRepo(db)
    .list({ conversationId: context.conversationId }, { limit: 5 })
    .find((run) => run.id !== context.runId);
  if (!previous) return false;
  const messages = new MessagesRepo(db);
  return messages.assistantIdsForRun(previous.id).some((id) => {
    const usage = messages.get(id)?.usage as
      | { executionPause?: { reason?: unknown; answer?: unknown } }
      | null
      | undefined;
    return usage?.executionPause?.reason === "needs_user" && !usage.executionPause.answer;
  });
}

export async function deviceLevels(
  local: LocalService,
  context: ToolRunContext,
  args: DeviceLevelsArgs,
  signal: AbortSignal,
): Promise<LocalToolResult> {
  const language: Language = context.language === "zh" ? "zh" : "en";
  const host = local.deps.host.levels;
  if (!host) return failure("unsupported", "volume", language);
  if (!levelsOffered(local, context))
    return error(
      language === "zh"
        ? "音量只有用户自己在这台电脑的对话里说了才能看或调。"
        : "The volume is only read or changed when the user asks for it in their own chat at this computer.",
    );
  const named = () =>
    namedLevels(
      [
        personWords(local.deps.db, context.runId),
        ...laterWords(local.deps.db, context.runId)
          .filter((later) => later.forTask)
          .map((later) => later.text),
      ].join("\n"),
    );
  const call: Call = async (request) => {
    try {
      return await host(request, signal);
    } catch (reason) {
      if (signal.aborted) throw reason;
      // Without an answer a change may still have gone through.
      return { failed: request.action.startsWith("set_") ? "unconfirmed" : "failed" };
    }
  };
  return runLevels(call, args, named, language);
}

/**
 * Sets the volume or the mute state. When nobody knows what the change did, one more reading
 * tells: sent again, "10 louder" would be 20.
 */
async function setVolume(
  call: Call,
  change: { volume?: number; muted?: boolean },
  before: SoundOutput,
): Promise<LevelsReply> {
  const reply = await call({ action: "set_volume", ...change });
  if (!("failed" in reply) || reply.failed !== "unconfirmed") return reply;
  const now = await call({ action: "read_volume" });
  // Another output says nothing about the one that was changed.
  return "output" in now && now.output.name === before.name ? { before, after: now.output } : reply;
}

/** Apart from the run it serves, so that the rules can be tried without one. */
export async function runLevels(
  call: Call,
  args: DeviceLevelsArgs,
  named: () => ReadonlySet<number>,
  language: Language,
): Promise<LocalToolResult> {
  const zh = language === "zh";
  const read = await call({ action: "read_volume" });
  if ("failed" in read) return failure(read.failed, "volume", language);
  if (!("output" in read)) return failure("failed", "volume", language);
  const now = read.output;
  if (args.action === "get") return done(soundNow(now, language), now, language);

  if (args.muted !== undefined) {
    if (now.muted === undefined) return failure("unsupported", "mute", language);
    if (now.muted === args.muted)
      return done(
        args.muted
          ? zh
            ? "电脑本来就是静音。"
            : "The computer was already muted."
          : `${zh ? "电脑本来就没有静音。" : "The computer was not muted."}${volumeNote(now, language)}`,
        now,
        language,
      );
    const reply = await setVolume(call, { muted: args.muted }, now);
    if ("failed" in reply) return failure(reply.failed, "mute", language);
    if (!("after" in reply) || reply.after.muted !== args.muted)
      return error(
        zh
          ? `没有成功：电脑${args.muted ? "仍然有声音" : "仍是静音"}。`
          : `That did not work: the computer is still ${args.muted ? "not muted" : "muted"}.`,
      );
    return done(
      args.muted
        ? `${COMPUTER_MUTED[language]}${zh ? "。" : "."}`
        : `${zh ? "已取消静音。" : "Sound is on again."}${volumeNote(reply.after, language)}`,
      reply.after,
      language,
    );
  }

  const before = now.volume;
  if (before === undefined) return failure("unsupported", "volume", language);
  const asked = args.level ?? before + (args.step ?? 0);
  let wanted = Math.min(100, Math.max(0, asked));
  // Some systems amplify past 100, and that is not set here: louder must not end up quieter.
  if ((args.step ?? 0) > 0) wanted = Math.max(wanted, before);
  let note = "";
  // Going down is always fine, also from above the limit.
  if (wanted > LOUD && wanted > before && !(args.level !== undefined && named().has(wanted))) {
    wanted = Math.min(100, Math.max(LOUD, before));
    note = zh
      ? `超过 ${LOUD}% 需要用户自己说出数值。`
      : `Above ${LOUD}% the user has to name the number.`;
  }
  // Someone who turns it up wants to hear it.
  const unmute = now.muted === true && (wanted > before || (args.step ?? 0) > 0);
  if (wanted === before && !unmute)
    return done(
      `${zh ? `音量已经是 ${before}%。` : `The volume is already ${before}%.`}${note}${mutedNote(now, language)}`,
      now,
      language,
    );
  const reply = await setVolume(
    call,
    {
      ...(wanted !== before ? { volume: wanted } : {}),
      ...(unmute ? { muted: false } : {}),
    },
    now,
  );
  if ("failed" in reply) return failure(reply.failed, "volume", language);
  const after = "after" in reply ? reply.after : undefined;
  if (after?.volume === undefined) return failure("unconfirmed", "volume", language);
  const from = "before" in reply ? reply.before : now;
  const said = [
    // Headphones plugged in since the first reading: say which output it was.
    from.name !== now.name && after.name
      ? zh
        ? `声音输出换成了“${after.name}”。`
        : `The sound output is now "${after.name}".`
      : "",
    unmute && after.muted === false ? (zh ? "已取消静音。" : "Sound is on again.") : "",
    moved(from.volume ?? before, wanted, after.volume, zh),
    note,
    after.muted ? (zh ? "现在是静音。" : "It is muted now.") : "",
  ]
    .filter(Boolean)
    .join(zh ? "" : " ");
  // Read back, not assumed: the device may refuse without saying so.
  const failed =
    unmute && after.muted
      ? true
      : after.volume === from.volume && wanted !== from.volume && !unmute;
  return failed ? error(said) : done(said, after, language);
}

/** What became of the volume, from the reading after the change. */
function moved(before: number, wanted: number, after: number, zh: boolean): string {
  if (after === before)
    return wanted === before
      ? zh
        ? `音量 ${after}%。`
        : `The volume is ${after}%.`
      : zh
        ? `音量没有变，仍是 ${before}%（想调到 ${wanted}%）。`
        : `The volume did not change: still ${before}% (asked for ${wanted}%).`;
  const text = zh
    ? `音量从 ${before}% 调到了 ${after}%。`
    : `Volume changed from ${before}% to ${after}%.`;
  if (Math.abs(after - wanted) <= NEAR) return text;
  return zh
    ? `${text}想调到 ${wanted}%，读回来是 ${after}%。`
    : `${text} Asked for ${wanted}%, read back ${after}%.`;
}

function soundNow(output: SoundOutput, language: Language): string {
  const zh = language === "zh";
  const name = output.name ? (zh ? `“${output.name}”` : `"${output.name}"`) : "";
  if (output.volume === undefined)
    return `${
      zh
        ? `现在的声音输出${name}不能从这里调音量。`
        : `The current sound output ${name} has no volume control.`.replace("  ", " ")
    }${mutedNote(output, language)}`;
  return `${
    zh ? `音量 ${output.volume}%。` : `The volume is ${output.volume}%.`
  }${mutedNote(output, language)}`;
}

const volumeNote = (output: SoundOutput, language: Language) =>
  output.volume === undefined
    ? ""
    : language === "zh"
      ? `音量 ${output.volume}%。`
      : ` The volume is ${output.volume}%.`;

const mutedNote = (output: SoundOutput, language: Language) =>
  output.muted ? (language === "zh" ? "现在是静音。" : " It is muted now.") : "";

/** A finished step; a computer that is silent now says so in the row and in voice mode. */
function done(text: string, output: SoundOutput, language: Language): LocalToolResult {
  return { text, summary: output.muted ? COMPUTER_MUTED[language] : text.slice(0, 160) };
}

const error = (text: string): LocalToolResult => ({ text, isError: true });

function failure(
  reason: LevelsFailure,
  what: "volume" | "mute",
  language: Language,
): LocalToolResult {
  const zh = {
    volume: "这个声音输出不能从这里调音量",
    mute: "这个声音输出不能从这里静音",
  }[what];
  const en = {
    volume: "The volume of this sound output can't be controlled from here",
    mute: "This sound output can't be muted from here",
  }[what];
  if (reason === "unsupported") return error(language === "zh" ? `${zh}。` : `${en}.`);
  if (reason === "no_device")
    return error(
      language === "zh"
        ? "这台电脑现在没有声音输出。"
        : "This computer has no sound output right now.",
    );
  if (reason === "failed")
    return error(
      language === "zh"
        ? "没有成功：系统拒绝了，或者没有答复。什么都没有改。"
        : "That did not work: the system refused or did not answer. Nothing was changed.",
    );
  return error(
    language === "zh"
      ? "系统没有答复，不确定有没有改。不要自己再调一次；如实告诉用户，或者读一次现在的值再说。"
      : "The system did not answer, so it is not known whether anything changed. Do not set it again on your own; tell the user so, or read the current value first.",
  );
}
