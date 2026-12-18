import type { BrainCapability } from "@pibot/brain/kit";
import {
  JUDGMENT_PHONE_PORT,
  JUDGMENT_PORT,
  type JudgmentPhonePort,
  type JudgmentPort,
  type JudgmentSettings,
  type JudgmentView,
  PHONE_FALLBACK_SCENARIO,
  phoneFallbackPassed,
  scenarioById,
} from "@pibot/judgment-contract";
import { RpcError, RpcErrorCodes } from "@pibot/protocol-base";
import { AuditRepo, BotsRepo } from "@pibot/storage";
import { JudgmentStore } from "../store/index.ts";
import { type JudgmentProvider, typeSafeProvider } from "./provider.ts";
import { JudgmentService } from "./service.ts";

const scope = "judgment:typesafe";
export function judgmentCapability(
  providerOverride?: JudgmentProvider,
  endpointUrl?: string,
): BrainCapability {
  return {
    id: "judgment",
    register(ctx) {
      const store = new JudgmentStore(ctx.db);
      const audit = new AuditRepo(ctx.db, ctx.redactor);
      const bots = new BotsRepo(ctx.db);
      const provider =
        providerOverride ??
        typeSafeProvider(() => ctx.secrets.get(scope, "apiKey"), ctx.fetch, endpointUrl);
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
        () => ctx.secrets.has(scope, "apiKey"),
      );
      ctx.local.judgment = service;
      ctx.ports.provide<JudgmentPort>(JUDGMENT_PORT, service);
      const listeners = new Set<() => void>();
      const changed = () => {
        for (const listener of listeners) listener();
      };
      ctx.ports.provide<JudgmentPhonePort>(JUDGMENT_PHONE_PORT, {
        state: () => {
          const settings = store.settings();
          const fallback = scenarioById.get(PHONE_FALLBACK_SCENARIO);
          return {
            enabled: settings.enabled,
            // Until its evaluation passes a saved "on" is kept but not used, so no key is sent.
            scenarioEnabled:
              phoneFallbackPassed() && settings.scenarios[PHONE_FALLBACK_SCENARIO] === true,
            hasKey: ctx.secrets.has(scope, "apiKey"),
            threshold: Math.max(
              fallback?.threshold ?? 1,
              settings.thresholds[PHONE_FALLBACK_SCENARIO] ?? 0,
            ),
          };
        },
        key: () => ctx.secrets.get(scope, "apiKey"),
        onChanged(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      });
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
          if (input.settings.enabled) service.warm();
          changed();
          return view();
        },
      );
      ctx.rpc.handle("judgment.setKey", async ({ apiKey }: { apiKey: string }) => {
        // User-entered secrets are write-only; the view never returns the saved value or hint.
        if (apiKey.trim()) await ctx.secrets.set(scope, "apiKey", apiKey.trim());
        else ctx.secrets.remove(scope, "apiKey");
        service.invalidate();
        if (apiKey.trim() && store.settings().enabled) service.warm();
        changed();
        return view();
      });
      ctx.rpc.handle("judgment.test", async (_params, { signal }) => ({
        outcome: await service.test(signal),
      }));
      ctx.rpc.handle("judgment.muteAutoAllow", ({ category }: { category: string }) => {
        const current = store.settings();
        const muted = current.autoAllowMuted ?? [];
        if (!muted.includes(category)) {
          store.set({ ...current, autoAllowMuted: [...muted, category].slice(-16) });
          service.invalidate();
          changed();
        }
        return view();
      });
      ctx.rpc.handle("judgment.warm", () => {
        service.warm({ minIdleMs: 30_000 });
        return { ok: true as const };
      });
      return {
        stop: async () => {
          listeners.clear();
          ctx.local.judgment = undefined;
          await service.stop();
        },
      };
    },
  };
}
