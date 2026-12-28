import {
  ANDROID_PHONE_CAPABILITIES,
  type GroupEvidenceExport,
  type GroupEvidenceSource,
  type MethodParams,
  type MethodResults,
  Methods,
  type PhoneControlDeviceMethod,
  type PhoneControlStopReason,
  type PhoneDataMethod,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import { z } from "zod";
import { scopeTarget } from "../features/chat/controls/scope.ts";
import { CachedConversationsSchema } from "../features/conversations/model.ts";
import type { IosShortcutsBridge } from "../features/phone-control/ios-shortcuts.ts";
import type { PhoneControlNative, PhoneControlStatus } from "../features/phone-control/native.ts";
import { phoneControlHandler } from "../features/phone-control/serve.ts";
import { appendPhoneDataLog, readPhoneDataPrefs } from "../features/phone-data/prefs.ts";
import {
  type PhoneDataDeps,
  type PhoneMediaSource,
  type PhoneSmsSource,
  phoneDataHandler,
} from "../features/phone-data/serve.ts";
import type { SmsShortcutInbox } from "../features/phone-data/sms-shortcut.ts";
import { uploadShared } from "../features/share/upload.ts";
import { StoredEditsSchema, StoredTodosSchema, todoKeys } from "../features/todos/model.ts";
import type { MobileKey } from "../i18n/messages.ts";
import {
  StoredApprovalsSchema,
  StoredGroupPlanSchema,
  StoredTopicsSchema,
  storeKeys,
} from "../storage/phone-store.ts";
import { MAX_COMPUTERS, type MobileStorage } from "../storage/state.ts";
import { ComputerSchema, PendingSchema } from "../storage/types.ts";
import { reportLinkEvent } from "../transport/diagnostics.ts";
import { createLenient } from "../transport/lenient.ts";
import type {
  ChatTarget,
  Computer,
  LinkConnection,
  MobileLink,
  PairResult,
  PendingFile,
  PendingMessage,
} from "../transport/link-port.ts";
import { type MobilePeer, MobileSession, type SessionState } from "../transport/session.ts";
import type { DesktopAbout } from "./compat.ts";
import { needsDeliveryCheck } from "./errors.ts";
import { OpenMetricsTracker, readDiagnosticsSummary } from "./open-metrics.ts";

export interface ResidentHostState {
  computerId: string;
  kind: "desktop" | "resident";
  setupNeeded: boolean;
  isolationAvailable?: boolean;
  /** The resident host's headless Bot browser, when the host reports it. */
  browser?: import("@pibot/protocol").ResidentBrowserStatus;
}
const hostCacheKey = (computerId: string) => `cache:${computerId}:host`;
const CachedHostSchema = z.object({
  kind: z.enum(["desktop", "resident"]),
  isolationAvailable: z.boolean().optional(),
});

export interface MobileSnapshot extends SessionState {
  ready: boolean;
  devices: Computer[];
  selectedId?: string;
  pending: number;
  /** Durable outbox messages for the selected computer, updated optimistically on send. */
  outbox: PendingMessage[];
  /**
   * Sends the computer just accepted, kept in memory for a few seconds so the bubble stays on
   * screen until the reloaded history carries the stored message (no blink in between).
   */
  delivered: (PendingMessage & { userMessageId: string; runIds?: string[] })[];
  /** Share of a pending message's files the computer has received, by client ID (0–1). */
  uploads: Record<string, number>;
  /**
   * The outbox message the last drain stopped at while online (upload refused, capacity, lost
   * receipt). It stays queued; the thread offers retry or removal.
   */
  failed?: string;
  /** Plain-language reason key for the stopped outbox message. */
  failedReason?: MobileKey;
  revision: number;
  refreshVersion: number;
  /** Bumped when phone-data switches change so push wake registration re-syncs with the desktop. */
  phoneDataRevision: number;
  /** The selected computer's version handshake (kept while offline). */
  desktop?: DesktopAbout;
  /** The selected host's kind, setup state and isolation status (kind/isolation kept offline). */
  host?: ResidentHostState;
  /** List items from the computer this app version could not read and left out. */
  skipped: number;
  /**
   * Android 「保持连接」 (maintainers 2026-11-11): the persistent remote-control service keeps the link in
   * the background. Off by default; on-demand push wake is the default (follow-up task).
   */
  keepConnected: boolean;
  /** True while a Bot is actively operating this phone (shows the in-app banner with Stop). */
  phoneControlActive: boolean;
  /** The person stopped Bots on this phone; the banner offers "Continue" until a Bot resumes. */
  phoneControlStopped: boolean;
}
const KEEP_CONNECTED_KEY = "app:keepConnected";
const STOPPED_BANNER_MS = 2 * 60_000;
/** A little longer than the phone lets a pause last (PibotAccessibilityService). */
const PAUSE_LINK_MS = 11 * 60_000;
/** Chats whose topic and messages are read into memory at start (the top of the chat list). */
const WARM_CHATS = 8;
// Proposal 5: 已送达 stays until the thread's history carries the message (the thread hides it
// then); this only bounds a history that never reloads (the chat was closed meanwhile).
const DELIVERED_MS = 60_000;
// A text send whose answer timed out goes again with the same client ID: the computer returns
// the first attempt's receipt, or says it is still finishing it ("uncertain", retried as well).
const SEND_RETRY_MS = [2_000, 5_000] as const;
// A quick app switch keeps the link: a fresh relay join + handshake + resume takes seconds, and
// the OS freezes or kills a socket that is left longer than this anyway.
const BACKGROUND_GRACE_MS = 30_000;
// With the remote-control service the link outlives the background; a computer that stays away
// this long (shut down, asleep) ends it, so a phone in a pocket does not retry for hours.
const BACKGROUND_RETRY_MS = 5 * 60_000;
export interface LinkServiceText {
  title: string;
  body: string;
  /** Name of the notification channel in the system settings. */
  channel: string;
}
/** Android remote-control foreground service; absent elsewhere. */
export interface LinkService {
  onTick?(listener: () => void): () => void;
  wakeReady?(): Promise<boolean>;
  /** False when the OS refused (a start from the background, a missing permission). */
  start(text: LinkServiceText): Promise<boolean>;
  update(text: LinkServiceText): Promise<void>;
  stop(): Promise<void>;
  /** Whether the service is up in this process (kept by "Stay connected" or a wake). */
  running?(): Promise<boolean>;
  /** "wake": the short service for one on-demand request (push wake, follow-up task). */
  text(state: "online" | "reconnecting" | "wake", computerName: string): LinkServiceText;
}
/**
 * Calls / notifications follow native support and the local switch (system permission is
 * checked at read time). Accessibility (`phone.ui`) reports Android support, local switch and
 * Accessibility service state; iOS reports `unsupported_platform`. Shizuku (`phone.shell`) has
 * no operation contract yet.
 */
function androidCapability(
  id: (typeof ANDROID_PHONE_CAPABILITIES)[number]["id"],
  version: number,
  key: (typeof ANDROID_PHONE_CAPABILITIES)[number]["key"],
  platform: "ios" | "android",
  support: { calls: boolean; notifications: boolean; ui?: PhoneControlStatus },
  prefs: { calls: boolean; notifications: boolean; ui: boolean },
) {
  if (platform !== "android")
    return { id, version, availability: "unsupported" as const, reason: "unsupported_platform" };
  if (key === "shell")
    return {
      id,
      version,
      availability: "unsupported" as const,
      reason: "operation_contract_pending",
    };
  if (key === "ui") {
    if (!support.ui?.supported)
      return {
        id,
        version,
        availability: "unsupported" as const,
        reason: "native_adapter_missing",
      };
    if (!prefs.ui) return { id, version, availability: "local_switch_off" as const };
    return {
      id,
      version,
      availability: "available" as const,
      ...(!support.ui.accessibilityEnabled ? { reason: "accessibility_off" } : {}),
    };
  }
  if (!support[key])
    return { id, version, availability: "unsupported" as const, reason: "native_adapter_missing" };
  return {
    id,
    version,
    availability: prefs[key] ? ("available" as const) : ("local_switch_off" as const),
  };
}
/** This phone's data sources; absent ones answer "unsupported". */
export interface PhoneDataNative {
  readPages?: PhoneDataDeps["readPages"];
  phoneControl?: PhoneControlNative;
  appVersion?: string;
  platform: "ios" | "android";
  media?: PhoneMediaSource;
  sms?: PhoneSmsSource;
  /** iPhone: SMS codes handed over by the owner's Shortcuts automation. */
  smsShortcut?: SmsShortcutInbox;
  /** iPhone: fixed-action bridge over Apple Shortcuts x-callback-url. */
  iosShortcuts?: IosShortcutsBridge;
}
/** The link went away under the call; nothing about the message itself. */
function linkLost(error: unknown) {
  if (error instanceof RpcError) return error.code === RpcErrorCodes.closed;
  return error instanceof Error && (error.message === "offline" || error.name === "AbortError");
}
/** No answer in time, or the computer still finishing the same ID: worth the same ID again. */
function unsettled(error: unknown) {
  if (error instanceof RpcError)
    return (
      error.code === RpcErrorCodes.timeout ||
      (error.code === RpcErrorCodes.busy && error.message === "remote_message_uncertain")
    );
  return error instanceof Error && error.name === "TimeoutError";
}
function sendFailureReason(error: unknown, submitted: boolean): MobileKey {
  if (error instanceof RpcError) {
    if (error.message === "remote_addition_unsupported") return "pendingAdditionUnsupported";
    if (error.message === "remote_message_uncertain") return "pendingUncertain";
    if (error.message === "append_duplicate") return "pendingAdditionDuplicate";
    if (error.code === RpcErrorCodes.noModel) return "pendingFailNoModel";
    if (error.code === RpcErrorCodes.busy) return "pendingFailBusy";
    if (error.code === RpcErrorCodes.timeout) return "pendingFailTimeout";
    if (error.code === RpcErrorCodes.invalidParams) return "pendingFailInvalid";
    if (error.code === RpcErrorCodes.unsupported || error.code === RpcErrorCodes.methodNotFound)
      return "pendingFailUnsupported";
  }
  if (error instanceof Error) {
    if (error.name === "TimeoutError") return "pendingFailTimeout";
    if (error.message === "share_unavailable") return "pendingFailAttachment";
    if (error.message === "attachments_too_large") return "pendingFailTooLarge";
  }
  return submitted ? "pendingUncertain" : "pendingFailGeneric";
}
const pauseFor = (signal: AbortSignal, ms: number) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener("abort", stop, { once: true });
  });
export class MobileRuntime {
  private state: MobileSnapshot = {
    ready: false,
    devices: [],
    pending: 0,
    outbox: [],
    delivered: [],
    uploads: {},
    revision: 0,
    refreshVersion: 0,
    phoneDataRevision: 0,
    skipped: 0,
    keepConnected: false,
    phoneControlActive: false,
    phoneControlStopped: false,
    status: "offline",
    peer: null,
  };
  private listeners = new Set<() => void>();
  private session: MobileSession;
  private tail: Promise<unknown> = Promise.resolve();
  private flushing?: Promise<void>;
  private readonly evidenceFlushing = new Set<string>();
  private flushAgain = false;
  private candidate?: PairResult;
  private foreground = true;
  /** Selected computer has Android Accessibility actions enabled; keeps the link alive in background. */
  private phoneControlUiEnabled = false;
  private disposed = false;
  private readonly deliveryTimers = new Map<
    MobileSnapshot["delivered"][number],
    ReturnType<typeof setTimeout>
  >();
  private wakeUntil = 0;
  private wakeWork?: Promise<void>;
  private pushRegistration?: { token: string | null; language: "zh" | "en"; computerId: string };
  private pushWakeDirty = new Set<string>();
  private wakeReads = 0;
  private backgroundTimer?: ReturnType<typeof setTimeout>;
  private stopping?: Promise<void>;
  private pairAbort?: AbortController;
  private skipped = 0;
  private skipQueued = false;
  private aboutPeer?: MobilePeer;
  private resyncSeen = 0;
  private serviceOn = false;
  private serviceKey?: string;
  private serviceWork: Promise<void> = Promise.resolve();
  private offlineSince?: number;
  private language: "zh" | "en" = "en";
  /** The foreground state the computer last acknowledged, and the one on its way to it. */
  private foregroundSent?: boolean;
  private foregroundSending?: boolean;
  /** A screen's read was refused in the background; it must run again on the return. */
  private readRefused = false;
  /** How this phone reads what the computer sends (shared by every session). */
  readonly lenient = createLenient(() => this.noteSkip());
  /** Local-only open → readable and open → usable timing metrics (no telemetry). */
  readonly openMetrics = new OpenMetricsTracker();
  constructor(
    readonly storage: MobileStorage,
    private readonly link: MobileLink,
    /** 0 suspends at once (the dev scenarios check that path). */
    private readonly backgroundGraceMs = BACKGROUND_GRACE_MS,
    /** The offline engine answers its own tool calls with the same native sources. */
    readonly phone: PhoneDataNative = { platform: "android" },
    private readonly linkService?: LinkService,
  ) {
    this.session = new MobileSession(
      link,
      storage,
      () => {
        const state = this.session.state;
        const selectedId = this.state.selectedId;
        const wasOnline = this.state.status === "online";
        let host = this.state.host;
        if (state.status === "online" && selectedId) {
          if (state.hostKind) {
            const nextHost: ResidentHostState = {
              computerId: selectedId,
              kind: state.hostKind,
              setupNeeded: state.setupNeeded === true,
              isolationAvailable: state.isolationAvailable,
              ...(state.browser ? { browser: state.browser } : {}),
            };
            const cachedChanged =
              host?.computerId !== selectedId ||
              host.kind !== nextHost.kind ||
              host.isolationAvailable !== nextHost.isolationAvailable;
            host = nextHost;
            if (cachedChanged) {
              void this.storage.data
                .put(hostCacheKey(selectedId), {
                  kind: nextHost.kind,
                  ...(nextHost.isolationAvailable !== undefined
                    ? { isolationAvailable: nextHost.isolationAvailable }
                    : {}),
                })
                .catch(() => {
                  /* Non-secret display hint only; live devices.self refreshes it on connect. */
                });
            }
          } else {
            host = undefined;
          }
        }
        this.patch({ ...state, host });
        // A resumed reconnect keeps every screen; one whose read the drop cut off reads again.
        if (state.resync !== undefined && state.resync !== this.resyncSeen) {
          this.resyncSeen = state.resync;
          if (state.resync > 0) this.refresh();
        }
        if (state.status === "online") {
          // A kept session that was reconnecting when the app came back never connects again
          // (a new connection reports on connect and resumes its own stream), so the return's
          // report and catch-up happen when it is online once more.
          if (!wasOnline && this.foregroundSent !== true && this.foregroundSending !== true)
            this.catchUpOnReturn();
          else if (!wasOnline && this.foreground && this.readRefused) {
            this.readRefused = false;
            this.refresh();
          }
          this.offlineSince = undefined;
          this.openMetrics.markUsable();
          void this.flush();
          if (this.state.selectedId) void this.flushEvidenceExports(this.state.selectedId);
          void this.checkAbout();
          const selected = this.state.selectedId;
          const push = this.pushRegistration;
          if (selected && this.pushWakeDirty.has(selected) && push?.computerId === selected)
            void this.registerPush(push.token, push.language, selected).catch(() => {
              // Retried on the next online session; local switch checks remain authoritative.
            });
        } else if (state.status === "offline") this.offlineSince ??= Date.now();
        if (
          !this.foreground &&
          this.serviceOn &&
          state.status === "offline" &&
          Date.now() - (this.offlineSince ?? Date.now()) > BACKGROUND_RETRY_MS
        )
          void this.serial(async () => {
            if (!this.disposed && !this.foreground) await this.session.stop(true);
          }).catch(() => this.patch({ error: "uncertain" }));
        this.syncService();
      },
      (computer, connection, signal) => this.connected(computer, connection, signal),
      this.lenient,
    );
  }
  // One patch per burst: a list page can skip many items in one parse.
  private noteSkip() {
    this.skipped++;
    if (this.skipQueued) return;
    this.skipQueued = true;
    queueMicrotask(() => {
      this.skipQueued = false;
      this.patch({ skipped: this.skipped });
    });
  }
  /** Once per connection, ask the computer for its version and compatibility level. */
  private async checkAbout() {
    const computerId = this.state.selectedId;
    let current: ReturnType<MobileSession["current"]>;
    try {
      current = this.session.current();
    } catch {
      return; // Went offline already; the next connection asks again.
    }
    if (!computerId || this.aboutPeer === current.peer) return;
    this.aboutPeer = current.peer;
    let about: DesktopAbout = { computerId };
    try {
      const answer = await current.peer.call("app.about", undefined, {
        signal: current.signal,
        timeoutMs: 10_000,
      });
      about = {
        computerId,
        version: answer.version,
        level: answer.phoneCompat,
        preflightSelection: answer.phonePreflightSelection,
        platform: answer.platform,
        showRunReceipts: answer.showRunReceipts,
      };
    } catch {
      if (current.signal.aborted) return;
      // A desktop older than the handshake refuses the method: unknown, no notice. A known answer
      // for the same computer survives a one-off failure (timeout) until the next connection.
      if (this.state.desktop?.computerId === computerId) return;
    }
    if (this.state.selectedId === computerId) this.patch({ desktop: about });
  }
  /**
   * Answers the computer's data calls for this session (foreground or the background grace;
   * the link ends after it) with this computer's switches, and tells it which are on.
   */
  private connected(computer: Computer, connection: LinkConnection, signal: AbortSignal) {
    const dataHandler = phoneDataHandler({
      ...this.phone,
      prefs: () => readPhoneDataPrefs(this.storage.data, computer.id),
      localRevoked: () => this.localSwitches(computer.id),
      log: (entry) => appendPhoneDataLog(this.storage.data, computer.id, entry),
    });
    const control = phoneControlHandler({
      platform: this.phone.platform,
      native: this.phone.phoneControl,
      iosShortcuts: this.phone.iosShortcuts,
      prefs: () => readPhoneDataPrefs(this.storage.data, computer.id),
      localRevoked: () => this.localSwitches(computer.id),
      onOperatingChange: (active) => {
        // A Bot operating again means the phone accepted a new run: the earlier Stop is over.
        if (active) {
          this.showStopped(false);
          clearTimeout(this.backgroundTimer);
          this.backgroundTimer = undefined;
        }
        if (this.state.phoneControlActive !== active) this.patch({ phoneControlActive: active });
        if (active && this.linkService) {
          this.wakeUntil = Math.max(this.wakeUntil, Date.now() + 60_000);
          this.syncService();
        }
      },
      log: (entry) => appendPhoneDataLog(this.storage.data, computer.id, entry),
    });
    void this.sendPause();
    const offStopped = this.phone.phoneControl?.onStopped((reason) => {
      this.phonePause = undefined;
      this.patch({ phoneControlActive: false });
      this.showStopped(reason !== "disabled");
      void connection
        .notifyPhoneControlStopped?.(reason, AbortSignal.any([signal, AbortSignal.timeout(5_000)]))
        .catch(() => {
          // Best-effort notice to the computer; the next call also sees the native stop latch.
        });
    });
    const off = connection.serve(async (method, params, requestSignal) => {
      this.wakeReads++;
      try {
        if (method.startsWith("phoneControl.")) {
          return await control.handle(method as PhoneControlDeviceMethod, params, requestSignal);
        }
        return await dataHandler(method as PhoneDataMethod, params, requestSignal);
      } finally {
        this.wakeReads--;
        if (this.wakeUntil) this.wakeUntil = Math.max(this.wakeUntil, Date.now() + 60_000);
      }
    });
    void this.reportPhoneData(computer.id, connection, signal);
    // The computer keeps the last state per phone across sessions; say where this one starts.
    this.sendForeground(connection, signal);
    return () => {
      off();
      offStopped?.();
      control.dispose();
      void this.phone.phoneControl?.stop("done").catch(() => undefined);
    };
  }
  /** The last pause or Continue the computer has not confirmed yet, or a pause still on. */
  private phonePause?: boolean;
  private offPhonePaused?: () => void;
  /**
   * The person took the phone in hand, or handed it back. While they use it the link stays up, or
   * their Continue could not reach the waiting Bot.
   */
  private phoneControlPaused(paused: boolean) {
    this.phonePause = paused;
    if (this.state.phoneControlActive) this.patch({ phoneControlActive: false });
    if (paused && this.linkService) {
      this.wakeUntil = Math.max(this.wakeUntil, Date.now() + PAUSE_LINK_MS);
      this.syncService();
    }
    void this.sendPause();
  }
  /** Also sent by each new connection: the link may have dropped while the person used the phone. */
  private async sendPause() {
    const paused = this.phonePause;
    if (paused === undefined) return;
    let current: ReturnType<MobileSession["current"]>;
    try {
      current = this.session.current();
    } catch {
      return; // Offline: the next connection sends it.
    }
    const within = () => AbortSignal.any([current.signal, AbortSignal.timeout(5_000)]);
    try {
      await current.connection.notifyPhoneControlPaused?.(paused, within());
      if (!paused && this.phonePause === false) this.phonePause = undefined;
    } catch {
      if (!paused || current.signal.aborted) return;
      // An older computer cannot wait: it gets the stop it knows.
      await current.connection.notifyPhoneControlStopped?.("user_touch", within()).catch(() => {
        // The next call meets the phone's own latch.
      });
    }
  }
  /** Whether the person is at the computer; unknown (offline, older computer) counts as no. */
  private async personAtComputer() {
    try {
      const { connection, signal } = this.session.current();
      return (
        (await connection.personAtComputer?.(
          AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
        )) === true
      );
    } catch {
      return false;
    }
  }
  /** Immediately stops any active Bot phone control and notifies the paired computer. */
  async stopPhoneControl(reason: PhoneControlStopReason = "user_stop") {
    this.patch({ phoneControlActive: false });
    this.showStopped(reason !== "disabled");
    await this.phone.phoneControl?.stop(reason).catch(() => undefined);
    try {
      const { connection, signal } = this.session.current();
      await connection.notifyPhoneControlStopped?.(
        reason,
        AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
      );
    } catch {
      // Offline or older computer; the local stop already took effect.
    }
  }
  /** "Continue" on the phone: the person lets the stopped Bot run go on. */
  async resumePhoneControl() {
    this.showStopped(false);
    await this.phone.phoneControl?.resume().catch(() => undefined);
  }
  private stoppedTimer?: ReturnType<typeof setTimeout>;
  /** The "stopped · Continue" banner; it leaves on its own after a while (the Stop stays). */
  private showStopped(on: boolean) {
    clearTimeout(this.stoppedTimer);
    this.stoppedTimer = on
      ? setTimeout(() => {
          this.stoppedTimer = undefined;
          if (this.state.phoneControlStopped) this.patch({ phoneControlStopped: false });
        }, STOPPED_BANNER_MS)
      : undefined;
    if (this.state.phoneControlStopped !== on) this.patch({ phoneControlStopped: on });
  }
  /**
   * A phone-control approval arrived while a Bot operates this phone: hide the operating banner
   * and, when `openCard` is true (high-risk commitment approvals), bring the card to the front.
   * Ordinary per-round approvals only pause the operating banner so desktop-initiated runs do not
   * hijack the phone screen. Someone at the computer answers there, so the phone stays as it is.
   * Says whether the card opened, or why not.
   */
  async pausePhoneControlForApproval(approvalId: string, openCard = true) {
    if (this.state.phoneControlActive) this.patch({ phoneControlActive: false });
    const pc = this.phone.phoneControl;
    await pc?.stop("approval_pending").catch(() => undefined);
    if (!openCard) return "not_needed" as const;
    if (await this.personAtComputer()) return "at_computer" as const;
    if (this.foreground || !pc) return "failed" as const;
    return (await pc.showApproval(approvalId)) ? ("opened" as const) : ("failed" as const);
  }
  /**
   * One Android Accessibility service serves every paired computer: it stays on while any of
   * them has "Let Bots operate this phone" on, and is turned off when none has (also when the person
   * enabled it in Android Settings without turning a switch on).
   */
  async syncAccessibilityService(justEnabled = false) {
    const pc = this.phone.phoneControl;
    if (this.phone.platform !== "android" || !pc || this.disposed) return;
    const devices = await this.storage.computers();
    for (const device of devices)
      if ((await readPhoneDataPrefs(this.storage.data, device.id)).ui) return;
    const status = await pc.status();
    if (!status.accessibilityEnabled) return;
    if (this.state.phoneControlActive) this.patch({ phoneControlActive: false });
    await pc.disableAccessibilityService(
      justEnabled ? { page: devices.length ? "phone-data" : "" } : undefined,
    );
  }
  /** `serviceStarted`: the push handler already started the short service; this run owns it. */
  wake(id: string, signal: AbortSignal, serviceStarted = false) {
    if (serviceStarted && this.linkService) this.serviceOn = true;
    this.wakeWork ??= this.runWake(id, signal).finally(() => {
      this.wakeWork = undefined;
      // Early returns (already in the foreground, an unknown computer) skip runWake's own
      // cleanup; this stops a handed-over service nobody wants any more.
      if (serviceStarted) this.syncService();
    });
    return this.wakeWork;
  }
  private async runWake(id: string, signal: AbortSignal) {
    if (this.disposed) return;
    const device = this.state.devices.find((d) => d.id === id);
    if (!device) return;
    if (this.foreground) {
      // Already in the foreground: make sure the requested computer is selected and connecting.
      if (this.state.selectedId !== id) await this.switchComputer(id, false);
      else if (this.state.status !== "online") {
        if (this.session.running()) this.session.reconnectNow();
        else await this.session.start(device);
      }
      return;
    }
    if (this.state.selectedId !== id) await this.switchComputer(id, false);
    await this.serviceWork;
    this.wakeUntil = Date.now() + 60_000;
    // Best-effort short foreground service extends the Android background window. Even if Android
    // 12+/14+ refuses FGS start from background (battery optimized / vendor limits), still attempt
    // to connect within the OS's active FCM background execution window instead of giving up.
    if (this.linkService && !this.serviceOn) {
      try {
        this.serviceOn = await this.linkService.start(this.linkService.text("wake", ""));
      } catch {
        this.serviceOn = false;
      }
      if (!this.serviceOn) reportLinkEvent("wake_service_refused");
    }
    clearTimeout(this.backgroundTimer);
    try {
      if (!this.session.running()) await this.session.start(device);
      else await this.session.resume();
      while (!signal.aborted && (this.wakeReads > 0 || Date.now() < this.wakeUntil)) {
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", done);
            resolve();
          };
          const timer = setTimeout(done, 500);
          signal.addEventListener("abort", done, { once: true });
          if (signal.aborted) done();
        });
      }
    } finally {
      this.wakeUntil = 0;
      try {
        if (!this.foreground && !this.state.keepConnected) await this.session.stop(true);
      } finally {
        this.syncService();
        await this.serviceWork;
      }
    }
  }
  /** Whether this build can keep the link in the background (Android local module present). */
  canKeepConnected() {
    return !!this.linkService;
  }
  async setKeepConnected(on: boolean) {
    if (!this.linkService) throw new Error("unsupported");
    await this.storage.data.put(KEEP_CONNECTED_KEY, on);
    this.patch({ keepConnected: on });
    this.syncService();
  }
  /** The UI language, for the computer's per-phone record (pushes are worded in it). */
  setLanguage(language: "zh" | "en") {
    this.language = language;
  }
  private reportForeground() {
    let current: ReturnType<MobileSession["current"]>;
    try {
      current = this.session.current();
    } catch {
      // Not online now. A new connection reports on connect; a kept one that comes back online
      // without connecting again reports from the state listener (catchUpOnReturn).
      return;
    }
    this.sendForeground(current.connection, current.signal);
  }
  /**
   * The computer holds events back while this phone is in the background, so it must learn of
   * every change; an older computer or a lost request is retried on the next return online.
   */
  private sendForeground(connection: LinkConnection, signal: AbortSignal) {
    const value = this.foreground;
    const sent = connection.reportForeground?.(
      value,
      this.language,
      AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    );
    if (!sent) {
      // A connection without the report (fixtures) has nothing to hold back by it.
      this.foregroundSent = value;
      return;
    }
    this.foregroundSending = value;
    void sent
      .then(
        () => {
          this.foregroundSent = value;
        },
        () => {
          if (this.foregroundSent === value) this.foregroundSent = undefined;
        },
      )
      .finally(() => {
        if (this.foregroundSending === value) this.foregroundSending = undefined;
      });
  }
  /**
   * Back in the foreground on a session that did not connect again (kept through the background,
   * or resumed in place after a suspend): tell the computer, then read what it held back from
   * this phone's cursor (MobileSession.catchUp) and re-run the reads refused meanwhile.
   */
  private catchUpOnReturn() {
    if (!this.foreground || this.state.status !== "online") return;
    if (this.foregroundSent !== true && this.foregroundSending !== true) this.reportForeground();
    void this.session.catchUp();
    if (this.readRefused) {
      this.readRefused = false;
      this.refresh();
    }
  }
  /**
   * The remote-control service runs while a paired computer's link is up or coming back. Android
   * only lets it start in the foreground; updates and the stop work from the background too.
   */
  private offServiceTick?: () => void;
  private offServiceConnected?: () => void;
  private get keepLinkInBackground() {
    return this.state.keepConnected || this.phoneControlUiEnabled;
  }
  private syncService() {
    const service = this.linkService;
    if (!service) return;
    const device = this.state.devices.find((d) => d.id === this.state.selectedId);
    // A short lease must survive session.start() retiring the previous socket: its temporary
    // offline publication is not the end of the background service's ownership.
    const want =
      device && !this.disposed
        ? Date.now() < this.wakeUntil
          ? ("wake" as const)
          : this.keepLinkInBackground && this.session.running()
            ? this.state.status === "online"
              ? ("online" as const)
              : ("reconnecting" as const)
            : undefined
        : undefined;
    this.serviceWork = this.serviceWork
      .then(async () => {
        if (this.disposed) return;
        if (!want || !device) {
          if (!this.serviceOn) return;
          this.session.setNativeClock(false);
          this.offServiceTick?.();
          this.offServiceTick = undefined;
          this.serviceOn = false;
          this.serviceKey = undefined;
          await service.stop();
          reportLinkEvent("service_stopped");
          return;
        }
        const key = `${want}:${device.name}`;
        if (!this.serviceOn) {
          if (!this.foreground) return;
          this.serviceOn = await service.start(service.text(want, device.name));
          // stop() awaits this queue before stopping native; do not attach a late listener.
          if (this.disposed) return;
          this.serviceKey = this.serviceOn ? key : undefined;
          this.session.setNativeClock(
            this.serviceOn &&
              !this.foreground &&
              (this.keepLinkInBackground || Date.now() < this.wakeUntil),
          );
          if (this.serviceOn)
            this.offServiceTick = service.onTick?.(() => {
              if (
                !this.disposed &&
                !this.foreground &&
                this.serviceOn &&
                (this.keepLinkInBackground || Date.now() < this.wakeUntil)
              )
                this.session.backgroundTick();
            });
          reportLinkEvent(this.serviceOn ? "service_started" : "service_refused");
          return;
        }
        if (this.serviceKey === key) return;
        this.serviceKey = key;
        await service.update(service.text(want, device.name));
      })
      .catch(() => {
        this.offServiceTick?.();
        this.offServiceTick = undefined;
        this.session.setNativeClock(false);
        // Without the service the background grace applies; nothing else depends on it.
        this.serviceOn = false;
        this.serviceKey = undefined;
      });
  }
  // One counter per computer (the session keeps a spread copy of the connection, so the
  // object is no key). A newer report — a switch change or a new session — supersedes older ones
  // still waiting on prefs or the native probe, so a stale manifest is never sent after it.
  private readonly reportGenerations = new Map<string, number>();
  private reported?: { connection: LinkConnection; content: string };
  private async reportPhoneData(
    id: string,
    connection: LinkConnection,
    signal: AbortSignal,
    changedOnly = false,
  ) {
    const generation = (this.reportGenerations.get(id) ?? 0) + 1;
    this.reportGenerations.set(id, generation);
    const latest = () => !signal.aborted && this.reportGenerations.get(id) === generation;
    try {
      const prefs = await readPhoneDataPrefs(this.storage.data, id);
      if (!latest()) return;
      if (id === this.state.selectedId) {
        const nextUi = this.phone.platform === "android" && prefs.ui === true;
        if (this.phoneControlUiEnabled !== nextUi) {
          this.phoneControlUiEnabled = nextUi;
          this.syncService();
        }
      }
      // A probe failure must not withhold the whole manifest: it only reports that kind unsupported.
      const supported = (kind: "calls" | "notifications") =>
        this.phone.platform === "android" && this.phone.readPages
          ? this.phone.readPages.supported(kind, signal).catch(() => false)
          : Promise.resolve(false);
      const calls = await supported("calls");
      if (!latest()) return;
      const notifications = await supported("notifications");
      if (!latest()) return;
      const ui =
        this.phone.platform === "android" && this.phone.phoneControl
          ? await this.phone.phoneControl.status(signal).catch(() => undefined)
          : undefined;
      if (!latest()) return;
      const support = { calls, notifications, ...(ui ? { ui } : {}) };
      const state = {
        ...(connection.supportsEndpointCapabilities?.()
          ? {
              manifest: {
                endpointKind: "phone" as const,
                platform: this.phone.platform,
                appVersion: this.phone.appVersion ?? "unknown",
                capabilities: [
                  ...ANDROID_PHONE_CAPABILITIES.map(({ id, version, key }) =>
                    androidCapability(id, version, key, this.phone.platform, support, prefs),
                  ),
                  {
                    id: "phone.media",
                    version: 1,
                    availability: !this.phone.media
                      ? ("unsupported" as const)
                      : prefs.media
                        ? ("available" as const)
                        : ("local_switch_off" as const),
                  },
                  {
                    id: "phone.sms",
                    version: 1,
                    availability: !(this.phone.platform === "android"
                      ? this.phone.sms
                      : this.phone.smsShortcut)
                      ? ("unsupported" as const)
                      : prefs.smsCode
                        ? ("available" as const)
                        : ("local_switch_off" as const),
                  },
                ],
              },
            }
          : {}),
        platform: this.phone.platform,
        media: prefs.media,
        smsCode: prefs.smsCode && this.phone.platform === "android",
      };
      const content = JSON.stringify(state);
      // Sending the same state again would make the computer check its grants anew mid-task.
      if (
        changedOnly &&
        this.reported?.connection === connection &&
        this.reported.content === content
      )
        return;
      await connection.reportPhoneData(
        state,
        AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
      );
      this.reported = { connection, content };
    } catch {
      // Modern sessions remain denied without an accepted enabled list; retry on reconnect or switch change.
    }
  }
  private readonly localRevocations = new Map<string, AbortController>();
  private localSwitches(computerId: string) {
    const current = this.localRevocations.get(computerId) ?? new AbortController();
    this.localRevocations.set(computerId, current);
    return current.signal;
  }
  /** The phone-data page changed a switch: show it on the computer now. */
  phoneDataChanged(computerId: string) {
    this.pushWakeDirty.add(computerId);
    this.patch({ phoneDataRevision: this.state.phoneDataRevision + 1 });
    const push = this.pushRegistration;
    if (push?.computerId === computerId && this.state.status === "online")
      void this.registerPush(push.token, push.language, computerId).catch(() => {
        // Marked dirty above so the next online session re-syncs the wake flag.
      });
    // In-flight reads started under the old switches are revoked before anything else.
    // The transport is invalidated too, without waiting for the new manifest's native probe.
    this.localRevocations.get(computerId)?.abort();
    this.localRevocations.delete(computerId);
    void this.syncAccessibilityService().catch(() => {
      // Storage or the native module is unavailable now; the next start or foreground retries.
    });
    if (computerId !== this.state.selectedId || this.state.status !== "online") return;
    try {
      this.session.current().connection.invalidatePhoneReads?.();
      // Reads stay refused until the computer answers a new report, even an identical one.
      this.reported = undefined;
    } catch {
      // Went offline meanwhile; the next session starts without old reads.
    }
    this.reportPhoneDataNow(false);
  }
  /**
   * What this phone offers may have changed without a switch here: the person turned Accessibility
   * or another access on or off in Android Settings, and the computer still shows the old state.
   */
  private reportPhoneDataNow(changedOnly = true) {
    const id = this.state.selectedId;
    if (!id || this.state.status !== "online") return;
    try {
      const { connection, signal } = this.session.current();
      void this.reportPhoneData(id, connection, signal, changedOnly);
    } catch {
      // Went offline meanwhile; the next session reports on connect.
    }
  }
  getSnapshot = () => this.state;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  private patch(value: Partial<MobileSnapshot>) {
    if (this.disposed) return;
    if (value.delivered) this.syncDeliveryTimers(value.delivered);
    this.state = { ...this.state, ...value, revision: this.state.revision + 1 };
    for (const fn of this.listeners) fn();
  }
  private serial<T>(fn: () => Promise<T>) {
    const work = this.tail.then(fn);
    this.tail = work.catch(() => undefined); // Caller reports a fixed error; keep the mutation lane usable.
    return work;
  }
  async initialize() {
    const [devices, keepConnected] = await Promise.all([
      this.storage.computers(),
      this.storage.data.get(KEEP_CONNECTED_KEY).catch(() => false),
      this.openMetrics.load(this.storage.data),
    ]);
    if (this.disposed) return;
    this.patch({
      devices,
      ready: true,
      keepConnected: !!this.linkService && keepConnected === true,
    });
    this.offPhonePaused ??= this.phone.phoneControl?.onPaused((paused) =>
      this.phoneControlPaused(paused),
    );
    this.offServiceConnected ??= this.phone.phoneControl?.onServiceConnected(() => {
      this.reportPhoneDataNow();
      void this.syncAccessibilityService(true).catch(() => {
        // Retried on the next foreground or switch change.
      });
    });
    void this.syncAccessibilityService().catch(() => {
      // Retried on the next foreground or switch change.
    });
    if (devices[0]) await this.select(devices[0].id);
    // Defer stale share-file cleanup off the cold-start paint path so cached screens open first.
    if (!this.disposed) void this.storage.sweepShare().catch(() => undefined);
  }
  select(id: string) {
    return this.switchComputer(id, true);
  }
  // A background wake or a one-off background read must not change the next cold start.
  private switchComputer(id: string, remember: boolean) {
    return this.serial(async () => {
      if (this.disposed || !this.state.devices.some((device) => device.id === id)) return;
      await this.session.stop();
      await this.flushing;
      await this.activateComputer(id, remember);
    });
  }
  reconnect(id: string) {
    return this.serial(async () => {
      const device = this.state.devices.find((item) => item.id === id);
      if (!device || this.disposed || !this.foreground) return;
      if (id !== this.state.selectedId) {
        await this.session.stop();
        await this.flushing;
        await this.activateComputer(id);
      } else if (this.session.running() && this.state.error !== "unavailable")
        this.session.reconnectNow();
      else await this.session.start(device);
    });
  }
  private async activateComputer(id: string, remember = true) {
    const device = this.state.devices.find((d) => d.id === id);
    if (!device || this.disposed) return;
    const same = this.state.desktop?.computerId === id;
    // What was skipped and what the handshake said belong to the computer they came from.
    if (!same) this.skipped = 0;
    const [rawHost, outbox] = await Promise.all([
      this.storage.data.get(hostCacheKey(id)).catch(() => undefined),
      this.storage.outbox(id),
    ]);
    const cachedHost = CachedHostSchema.safeParse(rawHost);
    const host: ResidentHostState | undefined =
      this.state.host?.computerId === id
        ? { ...this.state.host, setupNeeded: false }
        : cachedHost.success
          ? {
              computerId: id,
              kind: cachedHost.data.kind,
              setupNeeded: false,
              isolationAvailable: cachedHost.data.isolationAvailable,
            }
          : undefined;
    if (this.disposed) return;
    const devices =
      remember && this.state.devices[0]?.id !== id
        ? await this.storage.rememberComputer(id)
        : this.state.devices;
    this.patch({
      devices,
      selectedId: id,
      desktop: same ? this.state.desktop : undefined,
      host,
      skipped: this.skipped,
      outbox,
      pending: outbox.length,
      delivered: [],
      uploads: {},
      failed: undefined,
      failedReason: undefined,
    });
    // Before the first screens render (the provider waits for initialize): they open with the
    // last list and approvals instead of a blank state while the link comes up.
    const cached = await this.warm(id);
    this.openMetrics.markReadable(cached);
    if (!this.disposed && this.foreground) await this.session.start(device);
  }
  /** Reads the cached copies the main screens need into the phone store's memory before first paint. */
  private async warm(id: string): Promise<boolean> {
    const store = this.storage.store;
    const [rows, , todos] = await Promise.all([
      store.read(storeKeys.conversations(id), CachedConversationsSchema).catch(() => undefined),
      store.read(storeKeys.approvals(id), StoredApprovalsSchema).catch(() => undefined),
      store.read(todoKeys.copy(id), StoredTodosSchema).catch(() => undefined),
      store.read(todoKeys.edits(id), StoredEditsSchema).catch(() => undefined),
    ]);
    // Warm the newest chats' topics, group plans and histories right after (off the blocking start
    // path) so the home screen paints and the link starts immediately while threads warm up.
    const recent = (rows ?? []).slice(0, WARM_CHATS);
    void (async () => {
      const topics = await Promise.all(
        recent.map((row) =>
          store
            .read(storeKeys.topics(id, row.kind, row.id), StoredTopicsSchema)
            .then((copy) => ({ row, topicId: copy?.current ?? row.topicId }))
            .catch(() => ({ row, topicId: undefined })),
        ),
      );
      for (const { row, topicId } of topics) {
        if (this.state.selectedId !== id || this.disposed) return;
        if (row.kind === "group")
          await store
            .read(storeKeys.groupPlan(id, row.id), StoredGroupPlanSchema)
            .catch(() => undefined);
        if (!topicId) continue;
        const target = scopeTarget({ kind: row.kind, id: row.id, topicId });
        await store.history(id, JSON.stringify(target)).catch(() => []);
      }
    })();
    return !!(rows?.length || todos?.syncedAt);
  }
  networkChanged() {
    return this.serial(async () => {
      // Also while stopped (background): the session forgets direct failures of the old network.
      if (!this.disposed) await this.session.networkChanged();
    });
  }
  setForeground(active: boolean) {
    if (this.foreground === active) return Promise.resolve();
    this.foreground = active;
    this.session.setNativeClock(
      !active && this.serviceOn && (this.keepLinkInBackground || Date.now() < this.wakeUntil),
    );
    this.reportForeground();
    if (!active && this.backgroundGraceMs <= 0) {
      this.cancelPair();
      return this.serial(async () => {
        if (!this.disposed) await this.session.stop(true);
      });
    }
    if (!active) {
      this.cancelPair();
      clearTimeout(this.backgroundTimer);
      this.backgroundTimer = undefined;
      // The remote-control service keeps the process (and so the link) alive in the background.
      if (this.serviceOn) return Promise.resolve();
      this.backgroundTimer = setTimeout(() => {
        this.backgroundTimer = undefined;
        void this.serial(async () => {
          if (!this.disposed && !this.foreground) await this.session.stop(true);
        }).catch(() => {
          // Only an unconfirmed outbox drain fails here; the next start reports it the same way.
          this.patch({ error: "uncertain" });
        });
      }, this.backgroundGraceMs);
      return Promise.resolve();
    }
    const kept = this.backgroundTimer !== undefined || this.serviceOn;
    clearTimeout(this.backgroundTimer);
    this.backgroundTimer = undefined;
    this.openMetrics.startOpen("resume");
    this.openMetrics.markReadable(true);
    if (this.state.status === "online") this.openMetrics.markUsable();
    this.syncService();
    this.reportPhoneDataNow();
    // Back from Android Settings, where the person may have enabled the service directly.
    void this.syncAccessibilityService().catch(() => {
      // Retried on the next foreground or switch change.
    });
    return this.serial(async () => {
      if (this.disposed) return;
      // Still linked (or retrying) after the background: probe a link that reads online (the OS
      // may have frozen it) and cut a retry backoff short, instead of tearing everything down.
      if (kept && this.session.running()) {
        this.catchUpOnReturn();
        void this.session.resume().then(() => {
          if (this.state.status === "online") void this.flush();
        });
        return;
      }
      const device = this.state.devices.find((d) => d.id === this.state.selectedId);
      if (!device) return;
      this.session.markResume();
      await this.session.start(device);
      // Only a session suspended in the background is online here (resumed in place); a fresh
      // connection is still connecting and reports and reads on its own.
      this.catchUpOnReturn();
    });
  }
  async preparePair(qr: string, name: string) {
    this.cancelPair();
    // Before the computer is contacted: it would list this phone as paired although the phone has
    // no room left to save it.
    if (this.state.devices.length >= MAX_COMPUTERS) throw new Error("device_limit");
    if (
      !this.foreground ||
      qr.length > 8192 ||
      !name.trim() ||
      name.length > 80 ||
      /[\p{Cc}\p{Cf}]/u.test(name)
    )
      throw new Error("invalid");
    const abort = new AbortController();
    this.pairAbort = abort;
    const candidate = await this.link.pair(
      qr,
      name.trim(),
      AbortSignal.any([abort.signal, AbortSignal.timeout(60_000)]),
    );
    if (abort.signal.aborted || this.pairAbort !== abort || this.disposed)
      throw new Error("cancelled");
    ComputerSchema.parse(candidate.computer);
    this.candidate = candidate;
    return candidate.computer;
  }
  cancelPair() {
    this.pairAbort?.abort();
    this.pairAbort = undefined;
    this.candidate = undefined;
  }
  async savePair() {
    const candidate = this.candidate;
    if (!candidate || !this.foreground) throw new Error("invalid");
    await this.storage.savePair(candidate);
    this.cancelPair();
    this.patch({ devices: await this.storage.computers() });
    await this.select(candidate.computer.id);
  }
  forget(id: string) {
    this.localRevocations.get(id)?.abort();
    this.localRevocations.delete(id);
    // Like a switch change: cut in-flight phone reads at the transport now, before the queued
    // stop() runs, or a read that already passed its last check could still send its page.
    // A pending manifest report for this computer must not land after the unpair.
    this.reportGenerations.set(id, (this.reportGenerations.get(id) ?? 0) + 1);
    if (id === this.state.selectedId) {
      try {
        this.session.current().connection.revokePhoneReads?.();
      } catch {
        // No live session: nothing in flight to revoke.
      }
    }
    // reportGenerations stays: restarting the counter could let a stale report match again.
    return this.serial(async () => {
      const wasSelected = id === this.state.selectedId;
      if (wasSelected) {
        try {
          await this.session.stop();
        } catch {
          // Local revocation must survive transport cleanup failures; deleting credentials
          // does not settle or retry any business operation whose result is uncertain.
          this.patch({ error: "uncertain" });
        }
        await this.flushing;
        this.patch({
          selectedId: undefined,
          desktop: undefined,
          host: undefined,
          peer: null,
          outbox: [],
          pending: 0,
          delivered: [],
          uploads: {},
          failed: undefined,
          failedReason: undefined,
        });
      }
      await this.storage.forget(id);
      this.session.forget(id);
      const devices = await this.storage.computers();
      this.patch({ devices });
      // Devices shows the first remaining computer after removal, so its link must own the tab
      // immediately. Stay inside the same serialized switch while loading its local snapshot.
      if (wasSelected && devices[0]) await this.activateComputer(devices[0].id);
    });
  }
  async call<K extends keyof typeof Methods>(
    method: K,
    params: MethodParams[K],
    signal?: AbortSignal,
    // Restores and compaction legitimately outlast an ordinary read.
    timeoutMs = 20_000,
  ): Promise<MethodResults[K]> {
    // Event-driven reloads may still land during the background grace; the link is up then.
    if (!this.foreground && this.backgroundTimer === undefined) {
      // "Stay connected" keeps the link (and its events) in the background, so screens still try
      // to read; what they missed is read again on the return (catchUpOnReturn).
      this.readRefused = true;
      throw new Error("offline");
    }
    const { peer, signal: sessionSignal } = this.session.current();
    try {
      return (await peer.call(method, params, {
        signal: AbortSignal.any([sessionSignal, ...(signal ? [signal] : [])]),
        timeoutMs,
      })) as MethodResults[K];
    } catch (error) {
      if (error instanceof RpcError && error.code === RpcErrorCodes.timeout) this.session.verify();
      throw error;
    }
  }
  /**
   * Runs one bounded RPC sequence against a paired computer even when invoked from a headless
   * notification action (app backgrounded or swiped away). Starts the session on demand and
   * releases it cleanly afterward if the app is still in the background.
   */
  async withBackgroundSession<T>(
    computerId: string,
    signal: AbortSignal,
    work: (peer: MobilePeer, sessionSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (this.disposed) throw new Error("offline");
    const device = this.state.devices.find((d) => d.id === computerId);
    if (!device) throw new Error("offline");
    if (this.state.selectedId === computerId && this.state.status === "online") {
      const { peer, signal: sessionSignal } = this.session.current();
      return work(peer, AbortSignal.any([sessionSignal, signal]));
    }
    let startedHere = false;
    try {
      if (this.state.selectedId !== computerId) await this.switchComputer(computerId, false);
      signal.throwIfAborted();
      if (!this.session.running()) {
        startedHere = true;
        await this.session.start(device);
      } else if (this.state.status !== "online") {
        this.session.reconnectNow();
      }
      if (this.state.status !== "online") {
        await new Promise<void>((resolve, reject) => {
          const check = () => {
            if (signal.aborted) {
              cleanup();
              reject(signal.reason ?? new Error("offline"));
              return;
            }
            if (this.state.selectedId === computerId && this.state.status === "online") {
              cleanup();
              resolve();
              return;
            }
            if (
              this.state.status === "offline" &&
              (this.state.error === "room_empty" || this.state.error === "unavailable")
            ) {
              cleanup();
              reject(new Error("offline"));
            }
          };
          const cleanup = () => {
            off();
            signal.removeEventListener("abort", check);
          };
          const off = this.subscribe(check);
          signal.addEventListener("abort", check, { once: true });
          check();
        });
      }
      const { peer, signal: sessionSignal } = this.session.current();
      return await work(peer, AbortSignal.any([sessionSignal, signal]));
    } finally {
      if (
        startedHere &&
        !this.disposed &&
        !this.foreground &&
        !this.keepLinkInBackground &&
        Date.now() >= this.wakeUntil
      ) {
        await this.session.stop(true).catch(() => undefined);
      }
    }
  }
  supportsDurableAdditions() {
    return (
      this.state.status === "online" &&
      this.session.current().connection.supportsDurableAdditions?.() === true
    );
  }
  supportsGroupEvidence() {
    if (this.state.status !== "online") return false;
    return this.session.current().connection.supportsGroupEvidence?.() === true;
  }
  /** An older computer keeps routine proposals on its own screen; the phone says so instead. */
  supportsRoutineProposals() {
    if (this.state.status !== "online") return false;
    return this.session.current().connection.supportsRoutineProposals?.() === true;
  }
  async reportGroupEvidenceExport(
    computerId: string,
    source: GroupEvidenceSource,
    outcome: GroupEvidenceExport["outcome"],
  ) {
    await this.storage.enqueueEvidenceExport(computerId, {
      ...source,
      outcome,
      exportId: crypto.randomUUID(),
    });
    void this.flushEvidenceExports(computerId);
  }
  private async flushEvidenceExports(computerId: string) {
    if (this.evidenceFlushing.has(computerId)) return;
    this.evidenceFlushing.add(computerId);
    try {
      for (;;) {
        if (this.state.selectedId !== computerId || !this.supportsGroupEvidence()) return;
        const [action] = await this.storage.evidenceExports(computerId);
        if (!action || this.state.selectedId !== computerId || !this.supportsGroupEvidence())
          return;
        try {
          await this.call("remote.groupEvidence.export", action);
        } catch (error) {
          // A plan which was deleted while offline is a terminal refusal. Transient errors
          // leave the report queued for the same computer's next authenticated connection.
          if (!(error instanceof RpcError) || error.code !== RpcErrorCodes.invalidParams) return;
        }
        await this.storage.acknowledgeEvidenceExport(computerId, action.exportId);
      }
    } catch {
      // Leave unread or unacknowledged reports in the local store for the next reconnect.
    } finally {
      this.evidenceFlushing.delete(computerId);
    }
  }
  /**
   * `files`: shared or attached files already copied into the share store.
   * Once this resolves the outbox owns them; on a refusal they still belong to the caller.
   */
  /** `clientId`: a caller's own id (a task the phone queued), so it is never sent twice. */
  async send(
    target: ChatTarget,
    text: string,
    mentions?: string[],
    files?: PendingFile[],
    clientId?: string,
    addition?: PendingMessage["addition"],
  ) {
    const computerId = this.state.selectedId;
    if (!computerId) throw new Error("offline");
    const message = PendingSchema.parse({
      clientId: clientId ?? crypto.randomUUID(),
      // A handed-over task can reuse a previously submitted ID. Only fresh ordinary sends
      // belong exclusively to this queue and can be cancelled here.
      delivery: !clientId && !addition ? "queued" : undefined,
      addition: addition ?? null,
      computerId,
      target,
      text,
      mentions: mentions?.length && target.groupId && !target.threadId ? mentions : undefined,
      files: files?.length ? files : undefined,
      createdAt: new Date().toISOString(),
    });
    // Optimistically display the bubble on the same frame before the durable write finishes.
    if (!this.state.outbox.some((row) => row.clientId === message.clientId)) {
      const next = [...this.state.outbox, message];
      this.patch({ outbox: next, pending: next.length });
    }
    try {
      await this.storage.enqueue(message);
    } catch (error) {
      if (this.state.selectedId === computerId) {
        const rolledBack = this.state.outbox.filter((row) => row !== message);
        this.patch({ outbox: rolledBack, pending: rolledBack.length });
      }
      throw error;
    }
    // The durable write owns the draft now. A failed display refresh keeps the optimistic
    // bubble; the drain reads the same outbox independently and still uses the original ID.
    const beforeRefresh = this.state.outbox;
    const stored = await this.storage.outbox(computerId).catch(() => undefined);
    if (stored && this.state.selectedId === computerId && this.state.outbox === beforeRefresh)
      this.patch({ outbox: stored, pending: stored.length });
    void this.flush();
  }
  private flush() {
    if (this.flushing) {
      this.flushAgain = true;
      return this.flushing;
    }
    this.flushAgain = false;
    let again = false;
    this.flushing = this.drainOutbox()
      .then((outcome) => {
        // A drain the link cut short (path switch, drop) goes on as soon as the link is back,
        // in order; one stopped by a refusal waits for the owner's retry.
        again = outcome === "done" || outcome === "lost";
      })
      .finally(() => {
        this.flushing = undefined;
        if (again && this.flushAgain && this.foreground && this.state.status === "online")
          void this.flush();
      });
    return this.flushing;
  }
  private async drainOutbox(): Promise<"done" | "lost" | "stopped" | undefined> {
    const id = this.state.selectedId;
    if (!id || !this.foreground || this.state.status !== "online") return;
    let current: string | undefined;
    let submitted = false;
    let session: AbortSignal | undefined;
    if (this.state.failed || this.state.failedReason)
      this.patch({ failed: undefined, failedReason: undefined });
    try {
      const { connection, signal } = this.session.current();
      session = signal;
      for (const queued of await this.storage.outbox(id)) {
        signal.throwIfAborted();
        if (this.state.selectedId !== id) return;
        current = queued.clientId;
        submitted = false;
        const message = await this.storage.claimSend(id, current);
        if (!message) {
          current = undefined;
          continue;
        }
        if (queued.delivery === "queued")
          this.patch({
            outbox: this.state.outbox.map((row) =>
              row.clientId === message.clientId ? message : row,
            ),
          });
        signal.throwIfAborted();
        // Files go up first, in this session; a retry uploads again (same content).
        const attachmentIds: string[] = [];
        const total = (message.files ?? []).reduce((sum, file) => sum + file.bytes, 0);
        let done = 0;
        for (const file of message.files ?? []) {
          if (!this.storage.share) throw new Error("share_unavailable");
          attachmentIds.push(
            await uploadShared(
              connection,
              this.storage.share,
              file,
              AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
              (bytes) => this.progress(message.clientId, (done + bytes) / total),
            ),
          );
          done += file.bytes;
        }
        submitted = true;
        const receipt = this.lenient(Methods["chat.send"].result).parse(
          await this.sendWithRetry(message, connection, signal, attachmentIds),
        );
        if (
          receipt.conversationId !== message.target.topicId ||
          receipt.groupId !== message.target.groupId ||
          receipt.threadId !== message.target.threadId
        )
          throw new Error("receipt_scope_changed");
        // Use the committed queue, without a fallible re-read after acceptance.
        const remaining = await this.storage.acknowledge(id, message.clientId);
        current = undefined;
        if (this.state.selectedId === id) {
          const { [message.clientId]: _sent, ...uploads } = this.state.uploads;
          this.patch({
            outbox: remaining,
            pending: remaining.length,
            uploads,
            delivered: [
              ...this.state.delivered.slice(-19),
              {
                ...message,
                userMessageId: receipt.userMessageId,
                // The replies this send started: drawn after its bubble until history has both.
                runIds: [receipt.runId, ...(receipt.runs?.map((run) => run.runId) ?? [])],
              },
            ],
          });
        }
      }
      return "done";
    } catch (error) {
      // Unknown acceptance keeps the same durable clientId. The next drain or the owner's retry
      // sends it again; the gateway's receipt makes a repeat return the original.
      const lost = !!session?.aborted || this.state.status !== "online" || linkLost(error);
      if (this.state.selectedId === id) {
        const uploads = { ...this.state.uploads };
        if (current) delete uploads[current];
        // A send the link cut short stays queued for ordered delivery once reconnected; an explicit
        // refusal or timeout stops with a plain-language reason and a one-tap retry.
        this.patch(
          lost
            ? { uploads }
            : {
                error: "uncertain",
                failed: current,
                failedReason: current ? sendFailureReason(error, submitted) : undefined,
                uploads,
              },
        );
      }
      return lost ? "lost" : "stopped";
    }
  }
  /**
   * Each attempt on the link as it is now (a path switch replaces the connection). Messages with
   * files are not repeated here: their uploads belong to the attempt, the next drain sends again.
   */
  private async sendWithRetry(
    message: PendingMessage,
    first: LinkConnection,
    signal: AbortSignal,
    attachmentIds: string[],
  ) {
    for (let attempt = 0; ; attempt++) {
      const connection = attempt ? this.session.current().connection : first;
      try {
        return await connection.send(
          message,
          AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
          attachmentIds,
        );
      } catch (error) {
        const delay = SEND_RETRY_MS[attempt];
        if (signal.aborted || delay === undefined || message.files?.length || !unsettled(error))
          throw error;
        await pauseFor(signal, delay);
      }
    }
  }
  private progress(clientId: string, share: number) {
    if (this.state.uploads[clientId] === share) return;
    this.patch({ uploads: { ...this.state.uploads, [clientId]: share } });
  }
  /** The owner retries the outbox message the last drain stopped at. */
  retry() {
    if (this.state.failed || this.state.failedReason)
      this.patch({ failed: undefined, failedReason: undefined, error: undefined });
    return this.flush();
  }
  /** A stale cancel tap must never turn into permission to remove a failed delivery. */
  discard(
    clientId: string,
    computerId = this.state.selectedId,
    mode: "remove" | "cancel" = "remove",
  ) {
    return this.serial(async () => {
      if (!computerId || this.state.selectedId !== computerId) throw new Error("busy");
      if (mode === "cancel") await this.storage.cancelQueued(computerId, clientId);
      else {
        if (
          this.state.failed !== clientId ||
          this.flushing ||
          needsDeliveryCheck(this.state.failedReason)
        )
          throw new Error("busy");
        await this.storage.acknowledge(computerId, clientId);
      }
      const remaining = this.state.outbox.filter((row) => row.clientId !== clientId);
      this.patch({
        ...(this.state.failed === clientId ? { failed: undefined, failedReason: undefined } : {}),
        outbox: remaining,
        pending: remaining.length,
      });
    });
  }
  // Keep timers only for visible receipts. A replay with the same clientId has its own lifetime.
  private syncDeliveryTimers(delivered: MobileSnapshot["delivered"]) {
    const current = new Set(delivered);
    for (const [receipt, timer] of this.deliveryTimers) {
      if (current.has(receipt)) continue;
      clearTimeout(timer);
      this.deliveryTimers.delete(receipt);
    }
    for (const receipt of delivered) {
      if (this.deliveryTimers.has(receipt)) continue;
      const timer = setTimeout(() => {
        this.patch({ delivered: this.state.delivered.filter((item) => item !== receipt) });
      }, DELIVERED_MS);
      this.deliveryTimers.set(receipt, timer);
    }
  }
  /** Hands the computer this phone's Expo push token, or null to make it stop pushing here. */
  async registerPush(token: string | null, language: "zh" | "en", computerId: string) {
    if (computerId !== this.state.selectedId || !this.foreground) throw new Error("offline");
    if (token !== null && !/^(Expo|Exponent)PushToken\[[A-Za-z0-9_-]{1,200}\]$/.test(token))
      throw new Error("invalid");
    const { connection, signal } = this.session.current();
    const prefs = await readPhoneDataPrefs(this.storage.data, computerId);
    const registered = (await this.linkService?.wakeReady?.()) ?? false;
    this.pushRegistration = { token, language, computerId };
    await connection.setPushToken(
      token,
      language,
      AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      registered &&
        !!this.linkService &&
        token !== null &&
        (prefs.media || prefs.smsCode || prefs.calls || prefs.notifications || prefs.ui),
    );
    this.pushWakeDirty.delete(computerId);
  }
  /** The resident host finished (or failed) the Bot browser download the person agreed to. */
  setHostBrowser(computerId: string, browser: import("@pibot/protocol").ResidentBrowserStatus) {
    if (this.state.selectedId !== computerId) return;
    this.session.setBrowser(browser);
  }
  /** Marks resident host initial model setup finished without waiting for a reconnect. */
  markHostSetupComplete(computerId: string) {
    if (this.state.selectedId !== computerId) return;
    this.session.clearSetupNeeded();
    if (this.state.host?.computerId === computerId && this.state.host.setupNeeded)
      this.patch({ host: { ...this.state.host, setupNeeded: false } });
  }
  refresh() {
    this.patch({ refreshVersion: this.state.refreshVersion + 1 });
  }
  diagnosticsSummary() {
    return readDiagnosticsSummary(this.storage.data, this.openMetrics.summary());
  }
  dispose() {
    this.stopping ??= this.stop();
    return this.stopping;
  }
  private async stop() {
    this.disposed = true;
    this.syncDeliveryTimers([]);
    await this.phone.phoneControl?.stop("done").catch(() => undefined);
    this.phone.smsShortcut?.dispose();
    this.phone.iosShortcuts?.dispose();
    this.offServiceTick?.();
    this.offServiceTick = undefined;
    this.offServiceConnected?.();
    this.offServiceConnected = undefined;
    this.offPhonePaused?.();
    this.offPhonePaused = undefined;
    clearTimeout(this.stoppedTimer);
    clearTimeout(this.backgroundTimer);
    this.cancelPair();
    await this.session.stop();
    this.serviceOn = false;
    await this.serviceWork;
    await this.linkService?.stop().catch(() => {
      /* The module's own teardown stops it with the React context. */
    });
    await this.tail;
    await this.flushing;
    await this.storage.settled();
    await this.storage.data.close();
    this.listeners.clear();
  }
}
