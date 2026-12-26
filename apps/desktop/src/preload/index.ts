// Subpaths: this bundle is evaluated before the first frame of every window.
import {
  BROWSER_FRAME_CHANNEL,
  DESKTOP_RESTART_CHANNEL,
  DESKTOP_UPDATES_CHANNEL,
  DESKTOP_UPDATES_STATE_CHANNEL,
  DesktopRestartRequestSchema,
  DesktopRestartResultSchema,
  DesktopUpdateActionSchema,
  DesktopUpdateStateSchema,
  IdSchema,
  IndependentBackgroundMethods,
  PROVIDER_IMPORT_RESOLVE,
  ProviderImportDecisionSchema,
  ProviderImportResultSchema,
  SKILL_DROP_CHANNEL,
  SKILL_DROP_MAX_FILES,
} from "@pibot/protocol-base/desktop-bridge";
import { DesktopBackgroundMethods } from "@pibot/routines-contract/desktop-bridge";
import { contextBridge, ipcRenderer, webFrame, webUtils } from "electron";
import { liveIslandSupport } from "../shared/live-island.ts";
import {
  QUICK_ASK_CAPTURE_SCREEN_CHANNEL,
  QUICK_ASK_FOCUS_CHANNEL,
  QUICK_ASK_HIDE_CHANNEL,
  QUICK_ASK_REQUEST_STATE_CHANNEL,
  QUICK_ASK_RESIZE_CHANNEL,
  QUICK_ASK_SHORTCUT_SET_CHANNEL,
  QUICK_ASK_SHORTCUT_STATUS_CHANNEL,
  QUICK_ASK_STATE_CHANNEL,
  QUICK_ASK_SUBMIT_CHANNEL,
  QUICK_ASK_SUBMIT_RESULT_CHANNEL,
  QUICK_ASK_TALK_CHANNEL,
  QUICK_ASK_TALK_FIRST_SET_CHANNEL,
  QUICK_ASK_TALK_STATE_CHANNEL,
  QuickAskCaptureResultSchema,
  QuickAskResizeSchema,
  QuickAskShortcutStatusSchema,
  QuickAskStateSchema,
  QuickAskSubmitResultSchema,
  QuickAskSubmitSchema,
  QuickAskTalkCommandSchema,
  QuickAskTalkSchema,
} from "../shared/quick-ask.ts";
import {
  RENDERER_RECOVERY_CHANNEL,
  type RendererRecoveryFault,
} from "../shared/renderer-recovery.ts";
import {
  type RendererStallReport,
  RendererStallReportSchema,
  STALL_DETECT_ARG,
  STALL_DETECT_CHANNEL,
} from "../shared/stall-detect.ts";
import { parseStartupLabels } from "../shared/startup-labels.ts";
import {
  STARTUP_PROGRESS_CHANNEL,
  StartupProgressEventSchema,
} from "../shared/startup-progress.ts";
import { assertStartupCacheCleared } from "../shared/startup-receipt.ts";
import { STARTUP_SNAPSHOT_CHANNEL, StartupSnapshotSchema } from "../shared/startup-snapshot.ts";
import { SYSTEM_PROXY_CHANNEL, SYSTEM_PROXY_URL } from "../shared/system-proxy.ts";
import { SYSTEM_RESUME_CHANNEL, SystemResumeEventSchema } from "../shared/system-resume.ts";
import { TITLE_OVERLAY_ARG } from "../shared/title-overlay.ts";
import {
  VOICE_ACTION_CHANNEL,
  VOICE_CANCEL_CHANNEL,
  VOICE_CHANGED_CHANNEL,
  VOICE_COMPUTER_MUTED_CHANNEL,
  VOICE_CONVERSATION_EVENT_CHANNEL,
  VOICE_DICTATE_AUDIO_CHANNEL,
  VOICE_DICTATE_CLOSE_CHANNEL,
  VOICE_DICTATE_END_CHANNEL,
  VOICE_DICTATE_EVENT_CHANNEL,
  VOICE_DICTATE_START_CHANNEL,
  VOICE_DICTATE_WARM_CHANNEL,
  VOICE_DOWNLOAD_CHANNEL,
  VOICE_LISTEN_AUDIO_CHANNEL,
  VOICE_LISTEN_START_CHANNEL,
  VOICE_LISTEN_STOP_CHANNEL,
  VOICE_MICROPHONE_CHANNEL,
  VOICE_MICROPHONE_SETTINGS_CHANNEL,
  VOICE_MICROPHONE_STATUS_CHANNEL,
  VOICE_PRESENCE_CHANNEL,
  VOICE_REMOVE_CHANNEL,
  VOICE_SAYS_ALL_CHANNEL,
  VOICE_SPEAK_CANCEL_CHANNEL,
  VOICE_SPEAK_CHANNEL,
  VOICE_STATUS_CHANNEL,
  VOICE_TRANSCRIBE_CHANNEL,
  VoiceConversationEventSchema,
  VoiceDictateStartResultSchema,
  VoiceDictationEventSchema,
  VoiceListenStartResultSchema,
  VoiceMicrophoneSchema,
  VoiceMicrophoneStatusSchema,
  VoiceSpeakResultSchema,
  VoiceStatusSchema,
  VoiceTranscribeResultSchema,
} from "../shared/voice.ts";

contextBridge.exposeInMainWorld("pibotDisplay", (factor: unknown) => {
  if (factor === 0.9 || factor === 1 || factor === 1.12 || factor === 1.25)
    webFrame.setZoomFactor(factor);
});

contextBridge.exposeInMainWorld("pibotSkillDrop", async (files: File[]) => {
  if (!Array.isArray(files) || files.length < 1 || files.length > SKILL_DROP_MAX_FILES) return null;
  const paths = files.map((file) => webUtils.getPathForFile(file));
  if (paths.some((path) => !path)) return null;
  return ipcRenderer.invoke(SKILL_DROP_CHANNEL, paths);
});

contextBridge.exposeInMainWorld(
  "pibotStartup",
  Object.freeze({
    /** Windows/Linux: main drew the window controls as an overlay (title strip needed). */
    titleOverlay: process.argv.includes(TITLE_OVERLAY_ARG),
    /** Dev/test builds only: enables renderer stall watchdog and IPC log forwarding. */
    stallDetect: process.argv.includes(STALL_DETECT_ARG),
    async locale() {
      const value: unknown = await ipcRenderer.invoke(STARTUP_SNAPSHOT_CHANNEL, "locale");
      return typeof value === "string" && value.length < 100 ? value : "en";
    },
    // The first frame's strings, so the renderer paints before loading @pibot/i18n.
    async labels() {
      return parseStartupLabels(await ipcRenderer.invoke(STARTUP_SNAPSHOT_CHANNEL, "labels"));
    },
    /** Resolves once the GUI client has registered the handlers the live App calls. */
    async ready() {
      await ipcRenderer.invoke(STARTUP_SNAPSHOT_CHANNEL, "ready");
    },
    reportFault(fault: RendererRecoveryFault) {
      ipcRenderer.send(RENDERER_RECOVERY_CHANNEL, fault);
    },
    reportStall(report: RendererStallReport) {
      if (!process.argv.includes(STALL_DETECT_ARG)) return;
      const parsed = RendererStallReportSchema.safeParse(report);
      if (parsed.success) ipcRenderer.send(STALL_DETECT_CHANNEL, parsed.data);
    },
    reloadWindow() {
      ipcRenderer.send(RENDERER_RECOVERY_CHANNEL, "reload");
    },
    async read() {
      const value: unknown = await ipcRenderer.invoke(STARTUP_SNAPSHOT_CHANNEL, "read");
      const parsed = StartupSnapshotSchema.safeParse(value);
      return parsed.success ? parsed.data : null;
    },
    save(value: unknown) {
      return ipcRenderer.invoke(
        STARTUP_SNAPSHOT_CHANNEL,
        "save",
        StartupSnapshotSchema.parse(value),
      );
    },
    async clear() {
      assertStartupCacheCleared(await ipcRenderer.invoke(STARTUP_SNAPSHOT_CHANNEL, "clear"));
    },
    timing(value: { method: string; durationMs: number; ok: boolean }) {
      ipcRenderer.send("pibot:startup-timing", value);
    },
    // The first frame shows what the background is doing while the window attaches.
    onProgress(
      listener: (value: import("../shared/startup-progress.ts").StartupProgressEvent) => void,
    ) {
      const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
        const parsed = StartupProgressEventSchema.safeParse(value);
        if (parsed.success) listener(parsed.data);
      };
      ipcRenderer.on(STARTUP_PROGRESS_CHANNEL, receive);
      return () => {
        ipcRenderer.off(STARTUP_PROGRESS_CHANNEL, receive);
      };
    },
  }),
);

contextBridge.exposeInMainWorld("pibotBadge", (count: number, description?: string) => {
  if (!Number.isSafeInteger(count) || count < 0) return Promise.resolve(false);
  return ipcRenderer.invoke("pibot:inbox-badge", count, description) as Promise<boolean>;
});

// On-device voice input: model downloads and recognition live in main / a utility process.
contextBridge.exposeInMainWorld(
  "pibotVoice",
  Object.freeze({
    async status() {
      const parsed = VoiceStatusSchema.safeParse(await ipcRenderer.invoke(VOICE_STATUS_CHANNEL));
      return parsed.success ? parsed.data : null;
    },
    onChange(listener: (status: import("../shared/voice.ts").VoiceStatus) => void) {
      const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
        const parsed = VoiceStatusSchema.safeParse(value);
        if (parsed.success) listener(parsed.data);
      };
      ipcRenderer.on(VOICE_CHANGED_CHANNEL, receive);
      return () => {
        ipcRenderer.off(VOICE_CHANGED_CHANNEL, receive);
      };
    },
    async microphoneStatus() {
      const parsed = VoiceMicrophoneStatusSchema.safeParse(
        await ipcRenderer.invoke(VOICE_MICROPHONE_STATUS_CHANNEL),
      );
      return parsed.success ? parsed.data : "unsupported";
    },
    download: (id: string) => ipcRenderer.invoke(VOICE_DOWNLOAD_CHANNEL, id) as Promise<boolean>,
    cancel: (id: string) => ipcRenderer.invoke(VOICE_CANCEL_CHANNEL, id) as Promise<boolean>,
    remove: (id: string) => ipcRenderer.invoke(VOICE_REMOVE_CHANNEL, id) as Promise<boolean>,
    async microphone() {
      const parsed = VoiceMicrophoneSchema.safeParse(
        await ipcRenderer.invoke(VOICE_MICROPHONE_CHANNEL),
      );
      return parsed.success ? parsed.data : "denied";
    },
    openMicrophoneSettings: () =>
      ipcRenderer.invoke(VOICE_MICROPHONE_SETTINGS_CHANNEL) as Promise<boolean>,
    async transcribe(request: { model: string; sampleRate: number; samples: Float32Array }) {
      const parsed = VoiceTranscribeResultSchema.safeParse(
        await ipcRenderer.invoke(VOICE_TRANSCRIBE_CHANNEL, request),
      );
      return parsed.success ? parsed.data : ({ ok: false, reason: "engine_failed" } as const);
    },
    // Live dictation: text while the person speaks (see voice-worker.ts).
    async dictate(accurate: boolean) {
      const parsed = VoiceDictateStartResultSchema.safeParse(
        await ipcRenderer.invoke(VOICE_DICTATE_START_CHANNEL, accurate),
      );
      return parsed.success ? parsed.data : ({ ok: false, reason: "engine_failed" } as const);
    },
    warmDictation: () => ipcRenderer.send(VOICE_DICTATE_WARM_CHANNEL),
    dictateAudio(samples: Float32Array) {
      if (samples instanceof Float32Array) ipcRenderer.send(VOICE_DICTATE_AUDIO_CHANNEL, samples);
    },
    endDictation: (keep: boolean) =>
      ipcRenderer.invoke(VOICE_DICTATE_END_CHANNEL, keep) as Promise<boolean>,
    onDictationClose(listener: () => void) {
      const receive = () => listener();
      ipcRenderer.on(VOICE_DICTATE_CLOSE_CHANNEL, receive);
      return () => {
        ipcRenderer.off(VOICE_DICTATE_CLOSE_CHANNEL, receive);
      };
    },
    onDictation(listener: (event: import("../shared/voice.ts").VoiceDictationEvent) => void) {
      const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
        const parsed = VoiceDictationEventSchema.safeParse(value);
        if (parsed.success) listener(parsed.data);
      };
      ipcRenderer.on(VOICE_DICTATE_EVENT_CHANNEL, receive);
      return () => {
        ipcRenderer.off(VOICE_DICTATE_EVENT_CHANNEL, receive);
      };
    },
    // Conversation mode: live listening and spoken replies (see voice-controller.ts).
    async listen(session: number, model?: string, speak?: boolean) {
      const parsed = VoiceListenStartResultSchema.safeParse(
        await ipcRenderer.invoke(VOICE_LISTEN_START_CHANNEL, session, model, speak === true),
      );
      return parsed.success ? parsed.data : ({ ok: false, reason: "engine_failed" } as const);
    },
    stopListening: () => ipcRenderer.invoke(VOICE_LISTEN_STOP_CHANNEL) as Promise<boolean>,
    hear(samples: Float32Array) {
      if (samples instanceof Float32Array) ipcRenderer.send(VOICE_LISTEN_AUDIO_CHANNEL, samples);
    },
    async speak(text: string) {
      const parsed = VoiceSpeakResultSchema.safeParse(
        await ipcRenderer.invoke(VOICE_SPEAK_CHANNEL, { text }),
      );
      return parsed.success ? parsed.data : ({ ok: false, reason: "engine_failed" } as const);
    },
    cancelSpeech: (id: number) =>
      ipcRenderer.invoke(VOICE_SPEAK_CANCEL_CHANNEL, id) as Promise<boolean>,
    /** What conversation mode is doing (null: off), for the live island. */
    presence(value: import("@pibot/protocol").VoicePresence | null) {
      ipcRenderer.send(VOICE_PRESENCE_CHANNEL, value);
    },
    /** Whether the sound output of this computer is muted right now. */
    computerMuted: () => ipcRenderer.invoke(VOICE_COMPUTER_MUTED_CHANNEL) as Promise<boolean>,
    /** Whether the voice says every character of the text; it leaves out what it does not know. */
    saysAll: (text: string) => ipcRenderer.invoke(VOICE_SAYS_ALL_CHANNEL, text) as Promise<boolean>,
    /** The live island's mute, unmute and off, and its answers to a card of the conversation. */
    onAction(listener: (action: import("@pibot/protocol").VoiceAction) => void) {
      const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
        if (value === "mute" || value === "unmute" || value === "off" || value === "undo")
          return listener(value);
        if (!value || typeof value !== "object" || !("approvalId" in value)) return;
        const { approvalId, decision } = value as { approvalId: unknown; decision?: unknown };
        if (typeof approvalId === "string" && (decision === "allow" || decision === "deny"))
          listener({ approvalId, decision });
      };
      ipcRenderer.on(VOICE_ACTION_CHANNEL, receive);
      return () => {
        ipcRenderer.off(VOICE_ACTION_CHANNEL, receive);
      };
    },
    onConversation(listener: (event: import("../shared/voice.ts").VoiceConversationEvent) => void) {
      const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
        const parsed = VoiceConversationEventSchema.safeParse(value);
        if (parsed.success) listener(parsed.data);
      };
      ipcRenderer.on(VOICE_CONVERSATION_EVENT_CHANNEL, receive);
      return () => {
        ipcRenderer.off(VOICE_CONVERSATION_EVENT_CHANNEL, receive);
      };
    },
  }),
);

contextBridge.exposeInMainWorld(
  "pibotBadgeSupported",
  () => ipcRenderer.invoke("pibot:inbox-badge-supported") as Promise<boolean>,
);

// MessagePorts are transferable DOM objects, not contextBridge-cloneable values.
// Install only the subscription in the main world; keep all Electron objects isolated.
contextBridge.executeInMainWorld({
  func: (platform: NodeJS.Platform, frameChannel: string, liveIsland: string) => {
    let pendingBackground = 0;
    function background(method: string, params?: unknown): Promise<unknown> {
      if (pendingBackground >= 16) return Promise.reject(new Error("background_busy"));
      pendingBackground++;
      const id = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        const finish = () => {
          pendingBackground--;
          clearTimeout(timer);
          window.removeEventListener("message", receive);
        };
        const receive = (event: MessageEvent) => {
          if (
            event.source !== window ||
            event.data?.type !== "pibot:background-result" ||
            event.data.id !== id
          )
            return;
          finish();
          if (event.data.reply?.ok) resolve(event.data.reply.result);
          else reject(new Error(event.data.reply?.message ?? "background_request_failed"));
        };
        const timer = setTimeout(() => {
          finish();
          reject(new Error("background_timeout"));
        }, 30_000);
        window.addEventListener("message", receive);
        window.postMessage({ type: "pibot:background", id, method, params }, "*");
      });
    }
    Object.defineProperty(window, "pibot", {
      value: Object.freeze({
        platform,
        liveIsland,
        resetLiveIslandPosition: () => background("background.resetLiveIslandPosition"),
        restartApp: () => background("app.restart", { action: "restart" }),
        resolveProviderImport: (decision: unknown) =>
          background("desktop.providerImport.resolve", decision),
        background: Object.freeze({
          state: () => background("background.state"),
          restart: () => background("background.restart"),
          serviceState: () => background("background.serviceState"),
          preferences: (patch: { exitBehavior?: "stop" | "continue"; startAtLogin?: boolean }) =>
            background("background.preferences", patch),
          stopService: () => background("background.stopService"),
        }),
        onPort(callback: (port: MessagePort, options?: { scheduled: boolean }) => void) {
          const receive = (event: MessageEvent) => {
            if (
              event.source === window &&
              (event.data === "pibot:port" || event.data?.type === "pibot:port") &&
              event.ports[0]
            ) {
              callback(event.ports[0], { scheduled: event.data?.scheduled === true });
            }
          };
          window.addEventListener("message", receive);
          window.postMessage("pibot:request-port", "*");
          return () => window.removeEventListener("message", receive);
        },
        // Bot browser overlay frames: one port per Bot, separate from the business port.
        onBrowserFrames(callback: (botId: string, port: MessagePort, groupId?: string) => void) {
          const receive = (event: MessageEvent) => {
            if (
              event.source === window &&
              event.data?.type === frameChannel &&
              typeof event.data.botId === "string" &&
              event.ports[0]
            )
              callback(
                event.data.botId,
                event.ports[0],
                typeof event.data.groupId === "string" ? event.data.groupId : undefined,
              );
          };
          window.addEventListener("message", receive);
          return () => window.removeEventListener("message", receive);
        },
        // In-app updates: one request per action; state changes arrive through onState.
        updates: Object.freeze({
          run(action: string): Promise<unknown> {
            const id = crypto.randomUUID();
            return new Promise((resolve, reject) => {
              const receive = (event: MessageEvent) => {
                if (
                  event.source !== window ||
                  event.data?.type !== "pibot:updates-result" ||
                  event.data.id !== id
                )
                  return;
                window.removeEventListener("message", receive);
                if (event.data.ok) resolve(event.data.state);
                else reject(new Error("updates_unavailable"));
              };
              window.addEventListener("message", receive);
              window.postMessage({ type: "pibot:updates", id, action }, "*");
            });
          },
          onState(callback: (state: unknown) => void) {
            const receive = (event: MessageEvent) => {
              if (event.source === window && event.data?.type === "pibot:updates-state")
                callback(event.data.state);
            };
            window.addEventListener("message", receive);
            return () => window.removeEventListener("message", receive);
          },
        }),
        systemProxy(): Promise<string | null> {
          const id = Math.random().toString(36).slice(2);
          return new Promise((resolve) => {
            const receive = (event: MessageEvent) => {
              if (
                event.source === window &&
                event.data?.type === "pibot:system-proxy-result" &&
                event.data.id === id
              ) {
                window.removeEventListener("message", receive);
                resolve(typeof event.data.result === "string" ? event.data.result : null);
              }
            };
            window.addEventListener("message", receive);
            window.postMessage({ type: "pibot:system-proxy", id }, "*");
          });
        },
        exportLogs(): Promise<"saved" | "canceled" | "failed"> {
          const id = Math.random().toString(36).slice(2);
          return new Promise((resolve) => {
            const receive = (event: MessageEvent) => {
              if (
                event.source === window &&
                event.data?.type === "pibot:export-logs-result" &&
                event.data.id === id
              ) {
                window.removeEventListener("message", receive);
                resolve(event.data.result);
              }
            };
            window.addEventListener("message", receive);
            window.postMessage({ type: "pibot:export-logs", id }, "*");
          });
        },
        onSystemResume(callback: (payload: { resumedAt: number }) => void) {
          const receive = (event: MessageEvent) => {
            if (
              event.source === window &&
              event.data?.type === "pibot:system-resume-push" &&
              typeof event.data.resumedAt === "number"
            ) {
              callback({ resumedAt: event.data.resumedAt });
            }
          };
          window.addEventListener("message", receive);
          return () => window.removeEventListener("message", receive);
        },
        captureQuickAskScreen(): Promise<unknown> {
          const id = crypto.randomUUID();
          return new Promise((resolve) => {
            const receive = (event: MessageEvent) => {
              if (
                event.source === window &&
                event.data?.type === "pibot:quick-ask-capture-screen-result" &&
                event.data.id === id
              ) {
                window.removeEventListener("message", receive);
                resolve(event.data.result);
              }
            };
            window.addEventListener("message", receive);
            window.postMessage({ type: "pibot:quick-ask-capture-screen", id }, "*");
          });
        },
        quickAsk: Object.freeze({
          captureScreen(): Promise<unknown> {
            const id = crypto.randomUUID();
            return new Promise((resolve) => {
              const receive = (event: MessageEvent) => {
                if (
                  event.source === window &&
                  event.data?.type === "pibot:quick-ask-capture-screen-result" &&
                  event.data.id === id
                ) {
                  window.removeEventListener("message", receive);
                  resolve(event.data.result);
                }
              };
              window.addEventListener("message", receive);
              window.postMessage({ type: "pibot:quick-ask-capture-screen", id }, "*");
            });
          },
          hide() {
            window.postMessage({ type: "pibot:quick-ask-hide" }, "*");
          },
          resize(height: number) {
            window.postMessage({ type: "pibot:quick-ask-resize", height }, "*");
          },
          requestState() {
            window.postMessage({ type: "pibot:quick-ask-request-state" }, "*");
          },
          pushState(state: unknown) {
            window.postMessage({ type: "pibot:quick-ask-state", state }, "*");
          },
          submit(payload: unknown): Promise<unknown> {
            const id = crypto.randomUUID();
            return new Promise((resolve) => {
              const receive = (event: MessageEvent) => {
                if (
                  event.source === window &&
                  event.data?.type === "pibot:quick-ask-submit-invoke-result" &&
                  event.data.id === id
                ) {
                  window.removeEventListener("message", receive);
                  resolve(event.data.result);
                }
              };
              window.addEventListener("message", receive);
              window.postMessage({ type: "pibot:quick-ask-submit", id, payload }, "*");
            });
          },
          replySubmit(result: unknown) {
            window.postMessage({ type: "pibot:quick-ask-submit-result", result }, "*");
          },
          getShortcutStatus(): Promise<unknown> {
            const id = crypto.randomUUID();
            return new Promise((resolve) => {
              const receive = (event: MessageEvent) => {
                if (
                  event.source === window &&
                  event.data?.type === "pibot:quick-ask-shortcut-status-result" &&
                  event.data.id === id
                ) {
                  window.removeEventListener("message", receive);
                  resolve(event.data.result);
                }
              };
              window.addEventListener("message", receive);
              window.postMessage({ type: "pibot:quick-ask-shortcut-status", id }, "*");
            });
          },
          setShortcutEnabled(enabled: boolean): Promise<unknown> {
            const id = crypto.randomUUID();
            return new Promise((resolve) => {
              const receive = (event: MessageEvent) => {
                if (
                  event.source === window &&
                  event.data?.type === "pibot:quick-ask-shortcut-set-result" &&
                  event.data.id === id
                ) {
                  window.removeEventListener("message", receive);
                  resolve(event.data.result);
                }
              };
              window.addEventListener("message", receive);
              window.postMessage({ type: "pibot:quick-ask-shortcut-set", id, enabled }, "*");
            });
          },
          talk(command: unknown) {
            window.postMessage({ type: "pibot:quick-ask-talk", command }, "*");
          },
          pushTalk(state: unknown) {
            window.postMessage({ type: "pibot:quick-ask-talk-state", state }, "*");
          },
          setTalkFirst(on: boolean): Promise<unknown> {
            const id = crypto.randomUUID();
            return new Promise((resolve) => {
              const receive = (event: MessageEvent) => {
                if (
                  event.source === window &&
                  event.data?.type === "pibot:quick-ask-talk-first-set-result" &&
                  event.data.id === id
                ) {
                  window.removeEventListener("message", receive);
                  resolve(event.data.result);
                }
              };
              window.addEventListener("message", receive);
              window.postMessage({ type: "pibot:quick-ask-talk-first-set", id, on }, "*");
            });
          },
          onTalk(callback: (command: unknown) => void) {
            const receive = (event: MessageEvent) => {
              if (event.source === window && event.data?.type === "pibot:quick-ask-talk-push") {
                callback(event.data.command);
              }
            };
            window.addEventListener("message", receive);
            return () => window.removeEventListener("message", receive);
          },
          onState(callback: (state: unknown) => void) {
            const receive = (event: MessageEvent) => {
              if (event.source === window && event.data?.type === "pibot:quick-ask-state-push") {
                callback(event.data.state);
              }
            };
            window.addEventListener("message", receive);
            return () => window.removeEventListener("message", receive);
          },
          onFocus(callback: () => void) {
            const receive = (event: MessageEvent) => {
              if (event.source === window && event.data?.type === "pibot:quick-ask-focus-push") {
                callback();
              }
            };
            window.addEventListener("message", receive);
            return () => window.removeEventListener("message", receive);
          },
          onRequestState(callback: () => void) {
            const receive = (event: MessageEvent) => {
              if (
                event.source === window &&
                event.data?.type === "pibot:quick-ask-request-state-push"
              ) {
                callback();
              }
            };
            window.addEventListener("message", receive);
            return () => window.removeEventListener("message", receive);
          },
          onSubmit(callback: (payload: unknown) => void) {
            const receive = (event: MessageEvent) => {
              if (event.source === window && event.data?.type === "pibot:quick-ask-submit-push") {
                callback(event.data.payload);
              }
            };
            window.addEventListener("message", receive);
            return () => window.removeEventListener("message", receive);
          },
        }),
      }),
      writable: false,
      configurable: false,
    });
  },
  // The same session check the live island's owner makes, so Settings can say why it is off.
  args: [process.platform, BROWSER_FRAME_CHANNEL, liveIslandSupport(process.platform, process.env)],
});

let backgroundRequests = 0;
let updateRequests = 0;
const backgroundMethods = {
  ...DesktopBackgroundMethods,
  ...IndependentBackgroundMethods,
  [PROVIDER_IMPORT_RESOLVE]: {
    params: ProviderImportDecisionSchema,
    result: ProviderImportResultSchema,
  },
  "app.restart": { params: DesktopRestartRequestSchema, result: DesktopRestartResultSchema },
};
window.addEventListener("message", (event) => {
  if (event.source !== window) return;
  if (event.data === "pibot:request-port") ipcRenderer.send("pibot:renderer-ready");
  if (event.data === "pibot:first-screen-ready") ipcRenderer.send("pibot:first-screen-ready");
  if (event.data?.type === "pibot:background") {
    const { method, id, params } = event.data as { method: unknown; id: unknown; params: unknown };
    if (
      typeof method !== "string" ||
      !Object.hasOwn(backgroundMethods, method) ||
      typeof id !== "string" ||
      id.length > 64 ||
      backgroundRequests >= 16
    )
      return;
    backgroundRequests++;
    const schema = backgroundMethods[method as keyof typeof backgroundMethods];
    if (!schema.params.safeParse(params).success) {
      backgroundRequests--;
      return;
    }
    void ipcRenderer
      .invoke(
        method === "app.restart" ? DESKTOP_RESTART_CHANNEL : "pibot:background",
        method === "app.restart" ? params : { method, params },
      )
      .then((reply) => {
        if (reply?.ok) return { ok: true, result: schema.result.parse(reply.result) };
        return { ok: false, message: "background_request_failed" };
      })
      .catch(() => ({ ok: false, message: "background_request_failed" }))
      .then((reply) => {
        window.postMessage({ type: "pibot:background-result", id, reply }, "*");
      })
      .finally(() => {
        backgroundRequests--;
      });
  }
  if (
    event.data?.type === "pibot:updates" &&
    typeof event.data.id === "string" &&
    event.data.id.length <= 64 &&
    updateRequests < 8
  ) {
    const id = event.data.id;
    const request = DesktopUpdateActionSchema.safeParse({ action: event.data.action });
    if (!request.success) return;
    updateRequests++;
    void ipcRenderer
      .invoke(DESKTOP_UPDATES_CHANNEL, request.data)
      .then((state) => ({ ok: true, state: DesktopUpdateStateSchema.parse(state) }))
      .catch(() => ({ ok: false }))
      .then((reply) => window.postMessage({ type: "pibot:updates-result", id, ...reply }, "*"))
      .finally(() => {
        updateRequests--;
      });
  }
  if (
    event.data?.type === "pibot:system-proxy" &&
    typeof event.data.id === "string" &&
    event.data.id.length <= 64
  ) {
    const id = event.data.id;
    void ipcRenderer
      .invoke(SYSTEM_PROXY_CHANNEL)
      .then((value: unknown) =>
        typeof value === "string" && SYSTEM_PROXY_URL.test(value) ? value : null,
      )
      .catch(() => null)
      .then((result) => window.postMessage({ type: "pibot:system-proxy-result", id, result }, "*"));
  }
  if (event.data?.type === "pibot:export-logs" && typeof event.data.id === "string") {
    const id = event.data.id;
    void ipcRenderer
      .invoke("pibot:export-logs")
      .catch(() => "failed")
      .then((result) => window.postMessage({ type: "pibot:export-logs-result", id, result }, "*"));
  }
  if (event.data?.type === "pibot:quick-ask-hide") {
    ipcRenderer.send(QUICK_ASK_HIDE_CHANNEL);
  }
  if (event.data?.type === "pibot:quick-ask-resize") {
    const parsed = QuickAskResizeSchema.safeParse({ height: event.data.height });
    if (parsed.success) ipcRenderer.send(QUICK_ASK_RESIZE_CHANNEL, parsed.data);
  }
  if (event.data?.type === "pibot:quick-ask-request-state") {
    ipcRenderer.send(QUICK_ASK_REQUEST_STATE_CHANNEL);
  }
  if (event.data?.type === "pibot:quick-ask-state") {
    const parsed = QuickAskStateSchema.safeParse(event.data.state);
    if (parsed.success) ipcRenderer.send(QUICK_ASK_STATE_CHANNEL, parsed.data);
  }
  if (event.data?.type === "pibot:quick-ask-submit-result") {
    const parsed = QuickAskSubmitResultSchema.safeParse(event.data.result);
    if (parsed.success) ipcRenderer.send(QUICK_ASK_SUBMIT_RESULT_CHANNEL, parsed.data);
  }
  if (event.data?.type === "pibot:quick-ask-talk") {
    const parsed = QuickAskTalkCommandSchema.safeParse(event.data.command);
    if (parsed.success) ipcRenderer.send(QUICK_ASK_TALK_CHANNEL, parsed.data);
  }
  if (event.data?.type === "pibot:quick-ask-talk-state") {
    const parsed = QuickAskTalkSchema.safeParse(event.data.state);
    if (parsed.success) ipcRenderer.send(QUICK_ASK_TALK_STATE_CHANNEL, parsed.data);
  }
  if (
    event.data?.type === "pibot:quick-ask-capture-screen" &&
    typeof event.data.id === "string" &&
    event.data.id.length <= 64
  ) {
    const id = event.data.id;
    void ipcRenderer
      .invoke(QUICK_ASK_CAPTURE_SCREEN_CHANNEL)
      .then((value: unknown) => {
        const parsed = QuickAskCaptureResultSchema.safeParse(value);
        return parsed.success
          ? parsed.data
          : { ok: false as const, reason: "unavailable" as const };
      })
      .catch(() => ({ ok: false as const, reason: "unavailable" as const }))
      .then((result) =>
        window.postMessage({ type: "pibot:quick-ask-capture-screen-result", id, result }, "*"),
      );
  }
  if (
    event.data?.type === "pibot:quick-ask-submit" &&
    typeof event.data.id === "string" &&
    event.data.id.length <= 64
  ) {
    const id = event.data.id;
    const parsed = QuickAskSubmitSchema.safeParse(event.data.payload);
    if (!parsed.success) {
      window.postMessage(
        {
          type: "pibot:quick-ask-submit-invoke-result",
          id,
          result: { requestId: "", ok: false, error: "send_failed" },
        },
        "*",
      );
      return;
    }
    void ipcRenderer
      .invoke(QUICK_ASK_SUBMIT_CHANNEL, parsed.data)
      .then((value: unknown) => {
        const reply = QuickAskSubmitResultSchema.safeParse(value);
        return reply.success
          ? reply.data
          : { requestId: parsed.data.requestId, ok: false, error: "send_failed" as const };
      })
      .catch(() => ({
        requestId: parsed.data.requestId,
        ok: false,
        error: "unavailable" as const,
      }))
      .then((result) =>
        window.postMessage({ type: "pibot:quick-ask-submit-invoke-result", id, result }, "*"),
      );
  }
  if (
    event.data?.type === "pibot:quick-ask-shortcut-status" &&
    typeof event.data.id === "string" &&
    event.data.id.length <= 64
  ) {
    const id = event.data.id;
    void ipcRenderer
      .invoke(QUICK_ASK_SHORTCUT_STATUS_CHANNEL)
      .then((value: unknown) => {
        const parsed = QuickAskShortcutStatusSchema.safeParse(value);
        return parsed.success
          ? parsed.data
          : { enabled: false, registered: false, talkFirst: false };
      })
      .catch(() => ({ enabled: false, registered: false, talkFirst: false }))
      .then((result) =>
        window.postMessage({ type: "pibot:quick-ask-shortcut-status-result", id, result }, "*"),
      );
  }
  if (
    event.data?.type === "pibot:quick-ask-shortcut-set" &&
    typeof event.data.id === "string" &&
    event.data.id.length <= 64 &&
    typeof event.data.enabled === "boolean"
  ) {
    const id = event.data.id;
    void ipcRenderer
      .invoke(QUICK_ASK_SHORTCUT_SET_CHANNEL, event.data.enabled)
      .then((value: unknown) => {
        const parsed = QuickAskShortcutStatusSchema.safeParse(value);
        return parsed.success
          ? parsed.data
          : { enabled: false, registered: false, talkFirst: false };
      })
      .catch(() => ({ enabled: false, registered: false, talkFirst: false }))
      .then((result) =>
        window.postMessage({ type: "pibot:quick-ask-shortcut-set-result", id, result }, "*"),
      );
  }
  if (
    event.data?.type === "pibot:quick-ask-talk-first-set" &&
    typeof event.data.id === "string" &&
    event.data.id.length <= 64 &&
    typeof event.data.on === "boolean"
  ) {
    const id = event.data.id;
    void ipcRenderer
      .invoke(QUICK_ASK_TALK_FIRST_SET_CHANNEL, event.data.on)
      .then((value: unknown) => {
        const parsed = QuickAskShortcutStatusSchema.safeParse(value);
        return parsed.success
          ? parsed.data
          : { enabled: false, registered: false, talkFirst: false };
      })
      .catch(() => ({ enabled: false, registered: false, talkFirst: false }))
      .then((result) =>
        window.postMessage({ type: "pibot:quick-ask-talk-first-set-result", id, result }, "*"),
      );
  }
});
ipcRenderer.on("pibot:port", (event, options: unknown) => {
  const scheduled =
    !!options &&
    typeof options === "object" &&
    "scheduled" in options &&
    options.scheduled === true;
  if (event.ports[0]) window.postMessage({ type: "pibot:port", scheduled }, "*", [event.ports[0]]);
});
ipcRenderer.on(BROWSER_FRAME_CHANNEL, (event, value: unknown) => {
  const botId =
    value && typeof value === "object" && "botId" in value ? IdSchema.safeParse(value.botId) : null;
  if (botId?.success && event.ports[0]) {
    const groupId = IdSchema.optional().safeParse((value as { groupId?: unknown }).groupId);
    if (!groupId.success) return;
    window.postMessage(
      {
        type: BROWSER_FRAME_CHANNEL,
        botId: botId.data,
        ...(groupId.data ? { groupId: groupId.data } : {}),
      },
      "*",
      [event.ports[0]],
    );
  }
});
ipcRenderer.on("pibot:status", (_event, envelope: unknown) => {
  window.postMessage({ type: "pibot:status", envelope }, "*");
});
ipcRenderer.on(DESKTOP_UPDATES_STATE_CHANNEL, (_event, value: unknown) => {
  const state = DesktopUpdateStateSchema.safeParse(value);
  if (state.success) window.postMessage({ type: "pibot:updates-state", state: state.data }, "*");
});
ipcRenderer.on(SYSTEM_RESUME_CHANNEL, (_event, value: unknown) => {
  const parsed = SystemResumeEventSchema.safeParse(value);
  if (parsed.success)
    window.postMessage({ type: "pibot:system-resume-push", resumedAt: parsed.data.resumedAt }, "*");
});
ipcRenderer.on(QUICK_ASK_STATE_CHANNEL, (_event, value: unknown) => {
  const parsed = QuickAskStateSchema.safeParse(value);
  if (parsed.success)
    window.postMessage({ type: "pibot:quick-ask-state-push", state: parsed.data }, "*");
});
ipcRenderer.on(QUICK_ASK_FOCUS_CHANNEL, () => {
  window.postMessage({ type: "pibot:quick-ask-focus-push" }, "*");
});
ipcRenderer.on(QUICK_ASK_REQUEST_STATE_CHANNEL, () => {
  window.postMessage({ type: "pibot:quick-ask-request-state-push" }, "*");
});
ipcRenderer.on(QUICK_ASK_SUBMIT_CHANNEL, (_event, value: unknown) => {
  const parsed = QuickAskSubmitSchema.safeParse(value);
  if (parsed.success)
    window.postMessage({ type: "pibot:quick-ask-submit-push", payload: parsed.data }, "*");
});
ipcRenderer.on(QUICK_ASK_TALK_CHANNEL, (_event, value: unknown) => {
  const parsed = QuickAskTalkCommandSchema.safeParse(value);
  if (parsed.success)
    window.postMessage({ type: "pibot:quick-ask-talk-push", command: parsed.data }, "*");
});
