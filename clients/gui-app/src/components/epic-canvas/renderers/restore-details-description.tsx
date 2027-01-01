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

  return (
    <ul
      ref={listRef}
      aria-label="Files that were not restored"
      // Not every browser lets the Tab key reach a list that only scrolls.
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={scrolls ? 0 : undefined}
      onPointerDown={keepScrollBarPress}
      onPointerCancel={endSwipe}
      className={cn(
        "max-h-[calc(var(--spacing-safe-dvh)*0.65)] overflow-y-auto",
        // Sonner takes every touch for a swipe. A short list leaves it that.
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
  );
}

/** Sonner would take a pull on the scroll bar for a swipe as well. */
function keepScrollBarPress(event: PointerEvent<HTMLUListElement>): void {
  if (event.nativeEvent.offsetX >= event.currentTarget.clientWidth) {
    event.stopPropagation();
  }
}

/**
 * A finger that scrolls the list ends its touch with `pointercancel`, which
 * Sonner does not listen for: it would take the next touch for the rest of the
 * same swipe, and a tap could close the message. So the scroll ends as a tap
 * does: with no swipe left, and the message open until a touch elsewhere.
 */
function endSwipe(event: PointerEvent<HTMLUListElement>): void {
  const toast = event.currentTarget.closest<HTMLElement>("[data-sonner-toast]");
  if (toast === null) return;
  toast.style.setProperty("--swipe-amount-x", "0px");
  toast.style.setProperty("--swipe-amount-y", "0px");
  toast.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true }));
  toast.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
}
