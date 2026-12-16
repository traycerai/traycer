import { describe, expect, it } from "vitest";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import {
  a2aReviewDecideV10,
  a2aReviewListV10,
  a2aReviewReadV10,
} from "@traycer/protocol/host/a2a-review/contracts";
import {
  A2A_REVIEW_QUEUE_MAX_BATCH,
  A2A_REVIEW_QUEUE_MAX_COMMENT_UTF8_BYTES,
  a2aReviewDecideRequestSchema,
  a2aReviewDecideResponseSchema,
  a2aReviewListRequestSchema,
  a2aReviewListResponseSchema,
  a2aReviewReadResponseSchema,
} from "@traycer/protocol/host/a2a-review/schemas";

const ENV = "env_01HZX3K7M8N9P0Q1R2S3T4V5W6";

const decide = (overrides: object) =>
  a2aReviewDecideRequestSchema.safeParse({
    environmentId: ENV,
    reviewIds: ["review-1"],
    decision: "approve",
    comment: null,
    ...overrides,
  });

describe("a2a review queue schemas", () => {
  it.each([
    ["a valid id", ENV, true],
    ["no prefix", "01HZX3K7M8N9P0Q1R2S3T4V5W6", false],
    ["25 characters", "env_01HZX3K7M8N9P0Q1R2S3T4V5W", false],
    ["27 characters", "env_01HZX3K7M8N9P0Q1R2S3T4V5W6X", false],
    ["a letter outside Crockford (U)", "env_01HZX3K7M8N9P0Q1R2S3T4V5WU", false],
    ["lower case", "env_01hzx3k7m8n9p0q1r2s3t4v5w6", false],
  ])("holds the environment id to env_ and a ULID: %s", (_name, id, ok) => {
    expect(
      a2aReviewListRequestSchema.safeParse({
        environmentId: id,
        afterReviewId: null,
        limit: 20,
      }).success,
    ).toBe(ok);
  });

  describe("the decide comment", () => {
    it("accepts null", () => {
      expect(decide({ comment: null }).success).toBe(true);
    });

    it("counts UTF-8 bytes, not characters", () => {
      const atLimit = "é".repeat(A2A_REVIEW_QUEUE_MAX_COMMENT_UTF8_BYTES / 2);
      expect(decide({ comment: atLimit }).success).toBe(true);
      // 4097 bytes in only 2049 characters.
      expect(decide({ comment: `${atLimit}x` }).success).toBe(false);
    });

    it("refuses an empty comment", () => {
      expect(decide({ comment: "" }).success).toBe(false);
    });
  });

  it("holds reviewIds to 1..100", () => {
    const ids = (count: number) =>
      Array.from({ length: count }, (_, index) => `review-${index}`);
    expect(decide({ reviewIds: ids(0) }).success).toBe(false);
    expect(decide({ reviewIds: ids(1) }).success).toBe(true);
    expect(decide({ reviewIds: ids(A2A_REVIEW_QUEUE_MAX_BATCH) }).success).toBe(
      true,
    );
    expect(
      decide({ reviewIds: ids(A2A_REVIEW_QUEUE_MAX_BATCH + 1) }).success,
    ).toBe(false);
  });

  describe("the response unions", () => {
    it.each([
      [
        "list",
        a2aReviewListResponseSchema,
        { environmentId: ENV, pendingCount: 0, reviews: [] },
      ],
      [
        "read",
        a2aReviewReadResponseSchema,
        { environmentId: ENV, reviews: [] },
      ],
      [
        "decide",
        a2aReviewDecideResponseSchema,
        { environmentId: ENV, results: [] },
      ],
    ] as const)("%s accepts ok and each refusal", (_name, schema, ok) => {
      expect(schema.safeParse({ status: "ok", ...ok }).success).toBe(true);
      for (const reason of ["not_admin", "not_personal_host"]) {
        expect(schema.safeParse({ status: "refused", reason }).success).toBe(
          true,
        );
      }
    });

    it.each([
      ["an unknown status", { status: "maybe" }],
      ["an unknown reason", { status: "refused", reason: "not_allowed" }],
    ])("rejects %s", (_name, body) => {
      expect(a2aReviewListResponseSchema.safeParse(body).success).toBe(false);
      expect(a2aReviewReadResponseSchema.safeParse(body).success).toBe(false);
      expect(a2aReviewDecideResponseSchema.safeParse(body).success).toBe(false);
    });
  });

  it("registers the three methods at 1.0, off the released floor, with unsupported degrade", () => {
    expect(() =>
      validateVersionedRpcRegistry({
        "a2aReview.list": hostRpcRegistry["a2aReview.list"],
        "a2aReview.read": hostRpcRegistry["a2aReview.read"],
        "a2aReview.decide": hostRpcRegistry["a2aReview.decide"],
      }),
    ).not.toThrow();

    for (const [method, contract] of [
      ["a2aReview.list", a2aReviewListV10],
      ["a2aReview.read", a2aReviewReadV10],
      ["a2aReview.decide", a2aReviewDecideV10],
    ] as const) {
      expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
      const entry = hostRpcRegistry[method];
      expect(entry.degrade).toEqual({ kind: "unsupported" });
      expect(entry[1].latestMinor).toBe(0);
      expect(entry[1].versions[0].contract).toBe(contract);
      expect(contract.schemaVersion).toEqual({ major: 1, minor: 0 });
    }
  });
});
