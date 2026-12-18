// Static repository check: every user-facing error code has non-empty plain zh + en text
// (with no raw code fallback or undeclared placeholder) AND a mapped next-step action button.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const desktop = createRequire(join(root, "apps/desktop/package.json"));
const vite = createRequire(desktop.resolve("vite/package.json"));
const { createJiti } = vite("jiti") as {
  createJiti(
    base: string | URL,
    options: { fsCache: boolean },
  ): { import(path: string): Promise<unknown> };
};
const loader = createJiti(import.meta.url, { fsCache: false });
const load = async (path: string) => loader.import(join(root, path));

const { AgentErrorCodeSchema } = (await load("packages/protocol-base/src/core/errors.ts")) as {
  AgentErrorCodeSchema: { options: readonly string[] };
};
const { zh } = (await load("packages/i18n/src/zh.ts")) as { zh: Record<string, string> };
const { en } = (await load("packages/i18n/src/en.ts")) as { en: Record<string, string> };
const { ERROR_ACTION_CATALOG, ERROR_ACTION_LABELS, EXTRA_REQUEST_ERROR_CODES } = (await load(
  "packages/client-core/src/chat/error-actions.ts",
)) as {
  ERROR_ACTION_CATALOG: Record<
    string,
    {
      textKey: string;
      primaryAction: string;
      secondaryAction?: string;
      params?: readonly string[];
    }
  >;
  ERROR_ACTION_LABELS: Record<string, string>;
  EXTRA_REQUEST_ERROR_CODES: readonly string[];
};
const { KNOWN_CHECK_ERROR_KEYS, ROUTINE_CHECK_ERROR_ACTIONS, ROUTINE_CHECK_ERROR_ACTION_LABELS } =
  (await load("packages/client-core/src/routines/check-text.ts")) as {
    KNOWN_CHECK_ERROR_KEYS: Record<string, string>;
    ROUTINE_CHECK_ERROR_ACTIONS: Record<string, string>;
    ROUTINE_CHECK_ERROR_ACTION_LABELS: Record<string, string>;
  };

const issues: string[] = [];

function placeholdersOf(text: string): string[] {
  return [...new Set([...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1] ?? ""))].sort();
}

function isPlainText(value: string | undefined, key: string, code?: string): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed === key) return false;
  if (code && trimmed === code) return false;
  return true;
}

function checkI18nPair(
  context: string,
  key: string,
  code?: string,
  expectedParams?: readonly string[],
) {
  const zhText = Object.hasOwn(zh, key) ? zh[key] : undefined;
  const enText = Object.hasOwn(en, key) ? en[key] : undefined;
  if (!isPlainText(zhText, key, code)) {
    issues.push(`${context}: missing or raw zh translation for "${key}"`);
  }
  if (!isPlainText(enText, key, code)) {
    issues.push(`${context}: missing or raw en translation for "${key}"`);
  }
  if (zhText && enText) {
    const zhParams = placeholdersOf(zhText);
    const enParams = placeholdersOf(enText);
    if (JSON.stringify(zhParams) !== JSON.stringify(enParams)) {
      issues.push(
        `${context}: placeholder mismatch for "${key}" (zh=${zhParams.join(",")}, en=${enParams.join(",")})`,
      );
    }
    if (expectedParams !== undefined) {
      const expected = [...new Set(expectedParams)].sort();
      if (JSON.stringify(zhParams) !== JSON.stringify(expected)) {
        issues.push(
          `${context}: unexpected placeholders in "${key}" (found=${zhParams.join(",") || "none"}, declared=${expected.join(",") || "none"})`,
        );
      }
    }
  }
}

// 1. Validate every action label has non-empty zh + en text.
for (const [action, labelKey] of Object.entries(ERROR_ACTION_LABELS)) {
  checkI18nPair(`action "${action}"`, labelKey, action, []);
}
for (const [action, labelKey] of Object.entries(ROUTINE_CHECK_ERROR_ACTION_LABELS)) {
  checkI18nPair(`routine action "${action}"`, labelKey, action, []);
}

// 2. Validate every AgentErrorCode + extra request error code has plain zh/en text AND an action.
const expectedCodes = new Set<string>([
  ...AgentErrorCodeSchema.options,
  ...EXTRA_REQUEST_ERROR_CODES,
]);
for (const code of expectedCodes) {
  if (!Object.hasOwn(ERROR_ACTION_CATALOG, code)) {
    issues.push(`error "${code}": missing from ERROR_ACTION_CATALOG`);
    continue;
  }
  const spec = ERROR_ACTION_CATALOG[code];
  if (!spec) {
    issues.push(`error "${code}": empty entry in ERROR_ACTION_CATALOG`);
    continue;
  }
  checkI18nPair(`error "${code}"`, spec.textKey, code, spec.params ?? []);
  if (!spec.primaryAction || !Object.hasOwn(ERROR_ACTION_LABELS, spec.primaryAction)) {
    issues.push(
      `error "${code}": missing or invalid primaryAction "${String(spec.primaryAction)}"`,
    );
  }
  if (
    spec.secondaryAction !== undefined &&
    !Object.hasOwn(ERROR_ACTION_LABELS, spec.secondaryAction)
  ) {
    issues.push(`error "${code}": invalid secondaryAction "${spec.secondaryAction}"`);
  }
}

for (const code of Object.keys(ERROR_ACTION_CATALOG)) {
  if (!expectedCodes.has(code)) {
    issues.push(
      `error "${code}": present in ERROR_ACTION_CATALOG but not in protocol/request codes`,
    );
  }
}

// 3. Validate every routine pre-check error code has plain zh/en text AND a mapped action.
for (const [code, key] of Object.entries(KNOWN_CHECK_ERROR_KEYS)) {
  checkI18nPair(`routine check error "${code}"`, key, code, []);
  const action = ROUTINE_CHECK_ERROR_ACTIONS[code];
  if (!action || !Object.hasOwn(ROUTINE_CHECK_ERROR_ACTION_LABELS, action)) {
    issues.push(`routine check error "${code}": missing or invalid action "${String(action)}"`);
  }
}

// 4. Validate every `errors.*` key in i18n has plain zh + en text and matching placeholders.
const allErrorKeys = new Set([
  ...Object.keys(zh).filter((k) => k.startsWith("errors.")),
  ...Object.keys(en).filter((k) => k.startsWith("errors.")),
]);
for (const key of allErrorKeys) {
  const bareCode = key.slice("errors.".length);
  checkI18nPair(`i18n "${key}"`, key, bareCode);
}

// 5. Validate GroupWorkflowDecisionCard reasonHelp keys exist with plain zh + en text.
const decisionCardPath =
  "apps/desktop/src/renderer/features/execution/GroupWorkflowDecisionCard.tsx";
const decisionCardSource = readFileSync(join(root, decisionCardPath), "utf8");
const reasonHelpMatch = /const reasonHelp = \{([\s\S]*?)\} as const;/.exec(decisionCardSource);
if (!reasonHelpMatch?.[1]) {
  issues.push(`${decisionCardPath}: could not locate reasonHelp map`);
} else {
  const entries = [...reasonHelpMatch[1].matchAll(/^\s*([a-z0-9_]+):\s*"([^"]+)"/gm)];
  if (!entries.length) {
    issues.push(`${decisionCardPath}: reasonHelp map is empty`);
  }
  for (const match of entries) {
    const reason = match[1] ?? "";
    const key = match[2] ?? "";
    checkI18nPair(`workflow decision "${reason}"`, key, reason, []);
  }
}

if (issues.length) {
  console.error(
    [
      "Error code text/action completeness check failed:",
      ...issues.map((item) => `  - ${item}`),
    ].join("\n"),
  );
  process.exitCode = 1;
} else {
  console.log(
    `Error check passed: ${AgentErrorCodeSchema.options.length} agent codes, ${EXTRA_REQUEST_ERROR_CODES.length} request codes, ${Object.keys(KNOWN_CHECK_ERROR_KEYS).length} routine check codes, and ${allErrorKeys.size} errors.* i18n keys verified (zh + en + actions).`,
  );
}
