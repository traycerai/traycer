import { useCallback, useState, type PointerEvent } from "react";

import { cn } from "@/lib/utils";

export interface RestoreDetail {
  /** What became of the file, and its path. */
  readonly outcome: string;
  /** Why, or an empty string when the host gave no reason. */
  readonly reason: string;
}

interface RestoreDetailsDescriptionProps {
  readonly details: readonly RestoreDetail[];
  readonly onlyCopies: boolean;
}

/**
 * The files an undo left alone, each with its reason on a line of its own. A
 * list too long for the window scrolls, so the message's title and close button
 * stay in view.
 */
export function RestoreDetailsDescription(
  props: RestoreDetailsDescriptionProps,
) {
  const [scrolls, setScrolls] = useState(false);
  const listRef = useCallback((list: HTMLUListElement) => {
    const measure = (): void => {
      setScrolls(list.scrollHeight > list.clientHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, []);

  const count = props.details.length;
  return (
    <>
      {props.onlyCopies ? (
        <>
          <span className="mt-1 block text-foreground">
            {count === 1
              ? "1 file left unchanged."
              : String(count) + " files left unchanged."}
          </span>
          <span className="block text-muted-foreground">
            {count === 1
              ? "It may be the only good copy left."
              : "Each may be the only good copy left."}
          </span>
        </>
      ) : null}
      <ul
        ref={listRef}
        aria-label="Files that were not restored"
        // Not every browser lets the Tab key reach a list that only scrolls.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={scrolls ? 0 : undefined}
        onPointerDown={scrolls ? keepFromSwipe : undefined}
        className={cn(
          "max-h-[calc(var(--spacing-safe-dvh)*0.65)] overflow-y-auto",
          props.onlyCopies && "mt-2.5 border-t pt-2.5",
          // A swipe on a short list closes the message, as on any other.
          scrolls
            ? "touch-pan-y overscroll-contain rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            : "touch-none",
        )}
      >
        {props.details.map(({ outcome, reason }) => (
          <li key={outcome} className="mt-2 wrap-anywhere first:mt-0">
            <span className="block text-foreground">{outcome}</span>
            {reason.length === 0 ? null : (
              <span className="block text-muted-foreground">{reason}</span>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Sonner takes every press on a message for a swipe, and this one scrolls. */
function keepFromSwipe(event: PointerEvent<HTMLUListElement>): void {
  event.stopPropagation();
}
