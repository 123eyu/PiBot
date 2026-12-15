import type { ComputerPermissions } from "@pibot/computer-use-contract/full";
import { credentialStoreKey } from "@pibot/i18n";
import type { BuiltinRoleView } from "@pibot/protocol";
import { avatarColors, avatarEyes, avatarShapes, hostPlatform, useT } from "@pibot/renderer-kit";
import { Avatar, Icon, type IconName, IconTile, Logo, OneLineText } from "@pibot/ui";
import styles from "./welcome.module.css";

export interface StageModelState {
  status: "idle" | "waiting-browser" | "waiting-ollama" | "connected";
  providerName?: string;
  modelName?: string;
  via?: boolean;
}

export interface StageHelperState {
  name: string;
  roleName: string;
  avatar: BuiltinRoleView["avatar"];
}

export interface StageExternalAgentState {
  id?: string;
  name: string;
  avatarImage?: string | null;
  avatarColor?: string | null;
}

export interface WelcomeStageProps {
  step: number;
  model: StageModelState;
  hasPiModel: boolean;
  helper?: StageHelperState;
  helperSkipped?: boolean;
  externalAgent?: StageExternalAgentState;
  readyTarget?: "pi" | "external";
  permissions?: ComputerPermissions["items"];
}

const DEFAULT_PRIVACY = { icon: "lock" as const, key: "welcome.privacy.intro" as const };
const PRIVACY_BY_STEP: readonly {
  icon: IconName;
  key: `welcome.privacy.${"intro" | "model" | "helper" | "permissions" | "chat"}`;
}[] = [
  DEFAULT_PRIVACY,
  { icon: "key", key: "welcome.privacy.model" },
  { icon: "users", key: "welcome.privacy.helper" },
  { icon: "eye", key: "welcome.privacy.permissions" },
  { icon: "shield", key: "welcome.privacy.chat" },
];

/**
 * Left-hand visual stage for onboarding. Pi stays mounted across all five steps so CSS
 * transitions move and scale the same avatar instead of swapping elements. The stage is
 * decorative (`aria-hidden`); its privacy note is echoed in the decision pane for screen readers.
 */
export function WelcomeStage({
  step,
  model,
  hasPiModel,
  helper,
  helperSkipped,
  externalAgent,
  readyTarget,
  permissions,
}: WelcomeStageProps) {
  const t = useT();
  const privacy = PRIVACY_BY_STEP[step] ?? DEFAULT_PRIVACY;
  // On Step 1 (Model), keep Pi's model-connection preview visible while configuring a model;
  // on Steps 2-4 without a Pi model, hand the centered hero spotlight to the external agent.
  const showExternalSolo = step >= 2 && !hasPiModel && !!externalAgent;
  const showPair = step > 0 && hasPiModel && !!externalAgent;
  const actorMode = showExternalSolo ? "external-solo" : showPair ? "pair" : "pi-only";
  const hasVisibleHelper = (step === 2 || step === 4) && hasPiModel && !!helper && !helperSkipped;
  const showExternalActor = !!externalAgent && (showExternalSolo || showPair);

  const hasCompanion = (hasPiModel && !!helper && !helperSkipped) || showPair;
  const stageMode =
    step === 0
      ? "intro"
      : step === 1
        ? actorMode === "external-solo"
          ? "external-solo"
          : actorMode === "pair"
            ? "pair"
            : "model"
        : step === 2
          ? showExternalSolo
            ? "external-solo"
            : showPair
              ? "pair"
              : hasVisibleHelper
                ? "helper"
                : "helper-solo"
          : step === 3
            ? "permissions"
            : showExternalSolo
              ? "external-solo"
              : hasCompanion
                ? "chat-pair"
                : "chat-solo";

  const bubble =
    step === 0
      ? t("welcome.stage.hello")
      : step === 1 && showExternalSolo && externalAgent
        ? t("welcome.stage.externalReadyBubble", { name: externalAgent.name })
        : step === 1 && showPair && externalAgent
          ? t("welcome.stage.pairReadyBubble", { name: externalAgent.name })
          : step === 1 && model.status === "connected"
            ? t("welcome.stage.connectedBubble")
            : step === 2 && showExternalSolo && externalAgent
              ? t("welcome.stage.externalReadyBubble", { name: externalAgent.name })
              : step === 2 && showPair && externalAgent && hasVisibleHelper && helper
                ? t("welcome.stage.pairWithHelperBubble", {
                    agent: externalAgent.name,
                    helper: helper.name,
                  })
                : step === 2 && showPair && externalAgent
                  ? t("welcome.stage.pairReadyBubble", { name: externalAgent.name })
                  : step === 2 && hasVisibleHelper && helper
                    ? t("welcome.stage.helperWelcome", { name: helper.name })
                    : step === 2 && hasPiModel && helperSkipped
                      ? t("welcome.stage.helperSolo")
                      : step === 4 && showExternalSolo && externalAgent
                        ? t("welcome.stage.externalChatBubble", { name: externalAgent.name })
                        : step === 4 && showPair && externalAgent
                          ? t("welcome.stage.pairChatBubble", { name: externalAgent.name })
                          : step === 4
                            ? t("welcome.stage.readyBubble")
                            : undefined;

  const piSize = showPair
    ? step === 3
      ? 82
      : hasVisibleHelper
        ? 84
        : step === 4
          ? 98
          : 92
    : step === 1 || step === 3
      ? 104
      : 118;

  const externalSize = showExternalSolo
    ? step === 1 || step === 2 || step === 3
      ? 104
      : 118
    : step === 3
      ? 82
      : hasVisibleHelper
        ? 80
        : step === 4
          ? 98
          : 92;

  const permRows =
    permissions && permissions.length > 0
      ? permissions.slice(0, 3)
      : ([
          { kind: "accessibility", status: "not_determined" },
          { kind: "screen", status: "not_determined" },
          { kind: "automation", status: "not_determined" },
        ] as const);

  return (
    <aside
      className={styles.stage}
      aria-hidden="true"
      data-stage-mode={stageMode}
      data-actor-mode={actorMode}
    >
      <div className={styles.stageBrand}>
        <Logo size={24} />
        <span>{t("app.name")}</span>
      </div>

      <div className={styles.stageScene}>
        {bubble && (
          <div className={styles.stageBubble} data-position={stageMode}>
            {bubble}
          </div>
        )}

        {step === 0 && (
          <>
            <span className={`${styles.stagePill} ${styles.stagePillTeam}`}>
              <IconTile icon="users" tone="violet" size="sm" />
              <OneLineText>{t("welcome.stage.pillTeam")}</OneLineText>
            </span>
            <span className={`${styles.stagePill} ${styles.stagePillLocal}`}>
              <IconTile icon="home" tone="teal" size="sm" />
              <OneLineText>{t("welcome.stage.pillLocal")}</OneLineText>
            </span>
            <span className={`${styles.stagePill} ${styles.stagePillApproval}`}>
              <IconTile icon="shield" tone="orange" size="sm" />
              <OneLineText>{t("welcome.stage.pillApproval")}</OneLineText>
            </span>
          </>
        )}

        {step === 3 && (
          <div className={styles.stageWindow}>
            <div className={styles.stageWindowDots}>
              <span />
              <span />
              <span />
            </div>
            <ul className={styles.stagePermList}>
              {permRows.map((item) => (
                <li key={item.kind} className={styles.stagePermRow} data-status={item.status}>
                  <span className={styles.stagePermLamp} />
                  <span>{t(`computerUse.permission.${item.kind}`)}</span>
                </li>
              ))}
            </ul>
            <span className={styles.stageCursor}>
              <Icon name="cursor" size={18} />
            </span>
          </div>
        )}

        <div
          className={styles.stageActors}
          data-stage-mode={stageMode}
          data-actor-mode={actorMode}
        >
          <div
            className={styles.stagePiWrap}
            data-subdued={showExternalSolo || undefined}
            data-spotlight={step === 4 && showPair && readyTarget === "pi" ? true : undefined}
          >
            <div className={styles.stagePiFloat}>
              <Avatar
                shape="blob"
                color="violet"
                eyes="marks"
                size={piSize}
                label={t("sidebar.piLabel")}
              />
            </div>
            <span className={showPair ? styles.stageShadowSmall : styles.stageShadow} />
            {showPair && (
              <span className={styles.stageHelperCaption}>
                <OneLineText>Pi</OneLineText>
              </span>
            )}
          </div>

          {step === 1 && actorMode === "pi-only" && (
            <>
              <div
                className={styles.stageLine}
                data-connected={model.status === "connected" || undefined}
                data-waiting={
                  model.status === "waiting-browser" || model.status === "waiting-ollama"
                    ? true
                    : undefined
                }
              />
              <div
                className={styles.stageModelCard}
                data-connected={model.status === "connected" || undefined}
              >
                <span
                  className={styles.stageModelBadge}
                  data-connected={model.status === "connected" || undefined}
                >
                  <Icon name={model.status === "connected" ? "check" : "network"} size={14} />
                </span>
                <span className={styles.stageModelMeta}>
                  <strong>
                    <OneLineText>
                      {model.status === "connected" && model.modelName
                        ? model.modelName
                        : model.status === "waiting-browser"
                          ? (model.providerName ?? t("welcome.model.openrouter"))
                          : model.status === "waiting-ollama"
                            ? "Ollama"
                            : t("welcome.stage.pickModelTitle")}
                    </OneLineText>
                  </strong>
                  <span>
                    <OneLineText>
                      {model.status === "connected" && model.providerName
                        ? t(
                            model.via
                              ? "welcome.stage.connectedVia"
                              : "welcome.stage.connectedDirect",
                            { provider: model.providerName },
                          )
                        : model.status === "waiting-browser"
                          ? t("welcome.stage.waitingBrowser")
                          : model.status === "waiting-ollama"
                            ? t("welcome.stage.waitingOllama")
                            : t("welcome.stage.pickModelSub")}
                    </OneLineText>
                  </span>
                </span>
              </div>
            </>
          )}

          {showExternalActor && externalAgent && (
            <div
              className={styles.stageExternalWrap}
              data-hero={showExternalSolo || undefined}
              data-spotlight={
                step === 4 && showPair && readyTarget === "external" ? true : undefined
              }
            >
              <div className={styles.stageExternalFloat}>
                <Avatar
                  size={externalSize}
                  label={externalAgent.name}
                  image={externalAgent.avatarImage ?? undefined}
                  color={avatarColors.find((v) => v === externalAgent.avatarColor) ?? "violet"}
                />
              </div>
              <span className={showExternalSolo ? styles.stageShadow : styles.stageShadowSmall} />
              <span className={styles.stageHelperCaption}>
                <OneLineText>{externalAgent.name}</OneLineText>
              </span>
            </div>
          )}

          {hasVisibleHelper && helper && (
            <div className={styles.stageHelperWrap}>
              <div className={styles.stageHelperFloat}>
                <Avatar
                  size={step === 4 ? (showPair ? 68 : 76) : showPair ? 68 : 86}
                  label={helper.name}
                  shape={avatarShapes.find((v) => v === helper.avatar.shape) ?? "blob"}
                  color={avatarColors.find((v) => v === helper.avatar.color) ?? "teal"}
                  eyes={avatarEyes.find((v) => v === helper.avatar.eyes) ?? "marks"}
                />
              </div>
              <span className={styles.stageShadowSmall} />
              {step === 2 && (
                <span className={styles.stageHelperCaption}>
                  <OneLineText>
                    {showPair ? helper.name : `${helper.name} · ${helper.roleName}`}
                  </OneLineText>
                </span>
              )}
            </div>
          )}
        </div>

        {step === 1 && showPair && model.status === "connected" && model.modelName && (
          <div className={styles.stagePairModel}>
            <span className={styles.stageModelBadge} data-connected>
              <Icon name="check" size={12} />
            </span>
            <OneLineText>
              {model.providerName
                ? `${model.modelName} · ${model.providerName}`
                : model.modelName}
            </OneLineText>
          </div>
        )}
      </div>

      <div className={styles.stagePrivacy}>
        <Icon name={privacy.icon} size={14} className={styles.stagePrivacyIcon} />
        <span>{t(privacy.key, { store: t(credentialStoreKey(hostPlatform())) })}</span>
      </div>
    </aside>
  );
}
