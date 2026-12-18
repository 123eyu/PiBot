import type { TranslationKey } from "@pibot/i18n";
import { type BackgroundCommand, RpcError, RpcErrorCodes } from "@pibot/protocol";
import { approvalStyles as styles, useRpc, useT } from "@pibot/renderer-kit";
import { Button, Switch } from "@pibot/ui";
import { useEffect, useRef, useState } from "react";
import { BackgroundCommandCompact } from "../../execution/BackgroundCommandCompact.tsx";
import { BackgroundPortButtons } from "../../execution/BackgroundPortButtons.tsx";
import { stoppedReasonKey } from "../../execution/background-reason.ts";
import { ConfirmExecutionStop } from "../../execution/ConfirmExecutionStop.tsx";
import { requestBrowserPane } from "../../side-pane/browser-requests.ts";
import { ToolOutput } from "../tools/ToolOutput.tsx";
import { acceptBackgroundCommand, useBackgroundCommand } from "./background-commands.ts";

/**
 * Under a run_command step that started a background command — "Running in background ·
 * command · Port 8010 · Open in Bot browser · Stop" while it runs, the outcome once it ended.
 * Both buttons go through RPC; brain opens only loopback ports the command really listens on,
 * in the Bot's own browser.
 */
export function BackgroundLine({
  botId,
  runId,
  toolCallId,
  runningOnly = false,
}: {
  botId: string;
  runId: string;
  toolCallId: string;
  /** Under a folded step group: show the line only while the command runs. */
  runningOnly?: boolean;
}) {
  const { peer } = useRpc();
  const row = useBackgroundCommand(peer, botId, runId, toolCallId, true);
  if (!row || (runningOnly && row.status !== "running")) return null;
  return <BackgroundCommandLine row={row} />;
}

export function BackgroundCommandLine({
  row,
  presentation = "tool",
}: {
  row: BackgroundCommand;
  presentation?: "tool" | "task" | "event";
}) {
  const t = useT();
  const { peer } = useRpc();
  const botId = row.botId;
  const [busy, setBusy] = useState<"stop" | "continue" | number | undefined>();
  const [expanded, setExpanded] = useState(false);
  const [output, setOutput] = useState<{ text: string | null; errors?: string }>();
  const [outputError, setOutputError] = useState(false);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [error, setError] = useState<TranslationKey>();
  const [now, setNow] = useState(Date.now());
  const running = row?.status === "running";
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  const actionRead = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: changing the peer or command retires its pending action and output.
  useEffect(() => {
    mounted.current = true;
    setBusy(undefined);
    setOutput(undefined);
    setExpanded(false);
    setOnlyErrors(false);
    setError(undefined);
    return () => {
      mounted.current = false;
      actionRead.current?.abort();
    };
  }, [peer, row.id]);
  useEffect(() => {
    if (!peer || !expanded) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const result = await peer.call(
          "backgroundCommands.output",
          { botId, id: row.id },
          {
            signal: controller.signal,
            timeoutMs: 5_000,
          },
        );
        if (!controller.signal.aborted) {
          setOutput(result);
          setOutputError(false);
        }
      } catch {
        if (!controller.signal.aborted) setOutputError(true);
      } finally {
        if (running && !controller.signal.aborted) timer = setTimeout(read, 1250);
      }
    };
    setOutputError(false);
    void read();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [peer, expanded, botId, row.id, running]);
  const act = async (action: "stop" | "continue" | number) => {
    if (!peer || busy !== undefined || actionRead.current) return;
    const controller = new AbortController();
    actionRead.current = controller;
    const options = { signal: controller.signal, timeoutMs: 20_000 };
    setBusy(action);
    setError(undefined);
    try {
      if (action === "stop" || action === "continue") {
        const current = await peer.call(
          action === "stop" ? "backgroundCommands.stop" : "backgroundCommands.continue",
          { botId, id: row.id },
          options,
        );
        if (mounted.current && !controller.signal.aborted) acceptBackgroundCommand(peer, current);
      } else {
        // A new tab in this Bot's own browser; the side pane switches to it.
        await peer.call("backgroundCommands.open", { botId, id: row.id, port: action }, options);
        if (!mounted.current || controller.signal.aborted) return;
        requestBrowserPane(botId, row.groupId ?? undefined);
      }
    } catch (cause) {
      if (mounted.current && !controller.signal.aborted)
        setError(
          cause instanceof RpcError && cause.message === "background_topic_busy"
            ? "background.topicBusy"
            : cause instanceof RpcError && cause.message === "background_continuation_unavailable"
              ? "background.continuationUnavailable"
              : cause instanceof RpcError && cause.code === RpcErrorCodes.timeout
                ? "background.actionTimeout"
                : "background.actionError",
        );
    } finally {
      if (mounted.current && !controller.signal.aborted) setBusy(undefined);
      if (actionRead.current === controller) actionRead.current = undefined;
    }
  };
  const toggleOutput = () => {
    setExpanded(!expanded);
    if (expanded) {
      setOutput(undefined);
      setOnlyErrors(false);
    }
  };
  const outputBody = expanded && (
    <section
      data-background-output
      data-command-running={running || undefined}
      aria-label={t("background.viewOutput")}
    >
      {outputError && <p role="alert">{t("background.outputUnavailable")}</p>}
      {!output && !outputError && <p role="status">{t("common.loading")}</p>}
      {output && (
        <>
          {!running && output.errors !== undefined && (
            <Switch
              label={t("background.errorsOnly")}
              checked={onlyErrors}
              onCheckedChange={setOnlyErrors}
            />
          )}
          <ToolOutput
            output={(onlyErrors ? output.errors : output.text) ?? ""}
            expanded
            followControl
          />
        </>
      )}
    </section>
  );
  const stoppedReason = stoppedReasonKey(row);
  const label =
    row.status === "running"
      ? t(row.promoted ? "background.promoted" : "background.running")
      : row.status === "exited"
        ? row.exitCode == null
          ? t("background.ended")
          : t(row.exitCode ? "activity.exitFailed" : "activity.exitDone", { code: row.exitCode })
        : row.status === "failed"
          ? t("background.commandFailed")
          : // Say why it stopped (e.g. listened beyond 127.0.0.1) instead of only "stopped".
            stoppedReason
            ? t(stoppedReason)
            : t("background.stopped");
  if (presentation !== "tool")
    return (
      <>
        <BackgroundCommandCompact
          row={row}
          event={presentation === "event"}
          now={now}
          busy={!peer || busy !== undefined}
          stopping={busy === "stop"}
          act={(action) => void act(action)}
          toggleOutput={toggleOutput}
          expanded={expanded}
        />
        {error && (
          <span role="alert" className={styles.risk}>
            {t(error)}
          </span>
        )}
        {outputBody}
      </>
    );
  return (
    <>
      <div className={styles.background} role="status" data-running={running}>
        {running && <span className={styles.backgroundDot} aria-hidden="true" />}
        <span className={styles.backgroundLabel}>{label}</span>
        <span className={styles.backgroundMuted} aria-live="off">
          {t(row.outputLines === undefined ? "background.elapsed" : "background.progress", {
            lines: row.outputLines ?? 0,
            seconds: Math.max(
              0,
              Math.floor(
                ((row.endedAt ? Date.parse(row.endedAt) : now) - Date.parse(row.startedAt)) / 1000,
              ),
            ),
          })}
        </span>
        <code className={styles.backgroundCommand} title={row.command}>
          {row.command}
        </code>
        {row.continuation && (
          <span className={styles.backgroundMuted}>
            {t(
              row.continuation === "waiting"
                ? "background.botWaiting"
                : row.continuation === "automatic"
                  ? "background.autoContinue"
                  : row.continuation === "resumed"
                    ? "background.continued"
                    : "background.manualContinue",
            )}
          </span>
        )}
        {running &&
          !row.promoted &&
          (row.ports.length ? (
            <BackgroundPortButtons
              ports={row.ports}
              variant="ghost"
              className={styles.backgroundPorts}
              buttonClassName={styles.backgroundButton}
              disabled={!peer || busy !== undefined}
              onOpen={(port) => void act(port)}
              label={(port) => t("background.openPort", { port })}
            />
          ) : (
            <span className={styles.backgroundMuted}>
              {t(row.portsVisible ? "background.waitingPort" : "background.portHidden")}
            </span>
          ))}
        {row.continuation === "manual" && (
          <Button
            variant="secondary"
            disabled={busy !== undefined || !peer}
            onClick={() => void act("continue")}
          >
            {t("background.continue")}
          </Button>
        )}
        <Button
          variant="ghost"
          disabled={busy !== undefined || !peer}
          aria-expanded={expanded}
          onClick={toggleOutput}
        >
          {t(expanded ? "background.hideOutput" : "background.viewOutput")}
        </Button>
        {running && (
          <ConfirmExecutionStop
            onStop={() => void act("stop")}
            trigger={(confirm) => (
              <Button
                variant="secondary"
                className={styles.backgroundButton}
                disabled={!peer || busy !== undefined}
                onClick={confirm}
              >
                {busy === "stop" ? t("background.stopping") : t("background.stop")}
              </Button>
            )}
          />
        )}
        {error && (
          <span role="alert" className={styles.risk}>
            {t(error)}
          </span>
        )}
      </div>
      {outputBody}
    </>
  );
}
