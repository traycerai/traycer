import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import type { EnvironmentHostRecordV13 } from "@traycer/protocol/host/environment/contracts";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  hostPolicyWritable,
  resolveHostPolicyWriteRoute,
} from "@/hooks/auth/use-host-policy-write-route";
import { HostsBatchUpdateDialog } from "@/components/settings/hosts/hosts-batch-update-dialog";
import {
  buildHostsPageRows,
  computeHostUpdateEligibility,
  type HostListRowItem,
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

function renderDialog(node: ReactNode): void {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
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

  it("reads latestAvailableVersion from the environment list with no scope host", () => {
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
          hostId: "computer-inherited",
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
    const inherited = built.envHosts.find(
      (host) => host.hostId === "computer-inherited",
    );
    expect(built.latestVersion).toBe("9.4.0");
    expect(known?.latestAvailableVersion).toBe("9.4.0");
    expect(known?.currentVersion).toBe("1.2.0");
    expect(inherited?.latestAvailableVersion).toBe("9.4.0");
    expect(known?.policyRoute).toEqual({ kind: "registry" });
  });

  it("confirms only the registry and sandbox rows named when the dialog opened", async () => {
    const listed = sandboxSummaryFixture({
      id: "sbx-listed",
      hostId: "sandbox-listed",
      displayName: "sandbox-listed",
      state: "awake",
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

    const targets = [computer, allowed, denied].flatMap((host) =>
      host === undefined ? [] : [host],
    );
    let resolveConfirm: (() => void) | null = null;
    const onConfirm = vi.fn(
      (_confirmed: readonly HostListRowItem[]) =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        }),
    );
    const onOpenChange = vi.fn();
    renderDialog(
      <HostsBatchUpdateDialog
        open
        targets={targets}
        targetVersion="9.4.0"
        canEdit
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
      />,
    );
    const list = screen.getByTestId("hosts-batch-update-targets");
    expect(list.textContent).toContain("computer-1");
    expect(list.textContent).toContain("sandbox-listed");
    expect(list.textContent).not.toContain("sandbox-denied");
    expect(
      screen.getByTestId("hosts-batch-update-dialog").textContent,
    ).toContain("Update 2 hosts to Traycer 9.4.0");

    const confirm = screen.getByTestId("hosts-batch-update-confirm");
    await act(() => {
      fireEvent.click(confirm);
      fireEvent.click(confirm);
      return Promise.resolve();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    const confirmed = onConfirm.mock.calls[0]?.[0] ?? [];
    expect(confirmed.map((host) => host.hostId)).toEqual([
      "computer-1",
      "sandbox-listed",
    ]);
    await act(() => {
      resolveConfirm?.();
      return Promise.resolve();
    });

    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
