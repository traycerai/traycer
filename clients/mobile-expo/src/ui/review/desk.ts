import type {
  A2aReviewDecideRequest,
  A2aReviewDecideResponse,
  A2aReviewListResponse,
  A2aReviewReadResponse,
  A2aReviewRefusal,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import { toHostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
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
} from "@/lib/a2a-review/a2a-review-desk-state";
import {
  a2aReviewSessionSummary,
  addA2aReviewSessionCounts,
  EMPTY_A2A_REVIEW_SESSION_COUNTS,
} from "@/lib/a2a-review/a2a-review-outcomes";
import {
  assignA2aReviewPages,
  confirmedA2aReviewRowIds,
  contiguousA2aReviewCursors,
  deriveA2aReviewQueueView,
  FIRST_A2A_REVIEW_PAGES,
  loadedA2aReviewRows,
  sameA2aReviewCursors,
  type A2aReviewListPageState,
  type A2aReviewQueueView,
} from "@/lib/a2a-review/a2a-review-queue-view";
import {
  A2A_REVIEW_QUEUE_PAGE_LIMIT,
  a2aReviewBodyState,
  type A2aReviewBodyState,
} from "@/lib/a2a-review/a2a-review-rows";
import {
  reconcileA2aReviewSelection,
  runA2aReviewDecideBatches,
} from "@/lib/a2a-review/a2a-review-selection";
import type { ReviewQueue } from "./queue";

export type Decision = A2aReviewDecideRequest["decision"];

/** The reference's cadence, so what another admin decided leaves by itself. */
const POLL_MS = 15_000;
/** A second press meant for the message just decided must not decide the next. */
const COOLDOWN_MS = 500;
/** Messages kept after they leave the screen. */
const BODIES_KEPT = 40;

/** What the desk's screens draw. */
export interface DeskSnapshot {
  readonly view: A2aReviewQueueView;
  readonly desk: A2aReviewDeskView;
  readonly state: A2aReviewDeskState;
  /** Every loaded row, the same array until a page answers again. */
  readonly rows: readonly A2aReviewSummary[];
  readonly comment: string;
  readonly bodies: ReadonlyMap<string, A2aReviewBodyState>;
  /** The decision being sent. */
  readonly pending: Decision | null;
  readonly refreshing: boolean;
  /** What waits, less what this session settled before the list caught up. */
  readonly waiting: number;
  /** What the person completed before the queue refused them. */
  readonly summary: string | null;
}

interface Page extends A2aReviewListPageState {
  /** Counts this page's reads: an answer to an earlier one is dropped. */
  readonly turn: number;
}

interface Body {
  readonly data: A2aReviewReadResponse | undefined;
  readonly failed: boolean;
}

/** A page about to be read, so that a queue still opening reads as loading. */
const UNREAD: Page = {
  data: undefined,
  error: null,
  fetchStatus: "fetching",
  dataUpdatedAt: 0,
  turn: 0,
};

/**
 * One opening of a team's review queue: its pages, the messages on screen and
 * the decisions made here. Every rule is the reference's own function; this
 * calls them in the order its hooks do.
 */
export class ReviewDesk {
  private readonly listeners = new Set<() => void>();
  private life = new AbortController();
  private poll: ReturnType<typeof setInterval> | null = null;
  private cooling: ReturnType<typeof setTimeout> | null = null;

  private state = initialA2aReviewDesk(true);
  private assigned = FIRST_A2A_REVIEW_PAGES;
  private pageCount = 1;
  private readonly pages = new Map<number, Page>();
  private readonly bodies = new Map<string, Body>();
  private rows: readonly A2aReviewSummary[] = [];
  private rowsFrom: readonly (A2aReviewListResponse | undefined)[] = [];
  private refusal: A2aReviewRefusal["reason"] | null = null;
  private counts = EMPTY_A2A_REVIEW_SESSION_COUNTS;
  private pending: Decision | null = null;
  private snapshot: DeskSnapshot;

  constructor(
    private queue: ReviewQueue,
    private readonly environmentId: string,
    private readonly onDecisionFailed: () => void,
  ) {
    this.life.abort();
    this.snapshot = this.settle();
  }

  readonly getSnapshot = () => this.snapshot;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** Follows a reconnect. The person never changes under an open desk. */
  use(queue: ReviewQueue) {
    if (queue === this.queue) return;
    this.queue = queue;
    this.refresh();
  }

  open() {
    this.life = new AbortController();
    this.wake(true);
  }

  /** Nothing more is sent, and an answer still on its way is dropped. */
  close() {
    this.life.abort();
    this.wake(false);
    if (this.cooling !== null) clearTimeout(this.cooling);
    this.cooling = null;
  }

  /** Reads now and on the cadence, or stops until the app is back in front. */
  wake(awake: boolean) {
    if (this.poll !== null) clearInterval(this.poll);
    this.poll = null;
    if (!awake || this.life.signal.aborted) return;
    this.poll = setInterval(() => this.readPages(false), POLL_MS);
    this.readPages(false);
  }

  readonly refresh = () => this.readPages(true);

  readonly dispatch = (action: A2aReviewDeskAction) => {
    this.reduce(action);
    this.publish();
  };

  readonly loadMore = () => {
    const { view } = this.snapshot;
    if (view.kind !== "ready" || !view.hasMore) return;
    const { length } = this.assigned.pages;
    this.pageCount = length + 1;
    this.dispatch({ type: "earmark", index: length });
  };

  readonly retryBody = (reviewId: string) => {
    this.bodies.delete(reviewId);
    this.publish();
  };

  /**
   * Decides the reader's message, or the selection. `scope` is the draft key
   * the pressed control was drawn for: nothing is sent unless that is still
   * exactly what is on screen.
   */
  async decide(decision: Decision, scope: string): Promise<void> {
    const { desk, state, comment } = this.snapshot;
    const { signal } = this.life;
    if (this.pending !== null || state.cooldown || !state.armed) return;
    const selection = desk.mode === "selection";
    const submitted = selection
      ? desk.selection.map((row) => row.reviewId)
      : [desk.currentId].filter((id) => id !== null);
    if (submitted.length === 0 || desk.selectionMissing > 0) return;
    if (scope !== desk.draftKey) return;
    if (a2aReviewDraftKey(submitted, selection) !== scope) return;

    this.pending = decision;
    this.dropReads();
    this.publish();
    const rowsById = new Map(this.rows.map((row) => [row.reviewId, row]));
    const run = await runA2aReviewDecideBatches(
      submitted,
      (reviewIds) =>
        this.send(
          {
            environmentId: this.environmentId,
            reviewIds: [...reviewIds],
            decision,
            comment: a2aReviewCommentForRequest(comment),
          },
          signal,
        ),
      (results) => {
        this.counts = addA2aReviewSessionCounts(this.counts, results);
      },
      signal,
    );
    this.pending = null;
    if (run.refusal !== null || signal.aborted) return this.publish();
    this.reduce({
      type: "decided",
      decision: { run, submitted, rowsById, selection, sentKey: scope },
    });
    this.cooling = setTimeout(
      () => this.dispatch({ type: "cooled" }),
      COOLDOWN_MS,
    );
    // Even a call that failed may have decided some messages.
    this.refresh();
  }

  /**
   * A list read before the decision is recorded would show its messages as
   * taken by somebody else.
   */
  private dropReads() {
    for (const [generation, page] of this.pages)
      if (page.fetchStatus === "fetching")
        this.pages.set(generation, { ...page, turn: page.turn + 1 });
  }

  private async send(
    request: A2aReviewDecideRequest,
    signal: AbortSignal,
  ): Promise<A2aReviewDecideResponse> {
    try {
      const response = await this.queue.decide(request, signal);
      signal.throwIfAborted();
      if (response.status === "refused") this.refuse(response.reason);
      return response;
    } catch (error) {
      if (!signal.aborted) this.onDecisionFailed();
      throw error;
    }
  }

  private refuse(reason: A2aReviewRefusal["reason"]) {
    if (this.refusal !== null) return;
    this.refusal = reason;
    this.life.abort();
    this.wake(false);
    this.pages.clear();
    this.bodies.clear();
    this.assigned = FIRST_A2A_REVIEW_PAGES;
    this.pageCount = 1;
    this.state = initialA2aReviewDesk(true);
  }

  private pageOf(generation: number): Page {
    return this.pages.get(generation) ?? UNREAD;
  }

  private readPages(restart: boolean) {
    for (const { cursor, generation } of this.assigned.pages)
      void this.readPage(cursor, generation, restart);
    this.publish();
  }

  private async readPage(
    afterReviewId: string | null,
    generation: number,
    restart: boolean,
  ) {
    const { signal } = this.life;
    const before = this.pageOf(generation);
    const reading = before !== UNREAD && before.fetchStatus === "fetching";
    if (signal.aborted || this.pending !== null || (reading && !restart))
      return;
    const turn = before.turn + 1;
    this.pages.set(generation, {
      ...before,
      turn,
      fetchStatus: "fetching",
      error: before.data === undefined ? null : before.error,
    });
    const current = () =>
      !signal.aborted && this.pages.get(generation)?.turn === turn;
    try {
      const data = await this.queue.list(
        {
          environmentId: this.environmentId,
          afterReviewId,
          limit: A2A_REVIEW_QUEUE_PAGE_LIMIT,
        },
        signal,
      );
      if (!current()) return;
      if (data.status === "refused") this.refuse(data.reason);
      else
        this.pages.set(generation, {
          data,
          error: null,
          fetchStatus: "idle",
          dataUpdatedAt: Date.now(),
          turn,
        });
    } catch (error) {
      if (!current()) return;
      this.pages.set(generation, {
        ...this.pageOf(generation),
        error: toHostRpcError(error, "a2aReview.list"),
        fetchStatus: "idle",
      });
    }
    this.publish();
  }

  /** Reads what is on screen and nothing ahead of it. */
  private readBodies(onScreen: readonly string[]) {
    const { signal } = this.life;
    if (signal.aborted) return;
    for (const reviewId of reconcileA2aReviewSelection(onScreen, this.rows)) {
      if (!this.bodies.has(reviewId)) void this.readBody(reviewId, signal);
    }
    for (const id of this.bodies.keys()) {
      if (this.bodies.size <= BODIES_KEPT) break;
      if (!onScreen.includes(id)) this.bodies.delete(id);
    }
  }

  private async readBody(reviewId: string, signal: AbortSignal) {
    const asked: Body = { data: undefined, failed: false };
    this.bodies.set(reviewId, asked);
    let answer: Body;
    try {
      const data = await this.queue.read(
        { environmentId: this.environmentId, reviewIds: [reviewId] },
        signal,
      );
      if (data.status === "refused" && !signal.aborted)
        this.refuse(data.reason);
      answer = { data, failed: false };
    } catch {
      answer = { data: undefined, failed: true };
    }
    if (signal.aborted) return this.publish();
    if (this.bodies.get(reviewId) !== asked) return;
    this.bodies.set(reviewId, answer);
    this.publish();
  }

  private reduce(action: A2aReviewDeskAction) {
    this.state = reduceA2aReviewDesk(this.state, action);
  }

  private publish() {
    this.snapshot = this.settle();
    for (const listener of this.listeners) listener();
  }

  /** Applies what the queue's answers mean for the desk until nothing moves. */
  private settle(): DeskSnapshot {
    for (;;) {
      const pages = this.assigned.pages.map(({ generation }) =>
        this.pageOf(generation),
      );
      const cursors = this.assigned.pages.map(({ cursor }) => cursor);
      const next = contiguousA2aReviewCursors(this.pageCount, pages, cursors);
      if (!sameA2aReviewCursors(next, cursors)) {
        this.assign(next);
        continue;
      }
      this.keepRows(pages);
      const [firstPage, ...laterPages] = pages;
      const view: A2aReviewQueueView =
        this.refusal === null
          ? deriveA2aReviewQueueView({
              firstPage,
              laterPages,
              reads: [],
              decide: undefined,
              clientBound: this.queue.connected() || this.rows.length > 0,
              viewerVerified: true,
              computerNeeded: false,
              pagesContiguous: true,
              methodsSupported: this.queue.supported(),
            })
          : { kind: "refused", reason: this.refusal };
      const authoritative = view.kind === "ready" && view.authoritative;
      const answered = firstPage.data !== undefined;
      const desk = deriveA2aReviewDesk(this.state, {
        rows: answered ? this.rows : null,
        authoritative,
        confirmed: confirmedA2aReviewRowIds(pages, cursors, next),
        narrow: true,
      });
      const before = this.state;
      if (answered) this.follow(desk, authoritative);
      if (view.kind === "ready") this.sync(view, pages);
      if (this.state !== before) continue;
      this.readBodies(desk.onScreenIds);
      return this.draw(view, desk, pages);
    }
  }

  private assign(cursors: readonly (string | null)[]) {
    this.assigned = assignA2aReviewPages(this.assigned, cursors);
    const kept = new Set(this.assigned.pages.map((page) => page.generation));
    for (const generation of this.pages.keys())
      if (!kept.has(generation)) this.pages.delete(generation);
    for (const { cursor, generation } of this.assigned.pages)
      if (!this.pages.has(generation))
        void this.readPage(cursor, generation, false);
  }

  private keepRows(pages: readonly Page[]) {
    const from = pages.map((page) => page.data);
    const same =
      from.length === this.rowsFrom.length &&
      from.every((data, index) => data === this.rowsFrom[index]);
    if (same) return;
    this.rowsFrom = from;
    this.rows = loadedA2aReviewRows(pages);
  }

  /** The reader follows its message, and to the next one when it leaves. */
  private follow(desk: A2aReviewDeskView, authoritative: boolean) {
    const { state } = this;
    if (state.seen === null)
      this.reduce({ type: "see", ids: this.rows.map((row) => row.reviewId) });
    const shown = desk.shown.map((row) => row.reviewId);
    const index = desk.currentId === null ? -1 : shown.indexOf(desk.currentId);
    // A list still being replaced may lack the very messages that come next.
    const recorded = index !== -1 && authoritative;
    const moved =
      recorded &&
      (index !== state.currentIndex ||
        shown.length !== state.order.length ||
        shown.some((id, at) => id !== state.order[at]));
    if (desk.currentId !== state.currentId || moved)
      this.reduce({
        type: "follow",
        reviewId: desk.currentId,
        index: recorded ? index : state.currentIndex,
        order: recorded ? shown : state.order,
      });
    if (desk.mode === "selection") return;
    for (const reviewId of desk.onScreenIds)
      if (!state.opened.has(reviewId))
        this.reduce({ type: "opened", reviewId });
  }

  private sync(
    view: Extract<A2aReviewQueueView, { kind: "ready" }>,
    pages: readonly Page[],
  ) {
    if (view.authoritative && view.revision !== this.state.prunedRevision)
      this.reduce({ type: "prune", rows: view.rows, revision: view.revision });
    const step = a2aReviewEarmarkStep(
      this.state.earmark,
      this.assigned.pages.map(({ generation }, index) => {
        const { data, error } = pages[index];
        return {
          generation,
          rowIds:
            data?.status === "ok"
              ? data.reviews.map((row) => row.reviewId)
              : null,
          failed: data === undefined && error !== null,
        };
      }),
      true,
    );
    switch (step?.type) {
      case "bind":
        this.reduce({ type: "earmarkBound", generation: step.generation });
        return;
      case "accept":
        this.reduce({ type: "accepted", ids: step.ids });
        return;
      case "clear":
        this.reduce({ type: "earmarkCleared" });
        return;
      case undefined:
        return;
    }
  }

  private draw(
    view: A2aReviewQueueView,
    desk: A2aReviewDeskView,
    pages: readonly Page[],
  ): DeskSnapshot {
    const { state } = this;
    return {
      view,
      desk,
      state,
      rows: this.rows,
      comment:
        desk.draftKey === null ? "" : (state.drafts.get(desk.draftKey) ?? ""),
      bodies: new Map(
        desk.onScreenIds.map((id) => {
          const body = this.bodies.get(id);
          return [
            id,
            a2aReviewBodyState(id, body?.data, body?.failed ?? false),
          ];
        }),
      ),
      pending: this.pending,
      refreshing: pages.some((page) => page.fetchStatus === "fetching"),
      waiting:
        view.kind === "ready"
          ? Math.max(0, view.pendingCount - desk.settledListed)
          : 0,
      summary:
        view.kind === "refused"
          ? a2aReviewSessionSummary(this.counts, view.reason)
          : null,
    };
  }
}
