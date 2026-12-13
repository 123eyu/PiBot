import { useLayoutEffect, useRef, useState } from "react";
import type { ViewerProps } from "./engine.ts";
import styles from "./preview.module.css";
export default function ImageViewer({ file, result, update, fail, ready }: ViewerProps) {
  const host = useRef<HTMLDivElement>(null);
  const [naturalWidth, setNaturalWidth] = useState<number>();
  const extension =
    "officeRender" in file.source ? "png" : file.name.toLowerCase().split(".").pop();
  const mime =
    result.kind === "svg"
      ? "image/svg+xml"
      : extension === "jpg" || extension === "jpeg"
        ? "image/jpeg"
        : `image/${extension}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: restore after the image has a layout
  useLayoutEffect(() => {
    host.current?.scrollTo(file.reading.x, file.reading.y);
  }, []);
  return (
    <div
      ref={host}
      className={styles.canvasHost}
      onScroll={(event) =>
        update(file.key, { x: event.currentTarget.scrollLeft, y: event.currentTarget.scrollTop })
      }
    >
      <img
        className={styles.image}
        style={{
          width:
            file.reading.fitWidth === false && naturalWidth
              ? Math.round(file.reading.zoom * naturalWidth)
              : `${Math.round(file.reading.zoom * 100)}%`,
        }}
        src={`data:${mime};base64,${result.data}`}
        alt={file.name}
        onLoad={(event) => {
          if (event.currentTarget.naturalWidth * event.currentTarget.naturalHeight > 40_000_000)
            fail();
          else {
            setNaturalWidth(event.currentTarget.naturalWidth);
            ready?.();
          }
          host.current?.scrollTo(file.reading.x, file.reading.y);
        }}
        onError={fail}
      />
    </div>
  );
}
