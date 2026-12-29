import { createTranslator } from "@pibot/i18n";
import type { Task } from "@pibot/models/ui";
import { CHATGPT_PLAN_PROVIDER, type ModelInfo, type Provider } from "@pibot/protocol";
import { SetupError } from "@pibot/renderer-kit";
import { parseHTML } from "linkedom";
import { act, useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { assert, expect, it, vi } from "vitest";
import { WelcomeFlow } from "./index.tsx";
import { ModelStep, type ModelStepStatus } from "./ModelStep.tsx";
import type { StageModelState } from "./WelcomeStage.tsx";

const t = createTranslator("en");
const plan: Provider = {
  id: CHATGPT_PLAN_PROVIDER,
  name: "ChatGPT plan",
  group: "subscription",
  auth: "oauth",
  modelCount: 1,
  configured: true,
  envDetected: false,
  available: true,
  chatgpt: { available: true, state: "connected" },
};
const gateway: Provider = {
  ...plan,
  id: "openrouter",
  name: "OpenRouter",
  group: "gateway",
  auth: "apiKey",
  configured: false,
  chatgpt: undefined,
};
const model: ModelInfo = {
  provider: plan.id,
  id: "test-model",
  name: "Test model",
  contextWindow: 32_000,
  input: ["text"],
  reasoning: false,
  cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
};
const fixture = {
  peer: {
    on: () => () => {},
    call: async (method: string, params?: { providerId?: string }) => {
      if (method === "providers.list") return [gateway, plan];
      if (method === "models.list") return [model];
      if (method === "local.detectOllama") return { running: false, models: [] };
      if (method === "externalAgents.detect") return { isolation: "sandbox", agents: [] };
      if (method === "externalAgents.list") return { bots: [] };
      if (method === "providers.authState")
        return {
          providerId: params?.providerId ?? "",
          state: params?.providerId === plan.id ? "connected" : "disconnected",
        };
      if (method === "providers.setApiKey") return { ok: true };
      if (method === "providers.test") return { ok: false, error: "provider_rejected" };
      if (method === "providers.remove") return { ok: true };
      throw new Error(`Unexpected RPC: ${method}`);
    },
  },
};

vi.mock("../../../../../../packages/renderer-kit/src/rpc/context.ts", async (original) => ({
  ...(await original<object>()),
  useRpc: () => ({ peer: fixture.peer }),
  useRpcEvent: () => {},
}));
vi.mock("../../../../../../packages/renderer-kit/src/settings/context.ts", async (original) => ({
  ...(await original<object>()),
  useSettings: () => ({ language: "en", t }),
  useT: () => t,
}));
vi.mock("../../../../../../packages/renderer-kit/src/navigation/context.ts", async (original) => ({
  ...(await original<object>()),
  useNavigation: () => ({ revisions: {} }),
}));
vi.mock("@pibot/models/ui", async (original) => ({
  ...(await original<object>()),
  ProviderForm: ({ task }: { task: Task }) => (
    <button
      type="button"
      onClick={() =>
        void task.run(async () => {
          throw new SetupError("errors.provider_rejected");
        })
      }
    >
      Test provider
    </button>
  ),
  ChatGPTSignIn: () => null,
}));
vi.mock("@pibot/ui", async (original) => ({
  ...(await original<object>()),
  Combobox: (props: import("@pibot/ui").ComboboxProps) => (
    <button
      type="button"
      disabled={props.disabled}
      onClick={() =>
        props.onValueChange(
          props.label === t("models.provider")
            ? JSON.stringify([gateway.id, gateway.auth])
            : JSON.stringify([plan.id, model.id]),
        )
      }
    >
      {props.label === t("models.provider") ? "Select provider" : "Select model"}
    </button>
  ),
}));

it("lets onboarding continue after switching away from a failed provider test", async () => {
  const { window, document } = parseHTML("<html><body><div></div></body></html>");
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.querySelector("div");
  assert(container);
  const root = createRoot(container);
  let status: ModelStepStatus | undefined;
  const error = t("errors.provider_rejected");
  const click = async (text: string) =>
    act(async () => {
      const button = [...container.querySelectorAll("button")].find(
        (element) => element.textContent === text,
      );
      assert(button);
      button.click();
    });

  try {
    await act(async () => {
      root.render(
        <ModelStep
          ref={null}
          onStatus={(value) => {
            status = value;
          }}
          onBack={() => {}}
          onContinue={() => {}}
        />,
      );
    });
    await act(async () => {
      const providerRadio = container.querySelector<HTMLInputElement>('input[value="provider"]');
      assert(providerRadio);
      providerRadio.checked = true;
      providerRadio.click();
    });
    await click(t("welcome.model.keyFullList"));
    await click("Select provider");
    await click("Test provider");
    expect(container.textContent).toContain(error);
    expect(status?.ready).toBe(false);

    await act(async () => {
      const radio = container.querySelector<HTMLInputElement>('input[value="chatgpt"]');
      assert(radio);
      radio.checked = true;
      radio.click();
    });
    expect(container.textContent).not.toContain(error);
    expect(status?.ready).toBe(true);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("does not loop when onStageChange writes directly to parent state", async () => {
  const { window, document } = parseHTML("<html><body><div></div></body></html>");
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.body.querySelector("div");
  assert(container);
  const root = createRoot(container);
  let renders = 0;
  let stageCalls = 0;

  function Host() {
    if (++renders > 20) throw new Error("Parent state did not settle");
    const [, setStage] = useState<StageModelState>({ status: "idle" });
    // Keep callback identity stable like WelcomeFlow's setStageModel so the test targets the
    // child's own unmemoized dependencies rather than an unstable inline callback prop.
    const handleStageChange = useCallback((next: StageModelState) => {
      stageCalls += 1;
      setStage(next);
    }, []);
    return (
      <ModelStep
        ref={null}
        onStatus={() => {}}
        onStageChange={handleStageChange}
        onBack={() => {}}
        onContinue={() => {}}
      />
    );
  }

  try {
    await act(async () => {
      root.render(<Host />);
    });
    expect(stageCalls).toBeGreaterThan(0);
    expect(stageCalls).toBeLessThanOrEqual(3);
    expect(renders).toBeLessThanOrEqual(10);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps the welcome preview and Continue in sync when switching model routes", async () => {
  const { window, document } = parseHTML("<html><body><div></div></body></html>");
  vi.stubGlobal("window", window);
  vi.stubGlobal("document", document);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  window.HTMLElement.prototype.scrollTo = () => {};
  const container = document.querySelector("div");
  assert(container);
  const root = createRoot(container);
  function primary() {
    const button = [...document.querySelectorAll("button")].at(-1);
    assert(button);
    return button;
  }
  const select = (mode: string) =>
    act(async () => {
      const radio = document.querySelector<HTMLInputElement>(`input[value="${mode}"]`);
      assert(radio);
      radio.checked = true;
      radio.click();
    });
  const preview = () => document.querySelector("[data-stage-mode]")?.textContent;
  try {
    await act(async () => root.render(<WelcomeFlow onDone={() => {}} />));
    await act(async () => primary().click());
    await select("chatgpt");
    expect(preview()).toContain(model.name);
    expect(primary().hasAttribute("disabled")).toBe(false);
    await select("local");
    expect(preview()).not.toContain(model.name);
    expect(document.querySelector('[data-stage-mode] [data-waiting="true"]')).toBeTruthy();
    expect(primary().hasAttribute("disabled")).toBe(true);
    await select("chatgpt");
    expect(preview()).toContain(model.name);
    expect(primary().hasAttribute("disabled")).toBe(false);
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
