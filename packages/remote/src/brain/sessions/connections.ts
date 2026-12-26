import {
  type DirectFailure,
  type LinkPath,
  LinkSummaryLog,
  type PathEvent,
  type PathLatency,
  pathLatencyDisplayChanged,
} from "@pibot/link";
import { approvalsElsewhere, carriesApprovals, RpcError, RpcErrorCodes } from "@pibot/protocol";
import type { DiagnosticRemoteLink, EndpointRegistrySource } from "@pibot/protocol-base";
import {
  type DeviceLatency,
  type DeviceView,
  isLegacyPhoneMethod,
  type PhoneControlStopReason,
  type PhoneDataState,
  phoneCapabilityForMethod,
  RemoteSessionUpdateSchema,
  type RemoteWakeReason,
  relayReasonFromFailure,
} from "@pibot/remote-contract";
import { transaction } from "@pibot/storage";
import { PhoneBrowser } from "../browser/phone-browser.ts";
import { pushScope, roomScope } from "../link/identity.ts";
import type { EndpointIdentity, LinkSession, RemoteLinkPort } from "../link/port.ts";
import type { RemoteOfflineService } from "../offline/service.ts";
import { isPhoneEvent } from "../rpc/allowlist.ts";
import { PhoneEventBuffer } from "../rpc/event-buffer.ts";
import { phoneGateway } from "../rpc/gateway.ts";
import type { RemoteKernelEvent, RemoteKernelPort } from "../rpc/port.ts";
import { settingsWriteFacts } from "../rpc/settings-allowlist.ts";
import { phoneSettingsGuard } from "../rpc/settings-gate.ts";
import type { RemoteResources } from "../runtime/context.ts";
import {
  attemptReason,
  FIXED_CODE,
  plannedEnd,
  summaryKey,
  transportReason,
  type WakeCause,
  withWake,
} from "./link-reasons.ts";
import { RunnerConnections } from "./runners.ts";

/**
 * Reconnect backoff ceiling for the waiting room. A desktop that is not in the room cannot be
 * reached when the phone opens; 60 s kept it out for up to a minute after a relay hiccup. A real
 * outage still ends sooner through the host's wake and network-change recovery.
 */
const MAX_BACKOFF_MS = 30_000;
/** A gap this long between watchdog ticks means the computer slept (timers do not run asleep). */
const SLEEP_GAP_MS = 30_000;

interface Entry {
  controller: AbortController;
  settled: Promise<void>;
  online: boolean;
  foreground: boolean;
  failed: boolean;
  path: "direct" | "relay";
  /** Candidate statistics belong to this connection attempt, never the paired device record. */
  pathKind?: "lan" | "punched" | "relay";
  pathIpv6?: true;
  /** Strictly local RTT summary for the active session; cleared on disconnect/reconnect. */
  latency?: PathLatency;
  directFailure?: DirectFailure;
  session?: LinkSession;
  gateway?: ReturnType<typeof phoneGateway>;
  drainingGateway?: ReturnType<typeof phoneGateway>;
  browser?: PhoneBrowser;
  /** What the phone reported in this session; display and phone choice only. */
  phoneData?: PhoneDataState;
  /** Last observed platform for this paired phone, kept across reconnects for driver listing. */
  lastPlatform?: "android" | "ios";
  /** Phone-side accessibility control availability from the phone's capability manifest. */
  phoneUi?: {
    availability: "available" | "local_switch_off" | "unsupported";
    reason?: string;
  };
  wakeReady?: boolean;
  pushUpdate?: Promise<void>;
  connectingSince?: number;
  connectAttempt?: AbortController;
  connectPhase?: "socket_open" | "waiting_presence" | "handshake" | "closed";
  /** Last step reached other than `closed`, so a failed attempt says how far it got. */
  attemptPhase?: "socket_open" | "waiting_presence" | "handshake";
  /** Failed attempts since the last session was up. */
  attempts: number;
  /** When an unplanned drop happened; the next connect logs the time to usable again. */
  droppedAt?: number;
  /** The watchdog cut the current attempt (logged once, named as the cause). */
  watchdogFired?: boolean;
  /** Liveness probe for an open waiting-presence relay socket before connect() resolves. */
  relayProbe?: (timeoutMs?: number) => Promise<boolean>;
  probingRelay?: Promise<void>;
  /** Breaks reconnect backoff sleep on wake or network change. */
  retryWake?: AbortController;
  /** Resets reconnect backoff after a wake/network-change abort or probe timeout. */
  wakeReset?: boolean;
  /** Set by close(): this side is draining, not the phone or the network. */
  draining?: boolean;

  retireEndpoint?: () => void;
}
function delay(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    if (signal.aborted) done();
  });
}
function readPushSettings(saved: string) {
  try {
    const { token, language, wake } = JSON.parse(saved);
    const result = RemoteSessionUpdateSchema.safeParse({
      foreground: false,
      pushToken: token,
      language,
      wake,
    });
    return result.success ? result.data : undefined;
  } catch {
    // An unreadable old record can be replaced by a fresh registration.
    return undefined;
  }
}
function cleanLatency(value: PathLatency | undefined): DeviceLatency | undefined {
  if (!value) return undefined;
  const out: DeviceLatency = {
    ...(value.active ? { active: value.active } : {}),
    ...(value.relay ? { relay: value.relay } : {}),
    ...(value.direct ? { direct: value.direct } : {}),
    ...(value.relayServer ? { relayServer: value.relayServer } : {}),
  };
  return out.active || out.relay || out.direct || out.relayServer ? out : undefined;
}
function latencyLogFields(value: DeviceLatency | undefined): Record<string, number> {
  if (!value) return {};
  return {
    ...(value.relay ? { relayRttMs: value.relay.ms, relayRttSamples: value.relay.samples } : {}),
    ...(value.direct
      ? { directRttMs: value.direct.ms, directRttSamples: value.direct.samples }
      : {}),
    ...(value.relayServer
      ? {
          relayServerRttMs: value.relayServer.ms,
          relayServerRttSamples: value.relayServer.samples,
        }
      : {}),
  };
}
const AT_COMPUTER_SECONDS = 60;
export class RemoteConnections {
  readonly runners: RunnerConnections;
  private entries = new Map<string, Entry>();
  private buffers = new Map<string, PhoneEventBuffer>();
  private phoneControlStopListeners = new Set<
    (deviceId: string, reason: PhoneControlStopReason) => void
  >();
  private phoneControlPauseListeners = new Set<(deviceId: string, paused: boolean) => void>();
  private watchdog?: ReturnType<typeof setInterval>;
  /** Last-24-hour counts for exported diagnostics; phones and runners share it. */
  readonly summary = new LinkSummaryLog();
  /** The last host wake or network change, to name it as the cause of drops right after. */
  private lastWake?: WakeCause;
  private lastTick = Date.now();
  constructor(
    private readonly r: RemoteResources,
    private readonly changed: () => void,
    private readonly offline?: RemoteOfflineService,
    private readonly interactive: () => "available" | "quit" = () => "available",
  ) {
    this.runners = new RunnerConnections(r, changed, this.summary);
  }
  /** Someone used this computer within the last minute; a host without that signal says no. */
  private async atComputer(signal: AbortSignal) {
    const activity = await this.r.ctx.host.memoryDreamActivity?.(signal).catch(() => null);
    return !!activity && activity.idleSeconds < AT_COMPUTER_SECONDS;
  }
  /** Phone session lifecycle, like the runner-link log: fixed codes and durations only. */
  private log(level: "info" | "warn", event: string, fields: Record<string, string | number> = {}) {
    const safe: Record<string, string | number> = {};
    for (const [key, value] of Object.entries(fields))
      if (
        typeof value === "number"
          ? Number.isFinite(value)
          : typeof value === "string" && FIXED_CODE.test(value)
      )
        safe[key] = value;
    this.r.ctx.logger[level](JSON.stringify({ module: "phone-link", event, ...safe }));
  }
  // Every PathEvent field is a fixed code or a number; log() still drops anything else.
  private pathEvent = ({ event, ...fields }: PathEvent) =>
    this.log(
      event === "path_lost" ||
        event === "direct_traffic" ||
        (event === "direct_probe" && "result" in fields && fields.result !== "passed")
        ? "warn"
        : "info",
      event,
      fields as Record<string, string | number>,
    );
  /**
   * An event for one phone only (its offline grants changed). Buffered while it is away, so
   * a phone that reconnects within the replay window still learns; beyond it the manifest
   * comparison on connect does the same.
   */
  emitTo(id: string, method: string, payload: unknown) {
    if (!isPhoneEvent(method)) return;
    const entry = this.entries.get(id);
    if (entry?.gateway) entry.gateway.emit(method, payload, entry.online && entry.foreground);
    else this.buffers.get(id)?.append(method, payload);
  }
  online(id: string) {
    return this.entries.get(id)?.online ?? this.runners.online(id);
  }
  path(id: string): DeviceView["path"] {
    const entry = this.entries.get(id);
    if (entry) return entry.path === "direct" ? (entry.pathKind ?? "direct") : "relay";
    return this.runners.path(id) === "relay" ? "relay" : "direct";
  }
  pathIpv6(id: string) {
    const entry = this.entries.get(id);
    return entry?.path === "direct" && entry.pathIpv6 === true;
  }
  directFailure(id: string) {
    const entry = this.entries.get(id);
    if (entry) return entry.online && entry.path === "relay" ? entry.directFailure : undefined;
    return this.runners.directFailure(id);
  }
  relayReason(id: string) {
    return relayReasonFromFailure(this.directFailure(id), this.r.settings.get().direct.mode);
  }
  latency(id: string): DeviceLatency | undefined {
    const entry = this.entries.get(id);
    if (entry) return entry.online ? cleanLatency(entry.latency) : undefined;
    return this.runners.latency(id);
  }
  /** Strictly redacted link latency snapshot for local diagnostic exports (no device IDs/names/IPs). */
  diagnosticLinks(): DiagnosticRemoteLink[] {
    const phones: DiagnosticRemoteLink[] = [];
    for (const entry of this.entries.values()) {
      const latency = entry.online ? cleanLatency(entry.latency) : undefined;
      phones.push({
        kind: "phone",
        online: entry.online,
        path: entry.path === "direct" ? (entry.pathKind ?? "direct") : "relay",
        ...(latency ? { latency } : {}),
      });
    }
    return [...phones, ...this.runners.diagnosticLinks()].slice(0, 64);
  }
  foreground(id: string) {
    const e = this.entries.get(id);
    return !!e?.online && e.foreground;
  }
  phoneData(id: string) {
    const e = this.entries.get(id);
    return e?.online ? e.phoneData : undefined;
  }
  phonePlatform(id: string) {
    const e = this.entries.get(id);
    return (e?.online ? e.phoneData?.platform : undefined) ?? e?.lastPlatform;
  }
  phoneUi(id: string) {
    const e = this.entries.get(id);
    return e?.online ? e.phoneUi : undefined;
  }
  onPhoneControlStopped(listener: (deviceId: string, reason: PhoneControlStopReason) => void) {
    this.phoneControlStopListeners.add(listener);
    return () => {
      this.phoneControlStopListeners.delete(listener);
    };
  }
  /** The person is using a phone a Bot was operating (true), or let the Bot go on (false). */
  onPhoneControlPaused(listener: (deviceId: string, paused: boolean) => void) {
    this.phoneControlPauseListeners.add(listener);
    return () => {
      this.phoneControlPauseListeners.delete(listener);
    };
  }
  /** Phones a Bot can reach now (online, with a session), in pairing order. */
  phones() {
    return [...this.entries].flatMap(([deviceId, e]) =>
      e.online && e.gateway
        ? [
            {
              deviceId,
              state: e.phoneData ?? null,
              gateway: e.gateway,
              wakeReady: e.wakeReady === true,
            },
          ]
        : [],
    );
  }
  onlineCount() {
    return [...this.entries.values()].filter((e) => e.online).length + this.runners.count();
  }
  busy() {
    return (
      this.runners.busy() ||
      [...this.entries.values()].some((e) => e.online || (e.failed && e.session))
    );
  }
  state() {
    const values = [...this.entries.values()];
    return values.some((e) => e.failed)
      ? ("connection_failed" as const)
      : values.some((e) => !e.session)
        ? ("connecting" as const)
        : ("ready" as const);
  }
  start(
    link: RemoteLinkPort,
    kernel: RemoteKernelPort,
    identity: EndpointIdentity,
    relayUrl: string,
    signal: AbortSignal,
  ) {
    clearInterval(this.watchdog);
    this.lastTick = Date.now();
    this.watchdog = setInterval(() => {
      const now = Date.now();
      // Seen in the owner's logs: drops logged a few seconds before the host's wake event.
      if (now - this.lastTick > SLEEP_GAP_MS) this.lastWake = { reason: "wake", at: now };
      this.lastTick = now;
      for (const entry of this.entries.values()) {
        if (
          !entry.online &&
          !entry.watchdogFired &&
          entry.connectingSince &&
          (entry.connectPhase === undefined || entry.connectPhase === "closed") &&
          now - entry.connectingSince > 120_000
        ) {
          // Once per attempt: the abort can take a while to drain a socket the network dropped.
          entry.watchdogFired = true;
          this.log("warn", "watchdog_timeout", {
            phase: entry.attemptPhase ?? "relay_open",
            waitedMs: now - entry.connectingSince,
          });
          entry.connectAttempt?.abort(new Error("remote_connect_watchdog_timeout"));
        }
      }
    }, 10_000);
    this.watchdog.unref?.();
    this.runners.start(link, identity, relayUrl, signal);
    for (const record of this.r.devices.page({ limit: 100 }).items) {
      if (record.kind === "runner") continue;
      if (this.entries.has(record.id)) continue;
      const entry: Entry = {
        controller: new AbortController(),
        settled: Promise.resolve(),
        online: false,
        foreground: true,
        failed: false,
        path: "relay",
        attempts: 0,
      };
      this.entries.set(record.id, entry);
      this.buffers.set(record.id, this.buffers.get(record.id) ?? new PhoneEventBuffer());
      entry.settled = this.connect(
        record.id,
        entry,
        link,
        kernel,
        identity,
        relayUrl,
        AbortSignal.any([signal, entry.controller.signal]),
      );
      void entry.settled.catch(() => this.r.ctx.logger.warn("Remote session cleanup unavailable"));
    }
  }
  private async connect(
    id: string,
    entry: Entry,
    link: RemoteLinkPort,
    kernel: RemoteKernelPort,
    identity: EndpointIdentity,
    relayUrl: string,
    signal: AbortSignal,
  ) {
    let backoff = 1000;
    while (!signal.aborted) {
      // An idle room that rolled over at UTC midnight rejoins the new day's room at once.
      let immediate = false;
      try {
        const record = this.r.devices.active(id);
        const roomSecret = await this.r.secrets.get(roomScope(id), "room");
        signal.throwIfAborted();
        if (!roomSecret || !record.publicKey || !record.room)
          throw new Error("remote_room_unavailable");
        entry.connectingSince = Date.now();
        const connectAttempt = new AbortController();
        entry.connectAttempt = connectAttempt;
        const connectSignal = AbortSignal.any([signal, connectAttempt.signal]);
        entry.connectPhase = undefined;
        entry.attemptPhase = undefined;
        entry.watchdogFired = false;
        entry.pathKind = undefined;
        entry.pathIpv6 = undefined;
        entry.latency = undefined;
        const session: LinkSession = await link.connect({
          identity,
          publicKey: record.publicKey,
          room: record.room,
          roomSecret,
          relayUrl,
          ...(this.r.stunUrl() ? { stunUrl: this.r.stunUrl() } : {}),
          signal: connectSignal,
          onPhase: (phase) => {
            entry.connectPhase = phase;
            // `closed` is the room socket going away; the attempt's own result says why.
            if (phase === "closed") return;
            entry.attemptPhase = phase;
            if (phase !== "socket_open") this.log("info", "phase", { phase });
          },
          onRelayProbe: (probe) => {
            if (entry.connectAttempt === connectAttempt) entry.relayProbe = probe;
          },
          onEvent: (event) => {
            if (connectSignal.aborted || entry.connectAttempt !== connectAttempt) return;
            this.pathEvent(event);
            if (event.event === "path_selected") {
              entry.pathKind = event.kind === "unknown" ? undefined : event.kind;
              entry.pathIpv6 = event.ipv6 === 1 ? true : undefined;
            } else if (event.event === "path_switch") {
              entry.path = event.to === "relay" ? "relay" : "direct";
              entry.pathKind =
                event.to === "lan" ? "lan" : event.kind === "unknown" ? undefined : event.kind;
              this.summary.pathSwitch("phone", event.reason);
              this.r.changed();
            } else if (event.event === "resumed") {
              this.summary.resumed("phone", event.reason, event.ms);
              this.r.devices.seen(id);
              this.r.changed();
            }
          },
        });
        entry.relayProbe = undefined;
        const connectMs = Date.now() - (entry.connectingSince ?? Date.now());
        entry.connectingSince = undefined;
        entry.session = session;
        this.r.devices.active(id);
        signal.throwIfAborted();
        const parentSignal = signal;
        const bind = async (path: LinkPath) => {
          entry.retireEndpoint?.();
          // publish must buffer during drain instead of emitting through a disposed Peer.
          entry.drainingGateway = entry.gateway ?? entry.drainingGateway;
          entry.gateway = undefined;
          await entry.drainingGateway?.close();
          entry.drainingGateway = undefined;
          const signal = AbortSignal.any([parentSignal, path.closed]);
          signal.throwIfAborted();
          const registry = this.r.ctx.ports.get<EndpointRegistrySource>("endpoints.registry");
          let revision = 0;
          let retired = false;
          let admission = new AbortController();
          entry.wakeReady = false;
          let accepted = 0;
          let modern = !!registry;
          let enabled: readonly string[] = [];
          let unsubscribe: (() => void) | undefined;
          const sendEnabled = (ids: readonly string[]) => {
            if (signal.aborted || retired) return;
            // Scope-only changes also revoke in-flight reads, even when IDs are unchanged.
            admission.abort(new RpcError(RpcErrorCodes.unsupported, "capability_off"));
            admission = new AbortController();
            enabled = [...ids];
            accepted = 0;
            entry.wakeReady = false;
            revision++;
            path.port.post({
              jsonrpc: "2.0",
              method: "endpoint.enabled",
              params: { capabilities: enabled, revision },
            });
          };
          signal.addEventListener(
            "abort",
            () => {
              unsubscribe?.();
              unsubscribe = undefined;
            },
            { once: true },
          );
          entry.retireEndpoint = () => {
            retired = true;
            admission.abort(new RpcError(RpcErrorCodes.unsupported, "phone_offline"));
            accepted = 0;
            unsubscribe?.();
            unsubscribe = undefined;
          };
          entry.path = path.path;
          entry.browser = new PhoneBrowser({
            deviceId: id,
            ports: this.r.ctx.ports,
            audit: (method, outcome) => this.r.audit(id, method, outcome),
            warn: (message) => this.r.ctx.logger.warn(message),
          });
          // One stream per paired phone across its reconnects and path changes (the phone resumes
          // from its cursor); only a brain restart, remote off or unpair starts a new one.
          const buffer = this.buffers.get(id) ?? new PhoneEventBuffer();
          this.buffers.set(id, buffer);
          entry.gateway = phoneGateway({
            deviceId: id,
            port: path.port,
            kernel,
            buffer,
            receipts: this.r.receipts,
            signal,
            active: () => {
              signal.throwIfAborted();
              this.r.devices.active(id);
            },
            authorize: (method, input) => {
              if (method !== "approvals.resolve") return;
              const approval = this.r.ctx.local.approvals.repo.get((input as { id: string }).id);
              if (approval?.computer || approval?.login || approval?.draft)
                throw new RpcError(RpcErrorCodes.unsupported, "remote_approval_requires_desktop");
            },
            resident: this.r.hostKind === "resident",
            ...(this.r.residentBrowser ? { residentBrowser: this.r.residentBrowser } : {}),
            self: async (residentHost, residentBrowser) => ({
              ...(residentHost
                ? {
                    hostKind: this.r.hostKind,
                    setupNeeded: !(await this.r.ctx.agent.listModels({ availableOnly: true }))
                      .length,
                    ...(this.r.hostKind === "resident"
                      ? {
                          isolationAvailable: (
                            await this.r.ctx.local.target.isolationStatus(signal)
                          ).available,
                          ...(residentBrowser && this.r.residentBrowser
                            ? { browser: this.r.residentBrowser.status() }
                            : {}),
                        }
                      : {}),
                  }
                : {}),
              ...(registry ? { endpointCapabilities: 1 as const } : {}),
              desktopId: this.r.settings.desktopId(),
              desktopName: this.r.ctx.redactor.redact(this.r.settings.get().desktopName),
              deviceId: id,
              deviceName: this.r.devices.active(id).name,
              // The phone uses the address this computer chose, so both ask the same service.
              direct: (() => {
                const direct = this.r.settings.get().direct;
                const stunUrl = this.r.stunUrl();
                return stunUrl ? { ...direct, stunUrl } : direct;
              })(),
              lanAddresses: link.lanAddresses?.(roomSecret) ?? [],
              ...(session.keepalive ? { linkKeepalive: 1 as const } : {}),
              relayReason: 1 as const,
              routineProposals: 1 as const,
              eventStream: { id: buffer.id, seq: buffer.seq },
              interactive: this.interactive(),
            }),
            update: (params) => this.update(id, entry, params, signal),
            ...(this.offline
              ? {
                  offline: (
                    method: Parameters<RemoteOfflineService["handle"]>[1],
                    input: unknown,
                    requestSignal: AbortSignal,
                    flags: {
                      extendedThinking: boolean;
                      phoneFallback: boolean;
                      judgmentFallback?: boolean;
                    },
                  ) =>
                    (this.offline as RemoteOfflineService).handle(
                      id,
                      method,
                      input,
                      requestSignal,
                      flags,
                      // The fallback data reads routines through the brain's own methods.
                      (name, params, callSignal) =>
                        kernel.dispatch(name, params, { deviceId: id, signal: callSignal }),
                    ),
                }
              : {}),
            browser: entry.browser,
            phoneCapabilitySignal: () => admission.signal,
            phoneCapabilityAllowed: (method) =>
              !retired &&
              (method.startsWith("phoneControl.")
                ? true
                : modern
                  ? accepted === revision && enabled.includes(phoneCapabilityForMethod(method))
                  : isLegacyPhoneMethod(method)),
            atComputer: (signal) => this.atComputer(signal),
            phoneControlPaused: (paused) => {
              for (const listener of [...this.phoneControlPauseListeners])
                try {
                  listener(id, paused);
                } catch {
                  this.log("warn", "phone_control_pause_listener_failed");
                }
            },
            phoneControlStopped: (reason) => {
              // Every listener hears the stop even when another one fails.
              for (const listener of [...this.phoneControlStopListeners])
                try {
                  listener(id, reason);
                } catch {
                  this.log("warn", "phone_control_stop_listener_failed");
                }
            },
            phoneData: (state) => {
              signal.throwIfAborted();
              if (!state.manifest && state.acceptedRevision === undefined && revision === 0)
                modern = false;
              if (state.manifest) {
                modern = true;
                accepted = 0;
                if (
                  !registry ||
                  state.manifest.endpointKind !== "phone" ||
                  state.manifest.platform !== state.platform
                )
                  throw new RpcError(RpcErrorCodes.invalidParams, "phone_manifest_invalid");
                const ui = state.manifest.capabilities.find((cap) => cap.id === "phone.ui");
                entry.phoneUi = ui
                  ? {
                      availability: ui.availability,
                      ...(ui.reason ? { reason: ui.reason } : {}),
                    }
                  : undefined;
                registry.receive(id, state.manifest);
                unsubscribe?.();
                unsubscribe = registry.subscribe(id, sendEnabled);
                sendEnabled(registry.enabled(id));
              }
              if (state.acceptedRevision === revision && modern) {
                accepted = revision;
                entry.wakeReady = true;
              }
              if (!modern && state.acceptedRevision === undefined) entry.wakeReady = true;
              if (state.acceptedRevision === undefined) {
                entry.lastPlatform = state.platform;
                entry.phoneData = {
                  platform: state.platform,
                  media: state.media,
                  smsCode: state.smsCode,
                };
              }
              this.r.changed();
              return {
                ok: true as const,
                ...(modern ? { enabled: { capabilities: [...enabled], revision } } : {}),
              };
            },
            guard: phoneSettingsGuard({
              kernel,
              deviceId: id,
              signal,
              audit: (method, outcome, facts) => this.r.audit(id, method, outcome, "phone", facts),
            }),
            audit: (method, outcome, params) =>
              this.r.audit(id, method, outcome, "phone", settingsWriteFacts(method, params)),
          });
          this.r.changed();
        };
        await bind(
          session.currentPath?.() ?? {
            port: session.port,
            path: "relay",
            closed: session.signal ?? signal,
          },
        );
        const offPath = session.onPath?.(bind);
        const offFailure = session.onDirectFailure?.((reason) => {
          if (signal.aborted) return;
          entry.directFailure = reason;
          this.r.changed();
        });
        const offLatency = session.onLatency?.((next) => {
          if (signal.aborted) return;
          const prev = entry.latency;
          entry.latency = next;
          if (entry.online && pathLatencyDisplayChanged(prev, next))
            this.r.ctx.peer.emit("remote.latency", {
              deviceId: id,
              latency: cleanLatency(next) ?? null,
            });
        });
        const off = session.onPresence((online) => {
          if (signal.aborted) return;
          // Revoking a connected phone closes its room, and the room reports "offline" from inside
          // an abort listener. Throwing there escapes as an uncaught error and takes the brain
          // down, so a revoked (or removed) device is simply treated as offline here.
          let active = true;
          try {
            this.r.devices.active(id);
          } catch {
            active = false;
          }
          online &&= active;
          entry.online = online;
          // A phone that left cannot see the page; the Bot gets its browser back.
          if (!online)
            void entry.browser
              ?.release("offline")
              .catch(() => this.r.ctx.logger.warn("Remote browser hand-back unavailable"));
          if (online) this.r.devices.seen(id);
          this.r.changed();
          this.changed();
        });
        entry.failed = false;
        backoff = 1000;
        this.changed();
        const openedAt = Date.now();
        const reconnectMs = entry.droppedAt === undefined ? undefined : openedAt - entry.droppedAt;
        this.summary.connected(reconnectMs);
        this.log("info", "connected", {
          path: entry.path,
          connectMs,
          attempts: entry.attempts,
          ...(reconnectMs === undefined ? {} : { reconnectMs }),
        });
        entry.attempts = 0;
        entry.droppedAt = undefined;
        try {
          await delay(
            2_147_483_647,
            session.signal ? AbortSignal.any([signal, session.signal]) : signal,
          );
        } finally {
          off();
          offPath?.();
          offFailure?.();
          offLatency?.();
          const closedLatency = cleanLatency(entry.latency);
          const transport = session.endReason?.();
          const now = Date.now();
          const cause = entry.draining
            ? { reason: "desktop_drain" }
            : signal.aborted
              ? { reason: "desktop_stop" }
              : withWake(transportReason(transport), this.lastWake, now);
          const planned = plannedEnd(cause.reason);
          if (!planned) entry.droppedAt = now;
          // The reopened phone app is already waiting for the answer to its handshake.
          if (transport === "peer_restarted") immediate = true;
          this.summary.record("phone", "ended", summaryKey(cause));
          this.log(planned ? "info" : "warn", "closed", {
            reason: cause.reason,
            ...(cause.detail ? { detail: cause.detail } : {}),
            ...(transport && transport !== cause.reason ? { transport } : {}),
            phase: "session",
            path: entry.path === "relay" ? "relay" : entry.pathKind === "lan" ? "lan" : "direct",
            onlineMs: now - openedAt,
            ...latencyLogFields(closedLatency),
          });
        }
      } catch (error) {
        const now = Date.now();
        const waitedMs = now - (entry.connectingSince ?? now);
        const cause = withWake(
          attemptReason(error, entry.watchdogFired === true),
          this.lastWake,
          now,
        );
        // Maintainers 2026-11-12 "手机连接还是有点慢": the relay retires an idle socket while the desktop
        // only waits for the phone (seen after ~17 min). That is not a failure; doubling the
        // backoff to 60 s kept the desktop out of the room when the app was opened (24 s measured).
        // Rejoin at once so an opened phone finds the desktop waiting.
        // A relay that drops sockets right away still backs off (no 1 s loop).
        // attemptPhase, not connectPhase: the room's own `closed` phase arrives before this catch
        // and hid the waiting phase, so this reset never applied.
        const idleWait = entry.attemptPhase === "waiting_presence" && waitedMs >= 30_000;
        if (idleWait) backoff = 1000;
        if (!signal.aborted && cause.reason === "room_rotation") {
          // The waiting room for the old UTC day closed on schedule with nobody in it.
          immediate = true;
          this.log("info", "room_rotation", { phase: "waiting_presence", waitedMs });
        } else if (!signal.aborted) {
          const expected = idleWait || entry.wakeReset === true;
          if (!expected) entry.failed = true;
          entry.attempts++;
          this.summary.record("phone", "failed", summaryKey(cause));
          this.log(expected ? "info" : "warn", "connect_failed", {
            reason: cause.reason,
            ...(cause.detail ? { detail: cause.detail } : {}),
            ...(cause.transport ? { transport: cause.transport } : {}),
            phase: entry.attemptPhase ?? "relay_open",
            path: "relay",
            waitedMs,
            attempt: entry.attempts,
            retryMs: entry.wakeReset ? 0 : backoff,
          });
        }
      }
      entry.connectingSince = undefined;
      entry.connectAttempt = undefined;
      entry.connectPhase = undefined;
      entry.relayProbe = undefined;

      entry.retireEndpoint?.();
      entry.retireEndpoint = undefined;
      entry.online = false;
      const closed = await Promise.allSettled([
        entry.gateway?.close(),
        entry.drainingGateway?.close(),
        entry.session?.close(),
      ]);
      if (closed.some((result) => result.status === "rejected")) {
        entry.failed = true;
        this.changed();
        throw new Error("remote_session_drain_failed");
      }
      const hadLatency = !!cleanLatency(entry.latency);
      entry.gateway = undefined;
      entry.drainingGateway = undefined;
      entry.browser = undefined;
      entry.session = undefined;
      entry.phoneData = undefined;
      entry.phoneUi = undefined;
      entry.pathKind = undefined;
      entry.pathIpv6 = undefined;
      entry.latency = undefined;
      entry.directFailure = undefined;
      if (hadLatency) this.r.ctx.peer.emit("remote.latency", { deviceId: id, latency: null });
      this.changed();
      if (!signal.aborted) {
        if (entry.wakeReset || immediate) {
          entry.wakeReset = false;
          backoff = 1000;
        } else {
          const retryWake = new AbortController();
          entry.retryWake = retryWake;
          await delay(backoff, AbortSignal.any([signal, retryWake.signal]));
          if (entry.retryWake === retryWake) entry.retryWake = undefined;
          if (entry.wakeReset) {
            entry.wakeReset = false;
            backoff = 1000;
          } else {
            backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
          }
        }
      }
    }
  }
  private async update(id: string, entry: Entry, params: unknown, signal: AbortSignal) {
    const input = RemoteSessionUpdateSchema.parse(params);
    signal.throwIfAborted();
    this.r.devices.active(id);
    entry.foreground = input.foreground;
    if (input.directSkip !== undefined) {
      const next = input.directSkip ?? undefined;
      if (entry.directFailure !== next) {
        entry.directFailure = next;
        this.r.changed();
      }
    }
    const pending = (entry.pushUpdate ?? Promise.resolve()).then(() =>
      this.updatePush(id, input.pushToken, input.language, input.wake, signal),
    );
    // Keep token mutations in arrival order, including after a failed write.
    entry.pushUpdate = pending.catch(() => undefined);
    if (input.foreground && entry.online) entry.gateway?.catchUp();
    // A phone in the background cannot see the page; the Bot gets its browser back.
    await Promise.all([pending, !input.foreground && entry.browser?.release("background")]);
    return { ok: true as const };
  }
  private async updatePush(
    id: string,
    token: string | null | undefined,
    language: "zh" | "en",
    wake: boolean | undefined,
    signal: AbortSignal,
  ) {
    signal.throwIfAborted();
    const scope = pushScope(id);
    const device = this.r.devices.active(id);
    const saved = device.pushToken ? await this.r.secrets.get(scope, "token") : undefined;
    const current = saved ? readPushSettings(saved) : undefined;
    const nextToken = token === undefined ? current?.pushToken : token;
    // Older phones omit wake. Preserve the saved preference instead of silently disabling it.
    const nextWake = wake ?? current?.wake === true;
    if (
      token === undefined &&
      (!nextToken || (current?.language === language && (current.wake === true) === nextWake))
    )
      return;
    if (token === null && !device.pushToken) return;
    if (nextToken) this.r.ctx.redactor.add(nextToken);
    if (
      token &&
      current?.pushToken === token &&
      current.language === language &&
      (current.wake === true) === nextWake
    )
      return;
    const next = nextToken
      ? JSON.stringify({ token: nextToken, language, wake: nextWake })
      : undefined;
    if (next && saved === next) return;
    const commit = next ? await this.r.secrets.prepareSet(scope, "token", next) : undefined;
    signal.throwIfAborted();
    this.r.devices.active(id);
    transaction(this.r.ctx.db, () => {
      commit?.();
      if (token === null || !next) this.r.secrets.remove(scope, "token");
      this.r.devices.pushReference(id, next ? scope : null);
    });
    this.r.audit(id, "remote.session.update", "changed", "phone");
  }
  publish(event: RemoteKernelEvent) {
    if (!isPhoneEvent(event.method)) return;
    const payload = carriesApprovals(event.method)
      ? approvalsElsewhere(event.payload)
      : event.payload;
    for (const [id, buffer] of this.buffers) {
      try {
        const entry = this.entries.get(id);
        if (!this.r.devices.get(id)?.publicKey) continue;
        if (entry?.gateway)
          entry.gateway.emit(event.method, payload, entry.online && entry.foreground);
        else if (
          event.method !== "chat.delta" &&
          event.method !== "chat.tool" &&
          event.method !== "chat.activity" &&
          event.method !== "chat.compaction"
        )
          buffer.append(event.method, payload);
      } catch {
        // A failed device cannot prevent the other devices from receiving the same event.
        this.r.ctx.logger.warn("Remote device event delivery unavailable");
      }
    }
  }
  async close(id?: string, options: { runners?: boolean } = {}) {
    if (options.runners !== false) await this.runners.close(id);
    const entries = [...this.entries].filter(([key]) => !id || key === id);
    for (const [, entry] of entries) {
      // Tell a keepalive-capable phone this is a drain, so it logs the cause and retries at once.
      entry.draining = true;
      void entry.session?.close("drain").catch(() => {
        /* The connect loop's own close below owns the drain result. */
      });
      entry.controller.abort();
    }
    const settled = await Promise.allSettled(entries.map(([, entry]) => entry.settled));
    for (let index = 0; index < settled.length; index++) {
      if (settled[index]?.status !== "rejected") continue;
      const entry = entries[index]?.[1];
      const retried = await Promise.allSettled([
        entry?.gateway?.close(),
        entry?.drainingGateway?.close(),
        entry?.session?.close(),
      ]);
      if (retried.some((result) => result.status === "rejected"))
        throw new Error("remote_connection_drain_failed");
    }
    for (const [key] of entries) this.entries.delete(key);
    if (!id) {
      clearInterval(this.watchdog);
      this.watchdog = undefined;
    }
    if (id) this.buffers.delete(id);
    this.r.changed();
  }
  /**
   * The brain is stopping (app quit, background stopped): tell every connected phone the computer
   * is leaving so it shows offline at once. Without it the phone kept "reconnecting" because its
   * resume attempts cannot tell a quit computer from a slow network (phone test 2026-12-11).
   * Bounded: the bye is one frame; the drain that follows belongs to close().
   */
  async leave(waitMs: number) {
    const leaving = [...this.entries.values()].filter(
      (entry) => !entry.draining && !entry.controller.signal.aborted,
    );
    for (const entry of leaving) {
      // Also ends the reconnect loop, so the room does not show this computer present again.
      entry.draining = true;
      void entry.session?.close("user").catch(() => {
        /* close() below owns the drain result. */
      });
      entry.controller.abort();
    }
    if (!leaving.length) return;
    const wait = new AbortController();
    await Promise.race([
      Promise.allSettled(leaving.map((entry) => entry.settled)),
      delay(waitMs, wait.signal),
    ]);
    wait.abort();
  }
  /** Breaks reconnect backoff for one phone so the host is in the relay room when a wake push lands. */
  nudgePhone(id: string) {
    const entry = this.entries.get(id);
    if (!entry || entry.draining || entry.controller.signal.aborted) return;
    if (entry.retryWake) {
      entry.wakeReset = true;
      const wake = entry.retryWake;
      entry.retryWake = undefined;
      wake.abort();
    }
  }
  /** Probes a paired phone's active path after an RPC timeout to detect silent drops faster. */
  probePhone(id: string, timeoutMs = 3_000) {
    const entry = this.entries.get(id);
    if (!entry?.session?.probe || entry.draining || entry.controller.signal.aborted) return;
    void entry.session.probe(timeoutMs).catch(() => {
      /* Probe failures retire the dead path inside the transport layer. */
    });
  }
  /**
   * Host wake or network change: recovers both paired phones and paired runners by probing live
   * paths, nudging direct upgrades, probing waiting relay rooms, and clearing reconnect backoffs.
   */
  recover(reason: RemoteWakeReason) {
    this.lastWake = { reason, at: Date.now() };
    this.runners.recover(reason);
    for (const entry of this.entries.values()) {
      if (entry.draining || entry.controller.signal.aborted) continue;
      if (entry.session) {
        if (entry.session.recover) {
          void entry.session.recover(reason).catch(() => {
            /* Individual session recovery errors are handled by the session lifecycle. */
          });
        } else if (entry.session.probe) {
          void entry.session.probe(3000).catch(() => {
            /* Probe failures close or retire the path inside the transport layer. */
          });
        }
        continue;
      }
      if (entry.connectAttempt && !entry.connectAttempt.signal.aborted) {
        const probe = entry.relayProbe;
        if (probe) {
          if (entry.probingRelay) continue;
          const attempt = entry.connectAttempt;
          const work = probe(3000)
            .then((alive) => {
              if (!alive && entry.connectAttempt === attempt && !entry.controller.signal.aborted) {
                entry.wakeReset = true;
                this.log("warn", "wake_probe_failed", { path: "relay", reason });
              }
            })
            .catch(() => {
              /* A dead socket closes itself and triggers the connect loop's retry. */
            })
            .finally(() => {
              if (entry.probingRelay === work) entry.probingRelay = undefined;
            });
          entry.probingRelay = work;
        } else if (
          reason === "network_change" ||
          (entry.connectingSince !== undefined && Date.now() - entry.connectingSince > 3000)
        ) {
          entry.wakeReset = true;
          entry.connectAttempt.abort();
        }
        continue;
      }
      if (entry.retryWake) {
        entry.wakeReset = true;
        const wake = entry.retryWake;
        entry.retryWake = undefined;
        wake.abort();
      }
    }
  }
  clearBuffers() {
    this.buffers.clear();
  }
}
