import { approvalStyles as styles, useT } from "@pibot/renderer-kit";
import { Button } from "@pibot/ui";
import { useLayoutEffect, useRef, useState } from "react";
export function ToolOutput({
  output,
  expanded,
  history = false,
  note,
  compact = false,
  followControl = false,
}: {
  output: string;
  expanded: boolean;
  history?: boolean;
  /** Replaces the retention note (an external agent's output is what it reported, capped). */
  note?: string;
  compact?: boolean;
  followControl?: boolean;
}) {
  const t = useT();
  const root = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const [behind, setBehind] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: output commits and reopening change the visible scroll height
  useLayoutEffect(() => {
    if (expanded && root.current && follow.current)
      root.current.scrollTop = root.current.scrollHeight;
  }, [output, expanded]);
  return (
    <div>
      {(!compact || note) && (
        <small className={styles.note}>
          {note ?? t(history ? "tool.historyOutputNote" : "tool.outputNote")}
        </small>
      )}
      <pre
        ref={root}
        className={styles.output}
        onScroll={(event) => {
          if (!expanded) return;
          const element = event.currentTarget;
          follow.current = element.scrollHeight - element.clientHeight - element.scrollTop < 24;
          if (followControl) setBehind(!follow.current);
        }}
      >
        {compact ? output.trimEnd().split("\n").slice(-6).join("\n") : output || t("tool.noOutput")}
      </pre>
      {followControl && behind && (
        <Button
          variant="ghost"
          onClick={() => {
            follow.current = true;
            if (root.current) root.current.scrollTop = root.current.scrollHeight;
            setBehind(false);
          }}
        >
          {t("background.jumpToLatest")}
        </Button>
      )}
    </div>
  );
}
