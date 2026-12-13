import { hostPlatform, useT } from "@pibot/renderer-kit";
import { formatShortcut, Icon } from "@pibot/ui";
import styles from "../chat.module.css";

export function JumpLatest({
  away,
  newCount,
  jumpLatest,
}: {
  away: boolean;
  newCount: number;
  jumpLatest(): void;
}) {
  const t = useT();
  const platform =
    hostPlatform() ?? (/Mac/i.test(globalThis.navigator?.platform ?? "") ? "darwin" : undefined);
  const title = t("chat.jumpLatest", {
    shortcut: formatShortcut({ mod: true, key: "ArrowDown" }, platform),
  });
  return (
    <button
      type="button"
      className={styles.jumpLatest}
      data-visible={away}
      inert={!away}
      title={title}
      aria-label={newCount ? `${title} · ${t("chat.newMessages", { count: newCount })}` : title}
      onClick={jumpLatest}
    >
      <Icon name="send" size={18} />
      {newCount > 0 && (
        <span className={styles.jumpCount} aria-hidden="true">
          {newCount}
        </span>
      )}
    </button>
  );
}
