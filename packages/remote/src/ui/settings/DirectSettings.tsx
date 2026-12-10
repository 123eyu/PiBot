import {
  AUTO_STUN_URLS,
  DEFAULT_STUN_URL,
  type RemoteDirect,
  StunUrlSchema,
} from "@pibot/remote-contract";
import { SettingsLine, SettingsRow, useT } from "@pibot/renderer-kit";
import { Button, SegmentedControl, TextField } from "@pibot/ui";
import { useState } from "react";

const BILIBILI_STUN_URL = AUTO_STUN_URLS[1];
type StunChoice = "auto" | "cloudflare" | "bilibili" | "custom";

export function DirectSettings({
  value,
  auto,
  busy,
  commit,
  choose,
  measure,
  unanswered,
}: {
  value: RemoteDirect;
  /** The 「自动」 choice: compare the listed services and use the faster one. */
  auto: boolean;
  busy: boolean;
  /** Saves the direct mode (same network only / across networks). */
  commit(value: RemoteDirect): void;
  /** Saves one STUN choice. */
  choose(auto: boolean, value: RemoteDirect): void;
  /** One round trip per address, only when the person presses 「测速」. */
  measure(urls: string[]): Promise<{ url: string; ms: number | null }[] | undefined>;
  /** The last automatic comparison got no answer; `proxy` when a local TUN proxy was up. */
  unanswered?: "proxy" | "network";
}) {
  const t = useT();
  const known =
    value.stunUrl === DEFAULT_STUN_URL
      ? "cloudflare"
      : value.stunUrl === BILIBILI_STUN_URL
        ? "bilibili"
        : "custom";
  const [customOpen, setCustomOpen] = useState(false);
  const [custom, setCustom] = useState(known === "custom" ? value.stunUrl : "");
  const [speeds, setSpeeds] = useState<Record<string, number | null>>();
  const [measuring, setMeasuring] = useState(false);
  const choice: StunChoice = customOpen
    ? "custom"
    : auto && value.stunUrl === DEFAULT_STUN_URL
      ? "auto"
      : known;
  const customValid = StunUrlSchema.safeParse(custom).success;
  // A speed test where nobody answered gets the same explanation as a failed automatic choice.
  const measuredNone =
    !!speeds && Object.keys(speeds).length > 0 && Object.values(speeds).every((ms) => ms === null);
  const note =
    choice === "auto" && unanswered
      ? unanswered
      : measuredNone
        ? (unanswered ?? "network")
        : undefined;
  const speed = (name: string, url: string) => {
    const ms = speeds?.[url];
    if (ms === undefined) return name;
    return `${name} · ${ms === null ? t("remote.stun.noAnswer") : t("remote.stun.ms", { ms: String(ms) })}`;
  };
  const pick = (next: StunChoice) => {
    setCustomOpen(next === "custom");
    const stun = (stunUrl: string) => ({ mode: "stun" as const, stunUrl });
    if (next === "auto") choose(true, stun(DEFAULT_STUN_URL));
    else if (next === "cloudflare") choose(false, stun(DEFAULT_STUN_URL));
    else if (next === "bilibili") choose(false, stun(BILIBILI_STUN_URL));
    // A custom address is saved once it is typed and valid (on leaving the field).
  };
  const runMeasure = async () => {
    setMeasuring(true);
    const urls: string[] = [DEFAULT_STUN_URL, BILIBILI_STUN_URL];
    if (customValid && !urls.includes(custom)) urls.push(custom);
    const results = await measure(urls);
    setMeasuring(false);
    if (results) setSpeeds(Object.fromEntries(results.map(({ url, ms }) => [url, ms])));
  };
  return (
    <>
      <SettingsRow
        icon="network"
        tone="green"
        label={t("remote.direct.mode")}
        note={t("remote.direct.scope")}
        stacked
      >
        <SegmentedControl
          label={t("remote.direct.mode")}
          value={value.mode}
          disabled={busy}
          options={[
            { value: "lan", label: t("remote.direct.lan") },
            { value: "stun", label: t("remote.direct.stun") },
          ]}
          onValueChange={(mode) =>
            commit({
              ...value,
              mode,
              stunUrl: StunUrlSchema.safeParse(value.stunUrl).success
                ? value.stunUrl
                : DEFAULT_STUN_URL,
            })
          }
        />
      </SettingsRow>
      {value.mode === "stun" && (
        <>
          <SettingsRow
            icon="network"
            tone="green"
            label={t("remote.stun.address")}
            note={t("remote.stun.disclosure")}
            stacked
          >
            <SegmentedControl
              label={t("remote.stun.address")}
              value={choice}
              disabled={busy}
              options={[
                { value: "auto", label: t("remote.stun.auto") },
                { value: "cloudflare", label: speed("Cloudflare", DEFAULT_STUN_URL) },
                { value: "bilibili", label: speed(t("remote.stun.bilibili"), BILIBILI_STUN_URL) },
                {
                  value: "custom",
                  label:
                    customValid && known === "custom"
                      ? speed(t("remote.stun.custom"), custom)
                      : t("remote.stun.custom"),
                },
              ]}
              onValueChange={pick}
            />
            <Button variant="secondary" disabled={busy || measuring} onClick={runMeasure}>
              {t(measuring ? "remote.stun.measuring" : "remote.stun.measure")}
            </Button>
          </SettingsRow>
          {note && (
            <SettingsLine role="status" tone="warn">
              {t(
                note === "proxy" ? "remote.stun.unansweredProxy" : "remote.stun.unansweredNetwork",
              )}
            </SettingsLine>
          )}
          {choice === "custom" && (
            <SettingsRow icon="edit" tone="green" label={t("remote.stun.customAddress")} stacked>
              <TextField
                label={t("remote.stun.customAddress")}
                hideLabel
                value={custom}
                placeholder="stun:stun.example.com:3478"
                maxLength={2048}
                disabled={busy}
                aria-invalid={!!custom && !customValid}
                onChange={(event) => setCustom(event.target.value)}
                onBlur={() => {
                  if (customValid && (custom !== value.stunUrl || auto))
                    choose(false, { mode: "stun", stunUrl: custom });
                }}
              />
            </SettingsRow>
          )}
          {choice === "custom" && !!custom && !customValid && (
            <SettingsLine role="alert" tone="danger">
              {t("remote.stun.invalid")}
            </SettingsLine>
          )}
        </>
      )}
    </>
  );
}
