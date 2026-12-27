import { describe, expect, it } from "vitest";
import {
  chatTriggerProposalUpgradeV10ToV11,
  chatTriggerProposalV10,
  chatTriggerProposalV11,
  chatTriggerProposalV12,
  projectChatTriggerProposalResponseToV10,
  type ChatTriggerProposalResponse,
} from "@traycer/protocol/host/chat/trigger-proposal";

const request = {
  epicId: "epic-1",
  chatId: "chat-1",
  blockId: "block-1",
} as const;

const webhookAnswer: ChatTriggerProposalResponse = {
  kind: "webhook",
  webhook: {
    kind: "ask",
    bindingId: "0f8fad5b-d9cb-469f-a165-70867728950e",
    name: "Deploys",
    instruction: "Say what shipped.",
    receiverChatId: null,
    state: "done",
    reason: null,
  },
};

const proposalAnswer: ChatTriggerProposalResponse = {
  kind: "proposal",
  proposal: {
    catalogueId: "sentry",
    scopeKey: "project:checkout-web",
    scopeLabel: "checkout-web",
    eventKind: "issue.created",
    filters: {},
    reason: "Find fatal checkout errors.",
    installSnapshot: { state: "connected", installKeys: ["install-1"] },
    dismissed: true,
  },
};

describe("chat.triggerProposal 1.0 and 1.1", () => {
  it("takes allowed on 1.1 only", () => {
    const allowed = { ...request, action: "allowed" };

    expect(chatTriggerProposalV11.requestSchema.parse(allowed)).toEqual(
      allowed,
    );
    expect(
      chatTriggerProposalV10.requestSchema.safeParse(allowed).success,
    ).toBe(false);
  });

  it("keeps a 1.0 request as it was on upgrade", () => {
    const dismiss = { ...request, action: "dismiss" } as const;

    expect(chatTriggerProposalUpgradeV10ToV11.upgradeRequest(dismiss)).toEqual(
      dismiss,
    );
  });

  it("answers a 1.0 caller not-proposal for a webhook, and the rest unchanged", () => {
    const notAllowed: ChatTriggerProposalResponse = {
      kind: "error",
      code: "not-allowed",
    };

    expect(projectChatTriggerProposalResponseToV10(webhookAnswer)).toEqual({
      kind: "error",
      code: "not-proposal",
    });
    for (const answer of [proposalAnswer, notAllowed]) {
      expect(
        chatTriggerProposalV10.responseSchema.parse(
          projectChatTriggerProposalResponseToV10(answer),
        ),
      ).toEqual(answer);
    }
  });
});

describe("chat.triggerProposal reopen", () => {
  it("only lets a 1.2 caller reopen a dismissed proposal", () => {
    const reopen = { ...request, action: "reopen" };

    expect(chatTriggerProposalV11.requestSchema.safeParse(reopen).success).toBe(
      false,
    );
    expect(chatTriggerProposalV12.requestSchema.parse(reopen)).toEqual(reopen);
  });
});
