import styles from "./motion.module.css";

/**
 * Reusable CSS module classes for surface enter/exit motion (Dialog, Drawer, Popover, completion).
 */
export const motionClasses: {
  readonly dialog: string;
  readonly drawer: string;
  readonly popover: string;
  readonly completePop: string;
} = {
  dialog: styles.dialog ?? "",
  drawer: styles.drawer ?? "",
  popover: styles.popover ?? "",
  completePop: styles.completePop ?? "",
};
