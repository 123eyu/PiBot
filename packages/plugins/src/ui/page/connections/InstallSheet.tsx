import type { TranslationKey } from "@pibot/i18n";
import { pickLocalized } from "@pibot/i18n";
import {
  type Connector,
  type ConnectorAccess,
  type ConnectorCatalogEntry,
  ConnectorFailureCodeSchema,
  RpcError,
} from "@pibot/plugins-contract/full";
import {
  hostPlatform,
  type Peer,
  useNavigation,
  useRpc,
  useSettings,
  useWorkspace,
} from "@pibot/renderer-kit";
import { Button, Icon, OneLineText } from "@pibot/ui";
import { useEffect, useId, useRef, useState } from "react";
import { connectorError } from "../../shell/remote.ts";
import { ConnectorAccessEditor } from "../ConnectorAccessEditor.tsx";
import { ConnectorPanel } from "../ConnectorPanel.tsx";
import { AbilityChoice } from "./AbilityChoice.tsx";
import { AppTile } from "./AppTile.tsx";
import { appLine, askedActions, secretFields } from "./app-words.ts";
import styles from "./connections.module.css";
import { DrawerField, SecretInput } from "./DrawerParts.tsx";
import { writes } from "./families.ts";
import { Permissions } from "./LibraryPermissions.tsx";
import library from "./library.module.css";

type Step = "review" | "key" | "who" | "done";
// The host waits for Windows' own confirmation; the UI must outlive that wait.
const START_MS = 660_000;

const INSTALL_ERRORS: Record<string, TranslationKey> = {
  connector_catalog_archive_mismatch: "connections.library.installError.archive_mismatch",
  connector_catalog_package_mismatch: "connections.library.installError.package_mismatch",
  connector_catalog_consent_changed: "connections.library.installError.consent_changed",
  connector_catalog_revoked: "connections.library.installError.revoked",
  connector_application_duplicated: "connections.library.installError.duplicated",
};

function installError(error: unknown): TranslationKey {
  if (error instanceof RpcError && Object.hasOwn(INSTALL_ERRORS, error.message))
    return INSTALL_ERRORS[error.message] as TranslationKey;
  return "connections.library.installError.generic";
}

const running = (row: Connector) =>
  row.enabled && (row.status === "ready" || row.status === "idle");

/** The installed app's one connection, read fresh: every step moves its revision on. */
async function connectionOf(peer: Peer, installationId: string, signal: AbortSignal) {
  const { items } = await peer.call("connectors.list", { installationId, limit: 1 }, { signal });
  if (!items[0]) throw new Error("connector_missing");
  return items[0];
}

/** An enable in flight answers with its outcome; a stopped wait leaves the app as it is. */
async function settled(peer: Peer, installationId: string, signal: AbortSignal) {
  for (;;) {
    const row = await connectionOf(peer, installationId, signal);
    if (row.status !== "starting" && !(row.enabled && row.status === "disabled")) return row;
    await new Promise((resolve) => setTimeout(resolve, 600));
    signal.throwIfAborted();
  }
}

/**
 * Installing one library app from start to first use, in one panel: what it can do, its key, who
 * can use it, then something to ask. Closing after the install leaves the app installed; without
 * its key it stays off, and Apps offers to carry on from the same step.
 */
export function InstallSheet({
  entry,
  resume,
  auto,
  finished,
  close,
  openDetails,
}: {
  entry: ConnectorCatalogEntry;
  /** An app already installed whose setup was left unfinished: opens at its key. */
  resume?: string;
  /** The person already chose this version and it may do nothing new: install without asking. */
  auto?: boolean;
  /** Something about the installed apps changed; the page re-reads its lists. */
  finished(): void;
  close(): void;
  openDetails(installationId: string): void;
}) {
  const { t, language } = useSettings();
  const { peer } = useRpc();
  const { bots } = useWorkspace();
  const navigation = useNavigation();
  const inputId = useId();
  const local = (value: { zh: string; en: string }) => pickLocalized(value, language);
  const name = local(entry.family?.name ?? entry.name);
  const { fix } = entry;
  const update = entry.state === "update" || !!fix;
  const secrets = secretFields(entry);
  // A replacement keeps the settings the app had, so only what is new has to be filled in.
  const added = fix ? (entry.changes?.addedCredentials ?? []) : undefined;
  const fields = entry.permissions.credentials.filter(
    (field) => !field.optional && (!added || added.includes(field.key)),
  );
  const [step, setStep] = useState<Step>(resume ? "key" : "review");
  const [installationId, setInstallationId] = useState(resume);
  const [values, setValues] = useState<Record<string, string>>({});
  const [access, setAccess] = useState<ConnectorAccess>();
  const abilities = entry.family?.abilities ?? [];
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set(abilities.filter((item) => !writes(entry, item)).map((item) => item.id)),
  );
  // Only a first setup chooses here: an app that has run before keeps what the person set since.
  const [first, setFirst] = useState(!resume && !update);
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState<string>();
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    lifetime.current = new AbortController();
    return () => lifetime.current.abort();
  }, []);
  useEffect(() => {
    if (!peer || !resume) return;
    const abort = new AbortController();
    void connectionOf(peer, resume, abort.signal)
      .then((row) =>
        peer.call("connectors.tools", { id: row.id, limit: 1 }, { signal: abort.signal }),
      )
      .then(({ items }) => setFirst(!items.length))
      // Unknown means nothing is changed on the person's behalf.
      .catch(() => undefined);
    return () => abort.abort();
  }, [peer, resume]);

  const run = async (
    work: (peer: Peer, signal: AbortSignal) => Promise<void>,
    installing = false,
  ) => {
    if (!peer || busy) return;
    const { signal } = lifetime.current;
    setBusy(true);
    setError(undefined);
    try {
      await work(peer, AbortSignal.any([signal, AbortSignal.timeout(START_MS)]));
    } catch (caught) {
      if (!signal.aborted)
        setError(installing ? t(installError(caught), { name }) : t(connectorError(caught)));
    } finally {
      if (!signal.aborted) {
        setBusy(false);
        setWaiting(false);
      }
      finished();
    }
  };

  /** Turns the chosen abilities on and the others off, now that the app has listed its tools. */
  const applyChoice = async (id: string, peer: Peer, signal: AbortSignal) => {
    const wanted = new Map(
      abilities.flatMap((item) => item.tools.map((tool) => [tool, chosen.has(item.id)] as const)),
    );
    const row = await connectionOf(peer, id, signal);
    const tools: { tool: string; enabled: boolean; readOnly: boolean }[] = [];
    let cursor: string | undefined;
    do {
      const page = await peer.call(
        "connectors.tools",
        { id: row.id, cursor, limit: 50 },
        { signal },
      );
      for (const { tool, enabled, readOnly } of page.items) {
        const on = wanted.get(tool);
        if (on !== undefined && on !== enabled) tools.push({ tool, enabled: on, readOnly });
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    if (tools.length)
      await peer.call(
        "connectors.update",
        { id: row.id, expectedRevision: row.revision, tools },
        { signal },
      );
  };
  const toWho = async (id: string, peer: Peer, signal: AbortSignal) => {
    if (first) await applyChoice(id, peer, signal);
    const row = await connectionOf(peer, id, signal);
    setAccess((await peer.call("connectors.get", { id: row.id }, { signal })).access);
    setStep("who");
  };
  /** Turns the app on where the install could not: Windows asks the person first. */
  const start = async (id: string, peer: Peer, signal: AbortSignal) => {
    let row = await settled(peer, id, signal);
    if (!running(row) && !row.enabled && row.status !== "needs_setup") {
      setWaiting(hostPlatform() === "win32");
      await peer.call(
        "connectors.setEnabled",
        { id: row.id, expectedRevision: row.revision, enabled: true },
        { signal, timeoutMs: START_MS },
      );
      setWaiting(false);
      row = await settled(peer, id, signal);
    }
    return row;
  };
  const failed = (row: Connector) => {
    const code = ConnectorFailureCodeSchema.safeParse(row.statusDetailCode);
    // A key-based app has no sign-in to redo: the service turned the key down.
    if (code.success && code.data === "auth_required" && secrets.length)
      return t("connections.library.start.refused");
    return t("connections.library.start.failed", {
      reason: t(
        code.success ? `connectors.failure.${code.data}` : "connections.library.start.unknown",
      ),
    });
  };

  const install = () =>
    run(async (peer, signal) => {
      const wasOn =
        update &&
        !!entry.installationId &&
        (await connectionOf(peer, entry.installationId, signal)).enabled;
      // Sent with the install, not only set afterwards: the app may fail to start, list a tool
      // later, or be finished from another page.
      const { readTools, writeTools } = entry.permissions;
      const off = first
        ? abilities
            .flatMap((item) => (chosen.has(item.id) ? [] : item.tools))
            .filter((tool) => readTools.includes(tool) || writeTools.includes(tool))
        : undefined;
      const result = await peer.call(
        "connectorCatalog.install",
        { id: entry.id, version: entry.version, consent: entry.consent, ...(off ? { off } : {}) },
        { signal, timeoutMs: 330_000 },
      );
      setInstallationId(result.installationId);
      if (fix && fields.length) return setStep("key");
      if (fix?.resume) {
        // It was on when it was withdrawn; the person's click is what turns it back on.
        const row = await start(result.installationId, peer, signal);
        if (!running(row)) return setError(failed(row));
      }
      // Windows leaves an update off until its own question is answered; asked here, or an app that
      // was on would stay off without a word.
      if (wasOn && !(await connectionOf(peer, result.installationId, signal)).enabled) {
        const row = await start(result.installationId, peer, signal);
        if (!running(row)) return setError(failed(row));
      }
      if (update) return setStep("done");
      if (result.needsSetup) return setStep("key");
      const row = await start(result.installationId, peer, signal);
      if (running(row)) await toWho(result.installationId, peer, signal);
      else setError(failed(row));
    }, true);

  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the choice that opened this sheet.
  useEffect(() => {
    if (!auto) return;
    const timer = setTimeout(() => void install(), 0);
    return () => clearTimeout(timer);
  }, []);

  const saveKey = () =>
    run(async (peer, signal) => {
      if (!installationId) return;
      // Each save restarts the app; with two keys only the last start has both of them.
      for (const field of fields.filter((item) => item.secret)) {
        const row = await connectionOf(peer, installationId, signal);
        const { authorizationId } = await peer.call(
          "connectors.authorize",
          {
            id: row.id,
            expectedRevision: row.revision,
            token: (values[field.key] ?? "").trim(),
            tokenName: field.key,
          },
          { signal, timeoutMs: START_MS },
        );
        await peer.call(
          "connectors.waitAuthorization",
          { authorizationId },
          { signal, timeoutMs: 330_000 },
        );
      }
      // After the keys: saving plain settings first would leave the app without the ones not stored yet.
      const settings = await peer.call("plugins.settings", { installationId }, { signal });
      const plain = Object.fromEntries(
        settings.fields.flatMap((field) => {
          const value = values[field.key]?.trim();
          return value ? [[field.key, value]] : [];
        }),
      );
      if (Object.keys(plain).length)
        await peer.call(
          "plugins.updateSettings",
          { installationId, expectedRevision: settings.revision, config: plain },
          { signal, timeoutMs: START_MS },
        );
      const row = await start(installationId, peer, signal);
      if (!running(row)) return setError(failed(row));
      setValues({});
      // Who can use it was chosen before and still holds.
      if (fix) return setStep("done");
      await toWho(installationId, peer, signal);
    });

  const saveAccess = (resolve: (peer: Peer, signal: AbortSignal) => Promise<ConnectorAccess>) =>
    void run(async (peer, signal) => {
      if (!installationId) return;
      const next = await resolve(peer, signal);
      const row = await connectionOf(peer, installationId, signal);
      await peer.call(
        "connectors.update",
        { id: row.id, expectedRevision: row.revision, access: next },
        { signal },
      );
      setAccess(next);
    });

  const asked = askedActions(entry, language, t, first ? chosen : undefined);
  const choice = first && abilities.length > 0 && (
    <AbilityChoice
      entry={entry}
      chosen={chosen}
      disabled={busy}
      toggle={(id, on) =>
        setChosen((current) => {
          const next = new Set(current);
          if (on) next.add(id);
          else next.delete(id);
          return next;
        })
      }
    />
  );
  const needs = first
    ? abilities.flatMap((item) => (item.needs && chosen.has(item.id) ? [local(item.needs)] : []))
    : [];
  const steps: readonly Step[] = secrets.length ? ["review", "key", "who"] : ["review", "who"];
  const missing = fields.some((field) => !values[field.key]?.trim());
  const live = bots.filter((bot) => !bot.archivedAt);
  const firstBot =
    access?.mode === "selected"
      ? live.find((bot) => access.bots.includes(bot.id))
      : (live.find((bot) => bot.isMain) ?? live[0]);
  const keyName =
    secrets.length === 1 && secrets[0]
      ? local(secrets[0].title)
      : t("connections.library.key.generic");
  const title =
    step === "review"
      ? t(update ? "connections.library.update.title" : "connections.library.install.title", {
          name,
        })
      : step === "key"
        ? t("connections.library.key.title", { key: keyName })
        : step === "who"
          ? t("connections.panel.who")
          : t(update ? "connections.library.done.updated" : "connections.library.done.title", {
              name,
              version: entry.version,
            });
  const details = installationId && (
    <Button variant="secondary" onClick={() => openDetails(installationId)}>
      <OneLineText>{t("connections.library.start.details")}</OneLineText>
    </Button>
  );
  const footer =
    step === "review" ? (
      <>
        <Button variant="secondary" disabled={busy} onClick={close}>
          {t("common.cancel")}
        </Button>
        {installationId && error ? (
          details
        ) : (
          <Button className={styles.addButton} loading={busy} onClick={() => void install()}>
            {t(
              update ? "connections.library.update.confirm" : "connections.library.install.confirm",
            )}
          </Button>
        )}
      </>
    ) : step === "key" ? (
      <>
        {error ? (
          details
        ) : (
          <Button variant="secondary" disabled={busy} onClick={close}>
            {t("connections.library.key.later")}
          </Button>
        )}
        <Button
          className={styles.addButton}
          loading={busy}
          disabled={missing}
          onClick={() => void saveKey()}
        >
          {t("connections.library.key.save")}
        </Button>
      </>
    ) : step === "who" ? (
      <Button className={styles.addButton} disabled={busy} onClick={() => setStep("done")}>
        {t("connections.library.who.done")}
      </Button>
    ) : (
      <>
        <Button variant="secondary" onClick={close}>
          {t("connections.library.back")}
        </Button>
        {!update && firstBot && (
          <Button
            className={styles.addButton}
            onClick={() => navigation.navigate({ name: "chat", botId: firstBot.id })}
          >
            {t("connections.library.done.chat")}
          </Button>
        )}
      </>
    );
  return (
    <ConnectorPanel
      title={title}
      leading={<AppTile entry={entry} />}
      subtitle={step === "review" ? t("connections.library.reviewed") : undefined}
      close={close}
      busy={busy}
      dirty={Object.values(values).some((value) => value.trim())}
      footer={footer}
    >
      <div className={library.sheet}>
        {step !== "done" && !update && (
          <div
            className={library.steps}
            role="img"
            aria-label={t("connections.library.step", {
              step: steps.indexOf(step) + 1,
              count: steps.length,
            })}
          >
            {steps.map((item, index) => (
              <i key={item} data-on={index <= steps.indexOf(step) || undefined} />
            ))}
          </div>
        )}
        {step === "review" && (
          <>
            {update && <Changes entry={entry} />}
            {!update && entry.family && (
              <div>
                <p>{local(entry.family.way.can)}</p>
                {entry.family.way.cannot && (
                  <p className={library.muted}>{local(entry.family.way.cannot)}</p>
                )}
              </div>
            )}
            <dl className={library.can}>
              <dt>{t("connections.library.can.sees")}</dt>
              <dd>{entry.guide ? local(entry.guide.sees) : local(entry.description)}</dd>
              {asked.length > 0 && (
                <>
                  <dt>{t("connections.library.can.asks")}</dt>
                  <dd>{new Intl.ListFormat(language, { type: "conjunction" }).format(asked)}</dd>
                </>
              )}
              <dt>{t("connections.library.can.contacts")}</dt>
              <dd>{entry.permissions.networkDomains.join(language === "zh" ? "、" : ", ")}</dd>
            </dl>
            {choice}
            <p className={library.muted}>{local(entry.permissions.dataLeavesDevice)}</p>
            <details className={library.more}>
              <summary>{t("connections.library.action.details")}</summary>
              <Permissions entry={entry} />
            </details>
          </>
        )}
        {step === "key" && (
          <>
            {resume && choice}
            {entry.guide?.keyHelp && <p>{local(entry.guide.keyHelp)}</p>}
            {needs.length > 0 && (
              <section>
                <h3>{t("connections.library.abilities.needs")}</h3>
                <ul className={library.list}>
                  {needs.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </section>
            )}
            {fields.map((field) => {
              const id = `${inputId}-${field.key}`;
              const change = (value: string) =>
                setValues((current) => ({ ...current, [field.key]: value }));
              return (
                <DrawerField
                  key={field.key}
                  id={id}
                  label={local(field.title)}
                  secret={field.secret}
                  icon={field.secret ? "key" : "user"}
                >
                  {field.secret ? (
                    <SecretInput
                      id={id}
                      label={local(field.title)}
                      value={values[field.key] ?? ""}
                      disabled={busy}
                      onChange={change}
                    />
                  ) : (
                    <input
                      id={id}
                      type="text"
                      value={values[field.key] ?? ""}
                      disabled={busy}
                      autoComplete="off"
                      spellCheck={false}
                      onChange={(event) => change(event.currentTarget.value)}
                    />
                  )}
                </DrawerField>
              );
            })}
            {entry.documentationUrl && (
              <a href={entry.documentationUrl} target="_blank" rel="noreferrer">
                {t("connections.library.key.how", { key: keyName })}
              </a>
            )}
          </>
        )}
        {step === "who" && access && (
          <ConnectorAccessEditor
            access={access}
            disabled={busy || !peer}
            save={(next) => saveAccess(() => Promise.resolve(next))}
            resolveAndSave={saveAccess}
          />
        )}
        {step === "done" && fix && (
          <p>
            {t(
              fix.resume ? "connections.library.done.fixedOn" : "connections.library.done.fixedOff",
            )}
          </p>
        )}
        {step === "done" && !update && (
          <>
            {firstBot && <p>{t("connections.library.done.now", { bot: firstBot.name })}</p>}
            <p className={library.muted}>{appLine(entry, language, t)}</p>
            {first && chosen.size < abilities.length && (
              <p className={library.muted}>{t("connections.library.abilities.later")}</p>
            )}
            {entry.guide && firstBot && (
              <div className={library.try}>
                <small>{t("connections.library.done.try", { bot: firstBot.name })}</small>
                <span>
                  {t("connections.library.done.quote", { text: local(entry.guide.example) })}
                </span>
              </div>
            )}
          </>
        )}
        {waiting && (
          <p role="status" className={library.muted}>
            {t("connectors.nativeConfirmationWaiting")}
          </p>
        )}
        {error && (
          <p role="alert" className={library.problem}>
            <Icon name="warning" size={15} />
            <span>{error}</span>
          </p>
        )}
      </div>
    </ConnectorPanel>
  );
}

/** What this update could do that the installed version could not. */
function Changes({ entry }: { entry: ConnectorCatalogEntry }) {
  const { t, language } = useSettings();
  const { changes } = entry;
  const named = (tool: string) => {
    const title = entry.guide?.toolTitles[tool];
    return title ? pickLocalized(title, language) : tool;
  };
  const added = changes
    ? (
        [
          ["connections.library.update.addedDomains", changes.addedDomains],
          ["connections.library.update.addedCredentials", changes.addedCredentials],
          ["connections.library.update.addedWrites", changes.addedWriteTools.map(named)],
          ["connections.library.update.addedOutward", changes.addedOutwardTools.map(named)],
        ] as const
      ).filter(([, items]) => items.length > 0)
    : [];
  return (
    <section className={library.changes} aria-label={t("connections.library.update.changes")}>
      <h3>{t("connections.library.update.changes")}</h3>
      {added.length ? (
        <ul className={library.list}>
          {added.map(([key, items]) => (
            <li key={key}>{t(key, { items: items.join(", ") })}</li>
          ))}
        </ul>
      ) : (
        <p>{t("connections.library.update.noChanges")}</p>
      )}
      {entry.family && !!changes?.addedWriteTools.length && (
        <p>{t("connections.library.abilities.added")}</p>
      )}
    </section>
  );
}
