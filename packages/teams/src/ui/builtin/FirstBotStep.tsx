// Keep the welcome choice usable after a role is installed from the full browser.
import {
  type BuiltinPlan,
  type BuiltinRoleView,
  type MethodResults,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import { useAction, useRpc, useSettings, useT } from "@pibot/renderer-kit";
import { Button, Chip, Icon, OneLineText } from "@pibot/ui";
import {
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import styles from "./builtin.module.css";
import { RoleBrowser, RoleCard } from "./RolePicker.tsx";
import {
  builtinError,
  permissionItems,
  RoleAvatar,
  roleTone,
  useBuiltinCatalog,
} from "./shared.tsx";

// Four high-utility starter roles shown in a 2×2 grid on Welcome Step 3.
const RECOMMENDED = ["data-analyst", "copywriter", "researcher", "social-media"];

export interface FirstBotHandle {
  /** False when the step has nothing to go back to and the wizard should leave it. */
  back(): boolean;
  next(): void;
}
export interface FirstBotHelperSummary {
  name: string;
  roleName: string;
  avatar: BuiltinRoleView["avatar"];
}
export interface FirstBotStatus {
  stage: "pick" | "more";
  busy: boolean;
  ready: boolean;
  skipped: boolean;
  helper?: FirstBotHelperSummary;
}

/**
 * The welcome wizard's Helper Bot step. Its primary button lives in the wizard footer (through
 * `ref`) and directly names the selected helper (e.g. "Invite Sam").
 */
export function FirstBotStep({
  ref,
  initialRole,
  initialSkipped = false,
  onRole,
  onStatus,
  onFinish,
}: {
  ref: Ref<FirstBotHandle>;
  /** The role picked on an earlier visit, so Back from a later step keeps it selected. */
  initialRole?: string;
  initialSkipped?: boolean;
  onRole?(roleId: string | undefined, skipped: boolean): void;
  onStatus(status: FirstBotStatus): void;
  onFinish(result: MethodResults["builtin.create"] | null, helper?: FirstBotHelperSummary): void;
}) {
  const t = useT();
  const { language } = useSettings();
  const id = useId();
  const { peer } = useRpc();
  const { catalog, error, reload } = useBuiltinCatalog();
  const task = useAction();
  const [stage, setStage] = useState<"pick" | "more">("pick");
  const [skipped, setSkipped] = useState(initialSkipped);
  const [selected, setSelected] = useState<string | undefined>(
    initialSkipped ? undefined : (initialRole ?? RECOMMENDED[0]),
  );
  const [customName, setCustomName] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [nameError, setNameError] = useState<string>();
  const [details, setDetails] = useState(false);
  const [plan, setPlan] = useState<{ roleId: string; value: BuiltinPlan }>();
  const [planFailed, setPlanFailed] = useState(false);

  useEffect(() => onRole?.(selected, skipped), [onRole, selected, skipped]);

  const roles = new Map(catalog?.roles.map((role) => [role.id, role]));
  const role = !skipped && selected ? roles.get(selected) : undefined;
  const totalRoles = catalog?.roles.length ?? 0;

  // A role picked from the full list joins the 2×2 cards so the choice stays in view.
  const cards = [
    ...RECOMMENDED,
    ...(selected && !RECOMMENDED.includes(selected) ? [selected] : []),
  ].flatMap((roleId) => roles.get(roleId) ?? []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the planned names follow the language.
  useEffect(() => {
    if (!peer || !selected || skipped) return;
    let active = true;
    setPlanFailed(false);
    peer
      .call("builtin.plan", { roles: [selected], reuseExisting: true })
      .then((value) => {
        if (active) setPlan({ roleId: selected, value });
      })
      .catch(() => {
        if (active) setPlanFailed(true);
      });
    return () => {
      active = false;
    };
  }, [peer, selected, skipped, language]);

  const current = plan && plan.roleId === selected ? plan.value : undefined;
  const planned = current?.bots.find((bot) => bot.roleId === selected);
  const counts = current?.counts;
  const overLimit = !!counts && counts.newBots > counts.maxBots;

  const baseName = planned?.existingBotName ?? planned?.name ?? role?.defaultBotName ?? "";
  const effectiveName = customName.trim() || baseName;
  const helperSummary = useMemo<FirstBotHelperSummary | undefined>(
    () =>
      role && !skipped
        ? { name: effectiveName || role.defaultBotName, roleName: role.name, avatar: role.avatar }
        : undefined,
    [role, skipped, effectiveName],
  );

  const ready =
    stage === "pick" &&
    !!peer &&
    !task.busy &&
    task.error !== "workspace.createUncertain" &&
    (skipped || (!!role && !role.unavailable && !!current && !overLimit));

  useLayoutEffect(
    () =>
      onStatus({
        stage,
        busy: task.busy,
        ready,
        skipped,
        helper: helperSummary,
      }),
    [onStatus, stage, task.busy, ready, skipped, helperSummary],
  );

  const next = () => {
    if (!ready || !peer) return;
    if (skipped) {
      onFinish(null, undefined);
      return;
    }
    if (!selected || !role) return;
    if (counts?.newBots === 0) {
      onFinish(null, helperSummary);
      return;
    }
    const typed = customName.trim();
    const useCustomName = Boolean(typed && typed !== role.defaultBotName);
    setNameError(undefined);
    if (useCustomName) {
      void task
        .run(async () => {
          try {
            return await peer.call(
              "builtin.createBot",
              { roleId: selected, name: typed },
              { timeoutMs: 180_000 },
            );
          } catch (err) {
            if (err instanceof RpcError && err.code === RpcErrorCodes.botNameTaken) {
              setNameError(t("workspace.nameTaken", { name: typed }));
              return undefined;
            }
            throw err;
          }
        }, builtinError)
        .then((result) => {
          if (result) {
            onFinish(
              { botIds: [result.bot.id], groupIds: [], reusedBotIds: [] },
              { name: result.bot.name, roleName: role.name, avatar: role.avatar },
            );
          }
        });
      return;
    }
    void task
      .run(
        () =>
          peer.call(
            "builtin.create",
            { roles: [selected], reuseExisting: true, source: "profession" },
            { timeoutMs: 180_000 },
          ),
        builtinError,
      )
      .then((result) => {
        if (result) onFinish(result, helperSummary);
      });
  };

  useImperativeHandle(ref, () => ({
    back: () => {
      if (stage === "pick") return false;
      setStage("pick");
      return true;
    },
    next,
  }));

  const pick = (roleId: string) => {
    setSkipped(false);
    setSelected(roleId);
    setCustomName("");
    setRenaming(false);
    setNameError(undefined);
    setDetails(false);
  };

  const status = (
    <>
      {error && (
        <p role="alert" className={styles.error}>
          {t("builtin.role.loadFailed")}
        </p>
      )}
      {!catalog && !error && <p role="status">{t("common.loading")}</p>}
    </>
  );

  if (stage === "more") {
    return (
      <section className={styles.stack} aria-labelledby={`${id}-more`}>
        <div className={styles.moreHeader}>
          <button
            type="button"
            className={styles.backLink}
            disabled={task.busy}
            onClick={() => setStage("pick")}
          >
            <Icon name="back" size={14} />
            <span>{t("common.back")}</span>
          </button>
          <h2 id={`${id}-more`} className={styles.heading}>
            {t("builtin.role.title")}
          </h2>
        </div>
        {status}
        <RoleBrowser
          roles={catalog?.roles ?? []}
          loaded={!!catalog}
          onInstalled={reload}
          selected={selected}
          onPick={(value) => {
            pick(value.id);
            setStage("pick");
          }}
        />
      </section>
    );
  }

  const permissions = role ? permissionItems(role, t) : [];

  return (
    <section className={styles.stack} aria-label={t("builtin.firstBot.title")}>
      {status}
      <div className={styles.helperGrid}>
        {cards.map((card) => (
          <RoleCard
            key={card.id}
            role={card}
            pressed={!skipped && selected === card.id}
            disabled={task.busy}
            onPick={(value) => pick(value.id)}
          />
        ))}
      </div>

      {role && !skipped && (
        <section className={styles.helperSummary} style={roleTone(role)} aria-live="polite">
          <div className={styles.row}>
            <RoleAvatar role={role} size={24} />
            {renaming ? (
              <form
                className={styles.inlineRenameForm}
                onSubmit={(event) => {
                  event.preventDefault();
                  setRenaming(false);
                }}
              >
                <input
                  className={styles.inlineRenameInput}
                  maxLength={200}
                  value={customName}
                  placeholder={baseName}
                  aria-label={t("builtin.role.name")}
                  onChange={(event) => {
                    setCustomName(event.currentTarget.value);
                    setNameError(undefined);
                  }}
                />
                <Button type="submit" variant="pill">
                  <OneLineText>{t("builtin.firstBot.renameDone")}</OneLineText>
                </Button>
              </form>
            ) : (
              <span className={styles.helperSummaryText}>
                <span>
                  {planned?.existingBotName
                    ? t("builtin.preview.reuse", { name: planned.existingBotName })
                    : t("builtin.firstBot.summary", { name: effectiveName })}
                </span>
                {!planned?.existingBotName && (
                  <>
                    {" · "}
                    <button
                      type="button"
                      className={styles.inlineLink}
                      disabled={task.busy}
                      onClick={() => {
                        setCustomName(effectiveName);
                        setRenaming(true);
                      }}
                    >
                      {t("builtin.firstBot.rename")}
                    </button>
                  </>
                )}
                {" · "}
                <button
                  type="button"
                  className={styles.inlineLink}
                  aria-expanded={details}
                  onClick={() => setDetails((v) => !v)}
                >
                  {t(details ? "builtin.firstBot.hideDetails" : "builtin.firstBot.showDetails")}
                  {!details && " ›"}
                </button>
              </span>
            )}
          </div>
          {nameError && (
            <span role="alert" className={styles.error}>
              {nameError}
            </span>
          )}
          {details && (
            <div className={styles.helperDetails}>
              <span className={styles.note}>{role.summary}</span>
              {role.skills.length > 0 && (
                <span className={styles.note}>
                  {t("builtin.role.skillList", {
                    names: role.skills.map((s) => s.name).join(" · "),
                  })}
                </span>
              )}
              {permissions.length ? (
                <span className={styles.chips}>
                  {permissions.map((item) => (
                    <Chip key={item.line} tone={item.tone}>
                      {item.line}
                    </Chip>
                  ))}
                </span>
              ) : (
                <span className={styles.note}>{t("builtin.role.noPermissions")}</span>
              )}
            </div>
          )}
          {planFailed && (
            <span role="alert" className={styles.error}>
              {t("builtin.role.loadFailed")}
            </span>
          )}
          {overLimit && counts && (
            <span className={styles.warn}>
              {t("builtin.preview.overLimit", {
                maxGroups: counts.maxGroups,
                maxBots: counts.maxBots,
                groups: counts.groups,
                bots: counts.newBots,
              })}
            </span>
          )}
        </section>
      )}

      {skipped && (
        <div className={styles.helperSummary} role="status" aria-live="polite">
          <div className={styles.row}>
            <Icon name="info" size={16} />
            <span className={styles.helperSummaryText}>{t("builtin.firstBot.skippedBanner")}</span>
          </div>
        </div>
      )}

      {catalog && (
        <div className={styles.helperLinks}>
          <button
            type="button"
            className={styles.inlineLink}
            disabled={task.busy}
            onClick={() => setStage("more")}
          >
            {t("builtin.firstBot.more", { count: totalRoles })}
          </button>
          <button
            type="button"
            className={styles.inlineLink}
            disabled={task.busy}
            onClick={() => {
              setSkipped(true);
              setDetails(false);
              setRenaming(false);
            }}
          >
            {t("builtin.firstBot.skip")}
          </button>
        </div>
      )}

      {task.error && (
        <p role="alert" className={styles.error}>
          {t(task.error)}
        </p>
      )}
    </section>
  );
}
