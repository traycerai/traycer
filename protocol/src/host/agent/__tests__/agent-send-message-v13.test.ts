import { describe, expect, it } from "vitest";
import { upgradeResponseToVersion } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  agentSendMessageUpgradeV12ToV13,
  agentSendMessageV10,
  agentSendMessageV12,
  agentSendMessageV13,
} from "@traycer/protocol/host/agent/contracts";
import {
  sendAgentMessageResponseSchema,
  sendAgentMessageResponseSchemaV10,
} from "@traycer/protocol/host/agent/shared";

const V12 = { major: 1, minor: 2 } as const;
const V13 = { major: 1, minor: 3 } as const;

describe("agent.sendMessage@1.3 screening", () => {
  it("registers 1.3 as the latest minor over the frozen 1.0-1.2 responses", () => {
    const line = hostRpcRegistry["agent.sendMessage"][1];

    expect(line.latestMinor).toBe(3);
    expect(agentSendMessageV13.responseSchema).toBe(
      sendAgentMessageResponseSchema,
    );
    for (const frozen of [agentSendMessageV10, agentSendMessageV12]) {
      expect(frozen.responseSchema).toBe(sendAgentMessageResponseSchemaV10);
    }
  });

  it("upgrades a 1.2 response by filling screening null and keeping the responseId", () => {
    const reply = agentSendMessageV12.responseSchema.parse({
      responseId: "response-1",
    });

    expect(agentSendMessageUpgradeV12ToV13.upgradeResponse(reply)).toEqual({
      responseId: "response-1",
      screening: null,
    });
    expect(
      upgradeResponseToVersion(
        hostRpcRegistry["agent.sendMessage"],
        V12,
        V13,
        reply,
      ),
    ).toEqual({ responseId: "response-1", screening: null });
  });

  it("the head parses an older host's upgraded answer", () => {
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["agent.sendMessage"],
      V12,
      V13,
      agentSendMessageV12.responseSchema.parse({ responseId: null }),
    );

    expect(agentSendMessageV13.responseSchema.parse(upgraded)).toEqual({
      responseId: null,
      screening: null,
    });
  });

  it("the head refuses an answer with no screening key where it is parsed strictly, as an unupgraded 1.2 body is", () => {
    expect(() =>
      sendAgentMessageResponseSchema.parse({ responseId: "response-1" }),
    ).toThrow();
  });

  it.each(["pending", "decided"] as const)(
    "the head keeps a %s screening, and the frozen schema strips it",
    (status) => {
      const held = {
        responseId: null,
        screening: {
          reviewId: "review-1",
          status,
          decisionAfterConversion: false,
        },
      };

      expect(sendAgentMessageResponseSchema.parse(held)).toEqual(held);
      expect(sendAgentMessageResponseSchemaV10.parse(held)).toEqual({
        responseId: null,
      });
    },
  );

  it.each([
    [
      "an unknown status",
      { reviewId: "review-1", status: "maybe", decisionAfterConversion: false },
    ],
    [
      "an empty review id",
      { reviewId: "", status: "pending", decisionAfterConversion: false },
    ],
  ])("the head refuses a screening with %s", (_name, screening) => {
    expect(() =>
      sendAgentMessageResponseSchema.parse({ responseId: null, screening }),
    ).toThrow();
  });
});
