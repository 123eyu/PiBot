import type { ComputerPrepared } from "@pibot/brain/kit";
import type { ComputerApp } from "@pibot/computer-use-contract/full";
import {
  explainPolicyResult,
  PERSON_VALUE_CONFIRM,
  type PolicyResult,
  REPEAT_PRESS_CONFIRM,
} from "@pibot/policy";
import type { ComputerExecutionRun } from "../../context.ts";
import { forPerson } from "./time-limit.ts";

type Answer = "allowed" | "declined" | "unattended";

export const personValueText: Record<Exclude<Answer, "allowed">, string> = {
  declined:
    "用户没有同意改动他们自己填的内容，这一栏保持原样，什么都没有写入。不要再改它，继续其余步骤并告诉用户 / " +
    "The person did not agree to change what they typed; the field stays as it is and nothing was written. Do not try again; carry on with the rest and tell them",
  unattended:
    "这一栏是用户自己改的，改动它需要用户本人当场确认，现在没有人可以确认，所以没有写入。保留他们的值，继续其余步骤并说明 / " +
    "The person changed this field, and changing it needs them to confirm in person; nobody is there to do that now, so nothing was written. Keep their value, carry on with the rest and say so",
};

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\p{Cc}+/gu, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
};

/**
 * One card for replacing one value the person typed into one field. Only their own answer to this
 * card counts: a run nobody attends never asks, and an answer given for them (YOLO, a task, an
 * editor session) is no consent. The value being replaced is not on the card: cards are stored
 * and can be answered on other devices, and the person sees it in the field.
 */
export async function confirmPersonValue(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  change: {
    app: ComputerApp;
    field: string;
    value: string;
    press?: boolean;
    unexplained?: boolean;
  },
  signal: AbortSignal,
): Promise<Answer> {
  const value = oneLine(change.value, 80);
  const field = oneLine(change.field, 60);
  const about = JSON.stringify([change.app.id, change.field, change.value, !!change.press]);
  return askPerson(run, prepared, PERSON_VALUE_CONFIRM, about, signal, (language) =>
    language === "zh"
      ? {
          title: change.press
            ? `改动${change.unexplained ? "" : "你自己选的"}${field ? `「${field}」` : "这一项"}？`
            : `把${change.unexplained ? "" : "你填的"}${field ? `「${field}」` : "这一栏"}${value ? `改成 ${value}` : "清空"}？`,
          lead: change.unexplained
            ? "这一项现在显示的不是 Pi Bot 要选的，原因不明，也可能是你选的。只允许这一次，不会记住。"
            : "这一栏现在是你自己填的内容。只允许这一次，不会记住。",
          facts: [{ kind: "program", label: "应用", value: change.app.name }],
        }
      : {
          title: change.press
            ? `Change ${change.unexplained ? "the choice in" : "what you chose for"} ${field ? `“${field}”` : "this option"}?`
            : `${value ? "Change" : "Clear"} ${change.unexplained ? "the choice in" : "what you entered in"} ${field ? `“${field}”` : "this field"}${value ? ` to ${value}` : ""}?`,
          lead: change.unexplained
            ? "It does not show the option Pi Bot asked for. The cause is unknown, and it may be your own choice. This allows it once and is not remembered."
            : "You filled this field yourself. This allows it once and is not remembered.",
          facts: [{ kind: "program", label: "App", value: change.app.name }],
        },
  );
}

/**
 * One card for sending once more what already went out for an earlier message: "go on and submit"
 * may be meant for a form that was never sent, and only the person knows whether they want a second
 * one. `maybe`: return was pressed in the form, and nobody saw whether it sent it.
 */
export async function confirmRepeatPress(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  press: { app: ComputerApp; name: string; maybe: "return" | "click" | undefined },
  signal: AbortSignal,
): Promise<Answer> {
  const name = oneLine(press.name, 60);
  const about = JSON.stringify([press.app.id, press.name, press.maybe]);
  return askPerson(run, prepared, REPEAT_PRESS_CONFIRM, about, signal, (language) =>
    language === "zh"
      ? {
          title: `再按一次${name ? `「${name}」` : "这个按钮"}？`,
          lead: press.maybe
            ? press.maybe === "click"
              ? "之前可能点击过这个按钮一次，那一下可能已经生效。允许后会再按一次，只限这一次。"
              : "之前在这个表单里按过回车，可能已经提交过。允许后会再发出一次，只限这一次。"
            : "这个按钮之前已经按过，而且已经发出。允许后会再发出一次，只限这一次。",
          facts: [{ kind: "program", label: "应用", value: press.app.name }],
        }
      : {
          title: `Press ${name ? `“${name}”` : "this button"} again?`,
          lead: press.maybe
            ? press.maybe === "click"
              ? "This button may have been clicked once before, and that click may have worked. Allowing this presses it once more, this one time."
              : "Return was pressed in this form before and may have submitted it. Allowing this sends it once more, this one time."
            : "This button was already pressed and that went out. Allowing this sends it once more, this one time.",
          facts: [{ kind: "program", label: "App", value: press.app.name }],
        },
  );
}

type Card = {
  title: string;
  lead: string;
  facts: { kind: "program"; label: string; value: string }[];
};

/** A card only the person's own answer to it settles; nothing about it is remembered. */
async function askPerson(
  run: ComputerExecutionRun,
  prepared: ComputerPrepared,
  reason: string,
  /** What the answer is about: one given after the card timed out counts for exactly this. */
  about: string,
  signal: AbortSignal,
  text: (language: string) => Card,
): Promise<Answer> {
  const { local, context } = run;
  if (!local.attended(context)) return "unattended";
  const evaluate = (): PolicyResult => {
    const valid = !signal.aborted && local.attended(context);
    return explainPolicyResult(
      {
        decision: valid ? "ask" : "deny",
        risk: "normal",
        category: "computer",
        reason: valid ? reason : "changed",
        canRemember: false,
        facts: [],
      },
      "boundary",
      valid ? reason : "changed",
    );
  };
  let byPerson = false;
  const status = await forPerson(context.runId, () =>
    local.approvals.request(
      { ...context, signal },
      { ...prepared.call, input: {} },
      evaluate(),
      { available: true, reason: "command_isolation_not_applicable" },
      async () => evaluate(),
      undefined,
      {
        requested() {},
        resolved(_approval, by) {
          byPerson = by === "user";
        },
        // Their answer to this same card, given after it had timed out and the chat had paused.
        resuming() {
          byPerson = true;
        },
      },
      undefined,
      { text, pauseBinding: about },
    ),
  );
  return status === "allowed" && byPerson ? "allowed" : "declined";
}
