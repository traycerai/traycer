import { describe, expect, it } from "vitest";
import {
  chatSubscribeV161,
  chatSubscribeV162,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  chatNextStepOfferSchema,
  chatNextStepOutcomeSchema,
  chatNextStepSelectionSchema,
} from "@traycer/protocol/host/agent/gui/chat-next-steps";

const identity = {
  hasBinaryPayload: false,
  epicId: "epic-1",
  chatId: "chat-1",
} as const;

const send = {
  ...identity,
  kind: "send",
  clientActionId: "action-1",
  messageId: "message-1",
  content: { type: "doc", content: [] },
  sender: { type: "user", userId: "user-1" },
  settings: {
    harnessId: "codex",
    model: "gpt-5-codex",
    permissionMode: "supervised",
    reasoningEffort: null,
    agentMode: "epic",
  },
  accountContext: { type: "PERSONAL" },
};

describe("chat.subscribe next steps", () => {
  it("rejects empty offers and invalid selections, and requires the chosen index in a used outcome", () => {
    expect(
      chatNextStepOfferSchema.safeParse({ id: "block-1", steps: [] }).success,
    ).toBe(false);
    expect(
      chatNextStepSelectionSchema.safeParse({ id: "block-1", stepIndex: -1 })
        .success,
    ).toBe(false);
    expect(
      chatNextStepSelectionSchema.safeParse({ id: "block-1", stepIndex: 3 })
        .success,
    ).toBe(false);
    expect(
      chatNextStepOutcomeSchema.safeParse({
        id: "block-1",
        at: 10,
        outcome: "used",
      }).success,
    ).toBe(false);
  });

  it.each([
    ["replaced", undefined],
    ["takenBack", undefined],
    ["dismissed", undefined],
    ["used", 1],
  ] as const)(
    "carries the %s outcome with the next live set",
    (outcome, stepIndex) => {
      const frame = {
        ...identity,
        kind: "nextStepsChanged",
        liveNextSteps: { id: "block-2", steps: ["Continue"] },
        ended: {
          id: "block-1",
          at: 10,
          outcome,
          ...(stepIndex === undefined ? {} : { stepIndex }),
        },
      };

      expect(chatSubscribeV162.serverFrameSchema.parse(frame)).toEqual(frame);
      expect(chatSubscribeV161.serverFrameSchema.safeParse(frame).success).toBe(
        false,
      );
    },
  );

  it("carries the chosen set and step on an ordinary send, but not on the old line", () => {
    const chosen = { ...send, nextStep: { id: "block-1", stepIndex: 1 } };

    const ordinary = chatSubscribeV162.clientFrameSchema.parse(send);
    expect(chatSubscribeV162.clientFrameSchema.parse(chosen)).toEqual({
      ...ordinary,
      nextStep: chosen.nextStep,
    });
    expect(chatSubscribeV161.clientFrameSchema.parse(chosen)).toEqual(
      chatSubscribeV161.clientFrameSchema.parse(send),
    );
  });

  it("accepts a dismiss action only on the new line", () => {
    const frame = {
      ...identity,
      kind: "dismissNextSteps",
      clientActionId: "action-dismiss",
      setId: "block-1",
    };

    expect(chatSubscribeV162.clientFrameSchema.parse(frame)).toEqual(frame);
    expect(chatSubscribeV161.clientFrameSchema.safeParse(frame).success).toBe(
      false,
    );
  });
});
