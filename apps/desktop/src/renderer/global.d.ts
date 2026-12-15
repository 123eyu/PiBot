import type {
  BackgroundPreferences,
  DesktopBackgroundResults,
  DesktopUpdateAction,
  DesktopUpdateState,
  IndependentBackgroundState,
  ProviderImportDecision,
} from "@pibot/protocol";

declare global {
  interface Window {
    readonly pibotSkillDrop?: (files: File[]) => Promise<string | null>;
    readonly pibotStartup?: {
      readonly titleOverlay?: boolean;
      readonly stallDetect?: boolean;
      locale(): Promise<string>;
      labels(): Promise<import("../shared/startup-labels.ts").StartupLabelTables | null>;
      ready(): Promise<void>;
      reportFault(fault: import("../shared/renderer-recovery.ts").RendererRecoveryFault): void;
      reportStall?(report: import("../shared/stall-detect.ts").RendererStallReport): void;
      reloadWindow(): void;
      read(): Promise<import("../shared/startup-snapshot.ts").StartupSnapshot | null>;
      save(value: import("../shared/startup-snapshot.ts").StartupSnapshot): Promise<void>;
      clear(): Promise<void>;
      timing(value: { method: string; durationMs: number; ok: boolean }): void;
      /** Lifecycle/phase while the first window attaches (identifiers only). */
      onProgress(
        listener: (value: import("../shared/startup-progress.ts").StartupProgressEvent) => void,
      ): () => void;
    };
    readonly pibotBadge?: (count: number, description?: string) => Promise<boolean>;
    readonly pibotBadgeSupported?: () => Promise<boolean>;
    readonly pibotDisplay?: (factor: 0.9 | 1 | 1.12 | 1.25) => void;
    readonly pibot: {
      readonly platform: NodeJS.Platform;
      /** Whether this desktop session can show the live island (Wayland cannot place it). */
      readonly liveIsland?: import("../shared/live-island.ts").IslandSupport;
      /** Reset the live island window back to its default top-center position. */
      resetLiveIslandPosition?(): Promise<{ ok: true }>;
      restartApp(): Promise<{ status: "requested" }>;
      resolveProviderImport(decision: ProviderImportDecision): Promise<{ ok: true }>;
      readonly background: {
        state(): Promise<DesktopBackgroundResults["background.state"]>;
        restart(): Promise<DesktopBackgroundResults["background.restart"]>;
        serviceState(): Promise<IndependentBackgroundState>;
        preferences(patch: Partial<BackgroundPreferences>): Promise<IndependentBackgroundState>;
        stopService(): Promise<{ status: "requested" }>;
      };
      onPort(callback: (port: MessagePort, options?: { scheduled: boolean }) => void): () => void;
      /** Bot browser overlay frame ports, one per Bot; the business port is separate. */
      onBrowserFrames(
        callback: (botId: string, port: MessagePort, groupId?: string) => void,
      ): () => void;
      /** In-app updates run by the desktop main process; the preload validates both directions. */
      readonly updates: {
        run(action: DesktopUpdateAction): Promise<DesktopUpdateState>;
        onState(callback: (state: DesktopUpdateState) => void): () => void;
      };
      /** Shows a save dialog and writes logs/ as a zip. Logs are already redacted. */
      /** The HTTP(S) proxy this computer uses, as a draft for the proxy form; null if none. */
      systemProxy?(): Promise<string | null>;
      exportLogs(): Promise<"saved" | "canceled" | "failed">;
      /** Emitted after the computer wakes from sleep. */
      onSystemResume?(
        callback: (payload: import("../shared/system-resume.ts").SystemResumeEvent) => void,
      ): () => void;
      /** Explicit on-demand screen capture for the Quick-Ask floating bar. */
      captureQuickAskScreen?(): Promise<import("../shared/quick-ask.ts").QuickAskCaptureResult>;
      /** Quick-Ask global floating bar IPC bridge. */
      readonly quickAsk?: {
        captureScreen(): Promise<import("../shared/quick-ask.ts").QuickAskCaptureResult>;
        hide(): void;
        resize(height: number): void;
        requestState(): void;
        pushState(state: import("../shared/quick-ask.ts").QuickAskState): void;
        submit(
          payload: import("../shared/quick-ask.ts").QuickAskSubmit,
        ): Promise<import("../shared/quick-ask.ts").QuickAskSubmitResult>;
        replySubmit(result: import("../shared/quick-ask.ts").QuickAskSubmitResult): void;
        getShortcutStatus(): Promise<import("../shared/quick-ask.ts").QuickAskShortcutStatus>;
        setShortcutEnabled(
          enabled: boolean,
        ): Promise<import("../shared/quick-ask.ts").QuickAskShortcutStatus>;
        onState(
          callback: (state: import("../shared/quick-ask.ts").QuickAskState) => void,
        ): () => void;
        onFocus(callback: () => void): () => void;
        onRequestState(callback: () => void): () => void;
        onSubmit(
          callback: (payload: import("../shared/quick-ask.ts").QuickAskSubmit) => void,
        ): () => void;
      };
    };
  }
}
