import { type RefObject, useEffect, useRef } from "react";
import type { FlatList, NativeScrollEvent, NativeSyntheticEvent } from "react-native";

const threshold = 80;

/** A replay can replace the outbox footer and insert several rows in one frame. Android's
 * inverted list sometimes anchors the old row even at offset zero. Only a user gesture or
 * an explicit jump should change whether we follow, never a layout-generated scroll. */
export function useFollowLatest<T>(list: RefObject<FlatList<T> | null>, focused: boolean) {
  const pinned = useRef(!focused);
  const frame = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    },
    [],
  );
  const pause = () => {
    pinned.current = false;
  };
  const settle = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    pinned.current = event.nativeEvent.contentOffset.y <= threshold;
  };
  return {
    pause,
    latest(animated: boolean) {
      pinned.current = true;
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
      onScrollBeginDrag: pause,
      onScrollEndDrag: settle,
      onMomentumScrollBegin: pause,
      onMomentumScrollEnd: settle,
      maintainVisibleContentPosition: {
        minIndexForVisible: 0,
        autoscrollToTopThreshold: threshold,
      },
    },
  };
}
