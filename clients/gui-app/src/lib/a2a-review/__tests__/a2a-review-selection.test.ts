import { describe, expect, it } from "vitest";
import {
  a2aReviewDecideLeftToDecide,
  chunkA2aReviewIds,
  reconcileA2aReviewSelection,
  runA2aReviewDecideBatches,
  settleA2aReviewDecide,
  toggleAllShownA2aReviews,
} from "@/lib/a2a-review/a2a-review-selection";
import type { A2aReviewDecideResponse } from "@traycer/protocol/host/a2a-review/schemas";
import { reviewSummary } from "./a2a-review-fixtures";

const ROWS = ["a", "b", "c"].map((id) => reviewSummary(id, {}));

describe("reconcileA2aReviewSelection", () => {
  it("drops ids whose rows left, and answers in row order", () => {
    expect(reconcileA2aReviewSelection(["c", "gone", "a"], ROWS)).toEqual([
      "a",
      "c",
    ]);
  });
});

describe("toggleAllShownA2aReviews", () => {
  it("selects every shown row, keeping what was already selected", () => {
    expect(toggleAllShownA2aReviews(["b"], ROWS)).toEqual(["b", "a", "c"]);
  });

  it("deselects the shown rows when all are selected, keeping an unshown id", () => {
    expect(toggleAllShownA2aReviews(["a", "b", "c", "unshown"], ROWS)).toEqual([
      "unshown",
    ]);
  });
});

describe("settleA2aReviewDecide", () => {
  const confirmed = (
    outcomes: Record<string, "approved" | "rejected" | "retry" | "not_found">,
  ) =>
    Object.entries(outcomes).map(([reviewId, outcome]) => ({
      reviewId,
      outcome,
    }));

  it("keeps the retry, unconfirmed and unsent ids that are still selected, in the order they are selected", () => {
    expect(
      settleA2aReviewDecide(
        ["a", "b", "c", "d", "e", "f"],
        ["a", "b", "c", "d", "e", "f"],
        {
          results: confirmed({ a: "approved", b: "retry", c: "not_found" }),
          unconfirmed: ["e"],
          unsent: ["d", "f"],
        },
      ),
    ).toEqual(["b", "d", "e", "f"]);
  });

  it("selects nothing when every id completed", () => {
    expect(
      settleA2aReviewDecide(["a", "b"], ["a", "b"], {
        results: confirmed({ a: "approved", b: "rejected" }),
        unconfirmed: [],
        unsent: [],
      }),
    ).toEqual([]);
  });

  it("never puts back a submitted id a refresh dropped from the selection while the decision ran, and leaves ids it did not submit alone", () => {
    expect(
      settleA2aReviewDecide(["b", "late"], ["a", "b", "c"], {
        results: confirmed({ a: "approved" }),
        unconfirmed: ["b", "c"],
        unsent: [],
      }),
    ).toEqual(["b", "late"]);
  });
});

describe("a2aReviewDecideLeftToDecide", () => {
  it("is the unconfirmed, the unsent and the retry ids, and not the ids a result completed", () => {
    expect(
      a2aReviewDecideLeftToDecide({
        results: [
          { reviewId: "a", outcome: "approved" },
          { reviewId: "b", outcome: "retry" },
        ],
        unconfirmed: ["c"],
        unsent: ["d"],
      }),
    ).toEqual(["c", "d", "b"]);
  });
});

describe("runA2aReviewDecideBatches", () => {
  const ids = (count: number) =>
    Array.from({ length: count }, (_, index) => `r-${index}`);
  const approvedAll = (chunk: readonly string[]): A2aReviewDecideResponse => ({
    status: "ok",
    environmentId: "env",
    results: chunk.map((reviewId) => ({ reviewId, outcome: "approved" })),
  });

  async function run(
    reviewIds: readonly string[],
    send: (chunk: readonly string[]) => Promise<A2aReviewDecideResponse>,
    signal: AbortSignal,
  ) {
    const confirmed: string[][] = [];
    const outcome = await runA2aReviewDecideBatches(
      reviewIds,
      send,
      (results) => confirmed.push(results.map((result) => result.reviewId)),
      signal,
    );
    return { outcome, confirmed };
  }

  it("sends 205 ids as 100, 100 and 5, and reports every result as it lands", async () => {
    const sent: number[] = [];
    const { outcome, confirmed } = await run(
      ids(205),
      (chunk) => {
        sent.push(chunk.length);
        return Promise.resolve(approvedAll(chunk));
      },
      new AbortController().signal,
    );

    expect(sent).toEqual([100, 100, 5]);
    expect(outcome.results).toHaveLength(205);
    expect(confirmed.map((chunk) => chunk.length)).toEqual([100, 100, 5]);
    expect(outcome).toMatchObject({
      unconfirmed: [],
      unsent: [],
      refusal: null,
    });
  });

  it("stops at a call that throws: its ids are unconfirmed, the rest unsent, and the first call's results stand", async () => {
    const all = ids(205);
    let calls = 0;
    const { outcome } = await run(
      all,
      (chunk) => {
        calls += 1;
        return calls === 2
          ? Promise.reject(new Error("socket hang up"))
          : Promise.resolve(approvedAll(chunk));
      },
      new AbortController().signal,
    );

    expect(calls).toBe(2);
    expect(outcome.results).toHaveLength(100);
    expect(outcome.unconfirmed).toEqual(all.slice(100, 200));
    expect(outcome.unsent).toEqual(all.slice(200));
    expect(outcome.refusal).toBeNull();
  });

  it("stops at a refusal, naming it: its ids and every later id are unsent", async () => {
    const all = ids(205);
    let calls = 0;
    const { outcome } = await run(
      all,
      (chunk) => {
        calls += 1;
        return Promise.resolve(
          calls === 2
            ? { status: "refused" as const, reason: "not_admin" as const }
            : approvedAll(chunk),
        );
      },
      new AbortController().signal,
    );

    expect(calls).toBe(2);
    expect(outcome.results).toHaveLength(100);
    expect(outcome.refusal).toBe("not_admin");
    expect(outcome.unsent).toEqual(all.slice(100));
    expect(outcome.unconfirmed).toEqual([]);
  });

  it("counts an id a confirmed answer left out as unconfirmed", async () => {
    const { outcome } = await run(
      ["a", "b"],
      () => Promise.resolve(approvedAll(["a"])),
      new AbortController().signal,
    );

    expect(outcome.unconfirmed).toEqual(["b"]);
  });

  it("sends nothing after the signal aborts, though the call already out lands", async () => {
    const controller = new AbortController();
    let calls = 0;
    const { outcome } = await run(
      ids(205),
      (chunk) => {
        calls += 1;
        if (calls === 2) controller.abort();
        return Promise.resolve(approvedAll(chunk));
      },
      controller.signal,
    );

    expect(calls).toBe(2);
    expect(outcome.results).toHaveLength(200);
    expect(outcome.unsent).toEqual(ids(205).slice(200));
  });
});

describe("chunkA2aReviewIds", () => {
  it("splits 101 ids into 100 and 1, in order", () => {
    const ids = Array.from({ length: 101 }, (_, index) => `r-${index}`);

    const chunks = chunkA2aReviewIds(ids, 100);

    expect(chunks.map((chunk) => chunk.length)).toEqual([100, 1]);
    expect(chunks.flat()).toEqual(ids);
  });
});
