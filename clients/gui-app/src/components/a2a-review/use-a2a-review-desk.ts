import {
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  type Dispatch,
} from "react";
import type {
  A2aReviewDecideRequest,
  A2aReviewDecideResponse,
  A2aReviewDecideResult,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { anyAbortSignal } from "@traycer-clients/shared/auth/request-abort";
import type { A2aReviewDecideVariables } from "@/hooks/a2a-review/use-a2a-review-decide-mutation";
import { a2aReviewCommentForRequest } from "@/lib/a2a-review/a2a-review-comment";
import { a2aReviewDraftKey } from "@/lib/a2a-review/a2a-review-desk";
import {
  a2aReviewEarmarkStep,
  deriveA2aReviewDesk,
  initialA2aReviewDesk,
  reduceA2aReviewDesk,
  type A2aReviewDeskAction,
  type A2aReviewDeskState,
  type A2aReviewDeskView,
  type A2aReviewPageAnswer,
} from "@/lib/a2a-review/a2a-review-desk-state";
import type { A2aReviewQueueView } from "@/lib/a2a-review/a2a-review-queue-view";
import { runA2aReviewDecideBatches } from "@/lib/a2a-review/a2a-review-selection";
import {
  a2aReviewOpeningIsCurrent,
  assertA2aReviewOpeningCurrent,
  refuseA2aReviewOpening,
} from "@/stores/a2a-review/a2a-review-queue-store";

type Decision = A2aReviewDecideRequest["decision"];

/**
 * How long the decision buttons wait after a decision lands, so a second
 * press meant for the message just decided never decides the next one.
 */
const DECISION_COOLDOWN_MS = 500;

/** What a decision needs from the open queue. */
export interface A2aReviewDeskDecider {
  readonly environmentId: string;
  /** Aborts the moment this opening ends; nothing is sent after. */
  readonly lifetime: AbortSignal;
  readonly decide: (
    variables: A2aReviewDecideVariables,
  ) => Promise<A2aReviewDecideResponse>;
  /** Receives each call's confirmed results as it lands. */
  readonly onConfirmed: (results: readonly A2aReviewDecideResult[]) => void;
}

export interface A2aReviewDeskController extends A2aReviewDeskView {
  readonly state: A2aReviewDeskState;
  readonly dispatch: Dispatch<A2aReviewDeskAction>;
  /** The comment drafted for what a decision would decide now. */
  readonly comment: string;
  /**
   * Reconciles the desk with a list answer: prunes the selection on an
   * authoritative one, and shows the page "Load more" asked for once that
   * very page answers (`a2aReviewEarmarkStep`). Call while rendering, after
   * the view is derived.
   */
  readonly sync: (
    view: Extract<A2aReviewQueueView, { kind: "ready" }>,
    pages: ReadonlyArray<A2aReviewPageAnswer>,
    contiguous: boolean,
  ) => void;
  /**
   * Decides the reader's message, or the selection, as the control pressed
   * named it (`scope`, the draft key it was drawn for). Nothing is sent
   * unless that is still exactly what is on screen.
   */
  readonly decide: (decision: Decision, scope: string) => Promise<void>;
  /** Drops everything the desk holds: the queue stopped answering. */
  readonly reset: () => void;
}

/**
 * The review desk's state and its one decision at a time. Owned by the queue
 * dialog, which reads exactly the messages it puts on screen
 * (`onScreenIds`), so nothing is read ahead.
 */
export function useA2aReviewDesk(args: {
  /** Every loaded row, oldest first; `null` until the queue first answers. */
  readonly rows: readonly A2aReviewSummary[] | null;
  readonly authoritative: boolean;
  /** Rows the list confirms as current (`confirmedA2aReviewRowIds`). */
  readonly confirmed: ReadonlySet<string>;
  readonly narrow: boolean;
  /** The queue refused this person: any running decision stops. */
  readonly refused: boolean;
  readonly decider: A2aReviewDeskDecider;
}): A2aReviewDeskController {
  const [state, dispatch] = useReducer(
    reduceA2aReviewDesk,
    args.narrow,
    initialA2aReviewDesk,
  );
  const view = deriveA2aReviewDesk(state, args);
  followDesk(state, view, args, dispatch);
  const runRef = useRef<AbortController | null>(null);
  // The target on screen as last committed: a press is checked against it,
  // not against the render its control came from.
  const scopeRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    scopeRef.current = view.draftKey;
  });
  useEffect(
    () => () => {
      runRef.current?.abort();
    },
    [],
  );
  useEffect(() => {
    if (args.refused) runRef.current?.abort();
  }, [args.refused]);
  useEffect(() => {
    if (!state.cooldown) return;
    const timer = setTimeout(
      () => dispatch({ type: "cooled" }),
      DECISION_COOLDOWN_MS,
    );
    return () => clearTimeout(timer);
  }, [state.cooldown]);

  const comment =
    view.draftKey === null ? "" : (state.drafts.get(view.draftKey) ?? "");
  const decide = async (decision: Decision, scope: string): Promise<void> => {
    const selection = view.mode === "selection";
    const submitted = selection
      ? view.selection.map((row) => row.reviewId)
      : [view.currentId].filter((id): id is string => id !== null);
    // A second press before the first one's pending state renders, a press
    // right after one landed, and a read-only message all decide nothing.
    if (runRef.current !== null || state.cooldown || !state.armed) return;
    if (view.draftKey === null || submitted.length === 0) return;
    // Exactly the target the control was drawn for, whole: the ids sent are
    // the draft's own and the ones its label counted, or nothing is sent.
    if (scope !== view.draftKey || scope !== scopeRef.current) return;
    if (selection && view.selectionMissing > 0) return;
    if (a2aReviewDraftKey(submitted, selection) !== scope) return;
    const controller = new AbortController();
    runRef.current = controller;
    try {
      await runDecision(args.decider, controller, dispatch, {
        decision,
        submitted,
        selection,
        sentKey: scope,
        comment,
        rows: args.rows ?? [],
      });
    } finally {
      runRef.current = null;
    }
  };
  return {
    ...view,
    state,
    dispatch,
    comment,
    sync: (ready, pages, contiguous) =>
      syncDesk(state, ready, { pages, contiguous }, dispatch),
    decide,
    reset: () => dispatch({ type: "reset", listing: args.narrow }),
  };
}

/**
 * Render-time upkeep: the first answer is what the list shows, the reader
 * follows its message to the next when it leaves, and what is on screen
 * counts as opened.
 */
function followDesk(
  state: A2aReviewDeskState,
  view: A2aReviewDeskView,
  args: {
    readonly rows: readonly A2aReviewSummary[] | null;
    readonly authoritative: boolean;
  },
  dispatch: Dispatch<A2aReviewDeskAction>,
): void {
  if (state.seen === null && args.rows !== null) {
    dispatch({ type: "see", ids: args.rows.map((row) => row.reviewId) });
  }
  // While the reader's message is listed, its rank and the order around it
  // are kept, so the first message after it is the one that takes its place.
  // Only a whole list records them: one mid-replacement may be missing the
  // very messages that come next.
  const shownIds = view.shown.map((row) => row.reviewId);
  const index = view.currentId === null ? -1 : shownIds.indexOf(view.currentId);
  const recorded = index !== -1 && args.authoritative;
  const moved =
    recorded &&
    (index !== state.currentIndex || !sameOrder(state.order, shownIds));
  if (view.currentId !== state.currentId || moved) {
    dispatch({
      type: "follow",
      reviewId: view.currentId,
      index: recorded ? index : state.currentIndex,
      order: recorded ? shownIds : state.order,
    });
  }
  const reading = view.mode !== "selection" ? view.onScreenIds : [];
  for (const reviewId of reading) {
    if (!state.opened.has(reviewId)) dispatch({ type: "opened", reviewId });
  }
}

function sameOrder(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length && left.every((id, at) => id === right[at])
  );
}

function syncDesk(
  state: A2aReviewDeskState,
  ready: Extract<A2aReviewQueueView, { kind: "ready" }>,
  list: {
    readonly pages: ReadonlyArray<A2aReviewPageAnswer>;
    readonly contiguous: boolean;
  },
  dispatch: Dispatch<A2aReviewDeskAction>,
): void {
  if (ready.authoritative && ready.revision !== state.prunedRevision) {
    dispatch({ type: "prune", rows: ready.rows, revision: ready.revision });
  }
  const step = a2aReviewEarmarkStep(state.earmark, list.pages, list.contiguous);
  if (step === null) return;
  switch (step.type) {
    case "bind":
      dispatch({ type: "earmarkBound", generation: step.generation });
      return;
    case "accept":
      dispatch({ type: "accepted", ids: step.ids });
      return;
    case "clear":
      dispatch({ type: "earmarkCleared" });
      return;
  }
}

interface DeskDecision {
  readonly decision: Decision;
  readonly submitted: readonly string[];
  readonly selection: boolean;
  readonly sentKey: string;
  readonly comment: string;
  readonly rows: readonly A2aReviewSummary[];
}

/**
 * Sends one decision in calls of at most 100, each checked against the
 * opening before it goes out and when it answers; the transport checks again
 * at the moment a queued call would go out.
 */
async function runDecision(
  decider: A2aReviewDeskDecider,
  controller: AbortController,
  dispatch: Dispatch<A2aReviewDeskAction>,
  sent: DeskDecision,
): Promise<void> {
  const signal = guardHostDispatch(
    anyAbortSignal([decider.lifetime, controller.signal]),
    () => a2aReviewOpeningIsCurrent(decider.lifetime),
  );
  const rowsById = new Map(sent.rows.map((row) => [row.reviewId, row]));
  const requestComment = a2aReviewCommentForRequest(sent.comment);
  const send = async (
    reviewIds: readonly string[],
  ): Promise<A2aReviewDecideResponse> => {
    assertA2aReviewOpeningCurrent(decider.lifetime);
    const response = await decider.decide({
      request: {
        environmentId: decider.environmentId,
        reviewIds: [...reviewIds],
        decision: sent.decision,
        comment: requestComment,
      },
      signal,
      opening: decider.lifetime,
    });
    // A refusal stops the opening as it arrives: no further call goes out.
    if (response.status === "refused") {
      refuseA2aReviewOpening(decider.lifetime, response.reason);
      return response;
    }
    assertA2aReviewOpeningCurrent(decider.lifetime);
    return response;
  };
  const run = await runA2aReviewDecideBatches(
    sent.submitted,
    send,
    decider.onConfirmed,
    signal,
  );
  // A refusal or the opening's end drew the queue's own state already.
  if (run.refusal !== null || signal.aborted) return;
  dispatch({
    type: "decided",
    decision: {
      run,
      submitted: sent.submitted,
      rowsById,
      selection: sent.selection,
      sentKey: sent.sentKey,
    },
  });
}
