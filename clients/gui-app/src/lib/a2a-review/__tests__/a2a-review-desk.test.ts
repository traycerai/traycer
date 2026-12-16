import { describe, expect, it } from "vitest";
import type {
  A2aReviewDecideResult,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";
import {
  a2aReviewDecidedCount,
  a2aReviewDraftKey,
  a2aReviewMarks,
  a2aReviewNoteIsLong,
  a2aReviewNotableReason,
  a2aReviewRunReceipt,
  a2aReviewSelectionHint,
  a2aReviewSettledIds,
  recordA2aReviewRun,
  settleA2aReviewDrafts,
  type A2aReviewSessionEntry,
} from "@/lib/a2a-review/a2a-review-desk";
import { earlierDecision, reviewSummary } from "./a2a-review-fixtures";

const mk = (id: string): string => a2aReviewDraftKey([id], false);
const sk = (...ids: string[]): string => a2aReviewDraftKey(ids, true);

const result = (
  reviewId: string,
  outcome: "approved" | "rejected" | "retry" | "not_found",
): A2aReviewDecideResult => ({ reviewId, outcome });

const run = (
  results: readonly A2aReviewDecideResult[],
  unconfirmed: readonly string[],
  unsent: readonly string[],
) => ({ results, unconfirmed, unsent });

describe("a2aReviewNotableReason", () => {
  it("hides the reason every held message has", () => {
    expect(a2aReviewNotableReason("review_required")).toBeNull();
    expect(a2aReviewNotableReason(null)).toBeNull();
  });

  it.each([
    ["judge_escalated", "flagged"],
    ["judge_unavailable", "unchecked"],
    ["judge_timeout", "unchecked"],
    ["policy_changed", "other"],
  ] as const)("keeps %s, drawn as %s", (reason, kind) => {
    const notable = a2aReviewNotableReason(reason);

    expect(notable?.kind).toBe(kind);
    expect(notable?.label.length).toBeGreaterThan(0);
  });
});

describe("recordA2aReviewRun", () => {
  const rows = new Map<string, A2aReviewSummary>(
    ["a", "b", "c", "d"].map((id) => [id, reviewSummary(id, {})]),
  );

  it("lists each answer first, settled except a retry, with the row as it was sent", () => {
    const log = recordA2aReviewRun(
      [],
      run([result("a", "approved"), result("b", "retry")], [], []),
      rows,
    );

    expect(
      log.map((entry) => [entry.reviewId, entry.settled, entry.mark]),
    ).toEqual([
      ["a", true, null],
      ["b", false, null],
    ]);
    expect(log[0]?.review).toBe(rows.get("a"));
  });

  it("marks an unconfirmed and an unsent id, unsettled, after the answers", () => {
    const log = recordA2aReviewRun(
      [],
      run([result("a", "rejected")], ["b"], ["c"]),
      rows,
    );

    expect(
      log.map((entry) => [entry.reviewId, entry.settled, entry.mark]),
    ).toEqual([
      ["a", true, null],
      ["b", false, "unconfirmed"],
      ["c", false, "unsent"],
    ]);
  });

  it("keeps one entry per message, its latest, and the others behind it", () => {
    const first = recordA2aReviewRun(
      [],
      run([result("a", "retry")], ["b"], []),
      rows,
    );
    const second = recordA2aReviewRun(
      first,
      run([result("a", "approved")], [], []),
      rows,
    );

    expect(second.map((entry) => entry.reviewId)).toEqual(["a", "b"]);
    expect(second[0]?.settled).toBe(true);
    expect(second[1]?.mark).toBe("unconfirmed");
  });

  it("reads a missing row as undefined, not as an error", () => {
    const log = recordA2aReviewRun(
      [],
      run([result("gone", "not_found")], [], []),
      rows,
    );

    expect(log[0]?.review).toBeUndefined();
    expect(log[0]?.settled).toBe(true);
  });

  it("derives the settled ids and the marks from the log", () => {
    const log: readonly A2aReviewSessionEntry[] = recordA2aReviewRun(
      [],
      run([result("a", "approved"), result("b", "retry")], ["c"], ["d"]),
      rows,
    );

    expect([...a2aReviewSettledIds(log)]).toEqual(["a"]);
    expect([...a2aReviewMarks(log).entries()]).toEqual([
      ["c", "unconfirmed"],
      ["d", "unsent"],
    ]);
  });
});

describe("what a decision counts as decided", () => {
  const withheld: A2aReviewDecideResult = {
    reviewId: "w",
    outcome: "withheld",
    withheldReason: "destination",
  };
  const already: A2aReviewDecideResult = {
    reviewId: "e",
    outcome: "already_reviewed",
    decision: earlierDecision({}),
    state: "approved",
    withheldReason: null,
  };
  const entryOf = (results: readonly A2aReviewDecideResult[]) =>
    recordA2aReviewRun([], run(results, [], []), new Map());

  it.each([
    ["an approval", result("a", "approved"), true],
    ["a rejection", result("a", "rejected"), true],
    ["an approval that was withheld", withheld, true],
    ["a decision already made", already, true],
    ["a message already gone", result("a", "not_found"), false],
    ["a message still pending", result("a", "retry"), false],
  ])("marks %s as decided: %s", (_name, answer, decided) => {
    expect(entryOf([answer])[0]?.decided).toBe(decided);
  });

  it("marks an unconfirmed and an unsent message as not decided", () => {
    const log = recordA2aReviewRun([], run([], ["u"], ["s"]), new Map());

    expect(log.map((entry) => entry.decided)).toEqual([false, false]);
  });

  it("settles a message already gone, though it was not decided", () => {
    const [entry] = entryOf([result("a", "not_found")]);

    expect(entry.settled).toBe(true);
    expect(entry.decided).toBe(false);
  });

  it("counts only the decided messages", () => {
    const log = entryOf([
      result("a", "approved"),
      result("b", "not_found"),
      result("c", "retry"),
      already,
    ]);

    expect(a2aReviewDecidedCount(log)).toBe(2);
  });
});

describe("a2aReviewRunReceipt", () => {
  it("states the outcome of one message", () => {
    expect(a2aReviewRunReceipt(run([result("a", "rejected")], [], []))).toEqual(
      {
        text: "Rejected",
        tone: "success",
      },
    );
  });

  it("counts a batch that ended one way", () => {
    expect(
      a2aReviewRunReceipt(
        run(
          [
            result("a", "approved"),
            result("b", "approved"),
            result("c", "approved"),
          ],
          [],
          [],
        ),
      ),
    ).toEqual({
      text: "3 messages · Approved and queued for delivery",
      tone: "success",
    });
  });

  it("counts a batch that ended more than one way without naming an outcome", () => {
    expect(
      a2aReviewRunReceipt(
        run([result("a", "approved"), result("b", "rejected")], [], []),
      ),
    ).toEqual({ text: "2 messages decided", tone: "success" });
  });

  it("warns of a message still pending beside the settled ones", () => {
    expect(
      a2aReviewRunReceipt(
        run([result("a", "approved"), result("b", "retry")], [], []),
      ),
    ).toEqual({
      text: "Approved and queued for delivery · 1 still pending",
      tone: "warning",
    });
  });

  it("states only what is not confirmed when nothing else was decided", () => {
    expect(a2aReviewRunReceipt(run([], ["a"], []))).toEqual({
      text: "1 not confirmed",
      tone: "warning",
    });
  });

  it("states what was not sent", () => {
    expect(a2aReviewRunReceipt(run([], [], ["a", "b"]))).toEqual({
      text: "2 not sent",
      tone: "warning",
    });
  });

  it("puts every part of a batch that stopped partway in order", () => {
    expect(
      a2aReviewRunReceipt(
        run(
          [
            result("a", "rejected"),
            result("b", "rejected"),
            result("c", "retry"),
          ],
          ["d"],
          ["e"],
        ),
      ),
    ).toEqual({
      text: "2 messages · Rejected · 1 still pending · 1 not confirmed · 1 not sent",
      tone: "warning",
    });
  });

  it("names a message already gone apart from what was decided", () => {
    expect(
      a2aReviewRunReceipt(
        run([result("a", "approved"), result("b", "not_found")], [], []),
      ),
    ).toEqual({
      text: "Approved and queued for delivery · 1 no longer in this queue",
      tone: "success",
    });
  });

  it("states a lone message already gone as such, and several as a count", () => {
    expect(
      a2aReviewRunReceipt(run([result("a", "not_found")], [], [])),
    ).toEqual({
      text: "No longer in this queue",
      tone: "success",
    });
    expect(
      a2aReviewRunReceipt(
        run([result("a", "not_found"), result("b", "not_found")], [], []),
      ),
    ).toEqual({ text: "2 no longer in this queue", tone: "success" });
  });

  it("says nothing for a decision that named nothing", () => {
    expect(a2aReviewRunReceipt(run([], [], []))).toBeNull();
  });
});

describe("the comment draft of a decision target", () => {
  it("keys one message and a selection apart, even for the same id", () => {
    expect(a2aReviewDraftKey(["a"], false)).toBe(
      JSON.stringify(["message", ["a"]]),
    );
    expect(a2aReviewDraftKey(["a"], true)).toBe(
      JSON.stringify(["selection", ["a"]]),
    );
  });

  it("keys a selection by its set, whatever order it was picked in", () => {
    expect(a2aReviewDraftKey(["c", "a", "b"], true)).toBe(
      JSON.stringify(["selection", ["a", "b", "c"]]),
    );
    expect(a2aReviewDraftKey(["b", "c", "a"], true)).toBe(
      a2aReviewDraftKey(["c", "a", "b"], true),
    );
  });

  it("does not match a selection's draft to a smaller or larger one", () => {
    expect(a2aReviewDraftKey(["a", "b"], true)).not.toBe(
      a2aReviewDraftKey(["a", "b", "c"], true),
    );
  });
});

describe("draft keys of ids that look like separators", () => {
  it("keeps an id with a comma apart from the two ids it would read as", () => {
    expect(a2aReviewDraftKey(["a,b"], true)).not.toBe(
      a2aReviewDraftKey(["a", "b"], true),
    );
    expect(a2aReviewDraftKey(["x:y"], false)).not.toBe(
      a2aReviewDraftKey(["x"], false),
    );
  });

  it("settles a draft only for the exact ids it names, however they are punctuated", () => {
    const comma = sk("a,b", "c");
    const drafts = new Map([
      [comma, "keeps"],
      [sk("a", "b"), "split"],
      [mk("m:1"), "colon"],
    ]);

    const untouched = settleA2aReviewDrafts(
      drafts,
      mk("none"),
      null,
      new Set(["a"]),
    );
    const commaSettled = settleA2aReviewDrafts(
      drafts,
      mk("none"),
      null,
      new Set(["a,b"]),
    );
    const colonSettled = settleA2aReviewDrafts(
      drafts,
      mk("none"),
      null,
      new Set(["m:1"]),
    );

    // "a" settles the draft naming a and b, not the one naming "a,b".
    expect([...untouched.keys()]).toEqual([comma, mk("m:1")]);
    expect([...commaSettled.keys()]).toEqual([sk("a", "b"), mk("m:1")]);
    expect([...colonSettled.keys()]).toEqual([comma, sk("a", "b")]);
  });

  it("carries a comment to a target whose ids contain commas, exactly", () => {
    const sent = sk("a,b", "c");
    const carry = sk("c");

    const next = settleA2aReviewDrafts(
      new Map([[sent, "Looks fine."]]),
      sent,
      carry,
      new Set(["a,b"]),
    );

    expect([...next.entries()]).toEqual([[carry, "Looks fine."]]);
  });
});

describe("settleA2aReviewDrafts", () => {
  const drafts = (entries: Record<string, string>) =>
    new Map(Object.entries(entries));

  it("drops the sent draft and every draft for a target it settled", () => {
    const next = settleA2aReviewDrafts(
      drafts({
        [mk("a")]: "sent",
        [sk("a", "b")]: "touches a",
        [mk("z")]: "untouched",
      }),
      mk("a"),
      null,
      new Set(["a"]),
    );

    expect([...next.entries()]).toEqual([[mk("z"), "untouched"]]);
  });

  it("carries the sent comment to what is left to decide", () => {
    const next = settleA2aReviewDrafts(
      drafts({ [sk("a", "b")]: "Looks fine." }),
      sk("a", "b"),
      sk("b"),
      new Set(["a"]),
    );

    expect([...next.entries()]).toEqual([[sk("b"), "Looks fine."]]);
  });

  it("keeps a message's own draft when a decision that included it left it to decide", () => {
    const next = settleA2aReviewDrafts(
      new Map([
        [sk("a", "b"), "shared note"],
        [mk("b"), "b alone"],
      ]),
      sk("a", "b"),
      sk("b"),
      new Set(["a"]),
    );

    expect(Object.fromEntries(next)).toEqual({
      [mk("b")]: "b alone",
      [sk("b")]: "shared note",
    });
  });

  it("never overwrites a draft already written for what is left to decide", () => {
    const next = settleA2aReviewDrafts(
      new Map([
        [sk("a", "b"), "shared note"],
        [sk("b"), "written for b"],
      ]),
      sk("a", "b"),
      sk("b"),
      new Set(["a"]),
    );

    expect(Object.fromEntries(next)).toEqual({ [sk("b")]: "written for b" });
  });

  it("carries nothing when the sent target had no comment", () => {
    const next = settleA2aReviewDrafts(
      drafts({ [sk("a", "b")]: "" }),
      sk("a", "b"),
      sk("b"),
      new Set(["a"]),
    );

    expect(next.size).toBe(0);
  });

  it("drops the comment with a target that is left to nobody", () => {
    const next = settleA2aReviewDrafts(
      drafts({ [mk("a")]: "sent" }),
      mk("a"),
      null,
      new Set(["a"]),
    );

    expect(next.size).toBe(0);
  });
});

describe("settleA2aReviewDrafts, the exact key a comment carries to", () => {
  it("leaves a same-target retry's entry exactly as it was, an emptied one included", () => {
    for (const text of ["", "note"]) {
      const next = settleA2aReviewDrafts(
        new Map([[mk("B"), text]]),
        mk("B"),
        mk("B"),
        new Set(),
      );

      expect([...next.entries()]).toEqual([[mk("B"), text]]);
    }
  });

  it("makes no entry for a same-target retry that had none", () => {
    const next = settleA2aReviewDrafts(
      new Map<string, string>(),
      mk("B"),
      mk("B"),
      new Set(),
    );

    expect(next.size).toBe(0);
  });

  it("never fills an emptied draft of one selection from a later carry to another", () => {
    const next = settleA2aReviewDrafts(
      new Map([
        [sk("B"), ""],
        [sk("A", "B", "C"), "shared note"],
      ]),
      sk("A", "B", "C"),
      sk("B", "C"),
      new Set(["A"]),
    );

    expect(Object.fromEntries(next)).toEqual({
      [sk("B")]: "",
      [sk("B", "C")]: "shared note",
    });
  });

  it("never consults or touches a message's own draft when a selection carries", () => {
    const next = settleA2aReviewDrafts(
      new Map([
        [mk("B"), "b alone"],
        [sk("A", "B"), "shared note"],
      ]),
      sk("A", "B"),
      sk("B"),
      new Set(["A"]),
    );

    expect(Object.fromEntries(next)).toEqual({
      [mk("B")]: "b alone",
      [sk("B")]: "shared note",
    });
  });

  it("lets a message that never had a selection draft inherit the comment", () => {
    const next = settleA2aReviewDrafts(
      new Map([[sk("A", "B"), "shared note"]]),
      sk("A", "B"),
      sk("B"),
      new Set(["A"]),
    );

    expect(Object.fromEntries(next)).toEqual({ [sk("B")]: "shared note" });
  });
});

describe("a2aReviewNoteIsLong", () => {
  it("is not long for a short note", () => {
    expect(a2aReviewNoteIsLong("Mentions a production change.")).toBe(false);
    expect(a2aReviewNoteIsLong("")).toBe(false);
  });

  it("is long only past 240 characters", () => {
    expect(a2aReviewNoteIsLong("x".repeat(240))).toBe(false);
    expect(a2aReviewNoteIsLong("x".repeat(241))).toBe(true);
  });

  it("is long only past three lines", () => {
    expect(a2aReviewNoteIsLong("one\ntwo\nthree")).toBe(false);
    expect(a2aReviewNoteIsLong("one\ntwo\nthree\nfour")).toBe(true);
  });
});

describe("a2aReviewSelectionHint", () => {
  const rows = (reasons: ReadonlyArray<A2aReviewSummary["reviewReason"]>) =>
    reasons.map((reason, index) =>
      reviewSummary(`r-${String(index)}`, { reviewReason: reason }),
    );

  it("counts the messages not yet opened", () => {
    expect(
      a2aReviewSelectionHint(
        rows(["review_required", "review_required", "review_required"]),
        new Set(["r-0"]),
      ),
    ).toBe("2 unopened.");
  });

  it("says all are opened once they are", () => {
    expect(
      a2aReviewSelectionHint(
        rows(["review_required", "review_required"]),
        new Set(["r-0", "r-1"]),
      ),
    ).toBe("All selected messages opened.");
  });

  it("adds how many the screening could not check", () => {
    expect(
      a2aReviewSelectionHint(
        rows(["judge_unavailable", "judge_timeout", "judge_escalated"]),
        new Set(["r-0", "r-1", "r-2"]),
      ),
    ).toBe("All selected messages opened. 2 couldn't be screened.");
  });

  it("joins the unopened count and the unchecked count", () => {
    expect(
      a2aReviewSelectionHint(
        rows(["judge_timeout", "review_required"]),
        new Set(["r-1"]),
      ),
    ).toBe("1 unopened. 1 couldn't be screened.");
  });
});
