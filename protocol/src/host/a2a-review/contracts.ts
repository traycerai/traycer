import { defineRpcContract } from "@traycer/protocol/framework/index";
import {
  a2aReviewDecideRequestSchema,
  a2aReviewDecideResponseSchema,
  a2aReviewListRequestSchema,
  a2aReviewListResponseSchema,
  a2aReviewReadRequestSchema,
  a2aReviewReadResponseSchema,
  a2aReviewScreeningStatusRequestSchema,
  a2aReviewScreeningStatusResponseSchema,
} from "@traycer/protocol/host/a2a-review/schemas";

/**
 * A team environment's review queue (`./schemas`). Registered off the released
 * floor with `degrade: { kind: "unsupported" }`: a host that predates the queue
 * does not advertise these methods, and the client offers no queue.
 */
export const a2aReviewListV10 = defineRpcContract({
  method: "a2aReview.list",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: a2aReviewListRequestSchema,
  responseSchema: a2aReviewListResponseSchema,
});

export const a2aReviewReadV10 = defineRpcContract({
  method: "a2aReview.read",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: a2aReviewReadRequestSchema,
  responseSchema: a2aReviewReadResponseSchema,
});

export const a2aReviewDecideV10 = defineRpcContract({
  method: "a2aReview.decide",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: a2aReviewDecideRequestSchema,
  responseSchema: a2aReviewDecideResponseSchema,
});

export const a2aReviewScreeningStatusV10 = defineRpcContract({
  method: "a2aReview.screening.status",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: a2aReviewScreeningStatusRequestSchema,
  responseSchema: a2aReviewScreeningStatusResponseSchema,
});
