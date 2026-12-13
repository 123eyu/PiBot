// The subscription and the metered API use different credentials and quotas.
export const ARK_AGENT_PLAN_ID = "ark-agent-plan-api";
export const ARK_AGENT_PLAN_NAME = "Volcengine Ark Agent Plan";
export const ARK_AGENT_PLAN_URL = "https://ark.cn-beijing.volces.com/api/plan/v3";
export const ARK_AGENT_PLAN_AUTO_MODEL = "ark-code-latest";
export const ARK_AGENT_PLAN_MODELS = [
  {
    id: ARK_AGENT_PLAN_AUTO_MODEL,
    name: "Ark auto (follows the model chosen in the console)",
  },
] as const;

function arkPath(baseUrl: string): string | undefined {
  try {
    const url = new URL(baseUrl);
    if (url.hostname === "ark.cn-beijing.volces.com") return url.pathname.replace(/\/+$/, "");
  } catch {
    // An incomplete address is common while editing a custom provider.
  }
}

export function isArkPlanUrl(baseUrl: string): boolean {
  const path = arkPath(baseUrl);
  return path === "/api/plan/v3" || path === "/api/plan";
}

export function isArkPaygUrl(baseUrl: string): boolean {
  return arkPath(baseUrl) === "/api/v3";
}

export function isArkEndpointModel(id: string): boolean {
  return id.trim().toLowerCase().startsWith("ep-");
}
