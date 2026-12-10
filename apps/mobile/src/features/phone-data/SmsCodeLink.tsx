import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef } from "react";
import { View } from "react-native";
import type { MobileKey } from "../../i18n/messages.ts";
import { useRuntime, useText } from "../../runtime/context.tsx";
import { useColors } from "../../theme/use-theme.ts";
import { useToast } from "../../ui/toast.tsx";
import type { SmsLinkOutcome } from "./sms-shortcut.ts";

const NOTICE: Record<SmsLinkOutcome | "unsupported", MobileKey> = {
  delivered: "smsCodeDelivered",
  held: "smsCodeHeld",
  tested: "smsCodeTested",
  invalid: "smsCodeInvalid",
  unsupported: "smsCodeUnsupported",
};

/**
 * `pibot-mobile://sms-code?code=…&sender=…`, opened by the owner's Shortcuts automation: hands
 * the code to the inbox, says in one line what happened, and goes straight back. Nothing on
 * this page shows or keeps the code.
 */
export function SmsCodeLink() {
  const params = useLocalSearchParams(),
    runtime = useRuntime(),
    router = useRouter(),
    toast = useToast(),
    t = useText(),
    colors = useColors();
  // One link is one delivery, even when the effect runs twice.
  const handled = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the link is read once, on arrival.
  useEffect(() => {
    if (handled.current) return;
    handled.current = true;
    const inbox = runtime.phone.smsShortcut;
    void (inbox ? inbox.deliver({ ...params }) : Promise.resolve("unsupported" as const))
      .catch(() => "invalid" as const)
      .then((outcome) => {
        toast(t(NOTICE[outcome]));
        if (router.canGoBack()) router.back();
        else router.replace("/");
      });
  }, []);
  return <View style={{ flex: 1, backgroundColor: colors.bg }} />;
}
