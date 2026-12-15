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
  name: string;
  avatarImage?: string | null;
  avatarColor?: string | null;
}

export interface WelcomeStageProps {
  step: number;
  model: StageModelState;
  helper?: StageHelperState;
  helperSkipped?: boolean;
  externalAgent?: StageExternalAgentState;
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
  helper,
  helperSkipped,
  externalAgent,
  permissions,
}: WelcomeStageProps) {
  const t = useT();
  const privacy = PRIVACY_BY_STEP[step] ?? DEFAULT_PRIVACY;
  const hasCompanion = (!!helper && !helperSkipped) || !!externalAgent;
  const stageMode =
    step === 0
      ? "intro"
      : step === 1
        ? "model"
        : step === 2
          ? helper && !helperSkipped
            ? "helper"
            : "helper-solo"
          : step === 3
            ? "permissions"
            : hasCompanion
              ? "chat-pair"
              : "chat-solo";

  const bubble =
    step === 0
      ? t("welcome.stage.hello")
      : step === 1 && (model.status === "connected" || externalAgent)
        ? t("welcome.stage.connectedBubble")
        : step === 2 && helper && !helperSkipped
          ? t("welcome.stage.helperWelcome", { name: helper.name })
          : step === 2 && helperSkipped
            ? t("welcome.stage.helperSolo")
            : step === 4
              ? t("welcome.stage.readyBubble")
              : undefined;

  const permRows =
    permissions && permissions.length > 0
      ? permissions.slice(0, 3)
      : ([
          { kind: "accessibility", status: "not_determined" },
          { kind: "screen", status: "not_determined" },
          { kind: "automation", status: "not_determined" },
        ] as const);

  return (
    <aside className={styles.stage} aria-hidden="true" data-stage-mode={stageMode}>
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

        <div className={styles.stageActors} data-stage-mode={stageMode}>
          <div className={styles.stagePiWrap}>
            <div className={styles.stagePiFloat}>
              <Avatar
                shape="blob"
                color="violet"
                eyes="marks"
                size={step === 1 || step === 3 ? 104 : 118}
                label={t("sidebar.piLabel")}
              />
            </div>
            <span className={styles.stageShadow} />
          </div>

          {step === 1 && (
            <>
              <div
                className={styles.stageLine}
                data-connected={model.status === "connected" || !!externalAgent || undefined}
                data-waiting={
                  !externalAgent &&
                  (model.status === "waiting-browser" || model.status === "waiting-ollama")
                    ? true
                    : undefined
                }
              />
              <div
                className={styles.stageModelCard}
                data-connected={model.status === "connected" || !!externalAgent || undefined}
              >
                {externalAgent && model.status !== "connected" ? (
                  <Avatar
                    size={28}
                    label={externalAgent.name}
                    image={externalAgent.avatarImage ?? undefined}
                    color={avatarColors.find((v) => v === externalAgent.avatarColor) ?? "violet"}
                  />
                ) : (
                  <span
                    className={styles.stageModelBadge}
                    data-connected={model.status === "connected" || undefined}
                  >
                    <Icon name={model.status === "connected" ? "check" : "network"} size={14} />
                  </span>
                )}
                <span className={styles.stageModelMeta}>
                  <strong>
                    <OneLineText>
                      {model.status === "connected" && model.modelName
                        ? model.modelName
                        : externalAgent
                          ? externalAgent.name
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
                        : externalAgent
                          ? t("welcome.external.ready")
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

          {(step === 2 || step === 4) && helper && !helperSkipped && (
            <div className={styles.stageHelperWrap}>
              <div className={styles.stageHelperFloat}>
                <Avatar
                  size={step === 4 ? 76 : 86}
                  label={helper.name}
                  shape={avatarShapes.find((v) => v === helper.avatar.shape) ?? "blob"}
                  color={avatarColors.find((v) => v === helper.avatar.color) ?? "teal"}
                  eyes={avatarEyes.find((v) => v === helper.avatar.eyes) ?? "marks"}
                />
              </div>
              <span className={styles.stageShadowSmall} />
              {step === 2 && (
                <span className={styles.stageHelperCaption}>
                  <OneLineText>{`${helper.name} · ${helper.roleName}`}</OneLineText>
                </span>
              )}
            </div>
          )}

          {(step === 3 || step === 4) && externalAgent && (!helper || helperSkipped) && (
            <div className={styles.stageHelperWrap}>
              <div className={styles.stageHelperFloat}>
                <Avatar
                  size={step === 4 ? 76 : 68}
                  label={externalAgent.name}
                  image={externalAgent.avatarImage ?? undefined}
                  color={avatarColors.find((v) => v === externalAgent.avatarColor) ?? "violet"}
                />
              </div>
              <span className={styles.stageShadowSmall} />
              <span className={styles.stageHelperCaption}>
                <OneLineText>{externalAgent.name}</OneLineText>
              </span>
            </div>
          )}
        </div>
      </div>

      <div className={styles.stagePrivacy}>
        <Icon name={privacy.icon} size={14} className={styles.stagePrivacyIcon} />
        <span>{t(privacy.key, { store: t(credentialStoreKey(hostPlatform())) })}</span>
      </div>
    </aside>
  );
}
