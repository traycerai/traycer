import { useLayoutEffect, useRef, useState } from "react";
import { truncateMiddle } from "@/lib/middle-truncation";
import { cn } from "@/lib/utils";

/**
 * One line that gives up its middle first ("feature/carrier-w…-deliveries"),
 * for names whose end tells them apart. The whole text stays in the layout and
 * in the accessibility tree; a shortened copy is drawn over it only while it
 * overflows.
 */
export function MiddleTruncatedText(props: {
  readonly text: string;
  readonly className: string | undefined;
  readonly "data-testid": string | undefined;
}) {
  const { text } = props;
  const boxRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const ellipsisRef = useRef<HTMLSpanElement>(null);
  const [shortened, setShortened] = useState<string | null>(null);

  useLayoutEffect(() => {
    const box = boxRef.current;
    const whole = textRef.current;
    const ellipsis = ellipsisRef.current;
    const content = whole?.firstChild ?? null;
    if (box === null || whole === null || ellipsis === null) return;
    if (content === null) return;
    const fit = (): void => {
      const { width } = box.getBoundingClientRect();
      // Half a pixel is layout rounding, not overflow.
      if (whole.getBoundingClientRect().width <= width + 0.5) {
        setShortened(null);
        return;
      }
      const range = document.createRange();
      setShortened(
        truncateMiddle({
          text,
          width,
          ellipsisWidth: ellipsis.getBoundingClientRect().width,
          measure: (start, end) => {
            range.setStart(content, start);
            range.setEnd(content, end);
            return range.getBoundingClientRect().width;
          },
        }),
      );
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    // A font that arrives late changes the text's width, not the box's.
    observer.observe(whole);
    return () => observer.disconnect();
  }, [text]);

  return (
    <span
      ref={boxRef}
      className={cn(
        "relative block min-w-0 overflow-hidden whitespace-pre",
        props.className,
      )}
      data-testid={props["data-testid"]}
    >
      <span
        ref={textRef}
        className={cn("block w-max", shortened !== null && "opacity-0")}
      >
        {text}
      </span>
      {/* Only measured, and generated so it is never part of the text. */}
      <span
        ref={ellipsisRef}
        aria-hidden
        className="invisible absolute before:content-['…']"
      />
      {shortened === null ? null : (
        <span aria-hidden className="absolute inset-y-0 start-0">
          {shortened}
        </span>
      )}
    </span>
  );
}
