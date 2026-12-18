import { useRouter } from "expo-router";
import { ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useMobileSelector, useResidentHost, useText } from "../../runtime/context.tsx";
import { space } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import {
  Banner,
  EmptyState,
  ListCard,
  SectionTitle,
  Separator,
  StateTag,
} from "../../ui/controls.tsx";
import { NavBar, OfflineBanner } from "../../ui/headers.tsx";
import { SettingRow } from "../../ui/rows.tsx";
import { AddRunnerRow } from "./AddRunnerRow.tsx";
import { HostBrowserSection } from "./HostBrowserSection.tsx";

/** Devices › This host (resident hosts only): status, models/keys, external agents, and limits. */
export function ResidentHostScreen() {
  const colors = useColors(),
    t = useText(),
    router = useRouter(),
    insets = useSafeAreaInsets(),
    resident = useResidentHost(),
    mobile = useMobileSelector((s) => ({
      status: s.status,
      devices: s.devices,
      selectedId: s.selectedId,
      desktop: s.desktop,
    }));
  const current = mobile.devices.find((d) => d.id === mobile.selectedId);
  const version =
    current && mobile.desktop?.computerId === current.id ? mobile.desktop.version : undefined;
  const online = mobile.status === "online";

  if (!current || !resident.isResident) {
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <NavBar title={t("thisHostTitle")} tint="violet" onBack={() => router.back()} />
        <EmptyState icon="server" title={t("thisHostTitle")} />
      </View>
    );
  }

  const isolationTag =
    resident.isolationAvailable === true ? (
      <StateTag kind="done" label={t("thisHostIsolationOn")} />
    ) : resident.isolationAvailable === false ? (
      <StateTag kind="wait" label={t("thisHostIsolationOff")} />
    ) : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <NavBar
        title={current.name}
        subtitle={t("residentHostBadge")}
        tint="violet"
        onBack={() => router.back()}
      />
      <ScrollView contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 16 }}>
        {!online && (
          <View style={{ marginHorizontal: space.page, marginTop: 10 }}>
            <OfflineBanner text={t("hostSetupOffline")} />
          </View>
        )}
        {resident.setupNeeded && (
          <View style={{ marginHorizontal: space.page, marginTop: 10 }}>
            <Banner
              tone="warn"
              icon="warning"
              text={t("hostSetupBanner")}
              action={{
                title: t("hostSetupBannerAction"),
                onPress: () => router.push("/host-setup"),
              }}
            />
          </View>
        )}

        <SectionTitle title={t("thisHostTitle")} />
        <ListCard>
          <SettingRow
            icon="server"
            tint="violet"
            title={t("thisHostVersionLabel")}
            hint={version ?? t("thisHostVersionUnknown")}
          />
          <Separator />
          <SettingRow
            icon={resident.isolationAvailable === false ? "warning" : "lock"}
            tint={resident.isolationAvailable === false ? "amber" : "green"}
            title={t("thisHostIsolationLabel")}
            hint={
              resident.isolationAvailable === false
                ? t("thisHostIsolationOffHint")
                : resident.isolationAvailable === true
                  ? t("thisHostIsolationOn")
                  : t("thisHostIsolationUnknown")
            }
            hintTone={resident.isolationAvailable === false ? "warn" : undefined}
            right={isolationTag}
          />
        </ListCard>

        <SectionTitle title={t("residentHostSection")} />
        <ListCard>
          <SettingRow
            icon="key"
            tint="blue"
            title={t("hostModelsTitle")}
            hint={resident.setupNeeded ? t("thisHostSetupNeeded") : t("hostModelsHint")}
            hintTone={resident.setupNeeded ? "warn" : undefined}
            onPress={() =>
              router.push(resident.setupNeeded ? "/host-setup" : "/host-setup?mode=manage")
            }
          />
          <Separator />
          <SettingRow
            icon="terminal"
            tint="teal"
            title={t("hostAgentsTitle")}
            hint={t("hostAgentsHint")}
            onPress={() => router.push("/host-agents")}
          />
          <Separator />
          <AddRunnerRow />
        </ListCard>

        {resident.browser && <HostBrowserSection status={resident.browser} />}

        <SectionTitle title={t("thisHostUnsupportedSection")} />
        <ListCard>
          <SettingRow
            icon="info"
            tint="gray"
            title={t("thisHostUnsupportedTitle")}
            hint={
              resident.browser ? t("thisHostUnsupportedNoteBrowser") : t("thisHostUnsupportedNote")
            }
          />
        </ListCard>
      </ScrollView>
    </View>
  );
}
