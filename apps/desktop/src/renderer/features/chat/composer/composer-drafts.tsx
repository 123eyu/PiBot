import type { ChatPeer } from "@pibot/client-core";
import type { Attachment, DraftTopicOptions } from "@pibot/protocol";
import {
  createContext,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

const noAttachments: Attachment[] = [];

function normalizeDraftOptions(
  value: DraftTopicOptions | undefined,
): DraftTopicOptions | undefined {
  if (!value) return undefined;
  const modelOverride = value.modelOverride;
  const yolo = value.yolo === true ? true : undefined;
  const windowsYoloAcknowledged = yolo && value.windowsYoloAcknowledged === true ? true : undefined;
  if (!modelOverride && !yolo) return undefined;
  return {
    ...(modelOverride ? { modelOverride } : {}),
    ...(yolo ? { yolo } : {}),
    ...(windowsYoloAcknowledged ? { windowsYoloAcknowledged } : {}),
  };
}

function sameDraftOptions(a: DraftTopicOptions | undefined, b: DraftTopicOptions | undefined) {
  return (
    a?.yolo === b?.yolo &&
    a?.windowsYoloAcknowledged === b?.windowsYoloAcknowledged &&
    a?.modelOverride?.provider === b?.modelOverride?.provider &&
    a?.modelOverride?.id === b?.modelOverride?.id &&
    a?.modelOverride?.thinkingLevel === b?.modelOverride?.thinkingLevel
  );
}

export function createComposerDrafts() {
  // Keep unsent drafts on the provider instance rather than per-peer so a brain reconnect
  // during startup never drops what the person already typed.
  const texts = new Map<string, string>();
  const options = new Map<string, DraftTopicOptions>();
  const queuedSends = new Map<string, string>();
  const retries = new WeakMap<ChatPeer, Map<string, Attachment[]>>();
  const listeners = new Set<() => void>();
  const notifyAll = () => {
    for (const notify of listeners) notify();
  };
  return {
    attachments: (peer: ChatPeer, key: string) => retries.get(peer)?.get(key) ?? noAttachments,
    seeded: (peer: ChatPeer, key: string) => retries.get(peer)?.has(key) ?? false,
    seed(peer: ChatPeer, key: string, items: Attachment[]) {
      let entries = retries.get(peer);
      if (!entries) {
        entries = new Map();
        retries.set(peer, entries);
      }
      entries.set(key, items);
      notifyAll();
    },
    read: (_peer: ChatPeer | undefined, key: string) => texts.get(key) ?? "",
    write(_peer: ChatPeer | undefined, key: string, change: SetStateAction<string>) {
      const before = texts.get(key) ?? "";
      const text = typeof change === "function" ? change(before) : change;
      if (text === before) return;
      if (text) texts.set(key, text);
      else texts.delete(key);
      notifyAll();
    },
    /** Carry an unsent startup draft (and any queued send) when an unresolved key resolves. */
    move(fromKey: string, toKey: string) {
      if (fromKey === toKey) return;
      let changed = false;
      const text = texts.get(fromKey);
      if (text && !texts.get(toKey)) {
        texts.set(toKey, text);
        texts.delete(fromKey);
        changed = true;
      }
      const queued = queuedSends.get(fromKey);
      if (queued && !queuedSends.has(toKey)) {
        queuedSends.set(toKey, queued);
        queuedSends.delete(fromKey);
        changed = true;
      }
      if (changed) notifyAll();
    },
    readQueuedSend: (key: string) => queuedSends.get(key),
    setQueuedSend(key: string, value: string | undefined) {
      const before = queuedSends.get(key);
      if (before === value) return;
      if (value) queuedSends.set(key, value);
      else queuedSends.delete(key);
      notifyAll();
    },
    takeQueuedSend(key: string): string | undefined {
      const value = queuedSends.get(key);
      if (value === undefined) return undefined;
      queuedSends.delete(key);
      notifyAll();
      return value;
    },
    readOptions: (_peer: ChatPeer, key: string) => options.get(key),
    writeOptions(
      _peer: ChatPeer,
      key: string,
      change: SetStateAction<DraftTopicOptions | undefined>,
    ) {
      const before = options.get(key);
      const next = normalizeDraftOptions(typeof change === "function" ? change(before) : change);
      if (sameDraftOptions(before, next)) return;
      if (next) options.set(key, next);
      else options.delete(key);
      notifyAll();
    },
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
}
export function useRetryDraft(
  peer: ChatPeer,
  botId: string | undefined,
  conversationId: string | undefined,
) {
  const drafts = useContext(Drafts);
  if (!drafts) throw new Error("Composer draft provider unavailable");
  const key = JSON.stringify(["dm", botId, conversationId]);
  const attachments = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.attachments(peer, key),
    () => noAttachments,
  );
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState<string>();
  const seeded = drafts.seeded(peer, key);
  // A user retry deliberately repeats the same bounded read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: attempt reloads a failed draft
  useEffect(() => {
    if (!botId || !conversationId || drafts.seeded(peer, key)) return;
    const controller = new AbortController();
    setFailed(undefined);
    void peer
      .call(
        "chat.retryDraft",
        { botId, conversationId },
        { signal: controller.signal, timeoutMs: 10000 },
      )
      .then(
        (result) => {
          if (controller.signal.aborted || drafts.seeded(peer, key)) return;
          if (result) drafts.write(peer, key, (current) => current || result.text);
          drafts.seed(peer, key, result?.attachments ?? []);
        },
        () => {
          if (!controller.signal.aborted) setFailed(key);
        },
      );
    return () => controller.abort();
  }, [peer, botId, conversationId, drafts, key, attempt]);
  return {
    attachments,
    ready: !botId || !conversationId || seeded,
    failed: failed === key,
    reload: () => setAttempt((value) => value + 1),
    remove: (id: string) =>
      drafts.seed(
        peer,
        key,
        attachments.filter((item) => item.id !== id),
      ),
    clear: () => drafts.seed(peer, key, []),
    /** Adds attachments that already exist (a message put back into the composer). */
    add: (items: Attachment[]) =>
      drafts.seed(peer, key, [
        ...attachments,
        ...items.filter((item) => !attachments.some((old) => old.id === item.id)),
      ]),
  };
}
const Drafts = createContext<ReturnType<typeof createComposerDrafts> | null>(null);

/** Unsent text belongs to the renderer/connection, never localStorage, model history or logs. */
export function ComposerDraftProvider({ children }: { children: ReactNode }) {
  const [drafts] = useState(createComposerDrafts);
  return <Drafts.Provider value={drafts}>{children}</Drafts.Provider>;
}

/** The Bot chat composer's draft key: a new topic's draft, else the conversation. */
export function dmDraftKey(botId: string | undefined, conversationOrDraftId: string | undefined) {
  return JSON.stringify(["dm", botId, conversationOrDraftId]);
}

/** The group composer's draft key: a topic draft, else the conversation, plus an open thread. */
export function groupDraftKey(groupId: string, conversationOrDraftId?: string, threadId?: string) {
  return JSON.stringify(["group", groupId, conversationOrDraftId, threadId]);
}

/**
 * Fills a composer that may not be on screen (the inbox or the Tasks panel opening a group chat):
 * the text joins any unsent draft rather than replacing it, as the composer's own fill does.
 */
export function useDraftFill() {
  const drafts = useContext(Drafts);
  return useCallback(
    (peer: ChatPeer, key: string, text: string) =>
      drafts?.write(peer, key, (current) => (current.trim() ? `${current}\n\n${text}` : text)),
    [drafts],
  );
}

/** Spoken words and the composer of the chat they were for, which may not be on screen. */
export function useSpokenDraft() {
  const drafts = useContext(Drafts);
  return useMemo(
    () => ({
      matches: (key: string, text: string) => (drafts?.read(undefined, key) ?? "") === text,
      replace(key: string, expected: string, text: string) {
        if (!drafts || (drafts.read(undefined, key) ?? "") !== expected) return false;
        drafts.write(undefined, key, text);
        return true;
      },
      /** They could not be sent: they join what is typed there. */
      keep: (key: string, text: string) =>
        drafts?.write(undefined, key, (current) =>
          // An addition of unclear fate has put them there already (useComposerDraft).
          current === text ? current : current.trim() ? `${current}\n\n${text}` : text,
        ),
      /**
       * They were sent: an addition in flight stands in an empty composer and leaves it again, and
       * so does one of unclear fate. False if there was nothing, or the person changed it.
       */
      sent(key: string, text: string) {
        if (drafts?.read(undefined, key) !== text) return false;
        drafts.write(undefined, key, "");
        return true;
      },
      /**
       * They had arrived after all: they leave the composer, also from between what is typed there,
       * so that Enter does not send them again. False if the person changed them.
       */
      takeOut(key: string, text: string) {
        const parts = `\n\n${drafts?.read(undefined, key) ?? ""}\n\n`;
        const at = parts.indexOf(`\n\n${text}\n\n`);
        if (!drafts || at < 0) return false;
        const rest = parts.slice(0, at) + parts.slice(at + text.length + 2);
        drafts.write(undefined, key, rest.slice(2, -2));
        return true;
      },
    }),
    [drafts],
  );
}

export function useComposerDraft(peer: ChatPeer, key: string, pendingText = "") {
  const drafts = useContext(Drafts);
  if (!drafts) throw new Error("Composer draft provider unavailable");
  const text = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.read(peer, key),
    () => "",
  );
  useLayoutEffect(() => {
    if (pendingText) drafts.write(peer, key, (current) => current || pendingText);
  }, [drafts, peer, key, pendingText]);
  // The closure owns its original key: a late send receipt must never clear another chat.
  const setText: Dispatch<SetStateAction<string>> = useCallback(
    (change) => drafts.write(peer, key, change),
    [drafts, peer, key],
  );
  return [text, setText] as const;
}

export function useComposerDraftMove() {
  const drafts = useContext(Drafts);
  if (!drafts) throw new Error("Composer draft provider unavailable");
  return useCallback((fromKey: string, toKey: string) => drafts.move(fromKey, toKey), [drafts]);
}

export function useQueuedStartupSend(key: string) {
  const drafts = useContext(Drafts);
  if (!drafts) throw new Error("Composer draft provider unavailable");
  const queued = useSyncExternalStore(
    drafts.subscribe,
    () => drafts.readQueuedSend(key),
    () => undefined,
  );
  const queue = useCallback((value: string) => drafts.setQueuedSend(key, value), [drafts, key]);
  const cancel = useCallback(() => drafts.setQueuedSend(key, undefined), [drafts, key]);
  const take = useCallback(() => drafts.takeQueuedSend(key), [drafts, key]);
  return { queued, queue, cancel, take };
}

/** Per-draft topic options (model override and auto-approve) stored alongside unsent draft text. */
export function useDraftTopicOptions(peer: ChatPeer, key: string | undefined) {
  const drafts = useContext(Drafts);
  if (!drafts) throw new Error("Composer draft provider unavailable");
  const value = useSyncExternalStore(
    drafts.subscribe,
    () => (key ? drafts.readOptions(peer, key) : undefined),
    () => undefined,
  );
  const setValue: Dispatch<SetStateAction<DraftTopicOptions | undefined>> = useCallback(
    (change) => {
      if (key) drafts.writeOptions(peer, key, change);
    },
    [drafts, peer, key],
  );
  const clear = useCallback(() => {
    if (key) drafts.writeOptions(peer, key, undefined);
  }, [drafts, peer, key]);
  return [value, setValue, clear] as const;
}
