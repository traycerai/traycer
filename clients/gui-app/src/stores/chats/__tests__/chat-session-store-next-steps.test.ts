import { describe, expect, it } from "vitest";
import { CONTENT, SETTINGS } from "./reaction-store-harness";
import {
  OWNER_ACCESS,
  openRequestSession,
  REQUEST_IDS,
  seatRequests,
} from "./request-test-support";

describe("chat session next steps", () => {
  it("applies live changes and sends a dismiss only for the current offer", () => {
    const session = openRequestSession(true);
    try {
      seatRequests(session, OWNER_ACCESS, []);
      const receive = session.callbacks().onNextStepsChanged;
      if (receive === undefined) throw new Error("no next-steps callback");
      const first = { id: "offer-1", steps: ["Go"] };
      const second = { id: "offer-2", steps: ["Wait"] };
      receive({
        kind: "nextStepsChanged",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        liveNextSteps: first,
        ended: null,
      });
      expect(session.handle.store.getState().liveNextSteps).toEqual(first);
      const ended = { id: first.id, at: 5, outcome: "replaced" } as const;
      receive({
        kind: "nextStepsChanged",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        liveNextSteps: second,
        ended,
      });
      expect(session.handle.store.getState().liveNextSteps).toEqual(second);
      expect(
        session.handle.store.getState().nextStepOutcomes[first.id],
      ).toEqual(ended);
      expect(
        session.handle.store.getState().dismissNextSteps(first.id),
      ).toBeNull();
      expect(
        session.handle.store.getState().dismissNextSteps(second.id),
      ).not.toBeNull();
      expect(session.sent.at(-1)).toMatchObject({
        kind: "dismissNextSteps",
        setId: second.id,
      });
      receive({
        kind: "nextStepsChanged",
        hasBinaryPayload: false,
        ...REQUEST_IDS,
        liveNextSteps: null,
        ended: { id: second.id, at: 6, outcome: "dismissed" },
      });
      expect(session.handle.store.getState().liveNextSteps).toBeNull();
    } finally {
      session.handle.dispose();
    }
  });

  it("sends a selected step on the ordinary message action", () => {
    const session = openRequestSession(true);
    try {
      seatRequests(session, OWNER_ACCESS, []);
      const selection = { id: "offer-1", stepIndex: 1 };
      const action = session.handle.store.getState().sendMessage({
        content: CONTENT,
        sender: { type: "user", userId: REQUEST_IDS.userId },
        settings: SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: null,
        nextStep: selection,
      });
      expect(action).not.toBeNull();
      expect(session.sent.at(-1)).toMatchObject({
        kind: "send",
        content: CONTENT,
        nextStep: selection,
      });
    } finally {
      session.handle.dispose();
    }
  });
});
