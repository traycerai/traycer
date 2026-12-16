import { describe, expect, it } from "vitest";
import {
  a2aReviewCommentForRequest,
  a2aReviewCommentLabel,
  a2aReviewSelectedSenderCount,
  isA2aReviewCommentOverLimit,
} from "@/lib/a2a-review/a2a-review-comment";
import { reviewSummary } from "./a2a-review-fixtures";

describe("isA2aReviewCommentOverLimit", () => {
  it("counts UTF-8 bytes: 4096 is fine and 4097 is over, though both are short in characters", () => {
    const atLimit = "é".repeat(2048);

    expect(atLimit).toHaveLength(2048);
    expect(isA2aReviewCommentOverLimit(atLimit)).toBe(false);
    expect(isA2aReviewCommentOverLimit(`${atLimit}x`)).toBe(true);
  });
});

describe("a2aReviewCommentForRequest", () => {
  it.each(["", "   ", "\n\t "])("sends null for %j", (comment) => {
    expect(a2aReviewCommentForRequest(comment)).toBeNull();
  });

  it("sends any other comment unchanged", () => {
    expect(a2aReviewCommentForRequest("  fine \n")).toBe("  fine \n");
  });
});

describe("a2aReviewSelectedSenderCount", () => {
  const sender = (taskId: string, agentId: string) => ({
    principal: { kind: "user" as const, id: "user-9" },
    environmentId: "env_sender",
    taskId,
    agentId,
  });
  const rows = [
    reviewSummary("r1", { sender: sender("task-1", "agent-1") }),
    reviewSummary("r2", { sender: sender("task-1", "agent-1") }),
    reviewSummary("r3", { sender: sender("task-1", "agent-2") }),
    reviewSummary("r4", { sender: sender("task-2", "agent-1") }),
  ];

  it("counts two messages from one agent once", () => {
    expect(a2aReviewSelectedSenderCount(["r1", "r2"], rows)).toBe(1);
  });

  it("counts distinct agents, and the same agent id in another Task separately", () => {
    expect(a2aReviewSelectedSenderCount(["r1", "r3"], rows)).toBe(2);
    expect(a2aReviewSelectedSenderCount(["r1", "r4"], rows)).toBe(2);
  });

  it("counts only the selected rows", () => {
    expect(a2aReviewSelectedSenderCount([], rows)).toBe(0);
  });
});

describe("a2aReviewCommentLabel", () => {
  it.each([
    [0, "Comment to the sending agent (optional)"],
    [1, "Comment to the sending agent (optional)"],
    [3, "Comment to all 3 sending agents (optional)"],
  ])("labels %i senders", (count, label) => {
    expect(a2aReviewCommentLabel(count)).toBe(label);
  });
});
