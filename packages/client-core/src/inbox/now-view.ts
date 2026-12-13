import { type createTranslator, type Language, toIntlLocale } from "@pibot/i18n";
import type { MethodResults, NowRunning } from "@pibot/protocol";
import { activeToolLabel } from "../tools/presentation.ts";

type NowView = MethodResults["inbox.now"];
type Translate = ReturnType<typeof createTranslator>;

export function nowDateTime(language: Language) {
  return new Intl.DateTimeFormat(toIntlLocale(language), {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

export function nowRunDetail(run: Pick<NowRunning, "step" | "tool" | "replying">, t: Translate) {
  const current = run.tool
    ? activeToolLabel(run.tool, undefined, t)
    : run.replying
      ? t("liveIsland.status.replying")
      : undefined;
  return [run.step, current].filter(Boolean).join(" · ");
}

/** Single flight, with the next automatic read scheduled after the current one settles. */
export function pollNowView(
  read: (signal: AbortSignal) => Promise<NowView>,
  receive: (value: NowView) => void,
  failed: (error: unknown) => void,
  options?: { shouldPoll?: () => boolean },
) {
  const owner = new AbortController();
  const shouldPoll = options?.shouldPoll ?? (() => true);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  function refresh() {
    if (owner.signal.aborted) return Promise.resolve();
    if (pending) return pending;
    clearTimeout(timer);
    timer = undefined;
    pending = (async () => {
      try {
        const value = await read(owner.signal);
        if (!owner.signal.aborted) receive(value);
      } catch (error) {
        if (!owner.signal.aborted) failed(error);
      } finally {
        pending = undefined;
        if (!owner.signal.aborted && shouldPoll()) timer = setTimeout(refresh, 5000);
      }
    })();
    return pending;
  }
  void refresh();
  return {
    refresh,
    /** Pause the background polling timer without cancelling an in-flight read. */
    pause() {
      clearTimeout(timer);
      timer = undefined;
    },
    stop() {
      owner.abort();
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
