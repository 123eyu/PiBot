import { type UserAvatarColor, UserAvatarColorSchema } from "@pibot/protocol";
import { useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import styles from "./app-menu.module.css";
import { normalizeAvatar } from "./avatar-image.ts";
import { UserAvatar } from "./UserAvatar.tsx";

export function AvatarUpload({
  image,
  color = "blue",
  changeColor,
  disabled,
  label,
  draw,
  change,
}: {
  image?: string | null;
  color?: UserAvatarColor;
  changeColor?(color: UserAvatarColor): Promise<void>;
  disabled?: boolean;
  label?: string;
  /** Draws the avatar this control edits: a Bot's own look instead of the person's. */
  draw?(image: string | null, size: number): ReactNode;
  change(image: string | null): Promise<boolean>;
}) {
  const t = useT(),
    input = useRef<HTMLInputElement>(null),
    locked = useRef(false),
    lifetime = useRef<AbortController | undefined>(undefined);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(false),
    [preview, setPreview] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  const apply = async (file?: File, confirmPreview = false) => {
    if (locked.current || disabled) return;
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return;
    locked.current = true;
    setBusy(true);
    setError(false);
    try {
      if (file) {
        const cropped = await normalizeAvatar(file, signal);
        signal.throwIfAborted();
        setPreview(cropped);
        return;
      }
      signal.throwIfAborted();
      if ((await change(confirmPreview ? (preview ?? null) : null)) === false)
        throw new Error("avatar_save_failed");
      setPreview(undefined);
    } catch {
      if (!signal.aborted) setError(true);
    } finally {
      locked.current = false;
      if (!signal.aborted) setBusy(false);
    }
  };
  const selectColor = async (next: UserAvatarColor) => {
    if (!changeColor || locked.current || disabled || color === next) return;
    locked.current = true;
    setBusy(true);
    setError(false);
    try {
      await changeColor(next);
    } catch {
      if (!lifetime.current?.signal.aborted) setError(true);
    } finally {
      locked.current = false;
      if (!lifetime.current?.signal.aborted) setBusy(false);
    }
  };
  const displayed = preview ?? image;
  const usingDefault = !displayed;
  const avatar = (size: number, shown: string | null | undefined) =>
    draw ? draw(shown ?? null, size) : <UserAvatar size={size} image={shown} color={color} />;
  return (
    <div className={styles.avatarPicker}>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        disabled={busy || disabled}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void apply(file);
        }}
      />
      <section
        className={styles.avatarPreviewStage}
        aria-label={preview ? t("appMenu.avatarPreview") : (label ?? t("appMenu.profile"))}
      >
        {avatar(88, displayed)}
      </section>
      <div className={styles.avatarChoices}>
        <button
          type="button"
          className={styles.avatarChoice}
          aria-label={t("appMenu.avatarUseDefault")}
          aria-pressed={usingDefault}
          disabled={disabled || busy}
          onClick={() => {
            if (preview) setPreview(undefined);
            else if (image) void apply();
          }}
        >
          {avatar(36, null)}
        </button>
        <button
          type="button"
          className={styles.avatarChoice}
          aria-label={t("appMenu.avatarUsePhoto")}
          aria-pressed={!usingDefault}
          disabled={disabled || busy}
          onClick={() => input.current?.click()}
        >
          {displayed ? (
            avatar(36, displayed)
          ) : (
            <span className={styles.avatarPhotoIcon}>
              <Icon name="image" size={18} />
            </span>
          )}
        </button>
      </div>
      {changeColor && (
        <fieldset aria-label={t("appMenu.avatarColor")} className={styles.avatarSwatches}>
          {UserAvatarColorSchema.options.map((option) => (
            <button
              type="button"
              key={option}
              className={styles.avatarSwatch}
              style={
                {
                  "--swatch-color": `var(--avatar-${option})`,
                  ...(option === "gray" || option === "amber"
                    ? { "--swatch-ink": "var(--avatar-ink)" }
                    : {}),
                } as CSSProperties
              }
              aria-label={t(`appMenu.avatarColor.${option}`)}
              aria-pressed={option === color}
              title={t(`appMenu.avatarColor.${option}`)}
              disabled={busy || disabled}
              onClick={() => void selectColor(option)}
            >
              {option === color && <Icon name="check" size={15} />}
            </button>
          ))}
        </fieldset>
      )}
      <p className={styles.avatarCaption}>
        {t(changeColor ? "appMenu.avatarPersonalHint" : "appMenu.avatarChoiceHint")}
      </p>
      {preview ? (
        <div className={styles.avatarActions}>
          <Button variant="ghost" disabled={busy} onClick={() => setPreview(undefined)}>
            {t("common.cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={disabled || busy}
            onClick={() => void apply(undefined, true)}
          >
            {t("appMenu.avatarSave")}
          </Button>
        </div>
      ) : (
        <div className={styles.avatarActions}>
          <Button
            variant="primary"
            className={styles.avatarPrimaryAction}
            disabled={disabled || busy}
            loading={busy}
            onClick={() => input.current?.click()}
          >
            <Icon name="image" size={16} />
            {t("appMenu.uploadAvatar")}
          </Button>
          {image && (
            <Button variant="ghost" disabled={disabled || busy} onClick={() => void apply()}>
              {t("appMenu.restoreAvatar")}
            </Button>
          )}
        </div>
      )}
      <p className={styles.avatarHint}>{t("appMenu.avatarHint")}</p>
      {error && (
        <p role="alert" className={styles.error}>
          {t("appMenu.avatarError")}
        </p>
      )}
    </div>
  );
}
