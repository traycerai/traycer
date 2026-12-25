import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import type { A2aReviewDecideRequest } from "@traycer/protocol/host/a2a-review/schemas";
import { A2aReviewDeskList } from "@/components/a2a-review/a2a-review-desk-list";
import {
  A2A_REVIEW_READER_FOCUS,
  A2aReviewDeskReader,
} from "@/components/a2a-review/a2a-review-desk-reader";
import type { A2aReviewDeskController } from "@/components/a2a-review/use-a2a-review-desk";
import { a2aReviewRowOpenSelector } from "@/lib/a2a-review/a2a-review-desk-focus";
import type { A2aReviewNaming } from "@/lib/a2a-review/a2a-review-names";
import type { A2aReviewQueueView } from "@/lib/a2a-review/a2a-review-queue-view";
import type { A2aReviewBodyState } from "@/lib/a2a-review/a2a-review-rows";
import { cn } from "@/lib/utils";

/**
 * Moves focus where the desk last asked: to the reader's new content after a
 * decision, a narrow window's switch to the reader, or a press that left its
 * button inert; or back to the message's row in the list.
 */
function useDeskFocus(
  root: RefObject<HTMLDivElement | null>,
  desk: A2aReviewDeskController,
): void {
  const focus = desk.state.focus;
  const currentId = desk.currentId;
  // Each request moves focus once; the message changing later does not.
  const handled = useRef(0);
  useEffect(() => {
    const element = root.current;
    if (focus === null || element === null || focus.serial === handled.current)
      return;
    const target =
      focus.target === "reader" || currentId === null
        ? element.querySelector<HTMLElement>(A2A_REVIEW_READER_FOCUS)
        : element.querySelector<HTMLElement>(
            a2aReviewRowOpenSelector(currentId),
          );
    if (target === null) return;
    handled.current = focus.serial;
    target.focus();
  }, [focus, currentId, desk.holding, root]);
}

/**
 * The review desk: the waiting list beside the reader, or on a narrow window
 * one at a time. It shows what the queue dialog read for it and nothing more.
 */
export function A2aReviewQueueDesk(props: {
  readonly ready: Extract<A2aReviewQueueView, { kind: "ready" }>;
  readonly desk: A2aReviewDeskController;
  readonly naming: A2aReviewNaming;
  /** The person's own environments' labels, by id. */
  readonly environmentLabels: ReadonlyMap<string, string>;
  /** Each on-screen message's read, by review id. */
  readonly bodies: ReadonlyMap<string, A2aReviewBodyState>;
  readonly onRetryBody: (reviewId: string) => void;
  readonly narrow: boolean;
  readonly inline: boolean;
  /** The host serves `a2aReview.decide`. */
  readonly canDecide: boolean;
  /** The decision being sent, or `null`. */
  readonly pendingDecision: A2aReviewDecideRequest["decision"] | null;
  /** This viewer may edit the team's message review in Settings. */
  readonly settingsHint: boolean;
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  readonly onLoadMore: () => void;
}): ReactNode {
  const { desk, narrow } = props;
  const rootRef = useRef<HTMLDivElement>(null);
  useDeskFocus(rootRef, desk);
  // What waits, less what this session settled before the list caught up.
  const waitingCount = Math.max(
    0,
    props.ready.pendingCount - desk.settledListed,
  );
  const onOpen = (
    reviewId: string,
    index: number,
    focusReader: boolean,
  ): void =>
    desk.dispatch({
      type: "open",
      reviewId,
      index,
      focusReader: focusReader || narrow,
    });
  const listShown = !narrow || desk.state.listing;
  return (
    <div
      ref={rootRef}
      className={cn(
        "grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)]",
        !narrow && "grid-cols-[clamp(15.75rem,34%,21.25rem)_minmax(0,1fr)]",
      )}
      data-testid="a2a-review-queue-desk"
    >
      {listShown ? (
        <A2aReviewDeskList
          desk={desk}
          ready={props.ready}
          naming={props.naming}
          waitingCount={waitingCount}
          narrow={narrow}
          selectionDisabled={props.pendingDecision !== null}
          settingsHint={props.settingsHint}
          refreshing={props.refreshing}
          onRefresh={props.onRefresh}
          onLoadMore={props.onLoadMore}
          onOpen={(reviewId, index) => onOpen(reviewId, index, false)}
        />
      ) : null}
      {desk.readerShown ? (
        <A2aReviewDeskReader
          context={{
            desk,
            naming: props.naming,
            environmentLabels: props.environmentLabels,
            bodies: props.bodies,
            onRetryBody: props.onRetryBody,
            inline: props.inline,
            narrow,
            waitingCount,
            canDecide: props.canDecide,
            pendingDecision: props.pendingDecision,
            onOpen,
          }}
        />
      ) : null}
    </div>
  );
}
