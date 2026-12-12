import { useEffect, useEffectEvent, useRef } from "react";
import {
  useRouter,
  useRouterState,
  type HistoryState,
} from "@tanstack/react-router";

/** Marks the history entry an open review added; not part of the router's own state. */
const REVIEW_ENTRY_KEY = "__traycerSkillReviewEntry";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isReviewEntry(state: unknown): boolean {
  return isRecord(state) && state[REVIEW_ENTRY_KEY] === true;
}

function withReviewEntry(
  previous: HistoryState,
): HistoryState & Readonly<Record<string, unknown>> {
  return { ...previous, [REVIEW_ENTRY_KEY]: true };
}

/**
 * An open review as a history entry on the Skills page it was opened from,
 * for a phone whose Back steps through history: the browser's on the web
 * entry, the edge swipe on iOS. Back closes the review and leaves the page as
 * it was. Closing it any other way takes the entry back off, so the next Back
 * leaves the page as before. Mounted only while a review is open there: a
 * shell with a Back request of its own closes the review through Escape
 * (`useSystemBack`), and a desktop's history is the app's.
 */
export function ReviewHistoryEntry(props: {
  readonly onBack: () => void;
}): null {
  const router = useRouter();
  const onTop = useRouterState({
    select: (state) => isReviewEntry(state.location.state),
  });
  const mounted = useRef(false);
  const added = useRef(false);
  useEffect(() => {
    mounted.current = true;
    // Once per open review: StrictMode runs this setup twice.
    if (!added.current) {
      added.current = true;
      void router.navigate({
        to: ".",
        search: (previous) => previous,
        state: withReviewEntry,
      });
    }
    return () => {
      mounted.current = false;
      // StrictMode's cleanup between its two setups is not a close; a close
      // finds the review's entry still on top and steps back off it.
      queueMicrotask(() => {
        if (!mounted.current && isReviewEntry(router.state.location.state))
          router.history.back();
      });
    };
  }, [router]);
  const back = useEffectEvent(props.onBack);
  const wasOnTop = useRef(false);
  useEffect(() => {
    if (onTop) wasOnTop.current = true;
    else if (wasOnTop.current) back();
  }, [onTop]);
  return null;
}
