import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  A2aReviewDecideRequest,
  A2aReviewDecideResponse,
  A2aReviewListRequest,
  A2aReviewListResponse,
  A2aReviewReadRequest,
  A2aReviewReadResponse,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import { reviewSummary } from "@/lib/a2a-review/__tests__/a2a-review-fixtures";
import { a2aReviewDraftKey } from "@/lib/a2a-review/a2a-review-desk";
import { ReviewDesk } from "../desk";

const ENVIRONMENT = "sample-environment";

interface Call<Params, Answer> {
  readonly params: Params;
  readonly resolve: (answer: Answer) => void;
  readonly reject: (error: Error) => void;
}

interface Channel<Params, Answer> {
  readonly calls: Call<Params, Answer>[];
  readonly ask: (params: Params) => Promise<Answer>;
}

/** One queue method whose answers the test gives. */
function channel<Params, Answer>(): Channel<Params, Answer> {
  const calls: Call<Params, Answer>[] = [];
  const ask = (params: Params) =>
    new Promise<Answer>((resolve, reject) => {
      calls.push({ params, resolve, reject });
    });
  return { calls, ask };
}

/** Lets the desk take in what was just answered. */
async function settle() {
  await vi.advanceTimersByTimeAsync(0);
}

function rowsOf(...ids: readonly string[]): A2aReviewSummary[] {
  return ids.map((id) => reviewSummary(id, {}));
}

function listed(
  reviews: A2aReviewSummary[],
  pendingCount: number,
): A2aReviewListResponse {
  return {
    status: "ok",
    environmentId: ENVIRONMENT,
    pendingCount,
    reviews,
  };
}

function approved(reviewId: string): A2aReviewDecideResponse {
  return {
    status: "ok",
    environmentId: ENVIRONMENT,
    results: [{ reviewId, outcome: "approved" }],
  };
}

const REFUSED = { status: "refused", reason: "not_admin" } as const;

interface Opened {
  readonly desk: ReviewDesk;
  readonly list: Channel<A2aReviewListRequest, A2aReviewListResponse>;
  readonly read: Channel<A2aReviewReadRequest, A2aReviewReadResponse>;
  readonly decide: Channel<A2aReviewDecideRequest, A2aReviewDecideResponse>;
  readonly failed: () => void;
  /** Presses Approve on what is on screen now. */
  readonly approve: () => void;
}

/** An opened desk whose first page answered, reading its first row. */
async function openDesk(
  rows: A2aReviewSummary[],
  pendingCount: number,
): Promise<Opened> {
  const list = channel<A2aReviewListRequest, A2aReviewListResponse>();
  const read = channel<A2aReviewReadRequest, A2aReviewReadResponse>();
  const decide = channel<A2aReviewDecideRequest, A2aReviewDecideResponse>();
  const failed = vi.fn();
  const desk = new ReviewDesk(
    {
      viewerId: "sample-viewer",
      connected: () => true,
      supported: () => true,
      list: list.ask,
      read: read.ask,
      decide: decide.ask,
    },
    ENVIRONMENT,
    failed,
  );
  desk.open();
  list.calls[0].resolve(listed(rows, pendingCount));
  await settle();
  desk.dispatch({
    type: "open",
    reviewId: rows[0].reviewId,
    index: 0,
    focusReader: false,
  });
  const approve = () => {
    const { draftKey } = desk.getSnapshot().desk;
    if (draftKey === null) throw new Error("Nothing to decide");
    void desk.decide("approve", draftKey);
  };
  return { desk, list, read, decide, failed, approve };
}

function reading(desk: ReviewDesk) {
  const snapshot = desk.getSnapshot();
  return {
    currentId: snapshot.desk.currentId,
    armed: snapshot.state.armed,
  };
}

describe("ReviewDesk", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("moves on armed after a decision when an older list answers late", async () => {
    const { desk, list, decide, approve } = await openDesk(rowsOf("a", "b"), 2);
    await vi.advanceTimersByTimeAsync(15_000);

    approve();
    decide.calls[0].resolve(approved("a"));
    await settle();
    list.calls[1].resolve(listed(rowsOf("a", "b"), 2));
    await settle();

    expect(reading(desk)).toEqual({ currentId: "b", armed: true });

    list.calls[2].resolve(listed(rowsOf("b"), 1));
    await settle();

    expect(reading(desk)).toEqual({ currentId: "b", armed: true });
  });

  it("stays armed when an earlier read shows the decision before it answers", async () => {
    const { desk, list, decide, approve } = await openDesk(rowsOf("a", "b"), 2);
    await vi.advanceTimersByTimeAsync(15_000);

    approve();
    list.calls[1].resolve(listed(rowsOf("b"), 1));
    await settle();
    decide.calls[0].resolve(approved("a"));
    await settle();

    expect(reading(desk)).toEqual({ currentId: "b", armed: true });
  });

  it("disarms when a poll drops the message being read", async () => {
    const { desk, list, decide, approve } = await openDesk(rowsOf("a", "b"), 2);
    await vi.advanceTimersByTimeAsync(15_000);
    list.calls[1].resolve(listed(rowsOf("b"), 1));
    await settle();

    expect(reading(desk)).toEqual({ currentId: "b", armed: false });
    approve();
    expect(decide.calls).toHaveLength(0);

    desk.dispatch({ type: "arm" });
    approve();
    expect(decide.calls).toHaveLength(1);
  });

  it("sends nothing for a control drawn for another message", async () => {
    const { desk, decide } = await openDesk(rowsOf("a", "b"), 2);

    await desk.decide("approve", a2aReviewDraftKey(["b"], false));

    expect(decide.calls).toHaveLength(0);
  });

  it("waits 500 ms after a decision before the next", async () => {
    const { decide, approve } = await openDesk(rowsOf("a", "b"), 2);
    approve();
    decide.calls[0].resolve(approved("a"));
    await settle();

    await vi.advanceTimersByTimeAsync(499);
    approve();
    expect(decide.calls).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    approve();
    expect(decide.calls).toHaveLength(2);
    expect(decide.calls[1].params.reviewIds).toEqual(["b"]);
  });

  it("loads the next page and leaves a later arrival behind Show", async () => {
    const first = rowsOf(
      ...Array.from({ length: 50 }, (_, index) => `row-${index}`),
    );
    const { desk, list } = await openDesk(first, 52);

    desk.loadMore();
    expect(list.calls[1].params.afterReviewId).toBe("row-49");

    await vi.advanceTimersByTimeAsync(15_000);
    const [head, , ...rest] = first;
    list.calls[2].resolve(listed([head, ...rowsOf("late"), ...rest], 52));
    await settle();
    list.calls[1].resolve(listed(rowsOf("row-50", "row-51"), 52));
    await settle();

    const { shown, arrivals } = desk.getSnapshot().desk;
    expect(shown.slice(-2).map((row) => row.reviewId)).toEqual([
      "row-50",
      "row-51",
    ]);
    expect(arrivals.map((row) => row.reviewId)).toEqual(["late"]);
  });

  it.each([
    [
      "list",
      async ({ list }: Opened) => {
        list.calls[1].resolve(REFUSED);
      },
    ],
    [
      "read",
      async ({ read }: Opened) => {
        read.calls[1].resolve(REFUSED);
      },
    ],
    [
      "decision",
      async ({ list, decide, approve }: Opened) => {
        list.calls[1].resolve(listed(rowsOf("b", "c"), 2));
        await settle();
        approve();
        decide.calls[1].resolve(REFUSED);
      },
    ],
  ])("ends on a refused %s", async (_, refuse) => {
    const opened = await openDesk(rowsOf("a", "b", "c"), 3);
    const { desk, list, read, decide, approve } = opened;
    approve();
    decide.calls[0].resolve(approved("a"));
    await settle();
    await vi.advanceTimersByTimeAsync(500);

    await refuse(opened);
    await settle();

    expect(desk.getSnapshot().view.kind).toBe("refused");
    expect(desk.getSnapshot().summary).toBe("Before access ended: 1 approved.");
    const asked = () => [
      list.calls.length,
      read.calls.length,
      decide.calls.length,
    ];
    const before = asked();
    desk.wake(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked()).toEqual(before);
  });

  it("marks a decision whose call throws as unconfirmed", async () => {
    const { desk, decide, failed, approve } = await openDesk(
      rowsOf("a", "b"),
      2,
    );
    desk.dispatch({
      type: "draft",
      key: a2aReviewDraftKey(["a"], false),
      text: "Please resend",
    });

    approve();
    decide.calls[0].reject(new Error("unavailable"));
    await settle();

    expect(desk.getSnapshot().desk.marks.get("a")).toBe("unconfirmed");
    expect(desk.getSnapshot().comment).toBe("Please resend");
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("ignores late answers and asks nothing once closed", async () => {
    const { desk, list, read } = await openDesk(rowsOf("a", "b"), 2);
    await vi.advanceTimersByTimeAsync(15_000);
    desk.close();
    const before = desk.getSnapshot();

    list.calls[1].resolve(listed(rowsOf("b"), 1));
    read.calls[0].resolve({
      status: "ok",
      environmentId: ENVIRONMENT,
      reviews: [{ ...reviewSummary("a", {}), body: "Sample body" }],
    });
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(desk.getSnapshot()).toEqual(before);
    expect(list.calls).toHaveLength(2);
    expect(read.calls).toHaveLength(1);
  });
});
