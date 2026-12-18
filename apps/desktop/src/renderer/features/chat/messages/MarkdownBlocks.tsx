import { useT } from "@pibot/renderer-kit";
import { Button, Icon } from "@pibot/ui";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./markdown-blocks.module.css";

export function CodeBlock({
  children,
  language,
  text,
}: {
  children: ReactNode;
  language?: string;
  text: string;
}) {
  const t = useT();
  const block = useRef<HTMLPreElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState<"done" | "failed">();
  useEffect(() => () => clearTimeout(timer.current), []);
  const lines = text.replace(/\n$/, "").split("\n").length;
  const toggle = lines > 12;
  return (
    <div className={styles.code} data-message-code>
      <div className={styles.codeHead}>
        <span>{language || t("messages.plainCode")}</span>
        <Button
          variant="ghost"
          onClick={() => {
            void navigator.clipboard
              .writeText(block.current?.textContent ?? "")
              .then(
                () => setCopied("done"),
                () => setCopied("failed"),
              )
              .finally(() => {
                clearTimeout(timer.current);
                timer.current = setTimeout(() => setCopied(undefined), 2000);
              });
          }}
        >
          <Icon name={copied === "done" ? "check" : "copy"} size={14} />
          {t(copied === "done" ? "messages.copied" : "messages.copy")}
        </Button>
      </div>
      <pre
        ref={block}
        className={styles.codeText}
        data-collapsed={(toggle && !expanded) || undefined}
      >
        {children}
      </pre>
      {copied === "failed" && <span role="status">{t("messages.copyFailed")}</span>}
      {toggle && (
        <Button variant="ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {t(expanded ? "messages.codeCollapse" : "messages.codeExpand", { count: lines })}
        </Button>
      )}
    </div>
  );
}

export function MessageTable({ children }: { children: ReactNode }) {
  const t = useT();
  const area = useRef<HTMLElement>(null);
  const [overflow, setOverflow] = useState({ columns: 0, more: false });
  const measure = useCallback(() => {
    const node = area.current;
    const table = node?.querySelector("table");
    if (!node || !table) return;
    const columns =
      node.scrollWidth > node.clientWidth + 1 ? (table.rows[0]?.cells.length ?? 0) : 0;
    const more = columns > 0 && node.scrollLeft < node.scrollWidth - node.clientWidth - 1;
    setOverflow((state) =>
      state.columns === columns && state.more === more ? state : { columns, more },
    );
  }, []);
  // Before the first paint: the line under a wide table must not push the chat up a frame later.
  useLayoutEffect(() => {
    const node = area.current;
    const table = node?.querySelector("table");
    measure();
    if (!node || !table || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(table);
    return () => observer.disconnect();
  }, [measure]);
  return (
    <div className={styles.table} data-more={overflow.more || undefined}>
      <section
        ref={area}
        onScroll={measure}
        className={styles.tableScroller}
        tabIndex={overflow.columns ? 0 : undefined}
        aria-label={t("messages.tableLabel")}
      >
        <table>{children}</table>
      </section>
      {overflow.columns > 0 && (
        <small>{t("messages.tableScroll", { count: overflow.columns })}</small>
      )}
    </div>
  );
}
