import { join } from "node:path";
import { browserPrivateOrigin } from "@pibot/policy";
import {
  BOT_BROWSER_APP_ID,
  type ComputerStepAction,
  credentialSiteLabel,
  type PersonBrowser,
  RpcError,
} from "@pibot/protocol-base";
import type { BrowserToolPort, ToolCallView } from "@pibot/tools/runtime";
import type { PreparedTool } from "../../../core/local-types.ts";
import { runYolo } from "../../../core/yolo.ts";
import {
  FolderLockError,
  folderLockText,
} from "../../../resources/workplaces/folder-write-lock.ts";
import type { BrowserActionInput, BrowserActionResult } from "../../browser/port.ts";
import { approveDerived } from "../derived-approval.ts";
import type { LocalRun } from "../local-run.ts";
import { readTemporaryBrowserPage } from "./browser-fetch.ts";
import { accountChoice } from "./browser-login.ts";
import { composerKey } from "./browser-publish.ts";
import { browserRetryBoundary, stopBrowserRetries } from "./browser-retry-boundary.ts";
import { browserName, chooseBrowser, chosenBrowser } from "./chosen-browser.ts";
import { handedOverText, mayHandOver, spokenBrowser } from "./spoken-browser.ts";

export function createBrowserToolPort(run: LocalRun): BrowserToolPort {
  const { local, context } = run;
  const service = () => local.browser.forContext(context);
  // A step on a snapshot ref read "点击 e2"; the latest snapshot names the element, as on the
  // browser_run card. Without a name the records page says what kind of element it was.
  const namedStep = (action: ComputerStepAction, tab: string): ComputerStepAction => {
    if (!["click", "type", "select"].includes(action.kind) || !action.subject) return action;
    if (!/^e[1-9][0-9]{0,6}$/.test(action.subject)) return action;
    const name = local.deps.redactor
      .redact(
        local.browserComposer.element(composerKey(local, context, tab), action.subject)?.name ?? "",
      )
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
      .trim()
      .slice(0, 80);
    return name ? { ...action, subject: name } : action;
  };
  // The step on its way went to the person's browser, so its record must not name the Bot's.
  let handing: { browser?: PersonBrowser } | undefined;
  /**
   * No extension to open the page with: the address goes to the person's browser, after the host
   * found it allowed by the same rules as any other. The system opens its default browser, and
   * `named` starts another one; `browser` is what either is called, where that is known.
   */
  const handOver = async (
    url: string,
    signal: AbortSignal,
    { named, browser = named }: { named?: PersonBrowser; browser?: PersonBrowser },
  ): Promise<BrowserActionResult> => {
    handing = { ...(browser ? { browser } : {}) };
    const open = local.deps.host.openExternal;
    if (!open) throw new RpcError(-32603, "browser_user_browser_unavailable");
    signal.throwIfAborted();
    try {
      await (named ? open(url, signal, named) : open(url, signal));
    } catch {
      signal.throwIfAborted();
      // Not another browser instead: the person says which one it should be.
      if (named) throw new RpcError(-32603, `browser_not_started_${named}`);
      throw new RpcError(-32603, "browser_hand_over_failed");
    }
    if (browser) chooseBrowser(local, context, browser);
    const { hostname } = new URL(url);
    local.approvals.audit.append({
      botId: context.botId,
      runId: context.runId,
      kind: "exec.finished",
      summary: browser
        ? `Handed an address to ${browserName(browser)} / 已把网址交给 ${browserName(browser)}`
        : "Handed an address to the default browser / 已把网址交给默认浏览器",
      detail: {
        actor: "automatic",
        toolName: "browser_open",
        target: hostname,
        domain: hostname,
        source: context.routineSource ?? context.auditSource ?? "chat",
      },
    });
    return { text: handedOverText(url, browser), handedOver: true };
  };
  return {
    assertRun: () => service().assertRun(context),
    retryBoundary: (tool) => browserRetryBoundary(context, tool),
    stopRetries: (reason) => stopBrowserRetries(local, context, reason),
    isYolo: () => runYolo(local, context),
    pauseTakeover: () => context.executionClock?.pause("browser_takeover"),
    resumeTakeover: () => context.executionClock?.resume("browser_takeover"),
    approveInitialSite: (preparedView) => {
      const prepared = preparedView as PreparedTool;
      if (prepared.call.tool === "browser_open" && prepared.result.domain)
        service().approveSite(context, prepared.result.domain);
      if (prepared.browserPublish && prepared.confirmedNow) {
        const domain = prepared.result.domain ?? prepared.browserPublish.site;
        if (domain && !domain.includes(":")) {
          // A confirmed publish card already approved sending on this site for this run; arming
          // submitSites avoids a redundant second browser_submit prompt on a follow-up turn.
          if (!prepared.result.privateTargets?.length) service().approveSite(context, domain);
          service().approveSubmit(context, domain);
        }
      }
    },
    configure: async (preparedView, writeRoot, signal, force = false) => {
      const prepared = preparedView as PreparedTool;
      const browser = service();
      if (prepared.call.tool === "browser_login") {
        await browser.configure(
          context,
          browser.rules(context, prepared, writeRoot, browser.writeAllowed(context) === true),
          signal,
          force,
        );
        return;
      }
      let allowed = browser.writeAllowed(context);
      if (allowed === undefined && writeRoot) {
        const write = await run.prepare(downloadCall(prepared.call.id, writeRoot), signal);
        allowed = write.result.decision === "allow";
        browser.setWriteAllowed(context, allowed);
      }
      const locked = !!writeRoot && (await local.writeLocks.isHeld(context.runId, [writeRoot]));
      await browser.configure(
        context,
        browser.rules(context, prepared, locked ? writeRoot : undefined, allowed === true),
        signal,
        force,
      );
    },
    action: async (input, signal) => {
      const triedUserBrowser = () => {
        context.browserFailures ??= {};
        context.browserFailures.userBrowserTried = true;
      };
      handing = undefined;
      const act = (step: typeof input) =>
        service().action(context.botId, step as BrowserActionInput, signal, context.runId);
      // The browser named now, else the one this conversation used, else the default one.
      const before = chosenBrowser(local, context);
      let wanted: PersonBrowser | undefined;
      if (input.tool === "browser_open") {
        const { browser: named, ...args } = input.args;
        if (args.userBrowser !== false) {
          wanted = named === "default" ? undefined : (named ?? before);
          if (named) chooseBrowser(local, context, wanted);
        }
        // Without `userBrowser` the setting decides alone; the choice here plays no part in it.
        const browser = args.userBrowser ? (wanted ?? named) : undefined;
        input = { ...input, args: { ...args, ...(browser ? { browser } : {}) } };
      }
      if (input.tool === "browser_open" && input.args.userBrowser) {
        triedUserBrowser();
        if (spokenBrowser(local, context))
          input = { ...input, args: { ...input.args, handOver: true } };
      }
      const result = await act(input)
        .catch((error: unknown) => {
          // Typed: only once the extension could not be reached or started. Spoken asks at once.
          if (
            error instanceof RpcError &&
            error.message === "browser_user_browser_unavailable" &&
            input.tool === "browser_open" &&
            input.args.userBrowser &&
            !input.args.handOver &&
            local.deps.host.openExternal &&
            mayHandOver(local, context)
          ) {
            input = { ...input, args: { ...input.args, handOver: true } };
            return act(input);
          }
          throw error;
        })
        .catch((error: unknown) => {
          // The extension cannot do this step: computer use on that browser is the way on.
          if (
            error instanceof RpcError &&
            (error.message === "browser_extension_update_required" ||
              error.message === "browser_user_browser_step_unsupported")
          )
            triedUserBrowser();
          throw error;
        });
      if (input.tool === "browser_open" && input.args.handOver && result.handOver) {
        if (result.handOver.allowed === true) {
          const { browser, isDefault } = result.handOver;
          try {
            return await handOver(input.args.url, signal, {
              ...(wanted && !isDefault ? { named: wanted } : {}),
              ...(browser ? { browser } : {}),
            });
          } catch (error) {
            // A browser that does not start is not what the conversation uses.
            if (wanted) chooseBrowser(local, context, before === wanted ? undefined : before);
            throw error;
          }
        }
        handing = { ...(wanted ? { browser: wanted } : {}) };
        return { text: result.text, blocked: [result.handOver.blocked] };
      }
      if (result.browser) {
        chooseBrowser(local, context, result.browser);
        const name = browserName(result.browser);
        result.text += `\n在用户的 ${name} 里打开 / Opened in the user's ${name}`;
      }
      if (["browser_network", "browser_request", "browser_secret"].includes(input.tool)) {
        const args = input.args as {
          origin?: string;
          kind?: string;
          name?: string;
          method?: string;
        };
        local.approvals.audit.append({
          botId: context.botId,
          runId: context.runId,
          kind: "exec.finished",
          summary: "Browser network operation / 浏览器网络操作",
          detail: {
            actor: "automatic",
            toolName: input.tool,
            target: args.origin,
            reason: [args.kind ?? args.method, args.name].filter(Boolean).join(": "),
          },
        });
      }
      if (input.tool === "browser_open" && result.localFile)
        local.approvals.audit.append({
          botId: context.botId,
          runId: context.runId,
          // Opening a workplace file is a file read, not a command, so the records page
          // lists it with the other file operations instead of under "run".
          kind: "file.read",
          summary: "Opened a workplace file in the Bot browser / 在 Bot 浏览器打开工作位置文件",
          detail: {
            actor: "automatic",
            toolName: "browser_open",
            category: "read_file",
            path: result.localFile.relativePath,
            target: result.localFile.relativePath,
            fileExtension: result.localFile.extension,
            source: context.routineSource ?? context.auditSource ?? "chat",
            ...((context.permissionGroupId ?? context.groupId)
              ? { groupId: context.permissionGroupId ?? context.groupId }
              : {}),
          },
        });
      return result;
    },
    readTemporary: (prepared, url, signal) => readTemporaryBrowserPage(run, prepared, url, signal),
    screenshot: async (page, signal) => {
      const host = service().host;
      if (!host) throw new RpcError(-32603, "browser_unavailable");
      const shot = await host.call(
        "host.browser.screenshot",
        { botId: context.botId, runId: context.runId, tab: page.tab },
        signal,
      );
      return shot.image;
    },
    recordStep: (input) =>
      local.computerSteps.record(context, {
        toolCallId: input.toolCallId,
        app: {
          id: BOT_BROWSER_APP_ID,
          name: handing
            ? handing.browser
              ? browserName(handing.browser)
              : context.language === "zh"
                ? "默认浏览器"
                : "Default browser"
            : context.language === "zh"
              ? "Bot 浏览器"
              : "Bot browser",
        },
        method: "browser",
        stage: "background",
        target: input.target,
        action: namedStep(input.action, input.page?.tab ?? ""),
        result: input.result,
        ...(input.image ? { image: input.image } : {}),
        ...(input.page
          ? { page: { url: input.page.url.slice(0, 2048), title: input.page.title.slice(0, 500) } }
          : {}),
      }),
    auditInspection: (tool, toolCallId) => {
      local.approvals.audit.append({
        botId: context.botId,
        runId: context.runId,
        kind: "exec.finished",
        summary: "Browser inspection / 浏览器检查",
        detail: {
          actor: "automatic",
          toolName: tool,
          toolCallId,
          source: context.routineSource ?? context.auditSource ?? "chat",
        },
      });
    },
    authorizeBlocked: (call, entry, writeRoot, signal) =>
      authorizeBlocked(run, call, entry, writeRoot, signal, !!handing),
    googleCompatibility: () => service().googleCompatibility(context.botId),
    observe: (page) => service().observe(context.botId, page),
    forgetPage: () => service().forgetPage(context.botId),
    takeUserOpened: () => service().takeUserOpened(context.botId),
    takeHandBack: () => service().takeHandBack(context.botId),
    loginSelection: (preparedView) => {
      const prepared = preparedView as PreparedTool;
      const login = prepared.login;
      const pageUrl = service().pageUrl(context.botId);
      // The card's answer wins over the model's name, an earlier approval for this site
      // comes next, then the display name the model passed; `accountChoice` only matches one.
      const account = prepared.call.input.account;
      const chosen = login
        ? (local.credentials.takeChoice(context.runId, prepared.call.id) ??
          local.credentials.approvedInRun(context.runId, login.site) ??
          accountChoice(login, typeof account === "string" ? account : undefined)?.id ??
          (login.accounts.length === 1 ? login.accounts[0]?.id : undefined))
        : undefined;
      return {
        available: !!local.deps.host.credentials && !!local.deps.host.browser,
        ...(login ? { login } : {}),
        ...(pageUrl ? { pageUrl } : {}),
        ...(chosen ? { chosen } : {}),
        ...(chosen
          ? { label: login?.accounts.find((account) => account.id === chosen)?.label ?? "***" }
          : {}),
      };
    },
    fillLogin: async (preparedView, chosen, signal) => {
      const prepared = preparedView as PreparedTool;
      const login = prepared.login;
      const host = local.deps.host.credentials;
      run.assertDispatch(prepared);
      const currentPage = service().pageUrl(context.botId);
      const candidates = currentPage
        ? local.credentials.candidates(context.botId, currentPage, login?.site)
        : undefined;
      if (!host || !login || !currentPage || JSON.stringify(candidates) !== JSON.stringify(login))
        throw new RpcError(-32602, "credential_not_allowed");
      const secret = await local.credentials.secretFor(context.botId, chosen, currentPage, signal);
      run.assertDispatch(prepared);
      secret.assertCurrent();
      return host.call(
        "host.browser.fillLogin",
        {
          botId: context.botId,
          ...(service().groupId ? { groupId: service().groupId } : {}),
          runId: context.runId,
          site: secret.record.site,
          username: secret.username,
          password: secret.password,
          ...(secret.totp ? { totp: secret.totp, totpExpiresAt: secret.totpExpiresAt } : {}),
        },
        signal,
      );
    },
    auditLogin: (chosen, site, label, toolCallId, reasonCode) => {
      local.approvals.audit.append({
        botId: context.botId,
        runId: context.runId,
        kind: "credential.filled",
        summary: "Saved account filled",
        detail: {
          actor: "system",
          credentialId: chosen,
          domain: credentialSiteLabel(site).slice(0, 200),
          target: label,
          toolCallId,
          reasonCode,
        },
      });
    },
    completeLogin: (site, chosen, page) => {
      local.credentials.approveInRun(context.runId, site, chosen);
      service().observe(context.botId, page);
      const domain = hostname(page.url);
      if (domain) service().approveSubmit(context, domain);
    },
  };
}

function downloadCall(id: string, writeRoot: string) {
  return { id, tool: "write_file", input: { path: join(writeRoot, "downloads"), content: "" } };
}

async function authorizeBlocked(
  run: LocalRun,
  call: ToolCallView,
  entry: Parameters<BrowserToolPort["authorizeBlocked"]>[1],
  writeRoot: string | undefined,
  signal: AbortSignal,
  handing: boolean,
): Promise<{ approved: boolean; note?: string }> {
  const { local, context } = run;
  if (entry.kind === "site" || entry.kind === "submit") {
    const submit = entry.kind === "submit";
    // The card says whose browser it is; a typed task's card stays as it was with the extension.
    const theirs =
      call.tool === "browser_open" &&
      call.input.userBrowser === true &&
      (handing || spokenBrowser(local, context));
    const answer = await approveDerived(
      run,
      {
        id: call.id,
        tool: "browser_open",
        input: { url: entry.url, ...(theirs ? { userBrowser: true } : {}) },
      },
      signal,
      {
        ...(submit
          ? {
              submit: true,
              display: { id: call.id, tool: "browser_submit", input: { url: entry.url } },
            }
          : {}),
      },
    );
    if (typeof answer === "string") return { approved: false, note: answer };
    // An allowed private/intranet origin stays in privateOrigins, never in public sites.
    if (
      !submit &&
      (answer.result.reason === "private_network_run_approved" ||
        answer.result.grantScope?.kind === "private_origin")
    )
      return { approved: true };
    const domain = answer.result.domain ?? entry.domain;
    if (!domain) return { approved: false };
    // Site lists hold domain names; an IPv6 page's form post is simply asked again next time.
    if (domain.includes(":")) return { approved: true };
    if (submit) local.browser.approveSubmit(context, domain);
    else local.browser.approveSite(context, domain);
    return { approved: true };
  }
  // A link or redirect into a private/intranet address (including internal domains resolving to
  // private IPs) or a hard-denied target (cloud metadata, Pi Bot's own services): always evaluate
  // through policy so approvable targets show the card and hard-denied targets explain & audit.
  if (entry.kind === "private" && /^https?:/i.test(entry.url)) {
    const answer = await approveDerived(
      run,
      { id: call.id, tool: "browser_open", input: { url: entry.url } },
      signal,
    );
    if (typeof answer === "string") return { approved: false, note: answer };
    const origin = browserPrivateOrigin(entry.url);
    if (!origin) return { approved: false };
    return {
      approved:
        local.privateNetwork.origins(context.runId).includes(origin) ||
        local
          .grants(context.botId, context)
          .some(
            (grant) =>
              grant.revokedAt === null &&
              grant.category === "web" &&
              grant.scope.kind === "private_origin" &&
              grant.scope.origin === origin,
          ),
    };
  }
  if (entry.kind === "download" && writeRoot) {
    const answer = await approveDerived(run, downloadCall(call.id, writeRoot), signal);
    if (typeof answer === "string") return { approved: false, note: answer };
    try {
      await run.lockWrite(call.id, [writeRoot], signal);
    } catch (error) {
      if (!(error instanceof FolderLockError)) throw error;
      return { approved: false, note: folderLockText(error) };
    }
    local.browser.approveDownloads(context);
    return { approved: true };
  }
  return { approved: false };
}

function hostname(url: string) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}
