import {
  AGENTS,
  type AgentAccountStatus,
  type AgentBotSummary,
  type AgentDescriptor,
  type DetectedAgent,
  type KnownAgentId,
} from "@pibot/protocol";
import * as Clipboard from "expo-clipboard";
import * as Linking from "expo-linking";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useLinkState, useResidentHost, useRuntime, useText } from "../../runtime/context.tsx";
import { useAction } from "../../runtime/use-action.ts";
import { radius, space, type } from "../../theme/scale.ts";
import { monoFont, useColors } from "../../theme/use-theme.ts";
import {
  Banner,
  Button,
  EmptyState,
  ErrorLine,
  ListCard,
  SectionTitle,
  Separator,
  StateTag,
} from "../../ui/controls.tsx";
import { HeaderPill, NavBar, OfflineBanner } from "../../ui/headers.tsx";
import { useShowLink } from "../../ui/link-sheet.tsx";
import { Sheet, SheetText, SheetTitle } from "../../ui/sheet.tsx";
import { useToast } from "../../ui/toast.tsx";
import {
  addHostAgentBot,
  checkHostAgentStatus,
  extractHttpsLoginUrl,
  type HostAgentsResult,
  loadHostAgents,
} from "./calls.ts";

const TERMINAL_SETUP_COMMAND = "pibot brain setup";

function formatMegabytes(bytes: number) {
  return `${Math.max(0.1, bytes / 1_000_000).toFixed(1)} MB`;
}

function accountStatusTag(
  status: AgentAccountStatus | undefined,
  t: ReturnType<typeof useText>,
): { kind: "wait" | "fail" | "paused"; label: string } {
  switch (status?.kind) {
    case "login_required":
      return { kind: "wait", label: t("hostAgentStatusLoginRequired") };
    case "quota":
      return { kind: "wait", label: t("hostAgentStatusQuota") };
    case "version_incompatible":
      return { kind: "fail", label: t("hostAgentStatusVersion") };
    default:
      return { kind: "paused", label: t("hostAgentStatusUnknown") };
  }
}

function CommandBox({
  command,
  onCopy,
  loginUrl,
  onOpenLink,
}: {
  command: string;
  onCopy: () => void;
  loginUrl?: string;
  onOpenLink?: () => void;
}) {
  const colors = useColors(),
    t = useText();
  return (
    <View style={{ gap: 8 }}>
      <View
        style={{
          borderRadius: radius.code,
          backgroundColor: colors.tert,
          paddingVertical: 10,
          paddingHorizontal: 12,
        }}
      >
        <Text selectable style={{ fontFamily: monoFont, fontSize: 13, color: colors.text }}>
          {command}
        </Text>
      </View>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
        <Button icon="copy" title={t("hostAgentCopyCommand")} onPress={onCopy} />
        {loginUrl && onOpenLink && (
          <Button icon="openwith" title={t("hostAgentOpenLoginLink")} onPress={onOpenLink} />
        )}
      </View>
    </View>
  );
}

/** Devices › This host › Agents (resident only): detected external agents, add as Bot, login hints. */
export function HostAgentsScreen() {
  const colors = useColors(),
    t = useText(),
    toast = useToast(),
    showLink = useShowLink(),
    router = useRouter(),
    insets = useSafeAreaInsets(),
    runtime = useRuntime(),
    mobile = useLinkState(),
    resident = useResidentHost();
  const online = mobile.status === "online" && !!mobile.peer;
  const loadAction = useAction("host-agents-load", mobile.peer);
  const writeAction = useAction("host-agents-write", mobile.peer);

  const [result, setResult] = useState<HostAgentsResult>();
  const [adapterConfirm, setAdapterConfirm] = useState<{
    agent: DetectedAgent;
    descriptor: AgentDescriptor;
  }>();

  const load = useCallback(
    (refresh = false) =>
      loadAction.run(async (signal) => {
        const next = await loadHostAgents(runtime, refresh, signal);
        signal.throwIfAborted();
        setResult(next);
      }),
    [loadAction, runtime],
  );

  const loadedPeer = useRef<typeof mobile.peer>(undefined);
  useEffect(() => {
    if (!online || !resident.isResident || loadedPeer.current === mobile.peer) return;
    loadedPeer.current = mobile.peer;
    void load(false);
  }, [online, resident.isResident, mobile.peer, load]);

  const copyCommand = async (command: string) => {
    try {
      await Clipboard.setStringAsync(command);
      toast(t("hostAgentCopiedToast"));
    } catch {
      // Clipboard can refuse on locked work profiles; the command box stays selectable.
      toast(t("failed"));
    }
  };

  const openUrl = (url: string) => {
    void Linking.openURL(url).catch(() => showLink(url));
  };

  const createBot = (descriptor: AgentDescriptor, installAdapter: boolean) => {
    setAdapterConfirm(undefined);
    void writeAction.run(async (signal) => {
      try {
        await addHostAgentBot(runtime, { agentId: descriptor.id, installAdapter }, signal);
        signal.throwIfAborted();
        toast(t("hostAgentAddedToast", { name: descriptor.name }));
        await load(false);
      } catch (error) {
        if (signal.aborted) return;
        writeAction.setError("hostAgentUnavailableError");
        void error;
      }
    });
  };

  const revokeUnisolated = (bot: Pick<AgentBotSummary, "agentId" | "botId">) => {
    void writeAction.run(async (signal) => {
      await runtime.call("externalAgents.revokeUnisolated", bot, signal);
      signal.throwIfAborted();
      await load(false);
    });
  };

  const checkAgain = (botId: string) => {
    void writeAction.run(async (signal) => {
      const next = await checkHostAgentStatus(runtime, botId, signal);
      signal.throwIfAborted();
      setResult((current) =>
        current?.supported
          ? { ...current, statuses: { ...current.statuses, [botId]: next } }
          : current,
      );
    });
  };

  const busy = loadAction.busy || writeAction.busy;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <NavBar
        title={t("hostAgentsTitle")}
        tint="teal"
        onBack={() => router.back()}
        right={
          resident.isResident ? (
            <HeaderPill
              icon="refresh"
              title={t("refresh")}
              disabled={!online || busy}
              onPress={() => void load(true)}
            />
          ) : undefined
        }
      />
      <ScrollView contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 16 }}>
        {!online && (
          <View style={{ marginHorizontal: space.page, marginTop: 10 }}>
            <OfflineBanner text={t("hostAgentsOffline")} />
          </View>
        )}
        <Text
          style={[
            type.caption,
            { color: colors.text2, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 4 },
          ]}
        >
          {t("hostAgentsLead")}
        </Text>
        <ErrorLine text={loadAction.error && t(loadAction.error)} />
        <ErrorLine text={writeAction.error && t(writeAction.error)} />
        {loadAction.busy && !result && (
          <Text
            style={[type.caption, { color: colors.text2, paddingHorizontal: 20, paddingTop: 8 }]}
          >
            {t("loading")}
          </Text>
        )}

        {result && !result.supported && (
          <ListCard style={{ marginTop: 10, padding: 16, gap: 10 }}>
            <Banner tone="warn" icon="info" text={t("hostAgentsUnsupportedTitle")} />
            <Text style={[type.caption, { color: colors.text2 }]}>
              {t("hostAgentsUnsupportedNote")}
            </Text>
            <CommandBox
              command={TERMINAL_SETUP_COMMAND}
              onCopy={() => void copyCommand(TERMINAL_SETUP_COMMAND)}
            />
          </ListCard>
        )}

        {result?.supported && result.detection.agents.length === 0 && (
          <EmptyState
            icon="terminal"
            title={t("hostAgentsEmpty")}
            hint={t("hostAgentsEmptyHint")}
          />
        )}

        {result?.supported && result.detection.agents.length > 0 && (
          <>
            <SectionTitle title={t("hostAgentsTitle")} />
            <View style={{ gap: 10 }}>
              {result.detection.agents.map((agent) => {
                const descriptor = AGENTS.find(
                  (item) => item.id === (agent.agentId as KnownAgentId),
                );
                if (!descriptor) return null;
                const bot = result.bots.find((item) => item.agentId === agent.agentId);
                const status = bot ? result.statuses[bot.botId] : undefined;
                const adapterNeeded =
                  descriptor.launch.kind === "adapter" && !agent.adapter?.installed;
                const loginCommand = status?.command || descriptor.loginCommand;
                const loginUrl = extractHttpsLoginUrl(status?.command);
                const statusTag = agent.installed
                  ? accountStatusTag(status, t)
                  : { kind: "paused" as const, label: t("hostAgentNotInstalled") };

                return (
                  <ListCard key={agent.agentId} style={{ padding: 14, gap: 10 }}>
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text style={[type.rowTitle, { color: colors.text }]}>
                          {descriptor.name}
                        </Text>
                        <Text style={[type.caption, { color: colors.text2 }]}>
                          {[
                            descriptor.vendor,
                            t(agent.installed ? "hostAgentInstalled" : "hostAgentNotInstalled"),
                            agent.version ? t("hostAgentVersion", { version: agent.version }) : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                      </View>
                      <StateTag kind={statusTag.kind} label={statusTag.label} />
                    </View>

                    {agent.installed && (
                      <>
                        <Separator />
                        <Text style={[type.caption, { color: colors.text2 }]}>
                          {t("hostAgentLoginHint")}
                        </Text>
                        <CommandBox
                          command={loginCommand}
                          onCopy={() => void copyCommand(loginCommand)}
                          loginUrl={loginUrl}
                          onOpenLink={loginUrl ? () => openUrl(loginUrl) : undefined}
                        />
                      </>
                    )}

                    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                      {agent.installed && !bot && (
                        <Button
                          variant="prim"
                          title={writeAction.busy ? t("hostAgentAdding") : t("hostAgentAddBot")}
                          disabled={!online || busy}
                          onPress={() =>
                            adapterNeeded
                              ? setAdapterConfirm({ agent, descriptor })
                              : createBot(descriptor, false)
                          }
                        />
                      )}
                      {bot && (
                        <>
                          <Button
                            icon="message"
                            title={t("hostAgentOpenChat")}
                            onPress={() => router.push(`/conversation/bot/${bot.botId}`)}
                          />
                          <Button
                            title={t("hostAgentCheckAgain")}
                            disabled={!online || busy}
                            onPress={() => checkAgain(bot.botId)}
                          />
                        </>
                      )}
                      {!agent.installed && (
                        <Button
                          icon="openwith"
                          title={t("hostAgentInstallGuide")}
                          onPress={() => openUrl(descriptor.installUrl)}
                        />
                      )}
                    </View>
                    {bot && (
                      <Text style={[type.caption, { color: colors.ok }]}>
                        {t("hostAgentAdded")}
                      </Text>
                    )}
                  </ListCard>
                );
              })}
            </View>
          </>
        )}
        {result?.supported && result.bots.some((bot) => bot.confirmedUnisolated) && (
          <>
            <SectionTitle title={t("hostAgentUnisolated")} />
            <View style={{ gap: 10 }}>
              {result.bots
                .filter((bot) => bot.confirmedUnisolated)
                .map((bot) => (
                  <ListCard key={bot.botId} style={{ padding: 14, gap: 8 }}>
                    <Text style={[type.caption, { color: colors.text }]}>{bot.name}</Text>
                    <Button
                      title={t(
                        result.detection.isolation === "unisolated"
                          ? "hostAgentRevokeUnisolated"
                          : "hostAgentUseSandbox",
                      )}
                      disabled={!online || busy}
                      onPress={() => revokeUnisolated({ agentId: bot.agentId, botId: bot.botId })}
                    />
                  </ListCard>
                ))}
            </View>
          </>
        )}
      </ScrollView>

      <Sheet visible={!!adapterConfirm} onClose={() => setAdapterConfirm(undefined)}>
        {adapterConfirm && adapterConfirm.descriptor.launch.kind === "adapter" && (
          <>
            <SheetTitle
              text={t("hostAgentAdapterSheetTitle", { name: adapterConfirm.descriptor.name })}
            />
            <SheetText
              text={t("hostAgentAdapterSheetBody", {
                pkg: adapterConfirm.descriptor.launch.adapter.name,
                version: adapterConfirm.descriptor.launch.adapter.version,
                size: formatMegabytes(adapterConfirm.descriptor.launch.adapter.bytes),
              })}
            />
            <Button
              size="lg"
              variant="prim"
              title={t("hostAgentAdapterConfirm")}
              disabled={!online || busy}
              onPress={() => createBot(adapterConfirm.descriptor, true)}
            />
            <Button
              size="lg"
              variant="ghost"
              title={t("cancel")}
              onPress={() => setAdapterConfirm(undefined)}
            />
          </>
        )}
      </Sheet>
    </View>
  );
}
