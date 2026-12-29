import { AgentIsolationProvider } from "@pibot/external-agents/ui";
import { en, zh } from "@pibot/i18n";
import {
  LayoutHintsProvider,
  useNavigation,
  useRpc,
  useSettings,
  useT,
  useWorkspace,
} from "@pibot/renderer-kit";
import { RoutineOverlay, routineTarget, useRoutineNavigation } from "@pibot/routines/ui";
import { TeamOverlays } from "@pibot/teams/ui";
import { Card, Logo, ThemeProvider } from "@pibot/ui";
import { RestoreRequestProvider } from "@pibot/workspaces/ui";
import { lazy, Suspense, useEffect, useState } from "react";
import { pickStartupLabels } from "../../shared/startup-labels.ts";
import type { StartupSnapshot } from "../../shared/startup-snapshot.ts";
import { AboutYouDialog } from "../features/app-menu/AboutYouDialog.tsx";
import { AppDialog } from "../features/app-menu/AppDialog.tsx";
import { AboutPanel } from "../features/app-menu/AppPanels.tsx";
import { ProviderImportDialog } from "../features/app-menu/ProviderImportDialog.tsx";
import { UpdatesPanel, WhatsNewDialog } from "../features/app-menu/UpdatesPanel.tsx";
import { UpdatesProvider } from "../features/app-menu/updates.tsx";
import { ComposerDraftProvider, useDraftFill } from "../features/chat/composer/composer-drafts.tsx";
import { ChatScreen } from "../features/chat/index.tsx";
import { TaskInputProvider } from "../features/execution/task-inputs.tsx";
import { GlobalStatus } from "../features/global-state/GlobalStatus.tsx";
import { OfflineSendsProvider } from "../features/global-state/offline-sends.tsx";
import { StarPrompt } from "../features/global-state/StarPrompt.tsx";
import { QuickAskBridge } from "../features/quick-ask/QuickAskBridge.tsx";
import { QuickAskTalk } from "../features/quick-ask/QuickAskTalk.tsx";
import { ConversationProvider } from "../features/voice/ConversationProvider.tsx";
import { WelcomeFlow } from "../features/welcome/index.tsx";
import { WorkspaceProvider } from "../features/workspace/data.tsx";
import { ProjectMemoryDialog } from "../features/workspace/memory/project/ProjectMemory.tsx";
import { NewChatDialogs } from "../features/workspace/new-chat/NewChatDialogs.tsx";
import { newChatDialog } from "../features/workspace/new-chat/new-chat-dialog.ts";
import { WslIsolationProvider } from "../features/wsl-isolation/use-wsl-isolation.tsx";
import styles from "../page.module.css";
import { BrowserPorts } from "./browser-ports.tsx";
import { ConnectorsPorts } from "./connectors-ports.tsx";
import { DisplaySizeProvider } from "./display-size.tsx";
import { NavigationProvider } from "./navigation.tsx";
import { RoutinesPorts } from "./routines-ports.tsx";
import { RpcProvider } from "./rpc.tsx";
import { SettingsProvider } from "./settings.tsx";
import { SkillsPorts } from "./skills-ports.tsx";
import { useRendererStallWatchdog } from "./stall-watchdog.ts";
import { StartupCapture } from "./startup-capture.tsx";
import { useStartupCover } from "./startup-cover.ts";
import { StartupDisplayProvider, useStartupDisplay } from "./startup-display.tsx";
import { CachedStartupScreen } from "./startup-screen.tsx";
import { TeamsPorts } from "./teams-ports.tsx";
import { WorkspacesPorts } from "./workspaces-ports.tsx";

// The live tree already loaded the full tables; the cached cover reads the same strings.
const startupLabels = { zh: pickStartupLabels(zh), en: pickStartupLabels(en) };

// These surfaces are opened after the first screen. Keeping them out of the initial module graph
// lets the cached/live chat paint while their chunks remain available on first use.
const SettingsScreen = lazy(() =>
  import("../features/settings/index.tsx").then((m) => ({ default: m.SettingsScreen })),
);

/** Shown until the brain is ready and settings are loaded, and when the brain fails. */
function BrainStatusScreen() {
  const { state } = useRpc();
  const t = useT();
  return (
    <main className={styles.page}>
      <Card className={styles.card}>
        <Logo size={72} />
        <h1>{t("app.name")}</h1>
        {state === "failed" ? <GlobalStatus outside /> : <p role="status">{t(`brain.${state}`)}</p>}
      </Card>
    </main>
  );
}

function Routes() {
  const { state, peer, navigation, consumeNavigation } = useRpc();
  const { settings, update, t } = useSettings();
  const { openRoutines } = useRoutineNavigation();
  const fillDraft = useDraftFill();
  const {
    settingsOverlay,
    dialog,
    view,
    closeSettings,
    openSettings,
    openBotPanel,
    openWorkspace,
    navigate,
    showDialog,
  } = useNavigation();
  const [appPanel, setAppPanel] = useState<"about" | "updates">();
  const [navigationFailed, setNavigationFailed] = useState(false);
  useRendererStallWatchdog(view.name);
  const workspace = useWorkspace();
  const display = useStartupDisplay();
  // Only a successful first screen counts toward the startup timing; a failed read still ends
  // the cached cover (useStartupCover) but must not be logged as a fast success.
  const screenReady =
    state === "ready" &&
    !!settings &&
    !workspace.error &&
    (!settings.onboardingCompleted || !workspace.loading) &&
    (view.name !== "chat" || !display?.snapshot?.conversation || display.historySettled);
  const covering = useStartupCover({
    connected: state === "ready" || !!peer,
    settled:
      !!settings || !workspace.loading || !!display?.historySettled || !!display?.readSettled,
    failed: workspace.error || workspace.detailsError || state === "failed",
    leftChat: view.name !== "chat" || !!settingsOverlay || !!dialog || !!appPanel || !!navigation,
  });
  useEffect(() => {
    if (!screenReady) return;
    // Effects follow the committed tree; timers also run while the window is hidden.
    const timer = setTimeout(() => window.postMessage("pibot:first-screen-ready", "*"), 0);
    return () => clearTimeout(timer);
  }, [screenReady]);
  useEffect(() => {
    if (state !== "ready" || !peer) return;
    // Pre-warm Jev's TLS socket in the background after returning from >30 s idle.
    let idleSince = 0;
    const onBlur = () => {
      idleSince = Date.now();
    };
    const onFocus = () => {
      if (idleSince > 0 && Date.now() - idleSince >= 30_000) {
        idleSince = 0;
        void peer.call("judgment.warm", undefined).catch(() => {
          // Best-effort warm-up never surfaces an error to the user.
        });
      }
    };
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
    };
  }, [peer, state]);
  useEffect(() => {
    if (state !== "ready" || settings?.onboardingCompleted === undefined || !navigation) return;
    if (
      !settings.onboardingCompleted &&
      !("view" in navigation && navigation.view === "provider-import")
    )
      return;
    const owner = new AbortController();
    setNavigationFailed(false);
    if ("view" in navigation) {
      // Tray / menu-bar entries. "New chat" starts a fresh topic with the main Bot, the same as
      // the chat header's new-topic button; without a main Bot it opens "New Bot".
      if (navigation.view === "settings") {
        if (document.querySelector("[data-settings-screen]")) {
          window.dispatchEvent(new Event("pibot:close-settings"));
        } else {
          openSettings("general");
        }
        consumeNavigation(navigation);
        return () => owner.abort();
      }
      closeSettings();
      if (navigation.view === "inbox")
        openWorkspace({
          name: "inbox",
          approvalId: navigation.approvalId,
          cursor: navigation.cursor,
        });
      else if (navigation.view === "routines") openRoutines(navigation.routineId);
      else if (navigation.view === "audit")
        navigate({
          name: "audit",
          ...(navigation.botId ? { auditBotId: navigation.botId } : {}),
        });
      else if (navigation.view === "about" || navigation.view === "updates")
        setAppPanel(navigation.view);
      else if (navigation.view === "provider-import") {
        setAppPanel(undefined);
        showDialog(() => ({
          owner: "provider-import",
          key: crypto.randomUUID(),
          state: navigation.preview,
        }));
      } else if (navigation.view === "role-import")
        showDialog(() =>
          newChatDialog(navigation.kind === "group" ? "group" : "bot", {
            kind: navigation.kind,
            id: navigation.id,
            version: navigation.version,
          }),
        );
      else if (navigation.view === "group")
        // The live island: a busy group, opened on the task thread the step runs in.
        navigate({
          name: "chat",
          groupId: navigation.groupId,
          ...(navigation.threadId ? { threadId: navigation.threadId } : {}),
          ...(navigation.messageId ? { focus: { messageId: navigation.messageId } } : {}),
        });
      else if ("botId" in navigation && navigation.botId)
        navigate({ name: "chat", botId: navigation.botId, draftId: crypto.randomUUID() });
      else showDialog(() => newChatDialog("bot"));
      consumeNavigation(navigation);
    } else if (!navigation.conversationId) {
      closeSettings();
      openBotPanel(navigation.botId, navigation.tab);
      consumeNavigation(navigation);
    } else if (peer) {
      void routineTarget(
        peer,
        navigation.botId,
        navigation.conversationId,
        navigation.messageId,
        AbortSignal.any([owner.signal, AbortSignal.timeout(30_000)]),
      )
        .then((view) => {
          if (!owner.signal.aborted) {
            closeSettings();
            navigate(view);
            // The live island and a forked topic point at the conversation itself: the chat is
            // the destination, and an extra Bot panel over it only hides it. Other tabs (an
            // approval's permissions) still open beside the chat.
            if (navigation.tab !== "topics") openBotPanel(navigation.botId, navigation.tab, true);
            consumeNavigation(navigation);
          }
        })
        .catch(() => {
          if (!owner.signal.aborted) {
            setNavigationFailed(true);
            consumeNavigation(navigation);
          }
        });
    }
    return () => owner.abort();
  }, [
    state,
    peer,
    navigate,
    settings?.onboardingCompleted,
    navigation,
    consumeNavigation,
    closeSettings,
    openBotPanel,
    openSettings,
    openWorkspace,
    openRoutines,
    showDialog,
  ]);
  const showCache = !!display?.snapshot && covering;
  if (!settings)
    return showCache && display?.snapshot ? (
      <CachedStartupScreen
        snapshot={display.snapshot}
        labels={startupLabels}
        connected={!!peer}
        systemLocale={display.systemLocale}
      />
    ) : (
      <BrainStatusScreen />
    );
  if (state !== "ready" && !settings.onboardingCompleted) return <BrainStatusScreen />;
  return (
    <>
      <StartupCapture />
      {showCache && display?.snapshot && (
        <CachedStartupScreen
          snapshot={display.snapshot}
          labels={startupLabels}
          connected={!!peer}
          systemLocale={display.systemLocale}
        />
      )}
      {settings.onboardingCompleted && state !== "ready" && !showCache && <GlobalStatus outside />}
      <div inert={state !== "ready" || !peer || showCache}>
        {settings.onboardingCompleted ? (
          <ConversationProvider>
            <QuickAskTalk />
            <ChatScreen />
            {!showCache && <StarPrompt />}
          </ConversationProvider>
        ) : (
          <WelcomeFlow
            onDone={async (result) => {
              if (result?.botId) {
                if (result.initialPrompt && peer) {
                  const sent = await peer
                    .call("chat.send", { botId: result.botId, text: result.initialPrompt })
                    .then(() => true)
                    .catch(() => false);
                  if (sent) {
                    navigate({ name: "chat", botId: result.botId });
                  } else {
                    // External agents require a working folder before sending; keep the starter
                    // prompt ready in the composer instead of dropping it.
                    const draftId = crypto.randomUUID();
                    fillDraft(
                      peer,
                      JSON.stringify(["dm", result.botId, draftId]),
                      result.initialPrompt,
                    );
                    navigate({ name: "chat", botId: result.botId, draftId });
                  }
                } else {
                  navigate({ name: "chat", botId: result.botId });
                }
                await update({ onboardingCompleted: true });
                return;
              }
              await update({ onboardingCompleted: true });
              if (!result?.initialPrompt || !peer) return;
              const bots = await peer.call("bots.list", undefined).catch(() => []);
              const main = bots.find((bot) => bot.isMain);
              if (!main) return;
              navigate({ name: "chat", botId: main.id });
              await peer
                .call("chat.send", { botId: main.id, text: result.initialPrompt })
                .catch(() => {
                  // Opening chat still succeeds even if sending the starter hits an error.
                });
            }}
          />
        )}
        {settings.onboardingCompleted && <TeamOverlays />}
        {appPanel && (
          <AppDialog title={t(`appMenu.${appPanel}`)} close={() => setAppPanel(undefined)}>
            {appPanel === "about" ? (
              <AboutPanel openUpdates={() => setAppPanel("updates")} />
            ) : (
              <UpdatesPanel />
            )}
          </AppDialog>
        )}
        {navigationFailed && <p role="alert">{t("routines.navigationFailed")}</p>}
        {settingsOverlay && !dialog && (
          <Suspense fallback={null}>
            <SettingsScreen
              section={settingsOverlay.section}
              target={settingsOverlay.target}
              onClose={closeSettings}
            />
          </Suspense>
        )}
        {settings.onboardingCompleted && <RoutineOverlay />}
        {settings.onboardingCompleted && <AboutYouDialog />}
        {settings.onboardingCompleted && <ProjectMemoryDialog />}
        {settings.onboardingCompleted && <NewChatDialogs />}
        {settings.onboardingCompleted && (
          <WhatsNewDialog suppressed={Boolean(settingsOverlay || dialog || appPanel)} />
        )}
        <ProviderImportDialog />
      </div>
    </>
  );
}

function Themed() {
  const { theme, settings } = useSettings();
  return (
    <ThemeProvider theme={theme}>
      <NavigationProvider>
        <WorkspaceProvider>
          <RoutinesPorts>
            <BrowserPorts>
              <SkillsPorts>
                <ConnectorsPorts>
                  <TeamsPorts>
                    <UpdatesProvider>
                      <DisplaySizeProvider>
                        <OfflineSendsProvider>
                          <AgentIsolationProvider strict={settings?.strictSandbox === true}>
                            <QuickAskBridge />
                            <Routes />
                          </AgentIsolationProvider>
                        </OfflineSendsProvider>
                      </DisplaySizeProvider>
                    </UpdatesProvider>
                  </TeamsPorts>
                </ConnectorsPorts>
              </SkillsPorts>
            </BrowserPorts>
          </RoutinesPorts>
        </WorkspaceProvider>
      </NavigationProvider>
    </ThemeProvider>
  );
}

export function App({
  snapshot = null,
  systemLocale = navigator.language,
}: {
  snapshot?: StartupSnapshot | null;
  systemLocale?: string;
}) {
  return (
    <StartupDisplayProvider initial={snapshot} systemLocale={systemLocale}>
      <RpcProvider>
        <WslIsolationProvider>
          <SettingsProvider>
            <WorkspacesPorts>
              <RestoreRequestProvider>
                <TaskInputProvider>
                  <ComposerDraftProvider>
                    <LayoutHintsProvider existing={!!snapshot}>
                      <Themed />
                    </LayoutHintsProvider>
                  </ComposerDraftProvider>
                </TaskInputProvider>
              </RestoreRequestProvider>
            </WorkspacesPorts>
          </SettingsProvider>
        </WslIsolationProvider>
      </RpcProvider>
    </StartupDisplayProvider>
  );
}
