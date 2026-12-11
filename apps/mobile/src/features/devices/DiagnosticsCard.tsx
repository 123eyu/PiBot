import { useCallback, useEffect, useState } from "react";
import { AppState, Text, View } from "react-native";
import { useLinkState, useRuntime, useText } from "../../runtime/context.tsx";
import type { MobileDiagnosticsSummary } from "../../runtime/open-metrics.ts";
import { type } from "../../theme/scale.ts";
import { useColors } from "../../theme/use-theme.ts";
import { Button, ListCard, SectionTitle, Separator } from "../../ui/controls.tsx";
import { SettingRow } from "../../ui/rows.tsx";
import { useToast } from "../../ui/toast.tsx";
import { exportDiagnosticsLog } from "./diagnostics-export.ts";

function formatDurationMs(ms: number | null, t: ReturnType<typeof useText>) {
  if (ms === null) return t("diagNoData");
  if (ms < 1000) return t("diagMs", { ms });
  return t("diagSec", { sec: (ms / 1000).toFixed(1) });
}

/**
 * Local-only on-device diagnostics summary: recent open → readable / open → usable timings,
 * 24-hour disconnect count, average recovery time, and a redacted diagnostic log export.
 */
export function DiagnosticsCard() {
  const runtime = useRuntime(),
    mobile = useLinkState(),
    colors = useColors(),
    t = useText(),
    toast = useToast();
  const [summary, setSummary] = useState<MobileDiagnosticsSummary>();
  const [exporting, setExporting] = useState(false);

  const reload = useCallback(() => {
    void runtime
      .diagnosticsSummary()
      .then(setSummary)
      .catch(() => undefined);
  }, [runtime]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload summary whenever link status or selected computer changes.
  useEffect(() => {
    reload();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") reload();
    });
    return () => sub.remove();
  }, [reload, mobile.status, mobile.selectedId]);

  const onExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const latest = await runtime.diagnosticsSummary();
      setSummary(latest);
      const outcome = await exportDiagnosticsLog(latest);
      toast(t(outcome === "copied" ? "diagExportCopied" : "diagExportDone"));
    } catch {
      toast(t("diagExportFailed"));
    } finally {
      setExporting(false);
    }
  };

  const openUsable = summary?.open.lastUsableMs ?? null;
  const openReadable = summary?.open.lastReadableMs ?? null;
  const disconnects = summary?.disconnects ?? 0;
  const avgReconnect = summary?.link.avgReconnectMs ?? null;

  return (
    <>
      <SectionTitle title={t("diagSection")} />
      <ListCard>
        <SettingRow
          icon="clock"
          tint="blue"
          title={t("diagOpenUsable")}
          hint={t("diagOpenReadableHint", {
            readable: formatDurationMs(openReadable, t),
          })}
          right={
            <Text style={[type.caption, { color: colors.text, fontVariant: ["tabular-nums"] }]}>
              {formatDurationMs(openUsable, t)}
            </Text>
          }
        />
        <Separator />
        <SettingRow
          icon="link"
          tint="amber"
          title={t("diagDisconnects")}
          hint={t("diagRecoveryHint", {
            avg: formatDurationMs(avgReconnect, t),
          })}
          right={
            <Text style={[type.caption, { color: colors.text, fontVariant: ["tabular-nums"] }]}>
              {t("diagCount", { count: disconnects })}
            </Text>
          }
        />
        <Separator />
        <SettingRow
          icon="share"
          tint="gray"
          title={t("diagExportTitle")}
          hint={t("diagExportHint")}
          right={
            <Button
              title={t("diagExportButton")}
              disabled={exporting}
              onPress={() => void onExport()}
            />
          }
        />
      </ListCard>
      <View style={{ paddingHorizontal: 20, paddingTop: 6 }}>
        <Text style={[type.caption, { color: colors.text2 }]}>{t("diagLocalOnly")}</Text>
      </View>
    </>
  );
}
