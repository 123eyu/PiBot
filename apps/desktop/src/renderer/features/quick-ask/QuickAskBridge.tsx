import type { Bot } from "@pibot/protocol";
import { useNavigation, useRpc, useSettings, useWorkspace } from "@pibot/renderer-kit";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { QuickAskBot, QuickAskState } from "../../../shared/quick-ask.ts";

const firstLine = (value: string | undefined) =>
  value?.trim().split("\n", 1)[0]?.trim().slice(0, 120) || undefined;

function toQuickAskBots(bots: readonly Bot[]): QuickAskBot[] {
  return [...bots]
    .filter((bot) => !bot.archivedAt)
    .sort((a, b) => Number(b.isMain) - Number(a.isMain))
    .map((bot) => {
      const description = firstLine(bot.description);
      return {
        id: bot.id,
        name: bot.name,
        isMain: bot.isMain,
        talks: bot.category !== "image",
        ...(bot.kind ? { kind: bot.kind } : {}),
        ...(description ? { description } : {}),
        avatarShape: bot.avatarShape,
        avatarColor: bot.avatarColor,
        avatarEyes: bot.avatarEyes,
        ...(bot.avatarImage !== undefined ? { avatarImage: bot.avatarImage } : {}),
      };
    });
}

/**
 * Main-window bridge for the Quick-Ask floating bar: pushes active Bots, theme and language, and
 * dispatches direct `chat.send` requests over the existing brain RPC port.
 */
export function QuickAskBridge() {
  const { peer, state } = useRpc();
  const { settings, theme, language } = useSettings();
  const { bots } = useWorkspace();
  const { navigate, closeSettings } = useNavigation();

  const snapshot = useMemo<QuickAskState>(
    () => ({
      bots: toQuickAskBots(bots),
      theme: settings?.theme ?? theme,
      language,
      ready: state === "ready" && Boolean(peer) && settings?.onboardingCompleted === true,
    }),
    [bots, settings?.theme, settings?.onboardingCompleted, theme, language, state, peer],
  );

  const snapshotRef = useRef(snapshot);
  snapshotRef.current = snapshot;

  const pushSnapshot = useCallback(
    async (refreshBots: boolean) => {
      const api = window.pibot?.quickAsk;
      if (!api) return;
      const current = snapshotRef.current;
      if (refreshBots && peer && current.ready) {
        try {
          const fresh = await peer.call("bots.list", undefined, { timeoutMs: 5_000 });
          api.pushState({ ...snapshotRef.current, bots: toQuickAskBots(fresh) });
          return;
        } catch {
          // Fall back to the already-loaded workspace snapshot when the refresh fails.
        }
      }
      api.pushState(current);
    },
    [peer],
  );

  const { ready } = snapshot;
  // biome-ignore lint/correctness/useExhaustiveDependencies: settings can load after the peer.
  useEffect(() => {
    void pushSnapshot(false);
  }, [pushSnapshot, ready]);

  useEffect(() => {
    const api = window.pibot?.quickAsk;
    if (!api) return;
    const offRequest = api.onRequestState(() => {
      void pushSnapshot(true);
    });
    const offSubmit = api.onSubmit((request) => {
      void (async () => {
        if (!peer || state !== "ready" || settings?.onboardingCompleted !== true) {
          api.replySubmit({ requestId: request.requestId, ok: false, error: "unavailable" });
          return;
        }
        try {
          const result = await peer.call(
            "chat.send",
            {
              botId: request.botId,
              text: request.text,
              ...(request.screenshot
                ? {
                    attachments: [
                      {
                        kind: "image" as const,
                        name: request.screenshot.name,
                        mimeType: request.screenshot.mimeType,
                        data: request.screenshot.base64,
                      },
                    ],
                  }
                : {}),
            },
            { timeoutMs: 15_000 },
          );
          if (request.openAfterSend) {
            closeSettings();
            navigate({
              name: "chat",
              botId: request.botId,
              ...(result.conversationId ? { topicId: result.conversationId } : {}),
            });
          }
          api.replySubmit({ requestId: request.requestId, ok: true });
        } catch {
          api.replySubmit({ requestId: request.requestId, ok: false, error: "send_failed" });
        }
      })();
    });
    return () => {
      offRequest();
      offSubmit();
    };
  }, [peer, state, settings?.onboardingCompleted, pushSnapshot, navigate, closeSettings]);

  return null;
}
