import { describe, expect, it } from "vitest";
import type { EnvironmentHostRecordV13 } from "@traycer/protocol/host/environment/contracts";
import {
  HOST_SANDBOX_STATES,
  type HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  buildHostsListPresentation,
  buildHostsPageRows,
  classifySandboxBucket,
  isRemovableOfflineSandboxRow,
  type HostListRowItem,
  type HostSandboxBucket,
} from "@/components/settings/hosts/hosts-page-model";

const BUCKET: Record<HostSandboxState, HostSandboxBucket> = {
  awake: "awake",
  creating: "awake",
  starting: "awake",
  resuming: "awake",
  suspending: "awake",
  stopping: "awake",
  suspended: "suspended",
  stopped: "offline",
  failed: "offline",
  released: "offline",
  destroyed: "excluded",
  destroying: "excluded",
};

function summary(
  state: HostSandboxState,
  kind: SandboxSummary["kind"],
): SandboxSummary {
  return sandboxSummaryFixture({
    id: `sbx-${state}-${kind}`,
    hostId: `host-${state}-${kind}`,
    state,
    kind,
    displayName: `${state} ${kind}`,
    frozen: false,
  });
}

function record(
  state: HostSandboxState,
  kind: SandboxSummary["kind"],
): EnvironmentHostRecordV13 {
  return {
    hostId: `host-${state}-${kind}`,
    hostLabel: `${state} ${kind}`,
    hostPlatform: "linux",
    enrolledByUserId: "user-1",
    kind: "sandbox",
    boundAt: 1,
    reachable: state === "awake",
    lastReportedAt: 1,
    applied: [],
    hasLocalRow: false,
    sandboxState: state,
    appVersion: "1.0.0",
    latestAvailableVersion: "2.0.0",
  };
}

const AWAKE_STATES: readonly HostSandboxState[] = [
  "awake",
  "creating",
  "starting",
  "resuming",
  "suspending",
  "stopping",
];

function listedStates(): {
  state: HostSandboxState;
  kind: SandboxSummary["kind"];
}[] {
  const states: { state: HostSandboxState; kind: SandboxSummary["kind"] }[] =
    HOST_SANDBOX_STATES.map((state) => ({
      state,
      kind: "agent",
    }));
  states.push({ state: "stopped", kind: "automation" });
  return states;
}

function expectRemovable(
  row: HostListRowItem | undefined,
  removable: boolean,
): void {
  const actual =
    row === undefined ? !removable : isRemovableOfflineSandboxRow(row);
  expect(actual).toBe(removable);
}

function assertAwake(byId: ReadonlyMap<string, HostListRowItem>): void {
  for (const state of AWAKE_STATES) {
    const row = byId.get(`host-${state}-agent`);
    expect(row?.sandboxBucket).toBe("awake");
    expect(row?.isAutomationSandbox).toBe(false);
  }
}

function assertOfflineAndAutomation(
  byId: ReadonlyMap<string, HostListRowItem>,
): void {
  const suspended = byId.get("host-suspended-agent");
  expect(suspended?.sandboxBucket).toBe("suspended");
  expectRemovable(suspended, false);

  const stopped = byId.get("host-stopped-agent");
  const failed = byId.get("host-failed-agent");
  expect(stopped?.sandboxBucket).toBe("offline");
  expect(failed?.sandboxBucket).toBe("offline");
  expect(failed?.statusWord).toBe("Failed");
  expectRemovable(stopped, true);
  expectRemovable(failed, true);

  const released = byId.get("host-released-agent");
  const automated = byId.get("host-stopped-automation");
  expect(released?.sandboxBucket).toBe("offline");
  expect(released?.isAutomationSandbox).toBe(true);
  expect(released?.statusWord).toBe("Automation");
  expect(automated?.statusWord).toBe("Automation");
  expect(automated?.isAutomationSandbox).toBe(true);
  expectRemovable(released, false);
  expectRemovable(automated, false);
}

function assertPresentation(envHosts: readonly HostListRowItem[]): void {
  const presentation = buildHostsListPresentation({
    envName: "traycerai",
    envHosts,
    stillLocalHosts: [],
    query: "",
    differs: false,
    hostFilter: null,
    hostFilterLabel: null,
    stickHostId: null,
    summaryByHostId: new Map(),
    listSegment: "sandboxes",
    suspendedExpanded: true,
    offlineShown: 20,
    localOfflineShown: false,
  });
  const headings = presentation.virtualItems.flatMap((item) =>
    item.kind === "heading" ? [item.title] : [],
  );
  expect(headings).toEqual(["Awake", "Suspended", "Offline"]);
  expect(
    presentation.removableOfflineSandboxes
      .map((target) => target.sandbox.id)
      .sort(),
  ).toEqual(["sbx-failed-agent", "sbx-stopped-agent"]);
  expect(
    presentation.removableOfflineSandboxes.some(
      (target) =>
        target.sandbox.state === "suspended" ||
        target.sandbox.kind === "automation",
    ),
  ).toBe(false);
}

describe("sandbox buckets on the Hosts list", () => {
  it("excludes an awake removal target even when its scope still says stopped", () => {
    const sandbox = summary("awake", "agent");
    const { envHosts } = buildHostsPageRows({
      isTeamEnvironment: true,
      envRecords: [record("awake", "agent")],
      fallbackMembers: [],
      stillLocalRows: [],
      scopeHosts: [
        hostScopeOptionFixture({
          hostId: sandbox.hostId,
          isLocalMachine: false,
          kind: "sandbox",
          sandbox: {
            state: "stopped",
            registryState: "stopped",
            frozen: false,
            summary: sandbox,
            lifecycleFromRegistry: true,
            teamOwned: true,
            ownerKind: "team",
          },
        }),
      ],
      listedSandboxes: [sandbox],
      summaryByHostId: new Map(),
    });
    expect(envHosts[0]?.sandboxBucket).toBe("offline");
    expectRemovable(envHosts[0], false);
  });

  it("maps all 12 sandbox states and drops destroyed rows from the list", () => {
    expect(HOST_SANDBOX_STATES).toHaveLength(12);
    for (const state of HOST_SANDBOX_STATES) {
      expect(classifySandboxBucket(state)).toBe(BUCKET[state]);
    }

    const states = listedStates();
    const listed = states.map((entry) => summary(entry.state, entry.kind));
    const built = buildHostsPageRows({
      isTeamEnvironment: true,
      envRecords: states.map((entry) => record(entry.state, entry.kind)),
      fallbackMembers: [],
      stillLocalRows: [],
      scopeHosts: [],
      listedSandboxes: listed,
      summaryByHostId: new Map(),
    });

    const byId = new Map(built.envHosts.map((host) => [host.hostId, host]));
    expect(byId.has("host-destroyed-agent")).toBe(false);
    expect(byId.has("host-destroying-agent")).toBe(false);
    assertAwake(byId);
    assertOfflineAndAutomation(byId);
    assertPresentation(built.envHosts);
  });
});
