import { describe, expect, it } from "vitest";
import { parseSelectionAttachRequest } from "../selection-authority-contract";

describe("attach lifecycle evidence at the raw boundary", () => {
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
