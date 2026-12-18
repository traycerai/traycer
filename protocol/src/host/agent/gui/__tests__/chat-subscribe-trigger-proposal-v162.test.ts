import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  chatSubscribeV161,
  chatSubscribeV162,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  projectChatServerFrameForVersion,
  type ProjectedChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/chat-frame-compat";
import { selectStreamSubscribeVersion } from "@traycer/protocol/host-transport/remote/stream-codec";
import type { TriggerProposalStamp } from "@traycer/protocol/persistence/epic/connector-proposal";
import { z } from "zod";

const STAMP: TriggerProposalStamp = {
  catalogueId: "sentry",
  scopeKey: "project:checkout-web",
  scopeLabel: "checkout-web",
  eventKind: "issue.created",
  filters: { levels: ["fatal"] },
  reason: "Find fatal checkout errors.",
  installSnapshot: { state: "connected", installKeys: ["install-1"] },
  dismissed: false,
};

const LIVE_COMPLETION: ProjectedChatSubscribeServerFrame = {
  kind: "blockDelta",
  hasBinaryPayload: false,
  epicId: "task-1",
  chatId: "chat-1",
  event: {
    type: "tool_call.completed",
    blockId: "proposal-1",
    timestamp: 10,
    toolName: "traycer_propose_trigger",
    agentMessageSend: null,
    imageResults: [],
    triggerProposal: STAMP,
  },
};

function eventOf(frame: ProjectedChatSubscribeServerFrame) {
  if (frame.kind !== "blockDelta") throw new Error("expected a block delta");
  return z.record(z.string(), z.unknown()).parse(frame.event);
}

describe("chat.subscribe@1.62 trigger proposal activation", () => {
  const line = hostStreamRpcRegistry["chat.subscribe"][1];

  it("keeps skill changes at 1.61 and adds trigger proposals at 1.62", () => {
    expect(line.latestMinor).toBe(63);
    expect(line.versions[61].contract).toBe(chatSubscribeV161);
    expect(line.versions[62].contract).toBe(chatSubscribeV162);
    expect(chatSubscribeV161.schemaVersion).toEqual({ major: 1, minor: 61 });
    expect(chatSubscribeV162.schemaVersion).toEqual({ major: 1, minor: 62 });
  });

  it("negotiates the trigger-aware peer and projects the stamp away for 1.61", () => {
    const negotiated = selectStreamSubscribeVersion(
      { major: 1, minor: line.latestMinor },
      chatSubscribeV162.schemaVersion,
    );
    expect(negotiated).toEqual({ major: 1, minor: 62 });

    const old = projectChatServerFrameForVersion(LIVE_COMPLETION, {
      major: 1,
      minor: 61,
    });
    expect(Object.hasOwn(eventOf(old), "triggerProposal")).toBe(false);
    expect(chatSubscribeV161.serverFrameSchema.parse(old)).toMatchObject({
      event: { blockId: "proposal-1" },
    });

    const current = projectChatServerFrameForVersion(
      LIVE_COMPLETION,
      negotiated,
    );
    expect(eventOf(current).triggerProposal).toEqual(STAMP);
    expect(chatSubscribeV162.serverFrameSchema.parse(current)).toMatchObject({
      event: { triggerProposal: STAMP },
    });
  });
});
