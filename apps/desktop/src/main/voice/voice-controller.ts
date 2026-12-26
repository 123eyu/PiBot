/*
 * Voice input for the desktop window (Settings › Voice input and the composer's microphone).
 * Everything stays on this computer: the model files are downloaded once from Hugging Face or
 * ModelScope, recordings go from the window to the utility process in memory and are never
 * written to disk or sent anywhere.
 */
import { totalmem } from "node:os";
import { join } from "node:path";
import type { Logger } from "@pibot/observability";
import { type VoiceAction, type VoicePresence, VoicePresenceSchema } from "@pibot/protocol";
import {
  app,
  type BrowserWindow,
  session as electronSession,
  type IpcMainInvokeEvent,
  ipcMain,
  shell,
  systemPreferences,
} from "electron";
import {
  VOICE_ACTION_CHANNEL,
  VOICE_CANCEL_CHANNEL,
  VOICE_CHANGED_CHANNEL,
  VOICE_COMPUTER_MUTED_CHANNEL,
  VOICE_CONVERSATION_EVENT_CHANNEL,
  VOICE_DICTATE_AUDIO_CHANNEL,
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
  type VoiceDictateStartResult,
  VoiceListenSessionSchema,
  type VoiceListenStartResult,
  type VoiceMicrophone,
  type VoiceMicrophoneStatus,
  type VoiceModelId,
  VoiceModelIdSchema,
  type VoiceModelRole,
  VoiceSpeakRequestSchema,
  type VoiceSpeakResult,
  type VoiceStatus,
  VoiceTranscribeRequestSchema,
  type VoiceTranscribeResult,
} from "../../shared/voice.ts";
import { createLevelsHost } from "../computer/levels-host.ts";
import { voiceSaysAll } from "./sayable.ts";
import { VOICE_MODELS } from "./voice-catalog.ts";
import { createVoiceEngine, voiceEngineDir } from "./voice-engine.ts";
import { createVoiceModels } from "./voice-models.ts";

const PARTITION = "pibot-voice-models";

export function createVoiceController(options: {
  env?: Readonly<NodeJS.ProcessEnv>;
  dataDir: string;
  outputDir: string;
  mainWindow: BrowserWindow;
  logger: Logger;
  /** Conversation mode changed; the process that draws the live island shows it. */
  onPresence(presence: VoicePresence | null): void;
}) {
  let proxy: URL | undefined;
  let applied: string | null | undefined;
  let disposed = false;
  const engine = createVoiceEngine({
    lowMemory: totalmem() <= 8 * 1024 ** 3,
    previewDir:
      options.env?.PIBOT_TRIAL_LIVE_TEXT === "1"
        ? async () => options.env?.PIBOT_TRIAL_LIVE_DIR || readyModel("live")
        : undefined,
    outputDir: options.outputDir,
    engineDir: voiceEngineDir(app.isPackaged ? process.resourcesPath : undefined, app.isPackaged),
    logger: options.logger,
  });

  // The window's session grants everything by default (Electron's behaviour, unchanged here);
  // capture is narrowed to the microphone, for the main window's own top frame.
  const windowSession = options.mainWindow.webContents.session;
  windowSession.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (permission !== "media") {
      callback(true);
      return;
    }
    const types = "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
    callback(
      !options.mainWindow.isDestroyed() &&
        contents === options.mainWindow.webContents &&
        details.isMainFrame &&
        types.length > 0 &&
        types.every((type) => type === "audio"),
    );
  });

  // Its own in-memory session: no cookies from the app, and its proxy follows Pi Bot's setting
  // (or the system's) the way the updater's does.
  async function downloadSession() {
    const ses = electronSession.fromPartition(PARTITION);
    const wanted = proxy?.href ?? null;
    if (applied !== wanted) {
      await ses.closeAllConnections();
      await ses.setProxy(
        proxy
          ? { mode: "fixed_servers", proxyRules: `${proxy.protocol}//${proxy.host}` }
          : { mode: "system" },
      );
      applied = wanted;
    }
    return ses;
  }

  const models = createVoiceModels({
    dataDir: options.dataDir,
    session: downloadSession,
    proxyLogin: (auth) => {
      if (
        !proxy ||
        auth.host !== proxy.hostname ||
        auth.port !== Number(proxy.port || (proxy.protocol === "https:" ? 443 : 80))
      )
        return undefined;
      return {
        username: decodeURIComponent(proxy.username),
        password: decodeURIComponent(proxy.password),
      };
    },
    logger: options.logger,
    onChange: () => void push(),
  });

  async function status(): Promise<VoiceStatus> {
    return {
      engine: engine.available ? "ready" : "unavailable",
      models: await models.list(),
    };
  }

  async function push() {
    if (disposed || options.mainWindow.isDestroyed()) return;
    const value = await status();
    if (!options.mainWindow.isDestroyed())
      options.mainWindow.webContents.send(VOICE_CHANGED_CHANNEL, value);
  }

  /** Only the app's own main window may record or manage models. */
  const own = (event: IpcMainInvokeEvent) =>
    !options.mainWindow.isDestroyed() &&
    event.sender === options.mainWindow.webContents &&
    event.senderFrame === options.mainWindow.webContents.mainFrame;

  /** What the system says now; reading it never prompts. */
  function microphoneStatus(): VoiceMicrophoneStatus {
    // Chromium's fake capture device (automated tests) never touches the microphone, so there is
    // nothing to ask macOS for; asking would block the run on a system prompt.
    if (app.commandLine.hasSwitch("use-fake-device-for-media-stream")) return "granted";
    if (process.platform !== "darwin" && process.platform !== "win32") return "unsupported";
    const current = systemPreferences.getMediaAccessStatus("microphone");
    if (current === "granted") return "granted";
    if (current === "not-determined") return "not_determined";
    return current === "unknown" ? "unsupported" : "denied";
  }

  async function microphone(): Promise<VoiceMicrophone> {
    // Elsewhere Chromium's own capture request answers, with the system's reason.
    if (process.platform !== "darwin") return "granted";
    const current = microphoneStatus();
    if (current !== "not_determined") return current === "granted" ? "granted" : "denied";
    if (await systemPreferences.askForMediaAccess("microphone")) return "granted";
    // A person's "no" is recorded as denied. Still undecided means macOS refused without asking,
    // as it does when the build lacks the audio-input entitlement; Pi Bot is then not listed in
    // System Settings either.
    if (microphoneStatus() === "not_determined")
      options.logger.warn(
        JSON.stringify({
          module: "voice",
          event: "microphone_refused_unasked",
          hint: "audio_input_entitlement",
        }),
      );
    return "denied";
  }

  async function openMicrophoneSettings() {
    // macOS lists an app under Microphone only after it has asked once. An answer given just now,
    // yes or no, is the person's choice: the pane is for changing an earlier one.
    if (process.platform === "darwin") {
      const asking = microphoneStatus() === "not_determined";
      if ((await microphone()) === "granted") return true;
      if (asking && microphoneStatus() === "denied") return true;
    }
    const url =
      process.platform === "darwin"
        ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        : process.platform === "win32"
          ? "ms-settings:privacy-microphone"
          : undefined;
    if (url) void shell.openExternal(url);
    return !!url;
  }

  ipcMain.handle(VOICE_STATUS_CHANNEL, (event) => (own(event) ? status() : null));
  ipcMain.handle(VOICE_DOWNLOAD_CHANNEL, (event, id: unknown) => {
    const parsed = VoiceModelIdSchema.safeParse(id);
    if (!own(event) || !parsed.success || !engine.available) return false;
    models.download(parsed.data);
    return true;
  });
  ipcMain.handle(VOICE_CANCEL_CHANNEL, async (event, id: unknown) => {
    const parsed = VoiceModelIdSchema.safeParse(id);
    if (!own(event) || !parsed.success) return false;
    await models.cancel(parsed.data);
    return true;
  });
  ipcMain.handle(VOICE_REMOVE_CHANNEL, async (event, id: unknown) => {
    const parsed = VoiceModelIdSchema.safeParse(id);
    if (!own(event) || !parsed.success) return false;
    engine.release();
    await models.remove(parsed.data);
    return true;
  });
  ipcMain.handle(
    VOICE_TRANSCRIBE_CHANNEL,
    async (event, request: unknown): Promise<VoiceTranscribeResult> => {
      const parsed = VoiceTranscribeRequestSchema.safeParse(request);
      if (!own(event) || !parsed.success) return { ok: false, reason: "engine_failed" };
      const modelDir = await models.readyDir(parsed.data.model);
      if (!modelDir) return { ok: false, reason: "no_model" };
      return engine.transcribe({
        modelDir,
        samples: parsed.data.samples,
        sampleRate: parsed.data.sampleRate,
      });
    },
  );
  /** The first downloaded model of a role (the window's chosen recognizer when it is ready). */
  async function readyModel(role: VoiceModelRole, chosen?: VoiceModelId) {
    const ids = VOICE_MODELS.filter((model) => model.role === role).map((model) => model.id);
    for (const id of chosen && ids.includes(chosen) ? [chosen, ...ids] : ids) {
      const dir = await models.readyDir(id);
      if (dir) return dir;
    }
    return undefined;
  }

  // Conversation mode. The window owns the microphone (Chromium's echo cancellation removes Pi
  // Bot's own voice from it); audio reaches the worker only while listening was started from
  // the main window, and it is never kept: each utterance is decoded and dropped.
  const forward = engine.onConversation((event) => {
    if (!options.mainWindow.isDestroyed())
      options.mainWindow.webContents.send(VOICE_CONVERSATION_EVENT_CHANNEL, event);
  });
  /** The session the window wants; one switched off while its models are looked up never starts. */
  let wanted: number | undefined;
  ipcMain.handle(
    VOICE_LISTEN_START_CHANNEL,
    async (
      event,
      number: unknown,
      chosen: unknown,
      speak: unknown,
    ): Promise<VoiceListenStartResult> => {
      const session = VoiceListenSessionSchema.safeParse(number).data;
      if (!own(event) || !session) return { ok: false, reason: "engine_failed" };
      wanted = session;
      if (!engine.available) return { ok: false, reason: "engine_unavailable" };
      const parsed = VoiceModelIdSchema.safeParse(chosen);
      const modelDir = await readyModel("asr", parsed.success ? parsed.data : undefined);
      const vadDir = await readyModel("vad");
      if (!modelDir || !vadDir) return { ok: false, reason: "no_model" };
      const speechDir = speak === true ? await readyModel("tts") : undefined;
      if (wanted !== session) return { ok: false, reason: "busy" };
      const vadModel = join(vadDir, "silero_vad.onnx");
      return engine.listen({ session, modelDir, vadModel, speechDir })
        ? { ok: true }
        : { ok: false, reason: "engine_unavailable" };
    },
  );
  // The person talks while another app covers Pi Bot, or with its window closed to the tray.
  // Chromium would slow a hidden page's timers to one a second, then one a minute, and the hold
  // limit and the stop word's grace run on them. Lifted only while the mode is on.
  let awake = false;
  const keepAwake = (on: boolean) => {
    if (awake === on) return;
    awake = on;
    if (!options.mainWindow.isDestroyed())
      options.mainWindow.webContents.setBackgroundThrottling(!on);
  };
  let present = false;
  const report = (presence: VoicePresence | null) => {
    keepAwake(!!presence);
    if (!presence && !present) return;
    present = !!presence;
    options.onPresence(presence);
  };
  const onPresence = (event: Electron.IpcMainEvent, raw: unknown) => {
    if (
      options.mainWindow.isDestroyed() ||
      event.sender !== options.mainWindow.webContents ||
      event.senderFrame !== options.mainWindow.webContents.mainFrame
    )
      return;
    const parsed = VoicePresenceSchema.nullable().safeParse(raw);
    if (parsed.success) report(parsed.data);
  };
  ipcMain.on(VOICE_PRESENCE_CHANNEL, onPresence);
  // Of its own: the window may run in another process than the Bots do.
  const levels = createLevelsHost({ outputDir: options.outputDir, logger: options.logger });
  ipcMain.handle(VOICE_COMPUTER_MUTED_CHANNEL, async (event) => {
    if (!own(event)) return false;
    const now = await levels.levels({ action: "read_volume" });
    return "output" in now && now.output.muted === true;
  });
  ipcMain.handle(VOICE_SAYS_ALL_CHANNEL, async (event, text: unknown) => {
    if (!own(event) || typeof text !== "string") return false;
    const dir = await readyModel("tts");
    return !!dir && voiceSaysAll(dir, text);
  });
  const stopListening = () => {
    wanted = undefined;
    engine.stopListening();
  };
  ipcMain.handle(VOICE_LISTEN_STOP_CHANNEL, (event) => {
    if (own(event)) stopListening();
    return true;
  });
  const stopDictation = engine.onDictation((event) => {
    if (!options.mainWindow.isDestroyed())
      options.mainWindow.webContents.send(VOICE_DICTATE_EVENT_CHANNEL, event);
  });
  /** Counts starts and ends: a dictation ended while its models are looked up never starts. */
  let dictations = 0;
  const endDictation = (keep: boolean) => {
    dictations++;
    engine.endDictation(keep);
  };
  ipcMain.handle(
    VOICE_DICTATE_START_CHANNEL,
    async (event, accurate: unknown): Promise<VoiceDictateStartResult> => {
      if (!own(event)) return { ok: false, reason: "engine_failed" };
      if (!engine.available) return { ok: false, reason: "engine_unavailable" };
      const mine = ++dictations;
      const liveDir = await readyModel("live");
      if (!liveDir) return { ok: false, reason: "no_model" };
      const modelDir = accurate === true ? await readyModel("asr") : undefined;
      if (mine !== dictations) return { ok: false, reason: "busy" };
      const id = engine.dictate({ liveDir, modelDir });
      return id ? { ok: true, id } : { ok: false, reason: "busy" };
    },
  );
  ipcMain.handle(VOICE_DICTATE_END_CHANNEL, (event, keep: unknown) => {
    if (own(event)) endDictation(keep === true);
    return true;
  });
  /** ~50 ms pieces of the window's microphone; anything far larger is not the live stream. */
  const piece = (event: Electron.IpcMainEvent, samples: unknown): samples is Float32Array =>
    !options.mainWindow.isDestroyed() &&
    event.sender === options.mainWindow.webContents &&
    event.senderFrame === options.mainWindow.webContents.mainFrame &&
    samples instanceof Float32Array &&
    samples.length > 0 &&
    samples.length <= 16_000;
  const dictateAudio = (event: Electron.IpcMainEvent, samples: unknown) => {
    if (piece(event, samples)) engine.dictateAudio(samples);
  };
  ipcMain.on(VOICE_DICTATE_AUDIO_CHANNEL, dictateAudio);
  const warmDictation = (event: Electron.IpcMainEvent) => {
    if (
      options.mainWindow.isDestroyed() ||
      event.sender !== options.mainWindow.webContents ||
      event.senderFrame !== options.mainWindow.webContents.mainFrame
    )
      return;
    void readyModel("live").then((dir) => {
      if (dir && !disposed) engine.warmDictation(dir);
    });
  };
  ipcMain.on(VOICE_DICTATE_WARM_CHANNEL, warmDictation);
  const hear = (event: Electron.IpcMainEvent, samples: unknown) => {
    if (engine.listening && piece(event, samples)) engine.hear(samples);
  };
  ipcMain.on(VOICE_LISTEN_AUDIO_CHANNEL, hear);
  ipcMain.handle(
    VOICE_SPEAK_CHANNEL,
    async (event, request: unknown): Promise<VoiceSpeakResult> => {
      const parsed = VoiceSpeakRequestSchema.safeParse(request);
      if (!own(event) || !parsed.success) return { ok: false, reason: "engine_failed" };
      if (!engine.available) return { ok: false, reason: "engine_unavailable" };
      const modelDir = await readyModel("tts");
      if (!modelDir) return { ok: false, reason: "no_model" };
      const id = engine.speak({ modelDir, text: parsed.data.text });
      return id ? { ok: true, id } : { ok: false, reason: "engine_unavailable" };
    },
  );
  ipcMain.handle(VOICE_SPEAK_CANCEL_CHANNEL, (event, id: unknown) => {
    if (own(event) && typeof id === "number" && Number.isInteger(id)) engine.cancelSpeech(id);
    return true;
  });
  // A reload or a crashed renderer must not leave the microphone stream decoding.
  const reset = () => {
    stopListening();
    endDictation(false);
    report(null);
  };
  options.mainWindow.webContents.on("did-navigate", reset);
  options.mainWindow.webContents.on("render-process-gone", reset);

  ipcMain.handle(VOICE_MICROPHONE_CHANNEL, (event) =>
    own(event) ? microphone() : ("denied" satisfies VoiceMicrophone),
  );
  ipcMain.handle(VOICE_MICROPHONE_STATUS_CHANNEL, (event) =>
    own(event) ? microphoneStatus() : ("unsupported" satisfies VoiceMicrophoneStatus),
  );
  ipcMain.handle(VOICE_MICROPHONE_SETTINGS_CHANNEL, (event) =>
    own(event) ? openMicrophoneSettings() : false,
  );

  return {
    /** A button on the live island; the window owns the microphone and carries it out. */
    act(action: VoiceAction) {
      if (!disposed && !options.mainWindow.isDestroyed())
        options.mainWindow.webContents.send(VOICE_ACTION_CHANNEL, action);
    },
    /** Pi Bot's proxy setting, pushed with the updater's; null follows the system proxy. */
    setProxy(url: string | null | undefined) {
      try {
        proxy = url ? new URL(url) : undefined;
      } catch {
        proxy = undefined;
      }
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const channel of [
        VOICE_STATUS_CHANNEL,
        VOICE_DOWNLOAD_CHANNEL,
        VOICE_CANCEL_CHANNEL,
        VOICE_REMOVE_CHANNEL,
        VOICE_TRANSCRIBE_CHANNEL,
        VOICE_MICROPHONE_CHANNEL,
        VOICE_MICROPHONE_SETTINGS_CHANNEL,
        VOICE_MICROPHONE_STATUS_CHANNEL,
        VOICE_DICTATE_START_CHANNEL,
        VOICE_DICTATE_END_CHANNEL,
        VOICE_LISTEN_START_CHANNEL,
        VOICE_LISTEN_STOP_CHANNEL,
        VOICE_SPEAK_CHANNEL,
        VOICE_SPEAK_CANCEL_CHANNEL,
      ])
        ipcMain.removeHandler(channel);
      ipcMain.removeListener(VOICE_LISTEN_AUDIO_CHANNEL, hear);
      ipcMain.removeListener(VOICE_DICTATE_AUDIO_CHANNEL, dictateAudio);
      ipcMain.removeListener(VOICE_DICTATE_WARM_CHANNEL, warmDictation);
      stopDictation();
      ipcMain.removeListener(VOICE_PRESENCE_CHANNEL, onPresence);
      ipcMain.removeHandler(VOICE_COMPUTER_MUTED_CHANNEL);
      ipcMain.removeHandler(VOICE_SAYS_ALL_CHANNEL);
      levels.dispose();
      report(null);
      forward();
      if (!options.mainWindow.isDestroyed()) {
        options.mainWindow.webContents.removeListener("did-navigate", reset);
        options.mainWindow.webContents.removeListener("render-process-gone", reset);
      }
      windowSession.setPermissionRequestHandler(null);
      engine.dispose();
      await models.dispose();
    },
  };
}
