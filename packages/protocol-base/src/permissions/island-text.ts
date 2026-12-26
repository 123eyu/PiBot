import type { Approval, ApprovalFact } from "./approvals.ts";
import { narrowestComputerAnswer } from "./spoken-approval.ts";

/** The most a card on the live island can show. */
export const ISLAND_TEXT_MAX = 240;

const words = {
  zh: {
    apps: (names: string) => `操作${names}，最长 30 分钟；要用你的鼠标和键盘时会再问`,
    images: (to: string) => `这些应用的截图会发给 ${to}`,
    localImages: "这些应用的截图只交给本机模型",
    noImages: "现在的模型不看截图",
    notYours: "这不是你发起的任务",
    filled: "填写的内容",
    join: "、",
  },
  en: {
    apps: (names: string) =>
      `Use ${names} for up to 30 minutes; asks again before using your mouse and keyboard`,
    images: (to: string) => `screenshots of these apps go to ${to}`,
    localImages: "screenshots of these apps only go to your local model",
    noImages: "the current model does not take screenshots",
    notYours: "you did not start this task",
    filled: "Filled in",
    join: ", ",
  },
};

/**
 * What a yes to a computer card means, in full; undefined when it does not fit, or when the card
 * has something to choose, and has to be looked at in the window.
 */
export function computerCardText(
  approval: Pick<
    Approval,
    "id" | "risk" | "computer" | "outward" | "localized" | "afterUntrustedSource"
  >,
): { zh: string; en: string } | undefined {
  if (approval.risk !== "normal" || approval.afterUntrustedSource) return undefined;
  const { computer, outward, localized } = approval;
  const text = (language: "zh" | "en") => {
    const say = words[language];
    if (computer) {
      // A blocked app, or clicks anywhere in a screenshot: the window explains those.
      if (computer.coordinatesRequested || computer.apps.some((app) => app.blocked))
        return undefined;
      const allowed = narrowestComputerAnswer(approval)?.apps;
      if (allowed?.length !== computer.apps.length) return undefined;
      const names = computer.apps.map((app) => app.name).join(say.join);
      const spaced =
        /^[\p{Script=Latin}\p{N}]/u.test(names) && language === "zh" ? ` ${names}` : names;
      return [
        say.apps(spaced),
        !computer.modelAcceptsImages
          ? say.noImages
          : computer.providerName
            ? say.images(computer.providerName)
            : say.localImages,
      ].join(language === "zh" ? "；" : "; ");
    }
    // What may also be a purchase or a deletion is decided in the window.
    if (outward?.deed !== "send" || !localized) return undefined;
    const line = ({ label, value }: ApprovalFact) => (label ? `${label}: ${value}` : value);
    return [
      ...(outward.asked ? [] : [say.notYours]),
      ...localized[language].facts.map(line),
      ...(outward.fields ?? []).map(({ label, value }) => `${label ?? say.filled}: ${value}`),
    ].join(" · ");
  };
  const [zh, en] = [text("zh"), text("en")];
  if (!zh || !en || zh.length > ISLAND_TEXT_MAX || en.length > ISLAND_TEXT_MAX) return undefined;
  return { zh, en };
}
