import type { ComponentPropsWithoutRef } from "react";
import styles from "./one-line-text.module.css";

export interface OneLineTextProps extends Omit<ComponentPropsWithoutRef<"span">, "children"> {
  children: string;
}

/** The visible text remains the accessible name while the title exposes it on hover. */
export function OneLineText({ children, className, title = children, ...props }: OneLineTextProps) {
  return (
    <span
      {...props}
      title={title}
      className={[styles.oneLine, className].filter(Boolean).join(" ")}
    >
      {children}
    </span>
  );
}
