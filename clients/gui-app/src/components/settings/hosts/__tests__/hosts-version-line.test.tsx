import { afterEach, describe, expect, it } from "vitest";
import type { ReactNode } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import type {
  HostVersionPolicyResult,
  UpdateHostVersionPolicyInput,
} from "@traycer-clients/shared/host-client/host-version-policy-fetcher";
import type { EnvironmentHostRecordV13 } from "@traycer/protocol/host/environment/contracts";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { HostAutoUpdateRow } from "@/components/settings/host-scope/host-registry-updates";
import {
  buildHostsPageRows,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const LATEST = "2.0.1";
const BEHIND = "2.0.0";

interface HostState {
  readonly kind: "personal" | "sandbox";
  readonly reachable: boolean;
  readonly appVersion: string;
  readonly desiredVersion: string | null;
  readonly updatePolicy: "manual" | "auto";
  readonly sandboxState: "awake" | "suspended" | null;
}

function record(hostId: string, state: HostState): EnvironmentHostRecordV13 {
  return {
    hostId,
    hostLabel: hostId,
    hostPlatform: "linux",
    enrolledByUserId: "user-1",
    kind: state.kind,
    boundAt: 1,
    reachable: state.reachable,
    lastReportedAt: 1,
    applied: [],
    hasLocalRow: false,
    appVersion: state.appVersion,
    desiredVersion: state.desiredVersion,
    updatePolicy: state.updatePolicy,
    updatesExternallyManaged: false,
    sandboxState: state.sandboxState,
    overrideCount: 0,
    latestAvailableVersion: LATEST,
  };
}

function rowFor(hostId: string, state: HostState): HostListRowItem {
  const listed: SandboxSummary[] =
    state.sandboxState === null
      ? []
      : [
          sandboxSummaryFixture({
            id: `sbx-${hostId}`,
            hostId,
            state: state.sandboxState,
          }),
        ];
  const built = buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: [record(hostId, state)],
    fallbackMembers: [],
    stillLocalRows: [],
    scopeHosts: [],
    listedSandboxes: listed,
    summaryByHostId: new Map(),
  });
  const row = built.envHosts.at(0);
  if (row === undefined) throw new Error(`no row for ${hostId}`);
  return row;
}

/** The registry row behind the Auto-update switch; `pending` once asked. */
function registryRow(hostId: string, state: HostState): HostListItem {
  const item = sandboxHostListItemFixture(hostId, state.sandboxState, false);
  return {
    ...item,
    kind: state.kind,
    updatePolicy: state.updatePolicy,
    status: {
      ...item.status,
      appVersion: state.appVersion,
      updateState: state.desiredVersion === null ? "available" : "pending",
    },
  };
}

function AutoUpdateRow(props: {
  readonly item: HostListItem;
  readonly row: HostListRowItem;
}): ReactNode {
  const mutation = useMutation<
    HostVersionPolicyResult,
    Error,
    UpdateHostVersionPolicyInput
  >({
    mutationFn: () => Promise.reject(new Error("not sent by this test")),
  });
  return (
    <HostAutoUpdateRow
      item={props.item}
      mutation={mutation}
      writable
      statusLine={props.row.versionLine}
      className=""
    />
  );
}

function renderRow(hostId: string, state: HostState): void {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AutoUpdateRow
        item={registryRow(hostId, state)}
        row={rowFor(hostId, state)}
      />
    </QueryClientProvider>,
  );
}

const ONLINE_BEHIND: HostState = {
  kind: "personal",
  reachable: true,
  appVersion: BEHIND,
  desiredVersion: null,
  updatePolicy: "manual",
  sandboxState: null,
};

describe("a host's version line on the Hosts page", () => {
  afterEach(cleanup);

  it.each([
    ["an online host that can update", ONLINE_BEHIND, "2.0.1 is available"],
    [
      "an online host with Auto-update on",
      { ...ONLINE_BEHIND, updatePolicy: "auto" as const },
      "2.0.1 installs on its own",
    ],
    [
      "an up-to-date host",
      { ...ONLINE_BEHIND, appVersion: LATEST },
      "Up to date",
    ],
    [
      "an awake sandbox whose update was asked",
      {
        ...ONLINE_BEHIND,
        kind: "sandbox" as const,
        sandboxState: "awake" as const,
        desiredVersion: LATEST,
      },
      "Updating to 2.0.1",
    ],
    [
      "a suspended sandbox whose update was asked",
      {
        ...ONLINE_BEHIND,
        kind: "sandbox" as const,
        reachable: false,
        sandboxState: "suspended" as const,
        desiredVersion: LATEST,
      },
      "Updates when it resumes",
    ],
    [
      "an offline computer with Auto-update on",
      { ...ONLINE_BEHIND, reachable: false, updatePolicy: "auto" as const },
      "Updates when it is next online",
    ],
  ])("%s reads the page's words", (_name, state, line) => {
    renderRow("host-1", state);
    expect(screen.getByTestId("host-update-line-host-1").textContent).toBe(
      line,
    );
    expect(screen.queryByTestId("host-update-pill-host-1")).toBeNull();
  });

  it("an offline computer with Auto-update off says nothing about updating", () => {
    renderRow("host-1", { ...ONLINE_BEHIND, reachable: false });
    expect(screen.queryByTestId("host-update-line-host-1")).toBeNull();
    expect(screen.queryByTestId("host-update-pill-host-1")).toBeNull();
  });

  it("an offline computer whose update was asked keeps the pending tag", () => {
    renderRow("host-1", {
      ...ONLINE_BEHIND,
      reachable: false,
      desiredVersion: LATEST,
    });
    expect(screen.queryByTestId("host-update-line-host-1")).toBeNull();
    expect(screen.getByTestId("host-update-pill-host-1")).toBeTruthy();
  });
});
