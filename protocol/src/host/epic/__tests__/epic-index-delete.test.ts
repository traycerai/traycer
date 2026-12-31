import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";

const entry = hostRpcRegistry["epic.index.deleteSubtree"];
const { requestSchema, responseSchema } = entry[1].versions[0].contract;

const request = {
  epicId: "e",
  artifactId: "a",
  subtreeToken: "token",
  actionId: "action-1",
} as const;

const descendantsByKind = {
  spec: 1,
  ticket: 0,
  story: 0,
  review: 0,
  html: 0,
  canvas: 0,
  file: 2,
} as const;

describe("epic.index.deleteSubtree", () => {
  it("resolves through the host registry at 1.0, unsupported on an older peer and off the released floor", () => {
    expect(entry[1].latestMinor).toBe(0);
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(
      "epic.index.deleteSubtree",
    );
  });

  it("takes a request naming its subtree token and its action", () => {
    expect(requestSchema.safeParse(request).success).toBe(true);
  });

  it("refuses a request without a subtree token, or with an empty one", () => {
    const { subtreeToken: _token, ...withoutToken } = request;
    expect(requestSchema.safeParse(withoutToken).success).toBe(false);
    expect(
      requestSchema.safeParse({ ...request, subtreeToken: "" }).success,
    ).toBe(false);
  });

  it("takes an action id of 1 to 64 characters", () => {
    const withAction = (actionId: string) =>
      requestSchema.safeParse({ ...request, actionId }).success;
    expect(withAction("a".repeat(64))).toBe(true);
    expect(withAction("")).toBe(false);
    expect(withAction("a".repeat(65))).toBe(false);
  });

  it("answers by outcome, each of the five", () => {
    for (const answer of [
      { outcome: "deleted", descendantsByKind },
      { outcome: "changed" },
      { outcome: "notLive" },
      { outcome: "withheld" },
      { outcome: "pending" },
    ]) {
      expect(responseSchema.safeParse(answer).success).toBe(true);
    }
  });

  it("refuses a deleted answer that counts no descendants, and an outcome it does not name", () => {
    expect(responseSchema.safeParse({ outcome: "deleted" }).success).toBe(
      false,
    );
    expect(responseSchema.safeParse({ outcome: "refused" }).success).toBe(
      false,
    );
  });
});
