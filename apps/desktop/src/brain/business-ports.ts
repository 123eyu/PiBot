import { approvalsElsewhere, carriesApprovals, type Port, RpcErrorCodes } from "@pibot/protocol";
import { z } from "zod";

const RequestSchema = z.strictObject({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number().int().safe(), z.null()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
});

// Both clients use the same brain dispatcher. Namespacing prevents renderer IDs spoofing main replies.
const acpMethodNames = Object.freeze([
  "bots.list",
  "settings.get",
  "workplaces.pick",
  "topics.create",
  "topics.acp.attach",
  "topics.workplace.update",
  "topics.archive",
  // Only for topics the ACP translator itself just created (session _meta pibot/yolo).
  "conversations.yolo.set",
  // Same scope: ACP task topics only (session _meta pibot/autocheck).
  "autoCheck.conversation.set",
  // The session "model" option (list configured models; change only a Bot's model).
  "models.list",
  "providers.list",
  "bots.update",
  "chat.send",
  "chat.abort",
  "execution.question.pendingForRun",
  "execution.question.answer",
  "approvals.resolve",
  // A computer card needs its choice (apps, duration) to mint a grant; through approvals.resolve
  // an editor's "Allow once" was refused and the turn stopped. The brain narrows an ACP answer
  // to this task and the apps the card offered.
  "computer.grant.resolve",
  // A step that needs the person's mouse and keyboard asks on the desktop; an ACP-driven run also
  // asks the editor, or it waited minutes on a card nobody at the editor could see. The brain
  // takes an ACP answer for this step only (no "don't ask again").
  "computer.foreground.resolve",
  "plugins.previewImport",
  "plugins.import",
  "plugins.cancelPreview",
  // Group sessions: the editor's modes list includes groups. Without these the attach runtime got
  // -32601 from groups.acp.list and advertised `pibot/groups: false`, so an editor could only reach
  // Pi's direct chat, where ACP turns cannot dispatch. The brain still refuses every groups.acp.*
  // call whose source is not ACP; the group folder pick uses the staged ACP path like workplaces.pick.
  "groups.acp.list",
  "groups.acp.get",
  "groups.topics.pickFolder",
  "groups.acp.topics.create",
  "groups.acp.topics.attach",
  "groups.acp.topics.rebind",
  "groups.acp.topics.archive",
  "groups.acp.send",
  "groups.acp.snapshot",
  "groups.acp.cancel",
]);
const acpEventNames = Object.freeze([
  "chat.delta",
  "chat.tool",
  "chat.done",
  "chat.error",
  "approval.requested",
  "approval.resolved",
  // Carries the foreground confirmation above; the turn picks out its own run.
  "computer.state",
]);

export function businessPorts(
  renderer: Port,
  main: Port,
  acp?: Port,
  withSource: (source: "acp" | "desktop-main" | undefined, action: () => void) => void = (
    _source,
    action,
  ) => action(),
): Port {
  const acpMethods = new Set(acpMethodNames);
  const acpEvents = new Set(acpEventNames);
  const destination = (owner: string) =>
    owner === "main" ? main : owner === "acp" ? acp : renderer;
  // The extension fallback notice is raised only by the main process, which sees the
  // extension connection; a page must not be able to post one into a chat. The same holds for
  // the audit rows of what Bots and the person did in the user's own browser.
  const hostOnly = new Set([
    "providerImport.stage",
    "providerImport.resolve",
    "browserExtension.fallback",
    "browserExtension.record",
    "browserExtension.takeover",
  ]);
  const methods = new Set([
    ...hostOnly,
    "routines.pauseAll",
    "routines.resumeAll",
    "credentials.takeoverAccounts",
    "credentials.fillForTakeover",
    "browser.takeover",
    // Stop on a running task in the tray menu.
    "chat.abort",
    "settings.get",
    "diagnostics.snapshot",
    "bots.list",
    // A bounded Inbox page and its count supply clickable labels for the local tray.
    "inbox.counts",
    // Live Island simple confirmations and handoffs go through the exact same audited RPCs.
    "approvals.resolve",
    "computer.grant.resolve",
    "drafts.resolve",
    "computer.handoff.resolve",
    "computer.openSystemSettings",
    "inbox.list",
  ]);
  const mainEvents = new Set([
    "settings.changed",
    "credentials.changed",
    "bots.changed",
    "inbox.changed",
    "approval.resolved",
    "runtime.activeRuns",
    // Live island: Bot names, avatars and short titles only.
    "runtime.liveActivity",
  ]);
  return {
    post(raw) {
      if (!raw || typeof raw !== "object") return;
      const message = raw as Record<string, unknown>;
      if (typeof message.id === "string" && message.id.startsWith("desktop:")) {
        try {
          const [owner, id] = JSON.parse(message.id.slice(8)) as [string, unknown];
          if (owner === "main" || owner === "renderer" || owner === "acp")
            destination(owner)?.post({ ...message, id });
        } catch {
          /* Invalid internal response cannot address either client. */
        }
      } else if (message.id === undefined) {
        renderer.post(raw);
        if (typeof message.method === "string" && acpEvents.has(message.method))
          acp?.post(
            carriesApprovals(message.method)
              ? { ...message, params: approvalsElsewhere(message.params) }
              : raw,
          );
        if (typeof message.method === "string" && mainEvents.has(message.method)) main.post(raw);
      }
    },
    onMessage(listener) {
      const receive = (owner: "main" | "renderer" | "acp", raw: unknown) => {
        const request = RequestSchema.safeParse(raw);
        if (!request.success) {
          destination(owner)?.post({
            jsonrpc: "2.0",
            id: null,
            error: { code: RpcErrorCodes.invalidRequest, message: "invalid_desktop_request" },
          });
          return;
        }
        const message = request.data;
        if (
          (owner === "main" && !methods.has(message.method)) ||
          (owner !== "main" && hostOnly.has(message.method)) ||
          (owner === "acp" && (!acpMethods.has(message.method) || message.id === undefined))
        ) {
          if (message.id !== undefined)
            destination(owner)?.post({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: RpcErrorCodes.methodNotFound, message: "desktop_method_unavailable" },
            });
          return;
        }
        listener(
          message.id === undefined
            ? raw
            : {
                ...message,
                id: `desktop:${JSON.stringify([owner, message.id])}`,
              },
        );
      };
      const a = renderer.onMessage((message) =>
        withSource(undefined, () => receive("renderer", message)),
      );
      const b = main.onMessage((message) =>
        withSource("desktop-main", () => receive("main", message)),
      );
      const c = acp?.onMessage((message) => withSource("acp", () => receive("acp", message)));
      return () => {
        a();
        b();
        c?.();
      };
    },
  };
}
