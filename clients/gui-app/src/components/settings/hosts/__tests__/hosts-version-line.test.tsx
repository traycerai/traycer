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
import { MINIMUM_HOST_VERSION } from "@traycer-clients/shared/host-client/minimum-host-version";
import { HostAutoUpdateRow } from "@/components/settings/host-scope/host-registry-updates";
import {
  buildHostsPageRows,
  hostVersionLine,
  isUpdateAsked,
  type HostListRowItem,
} from "@/components/settings/hosts/hosts-page-model";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import {
  noteHostListReadStarted,
  recordAnsweredVersionPolicy,
  withAnsweredVersionPolicies,
} from "@/hooks/environment/answered-version-policies";
import { useAuthStore } from "@/stores/auth/auth-store";

const LATEST = "2.0.1";
const BEHIND = "2.0.0";

interface HostState {
  readonly kind: "personal" | "sandbox";
  readonly reachable: boolean;
  readonly appVersion: string;
  readonly desiredVersion: string | null;
  readonly updatePolicy: "manual" | "auto";
  readonly sandboxState: "awake" | "suspended" | null;
  readonly latestAvailableVersion?: string | null;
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
    latestAvailableVersion: state.latestAvailableVersion ?? LATEST,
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
      facts={props.row.versionFacts}
      className=""
    />
  );
}

/** The row as the host list holds `listed`, beside a registry row holding `registered`. */
function renderRowBeside(
  hostId: string,
  listed: HostState,
  registered: HostState,
): void {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <AutoUpdateRow
        item={registryRow(hostId, registered)}
        row={rowFor(hostId, listed)}
      />
    </QueryClientProvider>,
  );
}

function renderRow(hostId: string, state: HostState): void {
  renderRowBeside(hostId, state, state);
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
      "an online computer asked for the newest version",
      { ...ONLINE_BEHIND, desiredVersion: "latest:01press" },
      "Updating to 2.0.1",
    ],
    [
      "an offline computer with Auto-update on",
      { ...ONLINE_BEHIND, reachable: false, updatePolicy: "auto" as const },
      "Updates when it is next online",
    ],
  ])("%s reads the page's words", (_name, state, line) => {
    renderRow("host-1", state);
    expect(screen.getByText("Update automatically")).toBeTruthy();
    expect(
      screen.getByTestId("host-version-pill-host-1").textContent,
    ).toContain(state.appVersion);
    expect(screen.getByTestId("host-update-line-host-1").textContent).toBe(
      line,
    );
    expect(screen.queryByTestId("host-update-pill-host-1")).toBeNull();
  });

  it("requires updating an installed version below the minimum even when it is latest", () => {
    renderRow("host-1", {
      ...ONLINE_BEHIND,
      appVersion: "1.5.5",
      updatePolicy: "auto",
      latestAvailableVersion: "1.5.5",
    });
    expect(screen.getByTestId("host-update-line-host-1").textContent).toBe(
      "Update required",
    );
  });

  it("keeps supported, unknown, pending, and externally managed version lines", () => {
    const input: Parameters<typeof hostVersionLine>[0] = {
      kind: "computer",
      isOnline: true,
      sandboxBucket: null,
      currentVersion: "1.5.5",
      desiredVersion: null,
      latestAvailableVersion: "1.5.5",
      updatesExternallyManaged: false,
      autoUpdate: false,
    };
    expect(
      hostVersionLine({
        ...input,
        currentVersion: MINIMUM_HOST_VERSION,
        latestAvailableVersion: MINIMUM_HOST_VERSION,
      }),
    ).toBe("Up to date");
    expect(hostVersionLine({ ...input, currentVersion: null })).toBeNull();
    expect(
      hostVersionLine({
        ...input,
        desiredVersion: MINIMUM_HOST_VERSION,
      }),
    ).toBe(`Updating to ${MINIMUM_HOST_VERSION}`);
    expect(
      hostVersionLine({
        ...input,
        updatesExternallyManaged: true,
      }),
    ).toBeNull();
  });

  it("an offline computer with Auto-update off says nothing about updating", () => {
    renderRow("host-1", { ...ONLINE_BEHIND, reachable: false });
    expect(
      screen.getByTestId("host-version-pill-host-1").textContent,
    ).toContain(BEHIND);
    expect(screen.queryByTestId("host-update-line-host-1")).toBeNull();
    expect(screen.queryByTestId("host-update-pill-host-1")).toBeNull();
  });

  it("an offline computer whose update was asked keeps the pending tag", () => {
    const offline = { ...ONLINE_BEHIND, reachable: false };
    renderRowBeside("host-1", { ...offline, desiredVersion: LATEST }, offline);
    expect(screen.queryByTestId("host-update-line-host-1")).toBeNull();
    expect(screen.getByTestId("host-update-pill-host-1")).toBeTruthy();
  });

  it("reads Auto-update from the host list when the registry has it off", () => {
    renderRowBeside(
      "host-1",
      { ...ONLINE_BEHIND, updatePolicy: "auto" },
      ONLINE_BEHIND,
    );
    expect(
      screen
        .getByTestId("host-auto-update-host-1")
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(screen.getByTestId("host-update-line-host-1").textContent).toBe(
      "2.0.1 installs on its own",
    );
  });

  it("shows the version requested by the host list while the registry still says available", () => {
    renderRowBeside(
      "host-1",
      { ...ONLINE_BEHIND, desiredVersion: LATEST },
      ONLINE_BEHIND,
    );
    expect(screen.getByTestId("host-update-line-host-1").textContent).toBe(
      "Updating to 2.0.1",
    );
  });

  it.each([
    ["nothing asked", ONLINE_BEHIND, false],
    ["an update asked", { ...ONLINE_BEHIND, desiredVersion: LATEST }, true],
    [
      "the newest asked",
      { ...ONLINE_BEHIND, desiredVersion: "latest:01press" },
      true,
    ],
    [
      "the asked version already running",
      { ...ONLINE_BEHIND, appVersion: LATEST, desiredVersion: LATEST },
      false,
    ],
  ])(
    "the pending tag and the Update N hosts count read one rule: %s",
    (_name, state, asked) => {
      const row = rowFor("host-1", state);
      expect(row.versionFacts?.updateAsked).toBe(asked);
      expect(row.isQueuedForUpdate).toBe(asked);
    },
  );

  it.each([
    ["a v-prefixed asked version is the latest", "v2.0.1", true],
    ["a blank asked version asks nothing", "  ", false],
  ])(
    "the rule reads the versions as the record holds them, its current version unknown: %s",
    (_name, desired, asked) => {
      expect(isUpdateAsked(null, desired, LATEST)).toBe(asked);
      expect(isUpdateAsked("", desired, `v${LATEST}`)).toBe(asked);
    },
  );
});

describe("an answered version policy across an account change", () => {
  afterEach(() => {
    useAuthStore.setState(useAuthStore.getInitialState(), true);
  });

  it("another person signing in drops it, so a host-list read sent before it reads as it was sent", () => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-a", username: "A" },
    });
    const readOrder = noteHostListReadStarted();
    recordAnsweredVersionPolicy(
      new QueryClient(),
      "host-1",
      { updatePolicy: "auto", desiredVersion: LATEST },
      () => true,
    );
    const sent = { hosts: [record("host-1", ONLINE_BEHIND)] };
    expect(withAnsweredVersionPolicies(sent, readOrder).hosts[0]).toMatchObject(
      {
        updatePolicy: "auto",
        desiredVersion: LATEST,
      },
    );

    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-b", username: "B" },
    });
    expect(withAnsweredVersionPolicies(sent, readOrder)).toBe(sent);
  });
});
