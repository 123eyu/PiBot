import {
  approvalExplanation,
  approvalFactText,
  approvalText,
  isDirectRunApproval,
  isolationReasonText,
  isWindowsDirectRunApproval,
  isWindowsRunDisclosureFact,
  readFolderToRemember,
} from "@pibot/client-core";
import { pickLocalized } from "@pibot/i18n";
import type { Approval } from "@pibot/protocol";
import { useRouter } from "expo-router";
import { Fragment } from "react";
import { Pressable, Text, View } from "react-native";
import { useLanguage, useLinkState, useSharedText, useText } from "../../runtime/context.tsx";
import { mono, radius, space, type } from "../../theme/scale.ts";
import { avatarColor, useColors } from "../../theme/use-theme.ts";
import { BotAvatar } from "../../ui/avatar.tsx";
import { Banner, Button, Switch } from "../../ui/controls.tsx";
import { Icon } from "../../ui/icons.tsx";
import { useTimeText } from "../../ui/time.ts";
import { useToast } from "../../ui/toast.tsx";
import { ConnectorNetworkDestination } from "../chat/messages/cards.tsx";
import { useApprovals } from "./approvals-context.tsx";
import {
  approvalLead,
  approvalTarget,
  isPiManagerApproval,
  isSecuritySettingsApproval,
  piRememberText,
} from "./card-facts.ts";
import { RiskTag } from "./RiskTag.tsx";
import { useApprovalDeadline } from "./use-approval-deadline.ts";
import {
  CONVERSATION_HINT,
  canAllowRound,
  canPreauthorize,
  canRemember,
  conversationOffer,
  needsSpecialReview,
  usePreflightSelection,
} from "./use-approvals.ts";
import { useApprovalSource } from "./where.ts";

/**
 * Inbox approval card: left accent edge, who & where + countdown, title, target command,
 * plain-language reason, then large Allow / Deny buttons and secondary links underneath.
 * Dangerous and special approvals keep their full native unlock and detail-review safeguards.
 */
export function ApprovalCard({
  approval,
  onOpen,
}: {
  approval: Approval;
  onOpen: (chooseItems?: boolean) => void;
}) {
  const colors = useColors(),
    t = useText(),
    language = useLanguage(),
    shared = useSharedText(),
    time = useTimeText(),
    toast = useToast(),
    router = useRouter(),
    mobile = useLinkState(),
    approvals = useApprovals(),
    source = useApprovalSource()(approval);
  const deadline = useApprovalDeadline(approval);
  const preflightSelection = usePreflightSelection();
  const text = approvalText(approval, language);
  const target = approvalTarget(approval, language, shared);
  const why = approvalExplanation(approval, shared).summary;
  const windowsDirectRun = isWindowsDirectRunApproval(approval);
  const directRun = windowsDirectRun || isDirectRunApproval(approval);
  const securitySettings = isSecuritySettingsApproval(approval);
  const special = needsSpecialReview(approval);
  const disabled =
    mobile.status !== "online" || special || approvals.action.busy || deadline.expired;
  const remembered = !!approvals.remember[approval.id];
  const pi = isPiManagerApproval(approval);
  const knowledge = text.facts.some((fact) => fact.labelKey === "library");
  const visibleFacts = text.facts.filter(
    (fact) =>
      (!knowledge || fact.labelKey || fact.kind === "warning") &&
      !(windowsDirectRun && isWindowsRunDisclosureFact(fact, shared)),
  );
  const lead = approvalLead(approval, language);
  const plainSummary = approval.plainSummary;
  const preflightItems = approval.preflightItems;
  const hasPreflight = !!preflightItems?.length;
  const plainTarget = plainSummary?.targetLabel
    ? pickLocalized(plainSummary.targetLabel, language)
    : undefined;
  const plainDataExposure = plainSummary?.dataExposure
    ? pickLocalized(plainSummary.dataExposure, language)
    : undefined;
  const readFolder = readFolderToRemember(approval);
  const rememberText = pi
    ? piRememberText(approval, shared)
    : readFolder
      ? shared("approval.scope.readFolder", { folder: readFolder })
      : t("remember");
  const decide = async (
    decision: "allow" | "deny",
    allowRun = false,
    allowConversation = false,
  ) => {
    const outcome = await approvals.resolve(approval, decision, { allowRun, allowConversation });
    if (outcome === undefined) return;
    toast(
      t(
        outcome === "superseded"
          ? "supersededToast"
          : outcome === "allow"
            ? "allowedToast"
            : "deniedToast",
      ),
    );
  };
  const muted = [type.caption, { color: colors.text2 }];
  const urgent = deadline.remaining > 0 && deadline.remaining <= 60_000;
  const edgeColor =
    approval.risk === "danger"
      ? colors.danger
      : source.look
        ? avatarColor(colors, source.look.color)
        : colors["action-card-decision"];
  const whereLabel = [
    source.where && source.where !== source.botName ? source.where : undefined,
    time.ago(approval.createdAt),
  ]
    .filter(Boolean)
    .join(" · ");

  const secondaryLinks: { key: string; label: string; disabled?: boolean; onPress: () => void }[] =
    [];
  const offer = special ? undefined : conversationOffer(approval, deadline.paused);
  // A tap or opening an app is neither undoable nor final, and the tag above names the phone.
  const phoneStep = approval.category === "phone_control" && approval.risk !== "danger";
  if (offer) {
    secondaryLinks.push({
      key: "phone",
      label: shared("approval.allowPhoneConversation"),
      disabled,
      onPress: () => void decide("allow", false, true),
    });
  }
  if (!special && canAllowRound(approval, deadline.paused)) {
    secondaryLinks.push({
      key: "round",
      label: shared("approval.allowRound"),
      disabled,
      onPress: () => void decide("allow", true),
    });
  }
  if (!special && (approval.preauthorizeDefault || canPreauthorize(approval)) && !deadline.paused) {
    secondaryLinks.push({
      key: "future",
      label: shared("routines.allowFutureScope"),
      disabled,
      onPress: onOpen,
    });
  }
  if (source.chat) {
    const chat = source.chat;
    secondaryLinks.push({
      key: "chat",
      label: t("openContext"),
      onPress: () => router.push(`/conversation/${chat.kind}/${chat.id}`),
    });
  }

  return (
    <View
      style={{
        marginHorizontal: space.page,
        borderRadius: radius.panel,
        backgroundColor: colors.card,
        boxShadow: colors["shadow-soft"],
        borderWidth: 1,
        borderColor: approval.risk === "danger" ? colors.danger : colors.b2,
        overflow: "hidden",
      }}
    >
      <View style={{ borderLeftWidth: 3, borderLeftColor: edgeColor }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={text.title}
          onPress={() => onOpen()}
          style={({ pressed }) => ({
            paddingTop: 12,
            paddingHorizontal: 14,
            paddingBottom: 6,
            gap: 8,
            backgroundColor: pressed ? colors.hover : "transparent",
          })}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            {source.look && <BotAvatar bot={source.look} size={22} state="waiting" />}
            <View
              style={{
                flex: 1,
                minWidth: 0,
                flexDirection: "row",
                alignItems: "center",
                gap: 4,
              }}
            >
              {!!source.botName && (
                <Text
                  numberOfLines={1}
                  style={[type.caption, { color: colors.text, fontWeight: "600" }]}
                >
                  {source.botName}
                </Text>
              )}
              {!!whereLabel && (
                <Text numberOfLines={1} style={[muted, { flexShrink: 1 }]}>
                  {source.botName ? `· ${whereLabel}` : whereLabel}
                </Text>
              )}
            </View>
            {deadline.time ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Icon name="clock" color={urgent ? colors.warn : colors.text2} size={13} />
                <Text
                  style={[
                    type.small,
                    {
                      color: urgent ? colors.warn : colors.text2,
                      fontVariant: ["tabular-nums"],
                    },
                  ]}
                >
                  {deadline.time}
                </Text>
              </View>
            ) : (
              <Text style={[type.small, { color: colors.warn }]}>{deadline.label}</Text>
            )}
          </View>

          <Text numberOfLines={2} style={[type.headName, { color: colors.text }]}>
            {hasPreflight ? shared("approval.preflight.title") : text.title}
          </Text>
          <RiskTag approval={approval} />

          {!!approval.afterUntrustedSource && (
            <Banner
              tone="warn"
              icon="warning"
              text={shared("approval.afterUntrusted", { source: approval.afterUntrustedSource })}
            />
          )}

          {hasPreflight && preflightItems && (
            <View style={{ gap: 6 }}>
              <Text style={[type.caption, { color: colors.text, fontWeight: "600" }]}>
                {t(
                  preflightItems.length === 1
                    ? "approvalPreflightCount.one"
                    : "approvalPreflightCount",
                  { count: preflightItems.length },
                )}
              </Text>
              {preflightItems.slice(0, 3).map((item) => (
                <View
                  key={`${item.kind}:${item.target}`}
                  style={{
                    paddingVertical: 6,
                    paddingHorizontal: 10,
                    borderRadius: radius.code,
                    backgroundColor: colors.tert,
                    gap: 2,
                  }}
                >
                  <Text
                    numberOfLines={1}
                    style={[type.caption, { color: colors.text, fontWeight: "600" }]}
                  >
                    {shared(`approval.preflight.kind.${item.kind}`)} · {item.target}
                  </Text>
                  {!!item.why && (
                    <Text numberOfLines={2} style={muted}>
                      {item.why}
                    </Text>
                  )}
                </View>
              ))}
            </View>
          )}

          {plainSummary && !hasPreflight && (
            <View style={{ gap: 6 }}>
              <View
                style={{
                  display: phoneStep ? "none" : "flex",
                  flexDirection: "row",
                  flexWrap: "wrap",
                  gap: 6,
                }}
              >
                {plainSummary.concerns.map((concern) => (
                  <View
                    key={concern}
                    style={{
                      paddingVertical: 2,
                      paddingHorizontal: 8,
                      borderRadius: radius.pill,
                      backgroundColor:
                        approval.risk === "danger"
                          ? colors.dangerBg
                          : concern === "account_money" || concern === "privacy"
                            ? colors.warnBg
                            : colors.tert,
                    }}
                  >
                    <Text
                      style={[
                        type.small,
                        {
                          color:
                            approval.risk === "danger"
                              ? colors.danger
                              : concern === "account_money" || concern === "privacy"
                                ? colors.warn
                                : colors.text2,
                        },
                      ]}
                    >
                      {shared(`approval.concern.${concern}`)}
                    </Text>
                  </View>
                ))}
                <View
                  style={{
                    paddingVertical: 2,
                    paddingHorizontal: 8,
                    borderRadius: radius.pill,
                    backgroundColor: plainSummary.undoable ? colors.okBg : colors.warnBg,
                  }}
                >
                  <Text
                    style={[type.small, { color: plainSummary.undoable ? colors.ok : colors.warn }]}
                  >
                    {shared(plainSummary.undoable ? "approval.undoable" : "approval.notUndoable")}
                  </Text>
                </View>
              </View>
              {!!plainTarget && (
                <Text numberOfLines={2} style={[type.body, { color: colors.text }]}>
                  {plainTarget}
                </Text>
              )}
              {!!plainDataExposure && (
                <Text numberOfLines={2} style={muted}>
                  {plainDataExposure}
                </Text>
              )}
            </View>
          )}

          {offer && (
            <Text style={muted}>
              {shared(CONVERSATION_HINT[offer])}
              {language === "zh" ? "" : " "}
              {shared("approval.phoneConversationTakeBackElsewhere")}
            </Text>
          )}

          {approval.connectorNetworkSite && (
            <ConnectorNetworkDestination host={approval.connectorNetworkSite} />
          )}
          {!approval.connectorNetworkSite && !plainSummary && !hasPreflight && !!target && (
            <Text
              numberOfLines={2}
              style={[
                mono(12.5),
                {
                  paddingVertical: 9,
                  paddingHorizontal: 11,
                  borderRadius: radius.code,
                  backgroundColor: colors.tert,
                  color: colors.text,
                  overflow: "hidden",
                },
              ]}
            >
              {target}
            </Text>
          )}
          {pi && !!lead && (
            <Text numberOfLines={3} style={muted}>
              {lead}
            </Text>
          )}
          {(pi || knowledge) &&
            visibleFacts.slice(0, 5).map((fact) => (
              <View
                key={`${fact.label ?? fact.kind}:${fact.value}`}
                style={{ flexDirection: "row", alignItems: "baseline", gap: 12 }}
              >
                <Text
                  style={[
                    type.caption,
                    { minWidth: 56, maxWidth: 112, flexShrink: 0, color: colors.text2 },
                  ]}
                >
                  {fact.label ?? shared(`facts.${fact.labelKey ?? fact.kind}`)}
                </Text>
                <Text numberOfLines={3} style={[type.caption, { flex: 1, color: colors.text }]}>
                  {approvalFactText(fact, shared)}
                </Text>
              </View>
            ))}
          {directRun ? (
            <Text style={muted}>
              {shared(
                windowsDirectRun ? "facts.value.windows_unisolated" : "facts.value.outside_sandbox",
              )}
            </Text>
          ) : (
            !!why &&
            !pi &&
            !offer &&
            !approval.connectorNetworkSite && (
              <Text numberOfLines={3} style={muted}>
                {why}
              </Text>
            )
          )}
          {!windowsDirectRun &&
            !approval.isolation.available &&
            approval.isolation.reason === "windows_unisolated" &&
            approval.command && (
              <Text style={muted}>
                {isolationReasonText(
                  approval.isolation.reason,
                  shared,
                  approval.isolation.windowsYoloConsent,
                )}
              </Text>
            )}
        </Pressable>

        {canRemember(approval) && !deadline.paused && !special && (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              paddingHorizontal: 14,
              paddingTop: 4,
            }}
          >
            <Text style={[muted, { flex: 1 }]}>{rememberText}</Text>
            <Switch
              label={rememberText}
              value={remembered}
              disabled={disabled}
              onValueChange={(value) =>
                approvals.setRemember((rows) => ({ ...rows, [approval.id]: value }))
              }
            />
          </View>
        )}

        {approvals.unsent?.approval.id === approval.id && (
          <View style={{ paddingHorizontal: 14, paddingTop: 10 }}>
            <Banner
              tone="warn"
              icon="warning"
              text={t("approvalNotSent")}
              action={
                mobile.status === "online" && !approvals.action.busy
                  ? { title: t("pendingRetry"), onPress: () => void approvals.retryUnsent() }
                  : undefined
              }
            />
          </View>
        )}

        <View style={{ paddingHorizontal: 14, paddingTop: 10, paddingBottom: 12, gap: 10 }}>
          {special ? (
            <Button
              size="lg"
              variant="prim"
              title={t("approvalOpen")}
              onPress={() => onOpen()}
              style={{
                borderRadius: radius.row,
                backgroundColor: colors.prim,
                borderColor: colors.prim,
              }}
            />
          ) : hasPreflight ? (
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => void decide("allow")}
                style={({ pressed }) => ({
                  flex: 1,
                  minHeight: 44,
                  paddingHorizontal: 12,
                  borderRadius: radius.row,
                  backgroundColor: colors.prim,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
                })}
              >
                <Text
                  numberOfLines={1}
                  style={[type.button, { color: colors.onPrim, fontWeight: "600" }]}
                >
                  {shared("approval.preflight.allowAll")}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={() => onOpen(preflightSelection)}
                style={({ pressed }) => ({
                  flex: 1,
                  minHeight: 44,
                  paddingHorizontal: 12,
                  borderRadius: radius.row,
                  backgroundColor: pressed ? colors.hover : colors.card,
                  borderWidth: 1,
                  borderColor: colors.b3,
                  alignItems: "center",
                  justifyContent: "center",
                })}
              >
                <Text numberOfLines={1} style={[type.button, { color: colors.text }]}>
                  {t(preflightSelection ? "approvalPreflightChoose" : "approvalPreflightDetails")}
                </Text>
              </Pressable>
            </View>
          ) : (
            <View style={{ flexDirection: "row", gap: 10 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => (directRun || securitySettings ? onOpen() : void decide("allow"))}
                style={({ pressed }) => ({
                  flex: 1,
                  minHeight: 44,
                  paddingHorizontal: 12,
                  borderRadius: radius.row,
                  backgroundColor: colors.prim,
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: 6,
                  opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
                })}
              >
                {approval.risk === "danger" && <Icon name="face" color={colors.onPrim} size={16} />}
                <Text
                  numberOfLines={1}
                  style={[type.button, { color: colors.onPrim, fontWeight: "600" }]}
                >
                  {approval.connectorNetworkSite || offer
                    ? shared(offer ? "approval.allowStep" : "connectors.network.allowRemember")
                    : t(
                        securitySettings
                          ? "approvalOpen"
                          : directRun || approval.risk === "danger"
                            ? "approvalReview"
                            : "allow",
                      )}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={() => void decide("deny")}
                style={({ pressed }) => ({
                  flex: 1,
                  minHeight: 44,
                  paddingHorizontal: 12,
                  borderRadius: radius.row,
                  backgroundColor: pressed ? colors.hover : colors.card,
                  borderWidth: 1,
                  borderColor: colors.b3,
                  alignItems: "center",
                  justifyContent: "center",
                  opacity: disabled ? 0.5 : 1,
                })}
              >
                <Text numberOfLines={1} style={[type.button, { color: colors.text }]}>
                  {t("deny")}
                </Text>
              </Pressable>
            </View>
          )}

          {secondaryLinks.length > 0 && (
            <View
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                justifyContent: "center",
                alignItems: "center",
                gap: 6,
              }}
            >
              {secondaryLinks.map((link, index) => (
                <Fragment key={link.key}>
                  {index > 0 && <Text style={[type.caption, { color: colors.text2 }]}>·</Text>}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ disabled: !!link.disabled }}
                    disabled={link.disabled}
                    hitSlop={8}
                    onPress={link.onPress}
                    style={{ opacity: link.disabled ? 0.5 : 1 }}
                  >
                    <Text
                      numberOfLines={1}
                      style={[type.caption, { color: colors.accent, fontWeight: "500" }]}
                    >
                      {link.label}
                    </Text>
                  </Pressable>
                </Fragment>
              ))}
            </View>
          )}
        </View>
      </View>
    </View>
  );
}
