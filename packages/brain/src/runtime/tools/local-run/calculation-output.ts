import type { State } from "./local-run-shared.ts";

type Observation = Pick<State, "synthetic" | "finished" | "leftBehind" | "result"> & {
  call: Pick<State["call"], "tool">;
};

export function commandPair(states: Iterable<Observation>): readonly [number, number] | undefined {
  let pair: [number, number] | undefined;
  for (const state of states) {
    if (state.synthetic || state.call.tool !== "run_command") continue;
    const output = state.result;
    if (
      pair ||
      !state.finished ||
      state.leftBehind ||
      !output ||
      output.isError ||
      output.details?.exitCode !== 0 ||
      output.details.stopped ||
      output.details.timedOut ||
      output.text.length > 180
    )
      return;
    const match = /^(\d{1,12}(?:\.0+)?)\s+(\d{1,12}(?:\.\d{1,8})?)\s+退出码 \/ Exit code: 0$/u.exec(
      output.text.trim(),
    );
    if (!match) return;
    pair = [Number(match[1]), Number(match[2])];
  }
  return pair;
}

export function greetingOnly(text: string) {
  return /^(?:(?:i['’]?m ready to help[.!]?\s*)?(?:how (?:can|may) i (?:help|assist)(?: you)?(?: today)?|what (?:data or analysis )?task would you like to work on)[?！!。.]?|i['’]?m ready to help[.!]?|(?:你好[，！!]\s*)?(?:请问)?有什么(?:我)?(?:能|可以)帮(?:助)?你(?:的)?(?:吗)?[？?！!。]?)$/iu.test(
    text.trim(),
  );
}
