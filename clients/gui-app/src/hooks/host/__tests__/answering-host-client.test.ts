import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import {
  NO_SERVING_PEER_DECISION,
  settleProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  buildEnvironmentClient,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import * as serving from "@/lib/host/app-serving-decision";
import { useAnsweringHostClient } from "@/hooks/host/use-pool-tier";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

for (const method of ["epic.listTasks", "organization.history"] as const) {
  it(`follows the answering peer for ${method} independently of the caller's row`, () => {
    settleProcessHostRpcTierPlan(poolEntry);
    const { spine, hosts } = buildEnvironmentClient({
      hostId: "peer",
      handlers: {},
    });
    hosts.set(poolEntry.hostId, poolEntry);
    const caller = spine.createRequesterForHostId("caller");
    const decision = vi
      .spyOn(serving, "useAppServingDecision")
      .mockReturnValue(NO_SERVING_PEER_DECISION);
    const { result, rerender } = renderHook(() =>
      useAnsweringHostClient(caller, method),
    );
    expect(caller.getActiveHostId()).toBeNull();
    expect(result.current?.getActiveHostId()).toBe(poolEntry.hostId);
    hosts.set("caller", hostEntryFixture("caller"));
    rerender();
    expect(caller.getActiveHostId()).toBe("caller");
    expect(result.current?.getActiveHostId()).toBe(poolEntry.hostId);
    decision.mockReturnValue({
      servingPeer: hostEntryFixture("peer"),
      servingPeerEnvironmentId: null,
      servingPeerMethods: new Set([method]),
    });
    rerender();
    expect(result.current?.getActiveHostId()).toBe("peer");
    decision.mockReturnValue(NO_SERVING_PEER_DECISION);
    rerender();
    expect(result.current?.getActiveHostId()).toBe(poolEntry.hostId);
  });
}
