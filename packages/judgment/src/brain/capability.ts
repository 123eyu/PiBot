import type { BrainCapability } from "@pibot/brain/kit";
import {
  JUDGMENT_PORT,
  type JudgmentPort,
  type JudgmentSettings,
  type JudgmentView,
} from "@pibot/judgment-contract";
import { RpcError, RpcErrorCodes } from "@pibot/protocol-base";
import { AuditRepo, BotsRepo } from "@pibot/storage";
import { JudgmentStore } from "../store/index.ts";
import { type JudgmentProvider, typeSafeProvider } from "./provider.ts";
import { JudgmentService } from "./service.ts";

const scope = "judgment:typesafe";
export function judgmentCapability(providerOverride?: JudgmentProvider): BrainCapability {
  return {
    id: "judgment",
    register(ctx) {
      const store = new JudgmentStore(ctx.db);
      const audit = new AuditRepo(ctx.db, ctx.redactor);
      const bots = new BotsRepo(ctx.db);
      const provider =
        providerOverride ?? typeSafeProvider(() => ctx.secrets.get(scope, "apiKey"), ctx.fetch);
      const service = new JudgmentService(
        store,
        provider,
        (event) => {
          const main = bots.getMain();
          if (!main) throw new Error("judgment_audit_unavailable");
          audit.append({
            botId: main.id,
            kind: "judgment.sent",
            summary: "Jev",
            detail: { judgment: event },
          });
        },
        (serialized) => !!bots.getMain() && ctx.redactor.redact(serialized) === serialized,
        (outcome) =>
          ctx.logger.warn(JSON.stringify({ module: "judgment", event: "failed", outcome })),
      );
      ctx.local.judgment = service;
      ctx.ports.provide<JudgmentPort>(JUDGMENT_PORT, service);
      const view = (): JudgmentView => ({
        settings: store.settings(),
        hasKey: ctx.secrets.has(scope, "apiKey"),
        usage: store.recent(),
      });
      ctx.rpc.handle("judgment.get", view);
      ctx.rpc.handle(
        "judgment.set",
        (input: {
          settings: JudgmentSettings;
          confirmEnabled?: boolean;
          confirmAutoAllow?: boolean;
          confirmScreenshots?: boolean;
        }) => {
          const previous = store.settings();
          if (
            (input.settings.enabled && !previous.enabled && !input.confirmEnabled) ||
            (input.settings.autoAllow && !previous.autoAllow && !input.confirmAutoAllow) ||
            (input.settings.screenshots && !previous.screenshots && !input.confirmScreenshots)
          )
            throw new RpcError(RpcErrorCodes.invalidParams, "confirmation_required");
          store.set(input.settings);
          service.invalidate();
          return view();
        },
      );
      ctx.rpc.handle("judgment.setKey", async ({ apiKey }: { apiKey: string }) => {
        // User-entered secrets are write-only; the view never returns the saved value or hint.
        if (apiKey.trim()) await ctx.secrets.set(scope, "apiKey", apiKey.trim());
        else ctx.secrets.remove(scope, "apiKey");
        service.invalidate();
        return view();
      });
      ctx.rpc.handle("judgment.test", async (_params, { signal }) => ({
        outcome: await service.test(signal),
      }));
      return {
        stop: async () => {
          ctx.local.judgment = undefined;
          await service.stop();
        },
      };
    },
  };
}
