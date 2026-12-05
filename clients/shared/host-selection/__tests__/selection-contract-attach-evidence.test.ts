import { describe, expect, it } from "vitest";
import {
  parseSelectionAttachRequest,
  parseSelectionLifecycleReceipt,
} from "../selection-authority-contract";

describe("attach lifecycle evidence at the raw boundary", () => {
  it("accepts a lifecycle receipt only with the named lease frame", () => {
    const receipt = {
      kind: "lifecycle-result",
      revokedAtLeaseRevision: 7,
      events: [
        {
          kind: "leases",
          event: {
            revision: 7,
            change: [
              { hostId: "a", status: "dead", dead: { reason: "offline" } },
            ],
          },
        },
      ],
    };
    expect(parseSelectionLifecycleReceipt(receipt)).toEqual(receipt);
    expect(
      parseSelectionLifecycleReceipt({ ...receipt, revokedAtLeaseRevision: 8 }),
    ).toBeUndefined();
    expect(parseSelectionLifecycleReceipt(undefined)).toBeUndefined();
    expect(
      parseSelectionLifecycleReceipt({
        ...receipt,
        events: [{ kind: "leases", event: { revision: "bad", change: [] } }],
      }),
    ).toBeUndefined();
  });
  it("accepts only valid stops and restart intents, preserving their order", () => {
    const finalStop = {
      kind: "final-stop",
      hostId: "a",
      hostInstanceId: "instance",
      at: 1,
    };
    const restart = {
      kind: "restart-intent",
      hostId: "b",
      tombstoneId: "restart",
      expiresAt: null,
      at: 2,
    };
    expect(
      parseSelectionAttachRequest({
        attachSeq: 1,
        callerContractVersion: 1,
        liveSessions: [],
        retainedEvidence: [
          finalStop,
          { ...finalStop, hostInstanceId: null },
          {
            kind: "dial",
            hostId: "a",
            attemptId: "attempt",
            outcome: "success",
            at: 1,
          },
          restart,
        ],
      }),
    ).toEqual({
      attachSeq: 1,
      callerContractVersion: 1,
      liveSessions: [],
      retainedEvidence: [finalStop, restart],
    });
  });

  it("accepts old attach requests without retained evidence", () => {
    expect(
      parseSelectionAttachRequest({
        attachSeq: 1,
        callerContractVersion: 1,
        liveSessions: [],
      }),
    ).toEqual({ attachSeq: 1, callerContractVersion: 1, liveSessions: [] });
  });
});
