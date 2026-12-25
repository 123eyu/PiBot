import { messageShownText } from "@pibot/client-core";
import { toIntlLocale } from "@pibot/i18n";
import { type Message, type MessageQuote, messageForward, messageQuote } from "@pibot/protocol";
import {
  LayoutHint,
  revealFileLabel,
  useLayoutHintPending,
  useNavigation,
  useRpc,
  useSettings,
  useT,
  useWorkspace,
} from "@pibot/renderer-kit";
import { Button, Icon, IconButton, IconTile } from "@pibot/ui";
import {
  createContext,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  contextMenuPoint,
  menuKeys,
  useMenuPopover,
} from "../../workspace/profile/use-menu-popover.ts";
import { copyableImage, copyImage } from "./copy-image.ts";
import { MessageActionsProvider, useMessageActions } from "./MessageActionsContext.tsx";
import { MessageRetryDialog } from "./MessageRetryDialog.tsx";
import styles from "./message-reply.module.css";
import { useMessageFork } from "./use-message-fork.ts";

type Draft = { message: Message; name: string };
type Menu = Draft & {
  x: number;
  y: number;
  opener: HTMLElement;
  attachmentId?: string;
  /** For a Bot reply: the user message that started its run, the one a retry starts from. */
  retryFrom?: Message;
  /** The turn ran as a fixed command: it has no model session to start again from. */
  instant?: boolean;
  /** Text the user had selected inside this message when the menu opened; Copy copies only it. */
  selected?: string;
};
const ReplyContext = createContext<
  | {
      draft?: Draft;
      clear(id?: string): void;
      open(menu: Menu): void;
      quote(draft: Draft): void;
      fork: ReturnType<typeof useMessageFork>;
    }
  | undefined
>(undefined);
export function MessageReplyProvider({ children }: { children: ReactNode }) {
  return (
    <MessageActionsProvider>
      <ReplyProvider>{children}</ReplyProvider>
    </MessageActionsProvider>
  );
}
function ReplyProvider({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState<Draft>();
  const [menu, setMenu] = useState<Menu>();
  const [retry, setRetry] = useState<Message>();
  const { view } = useNavigation();
  const workspace = useWorkspace();
  const retryBot =
    view.name === "chat" && !view.groupId && !view.threadId
      ? workspace.bots.find(
          (bot) => (view.botId ? bot.id === view.botId : bot.isMain) && bot.category !== "image",
        )
      : undefined;
  const fork = useMessageFork(retryBot?.id);
  // Navigation abandons a dialog tied to its original message and Bot.
  // biome-ignore lint/correctness/useExhaustiveDependencies: route changes own dialog lifetime
  useEffect(
    () => setRetry(undefined),
    [view.botId, view.topicId, view.groupId, view.threadId, view.name],
  );
  const value = useMemo(
    () => ({
      draft,
      clear: (id?: string) =>
        setDraft((current) => (!id || current?.message.id === id ? undefined : current)),
      open: setMenu,
      quote: setDraft,
      fork,
    }),
    [draft, fork],
  );
  return (
    <ReplyContext.Provider value={value}>
      {children}
      {menu && (
        <ReplyMenu
          key={`${menu.message.id}:${menu.attachmentId ?? "text"}:${menu.x}:${menu.y}`}
          menu={menu}
          close={() => setMenu((current) => (current === menu ? undefined : current))}
          retry={
            !menu.instant && retryBot && retrySource(menu) && !retrySource(menu)?.routineTrigger
              ? () => {
                  setRetry(retrySource(menu));
                  setMenu(undefined);
                }
              : undefined
          }
          choose={() => {
            setDraft({ message: menu.message, name: menu.name });
            setMenu(undefined);
          }}
        />
      )}
      {retry && retryBot && (
        <MessageRetryDialog message={retry} botId={retryBot.id} close={() => setRetry(undefined)} />
      )}
    </ReplyContext.Provider>
  );
}
/** A user message retries from itself; a Bot reply from the user message that started its run. */
function retrySource(menu: Pick<Menu, "message" | "retryFrom">) {
  if (menu.message.role === "user") return menu.message;
  return menu.message.role === "assistant" && menu.retryFrom?.role === "user"
    ? menu.retryFrom
    : undefined;
}
function ReplyMenu({
  menu,
  close,
  choose,
  retry,
}: {
  menu: Menu;
  close(): void;
  choose(): void;
  retry?: () => void;
}) {
  const t = useT(),
    ref = useRef<HTMLDivElement>(null);
  const { peer } = useRpc();
  const actions = useMessageActions();
  const [pending, setPending] = useState(false),
    [failed, setFailed] = useState<"copy" | "reveal">();
  const image = copyableImage(menu.message, menu.attachmentId);
  // A generated image's text is only a placeholder; the image is what the user wants to copy.
  const copying = useRef<AbortController>(undefined);
  useEffect(() => () => copying.current?.abort(), []);
  useMenuPopover(ref, menu.opener, menu.x, menu.y, close);
  // A forward copies only what the user wrote, never the hidden material.
  const copyText = menu.selected || messageShownText(menu.message, t);
  return (
    <div
      ref={ref}
      popover="manual"
      role="menu"
      aria-label={t("messages.actions")}
      className={styles.menu}
      onKeyDown={(e) => menuKeys(e, close)}
    >
      <Button variant="ghost" role="menuitem" onClick={choose}>
        <IconTile icon="quote" tone="blue" size="sm" />
        {t("chat.quote")}
      </Button>
      {retry && (
        <Button variant="ghost" role="menuitem" onClick={retry}>
          <IconTile icon="refresh" tone="orange" size="sm" />
          {t("messages.retry")}
        </Button>
      )}
      <hr />
      <Button
        variant="ghost"
        role="menuitem"
        disabled={pending || !copyText}
        onClick={() => {
          setPending(true);
          setFailed(undefined);
          void navigator.clipboard.writeText(copyText).then(close, () => {
            setPending(false);
            setFailed("copy");
          });
        }}
      >
        <IconTile icon="copy" tone="neutral" size="sm" />
        {t(menu.selected ? "messages.copySelection" : "messages.copy")}
      </Button>
      {image && (
        <Button
          variant="ghost"
          role="menuitem"
          disabled={!peer || pending}
          onClick={() => {
            if (!peer || pending) return;
            setPending(true);
            setFailed(undefined);
            copying.current = new AbortController();
            void copyImage(peer, menu.message, image, copying.current.signal).then(close, () => {
              setPending(false);
              setFailed("copy");
            });
          }}
        >
          <IconTile icon="image" tone="neutral" size="sm" />
          {t(pending ? "chat.copyingImage" : "chat.copyImage")}
        </Button>
      )}
      {actions && menu.message.role !== "error" && (
        <>
          <hr />
          <Button
            variant="ghost"
            role="menuitem"
            // The brain translates the stored text, which for a forward is the hidden material
            // and for a routine's trigger message the model's instructions.
            disabled={
              !menu.message.content.trim() ||
              !!messageForward(menu.message) ||
              !!menu.message.routineTrigger
            }
            onClick={() => {
              actions.translate(menu.message);
              close();
            }}
          >
            <IconTile icon="globe" tone="violet" size="sm" />
            {t("messages.translate")}
          </Button>
          <Button
            variant="ghost"
            role="menuitem"
            onClick={() => {
              actions.select(menu.message, menu.name);
              close();
            }}
          >
            <IconTile icon="check" tone="teal" size="sm" />
            {t("messages.select")}
          </Button>
          <Button
            variant="ghost"
            role="menuitem"
            onClick={() => {
              actions.transfer(menu.message, menu.name, false);
              close();
            }}
          >
            <IconTile icon="send" tone="pink" size="sm" />
            {t("messages.forward")}
          </Button>
          <Button
            variant="ghost"
            role="menuitem"
            onClick={() => {
              actions.transfer(menu.message, menu.name, true);
              close();
            }}
          >
            <IconTile icon="users" tone="teal" size="sm" />
            {t("messages.createGroup")}
          </Button>
        </>
      )}
      {menu.attachmentId && (
        <>
          <hr />
          <Button
            variant="ghost"
            role="menuitem"
            disabled={!peer || pending}
            onClick={() => {
              if (!peer || !menu.attachmentId || pending) return;
              setPending(true);
              setFailed(undefined);
              const controller = new AbortController();
              copying.current = controller;
              void peer
                .call(
                  "chat.revealAttachment",
                  {
                    id: menu.attachmentId,
                    messageId: menu.message.id,
                  },
                  { signal: controller.signal, timeoutMs: 20_000 },
                )
                .then(close, () => {
                  if (controller.signal.aborted) return;
                  setPending(false);
                  setFailed("reveal");
                });
            }}
          >
            <IconTile icon="folder" tone="blue" size="sm" />
            {t(revealFileLabel())}
          </Button>
        </>
      )}
      {failed && (
        <p role="alert">{t(failed === "copy" ? "messages.copyFailed" : "log.actionError")}</p>
      )}
    </div>
  );
}
/**
 * A user report: right-clicking a selection copied the whole message. Text selected wholly inside
 * this message is what the user means to copy; anything else copies the message as before.
 */
function selectedWithin(opener: HTMLElement) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.anchorNode || !selection.focusNode)
    return "";
  if (!opener.contains(selection.anchorNode) || !opener.contains(selection.focusNode)) return "";
  return selection.toString().trim();
}
export function useMessageReply() {
  return useContext(ReplyContext);
}
export function useMessageReplyMenu(
  message: Message,
  name: string,
  preview: boolean,
  retryFrom?: Message,
  instant?: boolean,
) {
  const reply = useMessageReply();
  const actions = useMessageActions();
  // Read at the right-button press: macOS selects the word under the pointer before the menu
  // event, which would turn "copy the message" into "copy one word".
  const pressed = useRef<string | undefined>(undefined);
  if (!reply || preview || message.status === "streaming") return {};
  const open = (
    opener: HTMLElement,
    x: number,
    y: number,
    target: EventTarget | null,
    selected = selectedWithin(opener),
  ) => {
    const image =
      target instanceof Element
        ? target.closest<HTMLElement>("[data-file-attachment-id], [data-image-attachment-id]")
        : null;
    const attachmentId =
      image &&
      opener.contains(image) &&
      message.attachments?.find(
        (a) => a.id === (image.dataset.fileAttachmentId ?? image.dataset.imageAttachmentId),
      )?.id;
    reply.open({
      message,
      name,
      opener,
      x,
      y,
      ...(selected ? { selected } : {}),
      ...(attachmentId ? { attachmentId } : {}),
      ...(retryFrom ? { retryFrom } : {}),
      ...(instant ? { instant } : {}),
    });
  };
  return {
    tabIndex: 0,
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      if (!actions?.selecting || message.role === "error") return;
      event.preventDefault();
      event.stopPropagation();
      actions.toggle(message, name);
    },
    onMouseDown: (event: MouseEvent<HTMLElement>) => {
      if (event.button === 2) pressed.current = selectedWithin(event.currentTarget);
    },
    onContextMenu: (event: MouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      const selected = pressed.current ?? selectedWithin(event.currentTarget);
      pressed.current = undefined;
      const { x, y } = contextMenuPoint(event.currentTarget, event.clientX, event.clientY);
      open(event.currentTarget, x, y, event.target, selected);
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (
        actions?.selecting &&
        message.role !== "error" &&
        (event.key === " " || event.key === "Enter") &&
        event.target === event.currentTarget
      ) {
        event.preventDefault();
        actions.toggle(message, name);
        return;
      }
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        const { x, y } = contextMenuPoint(event.currentTarget);
        open(event.currentTarget, x, y, event.target);
      }
    },
  };
}
function QuoteSummary({
  quote,
  name,
}: {
  quote: Pick<MessageQuote, "role" | "content" | "attachments">;
  name: string;
}) {
  const t = useT();
  const images = quote.attachments.filter((a) => a.kind === "image").length;
  return (
    <div className={styles.summary}>
      <strong>{quote.role === "user" ? t("chat.you") : name}</strong>
      <span>
        {quote.content.slice(0, 2000) || t(images ? "chat.quoteImage" : "chat.quoteAttachment")}
      </span>
      {images > 0 && <small>{t("chat.quoteImages", { count: images })}</small>}
    </div>
  );
}
export function ReplyDraft({
  textarea,
  disabled,
}: {
  textarea: RefObject<HTMLTextAreaElement | null>;
  disabled: boolean;
}) {
  const t = useT(),
    reply = useMessageReply(),
    draft = reply?.draft;
  useEffect(() => {
    if (draft) textarea.current?.focus();
  }, [draft, textarea]);
  if (!draft || !reply) return null;
  return (
    <aside className={styles.draft} aria-label={t("chat.quoting")}>
      <QuoteSummary
        name={draft.name}
        quote={{
          role: draft.message.role,
          content: messageShownText(draft.message, t),
          attachments: draft.message.attachments ?? [],
        }}
      />
      <IconButton label={t("chat.cancelQuote")} disabled={disabled} onClick={() => reply.clear()}>
        <Icon name="close" size={16} />
      </IconButton>
    </aside>
  );
}
export function QuotedMessage({ message }: { message: Message }) {
  const quote = messageQuote(message);
  return quote ? <QuoteLink conversationId={message.conversationId} quote={quote} /> : null;
}
function QuoteLink({ conversationId, quote }: { conversationId: string; quote: MessageQuote }) {
  const { view, navigate } = useNavigation();
  const t = useT();
  return (
    <button
      type="button"
      className={styles.record}
      data-message-quote
      title={t("messages.openQuote")}
      onClick={() => {
        if (view.name !== "chat") return;
        // The quote already belongs to this conversation. Keep a historical group topic
        // read-only and focus the row without activating that topic on the brain.
        navigate({
          ...view,
          ...(view.threadId ? {} : { topicId: conversationId }),
          focus: { messageId: quote.messageId },
        });
      }}
    >
      <QuoteSummary quote={quote} name={quote.author} />
    </button>
  );
}

/** Sending it again must not make a messaging app's or another Bot's words the person's own. */
function typedByPerson({ usage }: Message) {
  const origin = usage && typeof usage === "object" && !Array.isArray(usage) && usage.inputOrigin;
  return origin === "user" || origin === "phone";
}

export function MessageToolbar({
  message,
  name,
  retryFrom,
  instant,
  sendAgain,
}: Draft & Pick<Menu, "retryFrom" | "instant"> & { sendAgain?: () => void }) {
  const t = useT();
  const { language } = useSettings();
  const { peer } = useRpc();
  const actions = useMessageActions();
  const reply = useMessageReply();
  const [copied, setCopied] = useState<"done" | "failed">();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const copying = useRef<AbortController>(undefined);
  const toolbar = useRef<HTMLFieldSetElement>(null);
  // The move notice waits for the first hover, when the toolbar actually appears.
  const hintPending = useLayoutHintPending("messageToolbar");
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    if (!hintPending || hovered) return;
    const article = toolbar.current?.closest("article");
    if (!article) return;
    const enter = () => setHovered(true);
    article.addEventListener("pointerenter", enter);
    return () => article.removeEventListener("pointerenter", enter);
  }, [hintPending, hovered]);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      copying.current?.abort();
    },
    [],
  );
  if (!reply || actions?.selecting || message.status === "streaming" || message.role === "error")
    return null;
  const source = retrySource({ message, retryFrom });
  const fork = message.role === "user" ? "edit" : "regenerate";
  const canFork =
    reply.fork.enabled &&
    source?.status === "done" &&
    (!instant || (!!sendAgain && typedByPerson(source))) &&
    !source.routineTrigger &&
    (fork === "edit" || (message.status === "done" && !messageForward(source)));
  const working = reply.fork.state?.status === "working";
  const state = reply.fork.state?.rowId === message.id ? reply.fork.state.status : undefined;
  const text = messageShownText(message, t);
  const image = copyableImage(message);
  const time = new Date(message.createdAt);
  const copyLabel = t(copied === "done" ? "messages.copied" : "messages.copy");

  async function copy(row: HTMLElement) {
    if (copying.current) return;
    const controller = new AbortController();
    copying.current = controller;
    try {
      const selection = selectedWithin(row);
      if (selection) await navigator.clipboard.writeText(selection);
      else if (image && peer) await copyImage(peer, message, image, controller.signal);
      else await navigator.clipboard.writeText(text);
      if (!controller.signal.aborted) setCopied("done");
    } catch {
      if (!controller.signal.aborted) setCopied("failed");
    } finally {
      copying.current = undefined;
      clearTimeout(timer.current);
      if (!controller.signal.aborted) timer.current = setTimeout(() => setCopied(undefined), 2_000);
    }
  }

  return (
    <>
      <fieldset
        ref={toolbar}
        data-message-toolbar
        className={styles.toolbar}
        aria-label={t("messages.actions")}
      >
        <time dateTime={message.createdAt}>
          {time.toLocaleTimeString(toIntlLocale(language), { hour: "numeric", minute: "2-digit" })}
        </time>
        <IconButton
          label={copyLabel}
          title={copyLabel}
          variant="ghost"
          disabled={!text && !image}
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            const row = event.currentTarget.closest<HTMLElement>("[data-message-id]");
            if (row) void copy(row);
          }}
        >
          <Icon name={copied === "done" ? "check" : "copy"} size={14} />
        </IconButton>
        <IconButton
          label={t("chat.quote")}
          title={t("chat.quote")}
          variant="ghost"
          onClick={() => reply.quote({ message, name })}
        >
          <Icon name="quote" size={14} />
        </IconButton>
        {canFork && (
          <Button
            variant="ghost"
            className={styles.forkButton}
            disabled={working || reply.fork.state?.status === "uncertain"}
            title={t(
              instant
                ? "messages.sendAgainHint"
                : fork === "edit"
                  ? "messages.editForkHint"
                  : "messages.regenerateForkHint",
            )}
            aria-label={t(fork === "edit" ? "messages.editFork" : "messages.regenerateFork")}
            onClick={() =>
              instant ? sendAgain?.() : void reply.fork.start(message.id, source, fork)
            }
          >
            <Icon name={fork === "edit" ? "edit" : "refresh"} size={14} />
            <span>{t(fork === "edit" ? "messages.editFork" : "messages.regenerateFork")}</span>
          </Button>
        )}
        <IconButton
          label={t("messages.actions")}
          title={t("messages.actions")}
          variant="ghost"
          aria-haspopup="menu"
          onClick={(event) => {
            const button = event.currentTarget;
            const row = button.closest<HTMLElement>("[data-message-id]");
            if (!row) return;
            const bounds = button.getBoundingClientRect();
            reply.open({
              message,
              name,
              opener: button,
              x: bounds.left,
              y: bounds.bottom,
              retryFrom,
              instant,
              selected: selectedWithin(row),
            });
          }}
        >
          <Icon name="more" size={14} />
        </IconButton>
      </fieldset>
      {hovered && hintPending && <LayoutHint kind="messageToolbar" anchor={toolbar} />}
      {copied && (
        <span
          role="status"
          className={copied === "done" ? styles.copyFeedback : styles.toolbarStatus}
        >
          {t(copied === "done" ? "messages.copied" : "messages.copyFailed")}
        </span>
      )}
      {state && (
        <div className={styles.toolbarStatus} role="status">
          {t(
            state === "working"
              ? "messages.creatingFork"
              : state === "uncertain"
                ? "messages.forkUncertain"
                : "messages.forkFailed",
          )}
          {state === "uncertain" && (
            <>
              <Button variant="ghost" onClick={() => void reply.fork.check()}>
                {t("messages.checkStatus")}
              </Button>
              <Button variant="ghost" onClick={reply.fork.dismiss}>
                {t("messages.checkForkLater")}
              </Button>
            </>
          )}
        </div>
      )}
    </>
  );
}
