import type { WeixinSignInState } from "@pibot/channels-contract";
import { NavigationContext, Overlay, SettingsLine, useRpc, useSettings } from "@pibot/renderer-kit";
import { Button, TextField } from "@pibot/ui";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import styles from "./channels.module.css";
import { platformVisual } from "./platforms.ts";
import { QrCode } from "./QrCode.tsx";

const ASK_MS = 1000;

/** Signing in by scanning: nothing contacts WeChat before the person asks for a code. */
export function WeixinSignIn({ onClose }: { onClose(): void }) {
  const { t, language } = useSettings();
  const { peer } = useRpc();
  const navigation = useContext(NavigationContext);
  const visual = platformVisual("weixin");
  const platform = t("channels.platform.weixin");
  const [state, setState] = useState<WeixinSignInState>();
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [pin, setPin] = useState("");
  const closed = useRef(false);

  const id = state?.id;
  const over = state?.step === "connected" || state?.step === "ended";

  const cancel = useCallback(
    (attempt: string) => {
      void peer?.call("channels.weixin.signIn.cancel", { id: attempt }).catch(() => {
        // It ends by itself once nobody asks for its state.
      });
    },
    [peer],
  );

  // The attempt lives as long as this page: what the phone confirms later counts for nothing.
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
    };
  }, []);
  useEffect(() => {
    if (!id) return;
    return () => cancel(id);
  }, [id, cancel]);

  useEffect(() => {
    if (!peer || !id || over) return;
    let timer: ReturnType<typeof setTimeout>;
    let active = true;
    const ask = async () => {
      try {
        const next = await peer.call("channels.weixin.signIn.state", { id });
        if (active) setState(next);
      } catch {
        if (active) setFailed(true);
        return;
      }
      if (active) timer = setTimeout(() => void ask(), ASK_MS);
    };
    timer = setTimeout(() => void ask(), ASK_MS);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [peer, id, over]);

  const start = async () => {
    if (!peer) return;
    setStarting(true);
    setFailed(false);
    setPin("");
    try {
      const next = await peer.call("channels.weixin.signIn", { disclosureAccepted: true });
      if (closed.current) cancel(next.id);
      else setState(next);
    } catch {
      setFailed(true);
    } finally {
      setStarting(false);
    }
  };

  const sendPin = async () => {
    if (!peer || !id || !/^\d{1,12}$/.test(pin)) return;
    const digits = pin;
    setPin("");
    try {
      setState(await peer.call("channels.weixin.signIn.pin", { id, pin: digits }));
    } catch {
      // The state asked for every second says what holds now.
    }
  };

  const step = failed ? "ended" : state?.step;
  const reason = state?.reason ?? "unavailable";

  const footer = (
    <div className={styles.footerRow}>
      {step !== "connected" && (
        <Button variant="secondary" onClick={onClose}>
          {t("channels.cancel")}
        </Button>
      )}
      {(!step || step === "ended") && (
        <Button variant="primary" disabled={starting || !peer} onClick={() => void start()}>
          {t(step ? "channels.weixin.again" : "channels.weixin.start")}
        </Button>
      )}
      {step === "connected" && (
        <div className={styles.footerActions}>
          <Button variant="primary" onClick={onClose}>
            {t("channels.done")}
          </Button>
        </div>
      )}
    </div>
  );

  return (
    <Overlay
      title={t("channels.wizard.title", { platform })}
      titleIcon={
        <span className={styles.platformTile} data-tone={visual.tone} aria-hidden="true">
          {language === "zh" ? visual.letterZh : visual.letterEn}
        </span>
      }
      tone={visual.tone}
      close={onClose}
      footer={footer}
    >
      <div className={styles.wizardBody}>
        {!step && (
          <div className={styles.disclosureBox}>
            <h2 className={styles.stepTitle}>{t("channels.weixin.aboutTitle")}</h2>
            <p className={styles.stepText}>{t("channels.weixin.aboutServers")}</p>
            <p className={styles.stepText}>{t("channels.weixin.aboutTerms")}</p>
            <p className={styles.stepText}>{t("channels.weixin.aboutScope")}</p>
            <p className={styles.stepText}>
              <strong>{t("channels.weixin.aboutOldVersion")}</strong>
            </p>
          </div>
        )}

        {step && step !== "connected" && step !== "ended" && (
          <>
            <h2 className={styles.stepTitle}>{t("channels.weixin.codeTitle")}</h2>
            {(step === "waiting" || step === "scanned") && state?.qr && (
              <QrCode
                content={state.qr}
                label={t("channels.weixin.codeLabel")}
                failed={t("channels.weixin.codeFailed")}
              />
            )}
            {step === "waiting" && state?.renewed && (
              <SettingsLine role="status">{t("channels.weixin.renewed")}</SettingsLine>
            )}
            <p className={styles.stepText} role="status">
              {t(`channels.weixin.${step}`)}
            </p>
            {step === "pin" && (
              <form
                className={styles.fieldGroup}
                onSubmit={(event) => {
                  event.preventDefault();
                  void sendPin();
                }}
              >
                <TextField
                  label={t("channels.weixin.pinLabel")}
                  value={pin}
                  inputMode="numeric"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 12))}
                />
                {state?.pinWrong && (
                  <SettingsLine role="alert" tone="danger">
                    {t("channels.weixin.pinWrong")}
                  </SettingsLine>
                )}
                <Button variant="primary" type="submit" disabled={!pin}>
                  {t("channels.weixin.pinSend")}
                </Button>
              </form>
            )}
          </>
        )}

        {step === "ended" && (
          <SettingsLine
            role="alert"
            tone="danger"
            action={
              !failed && reason === "unavailable" && navigation ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    onClose();
                    navigation.openSettings("general", "network-proxy");
                  }}
                >
                  {t("channels.openProxy")}
                </Button>
              ) : undefined
            }
          >
            {t(failed ? "channels.weixin.interrupted" : `channels.weixin.ended.${reason}`)}
          </SettingsLine>
        )}

        {step === "connected" && (
          <>
            <h2 className={styles.stepTitle}>{t("channels.connectedSuccess", { platform })}</h2>
            <p className={styles.stepText}>{t("channels.weixin.connectedNext")}</p>
          </>
        )}
      </div>
    </Overlay>
  );
}
