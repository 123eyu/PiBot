import { Button, Icon, type IconName, OneLineText } from "@pibot/ui";
import { type ReactNode, useId, useRef, useState } from "react";
import { menuKeys, useMenuPopover } from "../../workspace/profile/use-menu-popover.ts";
import styles from "./composer-choice.module.css";

interface Choice {
  value: string;
  label: string;
  detail?: string;
  marker?: ReactNode;
}

export function ComposerChoice({
  label,
  selectedLabel,
  compactLabel,
  tooltip,
  icon,
  marker,
  value,
  options,
  disabled,
  choose,
  footer,
  hint,
}: {
  label: string;
  selectedLabel: string;
  compactLabel?: string;
  tooltip?: string;
  icon?: IconName;
  marker?: ReactNode;
  value: string;
  options: readonly Choice[];
  disabled?: boolean;
  choose(value: string): void;
  footer?: { label: string; action(): void };
  hint?: (close: () => void) => ReactNode;
}) {
  const [opener, setOpener] = useState<HTMLButtonElement>();
  const id = useId();
  return (
    <>
      <Button
        variant="ghost"
        className={styles.trigger}
        aria-label={label}
        title={tooltip ?? `${label} · ${selectedLabel}`}
        aria-haspopup="menu"
        aria-expanded={!!opener}
        aria-controls={opener ? id : undefined}
        disabled={disabled}
        onClick={(event) => setOpener(opener ? undefined : event.currentTarget)}
      >
        {icon && <Icon name={icon} size={14} />}
        {marker}
        <OneLineText className={compactLabel ? styles.fullLabel : undefined}>
          {selectedLabel}
        </OneLineText>
        {compactLabel && <OneLineText className={styles.compactLabel}>{compactLabel}</OneLineText>}
        <Icon name="chevron" size={12} />
      </Button>
      {opener && !disabled && (
        <ChoiceMenu
          id={id}
          opener={opener}
          label={label}
          value={value}
          options={options}
          close={() => setOpener(undefined)}
          choose={choose}
          footer={footer}
          hint={hint}
        />
      )}
    </>
  );
}

function ChoiceMenu({
  id,
  opener,
  label,
  value,
  options,
  close,
  choose,
  footer,
  hint,
}: {
  id: string;
  opener: HTMLButtonElement;
  label: string;
  value: string;
  options: readonly Choice[];
  close(): void;
  choose(value: string): void;
  footer?: { label: string; action(): void };
  hint?: (close: () => void) => ReactNode;
}) {
  const menu = useRef<HTMLDivElement>(null);
  useMenuPopover(menu, opener, 0, 0, close, "above");
  return (
    <div
      id={id}
      ref={menu}
      role="menu"
      aria-label={label}
      popover="manual"
      className={styles.menu}
      onKeyDown={(event) => menuKeys(event, close)}
    >
      {options.map((option) => (
        <Button
          key={option.value}
          variant="ghost"
          role="menuitemradio"
          aria-checked={option.value === value}
          onClick={() => {
            close();
            choose(option.value);
          }}
        >
          {option.marker}
          <span className={styles.optionCopy}>
            <OneLineText>{option.label}</OneLineText>
            {option.detail && <small>{option.detail}</small>}
          </span>
          {option.value === value && <Icon name="check" size={14} />}
        </Button>
      ))}
      {hint?.(close)}
      {footer && (
        <Button
          variant="ghost"
          role="menuitem"
          className={styles.footer}
          onClick={() => {
            close();
            footer.action();
          }}
        >
          <OneLineText>{footer.label}</OneLineText>
          <Icon name="chevronRight" size={14} />
        </Button>
      )}
    </div>
  );
}
