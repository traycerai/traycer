import { describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import { dispatchEpicLaneUnary } from "../epic-lane-unary-dispatch";

async function outcomeOfRejection(failure: Error) {
  const requester = new HostClient<typeof hostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => undefined },
    messenger: new MockHostMessenger<typeof hostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-77",
      handlers: {},
    }),
  });
  vi.spyOn(requester, "request").mockRejectedValue(failure);
  return dispatchEpicLaneUnary(
    { epicId: "epic-1", requester: () => requester },
    { kind: "retry-migration" },
  );
}

describe("dispatchEpicLaneUnary's reason", () => {
  it("names a host's error by its labels and length, never its text", async () => {
    const message = "could not open the secret plan for the launch";
    const failure = new HostRpcError({
      code: "RPC_ERROR",
      message,
      requestId: "req-77",
      method: "epic.retryMigration",
      fatalDetails: null,
    });

    await expect(outcomeOfRejection(failure)).resolves.toEqual({
      ok: false,
      reason: `code=RPC_ERROR method=epic.retryMigration requestId=req-77 <${message.length} chars>`,
    });
  });

  it("keeps an ordinary error's message", async () => {
    await expect(
      outcomeOfRejection(new Error("the disk is full")),
    ).resolves.toEqual({ ok: false, reason: "the disk is full" });
  });
});
