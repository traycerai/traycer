import { describe, expect, it } from "vitest";
import { classifyCloudStreamClose } from "@/lib/comm-graph/comm-graph-cloud-stream-opener";

describe("classifyCloudStreamClose", () => {
  it("treats a remote stream compatibility failure as unsupported", () => {
    expect(
      classifyCloudStreamClose("unknown", {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "INCOMPATIBLE",
          reason: "method is not compatible",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      }),
    ).toBe("unsupported");
  });

  it("keeps a remote transport failure unreachable", () => {
    expect(
      classifyCloudStreamClose("unknown", {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "UNAUTHORIZED",
          reason: "authorization failed",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      }),
    ).toBe("unreachable");
  });

  it("keeps a close that is no fatal error unreachable", () => {
    expect(classifyCloudStreamClose("unknown", { kind: "caller" })).toBe(
      "unreachable",
    );
  });

  it.each([
    { from: "the cloud", doorReason: undefined, status: "denied" },
    {
      from: "the host's door",
      doorReason: "not_admitted",
      status: "unreachable",
    },
  ])("reads a FORBIDDEN from $from as $status", ({ doorReason, status }) => {
    expect(
      classifyCloudStreamClose("unknown", {
        kind: "fatalError",
        signInVerdict: null,
        details: {
          code: "FORBIDDEN",
          reason: "not allowed",
          incompatibleMethods: null,
          upgradeGuidance: null,
          doorReason,
        },
      }),
    ).toBe(status);
  });
});
