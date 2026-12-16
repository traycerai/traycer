import type {
  A2aReviewDecision,
  A2aReviewSummary,
} from "@traycer/protocol/host/a2a-review/schemas";

export const REVIEW_ENVIRONMENT_ID = "env_01HZX3K7M8N9P0Q1R2S3T4V5W6";

/** A pending held message; `reviewId` and the overrides name what a test varies. */
export function reviewSummary(
  reviewId: string,
  overrides: Partial<A2aReviewSummary>,
): A2aReviewSummary {
  return {
    reviewId,
    sender: {
      principal: { kind: "user", id: `user-${reviewId}` },
      environmentId: "env_sender",
      taskId: `task-${reviewId}`,
      agentId: `agent-${reviewId}`,
    },
    target: { taskId: "task-bot", botId: `bot-${reviewId}`, hostId: "host-b" },
    state: "pending",
    reviewReason: "review_required",
    reviewNote: null,
    decision: null,
    withheldReason: null,
    createdAt: 1_000,
    ...overrides,
  };
}

export function earlierDecision(
  overrides: Partial<A2aReviewDecision>,
): A2aReviewDecision {
  return {
    decision: "approve",
    source: "admin",
    byCaller: false,
    comment: null,
    decidedAt: 2_000,
    ...overrides,
  };
}
