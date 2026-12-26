import {
  approvalCountdown,
  approvalDeadline,
  approvalExplanation,
  approvalFactText,
  approvalRememberHint,
  approvalText,
  connectorToolLabel,
  isDirectRunApproval,
  isolationReasonText,
  isWindowsDirectRunApproval,
  isWindowsRunDisclosureFact,
  offersConversation,
  readFolderToRemember,
  systemServiceLabel,
  yoloNotCoveredText,
} from "@pibot/client-core";
import { ComputerApprovalCard, ComputerApprovalResult } from "@pibot/computer-use/ui";
import { LoginApprovalCard } from "@pibot/credentials/ui";
import { pickLocalized } from "@pibot/i18n";
import { type Approval, isPiManagerCategory, type ToolCallRecord } from "@pibot/protocol";
import {
  ApprovalExplanation,
  approvalStyles as styles,
  useComboboxText,
  useNavigation,
  useRpc,
  useSettings,
} from "@pibot/renderer-kit";
import { ActionCard, Button, Chip, Combobox, Icon } from "@pibot/ui";
import { useContext, useEffect, useRef, useState } from "react";
import { useWslIsolation } from "../../wsl-isolation/use-wsl-isolation.tsx";
import { AdditionContext } from "../composer/SendOptions.tsx";
import { ConnectorApprovalScope } from "./ConnectorApprovalScope.tsx";
import { DraftCard } from "./DraftCard.tsx";
import lively from "./lively.module.css";
import { ManagerApprovalCard } from "./ManagerApprovalCard.tsx";
import { useApprovalFolder } from "./use-approval-folder.ts";
import { WindowsConsentPanel } from "./WindowsConsentPanel.tsx";

const isServiceApproval = (approval: Pick<Approval, "explanation">) =>
  approval.explanation?.some(
    (step) => step.code === "local_service_once" || step.code === "system_service_once",
  ) ?? false;

type Result = NonNullable<ToolCallRecord["approval"]>;
export function ApprovalResult({ result, botId }: { result: Result | Approval; botId?: string }) {
  const { t, language } = useSettings();
  const { openBotPermissions, openSettings } = useNavigation();
  const { prefill, botName } = useContext(AdditionContext);
  const service = isServiceApproval(result);
  const directRun = result.explanation?.some((step) => step.code === "outside_sandbox_once");
  const title = "title" in result ? result.title : undefined;
  // A closed card is not a dead end: an out-of-date or expired step is asked for again in the
  // composer (the person still presses send), since no run can take this card's answer any more.
  const redo =
    prefill && botName && (result.superseded || result.status === "expired")
      ? {
          label: result.superseded
            ? t("approval.redoAction", { name: botName })
            : t("approval.handleNow"),
          text: title ? t("approval.redoPrompt", { title }) : t("approval.redoPromptPlain"),
        }
      : undefined;
  return (
    <div
      className={result.status === "allowed" ? styles.success : styles.result}
      role="status"
      data-approval-result={result.status}
    >
      {/* Out of date is not a failure: the conversation went on and this step no longer applies. */}
      {result.superseded ? t("approval.superseded") : t(`approval.${result.status}`)}
      {"resolvedAt" in result && result.resolvedAt && (
        <time dateTime={result.resolvedAt}>
          {" · "}
          {new Intl.DateTimeFormat(language, { timeStyle: "short" }).format(
            new Date(result.resolvedAt),
          )}
        </time>
      )}
      <ApprovalExplanation
        {...approvalExplanation(result, t)}
        collapsedTitle={t("approval.reviewDetails")}
      />
      {redo && (
        <Button variant="ghost" onClick={() => prefill?.(redo.text)}>
          {redo.label}
        </Button>
      )}
      {result.remembered &&
        (directRun ? (
          <Button variant="ghost" onClick={() => openSettings("permissions", "direct-runs")}>
            {t("approval.revokeHint")}
          </Button>
        ) : service ? (
          <Button variant="ghost" onClick={() => openSettings("permissions")}>
            {t("approval.revokeHint")}
          </Button>
        ) : (
          botId && (
            <Button variant="ghost" onClick={() => openBotPermissions(botId)}>
              {t("approval.revokeHint")}
            </Button>
          )
        ))}
    </div>
  );
}
export type ApprovalDecision = (
  id: string,
  decision: "allow" | "deny",
  remember: boolean,
  preauthorize?: boolean,
  rememberSecrets?: string[],
) => Promise<void>;
interface ApprovalCardProps {
  approval: Approval;
  conversationId?: string;
  refresh(): Promise<void>;
  decide: ApprovalDecision;
  inbox?: boolean;
  mirror?: boolean;
  context?: { botName: string; groupName: string };
}
export function ApprovalCard(props: ApprovalCardProps) {
  if (props.approval.draft)
    return (
      <DraftCard
        key={props.approval.id}
        conversationId={props.approval.conversationId ?? props.conversationId}
        approval={props.approval}
        refresh={props.refresh}
        inbox={props.inbox}
      />
    );
  const request = props.approval.computer;
  // Computer grants carry their own choices and resolve through `computer.grant.resolve`.
  if (request)
    return props.approval.status === "pending" ? (
      <ComputerApprovalCard
        approval={props.approval}
        request={request}
        refresh={props.refresh}
        inbox={props.inbox}
      />
    ) : (
      <ComputerApprovalResult approval={props.approval} request={request} />
    );
  // First automatic login: account choice + the approval buttons, via `credentials.login.resolve`.
  const login = props.approval.login;
  if (login && props.approval.status === "pending")
    return (
      <LoginApprovalCard
        key={props.approval.id}
        approval={props.approval}
        request={login}
        refresh={props.refresh}
        inbox={props.inbox}
      />
    );
  // The default Pi's management, dispatch and repair cards list each change and remember as a level.
  if (props.approval.status === "pending" && isPiManagerCategory(props.approval.category))
    return (
      <ManagerApprovalCard
        key={props.approval.id}
        approval={props.approval}
        refresh={props.refresh}
        decide={props.decide}
        inbox={props.inbox}
      />
    );
  return <StandardApprovalCard key={props.approval.id} {...props} />;
}
function StandardApprovalCard({
  approval,
  refresh,
  decide,
  inbox = false,
  mirror = false,
  context,
  conversationId,
}: ApprovalCardProps) {
  const { t, language } = useSettings();
  const originalText = approvalText(approval, language);
  const comboboxText = useComboboxText();
  const { peer } = useRpc();
  const { openSettings } = useNavigation();
  const [resolving, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [drainingError, setDrainingError] = useState(false);
  const [modelOptionId, setModelOptionId] = useState("");
  const [quoteChanged, setQuoteChanged] = useState(false);
  const [secretChanged, setSecretChanged] = useState(false);
  const [connectorChoice, setConnectorChoice] = useState<"once" | "bot" | "all">("once");
  const [consenting, setConsenting] = useState(false);
  const [retain, setRetain] = useState(false);
  const [networkRemember, setNetworkRemember] = useState(false);
  const [selectedScope, setSelectedScope] = useState("");
  const [selectedPreflight, setSelectedPreflight] = useState<number[]>(() =>
    (approval.preflightItems ?? []).map((_, index) => index),
  );
  const choiceApproval = useRef(approval.id);
  if (choiceApproval.current !== approval.id) {
    choiceApproval.current = approval.id;
    setConnectorChoice("once");
    setConsenting(false);
    setSelectedPreflight((approval.preflightItems ?? []).map((_, index) => index));
  }
  const secretVersion = JSON.stringify(approval.secretUses ?? []);
  const secretKey = `${approval.id}:${secretVersion}`;
  const previousSecretKey = useRef(secretKey);
  if (previousSecretKey.current !== secretKey) {
    previousSecretKey.current = secretKey;
    setSecretChanged(false);
  }
  const [now, setNow] = useState(Date.now);
  const active = useRef(true);
  const locked = useRef(false);
  const folder = useApprovalFolder(
    peer,
    approval.id,
    approval.status === "pending",
    locked,
    refresh,
  );
  const busy = resolving || folder.picking;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const { remaining, paused, expired } = approvalDeadline(approval, now);
  const wslIsolation = useWslIsolation();
  const winNativeOffer =
    !paused &&
    approval.winNativeSandboxOffer === true &&
    wslIsolation !== undefined &&
    wslIsolation.status?.active !== true &&
    wslIsolation.status?.nativeSandbox?.active !== true;
  // The offer comes with the round answer, so it shows only where "allow this round" does.
  const windowsConsentOffer =
    !paused &&
    approval.windowsConsentOffer === true &&
    !!approval.explanation?.some((step) => step.code === "run_allowable");
  const modelOption = paused
    ? undefined
    : approval.modelOptions?.find((option) => option.id === modelOptionId);
  const text = modelOption ? pickLocalized(modelOption.localized, language) : originalText;
  const originalModel = originalText.facts.find((fact) => fact.labelKey === "videoModel");
  const modelOptions =
    originalModel && !paused && approval.modelOptions?.length
      ? [
          { value: "", label: originalModel.value, title: originalModel.value },
          ...approval.modelOptions.map(({ id, label }) => ({ value: id, label, title: label })),
        ]
      : undefined;
  const canRemember =
    !paused &&
    approval.category !== "read_ai_config" &&
    approval.canRemember &&
    approval.rememberOnly !== "secrets" &&
    approval.risk !== "danger";
  const directRunRemember = paused ? undefined : approval.directRunRemember;
  const secretNames = approval.secretUses?.map((secret) => secret.name) ?? [];
  const canRememberSecrets =
    !paused &&
    approval.canRememberSecrets === true &&
    approval.source !== "routine" &&
    !approval.routineRunId &&
    approval.risk !== "danger" &&
    secretNames.length > 0 &&
    secretNames.every((name) => /^[A-Z][A-Z0-9_]{0,63}$/.test(name));
  const canPreauthorize =
    approval.category !== "read_ai_config" &&
    approval.source === "routine" &&
    !!approval.canPreauthorize &&
    approval.risk !== "danger";
  const isRoutineCard = approval.source === "routine" || approval.source === "trial";
  useEffect(() => {
    if (approval.status !== "pending") return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [approval.status]);
  useEffect(() => {
    if (remaining === 0 && approval.status === "pending")
      void refresh().catch(() => {
        if (active.current) setError(true);
      });
  }, [remaining, approval.status, refresh]);
  if (approval.status !== "pending")
    return <ApprovalResult result={approval} botId={approval.botId} />;
  // "Always" remembers only this card's scope, listed on the Bot's profile panel. A token
  // card's "always" remembers only its tokens, never the command (`rememberOnly: "secrets"`).
  const resolve = async (
    decision: "allow" | "deny",
    always = false,
    allowConversation = false,
    rememberSecrets = false,
    allowRound = false,
    grantWindowsConsent = false,
  ) => {
    if (
      !peer ||
      locked.current ||
      expired ||
      (decision === "allow" && (secretChanged || quoteChanged))
    )
      return;
    locked.current = true;
    setBusy(true);
    setError(false);
    setDrainingError(false);
    try {
      if (directRunRemember && decision === "allow" && always) {
        await peer.call("approvals.resolve", {
          id: approval.id,
          decision,
          remember: false,
          rememberDirectRun: true,
          conversationId: approval.conversationId ?? conversationId,
        });
      } else if (allowRound && decision === "allow") {
        await peer.call("approvals.resolve", {
          id: approval.id,
          decision,
          remember: false,
          allowRun: true,
          ...(grantWindowsConsent && approval.windowsConsentOffer
            ? { grantWindowsConsent: true as const }
            : {}),
          ...((approval.conversationId ?? conversationId)
            ? { conversationId: approval.conversationId ?? conversationId }
            : {}),
        });
      } else if (modelOption && decision === "allow") {
        await peer.call("approvals.resolve", {
          id: approval.id,
          decision,
          remember: false,
          modelOptionId: modelOption.id,
          conversationId: approval.conversationId ?? conversationId,
        });
      } else if (allowConversation && decision === "allow") {
        await peer.call("approvals.resolve", {
          id: approval.id,
          decision,
          remember: false,
          ...(approval.taskWebRead ? { allowTaskWeb: true } : { allowConversation: true }),
          ...(approval.conversationId ? { conversationId: approval.conversationId } : {}),
        });
      } else if (!paused && approval.connectorConsent && decision === "allow") {
        await peer.call("approvals.resolve", {
          id: approval.id,
          decision,
          remember: false,
          connectorConsent: connectorChoice,
          ...((approval.conversationId ?? conversationId)
            ? { conversationId: approval.conversationId ?? conversationId }
            : {}),
        });
      } else
        await decide(
          approval.id,
          decision,
          decision === "allow" && canRemember && always,
          decision === "allow" && canPreauthorize && always,
          decision === "allow" && canRememberSecrets && rememberSecrets ? secretNames : undefined,
        );
      await refresh();
    } catch (cause) {
      if (active.current) {
        setError(true);
        if (typeof cause === "object" && cause !== null && "code" in cause && cause.code === -32011)
          setDrainingError(true);
        if (
          modelOption &&
          cause instanceof Error &&
          cause.message.includes("video_approval_changed")
        )
          setQuoteChanged(true);
        if (
          typeof cause === "object" &&
          cause !== null &&
          "code" in cause &&
          cause.code === -32602 &&
          "message" in cause &&
          typeof cause.message === "string" &&
          cause.message.includes("Secret consent changed")
        )
          setSecretChanged(true);
      }
      // A failed refresh cannot turn an unconfirmed decision into a successful one.
      try {
        await refresh();
      } catch {
        if (active.current) setError(true);
      }
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  };
  const resolvePreflight = async (approved?: number[]) => {
    if (!peer || locked.current || expired) return;
    locked.current = true;
    setBusy(true);
    setError(false);
    const convId = approval.conversationId ?? conversationId;
    try {
      await peer.call("approvals.resolve", {
        id: approval.id,
        decision: "allow",
        remember: false,
        ...(approved !== undefined ? { preflightApproved: approved } : {}),
        ...(convId ? { conversationId: convId } : {}),
      });
      await refresh();
    } catch {
      if (active.current) setError(true);
      try {
        await refresh();
      } catch {
        if (active.current) setError(true);
      }
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  };
  const resolveTrustProjectFolder = async () => {
    if (!peer || locked.current || expired) return;
    locked.current = true;
    setBusy(true);
    setError(false);
    const convId = approval.conversationId ?? conversationId;
    try {
      await peer.call("approvals.resolve", {
        id: approval.id,
        decision: "allow",
        remember: false,
        trustProjectFolder: true,
        ...(convId ? { conversationId: convId } : {}),
      });
      await refresh();
    } catch {
      if (active.current) setError(true);
      try {
        await refresh();
      } catch {
        if (active.current) setError(true);
      }
    } finally {
      locked.current = false;
      if (active.current) setBusy(false);
    }
  };
  if (approval.connectorNetworkSite)
    return (
      <section
        tabIndex={-1}
        id={mirror ? undefined : `approval-${approval.id}`}
        className={`${styles.approval} ${inbox ? styles.inbox : lively.card}`}
        aria-label={t("approval.label")}
        data-chat-awaiting
      >
        <header>
          <span aria-hidden="true">
            <Icon name="link" />
          </span>
          <strong>{text.title}</strong>
        </header>
        <div className={styles.url}>
          <strong className={styles.networkHost}>{approval.connectorNetworkSite}</strong>
          <small>{t("connectors.network.requestNote")}</small>
        </div>
        {error && <p role="alert">{t("approval.error")}</p>}
        <footer>
          <label className={styles.check}>
            <input
              type="checkbox"
              checked={networkRemember}
              disabled={!peer || busy || expired}
              onChange={(event) => setNetworkRemember(event.currentTarget.checked)}
            />
            {t("approval.scope.network", { host: approval.connectorNetworkSite })}
          </label>
          <div className={styles.actions}>
            <Button
              variant="secondary"
              disabled={!peer || busy || expired}
              onClick={() => void resolve("deny")}
            >
              {t("approval.deny")}
            </Button>
            <Button
              loading={busy}
              disabled={!peer || expired || !networkRemember}
              onClick={() => void resolve("allow")}
            >
              {t("connectors.network.allowRemember")}
            </Button>
          </div>
        </footer>
      </section>
    );
  const connector = approval.connectorConsent;
  const yoloSkip = yoloNotCoveredText(approval, t);
  const windowsDirectRun = isWindowsDirectRunApproval(approval);
  const directRun = isDirectRunApproval(approval);
  const outsideWrite = approval.facts.some(
    (fact) => fact.kind === "warning" && fact.value === "outside_workplace_write",
  );
  const tokenCard = secretNames.length > 0;
  const tokenCwd = tokenCard ? text.facts.find((fact) => fact.kind === "cwd")?.value : undefined;
  const facts = [
    ...new Map(text.facts.map((fact) => [JSON.stringify(fact), fact])).values(),
  ].filter(
    (fact) =>
      // A token card shows the command, tokens and folder as its own rows (brain adds the
      // token line for the phone and notifications).
      !(
        tokenCard &&
        (fact.kind === "program" ||
          fact.kind === "cwd" ||
          (fact.kind === "warning" &&
            /^(访问令牌（不会显示值）|Access tokens \(values hidden\)):/.test(fact.value)))
      ) &&
      (!connector?.display ||
        !(
          (fact.kind === "read" &&
            [connector.connectorId, connector.display.tool].includes(fact.value)) ||
          (fact.kind === "warning" &&
            /^(记住授权的实际范围|Actual scope of remembered permission):/.test(fact.value) &&
            fact.value.includes(connector.connectorId))
        )) &&
      // Acceptance 2026-11-20: "cannot remember this approval" next to a working "Always allow"
      // for a routine's script; the pinned approval is exactly that script's content.
      !(canPreauthorize && fact.kind === "warning" && fact.value === "incomplete_analysis") &&
      !(
        directRun &&
        fact.kind === "warning" &&
        (fact.value === "outside_sandbox" || fact.value === t("facts.value.outside_sandbox"))
      ) &&
      !(windowsDirectRun && isWindowsRunDisclosureFact(fact, t)) &&
      !(
        fact.kind === "program" &&
        (fact.value.startsWith("script-file:") || fact.value === approval.command)
      ),
  );
  const writes = facts.filter((fact) => fact.kind === "write");
  const deleteRisk =
    approval.facts.some(
      (fact) => fact.kind === "warning" && /delete|remove_workplace_root/.test(fact.value),
    ) || approval.explanation?.some((step) => /delete|remove_workplace_root/.test(step.code));
  // The summary already names what the command touches; only the delete warning adds to it.
  const commandLead =
    approval.command &&
    (("lead" in text && text.lead) ||
      (deleteRisk
        ? t("approval.commandDeleteLead")
        : approval.plainSummary?.targetLabel
          ? undefined
          : t(writes.length ? "approval.commandWriteLead" : "approval.commandLead")));
  const sandboxService = isServiceApproval(approval);
  const serviceTarget = approval.facts.findLast((fact) => fact.kind === "network")?.value;
  const systemService = (approval.explanation ?? []).some(
    (step) => step.code === "system_service_once",
  );
  const serviceLabel = !systemService ? serviceTarget : systemServiceLabel(serviceTarget, t);
  // The subtitle names the program (127.0.0.1:5037 · adb); "Why am I asked?" keeps the full path.
  const serviceProgram = approval.facts
    .filter((fact) => fact.kind === "program")
    .map((fact) => fact.value.split(/[/\\]/).pop() || fact.value)
    .join(", ");
  const connectorCall = approval.connectorCall;
  // Routine cards keep the brain's title, which leads with the routine's name.
  const title =
    connectorCall && !approval.routineRunId
      ? t("approval.connectorTitle", {
          bot: connectorCall.bot,
          name: connectorCall.name,
          tool: connectorToolLabel(connectorCall, language, t),
        })
      : text.title;
  const remoteTarget =
    approval.editorSession === true ||
    approval.isolation.reason === "acp_editor_terminal_unisolated" ||
    (approval.isolation.reason === "windows_unisolated" && window.pibot.platform !== "win32") ||
    (approval.grantScope !== undefined &&
      "target" in approval.grantScope &&
      !!approval.grantScope.target &&
      approval.grantScope.target !== "local") ||
    approval.facts.some(
      (fact) => fact.kind === "warning" && /^(?:执行设备|Execution device):\s/.test(fact.value),
    ) ||
    (approval.localized?.en.facts.some(
      (fact) => fact.kind === "warning" && /^Execution device:\s/.test(fact.value),
    ) ??
      false);
  const phoneStep = approval.category === "phone_control" && approval.risk !== "danger";
  // "Allow in this conversation" takes the place of the round on a phone card.
  const conversationOffer = paused ? undefined : offersConversation(approval);
  const canAllowPhone = conversationOffer === "phone";
  const canAllowRound =
    !paused &&
    !conversationOffer &&
    approval.explanation?.some((step) => step.code === "run_allowable");
  // Recoverable work outside the sandbox: "always" is a button of its own, not a checkbox.
  const outsideCommand =
    canRemember && approval.grantScope?.kind === "outside_command"
      ? approval.grantScope
      : undefined;
  const readFolder = readFolderToRemember(approval);
  const scopes = [
    ...(!approval.connectorConsent &&
    !approval.searchDisclosure &&
    !outsideCommand &&
    (canRemember || canPreauthorize)
      ? [
          {
            id: "remember",
            text:
              !canPreauthorize && readFolder
                ? t("approval.scope.readFolder", { folder: readFolder })
                : t(
                    canPreauthorize
                      ? "approval.scope.routine"
                      : approval.grantScope?.kind === "folder" ||
                          approval.grantScope?.kind === "workplace"
                        ? "approval.scope.folder"
                        : "approval.scope.future",
                  ),
            run: () => resolve("allow", true),
          },
        ]
      : []),
    ...(directRunRemember
      ? [
          {
            id: "command",
            text: t("approval.scope.command"),
            run: () => resolve("allow", true),
          },
        ]
      : []),
    ...(canRememberSecrets
      ? [
          {
            id: "tokens",
            text: t("approval.scope.tokens", {
              names: secretNames.join(t("tool.group.separator")),
            }),
            run: () => resolve("allow", false, false, true),
          },
        ]
      : []),
    ...(canAllowRound
      ? [
          {
            id: "round",
            text: t("approval.scope.round"),
            run: () => resolve("allow", false, false, false, true),
          },
        ]
      : []),
    ...(!paused && (approval.conversationWebDomain || approval.taskWebRead)
      ? [
          {
            id: "web",
            text: t(
              approval.taskWebRead ? "approval.scope.taskWeb" : "approval.scope.conversationWeb",
            ),
            run: () => resolve("allow", false, true),
          },
        ]
      : []),
  ];
  const scope = scopes.find((option) => option.id === selectedScope) ?? scopes[0];
  const disabled = !peer || busy || expired;
  const preflightItems = approval.preflightItems;
  const hasPreflight = !!preflightItems?.length;
  const plainSummary = approval.plainSummary;
  const recommendDeny = !hasPreflight && plainSummary?.recommended === "deny";
  const collapseTechnical = !!plainSummary && !tokenCard && !modelOptions && !hasPreflight;
  const canQuickAllow =
    !hasPreflight &&
    !recommendDeny &&
    !error &&
    !expired &&
    !paused &&
    !retain &&
    approval.risk !== "danger" &&
    !approval.connectorConsent &&
    !approval.searchDisclosure;
  // The middle button is "allow this round", "in this conversation" (a phone, or a command whose
  // effect is unknown) or "always" (recoverable work outside the sandbox); a folder, task or
  // website scope is one of the "don't ask again" choices instead.
  const quickAllow =
    canQuickAllow && conversationOffer
      ? {
          label: t("approval.allowPhoneConversation"),
          disabled,
          onClick: () => void resolve("allow", false, true),
        }
      : canQuickAllow && outsideCommand
        ? {
            label: t("approval.allowKindAlways"),
            disabled,
            onClick: () => void resolve("allow", true),
          }
        : canQuickAllow && canAllowRound
          ? {
              label: t("approval.allowRound"),
              disabled: disabled || secretChanged || quoteChanged,
              onClick: () => void resolve("allow", false, false, false, true),
            }
          : undefined;
  const roundOnlyScope = scope?.id === "round";
  const allowLabel = t(
    retain && roundOnlyScope
      ? "approval.allowRound"
      : (retain && scope) || connectorChoice !== "once"
        ? "approval.allowRemember"
        : approval.searchDisclosure
          ? "search.allow"
          : isRoutineCard
            ? "routines.allowOnce"
            : canAllowPhone
              ? "approval.allowStep"
              : conversationOffer
                ? "approval.allowJustOnce"
                : "approval.allowOnce",
  );
  const runAllow = () => void (retain && scope ? scope.run() : resolve("allow"));
  const displayTitle = hasPreflight
    ? t("approval.preflight.title")
    : approval.searchDisclosure
      ? t(
          approval.searchDisclosure.provider === "keyless"
            ? "search.keylessDisclosure"
            : approval.searchDisclosure.provider === "bing"
              ? "search.bingDisclosure"
              : "search.chatDisclosure",
        )
      : title;
  const countdown =
    remaining > 0 ? (
      <small
        role="timer"
        className={lively.approvalTimer}
        data-closing={remaining <= 60 || undefined}
        aria-label={t("approval.countdown", { time: approvalCountdown(remaining) })}
      >
        {t("approval.waitTime", { time: approvalCountdown(remaining) })}
        {remaining <= 60 && (
          <span className={lively.visuallyHidden} role="status">
            {t("approval.minuteLeft")}
          </span>
        )}
      </small>
    ) : undefined;
  const technicalBlock = (
    <>
      {tokenCard ? (
        <>
          <dl className={styles.facts}>
            {approval.command && (
              <div>
                <dt>{t("approval.row.command")}</dt>
                <dd>
                  <code style={{ overflowWrap: "anywhere" }}>{approval.command}</code>
                </dd>
              </div>
            )}
            <div>
              <dt>{t("approval.row.tokens")}</dt>
              <dd>
                {t("approval.tokensHidden", {
                  names: secretNames.join(t("tool.group.separator")),
                })}
              </dd>
            </div>
            {tokenCwd && (
              <div>
                <dt>{t("approval.row.cwd")}</dt>
                <dd>{tokenCwd}</dd>
              </div>
            )}
          </dl>
          <p className={styles.note}>{t("approval.tokenInjection")}</p>
        </>
      ) : sandboxService ? (
        // The website card's target block: inset like the rest of the card, sentence in grey.
        <div className={styles.url}>
          {serviceLabel} · {serviceProgram}
          <small>
            {t(systemService ? "facts.value.system_service" : "facts.value.local_service")}
          </small>
        </div>
      ) : (
        approval.command && (
          <pre className={styles.command}>
            <code>{approval.command}</code>
          </pre>
        )
      )}
      {approval.url && (
        <div className={styles.url}>
          {approval.url}
          <small>{approval.domain}</small>
        </div>
      )}
      <ApprovalExplanation
        {...approvalExplanation(approval, t)}
        collapsedTitle={t("approval.whyAsk")}
      />
      <dl className={styles.facts}>
        {facts.map((fact) => (
          <div
            key={JSON.stringify(fact)}
            className={
              fact.risk === "danger" || (deleteRisk && fact.kind === "write")
                ? styles.risk
                : undefined
            }
          >
            <dt>{fact.label ?? t(`facts.${fact.labelKey ?? fact.kind}`)}</dt>
            <dd style={fact.kind === "write" ? { whiteSpace: "pre-wrap" } : undefined}>
              {fact.labelKey === "videoModel" && modelOptions ? (
                <Combobox
                  {...comboboxText}
                  label={t("video.model")}
                  placeholder={t("models.selectModel")}
                  hideLabel
                  variant="pill"
                  options={modelOptions}
                  value={modelOption?.id ?? ""}
                  disabled={busy || expired}
                  onValueChange={(id) => {
                    setModelOptionId(id);
                    setQuoteChanged(false);
                    setError(false);
                  }}
                />
              ) : systemService && fact.kind === "network" && fact.value === serviceTarget ? (
                <details>
                  <summary>{t("approval.systemServiceDetails")}</summary>
                  {fact.value}
                </details>
              ) : fact.labelKey === "diff" && approvalFactText(fact, t).length > 320 ? (
                <details>
                  <summary>{t("approval.showDiff")}</summary>
                  {approvalFactText(fact, t)}
                </details>
              ) : (
                approvalFactText(fact, t)
              )}
            </dd>
          </div>
        ))}
        {approval.outward?.fields?.map(({ label, value }, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two fields can hold the same text
          <div key={index}>
            <dt>{label ?? t("facts.filled")}</dt>
            <dd style={{ whiteSpace: "pre-wrap" }}>{value}</dd>
          </div>
        ))}
      </dl>
    </>
  );
  return (
    <section
      tabIndex={-1}
      data-command-approval={!!approval.command || undefined}
      id={mirror ? undefined : `approval-${approval.id}`}
      aria-label={t("approval.label")}
      data-chat-awaiting
      onKeyDown={(event) => {
        if (
          event.target !== event.currentTarget ||
          event.key !== "Enter" ||
          disabled ||
          secretChanged ||
          quoteChanged ||
          recommendDeny ||
          hasPreflight ||
          event.repeat
        )
          return;
        event.preventDefault();
        runAllow();
      }}
    >
      <span role="status" className={lively.visuallyHidden}>
        {displayTitle}
      </span>
      <ActionCard
        className={lively.approvalCard}
        title={displayTitle}
        tone={approval.risk === "danger" ? "danger" : "confirmation"}
        variant={inbox ? "compact" : "chat"}
        icon={
          <Icon
            name={
              approval.risk === "danger"
                ? "warning"
                : approval.category === "phone_control"
                  ? "phone"
                  : tokenCard
                    ? "key"
                    : ["write_file", "read_file", "list_dir"].includes(approval.category)
                      ? "file"
                      : ["connector", "web"].includes(approval.category)
                        ? "link"
                        : "terminal"
            }
          />
        }
        headerEnd={countdown}
        dismiss={
          recommendDeny
            ? error || expired
              ? { label: t("common.retry"), onClick: () => void refresh() }
              : undefined
            : {
                label: t("approval.deny"),
                disabled,
                onClick: () => void resolve("deny"),
              }
        }
        alternate={
          hasPreflight
            ? {
                label: t("approval.preflight.allowSelected"),
                disabled: disabled || selectedPreflight.length === 0,
                onClick: () => void resolvePreflight([...selectedPreflight].sort((a, b) => a - b)),
              }
            : recommendDeny
              ? {
                  label: allowLabel,
                  loading: busy,
                  disabled: disabled || secretChanged || quoteChanged,
                  onClick: runAllow,
                }
              : error || expired
                ? { label: t("common.retry"), onClick: () => void refresh() }
                : quickAllow
        }
        primary={
          hasPreflight
            ? {
                label: t("approval.preflight.allowAll"),
                loading: busy,
                disabled,
                onClick: () => void resolvePreflight(undefined),
              }
            : recommendDeny
              ? {
                  label: t("approval.deny"),
                  disabled,
                  onClick: () => void resolve("deny"),
                }
              : {
                  label: allowLabel,
                  loading: busy,
                  disabled: disabled || secretChanged || quoteChanged,
                  onClick: runAllow,
                }
        }
        supplementary={
          !hasPreflight &&
          scope && (
            <div className={lively.scope}>
              <label className={styles.check}>
                <input
                  type="checkbox"
                  checked={retain}
                  disabled={disabled}
                  onChange={(event) => setRetain(event.currentTarget.checked)}
                />
                {t(
                  scopes.length === 1 && roundOnlyScope
                    ? "approval.dontAskThisRound"
                    : "approval.dontAskAgain",
                )}
              </label>
              {scopes.length === 1 ? (
                roundOnlyScope ? null : (
                  <small>{scope.text}</small>
                )
              ) : (
                <select
                  aria-label={t("approval.rememberScope")}
                  value={scope.id}
                  disabled={disabled}
                  onChange={(event) => setSelectedScope(event.currentTarget.value)}
                >
                  {scopes.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.text}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )
        }
      >
        {context && (
          <p className={styles.context}>
            {t("group.approvalContext", { name: context.botName, group: context.groupName })}
          </p>
        )}
        {approval.afterUntrustedSource && (
          <p role="note" className={lively.untrustedBanner}>
            <Icon name="warning" size={14} />
            <span>{t("approval.afterUntrusted", { source: approval.afterUntrustedSource })}</span>
          </p>
        )}
        {plainSummary && (
          <div className={lively.plainSummary}>
            <div className={lively.plainChips}>
              {plainSummary.concerns.map((concern) => (
                <Chip
                  key={concern}
                  tone={
                    approval.risk === "danger"
                      ? "danger"
                      : concern === "account_money" || concern === "privacy"
                        ? "warn"
                        : "neutral"
                  }
                >
                  {t(`approval.concern.${concern}`)}
                </Chip>
              ))}
              {approval.category === "phone_control" && (
                <Chip tone={approval.risk === "danger" ? "danger" : "neutral"}>
                  {t("approval.concern.phone")}
                </Chip>
              )}
              {!hasPreflight && !phoneStep && (
                <Chip tone={plainSummary.undoable ? "ok" : "warn"}>
                  {t(plainSummary.undoable ? "approval.undoable" : "approval.notUndoable")}
                </Chip>
              )}
            </div>
            {plainSummary.targetLabel && (
              <p className={lively.plainTarget}>
                {pickLocalized(plainSummary.targetLabel, language)}
              </p>
            )}
            {plainSummary.dataExposure && (
              <p className={lively.plainNote}>
                {pickLocalized(plainSummary.dataExposure, language)}
              </p>
            )}
            {plainSummary.denyImpact && (
              <p className={lively.plainNote}>{pickLocalized(plainSummary.denyImpact, language)}</p>
            )}
          </div>
        )}
        {hasPreflight && preflightItems && (
          <ul className={lively.preflightList}>
            {preflightItems.map((item, index) => {
              const checked = selectedPreflight.includes(index);
              return (
                <li key={`${item.kind}:${item.target}`} className={lively.preflightItem}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    aria-label={item.target}
                    onChange={(event) => {
                      const nextChecked = event.currentTarget.checked;
                      setSelectedPreflight((previous) =>
                        nextChecked
                          ? [...new Set([...previous, index])]
                          : previous.filter((value) => value !== index),
                      );
                    }}
                  />
                  <div className={lively.preflightItemText}>
                    <div className={lively.preflightItemHead}>
                      <Chip>{t(`approval.preflight.kind.${item.kind}`)}</Chip>
                      <strong>{item.target}</strong>
                    </div>
                    {item.why && <small>{item.why}</small>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {yoloSkip && <p className={styles.warning}>{yoloSkip}</p>}
        {!approval.isolation.available &&
          (windowsDirectRun ||
            approval.isolation.reason !== "windows_unisolated" ||
            approval.command) && (
            <p className={styles.warning}>
              {windowsDirectRun
                ? t("facts.value.windows_unisolated")
                : [
                    t(remoteTarget ? "isolation.warning.device" : "isolation.warning"),
                    isolationReasonText(
                      approval.isolation.reason,
                      t,
                      approval.isolation.windowsYoloConsent,
                    ),
                  ]
                    .filter(Boolean)
                    .join(" ")}
            </p>
          )}
        {commandLead && <p className={deleteRisk ? styles.risk : styles.context}>{commandLead}</p>}
        {!commandLead &&
          (originalModel || approval.category === "phone_control") &&
          !canAllowPhone &&
          "lead" in text &&
          text.lead && <p className={styles.context}>{text.lead}</p>}
        {canAllowPhone && (
          <p className={styles.context}>
            {t("approval.phoneConversationHint")}
            {language === "zh" ? "" : " "}
            {t("approval.phoneConversationTakeBack")}
          </p>
        )}
        {conversationOffer === "command" && (
          <p className={styles.context}>
            {t("approval.commandConversationHint")}
            {language === "zh" ? "" : " "}
            {t("approval.phoneConversationTakeBack")}
          </p>
        )}
        {outsideCommand && (
          <p className={styles.context}>
            {!outsideCommand.shape.startsWith("git ") &&
              `${t("approval.outsideCommandScripts")}${language === "zh" ? "" : " "}`}
            {t("approval.outsideCommandHint", { command: outsideCommand.shape })}
          </p>
        )}
        {!paused && !canAllowPhone && phoneStep && (
          <div className={styles.context}>
            <span>{t("approval.phoneControlAlwaysHint")}</span>{" "}
            <Button variant="ghost" onClick={() => openSettings("permissions")}>
              {t("approval.openPermissionsSettings")}
            </Button>
          </div>
        )}
        {approval.screenshot && (
          // The phone screen the step was judged on, so the person can check its target.
          <img
            className={lively.phoneShot}
            src={`data:${approval.screenshot.mimeType};base64,${approval.screenshot.data}`}
            alt={t("approval.phoneScreenshot")}
          />
        )}
        {approval.risk === "danger" && (
          <p className={styles.risk}>
            {t(directRunRemember ? "approval.dangerReview" : "approval.danger")}
          </p>
        )}
        {directRun && !windowsDirectRun && conversationOffer !== "command" && (
          <p className={approval.risk === "danger" ? styles.risk : styles.context}>
            {t("facts.value.outside_sandbox")}
          </p>
        )}
        {approval.searchDisclosure && (
          <p>
            {t(
              approval.searchDisclosure?.provider === "keyless"
                ? "search.keylessDisclosure"
                : approval.searchDisclosure?.provider === "bing"
                  ? "search.bingDisclosure"
                  : "search.chatDisclosure",
            )}
            <br />
            {t("search.querySummary", { query: approval.searchDisclosure.querySummary })}
          </p>
        )}
        {collapseTechnical ? (
          // Who gets a message, or that it could not be read, is seen before Allow without a click.
          <details
            className={
              approval.outward
                ? `${lively.technicalDetails} ${lively.outwardDetails}`
                : lively.technicalDetails
            }
            open={!!approval.outward}
          >
            <summary>{t("approval.technicalDetails")}</summary>
            <div className={lively.technicalDetailsBody}>{technicalBlock}</div>
          </details>
        ) : (
          technicalBlock
        )}
        {!paused && approval.repeatSuggestion && (
          <div className={lively.repeatBanner}>
            {approval.repeatSuggestion.projectFolder ? (
              <>
                <p>
                  {t("approval.repeat.projectFolder", {
                    count: approval.repeatSuggestion.count,
                  })}
                </p>
                <Button
                  variant="secondary"
                  disabled={disabled}
                  loading={busy}
                  onClick={() => void resolveTrustProjectFolder()}
                >
                  {t("approval.repeat.trustProjectFolder")}
                </Button>
              </>
            ) : (
              <p>
                {t("approval.repeat.rememberTip", {
                  count: approval.repeatSuggestion.count,
                })}
              </p>
            )}
          </div>
        )}
        {/* The lasting way is the topic's folder (like /add-dir), never this card. */}
        {outsideWrite && (
          <div className={styles.context}>
            <p>{t("approval.outsideWriteFolderHint")}</p>
            {!paused && approval.canAddWritableFolder && (
              <Button
                variant="secondary"
                disabled={!peer || busy || expired}
                loading={folder.picking}
                onClick={() => void folder.add()}
              >
                {t("approval.addWritableFolder")}
              </Button>
            )}
            {folder.picking && <p role="status">{t("folders.picking")}</p>}
            {folder.error && <p role="alert">{t(folder.error)}</p>}
          </div>
        )}
        {context &&
          canRemember &&
          approval.category === "write_file" &&
          approval.grantScope?.kind === "workplace" && (
            <p className={styles.context}>{t("approval.groupWriteHint")}</p>
          )}
        {!paused && approval.connectorConsent && (
          <ConnectorApprovalScope
            request={approval.connectorConsent}
            choice={connectorChoice}
            setChoice={setConnectorChoice}
            disabled={busy || expired}
          />
        )}

        {winNativeOffer && (
          <div className={styles.context}>
            <p>{t("permissions.wsl.nativeCardPrompt")}</p>
            <div>
              <Button
                variant="secondary"
                disabled={disabled || wslIsolation.busy}
                onClick={() => void wslIsolation.run({ action: "installNative", confirm: true })}
              >
                {t("permissions.wsl.nativeCardAction")}
              </Button>
            </div>
          </div>
        )}
        {windowsConsentOffer && !consenting && (
          <details>
            <summary>{t("approval.reviewDetails")}</summary>
            <Button variant="ghost" disabled={disabled} onClick={() => setConsenting(true)}>
              {t("approval.windowsConsentAgree")}
            </Button>
          </details>
        )}
        {approval.searchDisclosure && (
          <details>
            <summary>{t("approval.reviewDetails")}</summary>
            <Button variant="ghost" onClick={() => openSettings("models")}>
              {t("search.changeService")}
            </Button>
          </details>
        )}
        {windowsConsentOffer && consenting && (
          <WindowsConsentPanel
            busy={busy}
            disabled={!peer || busy || expired}
            cancel={() => setConsenting(false)}
            agree={() => void resolve("allow", false, false, false, true, true)}
          />
        )}
        {!paused && approval.taskWebRead && <p>{t("approval.taskWebsiteHint")}</p>}
        {!paused && approval.conversationWebDomain && (
          <p>{t("approval.conversationWebsiteHint", { domain: approval.conversationWebDomain })}</p>
        )}
        {directRunRemember && (
          <small>{t("approval.directRunRememberHint", directRunRemember)}</small>
        )}
        {!approval.connectorConsent && !outsideCommand && (canRemember || canPreauthorize) && (
          <small>{approvalRememberHint(approval, canPreauthorize, t)}</small>
        )}
        {isRoutineCard && !canPreauthorize && approval.nonPreauthorizableReason && (
          <small>{t(`routines.nonRememberable.${approval.nonPreauthorizableReason}`)}</small>
        )}
        {remaining === 0 && (
          <p role="status">{t(paused ? "approval.paused" : "approval.awaitingExpiry")}</p>
        )}
        {error && (
          <p role="alert" className={styles.risk}>
            {t(
              quoteChanged
                ? "errors.video_approval_changed"
                : secretChanged
                  ? "approval.secretChanged"
                  : drainingError
                    ? "approval.errorDraining"
                    : "approval.error",
            )}
          </p>
        )}
      </ActionCard>
    </section>
  );
}
