import type { DeviceView, WorkLocationFailureSchema } from "@pibot/remote-contract";
import {
  hostPlatform,
  Overlay,
  SettingsLine,
  SettingsRow,
  useRpc,
  useSettings,
} from "@pibot/renderer-kit";
import { Button, TextField } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import type { z } from "zod";
import styles from "./remote.module.css";

type Kind = "ssh" | "wsl";
type Failure = { reason: z.infer<typeof WorkLocationFailureSchema>; fingerprint?: string };
const help = {
  login_required: "https://www.openssh.org/manual.html",
  host_changed: "https://www.openssh.org/manual.html",
};

export function WorkLocationDialog({ close, pair }: { close(): void; pair(): void }) {
  const { t } = useSettings();
  const { peer } = useRpc();
  const [kind, setKind] = useState<Kind>();
  const [local, setLocal] = useState(false);
  const [address, setAddress] = useState("");
  const [ssh, setSsh] = useState<
    { address: string; host?: string; user?: string; port?: number }[]
  >([]);
  const [wsl, setWsl] = useState<string[]>([]);
  const [stage, setStage] = useState<"checking" | "installing" | "connecting">();
  const [failure, setFailure] = useState<Failure>();
  const pending = useRef<AbortController>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    void peer
      ?.call("remote.locations.discover", {}, { signal: controller.signal, timeoutMs: 15_000 })
      .then(
        (value) => {
          setSsh(value.ssh);
          setWsl(value.wsl);
        },
        () => {
          /* Manual SSH remains available when discovery cannot read the local configuration. */
        },
      );
    return () => {
      controller.abort();
      pending.current?.abort();
    };
  }, [peer]);

  function select(next?: Kind, showLocal = false) {
    setKind(next);
    setLocal(showLocal);
    setFailure(undefined);
    setAddress(next === "wsl" ? (wsl[0] ?? "") : "");
  }

  async function connect(trust = false) {
    if (!peer || !kind || !address.trim() || pending.current) return;
    const active = new AbortController();
    pending.current = active;
    const requestId = crypto.randomUUID();
    const off = peer.on("remote.locations.progress", ({ requestId: id, stage: next }) => {
      if (id === requestId) setStage(next);
    });
    setStage("checking");
    setFailure(undefined);
    try {
      if (trust && failure?.fingerprint) {
        const result = await peer.call(
          "remote.locations.trust",
          { address, fingerprint: failure.fingerprint },
          {
            signal: active.signal,
            timeoutMs: 25_000,
          },
        );
        if (!result.ok) {
          setFailure(result);
          return;
        }
      }
      const result = await peer.call(
        "remote.locations.add",
        { kind, address, requestId },
        {
          signal: active.signal,
          timeoutMs: 9 * 60_000,
        },
      );
      if (result.ok) close();
      else setFailure(result);
    } catch {
      if (!active.signal.aborted) setFailure({ reason: "offline" });
    } finally {
      off();
      pending.current = undefined;
      setStage(undefined);
    }
  }

  const helpUrl =
    failure?.reason === "ssh_missing"
      ? hostPlatform() === "win32"
        ? "https://learn.microsoft.com/windows-server/administration/openssh/openssh_install_firstuse"
        : "https://www.openssh.org/portable.html"
      : failure && failure.reason in help
        ? help[failure.reason as keyof typeof help]
        : undefined;
  return (
    <Overlay
      title={t("remote.locations.title")}
      close={close}
      busy={!!stage}
      icon="laptop"
      tone="violet"
      footer={
        kind ? (
          <>
            <Button
              variant="secondary"
              onClick={() => (stage ? pending.current?.abort() : select())}
            >
              {t(stage ? "remote.locations.cancel" : "remote.runner.back")}
            </Button>
            <Button
              variant="primary"
              disabled={
                !address.trim() ||
                !!stage ||
                !!failure?.fingerprint ||
                failure?.reason === "host_changed"
              }
              onClick={() => void connect()}
            >
              {t(failure ? "remote.locations.retry" : "remote.locations.install")}
            </Button>
          </>
        ) : undefined
      }
    >
      {!kind && (
        <div className={styles.locationChoices}>
          <Button variant="secondary" onClick={() => select(undefined, true)}>
            {t("remote.locations.local")}
          </Button>
          {!!wsl.length && (
            <Button variant="secondary" onClick={() => select("wsl")}>
              {t("remote.locations.wsl")}
            </Button>
          )}
          <Button variant="secondary" onClick={() => select("ssh")}>
            {t("remote.locations.ssh")}
          </Button>
          <Button variant="secondary" onClick={pair}>
            {t("remote.locations.other")}
          </Button>
          {local && <SettingsLine>{t("remote.locations.localNote")}</SettingsLine>}
        </div>
      )}
      {kind === "ssh" && (
        <>
          <TextField
            label={t("remote.locations.sshAddress")}
            placeholder="user@host"
            value={address}
            disabled={!!stage}
            onChange={(event) => {
              setAddress(event.target.value);
              setFailure(undefined);
            }}
          />
          {ssh.length > 0 && (
            <label className={styles.locationSelect}>
              <span>{t("remote.locations.sshAliases")}</span>
              <select
                value={ssh.some((item) => item.address === address) ? address : ""}
                disabled={!!stage}
                onChange={(event) => {
                  setAddress(event.target.value);
                  setFailure(undefined);
                }}
              >
                <option value="">{t("remote.locations.chooseSsh")}</option>
                {ssh.map((item) => (
                  <option value={item.address} key={item.address}>
                    {item.address}
                    {item.host
                      ? ` · ${item.user ? `${item.user}@` : ""}${item.host}${item.port ? `:${item.port}` : ""}`
                      : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      {kind === "wsl" && (
        <label className={styles.locationSelect}>
          <span>{t("remote.locations.wslDistro")}</span>
          <select
            value={address}
            disabled={!!stage}
            onChange={(event) => {
              setAddress(event.target.value);
              setFailure(undefined);
            }}
          >
            {wsl.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      )}
      {stage && <SettingsLine role="status">{t(`remote.locations.stage.${stage}`)}</SettingsLine>}
      {failure && (
        <div className={styles.runnerCode} role="alert">
          <SettingsLine>{t(`remote.locations.failure.${failure.reason}`)}</SettingsLine>
          {failure.fingerprint && (
            <>
              <code>{failure.fingerprint}</code>
              <Button onClick={() => void connect(true)}>{t("remote.locations.trust")}</Button>
            </>
          )}
          {helpUrl && (
            <a href={helpUrl} target="_blank" rel="noreferrer">
              {t("remote.locations.instructions")}
            </a>
          )}
        </div>
      )}
    </Overlay>
  );
}

export function ManagedWorkLocation({ device }: { device: DeviceView }) {
  const { t, language } = useSettings();
  const { peer } = useRpc();
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure["reason"]>();
  const [removeFiles, setRemoveFiles] = useState(false);
  const location = device.workLocation;
  if (!location) return null;
  const last =
    device.lastSeenAt &&
    new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(device.lastSeenAt),
    );
  async function act(action: "connect" | "disconnect" | "remove") {
    if (!peer || busy) return;
    setBusy(true);
    setFailure(undefined);
    try {
      const result = await peer.call(
        "remote.locations.act",
        {
          id: device.id,
          action,
          ...(action === "remove" ? { removeFiles } : {}),
        },
        { timeoutMs: action === "connect" ? 9 * 60_000 : 40_000 },
      );
      if (!result.ok) setFailure(result.reason);
    } catch {
      setFailure("offline");
    } finally {
      setBusy(false);
    }
  }
  const reason = failure ?? location.failure;
  return (
    <SettingsRow
      label={device.name}
      icon="laptop"
      tone="blue"
      stacked
      note={[
        location.kind === "wsl" ? "WSL" : "SSH",
        location.platform === "darwin" ? "macOS" : "Linux",
        t(
          location.state === "connecting"
            ? "remote.locations.stage.connecting"
            : device.online
              ? "remote.online"
              : "remote.offline",
        ),
      ].join(" · ")}
    >
      <div className={styles.locationChoices}>
        {last && <SettingsLine>{t("remote.locations.last", { time: last })}</SettingsLine>}
        {device.isolation?.available === false && (
          <SettingsLine>{t("remote.locations.noIsolation")}</SettingsLine>
        )}
        {reason && (
          <SettingsLine role="alert">{t(`remote.locations.failure.${reason}`)}</SettingsLine>
        )}
        {removing ? (
          <>
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={removeFiles}
                onChange={(event) => setRemoveFiles(event.target.checked)}
              />
              {t("remote.locations.removeFiles")}
            </label>
            <div className={styles.locationActions}>
              <Button variant="secondary" disabled={busy} onClick={() => setRemoving(false)}>
                {t("remote.locations.cancel")}
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => void act("remove")}>
                {t("remote.locations.remove")}
              </Button>
            </div>
          </>
        ) : (
          <div className={styles.locationActions}>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                void act(
                  device.online || location.state === "connecting" ? "disconnect" : "connect",
                )
              }
            >
              {t(
                device.online || location.state === "connecting"
                  ? "remote.locations.disconnect"
                  : "remote.locations.reconnect",
              )}
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => setRemoving(true)}>
              {t("remote.locations.remove")}
            </Button>
          </div>
        )}
      </div>
    </SettingsRow>
  );
}
