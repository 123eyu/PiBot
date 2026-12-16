import { useLayoutHintFlight } from "@pibot/renderer-kit";
import { type ReactNode, useRef } from "react";
import styles from "../chat.module.css";
import { chatHeaderOrigin } from "./header-origin.ts";

/** The composer's toolbar; after the upgrade it flies in once from its old place in the header. */
export function ComposerControls({ children }: { children: ReactNode }) {
  const controls = useRef<HTMLDivElement>(null);
  useLayoutHintFlight("composer", controls, () => chatHeaderOrigin("start"));
  return (
    <div ref={controls} className={styles.composerControls}>
      {children}
    </div>
  );
}
