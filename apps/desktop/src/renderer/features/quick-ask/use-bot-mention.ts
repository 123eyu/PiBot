import { mentionOptions, mentionQuery } from "@pibot/client-core";
import { type RefObject, useCallback, useRef, useState } from "react";
import type { QuickAskBot } from "../../../shared/quick-ask.ts";

/** The Bot whose full name was typed after `@` and then written past: `@Rex look at this`. */
function namedBot(query: string, bots: readonly QuickAskBot[]): QuickAskBot | undefined {
  const typed = query.toLocaleLowerCase();
  return bots
    .filter((bot) => {
      if (!typed.startsWith(bot.name.toLocaleLowerCase())) return false;
      // "@Rexona" is not Rex, while Chinese goes on without a space: "@小研看一下".
      return !/^[\p{Script=Latin}\d]{2}/u.test(query.slice(bot.name.length - 1));
    })
    .sort((a, b) => b.name.length - a.name.length)[0];
}

/**
 * Picks the Bot to ask from the keyboard: `@` lists the Bots, more letters filter, and the picked
 * `@name` leaves the text because the Bot is shown beside it.
 */
export function useBotMention(options: {
  bots: readonly QuickAskBot[];
  text: string;
  setText(text: string): void;
  choose(botId: string): void;
  textarea: RefObject<HTMLTextAreaElement | null>;
}) {
  const { bots, text, setText, choose, textarea } = options;
  // What was typed when no input method was composing; half-typed pinyin must not filter the list.
  const [typed, setTyped] = useState({ text: "", caret: 0 });
  const [dismissed, setDismissed] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [selected, setSelected] = useState(0);
  const composing = useRef(false);

  const query = mentionQuery(typed.text, typed.caret);
  const searching = query !== undefined && !dismissed && text.length > 0;
  const found = searching ? mentionOptions(query, bots) : [];
  const choices = bots.length > 1 ? (searching ? found : browsing ? [...bots] : []) : [];
  const active = Math.min(selected, Math.max(0, choices.length - 1));
  const missing =
    searching && !found.length && query.length <= 20 && !/\s/u.test(query) ? query : undefined;

  const take = useCallback(
    (bot: QuickAskBot, value: string, start: number, end: number, caret = end) => {
      const before = value.slice(0, start);
      const after = value.slice(end);
      const rest = after.replace(/^[ \t]+/u, "");
      const next = before + rest;
      // Words already written after the name keep the caret behind them.
      const at = start + Math.max(0, caret - end - (after.length - rest.length));
      setText(next);
      setTyped({ text: next, caret: at });
      setBrowsing(false);
      setSelected(0);
      choose(bot.id);
      requestAnimationFrame(() => {
        textarea.current?.focus();
        textarea.current?.setSelectionRange(at, at);
      });
    },
    [choose, setText, textarea],
  );

  const settle = useCallback(
    (value: string, caret: number) => {
      const next = mentionQuery(value, caret);
      const typedOn = next !== undefined && !mentionOptions(next, bots).length;
      const bot = typedOn && !dismissed ? namedBot(next, bots) : undefined;
      if (bot && next !== undefined) {
        const start = caret - next.length - 1;
        take(bot, value, start, start + 1 + bot.name.length, caret);
        return;
      }
      if (next === undefined) setDismissed(false);
      setBrowsing(false);
      setSelected(0);
      setTyped({ text: value, caret });
    },
    [bots, dismissed, take],
  );

  const pick = (bot: QuickAskBot) => {
    const start = searching ? typed.caret - query.length - 1 : 0;
    if (searching) take(bot, text, start, typed.caret);
    else {
      setBrowsing(false);
      setSelected(0);
      choose(bot.id);
    }
  };

  return {
    choices,
    active,
    missing,
    open: choices.length > 0,
    setActive: setSelected,
    pick,
    toggle: () => {
      setBrowsing((value) => !value);
      setSelected(0);
      textarea.current?.focus();
    },
    reset: () => {
      setTyped({ text: "", caret: 0 });
      setDismissed(false);
      setBrowsing(false);
      setSelected(0);
    },
    onChange: (value: string, caret: number) => {
      setText(value);
      if (!composing.current) settle(value, caret);
    },
    onCompositionStart: () => {
      composing.current = true;
    },
    onCompositionEnd: (value: string, caret: number) => {
      composing.current = false;
      settle(value, caret);
    },
    /** Keys while the list is open; true when the key was used. */
    onKey: (key: string): boolean => {
      if (!choices.length) return false;
      if (key === "ArrowDown") setSelected((active + 1) % choices.length);
      else if (key === "ArrowUp") setSelected((active - 1 + choices.length) % choices.length);
      else if (key === "Enter" || key === "Tab") {
        const bot = choices[active];
        if (bot) pick(bot);
      } else if (key === "Escape") {
        setDismissed(true);
        setBrowsing(false);
      } else return false;
      return true;
    },
  };
}
