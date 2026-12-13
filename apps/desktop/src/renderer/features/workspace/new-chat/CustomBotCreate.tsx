import { modelDisplayName, useNavigation, useT } from "@pibot/renderer-kit";
import { RolePermissionsSubPage } from "@pibot/teams/ui";
import { Avatar, Button, Icon, OneLineText, Switch } from "@pibot/ui";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { ImageModelFields } from "../profile/ImageModelFields.tsx";
import { ModelFields } from "../profile/ModelFields.tsx";
import { VideoModelFields } from "../profile/VideoModelFields.tsx";
import styles from "./new-chat.module.css";
import type { NewBotState } from "./use-new-bot.ts";

type CustomSubPage = "main" | "permissions" | "persona";

/**
 * Confirmation page for "Create from description": mirrors the role confirmation layout,
 * replaces the old text/image radio split with the "It mainly generates images" toggle,
 * and opens permissions and persona/norms as in-dialog sub-pages.
 */
export function CustomBotCreate({
  state,
  id,
  description,
  onClose,
}: {
  state: NewBotState;
  id: string;
  description: RefObject<HTMLTextAreaElement | null>;
  onClose(): void;
}) {
  const t = useT();
  const { openSettings } = useNavigation();
  const [subPage, setSubPage] = useState<CustomSubPage>("main");
  const [modelOpen, setModelOpen] = useState(false);

  const permRowRef = useRef<HTMLButtonElement>(null);
  const personaRowRef = useRef<HTMLButtonElement>(null);
  const returnToRef = useRef<CustomSubPage | undefined>(undefined);

  const goBackFromSub = useCallback(() => {
    const origin = returnToRef.current;
    setSubPage("main");
    requestAnimationFrame(() => {
      if (origin === "permissions") permRowRef.current?.focus();
      else if (origin === "persona") personaRowRef.current?.focus();
    });
  }, []);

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

  const openSubPage = (next: Exclude<CustomSubPage, "main">) => {
    returnToRef.current = next;
    setSubPage(next);
  };

  if (subPage === "permissions") {
    return (
      <RolePermissionsSubPage
        target="custom"
        backLabel={t("builtin.custom.byDescriptionTitle")}
        onBack={goBackFromSub}
        onEditPermissions={() => {
          onClose();
          openSettings("permissions");
        }}
      />
    );
  }

  if (subPage === "persona") {
    return (
      <div className={styles.customSubPage}>
        <div className={styles.customHeader}>
          <button type="button" className={styles.backLinkBtn} onClick={goBackFromSub}>
            <Icon name="back" size={14} />
            <OneLineText>{t("builtin.custom.byDescriptionTitle")}</OneLineText>
          </button>
          <h2 className={styles.customTitle}>{t("builtin.custom.personaNormsRowTitle")}</h2>
          <span className={styles.customSpacer} aria-hidden="true" />
        </div>
        <div className={styles.personaFields}>
          <label htmlFor={`${id}-persona`} className={styles.fieldLabel}>
            {t("workspace.persona")}
          </label>
          <textarea
            id={`${id}-persona`}
            className={styles.description}
            rows={5}
            maxLength={100000}
            value={state.persona}
            disabled={state.task.busy}
            placeholder={t("builtin.custom.personaHint")}
            onChange={(event) => state.setPersona(event.currentTarget.value)}
          />
          <label htmlFor={`${id}-norms`} className={styles.fieldLabel}>
            {t("builtin.profile.norms")}
          </label>
          <textarea
            id={`${id}-norms`}
            className={styles.description}
            rows={5}
            maxLength={20000}
            value={state.norms}
            disabled={state.task.busy}
            placeholder={t("builtin.custom.normsHint")}
            onChange={(event) => state.setNorms(event.currentTarget.value)}
          />
        </div>
      </div>
    );
  }

  const isImage = state.category === "image";
  const selected = isImage ? state.selectedImageModel : state.selectedModel;
  const blocked = state.uncertain
    ? "workspace.createUncertain"
    : !state.description.trim()
      ? "workspace.jobRequired"
      : !selected
        ? "models.selectModel"
        : undefined;

  const modelName = selected ? modelDisplayName(selected.name) : t("models.selectModel");
  const videoSummary = state.videoChoice
    ? t("builtin.custom.videoSummarySet", { model: state.videoChoice.id })
    : t("builtin.custom.videoSummaryNone");

  const mentionsMixedImage =
    !isImage &&
    /(配图|画图|插图|封面|image|draw|illustrat)/i.test(state.description) &&
    /(笔记|文章|写|文案|运营|write|post|copy|article)/i.test(state.description);

  const videoField = (
    <VideoModelFields
      catalog={state.videos}
      value={state.videoChoice}
      change={(value) => state.setVideoChoice(value ?? undefined)}
      disabled={state.task.busy}
    />
  );

  return (
    <form
      id={id}
      className={styles.createForm}
      aria-label={t("workspace.create")}
      onSubmit={(event) => {
        event.preventDefault();
        state.createBot();
      }}
    >
      <div className={styles.customHeader}>
        <button
          type="button"
          className={styles.backLinkBtn}
          disabled={state.task.busy}
          onClick={() => state.setRole(undefined)}
        >
          <Icon name="back" size={14} />
          <OneLineText>{t("workspace.newBot")}</OneLineText>
        </button>
        <h2 className={styles.customTitle}>{t("builtin.custom.byDescriptionTitle")}</h2>
        <span className={styles.customSpacer} aria-hidden="true" />
      </div>

      <div className={styles.customHero}>
        <div className={styles.avatarPreview}>
          <Avatar
            shape={state.appearance.avatarShape}
            color={state.appearance.avatarColor}
            size={52}
            label={state.name || t("workspace.create")}
          />
          <button
            type="button"
            className={styles.avatarEditBadge}
            title={t("workspace.rerollAvatar")}
            aria-label={t("workspace.rerollAvatar")}
            disabled={state.task.busy}
            onClick={state.reroll}
          >
            <Icon name="edit" size={11} />
          </button>
        </div>
        <div
          className={styles.customNameBox}
          data-invalid={state.task.error === "builtin.custom.nameTaken" || undefined}
        >
          <input
            id={`${id}-name`}
            className={styles.customNameInput}
            maxLength={200}
            value={state.name}
            disabled={state.task.busy}
            aria-label={t("builtin.custom.name")}
            placeholder={t("builtin.custom.nameHint")}
            aria-invalid={state.task.error === "builtin.custom.nameTaken" || undefined}
            onChange={(event) => state.setName(event.currentTarget.value)}
          />
          <span className={styles.customNameHint}>{t("builtin.custom.nameAutoHint")}</span>
        </div>
      </div>

      <div className={styles.whatBox}>
        <label htmlFor={`${id}-job`} className={styles.whatLabel}>
          {t("builtin.custom.whatItDoes")}
        </label>
        <textarea
          ref={description}
          id={`${id}-job`}
          className={styles.whatInput}
          required
          rows={2}
          maxLength={4000}
          value={state.description}
          disabled={state.task.busy}
          placeholder={t("workspace.jobExample")}
          onChange={(event) => state.setDescription(event.currentTarget.value)}
        />
      </div>

      <div className={styles.customGroupCard}>
        <div className={styles.customSettingRow}>
          <span className={styles.customSettingText}>
            <strong>{t("builtin.role.modelRowLabel")}</strong>
            <span>
              {modelName}
              {!isImage && state.videos.models.length > 0 ? ` · ${videoSummary}` : ""}
            </span>
          </span>
          <Button
            variant="secondary"
            className={styles.changeBtn}
            disabled={state.task.busy}
            aria-expanded={modelOpen}
            onClick={() => setModelOpen((v) => !v)}
          >
            <OneLineText>{t("builtin.role.modelChange")}</OneLineText>
            <Icon name="chevron" size={12} />
          </Button>
        </div>

        {(modelOpen || (isImage && !selected)) && (
          <div className={styles.inlineModelBox}>
            {isImage ? (
              <>
                {state.images.models.length > 0 ? (
                  <ImageModelFields
                    models={state.images.models}
                    providers={state.catalog.providers}
                    value={state.imageChoice}
                    change={state.setImageChoice}
                    disabled={state.task.busy || state.images.loading || state.images.error}
                    uncertain={state.images.loading || state.images.error}
                    hasMore={state.images.hasMore}
                    more={state.images.more}
                  >
                    {videoField}
                  </ImageModelFields>
                ) : (
                  <div className={styles.noImageRow}>
                    <span className={styles.hint}>{t("builtin.role.unavailable")}</span>
                    <button
                      type="button"
                      className={styles.inlineAccentLink}
                      onClick={() => {
                        onClose();
                        openSettings("models");
                      }}
                    >
                      {`${t("builtin.custom.imageModelConfigure")} ›`}
                    </button>
                  </div>
                )}
                {state.images.error && (
                  <p role="alert" className={styles.error}>
                    {t("workspace.failed")}{" "}
                    <Button variant="ghost" onClick={state.images.reload}>
                      {t("common.retry")}
                    </Button>
                  </p>
                )}
              </>
            ) : (
              <>
                <ModelFields
                  {...state.catalog}
                  creation
                  value={state.value}
                  thinking={state.thinking}
                  disabled={state.task.busy || state.catalog.loading}
                  change={state.changeModel}
                />
                {videoField}
              </>
            )}
          </div>
        )}

        <div className={styles.customSettingRow}>
          <span className={styles.customSettingText}>
            <strong>{t("builtin.custom.mainImageTitle")}</strong>
            <span className={styles.wrapSub}>
              {t(
                mentionsMixedImage
                  ? "builtin.custom.mainImageMixedHint"
                  : "builtin.custom.mainImageHint",
              )}
            </span>
          </span>
          <Switch
            label={t("builtin.custom.mainImageTitle")}
            checked={isImage}
            disabled={state.task.busy}
            onCheckedChange={(checked) => state.setCategory(checked ? "image" : "chat")}
          />
        </div>

        <button
          ref={permRowRef}
          type="button"
          className={styles.customLinkRow}
          disabled={state.task.busy}
          onClick={() => openSubPage("permissions")}
        >
          <span className={styles.customSettingText}>
            <strong>{t("builtin.role.permissions")}</strong>
            <span>{t("builtin.custom.canDoSummary")}</span>
          </span>
          <Icon name="chevronRight" size={15} className={styles.chevronMuted} />
        </button>

        {isImage ? (
          <div className={styles.customSettingRow}>
            <span className={styles.customSettingText}>
              <span className={styles.wrapSub}>{t("builtin.custom.imageHint")}</span>
            </span>
          </div>
        ) : (
          <button
            ref={personaRowRef}
            type="button"
            className={styles.customLinkRow}
            disabled={state.task.busy}
            onClick={() => openSubPage("persona")}
          >
            <span className={styles.customSettingText}>
              <strong>{t("builtin.custom.personaNormsRowTitle")}</strong>
              <span>
                {state.persona.trim() || state.norms.trim()
                  ? t("builtin.custom.personaNormsFilled")
                  : t("builtin.custom.personaNormsEmpty")}
              </span>
            </span>
            <Icon name="chevronRight" size={15} className={styles.chevronMuted} />
          </button>
        )}
      </div>

      <div className={styles.customConfirmFooter}>
        <div className={styles.customFooterLeft}>
          {state.suggestedRole ? (
            <span className={styles.hint}>
              {t("builtin.custom.suggestRoleLead")}{" "}
              <button
                type="button"
                className={styles.inlineAccentLink}
                disabled={state.task.busy}
                onClick={() => state.setRole(state.suggestedRole)}
              >
                {t("builtin.custom.suggestRoleLink", { role: state.suggestedRole.name })}
              </button>
            </span>
          ) : blocked ? (
            <span className={styles.hint}>{t(blocked)}</span>
          ) : null}
        </div>
        <Button
          type="submit"
          className={styles.darkCreateBtn}
          loading={state.task.busy}
          disabled={Boolean(blocked)}
        >
          <OneLineText>{t("builtin.role.create")}</OneLineText>
        </Button>
      </div>
    </form>
  );
}
