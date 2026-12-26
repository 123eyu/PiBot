import { createHash } from "node:crypto";
import type { LocalToolCall } from "@pibot/agent";
import type { ComputerInput, ComputerRunContext } from "@pibot/brain/kit";
import {
  abortable,
  allowedByYolo,
  blockedReason,
  computerTarget,
  isComputerTool,
} from "@pibot/brain/kit";
import {
  type Approval,
  type ComputerApp,
  type ComputerApprovalRequest,
  type ComputerGrant,
  type ComputerGrantResolve,
  ComputerGrantResolveSchema,
  type ComputerState,
  RpcError,
  sameAppId,
} from "@pibot/computer-use-contract/full";
import type { PolicyResult } from "@pibot/policy";
import { explainPolicyResult } from "@pibot/policy";
import {
  AppBlocklistRepo,
  ApprovalPausesRepo,
  ApprovalsRepo,
  BotComputerAlwaysRepo,
  ComputerGrantsRepo,
  ComputerSettingsRepo,
} from "@pibot/storage";
import type { ComputerContext } from "../../context.ts";
import { browserAppGuard } from "../run/computer-browser-guard.ts";
import { type ComputerRun, ComputerRuns } from "../run/computer-runs.ts";
import { forPerson } from "../run/time-limit.ts";
import { AppChoices, similarApps } from "./app-choices.ts";
import { delay } from "./computer-foreground.ts";
import {
  cardPayload,
  cardStillAllowed,
  cardTitle,
  chooseOnCard,
  commitCard,
  newCard,
  type PendingCard,
} from "./computer-grants-card.ts";
import {
  type ChoiceLookup,
  calledWithoutMaker,
  computerPreauthorized,
  evaluateComputerCall,
  type IdentityUnavailable,
  resolveComputerApps,
} from "./computer-grants-checks.ts";
import {
  coversApps,
  createGrantRow,
  newGrantToken,
  type RunGrant,
  registerGrant,
  unionApps,
} from "./computer-grants-issue.ts";

export interface ComputerGateCall {
  id: string;
  tool: string;
  input: Record<string, unknown>;
  /** Pass on a grant or standing permission the person already gave; never a card. */
  standingOnly?: true;
  /**
   * Pass on a card the person answers for this call, or on their always-list; never because the
   * conversation approves everything. For a window Pi Bot reads before the model asked for it.
   */
  cardOnly?: true;
}

/** The operating-the-computer gate used by `LocalRun.authorize` and the computer tools' execution. */
export interface ComputerGrantGate {
  // LocalRun.authorize calls this for computer tools: a valid covering grant passes; otherwise the
  // call waits on a grant card (chat 10 min / routine 24 h); "allow" issues a token and
  // registers it with the host.
  authorize(
    context: ComputerRunContext,
    call: ComputerGateCall,
    signal: AbortSignal,
  ): Promise<ComputerDecision>;
  // The run's token for the tools' host calls (memory only, never stored or logged).
  token(runId: string): string | undefined;
  // Before a foreground step: foreground lock, "Allow / Skip" when asked for, idle / unlocked.
  foreground(
    context: ComputerRunContext,
    step: {
      app: string;
      description: string;
      visibilityReason?: NonNullable<ComputerState["foreground"]>["visibilityReason"];
      raise?: true;
    },
    signal: AbortSignal,
  ): Promise<"allow" | "skip" | "timeout">;
  // Run end / stop: revokes the run's grant (host registry and `revoked_at`).
  release(runId: string): Promise<void>;
}

/** `yolo`: the call passed because its conversation has YOLO on, with that risk. */
export type ComputerDecision = {
  allow: boolean;
  reason?: string;
  /** A refusal's code, so the step can name it to the person (not only to the model). */
  reasonCode?: string;
  yolo?: "normal" | "danger";
};
const deny = (reason: string, reasonCode?: string): ComputerDecision => ({
  allow: false,
  reason,
  ...(reasonCode ? { reasonCode } : {}),
});
const UNAVAILABLE =
  "这台电脑上不能操作电脑 / Operating the computer is not available on this computer";
const onRunner = (context: ComputerRunContext) =>
  !!context.runWorkplace?.boundary.location?.target.startsWith("runner:");
const RUNNER_UNAVAILABLE =
  "这个执行端不支持操作电脑，或需要升级执行端 / This runner does not support computer control, or the runner needs to be upgraded";
/**
 * The model has no tool that lists apps, so "use the app list" alone sent it looking for the app
 * in folders and processes (a window title passed as the app: it listed the home folder and
 * grepped the disk). The text says where the name likely came from and what to do instead.
 */
const IDENTITY_UNAVAILABLE =
  "未能确认已安装应用的身份，尚未生成审批；不是用户拒绝或审批通道不可用。app 要填应用名或 ID（如 Safari、com.apple.Safari），不是窗口或网页标题：标题放进 window，app 填显示它的应用；不知道是哪个应用就用 ask_user 问用户。不要去文件夹、进程或命令里找应用 / " +
  "No approval was created because the installed app identity could not be verified; this is not a user refusal or an unavailable approval channel. `app` takes an app name or ID (Safari, com.apple.Safari), not a window or page title: put a title in `window` and name the app that shows it; if you cannot tell which app, ask the user with ask_user. Do not search folders, processes or commands for apps";
/**
 * macOS permissions missing (often after an update changed Pi Bot's signature): no app can be
 * listed or resolved, so without this the model was told to try other names and every try failed.
 */
const PERMISSION_MISSING =
  "这台电脑还没给 Pi Bot 打开「辅助功能」和「屏幕录制」权限，所以不能操作电脑。不要换应用名重试；请告诉用户到「设置 › 操作电脑」按提示在系统设置里打开这两项，打开后再继续；如果系统设置里 Pi Bot 已经是打开的（更新后系统可能还记着旧版的授权），请用户在那个列表里选中 Pi Bot 点「−」移除，再点「+」加回来，回来再试（屏幕录制可能还要重新打开 Pi Bot） / " +
  "Pi Bot does not have Accessibility and Screen Recording permission on this computer, so it cannot operate apps. Do not retry with other app names; ask the user to open Settings › Computer use and turn both on in System Settings as prompted, then continue. If Pi Bot is already on there (after an update macOS may still remember the old version's permission), ask them to select Pi Bot in that list, click − to remove it, click + to add it back, then try again (Screen Recording may also need Pi Bot reopened)";
/** Linux Wayland: no app can be listed or reached, so other names would fail the same way. */
const WAYLAND_SESSION =
  "这台电脑当前的桌面会话是 Wayland，Pi Bot 在这里还看不到也操作不了其他应用。不要换应用名重试；请告诉用户：登录界面如果有 X11（Xorg）会话，注销后选它登录就可以使用。较新的 Ubuntu（25.10 起）和 Fedora（43 起）的 GNOME 桌面已经没有这种会话，在那里暂时不能操作电脑；聊天、文件、命令和用 Pi Bot 浏览器插件操作网页不受影响 / " +
  "This computer's desktop session is Wayland, where Pi Bot cannot see or operate other apps yet. Do not retry with other app names; tell the user: if the login screen offers an X11 (Xorg) session, log out and choose it. GNOME on newer Ubuntu (from 25.10) and Fedora (from 43) no longer has one, so computer use is not available there yet. Chats, files, commands and web pages through the Pi Bot browser extension are not affected";
const BLOCKED =
  "该应用在不能操作的应用名单里，请换办法 / This app is on the do-not-operate list; use another approach";
const BLOCKED_FOR_NOW =
  "该应用现在在不能操作的应用名单里，这一步没有执行。告诉用户：可以在「设置 › 操作电脑 › 不能操作的应用」里把它移出名单。这只是现在的情况，用户随时可以改：他们再要求时要重新调用工具，不要凭这次结果拒绝 / This app is on the do-not-operate list right now, so nothing was done. Tell the user that they can take it off in Settings › Computer use › Apps Bots can't use. That is only how it is now and they can change it at any time: when they ask again, call the tool again instead of refusing from this answer";
/** Why none of these apps may be operated: entries the person can take off the list, or not. */
export function blockedText(db: ConstructorParameters<typeof AppBlocklistRepo>[0], ids: string[]) {
  const list = new AppBlocklistRepo(db);
  const hits = list.blockedAmong(ids);
  const theirs = list.list().filter((entry) => entry.removable);
  return hits.size && [...hits].every((id) => theirs.some((entry) => sameAppId(entry.appId, id)))
    ? BLOCKED_FOR_NOW
    : BLOCKED;
}
/** What a call is told when the person said no on its card, or let the card run out. */
export const CARD_DECLINED =
  "用户拒绝，请换办法，不要重复请求。这只限这次任务：用户之后再要求操作电脑时要重新调用工具，届时会重新检查授权 / The user denied permission; use another approach rather than repeating the request. This applies to this task only: when they ask for the computer again later, call the tools again; permission is checked anew";
export const CARD_UNANSWERED =
  "用户未响应，请换办法，不要重复请求 / The user did not respond; use another approach rather than repeating the request";

/** `standingOnly` refusals that a card could answer. */
export const COMPUTER_NEEDS_CARD = "computer_needs_card";
const NOT_ALLOWED_YET =
  "用户还没有允许操作这个应用，这次没有读它；需要的话单独对它调用一次 ui_tree，会请用户确认 / The user has not allowed this app yet, so it was not read; if you need it, call ui_tree for it on its own, which asks them";
const CHOICE_WAITING =
  "正在等用户在电脑上选择应用 / Waiting for the user to choose an app on the computer";
const IDENTITY_LIST_LOADING =
  "这台电脑的应用列表还没读出来（开机后第一次读取可能要几十秒），尚未生成审批。不要换名字反复猜：稍等片刻再用同一个名字试一次 / No approval was created because this computer's app list has not been read yet (the first read after start-up can take tens of seconds). Do not keep guessing other names: wait a moment and retry with the same name";

/** Added when the list was read: what is installed is not told to the model, the person names it. */
const IDENTITY_NOT_FOUND =
  "这台电脑上没有找到叫这个名字的应用。不要猜别的名字；问用户要用哪个应用、它的准确名字是什么 / No app with this name was found on this computer. Do not guess other names; ask the user which app they mean and what exactly it is called";
/** The model's next step after a refused app name: ask for the right one, or wait for the list. */
function identityUnavailable(data: unknown): string {
  const listed = (data as Partial<IdentityUnavailable> | undefined)?.listed;
  if (listed === false) return IDENTITY_LIST_LOADING;
  return listed ? `${IDENTITY_UNAVAILABLE}\n${IDENTITY_NOT_FOUND}` : IDENTITY_UNAVAILABLE;
}
const INSTALLED_TTL_MS = 5 * 60_000;
/** One order looks its app up more than once: by its name, and again at the gate. */
const JUST_LISTED_MS = 10_000;
// Windows enumerates its installed apps slowly the first time after start-up (over 30 s seen);
// the host shares that one enumeration, so waiting for it beats refusing with "unknown app".
const IDENTITY_LIST_WAIT_MS = 45_000;
const NAME_LOOKUP_WAIT_MS = 15_000;
/**
 * Stopping in the settings or the tray menu takes computer control away and the task itself goes
 * on, so the model is told what happened and what it can still do. The island's stop and the stop
 * shortcut end the task as well.
 */
export const STOPPED_BY_USER =
  "用户停止了操作电脑，这次任务的操作授权已撤销；这次任务里不要再调用电脑工具。继续用其他工具完成（网页用 Bot 内置浏览器 browser_open），做不到的部分告诉用户需要他做什么。这只限这次任务：用户之后再要求操作电脑时要重新调用工具，届时会重新检查授权 / The user stopped computer control and this run's grant is revoked; do not call computer tools again in this task. Continue with other tools (web pages in the Bot's built-in browser, browser_open), and tell the user what you need from them for anything left. This applies to this task only: when they ask for the computer again later, call the tools again; permission is checked anew";
/** Why a step was held back for something the person said; nothing was sent. */
export const HELD_FOR_PERSON = {
  added:
    "用户刚补充了一句话，这一步是在看到它之前决定的，所以没有执行。先读用户的话：如果是要停下，就不要再做；是改主意就按新的做；否则这一步还没有做：他们的话没有改变它的话，现在就做，然后再做新的要求 / The person has just added something, and this step was decided before you saw it, so it was not carried out. Read what they said: if they want you to stop, do nothing more; if they changed their mind, follow that; otherwise this step is still open: if what they said does not change it, do it now, then the new request",
  unclear:
    "用户说了很久，没有听清说的是什么，所以这一步没有执行。先读一次界面，再决定下一步；要提交或发送的，先问用户 / The person talked for a long time and what they said was not understood, so this step was not carried out. Read the window once, then decide the next step; ask them before anything is submitted or sent",
  missed:
    '用户在任务进行中说了一句话，但没能传给你，可能是要停下或者改主意，所以这一步没有执行。先问用户刚才说了什么，等他们回答或者说“继续”，再做会改变东西的步骤；看和读可以照常做 / The person said something during this task that could not be passed on to you; it may have been a stop or a change of mind, so this step was not carried out. Ask them what they said and wait until they answer or say "continue" before any step that changes something; looking and reading can go on',
  elsewhere:
    "用户刚说了一句话，没能传给你；这一步是在那之前决定的，所以没有执行。不要马上再做；简短告诉用户这一步没有做，那句话会另外处理 / The person has just said something that could not be passed on to you. This step was decided before it, so it was not carried out. Do not do it again right away; tell them briefly that it was not done and that what they said is handled separately",
  paused:
    "用户让暂停，这一步没有执行 / The person asked to pause, so this step was not carried out",
} as const;
const WHOLE_DISPLAY =
  "整屏截图需要先授权具体应用：请先用 app 指定应用 / A whole-display screenshot needs an app grant first; name an app in `app`";
const NOT_COVERED: Record<"apps" | "coordinates", string> = {
  apps: "用户没有允许操作这个应用，请换办法 / The user did not allow this app; use another approach",
  coordinates:
    "用户没有允许截图点击，请改用界面树操作 / The user did not allow screenshot clicks; use the UI tree instead",
};

const RECLAIM_MS = 2_000;
/** Above the driver's own limit for one call and for ending it. */
const RECLAIM_WAIT_MS = 40_000;

/**
 * Issues and tracks operation grants: one grant and token per run,
 * extended without a card when the Bot's always-list or a routine preauthorization covers the
 * new apps, otherwise through the grant card. The blocklist is checked again before every pass.
 */
export class ComputerGrantService implements ComputerGrantGate {
  private readonly closing = new Map<string, Promise<void>>();
  private readonly grantQueue = new WeakMap<ComputerRun, Promise<void>>();
  private readonly expiring = new WeakMap<ComputerRun, Promise<void>>();
  /** Cancels a run like `chat.abort` (wired by brain's entry, which owns the chat service). */
  abortRun?: (runId: string) => Promise<void>;
  withdrawSpoken?: (runId: string) => Promise<void>;
  /** Display name of the model vendor that receives screenshots; null for a local model. */
  providerName: (botId: string) => string | null = () => null;
  readonly runs: ComputerRuns;
  readonly appChoices: AppChoices;
  private readonly cards = new Map<string, PendingCard>();
  private readonly resolving = new Set<string>();
  private installed?: { at: number; apps: Promise<ComputerApp[]> };
  private blocklistMirrored = false;
  /** The list a fixed command was just looked up in; for the gate of that same run, once. */
  justListed?: { runId: string; at: number; apps: ComputerApp[] };
  private liveCaptureMirrored = false;
  private blocklistSync: Promise<void> = Promise.resolve();
  /** Runs whose computer control the user stopped; they keep running without it until drained. */
  private readonly stoppedRuns = new Set<string>();

  constructor(private readonly local: ComputerContext) {
    this.appChoices = new AppChoices(local);
    this.runs = new ComputerRuns(local, (runId, actor) => this.stopRun(runId, actor));
  }

  isIdle(): boolean {
    return this.runs.map.size === 0 && this.cards.size === 0;
  }

  /** The user took computer control away from this run (stop button, indicator, shortcut). */
  stoppedByUser(runId: string): boolean {
    return this.stoppedRuns.has(runId);
  }

  token(runId: string): string | undefined {
    return this.runs.valid(this.runs.map.get(runId))?.token;
  }

  /** The run's granted apps with the names the user saw on the card. */
  grantedApps(runId: string): readonly ComputerApp[] {
    return this.runs.valid(this.runs.map.get(runId))?.apps ?? [];
  }

  async foreground(
    context: ComputerRunContext,
    step: {
      app: string;
      description: string;
      visibilityReason?: NonNullable<ComputerState["foreground"]>["visibilityReason"];
      raise?: true;
    },
    signal: AbortSignal,
  ): Promise<"allow" | "skip" | "timeout"> {
    const run = this.runs.map.get(context.runId);
    const grant = this.runs.valid(run);
    if (!grant) return "skip";
    const app = await this.heldAppId(context, grant.apps, step.app, signal);
    // A blocklist edit after the grant wins over it.
    if (!app || this.blocked([app])) {
      if (!app)
        this.local.deps.logger.warn(
          `computer foreground skipped run=${context.runId} reason=app_not_in_grant`,
        );
      return "skip";
    }
    return forPerson(context.runId, () => this.runs.foreground(context, { ...step, app }, signal));
  }

  /**
   * The granted app a tool call's app name means, by identity. The model writes the name it knows
   * ("Notepad") while the grant holds the app's ID and the name the system shows ("记事本" on a
   * Chinese Windows); matching only the grant's own spellings skipped every foreground step of
   * such a call without showing the card. The OS alias lookup the host uses to find the app maps
   * any of its names to the same ID; that ID must be one the grant holds.
   */
  private async heldAppId(
    context: ComputerRunContext,
    apps: readonly ComputerApp[],
    name: string,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const bound = this.appChoices.boundId(context, name);
    if (bound) return apps.find((held) => sameAppId(held.id, bound))?.id;
    const direct = apps.find((held) => sameAppId(held.id, name) || sameAppId(held.name, name));
    if (direct) return direct.id;
    const host = this.local.computerHost(context);
    if (!host) return undefined;
    try {
      const { id } = await host.call(
        "host.computer.resolveAppName",
        { name },
        AbortSignal.any([signal, AbortSignal.timeout(NAME_LOOKUP_WAIT_MS)]),
      );
      return id ? apps.find((held) => sameAppId(held.id, id))?.id : undefined;
    } catch {
      signal.throwIfAborted();
      // No identity proven: the step is skipped as before, never matched by a guess.
      return undefined;
    }
  }

  authorize(
    context: ComputerRunContext,
    call: ComputerGateCall,
    signal: AbortSignal,
  ): Promise<ComputerDecision> {
    const stopped = () => this.stoppedRuns.has(context.runId);
    if (stopped()) return Promise.resolve(deny(STOPPED_BY_USER));
    const run = this.runs.ensure(context);
    return abortable(
      this.serialGrant(run, async () => {
        signal.throwIfAborted();
        await this.waitForExpiry(run);
        signal.throwIfAborted();
        return this.authorizeNow(context, call, signal, run);
      }),
      signal,
    ).then(
      // A stop while this call waited (card, pause, install) answers it the same way.
      (decision) => (stopped() ? deny(STOPPED_BY_USER) : decision),
      (error) => {
        if (stopped() && !signal.aborted) return deny(STOPPED_BY_USER);
        throw error;
      },
    );
  }

  private async authorizeNow(
    context: ComputerRunContext,
    call: ComputerGateCall,
    signal: AbortSignal,
    run: ComputerRun,
  ): Promise<ComputerDecision> {
    if (this.appChoices.has(run.runId)) return deny(CHOICE_WAITING);
    if (!isComputerTool(call.tool)) return deny(blockedReason("category_unavailable"));
    const host = this.local.computerHost(context);
    if (!host) return deny(onRunner(context) ? RUNNER_UNAVAILABLE : UNAVAILABLE);
    const target = computerTarget(call.tool, call.input);
    if (!target.ok) return deny(target.reason);
    // A look changes nothing, and what they said reaches the model together with its result. The
    // reads of a plan (`standingOnly`) still wait: the steps after them were written before.
    const looks =
      (call.tool === "ui_tree" || call.tool === "screenshot") && !call.standingOnly && !run.unclear;
    if (!looks || !run.pausedByVoice)
      await forPerson(run.runId, () => this.runs.whilePaused(run, signal));
    // The model gets an added message only after this call has ended: "no, Friday" must not come
    // after the step it was meant to change.
    let held: keyof typeof HELD_FOR_PERSON | undefined = looks
      ? undefined
      : await this.runs.heard(run, signal);
    // Before a card is shown for it. A plan is held at its first step that changes something.
    if (
      !held &&
      (call.tool === "open_app" || call.tool === "open_file") &&
      !this.runs.routine(context.runId) &&
      this.runs.holdForWords(
        run,
        () => true,
        () => false,
      )
    ) {
      held = "missed";
      if (!onRunner(context)) this.runs.heldOpening(context);
    }
    if (held) return deny(HELD_FOR_PERSON[held], "computer_person_added");
    let apps: ComputerApp[];
    let candidates: { wanted: string; apps: ComputerApp[] } | undefined;
    const choice: ChoiceLookup | undefined =
      call.cardOnly || call.standingOnly || onRunner(context)
        ? undefined
        : {
            canAsk: () =>
              !run.closed &&
              !run.paused &&
              !this.stoppedByUser(run.runId) &&
              !!this.local.appChoiceTurn(context),
            missing: (wanted, installed) => {
              candidates = { wanted, apps: similarApps(installed, wanted) };
            },
          };
    try {
      apps = await this.resolveApps(context, target.apps, target.byName, signal, choice);
    } catch (error) {
      signal.throwIfAborted();
      if (
        error instanceof RpcError &&
        error.code === -32602 &&
        error.message === "computer_app_identity_unavailable"
      ) {
        const unavailable = await this.hostUnavailable(context, signal);
        if (unavailable === "permission")
          return deny(PERMISSION_MISSING, "computer_permission_missing");
        if (unavailable === "wayland") return deny(WAYLAND_SESSION, "computer_wayland_session");
        signal.throwIfAborted();
        if (
          candidates &&
          !run.closed &&
          !run.paused &&
          !this.stoppedByUser(run.runId) &&
          this.appChoices.offer(context, candidates.wanted, candidates.apps)
        )
          return deny(CHOICE_WAITING, "computer_app_identity_unavailable");
        this.local.deps.logger.warn(
          JSON.stringify({
            module: "computer-grants",
            event: "app_identity_unavailable",
            reasonCode: "computer_app_identity_unavailable",
            botId: context.botId,
            runId: context.runId,
            tool: call.tool,
          }),
        );
        // The code lets the records page name the reason instead of 「未记录原因」.
        return deny(identityUnavailable(error.data), "computer_app_identity_unavailable");
      }
      throw error;
    }
    signal.throwIfAborted();
    const ids = apps.map((app) => app.id);
    if (this.blocked(ids)) return deny(blockedText(this.local.deps.db, ids));
    // Before any card: asking the person to allow computer use on a browser and then refusing
    // the step in favour of the extension would waste their approval.
    const extensionFirst = await browserAppGuard(
      this.local,
      context,
      { tool: call.tool, args: { ...call.input, app: ids[0] ?? "" } } as ComputerInput,
      signal,
    );
    if (extensionFirst) return deny(extensionFirst, "computer_browser_extension_first");
    const groupId = this.local.permissionScope(context);
    context.permissionGroupId = groupId;
    const restriction = this.local.connectionRestriction(context, call.tool, ids);
    if (restriction) return deny(restriction);
    const always = context.externalRequest
      ? []
      : groupId
        ? [
            ...new Set(
              this.local
                .grants(context.botId, context)
                .flatMap((grant) =>
                  grant.category === "computer" && grant.scope.kind === "apps"
                    ? grant.scope.apps
                    : [],
                ),
            ),
          ].map((id) => ({ id, name: id }))
        : (new BotComputerAlwaysRepo(this.local.deps.db).get(context.botId)?.apps ?? []);
    const result = await evaluateComputerCall(
      this.local,
      context,
      { tool: call.tool, apps: ids, coordinates: target.coordinates, always },
      signal,
    );
    if (result.decision === "deny") return deny(blockedReason(result.reason));
    const latestRestriction = this.local.connectionRestriction(context, call.tool, ids);
    if (latestRestriction) return deny(latestRestriction);
    if (run.closed) return deny(blockedReason("changed"));
    if (
      call.cardOnly &&
      result.decision === "allow" &&
      (allowedByYolo(result) || !ids.every((id) => always.some((app) => sameAppId(app.id, id))))
    )
      return deny(NOT_ALLOWED_YET, COMPUTER_NEEDS_CARD);
    const current = this.runs.valid(run);
    if (
      current &&
      coversApps(current, ids) &&
      (!target.coordinates || current.row.allowCoordinates)
    )
      return {
        ...this.pass(run, apps),
        ...(allowedByYolo(result) ? { yolo: result.risk } : {}),
      };
    const wholeDisplay = !ids.length && !current;
    if (allowedByYolo(result)) {
      // YOLO answers the card the way "allow" would, never the always-list; the grant
      // still ends with the run and the indicator, foreground lock and stop shortcut stay.
      if (wholeDisplay) return deny(WHOLE_DISPLAY);
      await this.extend(run, apps, "yolo", signal, target.coordinates);
      return { ...this.pass(run, apps), yolo: result.risk };
    }
    if (
      result.decision === "allow" ||
      computerPreauthorized(this.local, context, ids, target.coordinates)
    ) {
      await this.extend(
        run,
        apps,
        result.decision === "allow" ? "computer_always_list" : "routine_preauth",
        signal,
      );
      return this.pass(run, apps);
    }
    if (wholeDisplay) return deny(WHOLE_DISPLAY);
    if (call.standingOnly) return deny(NOT_ALLOWED_YET, COMPUTER_NEEDS_CARD);
    return this.ask(run, call, apps, target.coordinates, always, result, signal);
  }

  /** A lasting cause the host reports for not listing any app; undefined when there is none. */
  private async hostUnavailable(
    context: ComputerRunContext,
    signal: AbortSignal,
  ): Promise<"permission" | "wayland" | undefined> {
    const host = this.local.computerHost(context);
    if (!host) return undefined;
    try {
      const status = await host.call(
        "host.computer.status",
        {},
        AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
      );
      const missing = (state: string) => state === "denied" || state === "not_determined";
      if (status.unavailableReason?.toLowerCase().includes("wayland")) return "wayland";
      return missing(status.permissions.accessibility) ||
        missing(status.permissions.screenRecording) ||
        status.unavailableReason?.toLowerCase() === "permission_missing"
        ? "permission"
        : undefined;
    } catch {
      // No status: keep the identity refusal, which is still true.
      signal.throwIfAborted();
      return undefined;
    }
  }

  private async resolveApps(
    context: ComputerRunContext,
    raw: string[],
    byName: boolean,
    signal: AbortSignal,
    choice?: ChoiceLookup,
  ) {
    const host = this.local.computerHost(context);
    if (!host)
      throw new RpcError(
        -32602,
        onRunner(context) ? "runner_computer_unavailable" : "computer_host_unavailable",
      );
    // A bound name fixes identity, not permission: the gate asks as for any other app.
    const bound = raw[0] && this.appChoices.boundId(context, raw[0]);
    if (bound) {
      const granted = this.grantedApps(context.runId).find((app) => sameAppId(app.id, bound));
      if (granted) return [granted];
      const apps = await this.installedApps(
        AbortSignal.any([signal, AbortSignal.timeout(IDENTITY_LIST_WAIT_MS)]),
        context,
      );
      signal.throwIfAborted();
      const app = apps.find((item) => sameAppId(item.id, bound));
      if (!app)
        throw new RpcError(-32602, "computer_app_identity_unavailable", {
          listed: apps.length > 0,
        });
      return [app];
    }
    // Listing the programs takes about 0.2 s. The one the order's own words were just looked up in
    // will do once, for apps allowed for good: no card then shows a name from it.
    const last = this.justListed;
    this.justListed = undefined;
    const allowed = new BotComputerAlwaysRepo(this.local.deps.db).get(context.botId)?.apps ?? [];
    let recent =
      last?.runId === context.runId &&
      Date.now() - last.at < JUST_LISTED_MS &&
      raw.every(
        (value) =>
          last.apps.some((app) => sameAppId(app.id, value)) &&
          allowed.some((app) => sameAppId(app.id, value)),
      )
        ? last.apps
        : undefined;
    const found = await resolveComputerApps(
      raw,
      byName,
      [...this.grantedApps(context.runId)],
      () => {
        const apps = recent;
        recent = undefined;
        if (apps) return Promise.resolve(apps);
        return this.installedApps(
          AbortSignal.any([signal, AbortSignal.timeout(IDENTITY_LIST_WAIT_MS)]),
          context,
        );
      },
      async (name) => {
        try {
          const result = await host.call(
            "host.computer.resolveAppName",
            { name },
            AbortSignal.any([signal, AbortSignal.timeout(NAME_LOOKUP_WAIT_MS)]),
          );
          signal.throwIfAborted();
          return result.id ?? undefined;
        } catch (error) {
          signal.throwIfAborted();
          // A lookup that timed out or failed proves no identity; the caller refuses the name with
          // a plain reason (and close names) instead of failing the whole permission check.
          this.local.deps.logger.warn(
            JSON.stringify({
              module: "computer-grants",
              event: "app_name_lookup_failed",
              error: error instanceof Error ? error.name : typeof error,
              botId: context.botId,
              runId: context.runId,
            }),
          );
          return null;
        }
      },
      true,
      choice,
    );
    found.forEach((app, i) => {
      const name = raw[i];
      if (name && calledWithoutMaker(app, name)) this.appChoices.keep(context.runId, name, app);
    });
    return found;
  }

  /** Resolve identity only; the caller rechecks current connection state synchronously before sending. */
  async dispatchApp(context: ComputerRunContext, tool: string, raw: string, signal: AbortSignal) {
    const [app] = await this.resolveApps(context, [raw], tool === "open_app", signal);
    signal.throwIfAborted();
    if (!app) throw new RpcError(-32602, "computer_app_identity_unavailable");
    return { app: app.id };
  }

  release(runId: string): Promise<void> {
    this.runs.ended(runId);
    return this.takeBack(runId);
  }

  /** Without the end of the run: a pause the person asked for holds its other steps all the same. */
  private takeBack(runId: string): Promise<void> {
    const existing = this.closing.get(runId);
    if (existing) return existing;
    const run = this.runs.map.get(runId);
    if (!run) return Promise.resolve();
    const finished = this.revoke(run);
    this.closing.set(runId, finished);
    return finished;
  }

  /** Only the owner that certified SDK drain may release the foreground lock. */
  drained(runId: string): void {
    this.stoppedRuns.delete(runId);
    this.runs.drained(runId);
    this.local.releaseComputerHost(runId);
    this.closing.delete(runId);
  }

  private async revoke(run: ComputerRun): Promise<void> {
    const runId = run.runId;
    this.runs.close(run);
    if (!run.hadGrant) return;
    // What cannot be written down must not keep the host from taking the computer back below.
    try {
      if (new ComputerGrantsRepo(this.local.deps.db).revokeRun(runId))
        this.local.approvals.audit.append({
          botId: run.botId,
          runId,
          kind: "grant.revoked",
          summary: "Computer operation grant ended / 操作电脑的授权已结束",
          detail: { category: "computer", actor: "system", reasonCode: "run_finished" },
        });
    } catch {
      this.local.deps.logger.error(`computer grant end not recorded run=${runId}`);
    }
    try {
      const host = this.local.computerHost(run.context);
      if (!host) throw new Error("computer_cleanup_failed");
      await host.call("host.computer.grants.revoke", { runId }, AbortSignal.timeout(5000));
    } catch {
      this.local.deps.logger.warn(`computer grant revoke unavailable run=${runId}`);
      void this.reclaim(run).catch(() => {});
      throw new RpcError(-32603, "computer_cleanup_failed");
    }
  }

  /**
   * The host did not confirm in time that this run's input ended. Until it does, no other run gets
   * the mouse; asking again is what keeps that from lasting until the app starts anew.
   */
  private async reclaim(run: ComputerRun): Promise<void> {
    const { runId } = run;
    const { signal } = this.local.shutdown;
    // Whoever waits for the mouse hears of it in time, however long one question to the host takes.
    const told = setTimeout(() => {
      if (this.runs.map.get(runId) === run) this.runs.lock.stick(runId);
    }, RECLAIM_WAIT_MS);
    told.unref();
    while (!signal.aborted) {
      try {
        await delay(RECLAIM_MS, signal);
        // A parked run that came back under the same id has its own grant by now.
        if (this.runs.map.get(runId) !== run) break;
        const host = this.local.computerHost(run.context);
        if (!host) throw new Error("computer_cleanup_failed");
        await host.call(
          "host.computer.grants.revoke",
          { runId },
          AbortSignal.any([signal, AbortSignal.timeout(RECLAIM_WAIT_MS)]),
        );
      } catch {
        // Asked again; a closing app ends the loop.
        continue;
      }
      if (this.runs.map.get(runId) === run) this.drained(runId);
      break;
    }
    clearTimeout(told);
  }

  /**
   * A card waiting when its conversation turns YOLO on is answered like "allow" with the
   * suggested apps for this task, screenshot clicks only if asked for, and no foreground asks.
   */
  async resolveForYolo(approval: Approval) {
    const request = approval.computer;
    const apps = request?.apps.filter((app) => app.suggested && !app.blocked).map((app) => app.id);
    if (!request || !apps?.length) throw new RpcError(-32602, "computer_app_blocked");
    return this.resolve(
      {
        approvalId: approval.id,
        decision: "allow",
        apps,
        duration: "task",
        foregroundAsk: true,
        allowCoordinates: request.coordinatesRequested,
      },
      "yolo",
    );
  }

  /** `computer.grant.resolve`: the card's choice, then the shared approval resolution. */
  async resolve(
    params: ComputerGrantResolve,
    by: "user" | "yolo" = "user",
    signal = this.local.shutdown.signal,
  ): Promise<{ ok: true; grant: ComputerGrant | null }> {
    const id = params.approvalId;
    if (this.resolving.has(id)) throw new RpcError(-32602, "approval_changed");
    this.resolving.add(id);
    try {
      return await this.resolveCard(params, by, signal);
    } finally {
      this.resolving.delete(id);
    }
  }

  private async resolveCard(
    params: ComputerGrantResolve,
    by: "user" | "yolo",
    signal: AbortSignal,
  ): Promise<{ ok: true; grant: ComputerGrant | null }> {
    signal.throwIfAborted();
    this.local.approvals.pauseExpiredChat(params.approvalId);
    const card = this.cards.get(params.approvalId);
    const pauses = new ApprovalPausesRepo(this.local.deps.db);
    if (!card || pauses.get(params.approvalId)) {
      const stored = new ApprovalsRepo(this.local.deps.db).get(params.approvalId);
      if (!pauses.get(params.approvalId) || !stored?.computer || stored.status !== "pending")
        throw new RpcError(-32602, "Approval is no longer pending");
      if (by !== "user")
        throw new RpcError(-32602, "Paused approval requires a one-time user decision");
      if (params.decision === "allow") {
        if (
          params.duration === "always" ||
          params.always ||
          params.preauthorize ||
          params.apps.some(
            (id) => !stored.computer?.apps.some((app) => sameAppId(app.id, id) && !app.blocked),
          )
        )
          throw new RpcError(-32602, "Paused computer approval requires the offered apps");
        pauses.choice(params.approvalId, params);
      }
      try {
        await this.local.approvals.resolve(params.approvalId, params.decision, false, false, by);
      } catch (error) {
        if (params.decision === "allow") pauses.clearChoice(params.approvalId, params);
        throw error;
      }
      return { ok: true, grant: null };
    }
    if (params.decision === "deny") {
      await this.local.approvals.resolve(params.approvalId, "deny", false, false, by);
      return { ok: true, grant: null };
    }
    const installed = await this.installedApps(
      AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    );
    signal.throwIfAborted();
    this.local.approvals.pauseExpiredChat(params.approvalId);
    if (pauses.get(params.approvalId)) return this.resolveCard(params, by, signal);
    card.chosen = chooseOnCard(
      this.local,
      card,
      params,
      (id) => installed.find((app) => sameAppId(app.id, id))?.name ?? id,
    );
    card.yolo = by === "yolo";
    try {
      await this.local.approvals.resolve(params.approvalId, "allow", false, false, by);
    } catch (error) {
      card.chosen = undefined;
      card.yolo = false;
      if (
        pauses.get(params.approvalId) &&
        new ApprovalsRepo(this.local.deps.db).get(params.approvalId)?.status === "pending"
      )
        return this.resolveCard(params, by, signal);
      throw error;
    }
    return { ok: true, grant: card.row ?? null };
  }

  /** Takes the computer away from the Bot's runs; their tasks go on (`computer.stop`). */
  async stop(botId: string): Promise<void> {
    this.appChoices.stop(botId);
    await Promise.all(this.runs.ofBot(botId).map((run) => this.stopRun(run.runId, "user")));
  }

  /** Installed apps from the host, cached briefly; empty where unsupported. */
  installedApps(signal: AbortSignal, context?: ComputerRunContext): Promise<ComputerApp[]> {
    const host = context ? this.local.computerHost(context) : this.local.deps.host.computer;
    if (!host) return Promise.resolve([]);
    if (!context && this.installed && Date.now() - this.installed.at < INSTALLED_TTL_MS)
      return this.installed.apps;
    const apps = host.call("host.computer.installedApps", {}, signal).then(
      (result) => (result.supported ? result.apps.map(({ id, name }) => ({ id, name })) : []),
      () => {
        this.installed = undefined;
        return [];
      },
    );
    if (!context) this.installed = { at: Date.now(), apps };
    return apps;
  }

  /** Mirrors the blocklist into the host's driver check (defence in depth). */
  mirrorBlocklist(): Promise<void> {
    const next = this.blocklistSync.then(() => this.syncBlocklist());
    this.blocklistSync = next.catch(() => {
      /* The requesting RPC observes failure; later syncs may repair it. */
    });
    return next;
  }

  /** Sends the user's live-capture switch to the host, which starts with it off. */
  async mirrorLiveCapture(): Promise<void> {
    this.liveCaptureMirrored = false;
    const guard = this.local.deps.host.computerGuard;
    if (!guard) return;
    const enabled = new ComputerSettingsRepo(this.local.deps.db).get().liveCapture === true;
    await guard.call("host.computerGuard.liveCapture", { enabled }, AbortSignal.timeout(5000));
    this.liveCaptureMirrored = true;
  }

  private async syncBlocklist(): Promise<void> {
    const guard = this.local.deps.host.computerGuard;
    if (!guard) {
      this.blocklistMirrored = false;
      this.local.deps.logger.warn("computer blocklist mirror unavailable");
      throw new RpcError(-32603, "computer_blocklist_unavailable");
    }
    try {
      const appIds = new AppBlocklistRepo(this.local.deps.db).list().map((entry) => entry.appId);
      await guard.call("host.computerGuard.blocklist", { appIds }, AbortSignal.timeout(5000));
      this.blocklistMirrored = true;
    } catch {
      this.blocklistMirrored = false;
      this.local.deps.logger.warn("computer blocklist mirror unavailable");
      // '*' is a deny-all mirror, never an app grant. If transport is down, revoke every
      // existing token as well; no new grant may be installed until a later sync succeeds.
      const sealed = await Promise.allSettled([
        guard.call("host.computerGuard.blocklist", { appIds: ["*"] }, AbortSignal.timeout(5000)),
        ...[...this.runs.map.values()].map((run) => this.release(run.runId)),
      ]);
      if (sealed.some((result) => result.status === "rejected"))
        this.local.deps.logger.warn("computer blocklist fail-closed drain unconfirmed");
      throw new RpcError(-32603, "computer_blocklist_unavailable");
    }
  }

  dispose(): void {
    this.appChoices.dispose();
    this.runs.dispose();
  }

  private blocked(ids: readonly string[]): boolean {
    return ids.length > 0 && new AppBlocklistRepo(this.local.deps.db).blockedAmong(ids).size > 0;
  }

  private pass(run: ComputerRun, apps: ComputerApp[]) {
    if (apps[0]) run.app = apps[0];
    run.stepCount++;
    this.runs.changed(run);
    return { allow: true };
  }

  /**
   * Revokes the run's computer control and lets the run continue: its next computer call, and
   * one still in flight, get STOPPED_BY_USER as their result. The island's stop and the shortcut
   * end the task on top of this (`ComputerRuns.onAction`). Otherwise the run is aborted only when
   * the host cannot confirm the revoke, because native input may still be running.
   */
  private async stopRun(runId: string, actor: "user" | "shortcut"): Promise<void> {
    const run = this.runs.map.get(runId);
    if (!run || this.stoppedRuns.has(runId)) return;
    this.appChoices.close(runId);
    this.stoppedRuns.add(runId);
    this.runs.markStopped(runId);
    void this.withdrawSpoken?.(runId).catch(() => {
      // The computer is taken back all the same; what waits can be stopped in the chat.
    });
    try {
      this.local.approvals.audit.append({
        botId: run.botId,
        runId,
        kind: "grant.revoked",
        summary: "Computer operation stopped by the user / 用户停止了操作电脑",
        detail: {
          category: "computer",
          actor: "user",
          reasonCode: actor === "shortcut" ? "computer_stop_shortcut" : "computer_stop",
        },
      });
    } catch {
      // A stop that cannot be written down still has to take the computer back.
      this.local.deps.logger.error(`computer stop not recorded run=${runId}`);
    }
    // A card still asking for more apps, or to come and help, would otherwise hold the run for
    // its whole wait.
    this.local.computerHandoff.cancelRun(runId);
    for (const [approvalId, card] of this.cards)
      if (card.context.runId === runId)
        await this.local.approvals.resolve(approvalId, "deny", false, false, "user").catch(() => {
          // Already answered or expired: the waiting call settles on its own.
        });
    try {
      await this.takeBack(runId);
    } catch (error) {
      await this.abortRun?.(runId);
      throw error;
    }
    // The host revoked the token and drained its driver calls, so no native input remains; other
    // Bots need not wait for this run's end to get the foreground.
    this.runs.lock.release(runId);
  }

  /** Extends (or creates) the run's grant without a card: always-list, routine preauth or YOLO. */
  private async extend(
    run: ComputerRun,
    apps: ComputerApp[],
    reasonCode: string,
    signal: AbortSignal,
    /** YOLO only: the call needs screenshot clicks, which the always-list never covers. */
    coordinates = false,
  ): Promise<void> {
    const current = this.runs.valid(run);
    const { token, hash } = newGrantToken();
    const row = createGrantRow(this.local.deps.db, this.local.approvals.audit, {
      context: run.context,
      options: {
        apps: unionApps(current?.apps ?? [], apps),
        duration: current?.row.duration ?? "task",
        // YOLO bypasses foreground confirmation dynamically; switching it off restores this
        // ordinary grant default rather than retaining a silent foreground exemption.
        foregroundAsk: current?.row.foregroundAsk ?? true,
        allowCoordinates: (current?.row.allowCoordinates ?? false) || coordinates,
        ...(current ? { expiresAt: current.row.expiresAt } : {}),
      },
      hash,
      approvalId: null,
      previous: current,
      actor: "system",
      reasonCode,
    });
    await this.install(run, row, token, unionApps(current?.apps ?? [], apps), signal);
  }

  private async install(
    run: ComputerRun,
    row: ComputerGrant,
    token: string,
    apps: ComputerApp[],
    signal: AbortSignal,
  ): Promise<RunGrant> {
    const host = this.local.computerHost(run.context);
    const grant: RunGrant = { row, token, apps, expiresAt: Date.parse(row.expiresAt) };
    let previous: RunGrant | undefined;
    run.hadGrant = true;
    try {
      // The previous grant can expire while policy/approval is awaiting user input.
      await this.waitForExpiry(run);
      signal.throwIfAborted();
      previous = run.grant;
      // A runner without computer control is an expected state, not an internal failure.
      if (!host)
        throw onRunner(run.context)
          ? new RpcError(-32602, "runner_computer_unavailable")
          : new RpcError(-32603, "computer_host_unavailable");
      if (!run.context.runWorkplace?.boundary.location?.target.startsWith("runner:")) {
        if (!this.blocklistMirrored) await this.mirrorBlocklist();
        if (!this.liveCaptureMirrored)
          await this.mirrorLiveCapture().catch(() => {
            // Only how screenshots are taken: they use the ordinary path, and the next grant retries.
            this.local.deps.logger.warn("computer live capture mirror unavailable");
          });
      }
      await registerGrant(
        host,
        grant,
        signal,
        onRunner(run.context) ? undefined : run.context.conversationId,
      );
    } catch (error) {
      new ComputerGrantsRepo(this.local.deps.db).revoke(row.id);
      throw error;
    }
    if (run.closed) {
      // The run ended while the host was registering: undo instead of leaking a live token.
      new ComputerGrantsRepo(this.local.deps.db).revoke(row.id);
      void host
        .call("host.computer.grants.revoke", { token }, AbortSignal.timeout(5000))
        .catch(() => this.local.deps.logger.warn("computer grant revoke unavailable"));
      throw new RpcError(-32001, "Run stopped");
    }
    run.grant = grant;
    if (previous && previous.token !== token)
      void host
        .call("host.computer.grants.revoke", { token: previous.token }, AbortSignal.timeout(5000))
        .catch(() => this.local.deps.logger.warn("computer grant revoke unavailable"));
    clearTimeout(run.expiry);
    run.expiry = setTimeout(
      () => this.expire(run, grant),
      Math.max(0, grant.expiresAt - Date.now()),
    );
    run.expiry.unref?.();
    this.runs.changed(run);
    return grant;
  }

  private serialGrant<T>(run: ComputerRun, action: () => Promise<T>): Promise<T> {
    const pending = (this.grantQueue.get(run) ?? Promise.resolve()).then(action);
    this.grantQueue.set(
      run,
      pending.then(
        () => {},
        () => {
          // Callers observe failure; expiring separately retains unconfirmed drain failures.
        },
      ),
    );
    return pending;
  }

  private async waitForExpiry(run: ComputerRun): Promise<void> {
    // Failed drain stays a barrier; clock expiry must also work before its timer is dispatched.
    await this.expiring.get(run);
    if (run.grant && run.grant.expiresAt <= Date.now()) await this.expireNow(run, run.grant);
  }

  private expire(run: ComputerRun, grant: RunGrant) {
    void this.serialGrant(run, () => this.expireNow(run, grant)).catch(() => {
      // expireNow logs failure and retains its barrier for subsequent authorization.
    });
  }

  private async expireNow(run: ComputerRun, grant: RunGrant): Promise<void> {
    if (run.grant !== grant) return;
    run.grant = undefined;
    const lease = this.runs.lock.pin(run.runId);
    const drain = (async () => {
      this.runs.changed(run);
      const host = this.local.computerHost(run.context);
      if (!host) throw new RpcError(-32603, "computer_cleanup_failed");
      await host.call(
        "host.computer.grants.revoke",
        { token: grant.token },
        AbortSignal.timeout(5000),
      );
      if (lease) this.runs.lock.release(lease);
    })().catch(() => {
      this.local.deps.logger.warn("computer grant revoke unavailable");
      throw new RpcError(-32603, "computer_cleanup_failed");
    });
    this.expiring.set(run, drain);
    await drain;
    this.expiring.delete(run);
  }

  private async ask(
    run: ComputerRun,
    call: LocalToolCall,
    apps: ComputerApp[],
    coordinates: boolean,
    always: ComputerApp[],
    result: PolicyResult,
    signal: AbortSignal,
  ): Promise<ComputerDecision> {
    const { context } = run;
    const current = this.runs.valid(run);
    const reason: ComputerApprovalRequest["reason"] =
      current &&
      coversApps(
        current,
        apps.map((app) => app.id),
      )
        ? "coordinates"
        : current
          ? "new_app"
          : run.hadGrant
            ? "expired"
            : "first";
    const { payload, offered } = cardPayload(this.local, {
      requested: apps,
      previous: current,
      always,
      coordinates,
      reason,
      providerName: this.providerName(context.botId),
      modelAcceptsImages: context.modelAcceptsImages === true,
    });
    const card = newCard(context, offered, current);
    const ids = apps.map((app) => app.id);
    const canPreauthorizeApps =
      !!context.routineRunId &&
      context.routineSource === "routine" &&
      !coordinates &&
      ids.length > 0;
    let requestedApproval: Approval | undefined;
    let status: Awaited<ReturnType<ComputerContext["approvals"]["request"]>>;
    try {
      status = await forPerson(context.runId, () =>
        this.local.approvals.request(
          { ...context, signal },
          call,
          explainPolicyResult(
            { ...result, decision: "ask", canRemember: false },
            "boundary",
            "computer_grant_required",
          ),
          { available: true, reason: "command_isolation_not_applicable" },
          async () =>
            cardStillAllowed(
              this.local,
              card,
              await evaluateComputerCall(
                this.local,
                context,
                { tool: call.tool, apps: ids, coordinates: coordinates, always },
                signal,
              ),
            ),
          () => commitCard(this.local, card),
          {
            requested: (approval) => {
              requestedApproval = approval;
              card.approvalId = approval.id;
              this.cards.set(approval.id, card);
            },
            resolved: () => {},
            resuming: (value) => {
              const choice = ComputerGrantResolveSchema.parse(value);
              if (choice.decision !== "allow")
                throw new RpcError(-32602, "computer_grant_resolve_required");
              card.chosen = chooseOnCard(
                this.local,
                card,
                choice,
                (id) => offered.find((app) => sameAppId(app.id, id))?.name ?? id,
              );
              card.approvalId = choice.approvalId;
            },
          },
          context.routineRunId
            ? {
                available: canPreauthorizeApps,
                ...(canPreauthorizeApps
                  ? {
                      scope: {
                        category: "computer" as const,
                        scope: { kind: "apps" as const, apps: ids },
                      },
                    }
                  : { nonRememberableReason: "unrestricted_computer" as const }),
                allow: () => {},
              }
            : undefined,
          {
            computer: payload,
            title: (language) => cardTitle(this.local, context.botId, language),
          },
        ),
      );
    } finally {
      if (card.approvalId) this.cards.delete(card.approvalId);
    }
    if (context.routineRunId && coordinates && requestedApproval) {
      this.local.recordNonRememberable?.(context, {
        category: "computer",
        reason: "unrestricted_computer",
        summary: {
          zh: requestedApproval.localized?.zh.title ?? requestedApproval.title,
          en: requestedApproval.localized?.en.title ?? requestedApproval.title,
        },
      });
    }
    if (status !== "allowed" || !card.row || !card.chosen) {
      if (
        context.routineRunId &&
        requestedApproval &&
        (status === "expired" || status === "auto_denied")
      ) {
        const appNames = apps.map((app) => app.name).join(", ");
        this.local.recordBlockedStep?.(context, {
          approvalId: requestedApproval.id,
          toolCallId: call.id,
          tool: call.tool,
          category: "computer",
          title: {
            zh: requestedApproval.localized?.zh.title ?? requestedApproval.title,
            en: requestedApproval.localized?.en.title ?? requestedApproval.title,
          },
          summary: {
            zh: appNames ? `操作应用：${appNames}` : requestedApproval.title,
            en: appNames ? `Operate app(s): ${appNames}` : requestedApproval.title,
          },
          operationHash: createHash("sha256")
            .update(JSON.stringify(["computer-step-v1", call.tool, ids, coordinates]))
            .digest("hex"),
          canPreauthorize: canPreauthorizeApps,
          preauthorizeScope: canPreauthorizeApps
            ? { category: "computer", scope: { kind: "apps", apps: ids } }
            : null,
          nonPreauthorizableReason: canPreauthorizeApps ? null : "unrestricted_computer",
          blockedAt: new Date().toISOString(),
        });
      }
      return deny(
        status === "cancelled"
          ? "已停止 / Stopped"
          : status === "expired" || status === "auto_denied"
            ? context.routineRunId
              ? "这一步操作电脑因审批超时暂未执行（已记入运行记录，用户稍后可允许并补跑这一步）。请跳过这一步，继续其余互不依赖的工作。 / This computer step was skipped because approval timed out (recorded so the user can allow and rerun it later). Skip only this step and continue remaining independent work."
              : CARD_UNANSWERED
            : CARD_DECLINED,
      );
    }
    if (context.routineRunId && !card.chosen.allowCoordinates)
      this.local.recordAllowed?.(
        context,
        card.chosen.apps.map((app) => app.id),
      );
    if (card.chosen.preauthorize) this.local.deps.peer.emit("routines.changed", {});
    const grant = await this.install(run, card.row, card.token, card.chosen.apps, signal);
    if (!context.runWorkplace?.boundary.location?.target.startsWith("runner:"))
      this.prepareAutomation(grant.apps.map((app) => app.id));
    if (!coversApps(grant, ids)) return deny(NOT_COVERED.apps);
    if (coordinates && !grant.row.allowCoordinates) return deny(NOT_COVERED.coordinates);
    return this.pass(run, apps);
  }

  /** Ask macOS for Automation consent now, while the user who clicked "allow" is present. */
  private prepareAutomation(apps: string[]) {
    void this.local.deps.host.computerGuard
      ?.call("host.computerGuard.prepareAutomation", { apps }, AbortSignal.timeout(10_000))
      .catch(() => this.local.deps.logger.warn("computer automation warm-up unavailable"));
  }
}
