import { createTranslator } from "@pibot/i18n";
import type { Logger } from "@pibot/observability";
import {
  type BotNavigation,
  BotNavigationSchema,
  type GuiHostMethods,
  type HostParams,
  type HostResults,
  type Peer,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import type { Redactor } from "@pibot/secrets";
import { BrowserWindow, dialog, Notification, shell } from "electron";
import type { VoiceQuiet } from "../voice/voice-quiet.ts";
import { allowedFile, selectedFolder } from "./host-paths.ts";
import { revealFile } from "./reveal-file.ts";
import { teamExportFilename } from "./team-file-io.ts";
import { createTeamFiles } from "./team-files.ts";

// The brain waits 630 s for any picker; the forward to the window must not expire first.
const GUI_PICK = { timeoutMs: 620_000 };

export const skillDialogOptions: Electron.OpenDialogOptions = {
  properties: ["openFile"],
  filters: [{ name: "Skill (SKILL.md, .zip)", extensions: ["md", "markdown", "txt", "zip"] }],
};

function untilAborted<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      const timedOut = signal.reason instanceof Error && signal.reason.name === "TimeoutError";
      reject(
        new RpcError(
          timedOut ? RpcErrorCodes.timeout : RpcErrorCodes.closed,
          "host_operation_cancelled",
        ),
      );
    };
    signal.addEventListener("abort", abort, { once: true });
    void operation.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

/**
 * "New folder…": the same directory dialog with its "New Folder" button (macOS needs
 * `createDirectory`; Windows `promptToCreate` accepts a typed name that does not exist yet).
 */
export function folderDialogOptions(
  create: boolean,
  defaultPath?: string,
): Electron.OpenDialogOptions {
  return {
    ...(defaultPath ? { defaultPath } : {}),
    properties: create ? ["openDirectory", "createDirectory", "promptToCreate"] : ["openDirectory"],
  };
}

export interface NoticeActions {
  locale: "zh" | "en";
  answer(decision: "allow" | "deny"): Promise<void>;
}
interface Held {
  params: HostParams["host.notify"];
  actions?: NoticeActions | undefined;
}
/** How long a banner stays; one closed by a conversation belongs to a card no older than this. */
const BANNER_MS = 600_000;

export function createHostCapabilities(options: {
  window?: BrowserWindow;
  takeSkillDrop?(params: { dropId: string }): string[] | null;
  gui?: Pick<Peer<typeof GuiHostMethods, Record<string, never>>, "call">;
  foreground?(): boolean;
  /** Conversation mode: nothing is shown meanwhile, and one notice after it if cards still wait. */
  quiet?: VoiceQuiet;
  openApproval?(id: string): void;
  openInbox?(): void;
  redactor: Redactor;
  logger: Logger;
  /** For the one notice after a conversation. */
  language?(): "zh" | "en";
  focusBot(
    botId: string,
    tab: NonNullable<HostParams["host.notify"]["tab"]>,
    target?: BotNavigation,
  ): void;
}) {
  const shutdown = new AbortController();
  const notices = new Map<string, Held & { dispose(): void }>();
  // Cards that came up, or whose banner was closed, while the person was talking.
  const held = new Map<string, Held>();
  /** Not lost when it isn't shown: an approval, and what its sender says waits for the person. */
  const keep = (notice: Held) => {
    missed = notice.params.botId;
    const { approvalId, routineRunId, attention, botId } = notice.params;
    if (approvalId || attention) held.set(approvalId ?? routineRunId ?? botId, notice);
  };
  /** The Bot of a notice that was not shown, and since when that may have been. */
  let missed: string | undefined;
  let since = 0;
  let picking = false;
  let pickerAbort: AbortController | undefined;
  const cancelPicker = () => {
    pickerAbort?.abort();
    teams.cancel();
  };
  options.window?.on("close", cancelPicker);
  options.window?.on("closed", cancelPicker);
  const check = () => {
    if (shutdown.signal.aborted || options.window?.isDestroyed())
      throw new RpcError(RpcErrorCodes.closed, "host_closed");
  };
  const teams = createTeamFiles({
    check,
    redactor: options.redactor,
    logger: options.logger,
    choose: async () => {
      if (!options.window)
        return (
          options.gui?.call("gui.pick", { kind: "team-open" }, GUI_PICK) ??
          Promise.reject(new RpcError(RpcErrorCodes.unsupported, "gui_offline"))
        );
      const result = await dialog.showOpenDialog(options.window, {
        properties: ["openFile"],
        filters: [{ name: "Pi Bot", extensions: ["pibot"] }],
      });
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
    save: async (defaultName?: string) => {
      if (!options.window)
        return (
          options.gui?.call(
            "gui.pick",
            { kind: "team-save", ...(defaultName ? { defaultName } : {}) },
            GUI_PICK,
          ) ?? Promise.reject(new RpcError(RpcErrorCodes.unsupported, "gui_offline"))
        );
      const result = await dialog.showSaveDialog(options.window, {
        defaultPath: teamExportFilename(defaultName),
        filters: [{ name: "Pi Bot", extensions: ["pibot"] }],
        properties: ["showOverwriteConfirmation"],
      });
      return result.canceled ? null : (result.filePath ?? null);
    },
  });
  const offQuiet: (() => void) | undefined = options.quiet?.onChange((quiet) => {
    if (!quiet) {
      void tellOpen().catch(() => options.logger.warn("system notification unavailable"));
      return;
    }
    if (!missed) since = Date.now() - BANNER_MS;
    for (const notice of [...notices.values()]) {
      notice.dispose();
      keep(notice);
    }
  });
  /** After a conversation: one notice for everything that came up during it and still waits. */
  const tellOpen = async () => {
    if (!missed) return;
    const listed = await options.quiet?.openCards().catch(() => {
      options.logger.warn("open cards unavailable after a conversation");
      return undefined;
    });
    // They are talking again: it is told after that.
    if (!missed || shutdown.signal.aborted || options.quiet?.active()) return;
    const kept = [...held.values()];
    const botId = missed;
    held.clear();
    missed = undefined;
    const isCard = ({ params }: Held) => !!params.approvalId || !params.routineRunId;
    const cards = listed?.filter(({ at }) => at >= since) ?? [];
    // A routine that ended needing the person has no card. Without the list what was kept counts.
    const others = kept.filter((notice) =>
      listed
        ? !isCard(notice) &&
          !listed.some(({ routineRunId }) => routineRunId === notice.params.routineRunId)
        : true,
    );
    const count = cards.length + others.length;
    if (!count) return;
    const [card] = cards;
    // The only one is told in its own words, if there were any.
    const own =
      count > 1
        ? undefined
        : (others[0] ??
          kept.find(
            ({ params: { approvalId, routineRunId, botId } }) =>
              (!!approvalId && approvalId === card?.approvalId) ||
              (!approvalId && !routineRunId && botId === card?.handoffBotId),
          ));
    if (own) {
      await host.notify(own.params, own.actions);
      return;
    }
    const t = createTranslator(options.language?.() ?? "en");
    await host.notify(
      {
        title: "Pi Bot",
        body: t("globalNotice.waitingAfterVoice", { count: String(count) }),
        botId,
      },
      undefined,
      options.openInbox,
    );
  };
  const host = {
    teams,
    async takeSkillDrop(params: HostParams["host.skills.takeDrop"]) {
      check();
      if (options.window) return options.takeSkillDrop?.(params) ?? null;
      return (await options.gui?.call("gui.skills.takeDrop", params)) ?? null;
    },
    async pickFolder({
      create = false,
      defaultPath,
    }: {
      create?: boolean;
      defaultPath?: string;
    } = {}): Promise<string | null> {
      check();
      if (!options.window) {
        if (!options.gui) throw new RpcError(RpcErrorCodes.unsupported, "gui_offline");
        const path = await options.gui.call(
          "gui.pick",
          { kind: create ? "folder-create" : "folder", defaultPath },
          GUI_PICK,
        );
        return path ? selectedFolder(path, true) : null;
      }
      if (picking) throw new RpcError(RpcErrorCodes.busy, "folder_picker_busy");
      picking = true;
      const stop = new AbortController();
      pickerAbort = stop;
      let pending: Promise<Electron.OpenDialogReturnValue> | undefined;
      try {
        const cancelled = AbortSignal.any([shutdown.signal, stop.signal]);
        const waiting = AbortSignal.any([cancelled, AbortSignal.timeout(600_000)]);
        pending = dialog.showOpenDialog(options.window, folderDialogOptions(create, defaultPath));
        // Timing out the RPC cannot close a native dialog; keep the guard until it actually closes.
        void pending.then(
          () => {
            picking = false;
          },
          () => {
            picking = false;
          },
        );
        const result = await untilAborted(pending, waiting);
        waiting.throwIfAborted();
        const [path] = result.filePaths;
        if (result.canceled || !path) return null;
        const signal = AbortSignal.any([cancelled, AbortSignal.timeout(20_000)]);
        const folder = await untilAborted(selectedFolder(path, true), signal);
        check();
        signal.throwIfAborted();
        return folder;
      } finally {
        if (!pending) picking = false;
        if (pickerAbort === stop) pickerAbort = undefined;
      }
    },
    /** Workflow input picker: select one arbitrary file without reading it in the renderer. */
    async pickFile({
      defaultPath,
      filters,
    }: {
      defaultPath?: string;
      filters?: { name: string; extensions: string[] }[];
    } = {}): Promise<string | null> {
      check();
      if (!options.window) {
        if (!options.gui) throw new RpcError(RpcErrorCodes.unsupported, "gui_offline");
        return options.gui.call("gui.pick", { kind: "file", defaultPath, filters }, GUI_PICK);
      }
      if (picking) throw new RpcError(RpcErrorCodes.busy, "folder_picker_busy");
      picking = true;
      const stop = new AbortController();
      pickerAbort = stop;
      let pending: Promise<Electron.OpenDialogReturnValue> | undefined;
      try {
        const waiting = AbortSignal.any([
          shutdown.signal,
          stop.signal,
          AbortSignal.timeout(600_000),
        ]);
        pending = dialog.showOpenDialog(options.window, {
          properties: ["openFile"],
          defaultPath,
          ...(filters?.length ? { filters } : {}),
        });
        void pending.then(
          () => {
            picking = false;
          },
          () => {
            picking = false;
          },
        );
        const result = await untilAborted(pending, waiting);
        check();
        return result.canceled ? null : (result.filePaths[0] ?? null);
      } finally {
        if (!pending) picking = false;
        if (pickerAbort === stop) pickerAbort = undefined;
      }
    },
    /** Skill import: one SKILL.md (or Markdown/text file) or a .zip; brain reads it. */
    async pickSkillFile(): Promise<string | null> {
      check();
      if (!options.window) {
        if (!options.gui) throw new RpcError(RpcErrorCodes.unsupported, "gui_offline");
        return options.gui.call("gui.pick", { kind: "skill-import" }, GUI_PICK);
      }
      if (picking) throw new RpcError(RpcErrorCodes.busy, "folder_picker_busy");
      picking = true;
      const stop = new AbortController();
      pickerAbort = stop;
      let pending: Promise<Electron.OpenDialogReturnValue> | undefined;
      try {
        const waiting = AbortSignal.any([
          shutdown.signal,
          stop.signal,
          AbortSignal.timeout(600_000),
        ]);
        pending = dialog.showOpenDialog(options.window, skillDialogOptions);
        // As with folders: an RPC timeout cannot close the native dialog; release on real close.
        void pending.then(
          () => {
            picking = false;
          },
          () => {
            picking = false;
          },
        );
        const result = await untilAborted(pending, waiting);
        check();
        return result.canceled ? null : (result.filePaths[0] ?? null);
      } finally {
        if (!pending) picking = false;
        if (pickerAbort === stop) pickerAbort = undefined;
      }
    },
    async openPath(params: HostParams["host.openPath"]): Promise<void> {
      check();
      const signal = AbortSignal.any([shutdown.signal, AbortSignal.timeout(10_000)]);
      const path = await untilAborted(allowedFile(params.path, params.allowedRoots), signal);
      check();
      signal.throwIfAborted();
      const error = options.window
        ? await untilAborted(shell.openPath(path), signal)
        : await untilAborted(
            options.gui?.call("gui.openPath", { path }) ??
              Promise.reject(new RpcError(RpcErrorCodes.unsupported, "gui_offline")),
            signal,
          );
      if (error) throw new RpcError(RpcErrorCodes.internal, "path_open_failed");
      options.logger.info(JSON.stringify({ module: "host", event: "path.opened", audit: true }));
    },
    async revealPath(params: HostParams["host.revealPath"], request?: AbortSignal): Promise<void> {
      const signal = AbortSignal.any([
        shutdown.signal,
        AbortSignal.timeout(10_000),
        ...(request ? [request] : []),
      ]);
      check();
      const path = await untilAborted(
        allowedFile(params.path, params.allowedRoots, { folders: true }),
        signal,
      );
      check();
      signal.throwIfAborted();
      if (!options.window) {
        if (!options.gui) throw new RpcError(RpcErrorCodes.unsupported, "gui_offline");
        await untilAborted(options.gui.call("gui.revealPath", { path }, { signal }), signal);
      } else await untilAborted(revealFile(path, check, signal), signal);
      check();
      signal.throwIfAborted();
      options.logger.info(JSON.stringify({ module: "host", event: "path.revealed", audit: true }));
    },
    async notify(
      params: HostParams["host.notify"],
      actions?: NoticeActions,
      openInstead?: () => void,
    ): Promise<HostResults["host.notify"]> {
      check();
      const target = BotNavigationSchema.parse({
        botId: params.botId,
        tab: params.tab ?? (params.conversationId ? "topics" : "details"),
        ...(params.conversationId ? { conversationId: params.conversationId } : {}),
        ...(params.messageId ? { messageId: params.messageId } : {}),
      });
      if (options.foreground?.() ?? BrowserWindow.getFocusedWindow())
        return { shown: false, reason: "foreground" };
      if (!Notification.isSupported()) return { shown: false, reason: "unsupported" };
      const noticeId = params.approvalId ?? params.botId;
      // The person is with Pi Bot, only not in its window: the nearest of the known reasons.
      if (options.quiet?.active()) {
        keep({ params, actions });
        return { shown: false, reason: "foreground" };
      }
      if (params.approvalId && notices.has(noticeId)) return { shown: true };
      notices.get(noticeId)?.dispose();
      // Bound retained native handles even when a future multi-Bot caller produces many notices.
      if (notices.size >= 100) notices.values().next().value?.dispose();
      const clean = (text: string) =>
        options.redactor.redact(text).replace(/[\p{Cc}\p{Cf}]/gu, " ");
      let notification: Notification | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let live = true;
      const dispose = () => {
        if (!live) return;
        live = false;
        clearTimeout(timer);
        notices.delete(noticeId);
        notification?.removeAllListeners();
        notification?.close();
      };
      const choices =
        actions &&
        params.approvalId &&
        params.answerable &&
        (process.platform === "darwin" || process.platform === "win32");
      const open = () => {
        if (shutdown.signal.aborted || options.window?.isDestroyed()) return;
        if (openInstead) openInstead();
        else if (params.approvalId && options.openApproval) options.openApproval(params.approvalId);
        else options.focusBot(target.botId, target.tab, target);
      };
      try {
        const t = createTranslator(actions?.locale ?? "en");
        notification = new Notification({
          ...(choices
            ? {
                actions: [
                  { type: "button", text: t("globalNotice.allow") },
                  { type: "button", text: t("globalNotice.deny") },
                  { type: "button", text: t("globalNotice.open") },
                ],
              }
            : {}),
          title: clean(params.title),
          body: [
            ...clean(
              !choices && params.answerable
                ? `${params.body} · ${t("globalNotice.open")} Pi Bot`
                : params.body,
            ),
          ]
            .slice(0, params.routineRunId ? 80 : 2000)
            .join(""),
        });
        notification.once("click", () => {
          if (!live) return;
          dispose();
          open();
        });
        if (choices)
          notification.on("action", ({ actionIndex: index }) => {
            if (!live || shutdown.signal.aborted) return;
            dispose();
            if (index !== 0 && index !== 1) {
              open();
              return;
            }
            // The callback owns the live approval handle. Cold activation may only open a window.
            void actions.answer(index === 0 ? "allow" : "deny").catch(open);
          });
        notification.once("close", dispose);
        notification.once("failed", () => {
          options.logger.warn("system notification unavailable");
          dispose();
        });
        notices.set(noticeId, { params, actions, dispose });
        timer = setTimeout(dispose, BANNER_MS);
        notification.show();
        return { shown: true };
      } catch {
        dispose();
        options.logger.warn("system notification unavailable");
        return { shown: false, reason: "failed" };
      }
    },
    closeApproval(id: string) {
      notices.get(id)?.dispose();
      held.delete(id);
    },
    dispose() {
      offQuiet?.();
      shutdown.abort();
      teams.dispose();
      options.window?.off("close", cancelPicker);
      options.window?.off("closed", cancelPicker);
      for (const notice of notices.values()) notice.dispose();
    },
  };
  return host;
}
