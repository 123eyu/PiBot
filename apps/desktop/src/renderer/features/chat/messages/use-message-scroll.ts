import {
  type RefObject,
  type UIEvent,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** How much of the view a finished step or status line may leave empty without moving the chat. */
const HELD_SHARE = 0.5;
const HELD_SHRINK = 120;
/** Split replies follow each other within this time, and the receipt lands under the last one. */
const HOLD_AFTER_MS = 600;

/** Closing the space a finished turn leaves empty. */
const SETTLE_MS = 240;

function topIn(body: HTMLElement, row: HTMLElement) {
  return row.offsetParent === body ? row.offsetTop : row.offsetTop - body.offsetTop;
}

/** Where the last message ends, as if nothing held the content's height. */
function naturalHeight(body: HTMLElement) {
  const last = body.lastElementChild;
  if (!(last instanceof HTMLElement)) return 0;
  return (
    topIn(body, last) + last.offsetHeight + Number.parseFloat(getComputedStyle(body).paddingBottom)
  );
}

/** The topmost row that starts inside the view, or the last row when one reply fills it. */
function firstRowInView(body: HTMLElement, viewTop: number) {
  let found: { row: HTMLElement; top: number } | undefined;
  for (let row = body.lastElementChild; row instanceof HTMLElement; ) {
    const top = topIn(body, row);
    if (found && top < viewTop) break;
    found = { row, top };
    row = row.previousElementSibling;
  }
  return found;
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
  const inView = useRef<{ row: HTMLElement; top: number } | undefined>(undefined);
  const glide = useRef<Animation | undefined>(undefined);
  const release = useCallback(() => {
    glide.current?.cancel();
    glide.current = undefined;
    if (!held.current) return;
    held.current = undefined;
    inView.current = undefined;
    if (content.current) content.current.style.minHeight = "";
  }, [content]);
  /**
   * While a reply is written, the running step opens and closes and its status line comes and
   * goes, several times a step. Pinned to the bottom, every such shrink pulled the whole chat
   * down and the next line pushed it up again. Keep the height reached so far; the next words or
   * step fill the space.
   *
   * Only what is in view is held. A card further up that reloads gets shorter and grows back; with
   * the whole height held, everything below it moved up and down by as much each time.
   */
  const hold = useCallback(() => {
    const body = content.current;
    if (!body || !holding.current) return;
    const natural = naturalHeight(body),
      width = body.clientWidth,
      before = held.current,
      anchorRow = inView.current;
    const moved =
      anchorRow?.row.parentElement === body ? topIn(body, anchorRow.row) - anchorRow.top : 0;
    const kept = before?.width === width ? before.height + moved : 0;
    const limit = Math.max(HELD_SHRINK, (scroll.current?.clientHeight ?? 0) * HELD_SHARE);
    const height = kept > natural && kept - natural <= limit ? kept : natural;
    glide.current?.cancel();
    glide.current = undefined;
    if (before?.height === height && before.width === width) return;
    held.current = { height, width };
    // A group's thread view sizes by content, the chat by border.
    const style = getComputedStyle(body);
    const padding =
      style.boxSizing === "border-box"
        ? 0
        : Number.parseFloat(style.paddingTop) + Number.parseFloat(style.paddingBottom);
    body.style.minHeight = `${height - padding}px`;
  }, [content, scroll]);
  /** The turn is over: close the space it left in one short glide instead of a jump. */
  const settle = useCallback(() => {
    const body = content.current,
      before = held.current;
    if (!body || !before) return;
    const spare = before.height - naturalHeight(body);
    const from = Number.parseFloat(body.style.minHeight);
    release();
    if (spare <= 1 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    glide.current = body.animate(
      [{ minHeight: `${from}px` }, { minHeight: `${Math.max(0, from - spare)}px` }],
      { duration: SETTLE_MS, easing: "ease-out" },
    );
  }, [content, release]);
  const pin = useCallback(() => {
    const node = scroll.current;
    if (!node || !active || pending || holdPosition.current || anchor.current || !atBottom.current)
      return;
    hold();
    node.scrollTop = node.scrollHeight;
    lastTop.current = node.scrollTop;
    const body = content.current;
    inView.current = body && held.current ? firstRowInView(body, node.scrollTop) : undefined;
  }, [active, pending, holdPosition, scroll, content, anchor, atBottom, hold]);
  useLayoutEffect(() => {
    if (streaming) {
      holding.current = true;
      return;
    }
    if (!holding.current) return;
    const timer = setTimeout(() => {
      holding.current = false;
      settle();
      pin();
    }, HOLD_AFTER_MS);
    return () => clearTimeout(timer);
  }, [streaming, settle, pin]);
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
    // A held height hides a row's own change from the body, so the rows are watched as well.
    const rows = new MutationObserver((changes) => {
      for (const { addedNodes, removedNodes } of changes) {
        for (const row of removedNodes) if (row instanceof Element) observer.unobserve(row);
        for (const row of addedNodes) if (row instanceof Element) observer.observe(row);
      }
    });
    for (const row of body.children) observer.observe(row);
    rows.observe(body, { childList: true });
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
      rows.disconnect();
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
