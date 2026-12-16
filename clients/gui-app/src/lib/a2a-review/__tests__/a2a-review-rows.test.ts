import { describe, expect, it } from "vitest";
import type { A2aReviewReadResponse } from "@traycer/protocol/host/a2a-review/schemas";
import {
  a2aReviewBodyState,
  a2aReviewEnvironmentLabels,
  mergeA2aReviewPages,
  nextA2aReviewPageCursor,
} from "@/lib/a2a-review/a2a-review-rows";
import { REVIEW_ENVIRONMENT_ID, reviewSummary } from "./a2a-review-fixtures";

describe("mergeA2aReviewPages", () => {
  it("keeps page order and each review once, the first copy winning", () => {
    const first = reviewSummary("b", { reviewNote: "first copy" });
    const duplicate = reviewSummary("b", { reviewNote: "second copy" });

    const rows = mergeA2aReviewPages([
      [reviewSummary("a", {}), first],
      [duplicate, reviewSummary("c", {})],
    ]);

    expect(rows.map((row) => row.reviewId)).toEqual(["a", "b", "c"]);
    expect(rows[1]?.reviewNote).toBe("first copy");
  });
});

describe("nextA2aReviewPageCursor", () => {
  it("is the last shown row's id, or null with none", () => {
    expect(
      nextA2aReviewPageCursor([reviewSummary("a", {}), reviewSummary("b", {})]),
    ).toBe("b");
    expect(nextA2aReviewPageCursor([])).toBeNull();
  });
});

describe("a2aReviewBodyState", () => {
  const answered = (ids: readonly string[]): A2aReviewReadResponse => ({
    status: "ok",
    environmentId: REVIEW_ENVIRONMENT_ID,
    reviews: ids.map((id) => ({
      ...reviewSummary(id, {}),
      body: `body of ${id}`,
    })),
  });

  it("is loading before an answer, and an error when the read failed", () => {
    expect(a2aReviewBodyState("a", undefined, false)).toEqual({
      kind: "loading",
    });
    expect(a2aReviewBodyState("a", undefined, true)).toEqual({ kind: "error" });
  });

  it("is the message's body when the answer holds it, and gone when it does not", () => {
    expect(a2aReviewBodyState("a", answered(["a"]), false)).toEqual({
      kind: "body",
      text: "body of a",
    });
    expect(a2aReviewBodyState("a", answered(["other"]), false)).toEqual({
      kind: "gone",
    });
  });

  it("is refused when the read was refused", () => {
    expect(
      a2aReviewBodyState(
        "a",
        { status: "refused", reason: "not_admin" },
        false,
      ),
    ).toEqual({ kind: "refused" });
  });
});

describe("a2aReviewEnvironmentLabels", () => {
  it("maps the person's environments to their labels, leaving out a blank one and an unknown id", () => {
    const labels = a2aReviewEnvironmentLabels([
      { environmentId: "env-1", label: "Acme" },
      { environmentId: "env-2", label: "   " },
    ]);

    expect(labels.get("env-1")).toBe("Acme");
    expect(labels.has("env-2")).toBe(false);
    expect(labels.has("env-unknown")).toBe(false);
    expect(a2aReviewEnvironmentLabels(undefined).size).toBe(0);
  });
});
