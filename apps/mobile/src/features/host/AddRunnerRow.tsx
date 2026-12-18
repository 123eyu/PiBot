import type { MethodResults } from "@pibot/protocol";
import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useLinkState, useRuntime, useText } from "../../runtime/context.tsx";
import { useAction } from "../../runtime/use-action.ts";
import { radius, type } from "../../theme/scale.ts";
import { monoFont, useColors } from "../../theme/use-theme.ts";
import { Button, ErrorLine } from "../../ui/controls.tsx";
import { SettingRow } from "../../ui/rows.tsx";
import { Sheet, SheetText, SheetTitle } from "../../ui/sheet.tsx";
import { useToast } from "../../ui/toast.tsx";

type PairCode = MethodResults["devices.pairStart"];

const PAIR_START_TIMEOUT_MS = 65_000;

function remainingSeconds(expiresAt: string) {
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - Date.now()) / 1000));
}

/**
 * Setting row and two-step sheet (explicit confirmation, then one-time runner code) for pairing
 * a runner to the currently selected host from a paired phone.
 */
export function AddRunnerRow() {
  const colors = useColors(),
    t = useText(),
    toast = useToast(),
    runtime = useRuntime(),
    link = useLinkState();
  const online = link.status === "online" && !!link.peer;
  const action = useAction("add-runner-pair", link.peer);
  const [open, setOpen] = useState(false);
  const [pair, setPair] = useState<PairCode>();
  const [secondsLeft, setSecondsLeft] = useState(0);

  useEffect(() => {
    if (!open || !pair) return;
    setSecondsLeft(remainingSeconds(pair.expiresAt));
    const timer = setInterval(() => {
      setSecondsLeft(remainingSeconds(pair.expiresAt));
    }, 1000);
    return () => clearInterval(timer);
  }, [open, pair]);

  const close = () => {
    setOpen(false);
    setPair(undefined);
    action.setError(undefined);
  };

  const startPairing = () => {
    void action.run(async (signal) => {
      try {
        const result = await runtime.call(
          "devices.pairStart",
          { kind: "runner" },
          signal,
          PAIR_START_TIMEOUT_MS,
        );
        signal.throwIfAborted();
        setPair(result);
        setSecondsLeft(remainingSeconds(result.expiresAt));
      } catch (error) {
        if (signal.aborted) return;
        action.setError("addRunnerError");
        void error;
      }
    });
  };

  const copyCode = async () => {
    if (!pair) return;
    try {
      await Clipboard.setStringAsync(pair.payload);
      toast(t("addRunnerCopied"));
    } catch {
      // Clipboard can refuse on locked work profiles; the code box stays selectable.
      toast(t("failed"));
    }
  };

  const expired = !!pair && secondsLeft <= 0;

  return (
    <>
      <SettingRow
        icon="laptop"
        tint="blue"
        title={t("addRunnerTitle")}
        hint={online ? t("addRunnerHint") : t("addRunnerOffline")}
        disabled={!online}
        onPress={() => {
          setPair(undefined);
          action.setError(undefined);
          setOpen(true);
        }}
      />
      <Sheet visible={open} onClose={close}>
        {!pair ? (
          <>
            <SheetTitle text={t("addRunnerConfirmTitle")} />
            <SheetText text={t("addRunnerConfirmBody")} />
            <ErrorLine text={action.error ? t(action.error) : undefined} />
            <Button
              size="lg"
              variant="prim"
              title={action.busy ? t("addRunnerCreating") : t("addRunnerCreate")}
              disabled={!online || action.busy}
              onPress={startPairing}
            />
            <Button size="lg" variant="ghost" title={t("cancel")} onPress={close} />
          </>
        ) : (
          <>
            <SheetTitle text={t("addRunnerCodeTitle")} />
            <View
              style={{
                padding: 12,
                borderRadius: radius.card,
                backgroundColor: colors.bg,
                borderWidth: 1,
                borderColor: colors.b2,
                gap: 6,
              }}
            >
              <Text
                selectable
                style={[
                  type.body,
                  {
                    fontFamily: monoFont,
                    color: expired ? colors.text2 : colors.text,
                  },
                ]}
              >
                {pair.payload}
              </Text>
              <Text style={[type.caption, { color: expired ? colors.warn : colors.text2 }]}>
                {expired ? t("addRunnerExpired") : t("addRunnerExpires", { seconds: secondsLeft })}
              </Text>
            </View>
            <SheetText text={t("addRunnerCodeHint")} />
            <ErrorLine text={action.error ? t(action.error) : undefined} />
            <Button
              size="lg"
              variant="prim"
              title={t("addRunnerCopy")}
              disabled={expired}
              onPress={() => void copyCode()}
            />
            <Button
              size="lg"
              title={action.busy ? t("addRunnerCreating") : t("addRunnerNewCode")}
              disabled={!online || action.busy}
              onPress={startPairing}
            />
            <Button size="lg" variant="ghost" title={t("addRunnerDone")} onPress={close} />
          </>
        )}
      </Sheet>
    </>
  );
}
