import { describe, expect, it } from "vitest";
import type { SandboxMember } from "@traycer/protocol/host/sandbox-control";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  groupHostOptions,
  isHostOptionSelectable,
} from "@/components/settings/host-scope/host-option-model";
import { buildHostScopeOptions } from "@/components/settings/host-scope/host-scope-model";
import { hostLeaseFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  sandboxHostEntryFixture,
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const ME: SandboxMember = { userId: "user-me", displayName: "Me" };

describe("groupHostOptions for a removed sandbox", () => {
  it("drops a removed lease with cached sleeping state despite keeping the row selected", () => {
    const removedHostId = "removed-sandbox";
    const item = {
      ...sandboxHostListItemFixture(removedHostId, "stopped", false),
      owner: { kind: "user" as const, id: ME.userId },
    };
    const [removed] = buildHostScopeOptions({
      leases: [hostLeaseFixture(removedHostId, { reason: "removed" })],
      authorityAttached: true,
      directory: [sandboxHostEntryFixture(removedHostId, "stopped", false)],
      registry: [item],
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => false,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: [
        sandboxSummaryFixture({
          hostId: removedHostId,
          state: "stopped",
          createdBy: null,
          wakePayer: null,
          keptBy: ME,
        }),
      ],
      sandboxListFailed: false,
      nowMs: 0,
    });

    const groups = groupHostOptions([removed], false, removedHostId);

    expect(removed.health.state).toBe("removed");
    expect(groups.sandboxes).toEqual([]);
    expect(
      isHostOptionSelectable(removed, "pin", AVAILABLE_HOST_ROW_SURFACE_STATE),
    ).toBe(false);
  });
});
