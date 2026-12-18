import { useT } from "@pibot/renderer-kit";
import { Icon, IconButton } from "@pibot/ui";
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import styles from "./conversation-search.module.css";

const MATCHES = "pibot-chat-search";
const CURRENT = "pibot-chat-search-current";

function findRanges(scope: HTMLElement, term: string) {
  const ranges: Range[] = [];
  const expression = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  for (const row of scope.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const text = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = text.nextNode(); node; node = text.nextNode()) {
      if (node.parentElement?.closest("[data-message-toolbar], [hidden], script, style")) continue;
      const value = node.textContent ?? "";
      for (const hit of value.matchAll(expression)) {
        const range = document.createRange();
        range.setStart(node, hit.index);
        range.setEnd(node, hit.index + hit[0].length);
        ranges.push(range);
        if (ranges.length >= 2000) return ranges;
      }
    }
  }
  return ranges;
}

export function ConversationSearch({
  scroll,
  active = true,
}: {
  scroll: RefObject<HTMLDivElement | null>;
  active?: boolean;
}) {
  const t = useT();
  const field = useRef<HTMLInputElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [ranges, setRanges] = useState<Range[]>([]);
  const visible = open && active;
  useEffect(() => {
    if (!active) return;
    const key = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        (!event.ctrlKey && !event.metaKey) ||
        event.key.toLowerCase() !== "f" ||
        document.querySelector("dialog[open]")
      )
        return;
      event.preventDefault();
      if (visible) field.current?.select();
      else {
        returnFocus.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setOpen(true);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [active, visible]);
  useEffect(() => {
    if (visible) field.current?.select();
  }, [visible]);
  useEffect(() => {
    const scope = scroll.current;
    const term = query.trim();
    if (!visible || !scope || !term) {
      setRanges([]);
      return;
    }
    let pending = 0;
    const search = () => {
      pending = 0;
      setRanges(findRanges(scope, term));
    };
    search();
    const observer = new MutationObserver(() => {
      if (!pending) pending = requestAnimationFrame(search);
    });
    observer.observe(scope, { subtree: true, childList: true, characterData: true });
    return () => {
      observer.disconnect();
      cancelAnimationFrame(pending);
    };
  }, [visible, query, scroll]);
  const selected = ranges.length ? index % ranges.length : 0;
  const match = ranges[selected];
  const highlights = useMemo(
    () =>
      visible && ranges.length && typeof Highlight !== "undefined"
        ? new Highlight(...ranges)
        : undefined,
    [visible, ranges],
  );
  useEffect(() => {
    if (!highlights) return;
    CSS.highlights.set(MATCHES, highlights);
    return () => {
      if (CSS.highlights.get(MATCHES) === highlights) CSS.highlights.delete(MATCHES);
    };
  }, [highlights]);
  useEffect(() => {
    if (!match || !highlights) return;
    const highlight = new Highlight(match);
    highlight.priority = 1;
    CSS.highlights.set(CURRENT, highlight);
    return () => {
      if (CSS.highlights.get(CURRENT) === highlight) CSS.highlights.delete(CURRENT);
    };
  }, [highlights, match]);
  const step = (delta: number) => {
    if (!ranges.length) return;
    const next = (selected + delta + ranges.length) % ranges.length;
    setIndex(next);
    const element = ranges[next]?.startContainer.parentElement;
    element?.scrollIntoView({ block: "center" });
  };
  const close = () => {
    setOpen(false);
    setQuery("");
    setIndex(0);
    returnFocus.current?.focus({ preventScroll: true });
  };
  if (!visible) return null;
  return (
    <form
      className={styles.search}
      data-conversation-search
      aria-label={t("messages.findInChat")}
      onSubmit={(event) => {
        event.preventDefault();
        step(1);
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        } else if (
          event.key === "ArrowUp" ||
          event.key === "ArrowDown" ||
          (event.shiftKey && event.key === "Enter")
        ) {
          event.preventDefault();
          step(event.key === "ArrowDown" ? 1 : -1);
        }
      }}
    >
      <Icon name="search" size={15} />
      <input
        ref={field}
        value={query}
        aria-label={t("messages.findInChat")}
        maxLength={200}
        onChange={(event) => {
          setQuery(event.currentTarget.value);
          setIndex(0);
        }}
      />
      <output aria-live="polite">
        {ranges.length ? selected + 1 : 0} / {ranges.length}
      </output>
      <IconButton
        variant="ghost"
        label={t("messages.findPrevious")}
        disabled={!ranges.length}
        onClick={() => step(-1)}
      >
        <Icon name="chevron" size={14} className={styles.prevIcon} />
      </IconButton>
      <IconButton
        variant="ghost"
        label={t("messages.findNext")}
        disabled={!ranges.length}
        onClick={() => step(1)}
      >
        <Icon name="chevron" size={14} />
      </IconButton>
      <IconButton variant="ghost" label={t("messages.close")} onClick={close}>
        <Icon name="close" size={14} />
      </IconButton>
    </form>
  );
}
