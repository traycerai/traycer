import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { EnvironmentHostRecordV13 } from "@traycer/protocol/host/environment/contracts";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  formatBatchUpdateHeaderSummary,
  type HostBatchUpdateReceipt,
  type HostBatchUpdateTarget,
} from "@/components/settings/hosts/hosts-batch-update";
import {
  UNKNOWN_FLEET_UPDATE_VIEW,
  type FleetUpdateView,
} from "@/lib/host/fleet-update/fleet-update-view";
import {
  hostPolicyWritable,
  resolveHostPolicyWriteRoute,
} from "@/hooks/auth/use-host-policy-write-route";
import { HostsBatchUpdateDialog } from "@/components/settings/hosts/hosts-batch-update-dialog";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  buildHostsPageRows,
  computeHostUpdateEligibility,
} from "@/components/settings/hosts/hosts-page-model";

function record(input: {
  readonly hostId: string;
  readonly kind: "personal" | "sandbox";
  readonly appVersion: string;
  readonly latestAvailableVersion: string | null;
  readonly reachable: boolean;
  readonly sandboxState: string | null;
  readonly updatesExternallyManaged: boolean;
}): EnvironmentHostRecordV13 {
  return {
    hostId: input.hostId,
    hostLabel: input.hostId,
    hostPlatform: "linux",
    enrolledByUserId: "user-1",
    kind: input.kind,
    boundAt: 1,
    reachable: input.reachable,
    lastReportedAt: 1,
    applied: [],
    hasLocalRow: false,
    appVersion: input.appVersion,
    latestAvailableVersion: input.latestAvailableVersion,
    sandboxState: input.sandboxState,
    updatesExternallyManaged: input.updatesExternallyManaged,
  };
}

describe("Update N hosts", () => {
  afterEach(() => {
    cleanup();
  });

  it("routes a team sandbox through the list and refuses a missing or unread one", () => {
    const listed = [
      sandboxSummaryFixture({ id: "sbx-listed", hostId: "sandbox-listed" }),
    ];
    const sandbox = resolveHostPolicyWriteRoute({
      hostId: "sandbox-listed",
      isTeamSandbox: true,
      listedSandboxes: listed,
    });
    const denied = resolveHostPolicyWriteRoute({
      hostId: "sandbox-missing",
      isTeamSandbox: true,
      listedSandboxes: listed,
    });
    const unknown = resolveHostPolicyWriteRoute({
      hostId: "sandbox-listed",
      isTeamSandbox: true,
      listedSandboxes: null,
    });
    const computer = resolveHostPolicyWriteRoute({
      hostId: "computer-1",
      isTeamSandbox: false,
      listedSandboxes: null,
    });
    expect(sandbox).toEqual({ kind: "sandbox", sandboxId: "sbx-listed" });
    expect(denied).toEqual({ kind: "denied" });
    expect(unknown).toEqual({ kind: "unknown" });
    expect(computer).toEqual({ kind: "registry" });
    expect(hostPolicyWritable(sandbox)).toBe(true);
    expect(hostPolicyWritable(computer)).toBe(true);
    expect(hostPolicyWritable(denied)).toBe(false);
    expect(hostPolicyWritable(unknown)).toBe(false);
  });

  it("offers an update only on a writable, reachable, outdated host", () => {
    const behind = {
      currentVersion: "1.0.0",
      desiredVersion: null,
      latestAvailableVersion: "9.4.0",
      updatesExternallyManaged: false,
      scopeUpdateAvailable: false,
      isAutomationSandbox: false,
    };
    expect(
      computeHostUpdateEligibility({
        ...behind,
        kind: "computer",
        isOnline: true,
        sandboxBucket: null,
        policyRoute: { kind: "denied" },
      }).canUpdate,
    ).toBe(false);
    expect(
      computeHostUpdateEligibility({
        ...behind,
        kind: "sandbox",
        isOnline: true,
        sandboxBucket: "awake",
        isAutomationSandbox: true,
        policyRoute: { kind: "sandbox", sandboxId: "sbx-auto" },
      }).canUpdate,
    ).toBe(false);
    expect(
      computeHostUpdateEligibility({
        ...behind,
        kind: "computer",
        isOnline: true,
        sandboxBucket: null,
        updatesExternallyManaged: true,
        policyRoute: { kind: "registry" },
      }).canUpdate,
    ).toBe(false);
    expect(
      computeHostUpdateEligibility({
        ...behind,
        kind: "computer",
        isOnline: false,
        sandboxBucket: null,
        policyRoute: { kind: "registry" },
      }).canUpdate,
    ).toBe(false);
    expect(
      computeHostUpdateEligibility({
        ...behind,
        kind: "sandbox",
        isOnline: false,
        sandboxBucket: "suspended",
        policyRoute: { kind: "sandbox", sandboxId: "sbx-resting" },
      }).canUpdate,
    ).toBe(true);
  });

  it("keeps the fleet release separate from individual update eligibility", () => {
    const built = buildHostsPageRows({
      isTeamEnvironment: true,
      envRecords: [
        record({
          hostId: "computer-known",
          kind: "personal",
          appVersion: "1.2.0",
          latestAvailableVersion: "9.4.0",
          reachable: true,
          sandboxState: null,
          updatesExternallyManaged: false,
        }),
        record({
          hostId: "computer-unknown",
          kind: "personal",
          appVersion: "1.0.0",
          latestAvailableVersion: null,
          reachable: true,
          sandboxState: null,
          updatesExternallyManaged: false,
        }),
      ],
      fallbackMembers: [],
      stillLocalRows: [],
      scopeHosts: [],
      listedSandboxes: [],
      summaryByHostId: new Map(),
    });
    const known = built.envHosts.find(
      (host) => host.hostId === "computer-known",
    );
    const unknown = built.envHosts.find(
      (host) => host.hostId === "computer-unknown",
    );
    expect(built.latestVersion).toBe("9.4.0");
    expect(known?.latestAvailableVersion).toBe("9.4.0");
    expect(known?.currentVersion).toBe("1.2.0");
    expect(known?.canUpdate).toBe(true);
    expect(unknown?.latestAvailableVersion).toBeNull();
    expect(unknown?.canUpdate).toBe(false);
    expect(unknown?.versionFacts?.line).toBeNull();
    expect(known?.policyRoute).toEqual({ kind: "registry" });
  });

  it("only counts failures for the accepted update version", () => {
    const receipt: HostBatchUpdateReceipt = {
      targetVersion: "3.0.0",
      results: [
        {
          hostId: "computer-1",
          hostName: "computer-1",
          targetVersion: "3.0.0",
          state: { kind: "updating" },
        },
      ],
    };
    const summary = (targetVersion: string) =>
      formatBatchUpdateHeaderSummary({
        receipt,
        rowsById: new Map(),
        updateViewForHost: () => ({
          ...UNKNOWN_FLEET_UPDATE_VIEW,
          kind: "failed",
          qualified: false,
          targetVersion,
        }),
      }).text;
    expect(summary("2.0.0")).toBe("1 updating");
    expect(summary("3.0.0")).toBe("1 failed");
  });

  it("keeps already-running attempts busy until a matching fresh update view confirms progress", () => {
    const receipt: HostBatchUpdateReceipt = {
      targetVersion: "2.0.0",
      results: [
        {
          hostId: "computer-1",
          hostName: "computer-1",
          targetVersion: "2.0.0",
          state: { kind: "already-updating" },
        },
      ],
    };
    const summarize = (view: FleetUpdateView): string =>
      formatBatchUpdateHeaderSummary({
        receipt,
        rowsById: new Map(),
        updateViewForHost: () => view,
      }).text;

    expect(summarize(UNKNOWN_FLEET_UPDATE_VIEW)).toBe("1 busy");
    expect(
      summarize({
        ...UNKNOWN_FLEET_UPDATE_VIEW,
        kind: "downloading",
        targetVersion: "3.0.0",
        qualified: false,
      }),
    ).toBe("1 busy");
    expect(
      summarize({
        ...UNKNOWN_FLEET_UPDATE_VIEW,
        kind: "downloading",
        targetVersion: "2.0.0",
        qualified: false,
      }),
    ).toBe("1 updating");
  });

  it("shows the batch target's platform label, not the viewer's", () => {
    for (const [platform, label] of [
      ["darwin-arm64", "This Mac"],
      ["win32-x64", "This computer"],
      ["linux-x64", "This computer"],
      [null, "This computer"],
    ] as const) {
      cleanup();
      const built = buildHostsPageRows({
        isTeamEnvironment: false,
        envRecords: [
          record({
            hostId: "target-local",
            kind: "personal",
            appVersion: "1.0.0",
            latestAvailableVersion: "2.0.0",
            reachable: true,
            sandboxState: null,
            updatesExternallyManaged: false,
          }),
        ],
        fallbackMembers: [],
        stillLocalRows: [],
        scopeHosts: [
          hostScopeOptionFixture({
            hostId: "target-local",
            name: "Target computer",
            platform,
            isLocalMachine: true,
          }),
          hostScopeOptionFixture({
            hostId: "viewer-mac",
            name: "Viewer Mac",
            platform: "darwin-arm64",
            isLocalMachine: false,
          }),
        ],
        listedSandboxes: [],
        summaryByHostId: new Map(),
      });
      const target = built.envHosts.find(
        (host) => host.hostId === "target-local",
      );
      if (target === undefined) throw new Error("expected the local batch row");
      expect(target.statusWord).toBe(label);

      render(
        <HostsBatchUpdateDialog
          open
          targets={[target]}
          targetVersion="2.0.0"
          canEdit
          onOpenChange={() => undefined}
          onConfirm={() => Promise.resolve()}
        />,
      );

      expect(screen.getByRole("listitem").textContent).toContain(label);
    }
  });

  it("confirms only the writable hosts and versions shown at open, including the fallback", async () => {
    const listed = sandboxSummaryFixture({
      id: "sbx-listed",
      hostId: "sandbox-listed",
      displayName: "sandbox-listed",
      state: "stopping",
    });
    const built = buildHostsPageRows({
      isTeamEnvironment: true,
      envRecords: [
        record({
          hostId: "computer-1",
          kind: "personal",
          appVersion: "1.0.0",
          latestAvailableVersion: "9.4.0",
          reachable: true,
          sandboxState: null,
          updatesExternallyManaged: false,
        }),
        record({
          hostId: "sandbox-listed",
          kind: "sandbox",
          appVersion: "1.0.0",
          latestAvailableVersion: "9.4.0",
          reachable: true,
          sandboxState: "awake",
          updatesExternallyManaged: false,
        }),
        record({
          hostId: "sandbox-denied",
          kind: "sandbox",
          appVersion: "1.0.0",
          latestAvailableVersion: "9.4.0",
          reachable: true,
          sandboxState: "awake",
          updatesExternallyManaged: false,
        }),
      ],
      fallbackMembers: [],
      stillLocalRows: [],
      scopeHosts: [],
      listedSandboxes: [listed],
      summaryByHostId: new Map(),
    });
    const byId = new Map(built.envHosts.map((host) => [host.hostId, host]));
    const computer = byId.get("computer-1");
    const allowed = byId.get("sandbox-listed");
    const denied = byId.get("sandbox-denied");
    expect(computer?.policyRoute.kind).toBe("registry");
    expect(allowed?.policyRoute).toEqual({
      kind: "sandbox",
      sandboxId: "sbx-listed",
    });
    expect(denied?.policyRoute).toEqual({ kind: "denied" });
    expect(computer?.canUpdate).toBe(true);
    expect(allowed?.canUpdate).toBe(true);
    expect(denied?.canUpdate).toBe(false);

    const targets = built.envHosts.map((host) => ({
      ...host,
      latestAvailableVersion: host.kind === "computer" ? "2.0.0" : null,
    }));
    const submission = Promise.withResolvers<void>();
    const onConfirm = vi.fn(
      (_confirmed: readonly HostBatchUpdateTarget[], _fallback: string) =>
        submission.promise,
    );
    const onOpenChange = vi.fn();
    const view = render(
      <HostsBatchUpdateDialog
        open
        targets={targets}
        targetVersion="9.4.0"
        canEdit
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
      />,
    );
    view.rerender(
      <HostsBatchUpdateDialog
        open
        targets={[]}
        targetVersion="10.0.0"
        canEdit
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Update 2 hosts" }),
    ).toBeTruthy();
    expect(
      screen.getAllByRole("listitem").map((row) => row.textContent),
    ).toEqual([
      "computer-1Traycer 1.0.0 → 2.0.0",
      "sandbox-listedTraycer 1.0.0 → 9.4.0 · Stopping",
    ]);

    const confirm = screen.getByTestId("hosts-batch-update-confirm");
    act(() => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(confirm instanceof HTMLButtonElement && confirm.disabled).toBe(true);
    const confirmed = onConfirm.mock.calls[0]?.[0] ?? [];
    expect(
      confirmed.map(({ hostId, targetVersion }) => [hostId, targetVersion]),
    ).toEqual([
      ["computer-1", "2.0.0"],
      ["sandbox-listed", "9.4.0"],
    ]);
    expect(onConfirm.mock.calls[0]?.[1]).toBe("9.4.0");
    await act(async () => {
      submission.resolve();
      await submission.promise;
    });

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
