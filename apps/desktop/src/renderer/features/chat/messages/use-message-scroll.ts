import {
  type RefObject,
  type UIEvent,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** How much a finished step or status line may shrink the newest reply without moving the chat. */
const HELD_SHRINK = 120;
/** Split replies follow each other within this time, and the receipt lands under the last one. */
const HOLD_AFTER_MS = 600;

/** Where the last message ends, as if nothing held the content's height. */
function naturalHeight(body: HTMLElement) {
  const last = body.lastElementChild;
  if (!(last instanceof HTMLElement)) return 0;
  const top = last.offsetParent === body ? last.offsetTop : last.offsetTop - body.offsetTop;
  return top + last.offsetHeight + Number.parseFloat(getComputedStyle(body).paddingBottom);
}

export function useMessageScroll({
  identity,
  active = true,
  pending,
  holdPosition,
  scroll,
  content,
  atBottom,
  anchor,
  messageIds,
  streaming,
  cancelFocus,
}: {
  identity: unknown;
  active?: boolean;
  pending: boolean;
  holdPosition: RefObject<boolean>;
  scroll: RefObject<HTMLDivElement | null>;
  content: RefObject<HTMLDivElement | null>;
  atBottom: RefObject<boolean>;
  anchor: RefObject<{ height: number; top: number } | undefined>;
  messageIds: readonly string[];
  /** A reply is being written: its status line and steps come and go at the bottom. */
  streaming: boolean;
  cancelFocus(): void;
}) {
  const activation = useRef<{ identity: unknown; active: boolean } | undefined>(undefined);
  const lastTop = useRef(0);
  const seenIds = useRef(messageIds);
  const [state, setState] = useState({ away: false, newCount: 0 });
  const held = useRef<{ height: number; width: number } | undefined>(undefined);
  const holding = useRef(streaming);
  const release = useCallback(() => {
    if (!held.current) return;
    held.current = undefined;
    if (content.current) content.current.style.minHeight = "";
  }, [content]);
  /**
   * While a reply is written, the running step opens and closes and its status line comes and
   * goes, several times a step. Pinned to the bottom, every such shrink pulled the whole chat
   * down and the next line pushed it up again. Keep the height reached so far; the next words or
   * step fill the space.
   */
  const hold = useCallback(() => {
    const body = content.current;
    if (!body || !holding.current) return;
    const natural = naturalHeight(body),
      width = body.clientWidth,
      before = held.current;
    const height =
      before && before.width === width && natural < before.height
        ? before.height - natural > HELD_SHRINK
          ? natural
          : before.height
        : natural;
    if (before?.height === height && before.width === width) return;
    held.current = { height, width };
    // A group's thread view sizes by content, the chat by border.
    const style = getComputedStyle(body);
    const padding =
      style.boxSizing === "border-box"
        ? 0
        : Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
    body.style.minHeight = `${height - padding}px`;
  }, [content]);
  const pin = useCallback(() => {
    const node = scroll.current;
    if (!node || !active || pending || holdPosition.current || anchor.current || !atBottom.current)
      return;
    hold();
    node.scrollTop = node.scrollHeight;
    lastTop.current = node.scrollTop;
  }, [active, pending, holdPosition, scroll, anchor, atBottom, hold]);
  useLayoutEffect(() => {
    if (streaming) {
      holding.current = true;
      return;
    }
    if (!holding.current) return;
    const timer = setTimeout(() => {
      holding.current = false;
      release();
      pin();
    }, HOLD_AFTER_MS);
    return () => clearTimeout(timer);
  }, [streaming, release, pin]);
  // Another conversation starts from its own height.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the conversation changes
  useLayoutEffect(() => release, [identity, release]);
  const jumpLatest = useCallback(() => {
    cancelFocus();
    const node = scroll.current;
    if (!node) return;
    node.scrollTo({
      top: node.scrollHeight,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    });
    atBottom.current = true;
    anchor.current = undefined;
    setState({ away: false, newCount: 0 });
  }, [cancelFocus, scroll, atBottom, anchor]);
  useLayoutEffect(() => {
    const previous = seenIds.current;
    const appended =
      messageIds.length > previous.length &&
      messageIds.at(-1) !== previous.at(-1) &&
      previous.every((id, index) => messageIds[index] === id);
    if (!atBottom.current && appended) {
      const added = messageIds.length - previous.length;
      if (added) setState((value) => ({ ...value, newCount: value.newCount + added }));
    }
    seenIds.current = messageIds;
  }, [messageIds, atBottom]);
  useLayoutEffect(() => {
    const previous = activation.current;
    activation.current = { identity, active };
    if ((!previous || previous.identity !== identity || !previous.active) && active && !pending) {
      atBottom.current = true;
      anchor.current = undefined;
      setState({ away: false, newCount: 0 });
    }
    pin();
  });
  useLayoutEffect(() => {
    const node = scroll.current,
      body = content.current;
    if (!node || !body || !active) return;
    // Observers run before the frame is painted: pinning a frame later showed every new line
    // below the edge first and then moved the chat up.
    const changed = () => pin();
    const observer = new ResizeObserver(changed);
    observer.observe(node);
    observer.observe(body);
    node.addEventListener("load", changed, true);
    const wheel = (event: WheelEvent) => {
      if (event.deltaY < 0) atBottom.current = false;
    };
    const key = (event: KeyboardEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("input,textarea,[contenteditable=true]")
      )
        return;
      if (["ArrowUp", "PageUp", "Home"].includes(event.key)) atBottom.current = false;
    };
    node.addEventListener("wheel", wheel, { passive: true });
    node.addEventListener("keydown", key);
    return () => {
      observer.disconnect();
      node.removeEventListener("load", changed, true);
      node.removeEventListener("wheel", wheel);
      node.removeEventListener("keydown", key);
    };
  }, [active, scroll, content, atBottom, pin]);
  useLayoutEffect(() => {
    if (!active) return;
    const key = (event: KeyboardEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("input,textarea,[contenteditable=true]")
      )
        return;
      const mac = navigator.platform.toLowerCase().includes("mac");
      if ((mac ? event.metaKey : event.ctrlKey) && event.key === "ArrowDown") {
        event.preventDefault();
        jumpLatest();
      } else if (event.key === "End") {
        event.preventDefault();
        jumpLatest();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [active, jumpLatest]);
  const onScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      if (!active || pending) return false;
      const node = event.currentTarget;
      // Precise trackpad deltas must accumulate: a near-bottom band would re-pin every frame
      // before a light gesture could leave it. Only resume following at the actual bottom.
      const bottom = node.scrollHeight - node.scrollTop - node.clientHeight <= 1;
      const movingUp = node.scrollTop < lastTop.current;
      if (!holdPosition.current && (bottom || !atBottom.current || movingUp))
        atBottom.current = bottom && !movingUp;
      lastTop.current = node.scrollTop;
      const away =
        !bottom && node.scrollHeight - node.scrollTop - node.clientHeight > node.clientHeight / 2;
      setState((value) => ({ away, newCount: away ? value.newCount : 0 }));
      return !holdPosition.current;
    },
    [active, pending, holdPosition, atBottom],
  );
  return { onScroll, jumpLatest, ...state };
}
