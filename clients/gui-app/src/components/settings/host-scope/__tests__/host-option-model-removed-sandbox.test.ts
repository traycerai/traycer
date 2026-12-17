import { describe, expect, it } from "vitest";
import type { SandboxMember } from "@traycer/protocol/host/sandbox-control";
import {
  AVAILABLE_HOST_ROW_SURFACE_STATE,
  groupHostOptions,
  hostOptionPickerGroup,
  isHostOptionSelectable,
} from "@/components/settings/host-scope/host-option-model";
import { buildHostScopeOptions } from "@/components/settings/host-scope/host-scope-model";
import { hostLeaseFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  sandboxHostEntryFixture,
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";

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

  it("drops an enrolled sandbox whose cached state is destroyed even when the directory is still connectable", () => {
    const destroyedHostId = "destroyed-sandbox";
    const item = {
      ...sandboxHostListItemFixture(destroyedHostId, "awake", false),
      owner: { kind: "user" as const, id: ME.userId },
    };
    const [destroyed] = buildHostScopeOptions({
      leases: [],
      authorityAttached: false,
      directory: [sandboxHostEntry(destroyedHostId, null)],
      registry: [item],
      localHostId: null,
      activeHostId: null,
      localService: undefined,
      localPlatform: null,
      hasLiveSession: () => true,
      localHostSettingUp: false,
      localHostTerminalRunNote: null,
      sandboxes: [
        sandboxSummaryFixture({
          hostId: destroyedHostId,
          state: "destroyed",
          createdBy: null,
          wakePayer: null,
          keptBy: ME,
        }),
      ],
      sandboxListFailed: false,
      nowMs: 0,
    });

    expect(destroyed.connectable).toBe(true);
    expect(destroyed.sandbox?.state).toBe("destroyed");
    expect(hostOptionPickerGroup(destroyed, false)).toBe("hidden");
    expect(hostOptionPickerGroup(destroyed, true)).toBe("hidden");
    expect(
      groupHostOptions([destroyed], false, destroyedHostId).sandboxes,
    ).toEqual([]);
    expect(
      groupHostOptions([destroyed], true, destroyedHostId).sandboxes,
    ).toEqual([]);
    expect(
      isHostOptionSelectable(
        destroyed,
        "pin",
        AVAILABLE_HOST_ROW_SURFACE_STATE,
      ),
    ).toBe(false);
    expect(
      isHostOptionSelectable(
        destroyed,
        "view",
        AVAILABLE_HOST_ROW_SURFACE_STATE,
      ),
    ).toBe(false);
  });
});
