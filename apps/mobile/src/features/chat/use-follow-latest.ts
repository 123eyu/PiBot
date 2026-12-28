import { type RefObject, useEffect, useRef, useState } from "react";
import type { FlatList, NativeScrollEvent, NativeSyntheticEvent } from "react-native";

const threshold = 80;
const historyAnchor = { minIndexForVisible: 0, autoscrollToTopThreshold: threshold };

/** On an inverted list, preserving the old first row can hide an entire new turn when
 * the outbox is replaced by history. Only anchor while the reader is away from the end. */
export function useFollowLatest<T>(list: RefObject<FlatList<T> | null>, focused: boolean) {
  const [anchored, setAnchored] = useState(focused);
  const pinned = useRef(!focused);
  const gesture = useRef(false);
  const frame = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    },
    [],
  );
  const pin = (follow: boolean) => {
    pinned.current = follow;
    setAnchored(!follow);
  };
  const settle = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (gesture.current) pin(event.nativeEvent.contentOffset.y <= threshold);
  };
  return {
    pause() {
      gesture.current = false;
      pin(false);
    },
    latest(animated: boolean) {
      // Programmatic scrolls can also emit momentum events, including after a send.
      gesture.current = false;
      pin(true);
      list.current?.scrollToOffset({ offset: 0, animated });
    },
    resize() {
      if (!pinned.current || frame.current !== undefined) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined;
        if (pinned.current) list.current?.scrollToOffset({ offset: 0, animated: false });
      });
    },
    handlers: {
      onScrollBeginDrag() {
        gesture.current = true;
        pin(false);
      },
      onScrollEndDrag: settle,
      onMomentumScrollBegin() {
        if (gesture.current) pin(false);
      },
      onMomentumScrollEnd(event: NativeSyntheticEvent<NativeScrollEvent>) {
        settle(event);
        gesture.current = false;
      },
      maintainVisibleContentPosition: anchored ? historyAnchor : undefined,
    },
  };
}
