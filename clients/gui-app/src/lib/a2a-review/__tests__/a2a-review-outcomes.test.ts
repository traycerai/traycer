import { describe, expect, it } from "vitest";
import type { A2aReviewDecideResult } from "@traycer/protocol/host/a2a-review/schemas";
import {
  A2A_REVIEW_ROW_MARK_LABEL,
  a2aReviewSessionSummary,
  addA2aReviewSessionCounts,
  describeA2aReviewRowMark,
  describeA2aReviewDecideResult,
  EMPTY_A2A_REVIEW_SESSION_COUNTS,
} from "@/lib/a2a-review/a2a-review-outcomes";
import { earlierDecision } from "./a2a-review-fixtures";

type AlreadyReviewed = Extract<
  A2aReviewDecideResult,
  { outcome: "already_reviewed" }
>;

const already = (
  overrides: Partial<AlreadyReviewed> & Pick<AlreadyReviewed, "decision">,
): A2aReviewDecideResult => ({
  reviewId: "r1",
  outcome: "already_reviewed",
  state: "approved",
  withheldReason: null,
  ...overrides,
});

describe("describeA2aReviewDecideResult", () => {
  it.each([
    [
      { reviewId: "r1", outcome: "approved" as const },
      "success",
      "Approved and queued for delivery",
      null,
    ],
    [
      { reviewId: "r1", outcome: "rejected" as const },
      "muted",
      "Rejected",
      null,
    ],
    [
      {
        reviewId: "r1",
        outcome: "withheld" as const,
        withheldReason: "sender_access" as const,
      },
      "warning",
      "Approved, but not released",
      "The sender lost access",
    ],
    [
      {
        reviewId: "r1",
        outcome: "withheld" as const,
        withheldReason: "destination" as const,
      },
      "warning",
      "Approved, but not released",
      "The bot can no longer be reached",
    ],
    [
      { reviewId: "r1", outcome: "retry" as const },
      "warning",
      "Couldn't check access in time; still pending",
      null,
    ],
    [
      { reviewId: "r1", outcome: "not_found" as const },
      "muted",
      "No longer in this queue",
      null,
    ],
  ])("states %j", (result, tone, title, detail) => {
    expect(describeA2aReviewDecideResult(result)).toEqual({
      reviewId: "r1",
      tone,
      title,
      detail,
    });
  });

  describe("an earlier decision", () => {
    it.each([
      [{ byCaller: true }, "Already approved by you"],
      [
        { byCaller: false, source: "admin" as const },
        "Already approved by another admin",
      ],
      [{ byCaller: false, source: "auto" as const }, "Already approved"],
    ])("names who made it: %j", (decision, title) => {
      expect(
        describeA2aReviewDecideResult(
          already({ decision: earlierDecision(decision) }),
        ),
      ).toMatchObject({ tone: "muted", title });
    });

    it.each([
      ["approve", "rejected", null, "Rejected"],
      ["approve", "releasing", null, "Release queued"],
      ["approve", "approved", null, "Released for delivery"],
      [
        "approve",
        "withheld",
        "sender_access",
        "Not released: the sender lost access",
      ],
      [
        "approve",
        "withheld",
        "destination",
        "Not released: the bot can no longer be reached",
      ],
      ["approve", "withheld", null, "Not released"],
      ["reject", "rejected", null, null],
    ] as const)(
      "says where a %s decision stands in state %s (%s)",
      (decision, state, withheldReason, detail) => {
        expect(
          describeA2aReviewDecideResult(
            already({
              decision: earlierDecision({ decision }),
              state,
              withheldReason,
            }),
          ),
        ).toMatchObject({
          title: `Already ${decision === "approve" ? "approved" : "rejected"} by another admin`,
          detail,
        });
      },
    );

    it("never shows the earlier decision's comment, in any field", () => {
      const comment = "DISTINCTIVE-comment-7f3a";

      for (const state of [
        "releasing",
        "approved",
        "rejected",
        "withheld",
      ] as const) {
        const view = describeA2aReviewDecideResult(
          already({
            decision: earlierDecision({ comment, byCaller: true }),
            state,
            withheldReason: state === "withheld" ? "destination" : null,
          }),
        );

        expect(JSON.stringify(view)).not.toContain(comment);
      }
    });
  });
});

describe("a release is claimed only once it is confirmed", () => {
  it("says a message was released for delivery only for an approval another decision already settled as approved", () => {
    const earlier = earlierDecision({ decision: "approve" });
    const results: A2aReviewDecideResult[] = [
      { reviewId: "r1", outcome: "approved" },
      { reviewId: "r1", outcome: "rejected" },
      { reviewId: "r1", outcome: "withheld", withheldReason: "destination" },
      { reviewId: "r1", outcome: "retry" },
      { reviewId: "r1", outcome: "not_found" },
      already({ decision: earlier, state: "releasing" }),
      already({ decision: earlier, state: "rejected" }),
      already({
        decision: earlier,
        state: "withheld",
        withheldReason: "sender_access",
      }),
      already({ decision: earlier, state: "approved" }),
    ];

    const claiming = results.filter((result) => {
      const view = describeA2aReviewDecideResult(result);
      return [view.title, view.detail].includes("Released for delivery");
    });

    expect(claiming).toEqual([
      already({ decision: earlier, state: "approved" }),
    ]);
  });
});

describe("the session counts and what they say once access ends", () => {
  const counted = addA2aReviewSessionCounts(EMPTY_A2A_REVIEW_SESSION_COUNTS, [
    { reviewId: "a", outcome: "approved" },
    { reviewId: "b", outcome: "approved" },
    { reviewId: "c", outcome: "rejected" },
    { reviewId: "d", outcome: "withheld", withheldReason: "sender_access" },
    { reviewId: "e", outcome: "retry" },
    { reviewId: "f", outcome: "not_found" },
    already({ decision: earlierDecision({ byCaller: true }) }),
  ]);

  it("counts only this person's own completed decisions", () => {
    expect(counted).toEqual({ approved: 2, rejected: 1, withheld: 1 });
  });

  it("adds later calls to the counts so far", () => {
    expect(
      addA2aReviewSessionCounts(counted, [
        { reviewId: "g", outcome: "approved" },
      ]),
    ).toEqual({ approved: 3, rejected: 1, withheld: 1 });
  });

  it.each([
    [
      "not_admin",
      "Before access ended: 2 approved, 1 rejected, 1 approved but not released.",
    ],
    [
      "not_personal_host",
      "Done this session: 2 approved, 1 rejected, 1 approved but not released.",
    ],
  ] as const)("says it exactly for a %s refusal", (reason, line) => {
    expect(a2aReviewSessionSummary(counted, reason)).toBe(line);
  });

  it("says nothing when nothing was completed", () => {
    expect(
      a2aReviewSessionSummary(EMPTY_A2A_REVIEW_SESSION_COUNTS, "not_admin"),
    ).toBeNull();
  });
});

describe("the marks on a row a decision left open", () => {
  it("names a row whose call failed as not confirmed, and one no call carried as not sent", () => {
    expect(A2A_REVIEW_ROW_MARK_LABEL).toEqual({
      unconfirmed: "Not confirmed",
      unsent: "Not sent",
    });
  });
});

describe("describeA2aReviewRowMark", () => {
  it("lines a message whose row is gone with its mark, as a warning with no detail", () => {
    expect(describeA2aReviewRowMark("r-7", "unconfirmed")).toEqual({
      reviewId: "r-7",
      tone: "warning",
      title: "Not confirmed",
      detail: null,
    });
    expect(describeA2aReviewRowMark("r-8", "unsent")).toMatchObject({
      reviewId: "r-8",
      title: "Not sent",
    });
  });
});
