import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";
import {
  useRouter,
  useRouterState,
  type HistoryState,
} from "@tanstack/react-router";
import { isRecord } from "@/lib/editor/prosemirror-json";
import { getHistoryController } from "@/lib/persistent-history";

/** Marks the history entry an open review added; not part of the router's own state. */
const REVIEW_ENTRY_KEY = "__traycerSkillReviewEntry";

function isReviewEntry(state: unknown): boolean {
  return isRecord(state) && state[REVIEW_ENTRY_KEY] === true;
}

function withReviewEntry(
  previous: HistoryState,
): HistoryState & Readonly<Record<string, unknown>> {
  return { ...previous, [REVIEW_ENTRY_KEY]: true };
}

/**
 * An open review as an entry of the browser's history, on a phone whose Back
 * steps through that. Back closes the review and leaves the page as it was.
 * Closing it any other way takes the entry back off, so the next Back leaves
 * the page as before. Mounted only while a review is open. A shell with a Back
 * request of its own closes the review through Escape (`useSystemBack`). The
 * desktop and the phone app keep the history themselves and hold one entry for
 * one address, so there is none here to add, or to step back off.
 */
export function ReviewHistoryEntry(props: {
  readonly onBack: () => void;
}): ReactNode {
  const router = useRouter();
  return getHistoryController(router.history) === null ? (
    <BrowserHistoryEntry onBack={props.onBack} />
  ) : null;
}

function BrowserHistoryEntry(props: { readonly onBack: () => void }): null {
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
