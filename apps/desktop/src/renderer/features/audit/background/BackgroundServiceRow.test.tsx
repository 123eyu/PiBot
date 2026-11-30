import { BackgroundCommandRecordSchema, BackgroundStopReasonSchema } from "@pibot/protocol";
import { ThemeProvider } from "@pibot/ui";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { BackgroundServiceRow } from "./BackgroundServiceRow.tsx";

vi.mock("@pibot/renderer-kit", async () => {
  const { t } = await import("@pibot/i18n");
  return {
    useSettings: () => ({ t, language: "en" }),
    useRpc: () => ({ peer: undefined }),
    useNavigation: () => ({ navigate: () => {} }),
  };
});

it.each(BackgroundStopReasonSchema.options)(
  "renders a stopped background command (%s)",
  (reason) => {
    const row = BackgroundCommandRecordSchema.parse({
      id: crypto.randomUUID(),
      botId: crypto.randomUUID(),
      conversationId: null,
      groupId: null,
      runId: crypto.randomUUID(),
      toolCallId: "fixture",
      command: "pnpm check:changed",
      status: "stopped",
      stopReason: reason,
      startedAt: "2026-01-01T00:00:00.000Z",
      endedAt: "2026-01-01T00:20:00.000Z",
      ports: [],
      portsVisible: false,
      exitCode: null,
      place: null,
    });
    const markup = renderToStaticMarkup(
      <ThemeProvider theme="dark">
        <BackgroundServiceRow row={row} now={Date.parse(row.endedAt ?? row.startedAt)} />
      </ThemeProvider>,
    );
    expect(markup).toContain("Reason:");
    expect(markup).toContain("pnpm check:changed");
  },
);
