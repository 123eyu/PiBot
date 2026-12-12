import type { ResidentBrowserStatus } from "@pibot/protocol";
import { useState } from "react";
import { View } from "react-native";
import { useLinkState, useRuntime, useText } from "../../runtime/context.tsx";
import { useAction } from "../../runtime/use-action.ts";
import { space } from "../../theme/scale.ts";
import { Button, ErrorLine, ListCard, SectionTitle, StateTag } from "../../ui/controls.tsx";
import { SettingRow } from "../../ui/rows.tsx";
import { Sheet, SheetText, SheetTitle } from "../../ui/sheet.tsx";

type T = ReturnType<typeof useText>;
// The host answers only once the download is verified and unpacked; a slow line takes a while.
const INSTALL_TIMEOUT_MS = 20 * 60_000;

const megabytes = (bytes: number) => `${Math.max(0.1, bytes / 1_000_000).toFixed(0)} MB`;

/** One plain line for the state; the reason names the fix, never a code. */
export function hostBrowserHint(t: T, status: ResidentBrowserStatus): string {
  switch (status.state) {
    case "ready": {
      const version = status.version ?? "";
      const source =
        status.source === "downloaded"
          ? t("hostBrowserSourceDownloaded", { version })
          : status.source === "operator"
            ? t("hostBrowserSourceOperator", { version })
            : t("hostBrowserSourceSystem", { version });
      return `${status.sandbox ? t("hostBrowserReady") : t("hostBrowserReadyNoSandbox")}\n${source.trim()}`;
    }
    case "needs_download":
      return status.failed ? t("hostBrowserDownloadFailed") : t("hostBrowserNeedsDownload");
    case "downloading":
      return t("hostBrowserDownloading");
    case "unavailable":
      return t(
        (
          {
            chromium_unsupported_platform: "hostBrowserReasonPlatform",
            chromium_snap_only: "hostBrowserReasonSnap",
            chromium_operator_path_invalid: "hostBrowserReasonOperatorPath",
            chromium_sandbox_unavailable: "hostBrowserReasonSandbox",
            chromium_root_needs_no_sandbox: "hostBrowserReasonRoot",
            chromium_libraries_missing: "hostBrowserReasonLibraries",
            chromium_exited: "hostBrowserReasonExited",
          } as const
        )[status.reason],
      );
  }
}

/**
 * Devices › This host: the headless Bot browser's state, and the consent card for the pinned
 * download when the host has no Chromium of its own.
 */
export function HostBrowserSection({ status }: { status: ResidentBrowserStatus }) {
  const t = useText(),
    runtime = useRuntime(),
    link = useLinkState();
  const online = link.status === "online" && !!link.peer;
  const action = useAction("host-browser-install", link.peer);
  const [confirm, setConfirm] = useState(false);
  const install = () => {
    setConfirm(false);
    void action.run(async (signal) => {
      const next = await runtime.call(
        "resident.browser.install",
        undefined,
        signal,
        INSTALL_TIMEOUT_MS,
      );
      signal.throwIfAborted();
      if (link.selectedId) runtime.setHostBrowser(link.selectedId, next);
      if (next.state !== "ready") action.setError("hostBrowserDownloadError");
    });
  };
  const downloading = status.state === "downloading" || action.busy;
  const tag = downloading ? (
    <StateTag kind="wait" label={t("hostBrowserDownloadAction")} />
  ) : undefined;
  return (
    <>
      <SectionTitle title={t("hostBrowserTitle")} />
      <ListCard>
        <SettingRow
          icon={status.state === "unavailable" ? "warning" : "globe"}
          tint={
            status.state === "ready" ? "green" : status.state === "unavailable" ? "amber" : "blue"
          }
          title={
            status.state === "unavailable"
              ? t("hostBrowserUnavailableTitle")
              : t("hostBrowserTitle")
          }
          hint={downloading ? t("hostBrowserDownloading") : hostBrowserHint(t, status)}
          hintTone={status.state === "unavailable" ? "warn" : undefined}
          right={tag}
          chevron={false}
        />
        {status.state === "needs_download" && !downloading && (
          <View style={{ paddingHorizontal: space.page, paddingBottom: 12 }}>
            <Button
              variant="prim"
              title={t("hostBrowserDownloadAction")}
              disabled={!online}
              onPress={() => setConfirm(true)}
            />
          </View>
        )}
        <ErrorLine text={action.error ? t(action.error) : undefined} />
      </ListCard>
      <Sheet visible={confirm} onClose={() => setConfirm(false)}>
        {status.state === "needs_download" && (
          <>
            <SheetTitle text={t("hostBrowserSheetTitle")} />
            <SheetText
              text={t("hostBrowserSheetBody", {
                version: status.version,
                size: megabytes(status.bytes),
              })}
            />
            <Button
              size="lg"
              variant="prim"
              title={t("hostBrowserSheetConfirm")}
              disabled={!online || action.busy}
              onPress={install}
            />
            <Button
              size="lg"
              variant="ghost"
              title={t("cancel")}
              onPress={() => setConfirm(false)}
            />
          </>
        )}
      </Sheet>
    </>
  );
}
