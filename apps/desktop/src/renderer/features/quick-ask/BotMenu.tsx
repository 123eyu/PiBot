import type { TranslationKey } from "@pibot/i18n";
import { BotAvatar } from "@pibot/renderer-kit";
import { OneLineText } from "@pibot/ui";
import { useEffect, useRef } from "react";
import type { QuickAskBot } from "../../../shared/quick-ask.ts";
import styles from "./quick-ask.module.css";

export const QUICK_ASK_MENU_ID = "quick-ask-bots";
export const quickAskOptionId = (index: number) => `${QUICK_ASK_MENU_ID}-${index}`;

/** The Bots to choose from; the text field keeps the focus, so keys are handled there. */
export function BotMenu({
  bots,
  active,
  onHover,
  onPick,
  t,
}: {
  bots: readonly QuickAskBot[];
  active: number;
  onHover(index: number): void;
  onPick(bot: QuickAskBot): void;
  t(key: TranslationKey): string;
}) {
  const activeRow = useRef<HTMLButtonElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the row changes with the index.
  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: "nearest" });
  }, [active]);
  return (
    <div
      id={QUICK_ASK_MENU_ID}
      role="listbox"
      aria-label={t("quickAsk.pickBot")}
      className={styles.menu}
    >
      {bots.map((bot, index) => (
        <button
          key={bot.id}
          ref={index === active ? activeRow : undefined}
          id={quickAskOptionId(index)}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={index === active}
          className={styles.option}
          onMouseMove={() => index !== active && onHover(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(bot)}
        >
          <BotAvatar bot={bot} size={24} />
          <span className={styles.optionName}>{bot.name}</span>
          <small className={styles.optionNote}>
            <OneLineText>
              {bot.kind === "agent" ? t("quickAsk.agentTag") : (bot.description ?? "")}
            </OneLineText>
          </small>
          {index === active && (
            <span className={styles.optionKey} aria-hidden="true">
              Enter
            </span>
          )}
        </button>
      ))}
    </div>
  );
}
