import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { View } from "react-native";
import { useRuntime, useText } from "../../runtime/context.tsx";
import { useColors } from "../../theme/use-theme.ts";
import { useToast } from "../../ui/toast.tsx";

/**
 * `pibot-mobile://shortcut-result?token=…&status=ok|error|cancel`, opened by Apple Shortcuts
 * via x-callback-url: validates the one-time token, delivers the outcome to the waiting request,
 * and returns straight to the previous screen (or to the Shortcuts add page when missing).
 */
export function ShortcutResultLink() {
  const params = useLocalSearchParams(),
    runtime = useRuntime(),
    router = useRouter(),
    toast = useToast(),
    t = useText(),
    colors = useColors();
  const handled = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: each callback URL is consumed once.
  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    const bridge = runtime.phone.iosShortcuts;
    void (
      bridge
        ? bridge.deliverCallback({ ...params })
        : Promise.resolve({ outcome: "rejected" as const })
    )
      .catch(() => ({ outcome: "rejected" as const }))
      .then((result) => {
        if (result.outcome === "missing_shortcut") {
          toast(t("iosShortcutMissingToast"));
          router.replace(`/ios-shortcuts?missing=${encodeURIComponent(result.action)}`);
          return;
        }
        if (result.outcome === "ok") toast(t("iosShortcutDoneToast"));
        else if (result.outcome === "cancelled") toast(t("iosShortcutCancelledToast"));
        else if (result.outcome === "error") toast(t("iosShortcutFailedToast"));
        else toast(t("iosShortcutCallbackRejected"));
        if (router.canGoBack()) router.back();
        else router.replace("/");
      });
  }, []);
  return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
}
