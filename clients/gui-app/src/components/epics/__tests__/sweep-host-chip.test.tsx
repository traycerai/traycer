import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorktreeHostEntryV14 } from "@traycer/protocol/host/index";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type { EpicSweepWorktreeRow } from "@/hooks/epic/use-epic-sweep-worktree-candidates-query";
import {
  hostOptionsFixture,
  teamComputerOptionFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import {
  sandboxHostEntryFixture,
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { SweepWorktreesFlow } from "@/components/epics/sweep-worktrees-flow";
import { wakeSandboxOnPick } from "@/lib/sandboxes/sandbox-wake";
import {
  installSweepRowObserver,
  type IntersectSweepRow,
} from "./sweep-host-row-observer";

/**
 * These cases drive the REAL dialog, because every claim here is about the two
 * halves being one surface: the chip names the machine the census in front of
 * it was taken on, switching it re-proves against the other machine's client,
 * and only visible, dialable alternatives can ask for worktree counts.
 * `sweep-worktrees-flow.test.tsx` tests the flow's latch and fallbacks.
 *
 * Everything is asserted against the client's HOST ID rather than against
 * copy: "the census moved" means the candidates query ran on the other
 * machine's client, which is the only thing that makes a sweep safe.
 */

interface SweepCensusClient {
  readonly getActiveHostId: () => string | null;
}

const state = vi.hoisted(() => ({
  connectableHostIds: ["host-a", "host-b"] as readonly string[],
  unresolvableHostIds: [] as readonly string[],
  hosts: [] as readonly HostScopeOption[],
  environment: "personal",
  localHomes: new Map<string, string>(),
  contextHost: null as string | null,
  hostReadCount: 0,
  requesterHostIds: {} as Record<string, string | null>,
  namedRequesterCalls: [] as string[],
  /** Worktree paths this host would report for the selected Task. */
  pathsByHost: { "host-a": ["/wt/a"], "host-b": ["/wt/b"] } as Record<
    string,
    readonly string[]
  >,
  /**
   * Paths whose sweep is already streaming, keyed by the host they stream on -
   * a sweep is one machine's teardown, and the same path names a different
   * directory on another host.
   */
  sweepingByHost: {} as Record<string, readonly string[]>,
  refreshing: false,
  /** Hosts whose first census has not landed: no rows, no proven host yet. */
  loadingHostIds: [] as readonly string[],
  /** Hosts showing cached rows while their first proof is still fetching. */
  seededHostIds: [] as readonly string[],
  /** Rows the classifier could not prove landed — the route to Review. */
  unproven: false,
  /** The directory has said what the fleet is. */
  fleetResolved: true,
  /**
   * What `useEpicSweepHostWorktreeCount` reports for a NON-censused host, keyed
   * by the client's host id. A missing key answers `null`, matching the real
   * hook's "not known" answer.
   */
  countByHost: {} as Record<string, number | null>,
  listingReads: [] as Array<{ hostId: string | null; enabled: boolean }>,
}));

const captured = vi.hoisted<{
  censusHostIds: (string | null)[];
  openChanges: boolean[];
}>(() => ({ censusHostIds: [], openChanges: [] }));

let intersect: IntersectSweepRow;

vi.mock(import("@/lib/registries/epic-session-registry"), async (original) => ({
  ...(await original()),
  useLocalHomedOpenEpicHostIds: () => state.localHomes,
}));
vi.mock("@/hooks/epic/use-epic-get-task-contexts-query", () => ({
  useEpicGetTaskContextsForClient: (
    client: SweepCensusClient | null,
    ids: readonly string[],
  ) => ({
    tasksById:
      !ids.includes("epic-1") ||
      (state.contextHost !== null &&
        state.contextHost !== client?.getActiveHostId())
        ? new Map()
        : new Map([["epic-1", { ownerEnvironmentId: state.environment }]]),
    localHomedTaskIds: new Set(),
  }),
}));
vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: { environments: [] } }),
}));
vi.mock("@/hooks/environment/use-environment-host-lists-query", () => ({
  useEnvironmentHostLists: (ids: readonly string[]) => ({
    hostsByEnvironmentId: new Map(
      ids.map((id) => [
        id,
        (id === "personal"
          ? ["host-a", "host-b", "host-c", "air"]
          : ["team-box"]
        ).map((hostId) => ({ hostId })),
      ]),
    ),
    failedEnvironmentIds: new Set(),
  }),
}));

vi.mock("@/hooks/host/use-connectable-host-ids", () => ({
  useConnectableHostIds: () => ({
    hostIds: state.connectableHostIds,
    resolved: state.fleetResolved,
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null): SweepCensusClient | null =>
    hostId === null || state.unresolvableHostIds.includes(hostId)
      ? null
      : { getActiveHostId: () => hostId },
}));

vi.mock("@/lib/host/runtime", () => {
  const binding = () => ({
    hostClient: {
      createRequesterForHostId: (hostId: string) => {
        state.namedRequesterCalls.push(hostId);
        return state.unresolvableHostIds.includes(hostId)
          ? null
          : {
              getActiveHostId: () =>
                Object.hasOwn(state.requesterHostIds, hostId)
                  ? (state.requesterHostIds[hostId] ?? null)
                  : hostId,
            };
      },
    },
  });
  return {
    useHostBinding: binding,
    getHostBindingSnapshot: binding,
  };
});

vi.mock("@/components/settings/host-scope/host-refresh-buttons", () => ({
  HostPickerRefreshControl: () => null,
}));

vi.mock("@/lib/sandboxes/sandbox-wake", () => ({
  wakeSandboxOnPick: vi.fn(),
}));

vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHostsPollLiveness: () => undefined,
}));

vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () =>
    hostOptionsFixture({
      hosts: state.hosts,
      readHosts: () => {
        state.hostReadCount += 1;
        return state.hosts;
      },
    }),
}));

vi.mock("@/hooks/epic/use-epic-sweep-worktree-candidates-query", () => ({
  useEpicSweepWorktreeCandidatesForClient: (
    client: SweepCensusClient | null,
    epicIds: ReadonlyArray<string> | null,
  ) => {
    const clientHostId = client?.getActiveHostId() ?? null;
    captured.censusHostIds.push(clientHostId);
    const loading =
      clientHostId !== null && state.loadingHostIds.includes(clientHostId);
    const hostId = loading ? null : clientHostId;
    const rows =
      epicIds === null || hostId === null
        ? []
        : (state.pathsByHost[hostId] ?? []).map(sweepRow);
    // A refresh/prove that never settles is how "mid-refresh" is held open:
    // the spinner hook stays `refreshing` until this resolves.
    const proveOrRefresh = (): Promise<ReadonlyArray<EpicSweepWorktreeRow>> =>
      state.refreshing
        ? new Promise<ReadonlyArray<EpicSweepWorktreeRow>>(() => undefined)
        : Promise.resolve(rows);
    return {
      hostId,
      rows,
      isPending:
        loading ||
        (clientHostId !== null && state.seededHostIds.includes(clientHostId)),
      isError: false,
      checkedAt: 1_700_000_000_000,
      canRefresh: true,
      refresh: proveOrRefresh,
      prove: proveOrRefresh,
    };
  },
}));

vi.mock("@/hooks/worktree/use-worktree-host-listing", () => ({
  useWorktreeHostListingForClient: (
    client: SweepCensusClient | null,
    enabled: boolean,
  ) => {
    const hostId = client?.getActiveHostId() ?? null;
    state.listingReads.push({ hostId, enabled });
    const count = hostId === null ? null : (state.countByHost[hostId] ?? null);
    return enabled && count !== null
      ? {
          isSuccess: true,
          isFetching: false,
          worktrees: Array.from({ length: count }, () => ({
            owners: [{ epicId: "epic-1" }],
          })),
        }
      : { isSuccess: false, isFetching: false, worktrees: [] };
  },
}));

vi.mock("@/hooks/epic/use-epic-sweep-worktrees-mutation", () => ({
  useEpicSweepWorktrees: () => ({ isPending: false, mutate: () => undefined }),
  useSweepingWorktreePaths: (hostId: string | null) =>
    new Set(hostId === null ? [] : (state.sweepingByHost[hostId] ?? [])),
}));

vi.mock("@/components/settings/panels/use-worktree-task-titles", () => ({
  useWorktreeTaskTitles: () => new Map<string, string>(),
}));

vi.mock("@/lib/worktree/teardown-agent-names", () => ({
  useTeardownAgentNames: () => new Map<string, string>(),
}));

vi.mock("@/components/worktree/worktree-pr-metadata", () => ({
  WorktreePrPills: () => null,
}));

/**
 * Three hosts, covering every row class the popover must draw at once: the one
 * being censused, a dialable one the Task has agents on, and a dead one that
 * must still be LISTED.
 */
const BASE_HOSTS: readonly HostScopeOption[] = [
  hostScopeOptionFixture({
    hostId: "host-a",
    name: "Laptop",
    isLocalMachine: true,
    isActive: true,
  }),
  hostScopeOptionFixture({
    hostId: "host-b",
    name: "Studio",
    isLocalMachine: false,
    isActive: false,
  }),
  hostScopeOptionFixture({
    hostId: "host-c",
    name: "Retired box",
    isLocalMachine: false,
    isActive: false,
    connectable: false,
    health: {
      state: "offline",
      label: "Offline",
      detail: null,
      tone: "idle",
    },
  }),
];

function sleepingSandbox(hostId: string, awakeMc: number): HostScopeOption {
  return hostScopeOptionFixture({
    hostId,
    name: "Air sandbox",
    isLocalMachine: false,
    isActive: false,
    connectable: false,
    kind: "sandbox",
    item: sandboxHostListItemFixture(hostId, "suspended", false),
    entry: sandboxHostEntryFixture(hostId, "suspended", false),
    sandbox: {
      state: "suspended",
      registryState: "suspended",
      frozen: false,
      summary: sandboxSummaryFixture({
        hostId,
        state: "suspended",
        priceMcPerHour: { awakeMc, suspendedMc: 4, stoppedMc: 2 },
      }),
      ownerKind: "user",
      teamOwned: false,
    },
  });
}

function sweepRow(worktreePath: string): EpicSweepWorktreeRow {
  const entry: WorktreeHostEntryV14 = {
    worktreePath,
    branch: `branch${worktreePath.replaceAll("/", "-")}`,
    repoLabel: "traycerai/traycer",
    repoIdentifier: { owner: "traycerai", repo: "traycer" },
    inUse: false,
    uncommittedCount: 0,
    gitRemovable: true,
    scripts: null,
    owners: [],
    lastActivityAt: null,
    branchStatus: null,
    createdAt: null,
    prState: null,
    prNumber: null,
    prUrl: null,
    mergedHeadShaMatches: false,
    submodules: [],
    atBaseCommit: true,
    resolvedAt: 1_700_000_000_000,
  };
  if (state.unproven) {
    return {
      entry,
      tier: "review",
      defaultChecked: false,
      disabled: false,
      note: "not-landed",
      holders: [],
      holdersStatus: "none",
    };
  }
  return {
    entry,
    tier: "at-base-commit",
    defaultChecked: true,
    disabled: false,
    note: null,
    holders: [],
    holdersStatus: "none",
  };
}

function clientAddressing(hostId: string): HostClient<HostRpcRegistry> {
  const client: Pick<HostClient<HostRpcRegistry>, "getActiveHostId"> = {
    getActiveHostId: () => hostId,
  };
  return client as HostClient<HostRpcRegistry>;
}

/** The client the surface already speaks on. */
const SURFACE_CLIENT = clientAddressing("host-a");

interface SurfaceHost {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly hostId: string | null;
}

const SURFACE_ON_A: SurfaceHost = { client: SURFACE_CLIENT, hostId: "host-a" };

function renderSweep() {
  return render(sweep(SURFACE_ON_A));
}

/** The same flow with the Sweep shut, so a re-open can be driven. */
function closedSweep() {
  return (
    <SweepWorktreesFlow
      epicIds={null}
      surfaceHostClient={SURFACE_CLIENT}
      surfaceHostId="host-a"
      preferredHostId={null}
      taskTitle="Ship it"
      onOpenChange={(open) => captured.openChanges.push(open)}
    />
  );
}

function sweep(surface: SurfaceHost) {
  return (
    <SweepWorktreesFlow
      epicIds={["epic-1"]}
      surfaceHostClient={surface.client}
      surfaceHostId={surface.hostId}
      preferredHostId={null}
      taskTitle="Ship it"
      onOpenChange={(open) => captured.openChanges.push(open)}
    />
  );
}

function openHostPopover(): HTMLElement {
  fireEvent.click(screen.getByTestId("sweep-host-chip"));
  return screen.getByTestId("sweep-host-popover");
}

function browseHostPopover(): HTMLElement {
  const popover = openHostPopover();
  fireEvent.click(
    within(popover).getByRole("button", { name: "Browse all hosts" }),
  );
  return popover;
}

function lastCensusHostId(): string | null {
  return captured.censusHostIds.at(-1) ?? null;
}

describe("Sweep host chip", () => {
  beforeEach(() => {
    intersect = installSweepRowObserver();
    vi.mocked(wakeSandboxOnPick).mockClear();
    state.connectableHostIds = ["host-a", "host-b"];
    state.unresolvableHostIds = [];
    state.localHomes.clear();
    state.contextHost = null;
    state.environment = "personal";
    state.hosts = BASE_HOSTS;
    state.hostReadCount = 0;
    state.requesterHostIds = {};
    state.namedRequesterCalls = [];
    state.pathsByHost = { "host-a": ["/wt/a"], "host-b": ["/wt/b"] };
    state.sweepingByHost = {};
    state.refreshing = false;
    state.loadingHostIds = [];
    state.seededHostIds = [];
    state.unproven = false;
    state.fleetResolved = true;
    state.countByHost = {};
    state.listingReads = [];
    captured.censusHostIds = [];
    captured.openChanges = [];
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("excludes team computers from a personal task, including Browse all hosts", () => {
    state.hosts = [...BASE_HOSTS, teamComputerOptionFixture("team-box", false)];
    renderSweep();
    const menu = browseHostPopover();
    expect(within(menu).getByText("Studio")).toBeTruthy();
    expect(
      within(menu).queryByTestId("settings-host-switcher-option-team-box"),
    ).toBeNull();
    expect(state.namedRequesterCalls).not.toContain("team-box");
  });

  it("asks for a team computer without checking the personal surface", () => {
    state.environment = "team";
    state.hosts = [...BASE_HOSTS, teamComputerOptionFixture("team-box", false)];
    renderSweep();
    expect(lastCensusHostId()).toBeNull();
    const menu = openHostPopover();
    expect(menu.textContent).not.toContain("Laptop");
    fireEvent.click(
      within(menu).getByTestId("settings-host-switcher-option-team-box"),
    );
    expect(lastCensusHostId()).toBe("team-box");
  });

  it("drops the current computer when the task moves to another environment", () => {
    state.hosts = [...BASE_HOSTS, teamComputerOptionFixture("team-box", false)];
    const view = renderSweep();
    expect(lastCensusHostId()).toBe("host-a");
    state.environment = "team";
    view.rerender(sweep(SURFACE_ON_A));
    expect(lastCensusHostId()).toBeNull();
    expect(screen.getByTestId("sweep-host-chip").textContent).not.toContain(
      "Laptop",
    );
    expect(
      within(openHostPopover()).queryByTestId(
        "settings-host-switcher-option-host-a",
      ),
    ).toBeNull();
  });

  it("keeps a local task on its session computer without a cloud context", () => {
    state.localHomes.set("epic-1", "host-b");
    renderSweep();
    expect(lastCensusHostId()).toBeNull();
    const menu = openHostPopover();
    expect(menu.textContent).not.toContain("Laptop");
    fireEvent.click(within(menu).getByText("Studio"));
    expect(lastCensusHostId()).toBe("host-b");
  });

  it("asks the surface computer for a task only it can resolve", () => {
    state.contextHost = "host-b";
    render(sweep({ hostId: "host-b", client: clientAddressing("host-b") }));
    expect(lastCensusHostId()).toBe("host-b");
  });

  it("resumes the staged selection after closing and reopening on the same host", () => {
    const view = renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    view.rerender(closedSweep());
    view.rerender(sweep(SURFACE_ON_A));
    expect(screen.getByTestId("sweep-worktrees-count").textContent).toContain(
      "0 of 1",
    );
  });

  it("renders no host control at all on a single-host fleet", () => {
    state.connectableHostIds = ["host-a"];
    state.pathsByHost = { "host-a": [] };
    renderSweep();

    // The hard requirement: a single-host install sees byte-for-byte the Sweep
    // it had before multi-host Sweep existed - no chip, and the same empty
    // sentence, even though a record names another machine.
    expect(screen.queryByTestId("sweep-host-chip")).toBeNull();
    expect(screen.getByTestId("sweep-worktrees-empty").textContent).toBe(
      "No worktrees on this host for the selected tasks.",
    );
  });

  it("names the host the census in front of it was taken on", () => {
    renderSweep();

    expect(screen.getByTestId("sweep-host-chip").textContent).toContain(
      "on Laptop",
    );
    expect(lastCensusHostId()).toBe("host-a");
  });

  it("keeps the opening list short, browses the full scope, and reads no counts before rows intersect", () => {
    state.pathsByHost = { "host-a": ["/wt/a"], "host-b": ["/wt/b"] };
    state.countByHost = { "host-b": 3 };
    renderSweep();
    const popover = openHostPopover();

    const rows = within(popover).getAllByRole("option");
    expect(rows.length).toBeLessThanOrEqual(4);
    const laptopRow = within(popover).getByRole("option", { name: /Laptop/ });
    expect(within(laptopRow).getByTestId("sweep-host-count").textContent).toBe(
      "1 worktree",
    );
    expect(state.listingReads.some((read) => read.enabled)).toBe(false);
    fireEvent.click(
      within(popover).getByRole("button", { name: "Browse all hosts" }),
    );
    expect(
      within(popover).getByRole("option", { name: /Retired box/ }),
    ).toBeDefined();
    expect(state.listingReads.some((read) => read.enabled)).toBe(false);
    fireEvent.click(
      within(popover).getByRole("button", { name: "Close picker" }),
    );
    expect(screen.queryByTestId("sweep-host-popover")).toBeNull();
    expect(state.listingReads.some((read) => read.enabled)).toBe(false);
  });

  it("re-proves against the picked host's client when the host changes", () => {
    renderSweep();
    expect(screen.getByText("branch-wt-a")).toBeTruthy();

    const popover = openHostPopover();
    fireEvent.click(within(popover).getByRole("option", { name: /Studio/ }));

    // The census moved, judged by the client the query ran on - not by what
    // the chip says.
    expect(lastCensusHostId()).toBe("host-b");
    expect(screen.getByTestId("sweep-host-chip").textContent).toContain(
      "on Studio",
    );
    expect(screen.getByText("branch-wt-b")).toBeTruthy();
    expect(screen.queryByText("branch-wt-a")).toBeNull();
  });

  it("asks before a host change discards checks made by hand", () => {
    renderSweep();
    // A hand-made deselection - exactly the state a silent retarget would eat.
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    expect(screen.getByTestId("sweep-worktrees-count").textContent).toContain(
      "0 of 1",
    );

    const popover = openHostPopover();
    fireEvent.click(within(popover).getByRole("option", { name: /Studio/ }));
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();

    // Nothing has moved yet: the question is the point.
    expect(
      screen.getByTestId("sweep-host-switch-confirm").textContent,
    ).toContain("Changing hosts clears this selection.");
    expect(lastCensusHostId()).toBe("host-a");

    fireEvent.click(screen.getByTestId("sweep-host-switch-keep"));
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(lastCensusHostId()).toBe("host-a");
    expect(screen.getByTestId("sweep-worktrees-count").textContent).toContain(
      "0 of 1",
    );
  });

  it("shows the sleeping sandbox price before the pick, then lets cancel and current-host reselection retain the hand-edited selection", () => {
    state.hosts = [...BASE_HOSTS, sleepingSandbox("air", 150)];
    renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));

    const popover = browseHostPopover();
    const air = within(popover).getByTestId(
      "settings-host-switcher-option-air",
    );
    expect(air.textContent).toContain("Wakes on switch");
    expect(air.textContent).toContain("$0.15");
    fireEvent.click(air);

    const question = screen.getByTestId("sweep-host-switch-confirm");
    expect(question.textContent).toContain(
      "Changing hosts clears this selection.",
    );
    expect(question.textContent).toContain("Wakes on switch");
    expect(question.textContent).toContain("$0.15");
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(lastCensusHostId()).toBe("host-a");

    fireEvent.click(screen.getByTestId("sweep-host-switch-keep"));
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(lastCensusHostId()).toBe("host-a");
    expect(screen.getByTestId("sweep-worktrees-count").textContent).toContain(
      "0 of 1",
    );

    const reopened = openHostPopover();
    fireEvent.click(within(reopened).getByRole("option", { name: /Laptop/ }));
    expect(screen.queryByTestId("sweep-host-switch-confirm")).toBeNull();
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(lastCensusHostId()).toBe("host-a");
    expect(screen.getByTestId("sweep-worktrees-count").textContent).toContain(
      "0 of 1",
    );
  });

  it("wakes a sleeping sandbox exactly once after the accepted confirmation, then switches", () => {
    state.hosts = [...BASE_HOSTS, sleepingSandbox("air", 150)];
    renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(
      within(browseHostPopover()).getByTestId(
        "settings-host-switcher-option-air",
      ),
    );
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("sweep-host-switch-confirm-action"));

    expect(wakeSandboxOnPick).toHaveBeenCalledTimes(1);
    expect(wakeSandboxOnPick).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: "air" }),
      null,
    );
    expect(lastCensusHostId()).toBe("air");
    expect(screen.getByTestId("sweep-host-chip").textContent).toContain(
      "on Air sandbox",
    );
  });

  it("rejects a held choice when readHosts no longer includes its destination", () => {
    state.hosts = [...BASE_HOSTS, sleepingSandbox("air", 150)];
    renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(
      within(browseHostPopover()).getByTestId(
        "settings-host-switcher-option-air",
      ),
    );
    state.hosts = BASE_HOSTS;
    fireEvent.click(screen.getByTestId("sweep-host-switch-confirm-action"));

    expect(screen.getByRole("status").textContent).toContain("Choose again");
    expect(state.hostReadCount).toBeGreaterThan(1);
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(lastCensusHostId()).toBe("host-a");
  });

  it("rejects a held choice when its live requester no longer names the target", () => {
    state.hosts = [...BASE_HOSTS, sleepingSandbox("air", 150)];
    renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(
      within(browseHostPopover()).getByTestId(
        "settings-host-switcher-option-air",
      ),
    );
    state.requesterHostIds = { air: null };
    fireEvent.click(screen.getByTestId("sweep-host-switch-confirm-action"));

    expect(screen.getByRole("status").textContent).toContain("Choose again");
    expect(state.namedRequesterCalls).toContain("air");
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(lastCensusHostId()).toBe("host-a");
    expect(screen.getByTestId("sweep-worktrees-count").textContent).toContain(
      "0 of 1",
    );
  });

  it("invalidates a held choice at render when the live requester names a different host", () => {
    state.hosts = [...BASE_HOSTS, sleepingSandbox("air", 150)];
    const view = renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(
      within(browseHostPopover()).getByTestId(
        "settings-host-switcher-option-air",
      ),
    );
    state.requesterHostIds = { air: "host-b" };
    view.rerender(sweep(SURFACE_ON_A));

    expect(screen.getByRole("status").textContent).toContain("Choose again");
    expect(state.namedRequesterCalls).toContain("air");
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(lastCensusHostId()).toBe("host-a");
    expect(screen.getByTestId("sweep-worktrees-count").textContent).toContain(
      "0 of 1",
    );
  });

  it("invalidates a held choice when its wake price changes", () => {
    state.hosts = [...BASE_HOSTS, sleepingSandbox("air", 150)];
    const view = renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(
      within(browseHostPopover()).getByTestId(
        "settings-host-switcher-option-air",
      ),
    );
    state.hosts = [...BASE_HOSTS, sleepingSandbox("air", 200)];
    view.rerender(sweep(SURFACE_ON_A));

    expect(screen.getByRole("status").textContent).toContain("Choose again");
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(lastCensusHostId()).toBe("host-a");
  });

  it("clears the selection and re-proves once that change is confirmed", () => {
    renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));

    const popover = openHostPopover();
    fireEvent.click(within(popover).getByRole("option", { name: /Studio/ }));
    fireEvent.click(screen.getByTestId("sweep-host-switch-confirm-action"));

    expect(lastCensusHostId()).toBe("host-b");
    // The new host's rows are at THEIR default, not carrying host-a's
    // deselection across a machine boundary.
    expect(screen.getByTestId("sweep-worktrees-count").textContent).toContain(
      "1 of 1",
    );
  });

  it("switches nothing, and asks nothing, when the current host's own row is clicked", () => {
    renderSweep();
    // With a hand-made selection on screen, so the no-op has something to
    // threaten: picking the host you are already on is not a host change, and
    // warning that it would clear the list is a lie the popover must not tell.
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    const popover = openHostPopover();
    fireEvent.click(within(popover).getByRole("option", { name: /Laptop/ }));

    expect(screen.queryByTestId("sweep-host-switch-confirm")).toBeNull();
    expect(wakeSandboxOnPick).not.toHaveBeenCalled();
    expect(lastCensusHostId()).toBe("host-a");
    expect(screen.getByTestId("sweep-worktrees-count").textContent).toContain(
      "0 of 1",
    );
  });

  it("leaves a host whose client cannot be built inert, and stays put", () => {
    // `connectable` is a directory fact and stays TRUE here: the client fails
    // to build for a reason the route knows nothing about (no request context
    // / no bound user). Without the row asking for itself, the row stays
    // enabled and every click re-enters the same unresolved pick in silence.
    state.unresolvableHostIds = ["host-b"];
    renderSweep();
    const popover = openHostPopover();

    const row = within(popover).getByRole("option", { name: /Studio/ });
    intersect(row, true, 1);
    expect(row.getAttribute("aria-disabled")).toBe("true");
    expect(row.textContent).toContain("Unavailable for Sweep");
    fireEvent.click(row);
    expect(state.hostReadCount).toBe(0);
    expect(lastCensusHostId()).toBe("host-a");
  });

  it("asks no count query, and shows no pill, for an inert host row", () => {
    // A truthy mocked count is set on purpose: if the row asked for it anyway,
    // the pill would show up. It must not, because the row cannot be picked.
    state.unresolvableHostIds = ["host-b"];
    state.countByHost = { "host-b": 5 };
    renderSweep();
    const popover = openHostPopover();

    const row = within(popover).getByRole("option", { name: /Studio/ });
    intersect(row, true, 1);
    expect(within(row).queryByTestId("sweep-host-count")).toBeNull();
    expect(state.listingReads.some((read) => read.enabled)).toBe(false);
  });

  it("keeps the chip reachable while a sweep is streaming on this host", () => {
    state.sweepingByHost = { "host-a": ["/wt/a"] };
    renderSweep();

    // Mutations are already host-frozen, so a background sweep on Laptop is no
    // reason to stop the person looking at Studio.
    expect(screen.getByTestId("sweep-host-chip").hasAttribute("disabled")).toBe(
      false,
    );
  });

  it("switches A to B while A is sweeping, and B is fully actionable", () => {
    // The SAME path on both hosts: only the host key tells them apart.
    state.pathsByHost = { "host-a": ["/wt/x"], "host-b": ["/wt/x"] };
    state.sweepingByHost = { "host-a": ["/wt/x"] };
    renderSweep();
    expect(
      screen.getByTestId("sweep-worktrees-row-sweeping-spinner"),
    ).toBeTruthy();

    const popover = openHostPopover();
    const studio = within(popover).getByRole("option", { name: /Studio/ });
    expect(studio.hasAttribute("disabled")).toBe(false);
    fireEvent.click(studio);

    expect(lastCensusHostId()).toBe("host-b");
    expect(screen.getByTestId("sweep-host-chip").textContent).toContain(
      "on Studio",
    );
    expect(
      screen.queryByTestId("sweep-worktrees-row-sweeping-spinner"),
    ).toBeNull();
    expect(
      screen.getByTestId("sweep-worktrees-checkbox").hasAttribute("disabled"),
    ).toBe(false);
    expect(screen.getByTestId("sweep-worktrees-count").textContent).toContain(
      "1 of 1",
    );
    expect(
      screen.getByTestId("sweep-worktrees-confirm").hasAttribute("disabled"),
    ).toBe(false);
  });

  it("returns to A and finds its row still locked by the sweep", () => {
    state.pathsByHost = { "host-a": ["/wt/x"], "host-b": ["/wt/x"] };
    state.sweepingByHost = { "host-a": ["/wt/x"] };
    renderSweep();

    fireEvent.click(
      within(openHostPopover()).getByRole("option", { name: /Studio/ }),
    );
    expect(lastCensusHostId()).toBe("host-b");
    fireEvent.click(
      within(openHostPopover()).getByRole("option", { name: /Laptop/ }),
    );

    expect(lastCensusHostId()).toBe("host-a");
    expect(
      screen.getByTestId("sweep-worktrees-row-sweeping-spinner"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("sweep-worktrees-checkbox").hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByTestId("sweep-worktrees-count").textContent).toContain(
      "0 of 1",
    );
  });

  it("lets a person leave a host whose first census is still loading", () => {
    state.loadingHostIds = ["host-a"];
    renderSweep();

    const popover = openHostPopover();
    fireEvent.click(within(popover).getByRole("option", { name: /Studio/ }));

    expect(lastCensusHostId()).toBe("host-b");
    expect(screen.getByTestId("sweep-host-chip").textContent).toContain(
      "on Studio",
    );
  });

  it("lets a person leave cached rows whose first proof is still loading", () => {
    state.seededHostIds = ["host-a"];
    renderSweep();

    const popover = openHostPopover();
    fireEvent.click(within(popover).getByRole("option", { name: /Studio/ }));

    expect(lastCensusHostId()).toBe("host-b");
  });

  it("blocks switching during a refresh without marking healthy hosts unavailable", () => {
    state.refreshing = true;
    renderSweep();
    const popover = within(openHostPopover());
    const studio = () => popover.getByRole("option", { name: /Studio/ });
    const detail = studio().textContent;
    fireEvent.click(screen.getByTestId("sweep-worktrees-refresh"));

    expect(screen.getByTestId("sweep-host-chip").hasAttribute("disabled")).toBe(
      true,
    );
    expect(popover.getByText("Wait for the refresh to finish.")).toBeDefined();
    expect(studio().textContent).toBe(detail);
    expect(studio().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(studio());
    expect(state.hostReadCount).toBe(0);
    expect(lastCensusHostId()).toBe("host-a");
  });

  it("freezes the host read-only in review, with Back as the only route", async () => {
    state.unproven = true;
    renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));

    // Review is a receipt for ONE machine's proof; there is no control on it
    // that could aim that receipt somewhere else.
    expect(
      (await screen.findByTestId("sweep-review-host")).textContent,
    ).toContain("On Laptop");
    expect(screen.queryByTestId("sweep-host-chip")).toBeNull();
    expect(screen.getByTestId("sweep-worktrees-back")).toBeTruthy();
  });

  it("keeps a reviewed session when the SURFACE's own host fails over", async () => {
    state.unproven = true;
    const view = renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    expect(
      (await screen.findByTestId("sweep-review-host")).textContent,
    ).toContain("On Laptop");

    // History's surface props are the app-wide effective host. Laptop dies,
    // selection fails over to Studio, and the props this dialog was opened
    // with now describe a different machine.
    view.rerender(
      sweep({
        client: clientAddressing("host-b"),
        hostId: "host-b",
      }),
    );

    // Following that would move the dialog's session key, and
    // `applySelectionRetarget` would throw away a proof somebody is part-way
    // through confirming - with no gesture from anybody.
    expect(screen.getByTestId("sweep-review-host").textContent).toContain(
      "On Laptop",
    );
    expect(lastCensusHostId()).toBe("host-a");
  });

  it("says it cannot reach a settled host, rather than that it is clean", () => {
    const view = renderSweep();
    const popover = openHostPopover();
    fireEvent.click(within(popover).getByRole("option", { name: /Studio/ }));
    expect(lastCensusHostId()).toBe("host-b");

    // Studio leaves the directory with its census already on screen.
    state.unresolvableHostIds = ["host-b"];
    view.rerender(sweep(SURFACE_ON_A));

    // The dialog holds the host it was pointed at and says what happened. It
    // does NOT slide back to Laptop, and it does not claim Studio is clean -
    // the census never ran.
    expect(
      screen.getByTestId("sweep-worktrees-host-unreachable").textContent,
    ).toContain("Can't reach Studio");
    expect(screen.queryByTestId("sweep-worktrees-empty")).toBeNull();
    expect(screen.getByTestId("sweep-host-chip").textContent).toContain(
      "on Studio",
    );
  });

  it("lets a HELD confirmation proceed once a sweep starts on the current host", () => {
    const view = renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    const popover = openHostPopover();
    fireEvent.click(within(popover).getByRole("option", { name: /Studio/ }));
    expect(screen.getByTestId("sweep-host-switch-confirm")).toBeTruthy();

    // Another surface begins sweeping one of these rows while the question
    // sits there. Leaving the host is exactly what the sweep does not block.
    state.sweepingByHost = { "host-a": ["/wt/a"] };
    view.rerender(sweep(SURFACE_ON_A));

    const confirm = screen.getByTestId("sweep-host-switch-confirm-action");
    expect(confirm.hasAttribute("disabled")).toBe(false);
    fireEvent.click(confirm);
    expect(lastCensusHostId()).toBe("host-b");
    expect(screen.getByTestId("sweep-host-chip").textContent).toContain(
      "on Studio",
    );
  });

  it("refuses a HELD confirmation once a refresh starts under it", () => {
    renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    const popover = openHostPopover();
    fireEvent.click(within(popover).getByRole("option", { name: /Studio/ }));
    expect(screen.getByTestId("sweep-host-switch-confirm")).toBeTruthy();

    // The other cause of the same gap: the census under the question starts
    // being re-proved while it waits for an answer.
    state.refreshing = true;
    fireEvent.click(screen.getByTestId("sweep-worktrees-refresh"));

    const confirm = screen.getByTestId("sweep-host-switch-confirm-action");
    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.click(confirm);
    expect(lastCensusHostId()).toBe("host-a");
  });

  it("asks, on screen and cancellably, when the surface cannot name its host", () => {
    const view = render(sweep({ client: SURFACE_CLIENT, hostId: null }));

    // The dialog is UP. Rendering nothing here was the defect: the caller's
    // "sweep is open" state is only ever cleared from `onOpenChange`, so an
    // invisible wait is a request nobody can see, cancel, or wait out.
    expect(screen.getByTestId("sweep-worktrees-dialog")).toBeTruthy();
    expect(screen.getByTestId("sweep-host-chip").textContent).toContain(
      "Choose a host",
    );
    expect(
      screen.getByTestId("sweep-worktrees-host-unchosen").textContent,
    ).toBe("Choose a host to check its worktrees.");
    // Nothing is claimed about anyone's disk, because nothing was walked.
    expect(screen.queryByTestId("sweep-worktrees-empty")).toBeNull();
    expect(captured.censusHostIds.every((hostId) => hostId === null)).toBe(
      true,
    );

    view.rerender(sweep(SURFACE_ON_A));

    expect(screen.getByTestId("sweep-host-chip").textContent).toContain(
      "on Laptop",
    );
    expect(lastCensusHostId()).toBe("host-a");
  });

  it("says it is still finding hosts, cancellably, before the directory answers", () => {
    state.fleetResolved = false;
    const view = render(sweep(SURFACE_ON_A));

    expect(
      screen.getByTestId("sweep-worktrees-fleet-pending").textContent,
    ).toBe("Checking which hosts are available…");
    // No chip AT ALL - not even the unchosen one. We do not yet know whether
    // this account has a choice, and a chooser flashing at a single-host
    // install is the byte-identical promise broken for a query's length.
    expect(screen.queryByTestId("sweep-host-chip")).toBeNull();
    // Nothing is claimed about a disk, and nothing is walked.
    expect(screen.queryByTestId("sweep-worktrees-empty")).toBeNull();
    expect(captured.censusHostIds.every((hostId) => hostId === null)).toBe(
      true,
    );

    state.fleetResolved = true;
    view.rerender(sweep(SURFACE_ON_A));
    expect(screen.getByTestId("sweep-host-chip").textContent).toContain(
      "on Laptop",
    );
  });

  it("can be cancelled while the fleet is still pending", () => {
    state.fleetResolved = false;
    render(sweep(SURFACE_ON_A));

    fireEvent.click(screen.getByTestId("sweep-worktrees-cancel"));

    expect(captured.openChanges).toContain(false);
  });

  it("does not show a stale Review when a Task is reopened with no host", async () => {
    state.unproven = true;
    const view = renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    expect(await screen.findByTestId("sweep-review-host")).toBeTruthy();

    // Cancel parks the session, exactly as it does for an ordinary re-open.
    view.rerender(closedSweep());
    // Re-opened while the window cannot name its host: "no host" and "not
    // open" are both absences, and sharing one session key made this look
    // like the gap between two opens - so host A's Review survived, naming a
    // machine this dialog is no longer pointed at, over a Sweep button that
    // silently did nothing.
    view.rerender(sweep({ client: SURFACE_CLIENT, hostId: null }));

    expect(screen.queryByTestId("sweep-review-host")).toBeNull();
    expect(screen.queryByTestId("sweep-worktrees-back")).toBeNull();
    expect(
      screen.getByTestId("sweep-worktrees-host-unchosen").textContent,
    ).toBe("Choose a host to check its worktrees.");
  });

  it("does not show a stale Review when a Task is reopened before the fleet answers", async () => {
    state.unproven = true;
    const view = renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    expect(await screen.findByTestId("sweep-review-host")).toBeTruthy();

    view.rerender(closedSweep());
    state.fleetResolved = false;
    view.rerender(sweep(SURFACE_ON_A));

    // A pending dialog has no host, so that receipt must not paint over one
    // that is telling the person it has not started.
    expect(screen.queryByTestId("sweep-review-host")).toBeNull();
    expect(
      screen.getByTestId("sweep-worktrees-fleet-pending").textContent,
    ).toBe("Checking which hosts are available…");

    // ...and it must not come BACK when the fleet answers with the same host.
    // Hiding it only while pending would have left the parked session intact,
    // so the restored `host:A` key would match and the stale Review would
    // paint again the moment the directory replied.
    state.fleetResolved = true;
    view.rerender(sweep(SURFACE_ON_A));

    expect(screen.queryByTestId("sweep-review-host")).toBeNull();
    expect(screen.getByTestId("sweep-host-chip").textContent).toContain(
      "on Laptop",
    );
    expect(screen.getByTestId("sweep-worktrees-checkbox")).toBeTruthy();
  });

  it("withdraws a Review whose host stops answering, rather than offering it", async () => {
    state.unproven = true;
    const view = renderSweep();
    const popover = openHostPopover();
    fireEvent.click(within(popover).getByRole("option", { name: /Studio/ }));
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    expect(
      (await screen.findByTestId("sweep-review-host")).textContent,
    ).toContain("On Studio");

    // Studio leaves the directory with its Review on screen. The host is
    // SETTLED, so the flow holds it - and the dialog holds the snapshot too,
    // because its session key goes null and parks. What must not survive that
    // is the confirmation itself: a receipt for a proof we can no longer act
    // on, whose Sweep button would silently do nothing.
    state.unresolvableHostIds = ["host-b"];
    view.rerender(sweep(SURFACE_ON_A));

    expect(screen.queryByTestId("sweep-review-host")).toBeNull();
    expect(
      screen.getByTestId("sweep-worktrees-host-unreachable").textContent,
    ).toContain("Can't reach Studio");
  });

  it("does not restore a parked Review when a pending fleet resolves to ONE host", async () => {
    state.unproven = true;
    const view = renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    expect(await screen.findByTestId("sweep-review-host")).toBeTruthy();

    view.rerender(closedSweep());
    state.fleetResolved = false;
    view.rerender(sweep(SURFACE_ON_A));
    // The single-host resolution takes the `surface` arm, which carries no
    // host choice at all - so it is the arm most likely to look like the
    // dialog never lost its host.
    state.fleetResolved = true;
    state.connectableHostIds = ["host-a"];
    view.rerender(sweep(SURFACE_ON_A));

    expect(screen.queryByTestId("sweep-review-host")).toBeNull();
    expect(screen.queryByTestId("sweep-host-chip")).toBeNull();
    expect(screen.getByTestId("sweep-worktrees-checkbox")).toBeTruthy();
  });

  it("does not resume a parked Review when the same host is chosen afresh", async () => {
    state.unproven = true;
    const view = renderSweep();
    fireEvent.click(screen.getByTestId("sweep-worktrees-checkbox"));
    fireEvent.click(screen.getByTestId("sweep-worktrees-confirm"));
    expect(await screen.findByTestId("sweep-review-host")).toBeTruthy();

    view.rerender(closedSweep());
    view.rerender(sweep({ client: SURFACE_CLIENT, hostId: null }));
    const popover = openHostPopover();
    // The flat list has no grouping while unchosen either - every host,
    // including the window's own machine, is a plain row in the popover.
    fireEvent.click(within(popover).getByRole("option", { name: /Laptop/ }));

    // Answering "which host" with the SAME machine still has to land on
    // Choose. Without an identity of its own, the unchosen detour reads as the
    // closed gap - so picking Laptop would resume a receipt from before the
    // question was asked, which is not what the person just agreed to.
    expect(lastCensusHostId()).toBe("host-a");
    expect(screen.queryByTestId("sweep-review-host")).toBeNull();
    expect(screen.getByTestId("sweep-worktrees-checkbox")).toBeTruthy();
  });

  it("lets you answer the unchosen question from the popover", () => {
    render(sweep({ client: SURFACE_CLIENT, hostId: null }));

    const popover = openHostPopover();
    fireEvent.click(within(popover).getByRole("option", { name: /Studio/ }));

    expect(lastCensusHostId()).toBe("host-b");
    expect(screen.getByText("branch-wt-b")).toBeTruthy();
  });

  it("can be cancelled from the unchosen state, which is what disarms the caller", () => {
    render(sweep({ client: SURFACE_CLIENT, hostId: null }));

    fireEvent.click(screen.getByTestId("sweep-worktrees-cancel"));

    // `onOpenChange(false)` is the ONLY thing that clears the caller's pending
    // sweep, so this is the whole recovery path.
    expect(captured.openChanges).toContain(false);
  });
});
