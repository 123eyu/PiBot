import {
  keyComboEvents,
  keyComboTypes,
  sameTypedText,
  typedLines,
  typedMismatch,
  UPLOAD_DATA_TOTAL_MAX,
} from "@pibot/browser-contract";
import { debuggerAvailable, withDebugger } from "./debugger.ts";

type Page = { tab: string; url: string; title: string; loading: boolean; blocked: never[] };
export interface StepTools {
  callContent(
    tabId: number,
    method: string,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  pageOf(tabId: number): Promise<Page>;
  settled(tabId: number, ms?: number): Promise<unknown>;
  /** Tells the page the Bot is typing there now, so its shield lets these keys through. */
  typing(tabId: number, on: boolean): Promise<void>;
}

/** A debugger step that types: the page's shield lets its keys through while it runs. */
async function whileTyping<T>(tools: StepTools, tabId: number, step: () => Promise<T>): Promise<T> {
  await tools.typing(tabId, true);
  try {
    return await step();
  } finally {
    await tools.typing(tabId, false);
  }
}

function error(code: string, message: string): never {
  throw Object.assign(new Error(message), { code });
}
const codeOf = (caught: unknown) => (caught as { code?: unknown } | undefined)?.code;
const mac = () => /Mac/i.test(navigator.userAgent);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
type Outcome = {
  verified?: boolean;
  mismatch?: "not_cleared" | "partial" | "extra" | "different";
  trusted?: boolean;
};
const outcomeOf = (read: unknown, text: string, trusted: boolean): Outcome => ({
  ...(typeof read !== "string"
    ? {}
    : sameTypedText(read, text)
      ? { verified: true }
      : { verified: false, mismatch: typedMismatch(read, text) }),
  ...(trusted ? { trusted: true } : {}),
});

/**
 * A plain field: `type`, then read the value back. Fields that ignore script input (some
 * frameworks) get the text again as trusted input over their selected value.
 */
async function fillValue(
  tools: StepTools,
  tabId: number,
  ref: string,
  text: string,
  trustedRetry = debuggerAvailable(),
): Promise<Outcome> {
  await tools.callContent(tabId, "type", { ref, text });
  const first = (await tools.callContent(tabId, "readValue", { ref })).value;
  const typed = outcomeOf(first, text, false);
  if (typed.verified !== false || !trustedRetry) return typed;
  // focusEdit refuses password, one-time-code and card fields, like `type` does.
  await tools.callContent(tabId, "focusEdit", { ref });
  await whileTyping(tools, tabId, () =>
    withDebugger(tabId, async (send) => {
      if (text) await send("Input.insertText", { text });
      else
        for (const event of keyComboEvents(["delete"], mac()))
          await send("Input.dispatchKeyEvent", { ...event });
    }),
  );
  return outcomeOf((await tools.callContent(tabId, "readValue", { ref })).value, text, true);
}

/**
 * A rich editor (Reddit's comment box, X's composer): the old content is selected and deleted
 * with trusted keys and checked empty, otherwise nothing is typed (so a retry never adds the
 * text twice). Then the text goes in as a paste, from which the editor builds its own
 * paragraphs; when it ignores that or keeps something else, it is cleared again and the text is
 * typed line by line with Shift+Enter between lines (never Enter, which sends in chat boxes).
 */
async function fillRich(
  tools: StepTools,
  tabId: number,
  ref: string,
  text: string,
): Promise<Outcome> {
  const read = async () => {
    const value = (await tools.callContent(tabId, "readValue", { ref })).value;
    return typeof value === "string" ? value : "";
  };
  return whileTyping(tools, tabId, () =>
    withDebugger(tabId, async (send) => {
      const press = async (combo: string[]) => {
        for (const event of keyComboEvents(combo, mac()))
          await send("Input.dispatchKeyEvent", { ...event });
      };
      const clear = async () => {
        await tools.callContent(tabId, "focusEdit", { ref });
        await press(["cmd", "a"]);
        await press(["backspace"]);
        await pause(80);
        return !(await read()).trim();
      };
      if (!(await clear()) && !(await clear()))
        return { verified: false, mismatch: "not_cleared", trusted: true };
      if (!text) return { verified: true, trusted: true };
      const { handled } = await tools.callContent(tabId, "paste", { ref, text });
      await pause(200);
      const pasted = await read();
      if (sameTypedText(pasted, text)) return { verified: true, trusted: true };
      if ((handled === true || pasted.trim()) && !(await clear()))
        return outcomeOf(pasted, text, true);
      const lines = typedLines(text);
      for (const [index, line] of lines.entries()) {
        if (line) await send("Input.insertText", { text: line });
        if (index < lines.length - 1) await press(["shift", "enter"]);
      }
      await pause(200);
      return outcomeOf(await read(), text, true);
    }),
  );
}

/**
 * `type`, replacing what the field holds, then the text read back. Enter comes last, so the
 * check sees the field before a submit clears it. `detail` (0.0.4.3 and later) asks for the
 * reason a read-back differs.
 */
async function fill(tools: StepTools, tabId: number, params: Record<string, unknown>) {
  const ref = String(params.ref);
  const text = String(params.text);
  // Refuses password, one-time-code and card fields before anything else happens.
  const { kind } = await tools.callContent(tabId, "editKind", { ref });
  const typed =
    kind === "rich" && debuggerAvailable()
      ? await fillRich(tools, tabId, ref, text).catch((caught: unknown) => {
          // A page that refuses the debugger still gets the script editing of `type`.
          if ((caught as { code?: unknown }).code !== "browser_page_unavailable") throw caught;
          return fillValue(tools, tabId, ref, text, false);
        })
      : await fillValue(tools, tabId, ref, text);
  if (params.submit === true) await tools.callContent(tabId, "submit", { ref });
  return {
    ...(await tools.pageOf(tabId)),
    ...(typed.verified === undefined ? {} : { verified: typed.verified }),
    ...(typed.trusted ? { trusted: true } : {}),
    ...(params.detail === true && typed.mismatch ? { mismatch: typed.mismatch } : {}),
  };
}

async function keys(tools: StepTools, tabId: number, params: Record<string, unknown>) {
  const combo = (params.keys as string[]).map(String);
  const typing = keyComboTypes(combo, mac());
  // Checked before attaching: secret fields never receive Bot keystrokes.
  if (params.ref) await tools.callContent(tabId, "focus", { ref: params.ref, typing });
  else if (typing && (await tools.callContent(tabId, "activeSecret", {})).secret === true)
    error("browser_secret_field", "Password, code and card fields are refused");
  const started = Date.now();
  await whileTyping(tools, tabId, () =>
    withDebugger(tabId, async (send) => {
      for (const event of keyComboEvents(combo, mac()))
        await send("Input.dispatchKeyEvent", { ...event });
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  await tools.settled(tabId);
  // Enter or Space on an upload button: the page's guard kept the picker closed. A page that
  // navigated away has a fresh script that blocked nothing, and one that cannot be read now
  // cannot have asked for a picker through it either.
  const chooser = await tools
    .callContent(tabId, "fileChooser", { since: started })
    .catch(() => ({ blocked: false }));
  if (chooser.blocked === true)
    error("browser_file_chooser", "This key would open the system file picker");
  return tools.pageOf(tabId);
}

/**
 * Upload contents Pi Bot sent ahead (`uploadChunk`), by upload id: pieces per file in order.
 * Forgotten when used, after two minutes, or when they would grow past the upload limit.
 */
const staged = new Map<string, { at: number; files: string[][]; chars: number }>();
const STAGED_MAX_CHARS = Math.ceil((UPLOAD_DATA_TOTAL_MAX * 4) / 3) + 64;
export function stageChunk(params: Record<string, unknown>) {
  const now = Date.now();
  for (const [id, entry] of staged) if (now - entry.at > 120_000) staged.delete(id);
  const id = String(params.id);
  const entry = staged.get(id) ?? { at: now, files: [], chars: 0 };
  const data = String(params.data);
  entry.chars += data.length;
  if (entry.chars > STAGED_MAX_CHARS) {
    staged.delete(id);
    error("browser_upload_too_large", "The files are too large to upload");
  }
  const file = Number(params.file);
  const pieces = entry.files[file] ?? [];
  pieces[Number(params.index)] = data;
  entry.files[file] = pieces;
  entry.at = now;
  staged.set(id, entry);
}
function takeStaged(params: Record<string, unknown>) {
  const meta = params.staged as
    | { id: string; files: { name: string; type: string; size: number }[] }
    | undefined;
  if (!meta) return undefined;
  const entry = staged.get(meta.id);
  staged.delete(meta.id);
  if (!entry) return undefined;
  const files = meta.files.map((file, index) => ({
    ...file,
    data: (entry.files[index] ?? []).join(""),
  }));
  // A missing or short piece would put a broken file on the page: leave it to the paths instead.
  return files.every((file) => Math.floor((file.data.length * 3) / 4) >= file.size)
    ? files
    : undefined;
}
const fileAccess = () =>
  new Promise<boolean>((resolve) => {
    try {
      chrome.extension.isAllowedFileSchemeAccess((allowed) => resolve(allowed === true));
    } catch {
      resolve(false);
    }
  });

async function upload(tools: StepTools, tabId: number, params: Record<string, unknown>) {
  const paths = (params.paths as string[]).map(String);
  const contents = takeStaged(params);
  const nonce = crypto.randomUUID();
  // The page marks its own file input (or the one behind an "Upload" button) so the debugger
  // and the page script find exactly that node.
  await tools.callContent(tabId, "markFile", { ref: params.ref, nonce });
  try {
    // Without access to file URLs Chrome refuses local paths through the debugger ("Not
    // allowed"), so the page gets the contents Pi Bot sent instead.
    if (contents && !(await fileAccess())) {
      await tools.callContent(tabId, "setFiles", { nonce, files: contents });
      return tools.pageOf(tabId);
    }
    try {
      await setByDebugger(tools, tabId, nonce, paths);
    } catch (caught) {
      // Only a refusal means that the page has no file yet; after a lost answer a second set
      // could upload it twice.
      if (!contents || codeOf(caught) === "browser_page_not_responding") throw caught;
      await tools.callContent(tabId, "setFiles", { nonce, files: contents });
    }
  } finally {
    await tools.callContent(tabId, "unmarkFile", { nonce }).catch(() => {
      // The page navigated away and the mark went with it.
    });
  }
  return tools.pageOf(tabId);
}

async function setByDebugger(tools: StepTools, tabId: number, nonce: string, paths: string[]) {
  await withDebugger(tabId, async (send) => {
    const { root } = (await send("DOM.getDocument", { depth: 0 })) as {
      root: { nodeId: number };
    };
    const { nodeId } = (await send("DOM.querySelector", {
      nodeId: root.nodeId,
      selector: `input[type="file"][data-pibot-upload="${nonce}"]`,
    })) as { nodeId: number };
    if (!nodeId) error("browser_ref_not_found", "The file input was not found");
    // Verify identity after resolving the node id, then act only on that id.
    await tools.callContent(tabId, "verifyFile", { nonce });
    try {
      await send("DOM.setFileInputFiles", { nodeId, files: paths });
    } catch (caught) {
      if (/detached|not attached|target closed/i.test(String((caught as Error)?.message ?? caught)))
        error("browser_page_not_responding", "The page did not answer in time");
      throw caught;
    }
  });
}

async function waitRequest(tools: StepTools, tabId: number, params: Record<string, unknown>) {
  const fragment = String(params.value);
  const timeoutMs = Number(params.timeoutMs ?? 10_000);
  const seen = await withDebugger(
    tabId,
    async (send, on) => {
      let off: () => void = () => undefined;
      const result = new Promise<{ matched: boolean; status?: number }>((resolve) => {
        const timer = setTimeout(() => resolve({ matched: false }), timeoutMs);
        off = on("Network.responseReceived", (event) => {
          // Only the URL (to match) and the status code are read from the event.
          const response = event.response as { url?: unknown; status?: unknown } | undefined;
          if (typeof response?.url !== "string" || !response.url.includes(fragment)) return;
          clearTimeout(timer);
          const status = typeof response.status === "number" ? Math.trunc(response.status) : -1;
          resolve({ matched: true, ...(status >= 0 && status <= 999 ? { status } : {}) });
        });
      });
      await send("Network.enable", {});
      try {
        return await result;
      } finally {
        off();
        await send("Network.disable", {}).catch(() => undefined);
      }
    },
    timeoutMs,
  );
  return { page: await tools.pageOf(tabId), ...seen };
}

/** The 0.0.4.0 steps; Pi Bot sends them only to an extension whose hello names that version. */
export function trustedStep(
  tools: StepTools,
  name: string,
  tabId: number,
  params: Record<string, unknown>,
): Promise<unknown> | undefined {
  if (name === "fill") return fill(tools, tabId, params);
  if (name === "keys") return keys(tools, tabId, params);
  if (name === "upload") return upload(tools, tabId, params);
  if (name === "waitRequest") return waitRequest(tools, tabId, params);
  return undefined;
}
