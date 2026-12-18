import { describe, expect, it } from "vitest";
import { personSend } from "@/components/courier/__tests__/courier-person-send-fixture";
import {
  finishedCleanly,
  isPersonSend,
} from "@/components/courier/person-send";

describe("person-directed sends", () => {
  it("does not treat an errored send with a null error as clean", () => {
    const send = {
      ...personSend("send-error", "Not delivered.", 1),
      status: "errored",
    };

    expect(finishedCleanly(send)).toBe(false);
  });

  it("does not treat a completed send to another agent as a person send", () => {
    const send = personSend("send-agent", "For the worker.", 1);
    if (send.agentMessageSend === null) {
      throw new Error("expected recipient details");
    }
    const toAgent = {
      ...send,
      agentMessageSend: {
        ...send.agentMessageSend,
        receiverAgentId: "agent-worker",
      },
    };

    expect(finishedCleanly(toAgent)).toBe(true);
    expect(isPersonSend(toAgent)).toBe(false);
  });
});
