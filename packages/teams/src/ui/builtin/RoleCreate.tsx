import {
  type Bot,
  type BuiltinRoleView,
  type ModelInfo,
  RpcError,
  RpcErrorCodes,
} from "@pibot/protocol";
import {
  hostPlatform,
  modelDisplayName,
  useAction,
  useComboboxText,
  useModelOptions,
  useRpc,
  useSettings,
  useT,
} from "@pibot/renderer-kit";
import { Button, Combobox, Icon, IconTile, OneLineText } from "@pibot/ui";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import styles from "./builtin.module.css";
import {
  parseNormLines,
  plainPermissionSummary,
  RoleNormsSubPage,
  RolePermissionsSubPage,
  RoleSkillsSubPage,
} from "./RoleSubPages.tsx";
import { builtinError, RoleAvatar, roleTone, useBuiltinCatalog } from "./shared.tsx";

type SubPage = "main" | "permissions" | "skills" | "norms";

/**
 * Second step of "New Bot": role confirmation with editable name, selectable starter prompts,
 * model switcher, and drill-down sub-pages for permissions, skills, and norms inside the same dialog.
 */
export function RoleCreate({
  role: picked,
  onBack,
  onCreated,
  onEditPermissions,
}: {
  role: BuiltinRoleView;
  onBack(): void;
  onCreated(bot: Bot, starterPrompt?: string): void;
  onEditPermissions?(): void;
}) {
  const t = useT();
  const id = useId();
  const { peer } = useRpc();
  const comboboxText = useComboboxText();
  const { catalog } = useBuiltinCatalog();
  const role = catalog?.roles.find((item) => item.id === picked.id) ?? picked;
  const { settings, language } = useSettings();
  const defaults = settings?.defaultModel;

  const [models, setModels] = useState<ModelInfo[]>([]);
  const [pickedModel, setPickedModel] = useState<string>("");
  const [modelPickerOpen, setModelPickerOpen] = useState(false);

  useEffect(() => {
    if (!peer) return;
    const abort = new AbortController();
    void peer
      .call("models.list", { availableOnly: true }, { signal: abort.signal, timeoutMs: 10_000 })
      .then(
        (list) => {
          if (!abort.signal.aborted) {
            setModels(list.filter((entry) => entry.input.includes("text")));
          }
        },
        () => {
          // Role stays creatable using the brain's default model if catalog read fails.
        },
      );
    return () => abort.abort();
  }, [peer]);

  const defaultValue = defaults ? JSON.stringify([defaults.provider, defaults.id]) : "";
  const effectiveModelValue = pickedModel || defaultValue;
  const activeModel = models.find(
    (entry) => JSON.stringify([entry.provider, entry.id]) === effectiveModelValue,
  );
  const modelOptions = useModelOptions(models, [], false);

  const task = useAction();
  const [name, setName] = useState(picked.defaultBotName);
  const [nameError, setNameError] = useState<string>();
  const [selectedStarter, setSelectedStarter] = useState<string>();
  const [subPage, setSubPage] = useState<SubPage>("main");

  const permRowRef = useRef<HTMLButtonElement>(null);
  const skillsRowRef = useRef<HTMLButtonElement>(null);
  const normsRowRef = useRef<HTMLButtonElement>(null);
  const returnToRef = useRef<SubPage | undefined>(undefined);

  const goBackFromSub = useCallback(() => {
    const origin = returnToRef.current;
    setSubPage("main");
    requestAnimationFrame(() => {
      if (origin === "permissions") permRowRef.current?.focus();
      else if (origin === "skills") skillsRowRef.current?.focus();
      else if (origin === "norms") normsRowRef.current?.focus();
    });
  }, []);

  // Sub-pages intercept Escape and ⌘[/Ctrl+[ so they step back one level instead of closing the dialog.
  useEffect(() => {
    if (subPage === "main") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" || ((event.metaKey || event.ctrlKey) && event.key === "[")) {
        event.preventDefault();
        event.stopPropagation();
        goBackFromSub();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [subPage, goBackFromSub]);

  const openSubPage = (next: Exclude<SubPage, "main">) => {
    returnToRef.current = next;
    setSubPage(next);
  };

  if (subPage === "permissions") {
    return (
      <RolePermissionsSubPage
        target={role}
        backLabel={role.name}
        onBack={goBackFromSub}
        onEditPermissions={onEditPermissions}
      />
    );
  }
  if (subPage === "skills") {
    return <RoleSkillsSubPage role={role} backLabel={role.name} onBack={goBackFromSub} />;
  }
  if (subPage === "norms") {
    return <RoleNormsSubPage role={role} backLabel={role.name} onBack={goBackFromSub} />;
  }

  const normLines = parseNormLines(role.norms);
  const permSummary = plainPermissionSummary(role, t, hostPlatform());
  const skillsSummary = role.skills.length
    ? role.skills.map((skill) => skill.name).join(language === "zh" ? "、" : ", ")
    : t("builtin.role.noSkills");
  const modelLabel =
    role.botCategory === "image"
      ? t("builtin.role.imageModel")
      : activeModel
        ? effectiveModelValue === defaultValue
          ? t("builtin.role.modelDefaultTag", { model: modelDisplayName(activeModel.name) })
          : modelDisplayName(activeModel.name)
        : defaults
          ? t("builtin.role.modelDefaultTag", { model: t("builtin.role.defaultLabel") })
          : t("builtin.role.noModel");

  const create = () => {
    if (!peer || role.unavailable) return;
    const typed = name.trim();
    setNameError(undefined);
    void task
      .run(async () => {
        try {
          const created = await peer.call(
            "builtin.createBot",
            {
              roleId: role.id,
              ...(typed && typed !== role.defaultBotName ? { name: typed } : {}),
            },
            { timeoutMs: 120_000 },
          );
          if (
            role.botCategory !== "image" &&
            pickedModel &&
            pickedModel !== defaultValue &&
            activeModel
          ) {
            await peer
              .call("bots.update", {
                botId: created.bot.id,
                modelProvider: activeModel.provider,
                modelId: activeModel.id,
              })
              .catch(() => {
                // Bot is already created; model can still be switched in profile.
              });
          }
          return created;
        } catch (error) {
          if (error instanceof RpcError && error.code === RpcErrorCodes.botNameTaken) {
            setNameError(t("workspace.nameTaken", { name: typed }));
            return undefined;
          }
          throw error;
        }
      }, builtinError)
      .then((result) => {
        if (result) onCreated(result.bot, selectedStarter);
      });
  };

  return (
    <form
      className={`${styles.stack} ${styles.confirmForm}`}
      style={roleTone(role)}
      aria-labelledby={`${id}-title`}
      onSubmit={(event) => {
        event.preventDefault();
        create();
      }}
    >
      <div className={styles.subHeader}>
        <button type="button" className={styles.backLink} disabled={task.busy} onClick={onBack}>
          <Icon name="back" size={14} />
          <OneLineText>{t("builtin.role.back")}</OneLineText>
        </button>
        <h2 id={`${id}-title`} className={styles.subTitle}>
          {role.name}
        </h2>
        <span className={styles.subSpacer} aria-hidden="true" />
      </div>

      <div className={styles.confirmHero}>
        <RoleAvatar role={role} size={52} />
        <div className={styles.nameFieldWrap}>
          <label htmlFor={`${id}-name`} className={styles.smallLabel}>
            {t("builtin.role.name")}
          </label>
          <div className={styles.nameInputBox} data-invalid={Boolean(nameError) || undefined}>
            <input
              id={`${id}-name`}
              className={styles.nameInput}
              required
              maxLength={200}
              value={name}
              disabled={task.busy}
              aria-invalid={!!nameError || undefined}
              aria-describedby={nameError ? `${id}-name-error` : undefined}
              onChange={(event) => {
                setName(event.currentTarget.value);
                setNameError(undefined);
              }}
            />
            <span className={styles.nameHint}>{t("builtin.role.renameHint")}</span>
          </div>
        </div>
      </div>

      {nameError && (
        <p id={`${id}-name-error`} role="alert" className={styles.error}>
          {nameError}
        </p>
      )}

      <p className={styles.note}>{role.summary}</p>

      {role.quickPrompts.length > 0 && (
        <div className={styles.starterSection}>
          <h3 className={styles.permSectionTitle}>{t("builtin.role.quickPrompts")}</h3>
          <div className={styles.starterList}>
            {role.quickPrompts.map((prompt) => {
              const active = selectedStarter === prompt;
              return (
                <button
                  key={prompt}
                  type="button"
                  className={styles.starterRow}
                  aria-pressed={active}
                  disabled={task.busy}
                  onClick={() => setSelectedStarter(active ? undefined : prompt)}
                >
                  <Icon name="message" size={14} className={styles.starterRowIcon} />
                  <span>{prompt}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className={styles.groupedCard}>
        <div className={styles.settingRow}>
          <IconTile icon="key" tone="blue" size="sm" />
          <span className={styles.settingRowText}>
            <strong>{t("builtin.role.modelRowLabel")}</strong>
            <span>{modelLabel}</span>
          </span>
          {role.botCategory !== "image" && modelOptions.length > 0 && (
            <Button
              variant="secondary"
              className={styles.rowActionBtn}
              disabled={task.busy}
              aria-expanded={modelPickerOpen}
              onClick={() => setModelPickerOpen((v) => !v)}
            >
              <OneLineText>{t("builtin.role.modelChange")}</OneLineText>
              <Icon name="chevron" size={12} />
            </Button>
          )}
        </div>
        {modelPickerOpen && modelOptions.length > 0 && (
          <div className={styles.inlineModelPicker}>
            <Combobox
              {...comboboxText}
              label={t("builtin.role.modelRowLabel")}
              placeholder={t("setup.chooseModel")}
              options={modelOptions}
              value={effectiveModelValue}
              disabled={task.busy}
              onValueChange={(next) => {
                setPickedModel(next);
                setModelPickerOpen(false);
              }}
            />
          </div>
        )}

        <button
          ref={permRowRef}
          type="button"
          className={styles.settingLinkRow}
          disabled={task.busy}
          onClick={() => openSubPage("permissions")}
        >
          <IconTile icon="shield" tone="teal" size="sm" />
          <span className={styles.settingRowText}>
            <strong>{t("builtin.role.permissions")}</strong>
            <span>{permSummary}</span>
          </span>
          <Icon name="chevronRight" size={15} className={styles.rowChevron} />
        </button>

        <button
          ref={skillsRowRef}
          type="button"
          className={styles.settingLinkRow}
          disabled={task.busy}
          onClick={() => openSubPage("skills")}
        >
          <IconTile icon="star" tone="violet" size="sm" />
          <span className={styles.settingRowText}>
            <strong>
              {role.skills.length
                ? t("builtin.role.skills", { count: role.skills.length })
                : t("builtin.role.noSkills")}
            </strong>
            <span>{skillsSummary}</span>
          </span>
          <Icon name="chevronRight" size={15} className={styles.rowChevron} />
        </button>

        <button
          ref={normsRowRef}
          type="button"
          className={styles.settingLinkRow}
          disabled={task.busy}
          onClick={() => openSubPage("norms")}
        >
          <IconTile icon="plan" tone="amber" size="sm" />
          <span className={styles.settingRowText}>
            <strong>{t("builtin.role.normsCount", { count: normLines.length })}</strong>
            <span>{normLines[0] ?? t("builtin.profile.emptyNorms")}</span>
          </span>
          <Icon name="chevronRight" size={15} className={styles.rowChevron} />
        </button>
      </div>

      {role.visionWarning && <p className={styles.warn}>{t("builtin.role.visionWarning")}</p>}
      {role.unavailable && <p className={styles.warn}>{t("builtin.role.unavailable")}</p>}
      {task.error && (
        <p role="alert" className={styles.error}>
          {t(task.error)}
        </p>
      )}

      <div className={styles.confirmFooter}>
        <span className={styles.note}>{t("builtin.role.extraLater")}</span>
        <Button
          type="submit"
          className={styles.darkPrimaryBtn}
          loading={task.busy}
          disabled={!peer || !name.trim() || !!role.unavailable}
        >
          <OneLineText>{t("builtin.role.create")}</OneLineText>
        </Button>
      </div>
    </form>
  );
}
