import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import userEvent from "@testing-library/user-event";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import {
  sandboxSummarySchema,
  type SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { TaskHostRow } from "@traycer/protocol/host/task-host-summary";
import type { HostStatusSessions } from "@traycer/protocol/host/status/contracts";
import {
  agentSessionFixture,
  terminalSessionFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { SandboxConfigurations } from "@/hooks/sandboxes/use-sandbox-configurations";
import type { TaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import {
  listEpicTerminalDurableCreateJobsForEpic,
  resetEpicTerminalDurableCreatesForTests,
} from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import {
  hoverAlsoInTask,
  hoverTaskConfiguration,
  hoverTodayCost,
  KEEP_THIS_SANDBOX,
  reachSentence,
  REACH_UNNAMED_HOSTS,
  SESSIONS_UNKNOWN,
  shortPriceLabel,
  TASK_FILES,
} from "@/lib/sandboxes/sandbox-strings";
import {
  clearSandboxPageRequest,
  useSandboxPageRequestStore,
} from "@/stores/sandboxes/sandbox-page-request-store";

/**
 * Only the nondeterministic boundaries are replaced: the cloud reads, the host
 * RPCs, auth and the tile/panel openers. The projection choice and the host
 * section are the real ones.
 */
interface HoverEpicChat {
  readonly id: string;
  readonly hostId: string;
  readonly title: string;
}

const h = vi.hoisted(() => {
  const NO_CONFIGURATIONS: SandboxConfigurations = {
    configurations: [{ kind: "personal" }],
    teamEnvironmentIds: new Set(),
    complete: false,
    personalEnvironmentId: null,
  };
  const state: {
    sandboxes: SandboxSummary[];
    taskHosts: object;
    cost: object[];
    busySessionCount: number | null;
    sessions: HostStatusSessions | null;
    statusUpdatedAt: number | null;
    listUpdatedAt: number | null;
    listFetching: boolean;
    refetchAgents: Mock;
    refetchTerminals: Mock;
    agents: object[];
    terminals: object[];
    teams: object[];
    registryOwner: object | null;
    configurations: SandboxConfigurations;
    queriedMethods: string[];
    setPanel: Mock;
    openTile: Mock;
    chats: Record<string, HoverEpicChat>;
  } = {
    sandboxes: [],
    taskHosts: { kind: "none" },
    cost: [],
    busySessionCount: null,
    sessions: null,
    statusUpdatedAt: null,
    listUpdatedAt: null,
    listFetching: false,
    refetchAgents: vi.fn(),
    refetchTerminals: vi.fn(),
    agents: [],
    terminals: [],
    teams: [],
    registryOwner: { kind: "team", name: "Acme" },
    configurations: NO_CONFIGURATIONS,
    queriedMethods: [],
    setPanel: vi.fn(),
    openTile: vi.fn(),
    chats: {
      "agent-1": { id: "agent-1", hostId: "host-t", title: "Reviewer" },
      "agent-2": { id: "agent-2", hostId: "host-t", title: "Planner" },
      "agent-3": { id: "agent-3", hostId: "host-sbx", title: "Creator" },
    },
  };
  return state;
});

const EPIC_ID = "epic-1";
const assistant = vi.hoisted(() => ({ task: false }));
vi.mock("@/hooks/epic/use-is-assistant-task", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-is-assistant-task")
  >()),
  useIsAssistantTask: (epicId: string | null) =>
    assistant.task && epicId === EPIC_ID,
}));

const viewport = vi.hoisted(() => ({ phone: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => viewport.phone,
  isMobileViewport: () => viewport.phone,
}));

vi.mock("@/hooks/sandboxes/use-sandbox-list-query", () => ({
  useSandboxRow: (field: "hostId" | "id", id: string | null) =>
    h.sandboxes.find((row) => row[field] === id),
}));
vi.mock("@/hooks/epic/use-task-hosts-view", () => ({
  useTaskHostsView: () => h.taskHosts,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-costs-query", () => ({
  useSandboxCosts: () => ({ data: { sandboxes: h.cost } }),
}));
vi.mock("@/hooks/sandboxes/use-refresh-sandbox-costs", () => ({
  useRefreshSandboxCosts: () => undefined,
}));
vi.mock("@/hooks/sandboxes/use-sandbox-catalogue-query", () => ({
  useSandboxCatalogue: () => ({
    data: {
      providers: [
        { provider: "firecracker", os: ["linux"], suspendFidelity: "memory" },
      ],
    },
  }),
}));
vi.mock("@/hooks/auth/use-registered-hosts-query", () => ({
  useRegisteredHosts: () => ({
    data: {
      hosts: [{ hostId: "host-sbx", owner: h.registryOwner ?? undefined }],
    },
  }),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-configurations")
      >();
    return { ...actual, useSandboxConfigurations: () => h.configurations };
  },
);
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/hooks/host/use-host-query", () => ({
  useHostQuery: (args: { readonly method: string }) => {
    h.queriedMethods.push(args.method);
    if (args.method === "host.status") {
      return {
        isError: false,
        dataUpdatedAt: h.statusUpdatedAt ?? Date.now(),
        data:
          h.busySessionCount === null
            ? undefined
            : {
                busySessionCount: h.busySessionCount,
                sessions: h.sessions,
              },
      };
    }
    const snapshot = {
      isError: false,
      isFetching: h.listFetching,
      dataUpdatedAt: h.listUpdatedAt ?? Date.now(),
    };
    if (args.method === "agent.list") {
      return {
        ...snapshot,
        refetch: h.refetchAgents,
        data: { agents: h.agents },
      };
    }
    return {
      ...snapshot,
      refetch: h.refetchTerminals,
      data: { sessions: h.terminals },
    };
  },
}));
vi.mock("@/hooks/use-epic-store", () => ({
  useMaybeEpicStore: (
    selector: (state: {
      readonly chats: { readonly byId: Record<string, HoverEpicChat> };
    }) => unknown,
  ) =>
    selector({
      chats: { byId: h.chats },
    }),
}));
const authStoreMock = vi.hoisted(() => {
  type Listener = (next: AuthStoreState, previous: AuthStoreState) => void;
  type AuthStoreState = {
    status: string;
    contextMetadata: { userId: string; username: string } | null;
    cloudVerdictLoss: string | null;
    shareableTeams: readonly object[];
  };
  const state: AuthStoreState = {
    status: "signed-in",
    contextMetadata: { userId: "user-1", username: "user-1" },
    cloudVerdictLoss: null,
    shareableTeams: [],
  };
  const listeners = new Set<Listener>();
  return {
    state,
    subscribe: (listener: Listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
});
vi.mock("@/stores/auth/auth-store", () => ({
  useAuthStore: Object.assign(
    function useAuthStoreMock<T>(
      selector: (state: typeof authStoreMock.state) => T,
    ): T {
      return selector({ ...authStoreMock.state, shareableTeams: h.teams });
    },
    // The landing draft store reads and follows the account as it loads.
    {
      getState: () => ({ ...authStoreMock.state, shareableTeams: h.teams }),
      subscribe: authStoreMock.subscribe,
    },
  ),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: h.openTile }),
}));
vi.mock("@/components/epic-canvas/view-tab-context", () => ({
  useEpicViewTabId: () => "tab-1",
}));
vi.mock("@/stores/epics/left-panel-store", () => ({
  useEpicLeftPanelStore: (selector: (state: unknown) => unknown) =>
    selector({ setActivePanelIdAndExpand: h.setPanel }),
}));
vi.mock("@/components/hosts/sandbox-confirm-dialogs", () => ({
  SandboxKeepDialog: (props: { readonly sandbox: { readonly id: string } }) => (
    <div data-testid="keep-dialog">{props.sandbox.id}</div>
  ),
}));

const worktreeTooltipSpy = vi.hoisted(() => vi.fn());
vi.mock("@/components/worktree/worktree-owner-metadata", () => ({
  WorktreeOwnerMetadataTooltip: (props: {
    readonly trigger: React.ReactElement;
    readonly hostSection?: React.ReactNode;
    readonly supplementalContent: React.ReactNode | null;
    readonly side: "top" | "right" | "bottom" | "left";
  }) => {
    worktreeTooltipSpy(props);
    return (
      <div data-testid="worktree-owner-tooltip" data-side={props.side}>
        {props.trigger}
        <div data-testid="worktree-host-section">{props.hostSection}</div>
        <div data-testid="worktree-supplemental">
          {props.supplementalContent}
        </div>
      </div>
    );
  },
}));

import { AgentHoverTooltip } from "@/components/epic-canvas/sidebar/agent-hover-tooltip";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { hostSandboxStateWord } from "@traycer/protocol/host/host-status";

interface HoverOverrides {
  readonly hostId: string | null;
  readonly ownerKind: "chat" | "terminal-agent" | null;
  readonly ownerHostUnreachable: boolean;
  readonly side: "top" | "right" | "bottom" | "left";
  readonly extraContent: React.ReactElement | null;
}

const NO_EXTRA: Pick<HoverOverrides, "extraContent"> = { extraContent: null };

function hoverTree(overrides: HoverOverrides) {
  return (
    <TooltipProvider>
      <AgentHoverTooltip
        trigger={<button type="button">Reviewer</button>}
        epicId={EPIC_ID}
        nodeId="agent-1"
        nodeName="Reviewer"
        hostId={overrides.hostId}
        ownerHostUnreachable={overrides.ownerHostUnreachable}
        ownerKind={overrides.ownerKind}
        extraContent={overrides.extraContent}
        side={overrides.side}
      />
    </TooltipProvider>
  );
}

function renderHover(overrides: HoverOverrides) {
  return render(hoverTree(overrides));
}

afterEach(() => {
  h.queriedMethods.length = 0;
  cleanup();
  resetEpicTerminalDurableCreatesForTests();
  worktreeTooltipSpy.mockClear();
  h.sandboxes = [];
  h.taskHosts = { kind: "none" };
  h.cost = [];
  h.busySessionCount = null;
  h.sessions = null;
  h.statusUpdatedAt = null;
  h.listUpdatedAt = null;
  h.listFetching = false;
  h.refetchAgents.mockClear();
  h.refetchTerminals.mockClear();
  vi.useRealTimers();
  h.agents = [];
  h.terminals = [];
  h.teams = [];
  h.registryOwner = { kind: "team", name: "Acme" };
  h.configurations = {
    configurations: [{ kind: "personal" }],
    teamEnvironmentIds: new Set(),
    complete: false,
    personalEnvironmentId: null,
  };
  h.setPanel.mockClear();
  clearSandboxPageRequest();
  h.openTile.mockClear();
  h.chats = {
    "agent-1": { id: "agent-1", hostId: "host-t", title: "Reviewer" },
    "agent-2": { id: "agent-2", hostId: "host-t", title: "Planner" },
    "agent-3": { id: "agent-3", hostId: "host-sbx", title: "Creator" },
  };
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  viewport.phone = false;
  assistant.task = false;
});

/**
 * ONE hover for both the Agents navigator and the graph nodes. These pin the
 * precedence the sidebar established, so extracting it cannot quietly change
 * what either surface shows.
 */
describe("AgentHoverTooltip", () => {
  it("prefers owner metadata", () => {
    renderHover({
      hostId: "host-a",
      ownerHostUnreachable: false,
      ownerKind: "chat",
      side: "top",
      ...NO_EXTRA,
    });

    expect(
      screen.getByTestId("worktree-owner-tooltip").getAttribute("data-side"),
    ).toBe("top");
    expect(worktreeTooltipSpy).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Reviewer" }),
    );
    expect(screen.getByRole("button", { name: "Reviewer" })).toBeDefined();
  });

  it("still shows the NAME on hover for an unreachable owner", async () => {
    // Never a bare trigger: sidebar rows and graph nodes truncate, so the
    // tooltip is the only place a long agent name is readable - and an offline
    // machine does not make its agent's name less true.
    renderHover({
      hostId: "host-a",
      ownerHostUnreachable: true,
      ownerKind: "chat",
      side: "top",
      ...NO_EXTRA,
    });

    const trigger = screen.getByRole("button", { name: "Reviewer" });
    await userEvent.hover(trigger);
    expect(await screen.findAllByText("Reviewer")).not.toHaveLength(0);
  });

  it("renders the bare trigger when there is nothing to show", async () => {
    renderHover({
      hostId: null,
      ownerHostUnreachable: false,
      ownerKind: null,
      side: "top",
      ...NO_EXTRA,
    });

    expect(screen.queryByTestId("worktree-owner-tooltip")).toBeNull();
    const trigger = screen.getByRole("button", { name: "Reviewer" });
    await userEvent.hover(trigger);
  });

  it("puts the caller content under the owner metadata", () => {
    renderHover({
      hostId: "host-a",
      ownerHostUnreachable: false,
      ownerKind: "chat",
      side: "top",
      extraContent: (
        <span data-testid="caller-extra">Working · large model</span>
      ),
    });

    const supplemental = screen.getByTestId("worktree-supplemental");
    expect(supplemental.textContent).toContain("Working · large model");
  });

  it("keeps the trigger's own click working under the tooltip", async () => {
    const onClick = vi.fn();
    render(
      <TooltipProvider>
        <AgentHoverTooltip
          trigger={
            <button type="button" onClick={onClick}>
              Reviewer
            </button>
          }
          epicId={EPIC_ID}
          nodeId="agent-1"
          nodeName="Reviewer"
          hostId={null}
          ownerHostUnreachable={false}
          ownerKind={null}
          extraContent={null}
          side="top"
        />
      </TooltipProvider>,
    );

    // The graph node's detail-panel click and the sidebar's row click both live
    // on the trigger; a tooltip that swallowed them would break both surfaces.
    await userEvent.click(screen.getByRole("button", { name: "Reviewer" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("keeps the sidebar metadata hover on the right", () => {
    renderHover({
      hostId: "host-a",
      ownerHostUnreachable: false,
      ownerKind: "chat",
      side: "right",
      ...NO_EXTRA,
    });

    expect(
      screen.getByTestId("worktree-owner-tooltip").getAttribute("data-side"),
    ).toBe("right");
  });

  it("keeps the agent name alongside extra content in the fallback tooltip", async () => {
    // Regression coverage: the fallback branch used to drop the name whenever
    // a caller supplied `extraContent`, because the label collapsed to just
    // the extra node. Both have to survive - the extra line is appended
    // UNDER the name, never in place of it.
    renderHover({
      hostId: null,
      ownerKind: null,
      ownerHostUnreachable: false,
      side: "top",
      extraContent: (
        <span data-testid="caller-extra">Working · large model</span>
      ),
    });

    await userEvent.hover(screen.getByRole("button", { name: "Reviewer" }));

    // Wait for the tooltip content to actually mount before counting - the
    // trigger's own "Reviewer" already exists in the document, so a plain
    // findAllByText resolves on that single match without ever waiting for
    // the tooltip to open.
    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toContain("Reviewer");
    expect(tooltip.textContent).toContain("Working · large model");
    // One "Reviewer" is the trigger button's own label; the other is the
    // tooltip content TooltipWrapper renders on hover - so finding two is
    // what proves the name reached the tooltip rather than just the trigger.
    expect(screen.getAllByText("Reviewer")).toHaveLength(2);
  });

  it("keeps the agent name alongside extra content when the owner host is unreachable", async () => {
    // Same fallback branch, reached through the OTHER gate: an owner host that
    // cannot be reached degrades from the rich card to this same tooltip, so
    // the name-plus-extra guarantee has to hold here too.
    renderHover({
      hostId: "host-a",
      ownerKind: "chat",
      ownerHostUnreachable: true,
      side: "top",
      extraContent: (
        <span data-testid="caller-extra">Working · large model</span>
      ),
    });

    await userEvent.hover(screen.getByRole("button", { name: "Reviewer" }));

    const tooltip = await screen.findByRole("tooltip");
    expect(tooltip.textContent).toContain("Reviewer");
    expect(tooltip.textContent).toContain("Working · large model");
    expect(screen.getAllByText("Reviewer")).toHaveLength(2);
  });
});

function sandboxRow(overrides: Partial<SandboxSummary>): SandboxSummary {
  const parsed = sandboxSummarySchema.parse({
    id: "sbx-1",
    hostId: "host-sbx",
    kind: "agent",
    provider: "firecracker",
    region: "us",
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: 10240,
    displayName: "build-box",
    state: "awake",
    frozen: false,
    failureCode: null,
    idleMinutes: 30,
    destroyAfterRestingMinutes: 7 * 24 * 60,
    burst: false,
    createdByHostId: null,
    createdByAgentId: null,
    createdAt: 0,
    lastTransitionAt: Date.now() - 12 * 60_000,
    lastActivityAt: null,
    destroyedAt: null,
    priceMcPerHour: { awakeMc: 120, suspendedMc: 1, stoppedMc: 1 },
    createdBy: { userId: "user-1", displayName: "Sam" },
    wakePayer: { userId: "user-1", displayName: "Sam" },
  });
  return { ...parsed, ...overrides };
}

function taskHostRow(overrides: Partial<TaskHostRow>): TaskHostRow {
  return {
    hostId: "host-t",
    label: "team-box",
    principal: { kind: "team", id: "team-1" },
    reach: "same_principal",
    sandboxEnd: null,
    ...overrides,
  };
}

function tasksView(...hosts: readonly TaskHostRow[]): TaskHostsView {
  return { kind: "hosts", hosts };
}

function renderAgent(
  overrides: Pick<
    HoverOverrides,
    "hostId" | "ownerKind" | "ownerHostUnreachable"
  >,
) {
  return renderHover({
    ...overrides,
    side: "top",
    ...NO_EXTRA,
  });
}

function sameTaskNamesBox(card: HTMLElement): HTMLElement {
  const box = card.querySelector("div.max-h-40.overflow-y-auto");
  if (!(box instanceof HTMLElement)) {
    throw new Error("same-task names are not in a scrolling box");
  }
  expect(box.querySelector("details")).toBeNull();
  return box;
}

/** A host's Files open in File Tree, which the shipped layout leaves off. */
function showFileTree(): void {
  useLayoutStore.setState({
    ...DEFAULT_LAYOUT_SNAPSHOT,
    overrides: { railFileTree: { shown: "shown" } },
  });
}

describe("AgentHoverTooltip host section", () => {
  beforeEach(showFileTree);

  it("shows a growing sandbox's start and ceiling size in the sidebar hover", () => {
    h.sandboxes = [
      sandboxRow({
        id: "sbx-other",
        hostId: "host-other",
        cpus: 8,
        memoryMb: 16_384,
        diskMb: 51_200,
        priceMcPerHour: { awakeMc: 900, suspendedMc: 20, stoppedMc: 20 },
      }),
      sandboxRow({
        id: "sbx-1",
        hostId: "host-sbx",
        diskMb: 51_200,
        grows: { cpus: 16, memoryMb: 65_536 },
        priceMcPerHour: {
          awakeMc: 263,
          suspendedMc: 7,
          stoppedMc: 7,
          offer: { startAwakeMc: 135, ceilingAwakeMc: 1_444 },
        },
      }),
    ];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    expect(screen.getByTestId("worktree-host-section").textContent).toContain(
      "Sandbox · Linux · 2 vCPU · 4 GB, grows to 16 vCPU · 64 GB",
    );
  });

  it.each([
    {
      sandbox: "an awake agent's",
      burst: true,
      state: "awake",
      policy: /Suspends after 30 idle/,
      says: true,
    },
    {
      sandbox: "a failed agent's",
      burst: true,
      state: "failed",
      policy: /destroys itself after 30 idle/i,
      says: true,
    },
    {
      sandbox: "a suspended agent's",
      burst: true,
      state: "suspended",
      policy: /Suspends after 30 idle/,
      says: false,
    },
    {
      sandbox: "a suspended kept",
      burst: false,
      state: "suspended",
      policy: /Suspends after 30 idle/,
      says: true,
    },
  ] as const)(
    "states $sandbox sandbox's idle policy only where it applies",
    ({ burst, state, policy, says }) => {
      h.sandboxes = [sandboxRow({ burst, state })];
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });

      const section = screen.getByTestId("worktree-host-section");
      expect(section.textContent).toContain(hostSandboxStateWord(state));
      expect(within(section).queryByText(policy) !== null).toBe(says);
    },
  );

  describe("an agent's sandbox's idle and resting line", () => {
    const WEEK = 7 * 24 * 60;

    function hostSection(): HTMLElement {
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });
      return screen.getByTestId("worktree-host-section");
    }

    it.each([
      {
        name: "a setup build's, awake",
        row: { state: "awake", setupBuild: true },
        says: ["Removed when the setup build ends"],
        omits: ["Suspends after"],
      },
      {
        name: "a kept setup build's, awake",
        row: { state: "awake", burst: false, setupBuild: true },
        says: ["Removed when the setup build ends"],
        omits: ["Suspends after"],
      },
      {
        name: "a setup build's, at rest",
        row: { state: "suspended", setupBuild: true },
        says: ["Removed when the setup build ends"],
        omits: ["Suspends after"],
      },
      {
        name: "an agent's with no resting period, awake",
        row: {
          state: "awake",
          setupBuild: false,
          destroyAfterRestingMinutes: null,
        },
        says: ["Suspends after 30 idle min · kept until you destroy it"],
        omits: [],
      },
      {
        name: "an agent's with no resting period, at rest",
        row: {
          state: "suspended",
          setupBuild: false,
          destroyAfterRestingMinutes: null,
        },
        says: ["kept until you destroy it"],
        omits: ["Suspends after"],
      },
      {
        name: "an unreported agent's, awake",
        row: { state: "awake", destroyAfterRestingMinutes: null },
        says: ["Suspends after 30 idle min"],
        omits: ["kept until you destroy it", "destroyed after"],
      },
      {
        name: "an unreported agent's, at rest",
        row: { state: "suspended", destroyAfterRestingMinutes: null },
        says: [],
        omits: [
          "kept until you destroy it",
          "destroyed after",
          "Suspends after",
        ],
      },
      {
        name: "an agent's with a resting period, awake",
        row: {
          state: "awake",
          setupBuild: false,
          destroyAfterRestingMinutes: WEEK,
        },
        says: [
          "Suspends after 30 idle min · destroyed after 7 days suspended or stopped",
        ],
        omits: [],
      },
      {
        name: "an agent's with a resting period, at rest",
        row: {
          state: "suspended",
          setupBuild: false,
          destroyAfterRestingMinutes: WEEK,
        },
        says: ["destroyed after 7 days suspended or stopped"],
        omits: ["Will be removed on"],
      },
      {
        name: "an agent's with a resting period and a date, at rest",
        row: {
          state: "suspended",
          setupBuild: false,
          destroyAfterRestingMinutes: WEEK,
          destroyAt: Date.UTC(2027, 0, 15, 12),
        },
        says: ["Will be removed on"],
        omits: ["destroyed after"],
      },
      {
        name: "a withdrawn agent's, awake",
        row: {
          state: "awake",
          setupBuild: false,
          destroyAfterRestingMinutes: WEEK,
          withdrawalEndsAt: Date.UTC(2027, 0, 15, 12),
        },
        says: ["Suspends after 30 idle min"],
        omits: ["destroyed after", "kept until you destroy it"],
      },
    ] as const)("says $name policy", ({ row, says, omits }) => {
      h.sandboxes = [sandboxRow({ burst: true, ...row })];
      const text = hostSection().textContent;
      for (const line of says) expect(text).toContain(line);
      for (const line of omits) expect(text).not.toContain(line);
    });

    it.each([
      {
        name: "an awake agent's",
        row: { burst: true, state: "awake", setupBuild: false },
        keeps: true,
      },
      {
        name: "an awake kept",
        row: { burst: false, state: "awake" },
        keeps: true,
      },
      {
        name: "a failed agent's",
        row: { burst: true, state: "failed", setupBuild: false },
        keeps: false,
      },
      {
        name: "an awake setup build's",
        row: { burst: true, state: "awake", setupBuild: true },
        keeps: false,
      },
    ] as const)(
      "says what a suspend keeps on $name sandbox: $keeps",
      ({ row, keeps }) => {
        h.sandboxes = [
          sandboxRow({ destroyAfterRestingMinutes: WEEK, ...row }),
        ];
        const text = hostSection().textContent;
        expect(text.includes(" · Suspend keeps memory")).toBe(keeps);
      },
    );

    it.each([null, "boot-timeout", "stop:provider-error"])(
      "gives a failed setup build's sandbox its build lifetime (%s)",
      (failureCode) => {
        h.sandboxes = [
          sandboxRow({
            burst: true,
            setupBuild: true,
            state: "failed",
            failureCode,
          }),
        ];
        expect(hostSection().textContent).toContain(
          "Removed when the setup build ends",
        );
        cleanup();
        h.sandboxes = [
          sandboxRow({
            burst: true,
            setupBuild: false,
            state: "failed",
            failureCode,
          }),
        ];
        expect(hostSection().textContent).toContain("destroys itself after");
      },
    );

    it("omits the idle and resting policy while an ordinary agent sandbox is being destroyed", () => {
      h.sandboxes = [
        sandboxRow({
          burst: true,
          setupBuild: false,
          state: "destroying",
          destroyAfterRestingMinutes: WEEK,
        }),
      ];
      expect(hostSection().textContent).not.toMatch(
        /idle min|kept until|Will be removed on|destroyed after/,
      );
    });

    const MOVING_STATES = ["destroying", "suspending", "stopping"] as const;

    it.each(MOVING_STATES)(
      "says a setup build's removal on an agent's sandbox that is %s",
      (state) => {
        h.sandboxes = [sandboxRow({ burst: true, setupBuild: true, state })];
        expect(hostSection().textContent).toContain(
          "Removed when the setup build ends",
        );
      },
    );

    describe.each([
      {
        form: "a removal date",
        row: {
          destroyAfterRestingMinutes: WEEK,
          destroyAt: Date.UTC(2027, 0, 15, 12),
        },
        line: "Will be removed on",
      },
      {
        form: "a 7-day resting period",
        row: { destroyAfterRestingMinutes: WEEK, destroyAt: null },
        line: "destroyed after 7 days suspended or stopped",
      },
      {
        form: "no resting period",
        row: { destroyAfterRestingMinutes: null, destroyAt: null },
        line: "kept until you destroy it",
      },
    ] as const)("an agent's sandbox with $form", ({ row, line }) => {
      it("shows its resting line once suspended", () => {
        h.sandboxes = [
          sandboxRow({
            burst: true,
            setupBuild: false,
            state: "suspended",
            ...row,
          }),
        ];
        expect(hostSection().textContent).toContain(line);
      });

      it.each(MOVING_STATES)("shows no resting line while %s", (state) => {
        h.sandboxes = [
          sandboxRow({ burst: true, setupBuild: false, state, ...row }),
        ];
        const text = hostSection().textContent;
        for (const resting of [
          "Will be removed on",
          "destroyed after 7 days suspended or stopped",
          "kept until you destroy it",
        ]) {
          expect(text).not.toContain(resting);
        }
      });
    });

    it.each([
      { name: "a setup build's", row: { setupBuild: true }, offered: false },
      {
        name: "a kept setup build's",
        row: { burst: false, setupBuild: true },
        offered: false,
      },
      {
        name: "an ordinary agent's",
        row: { setupBuild: false },
        offered: true,
      },
    ] as const)(
      "offers Keep on $name awake sandbox: $offered",
      ({ row, offered }) => {
        h.sandboxes = [sandboxRow({ burst: true, state: "awake", ...row })];
        hostSection();
        expect(
          screen.queryByRole("button", { name: KEEP_THIS_SANDBOX }) !== null,
        ).toBe(offered);
      },
    );
  });

  it.each([
    ["team-1", "paid by Acme"],
    ["gone", "Team account unavailable"],
    [null, "paid by you"],
  ] as const)(
    "names the private sandbox's payer %s independently of the current choice",
    (payerTeamId, expected) => {
      h.configurations = {
        ...h.configurations,
        personalEnvironmentId: "env-own",
      };
      h.teams = [{ teamId: "team-1", slug: "Acme", avatarUrl: null }];
      h.sandboxes = [
        sandboxRow({ environmentId: "env-own", createdBy: null, payerTeamId }),
      ];
      const { accountContext } = useAccountContextStore.getState();
      try {
        useAccountContextStore.setState({
          accountContext:
            payerTeamId === null
              ? { type: "TEAM", teamId: "team-1" }
              : { type: "PERSONAL" },
        });
        renderAgent({
          hostId: "host-sbx",
          ownerKind: "chat",
          ownerHostUnreachable: false,
        });
        expect(
          screen.getByTestId("worktree-host-section").textContent,
        ).toContain(expected);
      } finally {
        useAccountContextStore.setState({ accountContext });
      }
    },
  );

  it("does not infer a payer while teams load and keeps the viewer as creator", () => {
    h.sandboxes = [sandboxRow({})];
    h.cost = [{ sandboxId: "sbx-1", todayMillicredits: 2000 }];
    h.busySessionCount = 3;
    h.agents = [
      { id: "agent-3", hostId: "host-sbx", title: "Creator", active: true },
    ];
    h.terminals = [
      {
        sessionId: "t-1",
        title: "build",
        status: "running",
        sessionKind: "terminal",
      },
    ];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    const text = screen.getByTestId("worktree-host-section").textContent;
    expect(text).toContain("Host");
    expect(text).toContain("build-box");
    expect(text).toContain(hostSandboxStateWord("awake"));
    expect(text).toContain("unknown");
    expect(text).toContain(shortPriceLabel(120));
    expect(text).toContain("Sandbox · Linux · 2 vCPU · 4 GB");
    expect(text).toContain("started by you");
    expect(text).not.toContain("paid by you");
    expect(text).toMatch(/\d+ min awake/);
    expect(text).toContain(hoverTodayCost(2000));
    expect(text).toContain("Suspends after 30 idle min");
    expect(text).toContain("destroyed after 7 days suspended or stopped");
    const section = screen.getByTestId("worktree-host-section");
    expect(section.querySelector("details")).toBeNull();
    expect(within(section).getByText("Creator, build")).toBeDefined();
    expect(within(section).getByText("1 more in other tasks")).toBeDefined();
    expect(within(section).queryByTestId("agent-host-activity")).toBeNull();
    expect(screen.queryByRole("button", { name: "3 sessions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Creator, build" })).toBeNull();
    expect(h.refetchAgents).toHaveBeenCalled();
    expect(h.refetchTerminals).toHaveBeenCalled();
    expect(useSandboxPageRequestStore.getState().request).toBeNull();
    for (const name of ["Open terminal", "Files", "Details"]) {
      expect(screen.getByRole("button", { name })).toBeDefined();
    }
    expect(screen.queryByRole("button", { name: TASK_FILES })).toBeNull();
    expect(
      screen.queryByRole("button", { name: KEEP_THIS_SANDBOX }),
    ).toBeNull();
  });

  it("does not call a team sandbox paid by you when its team is named Personal", () => {
    h.configurations = {
      configurations: [
        { kind: "personal" },
        {
          kind: "team",
          teamId: "team-personal",
          teamName: "Personal",
          environmentId: "env-team-personal",
        },
      ],
      teamEnvironmentIds: new Set(["env-team-personal"]),
      complete: true,
      personalEnvironmentId: null,
    };
    h.sandboxes = [
      sandboxRow({
        environmentId: "env-team-personal",
        wakePayer: { userId: "user-1", displayName: "Sam" },
      }),
    ];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    const text = screen.getByTestId("worktree-host-section").textContent;
    expect(text).not.toContain("paid by");
    expect(text).toContain("started by you");
  });

  it("with File Tree shown, a sandbox host's Files button opens the File Tree panel", async () => {
    h.sandboxes = [sandboxRow({})];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    await userEvent.click(screen.getByRole("button", { name: "Files" }));

    expect(h.setPanel).toHaveBeenCalledWith("tab-1", "file-tree");
  });

  it("leaves a sandbox host's Files button out in the assistant task, which has no File Tree", () => {
    assistant.task = true;
    h.sandboxes = [sandboxRow({})];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    expect(screen.queryByRole("button", { name: "Files" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open terminal" })).toBeDefined();
  });

  describe("a task-only host's task files button, by the Artifacts panel", () => {
    async function renderTaskOnlyHost(): Promise<void> {
      h.taskHosts = tasksView(taskHostRow({}));
      renderAgent({
        hostId: "host-t",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });
      await userEvent.hover(screen.getByRole("button", { name: "Reviewer" }));
      await screen.findByRole("dialog", { name: "Reviewer" });
    }

    it("is offered while Artifacts shows", async () => {
      await renderTaskOnlyHost();

      expect(screen.getByRole("button", { name: TASK_FILES })).toBeDefined();
    });

    it("is left out on the desktop while Artifacts is switched off", async () => {
      useLayoutStore
        .getState()
        .setRegionValues("railArtifacts", { shown: "hidden" });
      await renderTaskOnlyHost();

      expect(screen.queryByRole("button", { name: TASK_FILES })).toBeNull();
    });

    it("stays on the phone, whose drawer offers Artifacts whatever the rail says", async () => {
      viewport.phone = true;
      useLayoutStore
        .getState()
        .setRegionValues("railArtifacts", { shown: "hidden" });
      await renderTaskOnlyHost();

      expect(screen.getByRole("button", { name: TASK_FILES })).toBeDefined();
    });
  });

  describe("with File Tree off", () => {
    beforeEach(() => {
      useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    });

    it("leaves a sandbox host's Files button out, with the rest of its actions", () => {
      h.sandboxes = [sandboxRow({})];
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });

      expect(screen.queryByRole("button", { name: "Files" })).toBeNull();
      for (const name of ["Open terminal", "Details"]) {
        expect(screen.getByRole("button", { name })).toBeDefined();
      }
    });

    it("keeps a task-only host's task files button", async () => {
      h.taskHosts = tasksView(taskHostRow({}));
      renderAgent({
        hostId: "host-t",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });

      await userEvent.hover(screen.getByRole("button", { name: "Reviewer" }));
      await screen.findByRole("dialog", { name: "Reviewer" });

      expect(screen.getByRole("button", { name: TASK_FILES })).toBeDefined();
    });
  });

  describe("the configuration line under the name", () => {
    const configuration = () =>
      screen.queryByTestId("agent-host-configuration")?.textContent;
    const renderHostSandbox = () => {
      h.sandboxes = [sandboxRow({ environmentId: "env-acme" })];
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });
    };

    it("reads Personal for a sandbox with no registry owner whose environment is outside every team's", () => {
      h.registryOwner = null;
      h.configurations = {
        configurations: [
          { kind: "personal" },
          {
            kind: "team",
            teamId: "team-1",
            teamName: "Acme",
            environmentId: "env-acme",
          },
        ],
        teamEnvironmentIds: new Set(["env-acme"]),
        complete: true,
        personalEnvironmentId: null,
      };
      h.sandboxes = [
        sandboxRow({ environmentId: "env-elsewhere", createdBy: null }),
      ];
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });
      expect(configuration()).toBe("Personal");
    });

    it("shows exactly unknown for a row a member started in an environment outside every team's", () => {
      h.registryOwner = null;
      h.configurations = {
        configurations: [
          { kind: "personal" },
          {
            kind: "team",
            teamId: "team-1",
            teamName: "Acme",
            environmentId: "env-acme",
          },
        ],
        teamEnvironmentIds: new Set(["env-acme"]),
        complete: true,
        personalEnvironmentId: null,
      };
      h.sandboxes = [sandboxRow({ environmentId: "env-elsewhere" })];
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });
      expect(configuration()).toBe("unknown");
    });

    it("uses the bound team environment even when the host registry names another owner", () => {
      h.registryOwner = { kind: "user", userId: "user-1" };
      h.configurations = {
        configurations: [
          { kind: "personal" },
          {
            kind: "team",
            teamId: "team-1",
            teamName: "Acme",
            environmentId: "env-acme",
          },
        ],
        teamEnvironmentIds: new Set(["env-acme"]),
        complete: true,
        personalEnvironmentId: null,
      };
      h.sandboxes = [sandboxRow({ environmentId: "env-acme" })];
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });
      expect(configuration()).toBe("Acme");
    });

    it("reads Personal for a bound environment outside every team", () => {
      h.registryOwner = { kind: "user", userId: "user-1" };
      h.configurations = {
        configurations: [{ kind: "personal" }],
        teamEnvironmentIds: new Set(),
        complete: true,
        personalEnvironmentId: null,
      };
      h.sandboxes = [
        sandboxRow({ environmentId: "env-elsewhere", createdBy: null }),
      ];
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });
      expect(configuration()).toBe("Personal");
    });

    it.each([
      { owner: null, label: "without a registry owner" },
      { owner: { kind: "user", userId: "user-1" }, label: "with a user owner" },
      {
        owner: { kind: "team", id: "team-1", name: "Acme" },
        label: "with a team owner",
      },
    ])(
      "shows exactly unknown for a missing environment id $label",
      ({ owner }) => {
        h.registryOwner = owner;
        h.sandboxes = [sandboxRow({ environmentId: null })];
        renderAgent({
          hostId: "host-sbx",
          ownerKind: "chat",
          ownerHostUnreachable: false,
        });
        expect(configuration()).toBe("unknown");
      },
    );

    it.each(["suspended", "stopped"] as const)(
      "keeps the summary's Personal configuration for a %s sandbox without a live status read",
      (state) => {
        h.configurations = {
          configurations: [{ kind: "personal" }],
          teamEnvironmentIds: new Set(),
          complete: true,
          personalEnvironmentId: null,
        };
        h.sandboxes = [
          sandboxRow({
            environmentId: "env-personal",
            createdBy: null,
            state,
          }),
        ];
        renderAgent({
          hostId: "host-sbx",
          ownerKind: "chat",
          ownerHostUnreachable: false,
        });
        expect(configuration()).toBe("Personal");
        expect(h.queriedMethods).not.toContain("environment.status");
      },
    );

    it("shows no configuration while a team has not answered", () => {
      h.registryOwner = null;
      h.sandboxes = [sandboxRow({ environmentId: "env-elsewhere" })];
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });
      expect(configuration()).toBeUndefined();
    });

    it("is a line under the name, not a badge beside it", () => {
      h.configurations = {
        configurations: [
          { kind: "personal" },
          {
            kind: "team",
            teamId: "team-1",
            teamName: "Acme",
            environmentId: "env-acme",
          },
        ],
        teamEnvironmentIds: new Set(["env-acme"]),
        complete: true,
        personalEnvironmentId: null,
      };
      h.sandboxes = [sandboxRow({ environmentId: "env-acme" })];
      renderHostSandbox();
      const line = screen.getByTestId("agent-host-configuration");
      expect(line.textContent).toBe("Acme");
      expect(line.tagName).toBe("P");
      expect(screen.getByText("build-box").parentElement?.contains(line)).toBe(
        false,
      );
    });
  });

  it("reads a day's cost below a cent as under $0.01 and a cent or more in dollars", () => {
    h.sandboxes = [sandboxRow({})];
    h.cost = [{ sandboxId: "sbx-1", todayMillicredits: 3 }];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });
    expect(screen.getByTestId("worktree-host-section").textContent).toContain(
      " · under $0.01 today",
    );
    cleanup();
    h.cost = [{ sandboxId: "sbx-1", todayMillicredits: 20 }];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });
    expect(screen.getByTestId("worktree-host-section").textContent).toContain(
      " · $0.02 today",
    );
  });

  describe("what runs on the host", () => {
    function renderAwake(): void {
      h.sandboxes = [sandboxRow({})];
      h.busySessionCount = 2;
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });
    }

    it("shows agents and terminals on the host, after the idle policy", () => {
      h.sessions = {
        agents: [agentSessionFixture({})],
        terminals: [terminalSessionFixture({})],
      };
      renderAwake();

      const section = screen.getByTestId("worktree-host-section");
      expect(section.querySelector("details")).toBeNull();
      const activity = within(section).getByTestId("agent-host-activity");
      expect(activity.textContent).toBe("1 agent and 1 terminal on it");
      expect(section.textContent).toContain("2 more in other tasks");
      expect(section.textContent).not.toContain("4 sessions");
      const idle = within(section).getByText("Suspends after 30 idle min", {
        exact: false,
      });
      expect(
        idle.compareDocumentPosition(activity) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("shows the busy remainder when the host lists one terminal", () => {
      h.sessions = {
        agents: [],
        terminals: [terminalSessionFixture({})],
      };
      renderAwake();

      const section = screen.getByTestId("worktree-host-section");
      expect(section.querySelector("details")).toBeNull();
      expect(
        within(section).getByTestId("agent-host-activity").textContent,
      ).toBe("1 terminal on it");
      expect(section.textContent).toContain("2 more in other tasks");
      expect(section.textContent).not.toContain("3 sessions");
    });

    it("shows the busy remainder when the host sends no list", () => {
      h.sessions = null;
      renderAwake();

      const section = screen.getByTestId("worktree-host-section");
      expect(section.querySelector("details")).toBeNull();
      expect(section.textContent).toContain("2 more in other tasks");
      expect(within(section).queryByTestId("agent-host-activity")).toBeNull();
    });

    it("shows the busy remainder when the host lists nothing", () => {
      h.sessions = { agents: [], terminals: [] };
      renderAwake();

      const section = screen.getByTestId("worktree-host-section");
      expect(section.querySelector("details")).toBeNull();
      expect(section.textContent).toContain("2 more in other tasks");
      expect(within(section).queryByTestId("agent-host-activity")).toBeNull();
    });

    it("draws nothing about sessions when the live report totals zero", () => {
      h.sessions = { agents: [], terminals: [] };
      h.sandboxes = [sandboxRow({})];
      h.busySessionCount = 0;
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });

      const section = screen.getByTestId("worktree-host-section");
      expect(section.querySelector("details")).toBeNull();
      expect(within(section).queryByTestId("agent-host-sessions")).toBeNull();
      expect(within(section).queryByTestId("agent-host-activity")).toBeNull();
      expect(section.textContent).not.toContain(SESSIONS_UNKNOWN);
      expect(section.textContent).not.toContain("0 sessions");
      expect(section.textContent).not.toContain("more in other tasks");
    });
  });

  it("opens a terminal tile on a resting sandbox, whose create waits for the host's cwd", async () => {
    h.sandboxes = [sandboxRow({ state: "suspended" })];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    await userEvent.click(
      screen.getByRole("button", { name: "Open terminal" }),
    );
    expect(h.openTile).toHaveBeenCalledTimes(1);
    const [intent] = h.openTile.mock.calls[0] as [
      { readonly node: { readonly type: string; readonly hostId: string } },
    ];
    expect(intent.node).toMatchObject({ type: "terminal", hostId: "host-sbx" });
    expect(
      listEpicTerminalDurableCreateJobsForEpic("epic-1").map((job) => [
        job.hostId,
        job.cwd,
      ]),
    ).toEqual([["host-sbx", ""]]);
  });

  it("says sessions are unknown rather than inventing a count when no status is held", () => {
    h.sandboxes = [sandboxRow({})];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    expect(screen.getByTestId("worktree-host-section").textContent).toContain(
      SESSIONS_UNKNOWN,
    );
    expect(screen.queryByTestId("agent-host-sessions")).toBeNull();
  });

  it("opens Details for the row from the viewer's list", async () => {
    h.sandboxes = [sandboxRow({})];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    await userEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(useSandboxPageRequestStore.getState().request).toEqual({
      sandboxId: "sbx-1",
      created: null,
      returnTo: null,
    });
  });

  it("shows only the approved label, configuration, reach and task files for a task-only host", async () => {
    h.teams = [{ teamId: "team-1", slug: "acme" }];
    h.taskHosts = tasksView(taskHostRow({ reach: "other_principal" }));
    renderAgent({
      hostId: "host-t",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    // A task row never authorizes the owner card: it is the plain card with the
    // host section, not the worktree tooltip.
    expect(screen.queryByTestId("worktree-owner-tooltip")).toBeNull();
    await userEvent.hover(screen.getByRole("button", { name: "Reviewer" }));
    const card = await screen.findByRole("dialog", { name: "Reviewer" });
    const text = card.textContent;

    expect(text).toContain("team-box");
    expect(text).toContain(hoverTaskConfiguration("acme"));
    expect(text).toContain(reachSentence(REACH_UNNAMED_HOSTS));
    const names = sameTaskNamesBox(card);
    expect(card.contains(names)).toBe(true);
    expect(names.className).toContain("max-h-40");
    expect(names.className).toContain("overflow-y-auto");
    expect(names.textContent).toBe(hoverAlsoInTask("Planner"));
    expect(card.querySelector("details")).toBeNull();
    expect(screen.queryByTestId("agent-host-sessions")).toBeNull();

    expect(screen.getByRole("button", { name: TASK_FILES })).toBeDefined();
    for (const name of ["Open terminal", "Details", KEEP_THIS_SANDBOX]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(text).not.toMatch(/\$|paid by|vCPU|started by|awake|Suspends/);

    await userEvent.click(screen.getByRole("button", { name: TASK_FILES }));
    expect(h.setPanel).toHaveBeenCalledWith("tab-1", "artifacts");
  });

  it("keeps a long same-task name list scrolling inside the inline box", async () => {
    const titles = [
      "Planner alpha with a long name",
      "Planner beta with a long name",
      "Planner gamma with a long name",
      "Planner delta with a long name",
      "Planner epsilon with a long name",
      "Planner zeta with a long name",
      "Planner eta with a long name",
      "Planner theta with a long name",
    ];
    const chats: Record<string, HoverEpicChat> = {
      "agent-1": { id: "agent-1", hostId: "host-t", title: "Reviewer" },
    };
    for (const [index, title] of titles.entries()) {
      const id = `agent-extra-${index}`;
      chats[id] = { id, hostId: "host-t", title };
    }
    h.chats = chats;
    h.teams = [{ teamId: "team-1", slug: "acme" }];
    h.taskHosts = tasksView(taskHostRow({ reach: "other_principal" }));
    renderAgent({
      hostId: "host-t",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    await userEvent.hover(screen.getByRole("button", { name: "Reviewer" }));
    const card = await screen.findByRole("dialog", { name: "Reviewer" });
    const names = sameTaskNamesBox(card);
    expect(names.textContent).toBe(hoverAlsoInTask(titles.join(", ")));
    expect(names.className).toContain("max-h-40");
    expect(names.className).toContain("overflow-y-auto");
    expect(card.querySelector("details")).toBeNull();
    expect(screen.queryByTestId("agent-host-sessions")).toBeNull();
  });

  it("reads a destroyed task-only host as destroyed, with Details, and offers no host actions", async () => {
    h.taskHosts = tasksView(
      taskHostRow({
        sandboxEnd: {
          state: "destroyed",
          destroyedAt: Date.UTC(2026, 9, 27, 6, 21),
          cause: "resting",
          actor: null,
          idleMinutes: null,
        },
      }),
    );
    renderAgent({
      hostId: "host-t",
      ownerKind: "chat",
      ownerHostUnreachable: true,
    });

    await userEvent.hover(screen.getByRole("button", { name: "Reviewer" }));
    const card = await screen.findByRole("dialog", { name: "Reviewer" });

    expect(card.textContent).toContain("team-box");
    expect(card.textContent).toContain("destroyed");
    expect(within(card).getByRole("button", { name: "Details" })).toBeDefined();
    expect(within(card).queryByRole("button", { name: TASK_FILES })).toBeNull();
    expect(card.textContent).not.toContain(reachSentence(REACH_UNNAMED_HOSTS));
  });

  it("opens the destroyed host's Details with its name, time, cause and actor through a real click", async () => {
    h.taskHosts = tasksView(
      taskHostRow({
        sandboxEnd: {
          state: "destroyed",
          destroyedAt: new Date(2026, 9, 27, 6, 21).getTime(),
          cause: "verb",
          actor: "Ada",
          idleMinutes: null,
        },
      }),
    );
    renderAgent({
      hostId: "host-t",
      ownerKind: "chat",
      ownerHostUnreachable: true,
    });

    await userEvent.hover(screen.getByRole("button", { name: "Reviewer" }));
    const card = await screen.findByRole("dialog", { name: "Reviewer" });
    await userEvent.click(
      within(card).getByRole("button", { name: "Details" }),
    );

    const details = await screen.findByTestId("task-sandbox-end-details");
    expect(details.textContent).toContain("team-box");
    expect(details.textContent).toContain(
      "team-box was destroyed on Oct 27 at 06:21 by Ada. Its files are gone; this conversation stays readable.",
    );
    // A destroyed host has no sandbox row to open: the viewer's sandbox
    // page is never asked for.
    expect(useSandboxPageRequestStore.getState().request).toBeNull();
  });

  it("names the configuration generically when the viewer is not in the team, and omits the reach sentence for a reachable host", async () => {
    h.taskHosts = tasksView(taskHostRow({ reach: "same_principal" }));
    renderAgent({
      hostId: "host-t",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    await userEvent.hover(screen.getByRole("button", { name: "Reviewer" }));
    const text = (await screen.findByRole("dialog", { name: "Reviewer" }))
      .textContent;

    expect(text).toContain(hoverTaskConfiguration(null));
    expect(text).not.toContain(reachSentence(REACH_UNNAMED_HOSTS));
  });

  it("shows no configuration badge for a user-owned task host", async () => {
    h.teams = [{ teamId: "team-1", slug: "acme" }];
    h.taskHosts = tasksView(
      taskHostRow({ principal: { kind: "user", id: "viewer" } }),
    );
    renderAgent({
      hostId: "host-t",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    await userEvent.hover(screen.getByRole("button", { name: "Reviewer" }));
    const card = await screen.findByRole("dialog", { name: "Reviewer" });

    expect(within(card).getByText("team-box")).toBeDefined();
    expect(within(card).queryByText("Personal", { exact: true })).toBeNull();
  });

  it("gives a person's own computer no host section", () => {
    h.taskHosts = tasksView(taskHostRow({ label: null }));
    renderAgent({
      hostId: "host-t",
      ownerKind: "chat",
      ownerHostUnreachable: false,
    });

    expect(screen.queryByText("Host")).toBeNull();
    expect(screen.getByTestId("worktree-owner-tooltip")).toBeDefined();
  });

  it("keeps the host section for an unreachable owner and drops owner metadata", async () => {
    h.sandboxes = [sandboxRow({})];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: "chat",
      ownerHostUnreachable: true,
    });

    expect(screen.queryByTestId("worktree-owner-tooltip")).toBeNull();
    await userEvent.hover(screen.getByRole("button", { name: "Reviewer" }));
    const text = (await screen.findByRole("dialog", { name: "Reviewer" }))
      .textContent;

    expect(text).toContain("build-box");
    expect(text).toContain(SESSIONS_UNKNOWN);
    expect(screen.queryByTestId("agent-host-sessions")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Files" }).hasAttribute("disabled"),
    ).toBe(true);
  });

  it("keeps the Keep dialog open after the hover card closes", async () => {
    h.sandboxes = [sandboxRow({ burst: true, createdByAgentId: "agent-3" })];
    renderAgent({
      hostId: "host-sbx",
      ownerKind: null,
      ownerHostUnreachable: false,
    });

    const trigger = screen.getByRole("button", { name: "Reviewer" });
    await userEvent.hover(trigger);
    await userEvent.click(
      await screen.findByRole("button", { name: KEEP_THIS_SANDBOX }),
    );
    expect(screen.getByTestId("keep-dialog").textContent).toBe("sbx-1");

    await userEvent.unhover(trigger);
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "Reviewer" })).toBeNull();
    });
    expect(screen.getByTestId("keep-dialog").textContent).toBe("sbx-1");
  });

  describe("held session snapshot", () => {
    const SHOWN = "Creator, build";

    function holdSessions(count: number, at: number): void {
      h.sandboxes = [sandboxRow({})];
      h.busySessionCount = count;
      h.statusUpdatedAt = at;
      h.listUpdatedAt = at;
      h.agents = [
        { id: "agent-3", hostId: "host-sbx", title: "Creator", active: true },
      ];
      h.terminals = [
        {
          sessionId: "t-1",
          title: "build",
          status: "running",
          sessionKind: "terminal",
        },
      ];
    }

    function sectionText(): string {
      return screen.getByTestId("worktree-host-section").textContent;
    }

    it("stops trusting a held host.status exactly 30 seconds after it was read", () => {
      vi.useFakeTimers();
      holdSessions(3, Date.now());
      renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });
      expect(sectionText()).toContain(SHOWN);
      expect(sectionText()).not.toContain(SESSIONS_UNKNOWN);
      expect(screen.queryByTestId("agent-host-sessions")).toBeNull();

      act(() => {
        vi.advanceTimersByTime(29_999);
      });
      expect(sectionText()).toContain(SHOWN);
      expect(sectionText()).not.toContain(SESSIONS_UNKNOWN);

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(sectionText()).toContain(SESSIONS_UNKNOWN);
      expect(sectionText()).not.toContain(SHOWN);
      expect(sectionText()).not.toContain("3 sessions");
      expect(screen.queryByTestId("agent-host-sessions")).toBeNull();
    });

    it("shows unknown while the task lists predate a newer held count, then the refreshed names", () => {
      const base = Date.now();
      holdSessions(3, base);
      const view = renderAgent({
        hostId: "host-sbx",
        ownerKind: "chat",
        ownerHostUnreachable: false,
      });
      // A fresh element each time, so React re-renders and re-reads the mocks.
      const rerenderSame = (current: typeof view): void => {
        current.rerender(
          hoverTree({
            hostId: "host-sbx",
            ownerKind: "chat",
            ownerHostUnreachable: false,
            side: "top",
            ...NO_EXTRA,
          }),
        );
      };
      expect(sectionText()).toContain(SHOWN);
      expect(sectionText()).toContain("1 more in other tasks");
      expect(screen.queryByTestId("agent-host-sessions")).toBeNull();
      // The held status asks the task lists to refresh once.
      expect(h.refetchAgents).toHaveBeenCalledTimes(1);
      expect(h.refetchTerminals).toHaveBeenCalledTimes(1);

      // A newer count lands while both snapshots are older than it: combining
      // them would call the new work "in other tasks".
      h.busySessionCount = 5;
      h.statusUpdatedAt = base + 1_000;
      rerenderSame(view);
      expect(sectionText()).toContain(SESSIONS_UNKNOWN);
      expect(screen.queryByTestId("agent-host-sessions")).toBeNull();
      expect(sectionText()).not.toContain("5 sessions");
      expect(sectionText()).not.toContain(SHOWN);
      expect(sectionText()).not.toContain("more in other tasks");
      expect(h.refetchAgents).toHaveBeenCalledTimes(2);
      expect(h.refetchTerminals).toHaveBeenCalledTimes(2);

      // A snapshot that is still being fetched is not current either.
      h.listUpdatedAt = base + 1_000;
      h.listFetching = true;
      rerenderSame(view);
      expect(sectionText()).toContain(SESSIONS_UNKNOWN);
      expect(screen.queryByTestId("agent-host-sessions")).toBeNull();
      expect(sectionText()).not.toContain("5 sessions");
      expect(sectionText()).not.toContain(SHOWN);
      expect(sectionText()).not.toContain("more in other tasks");

      h.listFetching = false;
      rerenderSame(view);
      expect(sectionText()).toContain(SHOWN);
      expect(sectionText()).toContain("3 more in other tasks");
      expect(screen.queryByTestId("agent-host-sessions")).toBeNull();
      expect(sectionText()).not.toContain(SESSIONS_UNKNOWN);
    });
  });
});
