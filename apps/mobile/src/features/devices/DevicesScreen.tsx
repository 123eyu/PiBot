/** The Devices tab manages paired computers and phone settings. */

import Constants from "expo-constants";
import * as Linking from "expo-linking";
import { useRouter } from "expo-router";
import { useState } from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import { useNotifications } from "../../push/NotificationsProvider.tsx";
import { useResidentHost, useSharedText, useText } from "../../runtime/context.tsx";
import { type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import {
  Button,
  ErrorLine,
  FootNote,
  ListCard,
  SectionTitle,
  Separator,
  Switch,
} from "../../ui/controls.tsx";
import { TabHeader } from "../../ui/headers.tsx";
import { SettingRow } from "../../ui/rows.tsx";
import { Sheet, SheetText, SheetTitle } from "../../ui/sheet.tsx";
import { useTabBarInset } from "../../ui/tab-bar.tsx";
import { AddRunnerRow } from "../host/AddRunnerRow.tsx";
import { AndroidUpdateCard } from "../updates/AndroidUpdateCard.tsx";
import { useAndroidUpdate } from "../updates/AndroidUpdateProvider.tsx";
import { DiagnosticsCard } from "./DiagnosticsCard.tsx";
import { DisplaySettings } from "./DisplaySettings.tsx";
import { LinkCard } from "./LinkCard.tsx";
import { useBackgroundLimits } from "./use-background-limits.ts";
import { useDevices } from "./use-devices.ts";

function pushHint(notify: ReturnType<typeof useNotifications>) {
  if (notify.availability === "unconfigured") return "pushNotSetUp";
  if (notify.availability === "apple_account") return "pushNeedsAppleAccount";
  if (notify.availability !== "ready") return "pushNoDevice";
  if (!notify.enabled) return "pushOff";
  return notify.pushOn ? "pushOn" : "pushPending";
}
/** 通知与安全: a blocked system permission offers the system settings, never a switch that looks on. */
function NotifyCard({ resident }: { resident: boolean }) {
  const colors = useColors(),
    t = useText(),
    notify = useNotifications();
  const blocked = notify.permission === "denied";
  return (
    <>
      <SectionTitle title={t("notifyAndSecurity")} />
      <ListCard>
        <SettingRow
          icon="bell"
          tint="amber"
          title={t("notifyTitle")}
          hint={t(blocked ? "notifyBlocked" : "notifyHint")}
          hintTone={blocked ? "warn" : undefined}
          right={
            blocked ? (
              <Button title={t("openSystemSettings")} onPress={() => void Linking.openSettings()} />
            ) : (
              <Switch
                label={t("notifyTitle")}
                value={notify.enabled}
                disabled={!notify.ready || notify.action.busy}
                onValueChange={(value) => void notify.setEnabled(value)}
              />
            )
          }
        />
        <Separator />
        <SettingRow icon="up" tint="orange" title={t("pushTitle")} hint={t(pushHint(notify))} />
        <Separator />
        <SettingRow
          icon="lock"
          tint="pink"
          title={t("faceSetting")}
          hint={t(resident ? "faceSettingHintResident" : "faceSettingHint")}
        />
      </ListCard>
      {Platform.OS === "android" && (
        <Text style={[type.caption, { paddingHorizontal: 20, paddingTop: 8, color: colors.text2 }]}>
          {t("androidPush")}
        </Text>
      )}
    </>
  );
}
export function DevicesScreen() {
  const t = useText(),
    shared = useSharedText(),
    colors = useColors(),
    devices = useDevices(),
    notify = useNotifications(),
    battery = useBackgroundLimits(),
    router = useRouter(),
    tabInset = useTabBarInset();
  const androidUpdate = useAndroidUpdate();
  const resident = useResidentHost();
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const current = devices.devices.find((d) => d.id === devices.selectedId) ?? devices.devices[0];
  const others = devices.devices.filter((d) => d.id !== current?.id);
  const host = current ? new URL(current.relay).host : "";
  const isResidentCurrent = !!current && current.id === devices.selectedId && resident.isResident;
  const hostVersion =
    current && devices.desktop?.computerId === current.id ? devices.desktop.version : undefined;
  const hostIsolationHint =
    resident.isolationAvailable === true
      ? t("thisHostIsolationOn")
      : resident.isolationAvailable === false
        ? t("thisHostIsolationOff")
        : t("thisHostIsolationUnknown");
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <TabHeader title={t("devices")} tab="devices" />
      <ScrollView contentContainerStyle={{ paddingBottom: tabInset }}>
        <ErrorLine text={devices.action.error && t(devices.action.error)} />
        <ErrorLine text={notify.action.error && t(notify.action.error)} />
        {!current && (
          <ListCard>
            <View style={{ padding: 16, gap: 12 }}>
              <Text style={[type.emptyTitle, { color: colors.text }]}>{t("pairTitle")}</Text>
              <Text style={[type.caption, { color: colors.text2 }]}>{t("pairHint")}</Text>
              <Button
                size="lg"
                title={t("pairScan")}
                variant="prim"
                icon="qr"
                onPress={() => router.push("/pair")}
              />
            </View>
          </ListCard>
        )}
        {current && (
          <LinkCard
            computer={current}
            resident={isResidentCurrent}
            status={current.id === devices.selectedId ? devices.status : "offline"}
            path={devices.path}
            pathKind={devices.pathKind}
            relayReason={devices.relayReason}
            latency={current.id === devices.selectedId ? devices.latency : undefined}
            error={devices.error}
            reconnect={() => void devices.reconnect(current.id)}
            busy={devices.action.busy}
            reconnecting={devices.reconnecting}
            lastSeen={current.id === devices.selectedId ? devices.lastSeen : undefined}
          />
        )}
        {isResidentCurrent && (
          <>
            <SectionTitle title={t("residentHostSection")} />
            <ListCard>
              {resident.setupNeeded && (
                <>
                  <SettingRow
                    icon="key"
                    tint="amber"
                    title={t("hostSetupTitle")}
                    hint={t("thisHostSetupNeeded")}
                    hintTone="warn"
                    onPress={() => router.push("/host-setup")}
                  />
                  <Separator />
                </>
              )}
              <SettingRow
                icon="server"
                tint="violet"
                title={t("thisHostTitle")}
                hint={
                  hostVersion
                    ? t("thisHostSummary", { version: hostVersion, isolation: hostIsolationHint })
                    : hostIsolationHint
                }
                hintTone={resident.isolationAvailable === false ? "warn" : undefined}
                onPress={() => router.push("/host")}
              />
            </ListCard>
          </>
        )}
        {current && battery.notice && (
          <ListCard style={{ marginTop: 10 }}>
            <SettingRow
              icon="warning"
              tint="amber"
              title={t(
                battery.notice === "restricted"
                  ? "batteryRestrictedTitle"
                  : "batteryOptimizedTitle",
              )}
              hint={t(
                battery.notice === "restricted" ? "batteryRestrictedHint" : "batteryOptimizedHint",
              )}
              right={<Button title={t("batteryOpen")} onPress={battery.open} />}
            />
          </ListCard>
        )}
        {current && (
          <>
            <SectionTitle title={t("otherComputers")} />
            <ListCard>
              {others.map((computer, index) => (
                <View key={computer.id}>
                  {index > 0 && <Separator />}
                  <SettingRow
                    icon="laptop"
                    tint="gray"
                    title={computer.name}
                    hint={new URL(computer.relay).host}
                    right={
                      <Button
                        title={t("connect")}
                        disabled={devices.action.busy}
                        onPress={() => void devices.select(computer.id)}
                      />
                    }
                  />
                </View>
              ))}
              {others.length > 0 && <Separator />}
              <SettingRow
                icon="qr"
                tint="violet"
                title={t("pairAnotherComputer")}
                hint={t("pairAnotherComputerHint")}
                onPress={() => router.push("/pair")}
              />
            </ListCard>
          </>
        )}
        {current && (
          <>
            <SectionTitle title={t("capabilitiesSection")} />
            <ListCard>
              <SettingRow
                icon="puzzle"
                tint="blue"
                title={t("endpointsTitle")}
                hint={t("endpointsEntryHint")}
                onPress={() => router.push("/endpoint-capabilities")}
              />
              <Separator />
              <AddRunnerRow />
              <Separator />
              <SettingRow
                icon="camera"
                tint="pink"
                title={t("phoneDataTitle")}
                hint={t("phoneDataEntryHint")}
                onPress={() => router.push("/phone-data")}
              />
              <Separator />
              <SettingRow
                icon="message"
                tint="teal"
                title={t("offlineEntryTitle")}
                hint={t("offlineEntryHint")}
                onPress={() => router.push("/offline")}
              />
            </ListCard>
          </>
        )}
        <NotifyCard resident={isResidentCurrent} />
        <DisplaySettings />
        {current && <DiagnosticsCard />}
        <SectionTitle title={shared("settings.judgment")} />
        <ListCard>
          <SettingRow
            title={shared("settings.judgment")}
            icon="lock"
            tint="violet"
            onPress={() => router.push("/settings/judgment")}
          />
        </ListCard>
        <SectionTitle title={t("connectionSection")} />
        <ListCard>
          {current && devices.canKeepConnected && (
            <>
              <SettingRow
                icon="link"
                tint="violet"
                title={t("keepConnected")}
                hint={t("keepConnectedHint")}
                right={
                  <Switch
                    label={t("keepConnected")}
                    value={devices.keepConnected}
                    disabled={devices.action.busy}
                    onValueChange={(value) => void devices.setKeepConnected(value)}
                  />
                }
              />
              <Separator />
            </>
          )}
          {current && (
            <>
              <SettingRow
                icon="globe"
                tint="gray"
                title={t("devicePrivacy")}
                hint={privacyOpen ? t("relayHint", { host }) : undefined}
                chevron={false}
                onPress={() => setPrivacyOpen(!privacyOpen)}
              />
              <Separator />
            </>
          )}
          <SettingRow
            icon="hand"
            tint="green"
            title={t("scopeTitle")}
            hint={t(isResidentCurrent ? "scopeHintResident" : "scopeHint")}
          />
          {current && (
            <>
              <Separator />
              <SettingRow
                title={t("unpair")}
                titleTone="danger"
                chevron={false}
                disabled={devices.action.busy}
                onPress={() => devices.setRemoving(current.id)}
              />
            </>
          )}
        </ListCard>
        {Platform.OS === "android" && (
          <ListCard style={{ marginTop: 10 }}>
            <SettingRow
              icon="download"
              title={t("updateCheck")}
              hint={
                androidUpdate.checking
                  ? t("updateChecking")
                  : androidUpdate.feedback === "current"
                    ? t("updateUpToDate")
                    : androidUpdate.feedback === "failed"
                      ? t("updateCheckFailed")
                      : undefined
              }
              chevron={false}
              hintTone={androidUpdate.feedback === "failed" ? "warn" : undefined}
              disabled={androidUpdate.checkDisabled}
              onPress={() => void androidUpdate.check()}
            />
          </ListCard>
        )}
        <AndroidUpdateCard update={androidUpdate} />
        {/* A count would only grow with every reload of the same list; the fact is what matters. */}
        {devices.skipped > 0 && <FootNote text={t("skippedItems")} />}
        <FootNote
          text={[
            t("devicesFoot"),
            t(isResidentCurrent ? "versionFooterResident" : "versionFooter", {
              phone: Constants.expoConfig?.version ?? "",
              desktop: hostVersion ?? "",
            }),
          ].join("\n")}
        />
      </ScrollView>
      <Sheet visible={!!devices.removing} onClose={() => devices.setRemoving(undefined)}>
        <SheetTitle text={t("unpairTitle")} />
        <SheetText text={t("unpairHint")} />
        <Button
          size="lg"
          variant="dangerFill"
          title={t("unpair")}
          disabled={devices.action.busy}
          onPress={() => void devices.forget()}
        />
        <Button
          size="lg"
          variant="ghost"
          title={t("cancel")}
          onPress={() => devices.setRemoving(undefined)}
        />
      </Sheet>
    </View>
  );
}
