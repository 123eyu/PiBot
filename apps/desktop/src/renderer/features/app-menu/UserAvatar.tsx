import { Avatar } from "@pibot/ui";
import type { CSSProperties } from "react";
import styles from "./app-menu.module.css";

export function UserAvatar({ size, image }: { size: number; image?: string | null }) {
  return image ? (
    <span aria-hidden="true">
      <Avatar size={size} image={image} />
    </span>
  ) : (
    <span
      className={styles.userAvatar}
      style={{ "--user-avatar-size": `${size}px` } as CSSProperties}
      aria-hidden="true"
    >
      <span className={styles.userAvatarHead} />
      <span className={styles.userAvatarBody} />
    </span>
  );
}
