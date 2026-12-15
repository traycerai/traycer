import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublishedProcessIdentityVerdict } from "../process-identity";
import { isPublishedHostEndpointReachable } from "../host-endpoint-reachability";

// The identity read is a CHILD PROCESS (`ps`, or `tasklist` and PowerShell), so
// it is observed at the seam the module reads it through.
const identity = vi.hoisted(() => ({
  getPublishedProcessIdentityVerdict: vi.fn(),
}));

vi.mock("../process-identity", () => ({
  getPublishedProcessIdentityVerdict:
    identity.getPublishedProcessIdentityVerdict,
}));

const HOST_URL = "ws://127.0.0.1:4917/rpc";
const PID = 4242;

beforeEach(() => {
  identity.getPublishedProcessIdentityVerdict.mockReset();
});

describe("isPublishedHostEndpointReachable", () => {
  it("is false for an endpoint that does not answer, without reading the process identity", async () => {
    identity.getPublishedProcessIdentityVerdict.mockResolvedValue("current");

    const reachable = await isPublishedHostEndpointReachable(
      HOST_URL,
      PID,
      null,
      () => Promise.resolve(false),
    );

    expect(reachable).toBe(false);
    expect(identity.getPublishedProcessIdentityVerdict).not.toHaveBeenCalled();
  });

  it.each<{
    verdict: PublishedProcessIdentityVerdict;
    reachable: boolean;
  }>([
    { verdict: "current", reachable: true },
    { verdict: "indeterminate", reachable: true },
    { verdict: "dead", reachable: false },
    { verdict: "mismatch", reachable: false },
  ])(
    "reads the process identity once for an endpoint that answers, and a $verdict identity makes it $reachable",
    async ({ verdict, reachable }) => {
      identity.getPublishedProcessIdentityVerdict.mockResolvedValue(verdict);

      const result = await isPublishedHostEndpointReachable(
        HOST_URL,
        PID,
        null,
        () => Promise.resolve(true),
      );

      expect(result).toBe(reachable);
      expect(
        identity.getPublishedProcessIdentityVerdict,
      ).toHaveBeenCalledOnce();
      expect(identity.getPublishedProcessIdentityVerdict).toHaveBeenCalledWith(
        PID,
        null,
      );
    },
  );
});
