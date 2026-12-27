import { describe, expect, it } from "vitest";
import { connectorBindingAllowRequestSchema } from "@traycer/protocol/environment/connector-bot-settings";
import { triggerProposalStampSchema } from "@traycer/protocol/persistence/epic/connector-proposal";

const RULE = {
  catalogueId: "github",
  scopeKey: "repo:traycerai/traycer",
  eventKind: "issue_opened",
  filters: {},
};

const CARD = {
  ...RULE,
  scopeLabel: "traycerai/traycer",
  reason: "Watch comments on this repository.",
};

const CONNECTED = {
  state: "connected",
  installKeys: ["github-install-1", "github-install-2"],
} as const;

const BOT = {
  taskId: "task-1",
  botOwnerKey: "owner-1",
  botChatId: "chat-1",
} as const;

describe("trigger proposal install snapshot", () => {
  it("requires the host-observed snapshot on the stored stamp", () => {
    const stamp = { ...CARD, installSnapshot: CONNECTED, dismissed: false };

    expect(triggerProposalStampSchema.parse(stamp)).toEqual(stamp);
    expect(
      triggerProposalStampSchema.safeParse({
        ...stamp,
        installSnapshot: undefined,
      }).success,
    ).toBe(false);
  });

  it.each([
    ["one line", "  Label it.  ", "Label it."],
    [
      "several lines",
      "Label it.\nThen say which.",
      "Label it.\nThen say which.",
    ],
    ["2,000 characters", "i".repeat(2_000), "i".repeat(2_000)],
    ["2,001 characters", "i".repeat(2_001), null],
    ["nothing", "   ", null],
  ])("judges an instruction of %s", (_name, instruction, kept) => {
    const stamp = triggerProposalStampSchema.safeParse({
      ...CARD,
      instruction,
      installSnapshot: CONNECTED,
      dismissed: false,
    });
    expect(stamp.success ? stamp.data.instruction : null).toBe(kept);
  });

  it("allows only one of the connected installations shown on the card", () => {
    const request = {
      ...BOT,
      proposalRef: "proposal-block-1",
      installKey: "github-install-2",
      installSnapshot: CONNECTED,
      ...RULE,
    };

    expect(connectorBindingAllowRequestSchema.parse(request)).toEqual(request);
    expect(
      connectorBindingAllowRequestSchema.safeParse({
        ...request,
        installKey: "replacement-install",
      }).success,
    ).toBe(false);
    expect(
      connectorBindingAllowRequestSchema.safeParse({
        ...request,
        scopeLabel: "untrusted display text",
        reason: "untrusted tool rationale",
      }).success,
    ).toBe(false);
  });

  it("permits a connection decision from a proposal observed while disconnected", () => {
    const request = {
      ...BOT,
      proposalRef: "proposal-block-2",
      installKey: "newly-connected-install",
      installSnapshot: { state: "disconnected" },
      ...RULE,
    };

    expect(connectorBindingAllowRequestSchema.parse(request)).toEqual(request);
  });

  it("requires a fresh snapshot before allowing a replacement installation", () => {
    const staleRequest = {
      ...BOT,
      proposalRef: "proposal-block-4",
      installKey: "github-install-2",
      installSnapshot: {
        state: "connected",
        installKeys: ["github-install-1"],
      },
      ...RULE,
    };
    const refreshedRequest = {
      ...staleRequest,
      installSnapshot: {
        state: "connected",
        installKeys: ["github-install-2"],
      },
    };

    expect(
      connectorBindingAllowRequestSchema.safeParse(staleRequest).success,
    ).toBe(false);
    expect(connectorBindingAllowRequestSchema.parse(refreshedRequest)).toEqual(
      refreshedRequest,
    );
  });

  it("rejects duplicate connected install keys and an omitted snapshot", () => {
    const request = {
      ...BOT,
      proposalRef: "proposal-block-3",
      installKey: "github-install-1",
      installSnapshot: CONNECTED,
      ...RULE,
    };

    expect(
      connectorBindingAllowRequestSchema.safeParse({
        ...request,
        installSnapshot: {
          state: "connected",
          installKeys: ["github-install-1", "github-install-1"],
        },
      }).success,
    ).toBe(false);
    expect(
      connectorBindingAllowRequestSchema.safeParse({
        ...request,
        installSnapshot: undefined,
      }).success,
    ).toBe(false);
  });
});
