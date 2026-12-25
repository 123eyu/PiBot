import type { HostComputerMethods } from "@pibot/protocol-base";

/** `true` keeps a value as it is, an object keeps these fields, a list does so for each entry. */
type Fields = true | { readonly [key: string]: Fields } | readonly [Fields];

const APP = { id: true, name: true, pid: true, active: true, blocked: true } as const;
const WINDOW = { id: true, title: true } as const;
const FAILURE = {
  ok: true,
  code: true,
  detail: true,
  disposition: { delivered: true, retry: true },
  choices: true,
  windows: [WINDOW],
  focusTargets: true,
  completed: true,
} as const;

/**
 * Every field a 0.3.0 desktop knows in a computer answer. It refuses an answer with any other, so
 * this list stays as it is: a field added later belongs to desktops that ask for it.
 */
export const DESKTOP_030: { readonly [M in keyof typeof HostComputerMethods]?: Fields } = {
  "host.computer.status": {
    platform: true,
    available: true,
    unavailableReason: true,
    permissions: { accessibility: true, screenRecording: true, automation: true },
    features: {
      backgroundClick: true,
      backgroundDrag: true,
      backgroundKeys: true,
      displayScreenshot: true,
    },
  },
  "host.computer.openSystemSettings": true,
  "host.computer.resetPermissions": {
    ok: true,
    reset: true,
    settingsOpened: true,
    needsRestart: true,
    errorCode: true,
  },
  "host.computer.grants.set": true,
  "host.computer.grants.revoke": { revoked: true },
  "host.computer.resolveAppName": { id: true },
  "host.computer.installedApps": {
    supported: true,
    apps: [{ id: true, name: true, iconPath: true, category: true }],
    truncated: true,
    reason: true,
  },
  "host.computer.listApps": { ok: true, apps: [APP] },
  "host.computer.frontmostApp": { ok: true, app: APP },
  "host.computer.screenshot": {
    ok: true,
    screenshotId: true,
    image: true,
    width: true,
    height: true,
    scope: true,
    masked: true,
  },
  "host.computer.bringToFront": { ok: true, window: true },
  "host.computer.uiTree": {
    ok: true,
    window: WINDOW,
    elements: [
      {
        id: true,
        role: true,
        name: true,
        value: true,
        secure: true,
        enabled: true,
        selected: true,
        actions: true,
        bounds: { x: true, y: true, width: true, height: true },
        depth: true,
        parent: true,
      },
    ],
    truncated: true,
    truncation: { reason: true, depthReached: true, remainingNodes: true },
  },
  "host.computer.uiAction": {
    ok: true,
    effect: true,
    delivery: true,
    note: true,
    completed: true,
  },
  "host.computer.pointer": { ok: true, delivery: true },
  "host.computer.keys": { ok: true, delivery: true, focusValue: true },
  "host.computer.open": { ok: true, app: { id: true, name: true } },
  "host.computer.userActivity": { ok: true, idleSeconds: true, locked: true },
};

function keep(value: unknown, fields: Fields): unknown {
  if (fields === true || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    const [each] = fields as readonly [Fields];
    return value.map((entry) => keep(entry, each));
  }
  const known = fields as { readonly [key: string]: Fields };
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, entry]) => {
      const field = Object.hasOwn(known, key) ? known[key] : undefined;
      return field === undefined ? [] : [[key, keep(entry, field)]];
    }),
  );
}

/**
 * Moving the focus or the selection often shows nothing, so when that is all that is in doubt the
 * answer stays a success, as from a 0.3.0 runner: as failures these would end runs that work.
 */
const MOVES_ONLY =
  /^(?:(?:shift\+)?(?:(?:tab|left|right|up|down|page_?up|page_?down|home|end)(?:\+|$))+|(?:cmd|ctrl)\+a)$/;

/** It went out, but nobody can say that it worked: an older desktop must not call that done. */
const wentOut = (detail: string) => ({
  ok: false,
  code: "driver_error",
  detail,
  disposition: { delivered: "yes", retry: "unsafe" },
});

const NOT_SEEN = "sent_but_effect_not_seen";
const OTHER_WINDOW = "sent_but_went_to_another_window_of_the_app";

/**
 * The part of an answer that says "in doubt", in a field an older desktop reads. `sheets` holds the
 * grants and apps whose open sheet was told already: keys mostly go there on purpose (a save
 * panel), and as failures each time they would end a save that works. Any other step starts that
 * again, and so does the next run, which knows nothing of a panel left open.
 */
function doubt(
  method: string,
  params: unknown,
  answer: Record<string, unknown>,
  sheets: Set<string>,
) {
  const { token, app, action } = params as { token?: string; app?: string; action?: string };
  const sheet = `${token} ${app}`;
  if (/\.(?:keys|uiAction|pointer)$/.test(method) && !answer.toSheet) sheets.delete(sheet);
  const took = answer.took as { other?: true } | undefined;
  switch (method) {
    case "host.computer.uiAction":
      // For a menu item a 0.3.0 desktop says the same whatever the effect.
      if (took?.other && action === "menu") return wentOut(OTHER_WINDOW);
      return answer.suspectedNoop ||
        answer.selectedOnly ||
        answer.sliderAt !== undefined ||
        answer.choiceNow !== undefined ||
        took?.other
        ? { ...answer, effect: "unverified" }
        : answer;
    case "host.computer.pointer":
      return answer.suspectedNoop ? wentOut("sent_but_seems_to_have_done_nothing") : answer;
    case "host.computer.keys": {
      if (answer.maySubmit) return wentOut("sent_and_return_may_have_submitted_the_form");
      if (took?.other) return wentOut(OTHER_WINDOW);
      if (answer.toSheet && !sheets.has(sheet)) {
        sheets.add(sheet);
        return wentOut("sent_but_went_to_the_sheet_over_the_window");
      }
      const { text, combo } = params as { text?: string; combo?: string[] };
      const moves = text === undefined && MOVES_ONLY.test((combo ?? []).join("+").toLowerCase());
      return answer.effect === "unverified" && !moves ? wentOut(NOT_SEEN) : answer;
    }
    case "host.computer.screenshot":
      // The only word such a desktop has for a picture that is painted over.
      return answer.covered ? { ...answer, masked: Math.max(1, Number(answer.masked)) } : answer;
    default:
      return answer;
  }
}

function isPaste(params: unknown) {
  const { text, combo } = params as { text?: string; combo?: string[] };
  return text === undefined && /^(?:cmd|command|meta)\+v$/i.test((combo ?? []).join("+"));
}

/** A computer answer as a 0.3.0 desktop can read it. Refusals keep their code and disposition, but for one. */
export function forOlderDesktop(
  method: keyof typeof HostComputerMethods,
  params: unknown,
  answer: unknown,
  /** One set per connection. */
  sheets: Set<string>,
): unknown {
  const fields = DESKTOP_030[method];
  if (fields === undefined || answer === null || typeof answer !== "object") return answer;
  const failed = (value: object) => "ok" in value && value.ok === false && "code" in value;
  if (failed(answer)) {
    const { code, detail } = answer as { code?: string; detail?: string };
    // Refused before the press. No runner has a foreground, so a paste is to be done another way.
    const notPasted =
      method === "host.computer.keys" &&
      code === "needs_foreground" &&
      detail === "window_not_key" &&
      isPaste(params);
    return keep(
      notPasted ? { ...answer, code: "unsupported", detail: "paste_not_sent" } : answer,
      FAILURE,
    );
  }
  const told = doubt(method, params, answer as Record<string, unknown>, sheets);
  return keep(told, failed(told) ? FAILURE : fields);
}
