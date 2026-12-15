import type { UserAvatarColor } from "@pibot/protocol";
import { Avatar } from "@pibot/ui";
import type { CSSProperties } from "react";
import styles from "./app-menu.module.css";

export function UserAvatar({
  size,
  image,
  color = "amber",
}: {
  size: number;
  image?: string | null;
  color?: UserAvatarColor;
}) {
  return image ? (
    <span aria-hidden="true">
      <Avatar size={size} image={image} />
    </span>
  ) : (
    <span
      className={styles.userAvatar}
      style={
        {
          "--user-avatar-size": `${size}px`,
          "--user-avatar-color": `var(--avatar-${color})`,
          "--user-avatar-ink":
            color === "gray" || color === "amber" ? "var(--avatar-ink)" : "var(--on-tone)",
        } as CSSProperties
      }
      aria-hidden="true"
    >
      <span className={styles.userAvatarHead} />
      <span className={styles.userAvatarBody} />
    </span>
  );
}
