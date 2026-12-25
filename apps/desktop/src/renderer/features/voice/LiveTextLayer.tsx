import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { DictatedSpan } from "./dictation-text.ts";
import styles from "./voice.module.css";

/** Everything that decides where a glyph lands. */
const METRICS = [
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "font-kerning",
  "font-feature-settings",
  "letter-spacing",
  "word-spacing",
  "line-height",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "text-indent",
  "tab-size",
  "white-space",
  "overflow-wrap",
  "word-break",
  "direction",
] as const;

/**
 * A text box cannot colour part of its text. While some dictated words may still change, its own
 * glyphs are made transparent and drawn here in the same places, those words lighter. The text
 * box keeps the caret, the selection and the text itself, so typing is unaffected.
 */
export function LiveTextLayer({
  input,
  text,
  spans,
}: {
  input: HTMLTextAreaElement;
  text: string;
  spans: readonly DictatedSpan[];
}) {
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const color = getComputedStyle(input).color;
    const old = [input.style.color, input.style.caretColor] as const;
    if (layer.current) layer.current.style.color = color;
    input.style.caretColor = color;
    input.style.color = "transparent";
    return () => {
      [input.style.color, input.style.caretColor] = old;
    };
  }, [input]);
  // After every render: the box grows with its text and scrolls once it is full.
  useLayoutEffect(() => {
    const element = layer.current;
    if (!element) return;
    const place = () => {
      const from = getComputedStyle(input);
      for (const name of METRICS) element.style.setProperty(name, from.getPropertyValue(name));
      element.style.left = `${input.offsetLeft + input.clientLeft}px`;
      element.style.top = `${input.offsetTop + input.clientTop}px`;
      element.style.width = `${input.clientWidth}px`;
      element.style.height = `${input.clientHeight}px`;
      element.scrollTop = input.scrollTop;
    };
    place();
    const scroll = () => {
      element.scrollTop = input.scrollTop;
    };
    const observer = new ResizeObserver(place);
    observer.observe(input);
    input.addEventListener("scroll", scroll);
    return () => {
      observer.disconnect();
      input.removeEventListener("scroll", scroll);
    };
  });
  const parts: { text: string; live: boolean; at: number }[] = [];
  let at = 0;
  for (const span of spans.filter((item) => !item.settled).sort((a, b) => a.start - b.start)) {
    parts.push({ text: text.slice(at, span.start), live: false, at });
    parts.push({ text: text.slice(span.start, span.end), live: true, at: span.start });
    at = span.end;
  }
  parts.push({ text: text.slice(at), live: false, at });
  if (!input.parentElement) return null;
  return createPortal(
    <div ref={layer} className={styles.liveText} aria-hidden="true">
      {parts.map((part) => (
        <span key={`${part.at}${part.live}`} data-live={part.live || undefined}>
          {part.text}
        </span>
      ))}
      {/* A last empty line has no height of its own. */}
      {"\u200b"}
    </div>,
    input.parentElement,
  );
}
