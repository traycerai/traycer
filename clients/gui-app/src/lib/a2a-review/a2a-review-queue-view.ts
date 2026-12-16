import type { FetchStatus } from "@tanstack/react-query";
import type {
  A2aReviewDecideResponse,
  A2aReviewListResponse,
  A2aReviewReadResponse,
  A2aReviewRefusal,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import { isUnservedMethodCode } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  A2A_REVIEW_QUEUE_PAGE_LIMIT,
  mergeA2aReviewPages,
  nextA2aReviewPageCursor,
} from "@/lib/a2a-review/a2a-review-rows";

/** One loaded queue page, as its query stands. */
export interface A2aReviewListPageState {
  readonly data: A2aReviewListResponse | undefined;
  readonly error: HostRpcError | null;
  readonly fetchStatus: FetchStatus;
  /** When `data` was last answered; 0 before any answer. */
  readonly dataUpdatedAt: number;
}

/**
 * Where one loaded page starts, and the generation its query key carries.
 * Every new assignment of a cursor to a page takes a new generation, so its
 * query is new: it never joins an earlier request for the same cursor, never
 * reads an answer cached for one, and holds only answers fetched for this
 * assignment. A first read that fails shows nothing; a later refresh that
 * fails keeps the assignment's own last answer.
 */
export interface A2aReviewPageAssignment {
  readonly cursor: string | null;
  readonly generation: number;
}

/** The loaded pages, and the generation the next new assignment takes. */
export interface A2aReviewPageAssignments {
  readonly pages: readonly A2aReviewPageAssignment[];
  readonly nextGeneration: number;
}

export const FIRST_A2A_REVIEW_PAGES: A2aReviewPageAssignments = {
  pages: [{ cursor: null, generation: 0 }],
  nextGeneration: 1,
};

/**
 * The pages for `cursors`: a page that keeps its cursor keeps its assignment,
 * and every other page, a cursor that moved from another page included, is a
 * new assignment.
 */
export function assignA2aReviewPages(
  previous: A2aReviewPageAssignments,
  cursors: ReadonlyArray<string | null>,
): A2aReviewPageAssignments {
  let nextGeneration = previous.nextGeneration;
  const pages = cursors.map((cursor, index) => {
    const kept = index < previous.pages.length ? previous.pages[index] : null;
    if (kept !== null && kept.cursor === cursor) return kept;
    const generation = nextGeneration;
    nextGeneration += 1;
    return { cursor, generation };
  });
  return { pages, nextGeneration };
}

/** Every queue call's latest answer, as far as a refusal is concerned. */
export interface A2aReviewQueueAnswers {
  /** The first page, which carries the queue's `pendingCount`. */
  readonly firstPage: A2aReviewListPageState;
  /** The pages "Load more" added, in order. */
  readonly laterPages: ReadonlyArray<A2aReviewListPageState>;
  /** The latest answer to each expanded row's body read. */
  readonly reads: ReadonlyArray<A2aReviewReadResponse | undefined>;
  /** The latest decision's answer. */
  readonly decide: A2aReviewDecideResponse | undefined;
}

export interface A2aReviewQueueViewInput extends A2aReviewQueueAnswers {
  /** Whether a host client is bound for the queue's host. */
  readonly clientBound: boolean;
  /**
   * Whether the viewer this opening was admitted for is still the verified
   * viewer. The queue's reads wait for it, since they are cached per viewer.
   */
  readonly viewerVerified: boolean;
  /** Traycer cloud serves this window and the queue needs a computer. */
  readonly computerNeeded: boolean;
  /**
   * Whether every page after the first starts right after the page before
   * it as that page last answered (`contiguousA2aReviewCursors`).
   */
  readonly pagesContiguous: boolean;
  /**
   * Whether the host advertised every queue method: `false` once its
   * handshake proves one absent, `null` before any handshake.
   */
  readonly methodsSupported: boolean | null;
}

export type A2aReviewQueueView =
  | { readonly kind: "no-host" }
  | { readonly kind: "computer-needed" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "refused"; readonly reason: A2aReviewRefusal["reason"] }
  | { readonly kind: "error" }
  | { readonly kind: "loading" }
  | {
      readonly kind: "ready";
      /** Pending rows of every loaded page, oldest first. */
      readonly rows: readonly A2aReviewSummary[];
      /** Every pending message of the environment, loaded or not. */
      readonly pendingCount: number;
      /** More pending rows exist past the loaded pages. */
      readonly hasMore: boolean;
      /** A page past the first is still loading. */
      readonly loadingMore: boolean;
      /** The latest refresh of a loaded page failed; its last rows stand. */
      readonly refreshFailed: boolean;
      /**
       * Every loaded page holds a successful answer, none is being read again
       * and each starts where the one before it ends, so `rows` is the queue
       * as the cloud last stated it. Only then may a row's absence drop it
       * from the selection.
       */
      readonly authoritative: boolean;
      /** Changes whenever any page is answered again. */
      readonly revision: string;
    };

/**
 * Whether `pages` are the queue as the cloud last stated it: each holds a
 * successful answer, none is being read again, and each starts where the one
 * before it ends (`contiguous`). Only then may a row's absence mean it left.
 */
export function a2aReviewPagesAuthoritative(
  pages: ReadonlyArray<A2aReviewListPageState>,
  contiguous: boolean,
): boolean {
  return (
    contiguous &&
    pages.every(
      (page) =>
        page.data?.status === "ok" &&
        page.error === null &&
        page.fetchStatus !== "fetching",
    )
  );
}

/** The pending rows of every page that has answered, oldest first. */
export function loadedA2aReviewRows(
  pages: ReadonlyArray<A2aReviewListPageState>,
): readonly A2aReviewSummary[] {
  return mergeA2aReviewPages(
    pages.flatMap((page) =>
      page.data?.status === "ok" ? [page.data.reviews] : [],
    ),
  );
}

/**
 * The first refusal any queue call answered. The cloud rechecks admin rights
 * on every list, read and decide, so a refusal from any of them stands for
 * the whole queue: a demotion mid-session and one before opening look alike.
 */
export function firstA2aReviewRefusal(
  answers: A2aReviewQueueAnswers,
): A2aReviewRefusal["reason"] | null {
  const all = [
    answers.decide,
    answers.firstPage.data,
    ...answers.laterPages.map((page) => page.data),
    ...answers.reads,
  ];
  for (const answer of all) {
    if (answer?.status === "refused") return answer.reason;
  }
  return null;
}

/** What the queue draws while its first page has no answer. */
function unansweredQueueView(
  firstPage: A2aReviewListPageState,
): A2aReviewQueueView {
  const error = firstPage.error;
  if (error !== null) {
    if (error.code === "E_COMPUTER_NEEDED") return { kind: "computer-needed" };
    if (isUnservedMethodCode(error.code)) return { kind: "unsupported" };
    return { kind: "error" };
  }
  // A host query that is not fetching and has no answer is held back
  // because its host cannot run it now.
  return firstPage.fetchStatus === "fetching"
    ? { kind: "loading" }
    : { kind: "no-host" };
}

/** Which state the open queue draws, from everything its calls answered. */
export function deriveA2aReviewQueueView(
  input: A2aReviewQueueViewInput,
): A2aReviewQueueView {
  if (input.computerNeeded) return { kind: "computer-needed" };
  if (!input.clientBound) return { kind: "no-host" };
  if (!input.viewerVerified) return { kind: "loading" };
  if (input.methodsSupported === false) return { kind: "unsupported" };
  const refusal = firstA2aReviewRefusal(input);
  if (refusal !== null) return { kind: "refused", reason: refusal };

  const { firstPage, laterPages } = input;
  const firstData = firstPage.data;
  if (firstData === undefined) return unansweredQueueView(firstPage);
  // Narrows the first page; `firstA2aReviewRefusal` already answered a
  // refused one.
  if (firstData.status !== "ok")
    return { kind: "refused", reason: firstData.reason };

  const pages = [firstPage, ...laterPages];
  const rows = loadedA2aReviewRows(pages);
  const loadingMore = laterPages.some(
    (page) => page.data === undefined && page.error === null,
  );
  // A page shorter than the limit ends the queue; rows that arrive after it
  // land on it when it is read again.
  const lastData = pages.at(-1)?.data;
  const lastPageFull =
    lastData?.status === "ok" &&
    lastData.reviews.length >= A2A_REVIEW_QUEUE_PAGE_LIMIT;
  return {
    kind: "ready",
    rows,
    pendingCount: firstData.pendingCount,
    hasMore:
      !loadingMore && lastPageFull && rows.length < firstData.pendingCount,
    loadingMore,
    refreshFailed: pages.some((page) => page.error !== null),
    authoritative: a2aReviewPagesAuthoritative(pages, input.pagesContiguous),
    revision: pages.map((page) => page.dataUpdatedAt).join(":"),
  };
}

/**
 * Whether a host serves the whole queue, from its handshake's answer for each
 * queue method: `false` when any is absent, `true` when all are present,
 * `null` while any is unknown.
 */
export function a2aReviewMethodsSupported(
  answers: ReadonlyArray<boolean | null>,
): boolean | null {
  if (answers.includes(false)) return false;
  return answers.every((answer) => answer === true) ? true : null;
}

/**
 * The `afterReviewId` of each of `pageCount` pages, from the pages as they
 * last answered for their own assignments (`assigned` names each page's
 * cursor): the first page starts at the top, and every later one right after
 * the last row of the page before it. A refreshed page moves the next
 * page's cursor with it, so a row that newly sorts before an old boundary is
 * never left between two pages.
 *
 * A page is asked for only once the page before it has answered in full for
 * the cursor it now has: one still loading, refused or failed, one whose
 * cursor this very step replaces, or one with fewer rows than a page holds
 * (the end of the queue), ends the list.
 */
export function contiguousA2aReviewCursors(
  pageCount: number,
  pages: ReadonlyArray<A2aReviewListPageState>,
  assigned: ReadonlyArray<string | null>,
): readonly (string | null)[] {
  const cursors: (string | null)[] = [null];
  for (const [index, page] of pages.slice(0, pageCount - 1).entries()) {
    if (cursors[index] !== assigned[index]) break;
    const data = page.data;
    if (data?.status !== "ok") break;
    if (data.reviews.length < A2A_REVIEW_QUEUE_PAGE_LIMIT) break;
    cursors.push(nextA2aReviewPageCursor(data.reviews));
  }
  return cursors;
}

/**
 * The rows the list confirms as current: those of its leading pages that each
 * answered for an assignment starting right after the page before it
 * (`contiguous` is what `contiguousA2aReviewCursors` derives, `assigned` what
 * the pages were given). A row only on a page past that run, superseded or
 * still being replaced, is not confirmed.
 */
export function confirmedA2aReviewRowIds(
  pages: ReadonlyArray<A2aReviewListPageState>,
  assigned: ReadonlyArray<string | null>,
  contiguous: ReadonlyArray<string | null>,
): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const [index, page] of pages.entries()) {
    const data = page.data;
    if (index >= contiguous.length || contiguous[index] !== assigned[index])
      break;
    if (data?.status !== "ok") break;
    for (const row of data.reviews) ids.add(row.reviewId);
  }
  return ids;
}

/** Whether two cursor lists name the same pages. */
export function sameA2aReviewCursors(
  left: ReadonlyArray<string | null>,
  right: ReadonlyArray<string | null>,
): boolean {
  return (
    left.length === right.length &&
    left.every((cursor, index) => cursor === right[index])
  );
}
