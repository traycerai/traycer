import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/registry";

const contract =
  hostRpcRegistry["agent.resolveReference"][1].versions[0]?.contract;
if (contract === undefined) throw new Error("agent.resolveReference@1.0");

const AGENT = {
  identity: { taskId: "task-1", chatId: "chat-1", ownerUserId: "owner-1" },
  ownerHostId: "host-1",
  publicId: "agt-public-1",
  title: "Fix the build",
} as const;

describe("agent.resolveReference@1.0", () => {
  it("requires a task id and bounds the text to 1..36 characters", () => {
    const request = contract.requestSchema;
    expect(request.safeParse({ taskId: "task-1", text: "a" }).success).toBe(
      true,
    );
    expect(
      request.safeParse({ taskId: "task-1", text: "a".repeat(36) }).success,
    ).toBe(true);
    expect(request.safeParse({ text: "a" }).success).toBe(false);
    expect(request.safeParse({ taskId: "", text: "a" }).success).toBe(false);
    expect(request.safeParse({ taskId: "task-1", text: "" }).success).toBe(
      false,
    );
    expect(
      request.safeParse({ taskId: "task-1", text: "a".repeat(37) }).success,
    ).toBe(false);
  });

  it("keeps an agent answer without a public id distinct from a none answer", () => {
    const response = contract.responseSchema;
    const noPublicId = response.parse({
      result: { match: "agent", agent: { ...AGENT, publicId: null } },
    });
    const none = response.parse({ result: { match: "none" } });

    expect(noPublicId.result.match).toBe("agent");
    if (noPublicId.result.match !== "agent") throw new Error("expected agent");
    expect(noPublicId.result.agent.publicId).toBeNull();
    expect(none).toEqual({ result: { match: "none" } });
  });

  it("refuses the retired exact-public arm and the retired agent fields", () => {
    const response = contract.responseSchema;
    expect(
      response.safeParse({ result: { match: "exact-public", agent: AGENT } })
        .success,
    ).toBe(false);
    const stripped = response.parse({
      result: {
        match: "agent",
        agent: { ...AGENT, tenantKind: "chat", cloudConfirmed: true },
      },
    });
    if (stripped.result.match !== "agent") throw new Error("expected agent");
    expect(Object.hasOwn(stripped.result.agent, "tenantKind")).toBe(false);
    expect(Object.hasOwn(stripped.result.agent, "cloudConfirmed")).toBe(false);
  });
});
