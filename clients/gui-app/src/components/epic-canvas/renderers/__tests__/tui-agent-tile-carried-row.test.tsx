/**
 * A terminal agent shown only because the session that served its task was
 * swapped in place for a successor: before the successor's own terminal-agent
 * list confirms it, the tile may show it and attach to a live terminal, but
 * must not start, revive or restart one. The registry, both sessions' stores,
 * the tile and its terminal bootstrap are real; the host edge (the terminal
 * list, the create, prepare-launch and kill calls) is recorded by the test.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createElement, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostRpcRegistry } from "@/lib/host";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
} from "@/lib/registries/epic-session-registry";
import {
  mountEpicSession,
  openLoadedEpicSessionAtHost,
  replaceMountedEpicSession,
  tuiAgentListRow,
} from "@/lib/registries/test-support/epic-session-swap-test-support";
import { MEASURE_GRID_TIMEOUT_MS } from "@/hooks/agent/use-terminal-tile-bootstrap";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";

type PrepareLaunchRequest = RequestOfMethod<
  HostRpcRegistry,
  "agent.tui.prepareLaunch"
>;
type TerminalCreateRequest = RequestOfMethod<
  HostRpcRegistry,
  "terminal.create"
>;

const EPIC_ID = "epic-carried-terminal-row";
const AGENT_ID = "agent-1";
const VIEWER = "user-a";
const COMPUTER = "test-host";
const POOL = "host-pool";

/** What the host edge was asked, and what it reports. */
const host = vi.hoisted(() => ({
  prepareCalls: [] as unknown[],
  createCalls: [] as unknown[],
  killCalls: [] as { readonly sessionId: string }[],
  listedSessions: [] as {
    readonly sessionId: string;
    readonly sessionKind: "terminal-agent";
    readonly status: "running";
  }[],
}));

vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useHostClient: () => ({
    request: () => new Promise(() => {}),
    getActiveHostId: () => "test-host",
    getRequestContextUserId: () => "user-a",
    onChange: () => () => undefined,
  }),
  useHostDirectory: () => ({
    findById: () => ({
      hostId: "test-host",
      label: "Test host",
      kind: "local",
      websocketUrl: "ws://127.0.0.1:1/rpc",
      version: null,
      transportDialability: "dialable",
    }),
    onChange: () => ({ dispose: () => undefined }),
  }),
}));

vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: () => ({
    request: () => new Promise(() => {}),
    getActiveHostId: () => "test-host",
    getRequestContextUserId: () => "user-a",
    onChange: () => () => undefined,
  }),
}));

vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => ({
    hostId: "test-host",
    label: "Test host",
    kind: "local",
    websocketUrl: "ws://127.0.0.1:1/rpc",
    version: null,
    transportDialability: "dialable",
  }),
}));

vi.mock("@/lib/host-error-toast", () => ({
  toastFromHostError: vi.fn(),
}));

// A bare commit button, so a test can perform the gesture that asks the tile
// to restart its terminal: committing a folder change.
vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    HostWorkspaceSelector: (props: {
      readonly surface: {
        readonly onBindingCommitted: (paths: ReadonlyArray<string>) => void;
      };
    }) => (
      <button
        type="button"
        onClick={() => props.surface.onBindingCommitted(["/w/next"])}
      >
        Commit binding
      </button>
    ),
    ActiveHostWorkspaceControls: () => null,
  }),
);

vi.mock("@/hooks/agent/use-agent-stop-controls", () => ({
  useAgentStopControls: () => ({ self: null, descendants: [] }),
}));

vi.mock("@/hooks/terminal/use-terminal-list-query", () => ({
  useTerminalList: () => ({
    data: { sessions: host.listedSessions },
    isFetching: false,
    refetch: () => Promise.resolve({ data: { sessions: host.listedSessions } }),
  }),
}));

vi.mock("@/hooks/terminal/use-terminal-create-mutation", () => ({
  useTerminalCreate: () => ({
    isError: false,
    isIdle: true,
    isSuccess: false,
    error: null,
    reset: () => undefined,
    mutate: (input: TerminalCreateRequest) => {
      host.createCalls.push(input);
    },
  }),
}));

vi.mock("@/hooks/agent/use-prepare-tui-launch-mutation", () => ({
  useAgentStartTerminalSession: () => ({
    isError: false,
    isPending: false,
    isIdle: true,
    error: null,
    reset: () => undefined,
    mutateAsync: (input: PrepareLaunchRequest) => {
      host.prepareCalls.push(input);
      return new Promise(() => {});
    },
  }),
}));

vi.mock("@/hooks/terminal/use-terminal-kill-for-mutation", () => ({
  useTerminalKillFor: () => ({
    mutate: (
      input: { readonly sessionId: string },
      options: { readonly onSettled: () => void } | undefined,
    ) => {
      host.killCalls.push(input);
      options?.onSettled();
    },
  }),
}));

vi.mock(
  "@/lib/registries/terminal-session-registry",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/lib/registries/terminal-session-registry")
    >()),
    useTerminalSessionHandle: () => null,
  }),
);

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation: () => () => undefined,
}));

vi.mock("@/hooks/worktree/use-worktree-get-binding-query", () => ({
  useWorktreeGetBinding: () => ({
    data: { binding: null },
    isSuccess: true,
  }),
}));

vi.mock("@/hooks/worktree/use-worktree-set-local-mutation", () => ({
  useWorktreeSetLocal: () => ({ mutate: () => undefined, isPending: false }),
}));

vi.mock("@/hooks/agent/use-tui-fork-profile-support", () => ({
  useTuiForkProfileSupported: () => true,
}));

vi.mock(
  "@/hooks/agent/use-terminal-tile-bootstrap",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/agent/use-terminal-tile-bootstrap")
    >()),
    TerminalXtermHost: () => null,
  }),
);

// The measurement probe never reports, so the bootstrap's own budget for it
// (`MEASURE_GRID_TIMEOUT_MS`) is what lets a terminal start.
vi.mock("../terminal-grid-measure-probe", () => ({
  TerminalGridMeasureProbe: () => null,
}));

vi.mock("../terminal-agent-fork-dialog", () => ({
  TerminalAgentForkDialog: () => null,
}));

import { TuiAgentTile } from "../tui-agent-tile";
import { TabHostProvider } from "../../tab-host-provider";

function signedInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

/** Hands the tile whichever session the registry has mounted. */
function FollowMountedSession(props: { readonly children: ReactNode }) {
  const registry = __getOpenEpicRegistryForTests();
  const handle = useSyncExternalStore(
    (listener) => registry.subscribe(listener),
    () => registry.peek(EPIC_ID),
  );
  return createElement(EpicSessionContext.Provider, {
    value: handle,
    children: props.children,
  });
}

function agentRow(sessionState: "sleeping" | null) {
  return {
    ...tuiAgentListRow(AGENT_ID, "Claude agent"),
    hostId: COMPUTER,
    ...(sessionState === null
      ? {}
      : { sessionState, lastExit: "reaped" as const }),
  };
}

interface Swapped {
  readonly successor: OpenedStoreForTest;
  /** The successor's own terminal-agent list answering with the agent. */
  readonly answerWithAgent: () => void;
}

/**
 * The tile's task was served by `COMPUTER` and listed the agent; its session is
 * swapped for one served by `POOL`, which has not yet answered its own list.
 */
async function swapToSuccessor(
  sessionState: "sleeping" | null,
): Promise<Swapped> {
  const outgoing = openLoadedEpicSessionAtHost(EPIC_ID, COMPUTER);
  outgoing.store
    .getState()
    .applyTuiAgentRecords([agentRow(sessionState)], null);
  mountEpicSession(outgoing);
  await waitFor(() => {
    expect(outgoing.store.getState().tuiAgents.allIds).toEqual([AGENT_ID]);
  });
  const successor = openLoadedEpicSessionAtHost(EPIC_ID, POOL);
  act(() => {
    replaceMountedEpicSession(outgoing, successor);
  });
  await waitFor(() => {
    expect(successor.store.getState().tuiAgents.allIds).toEqual([AGENT_ID]);
  });
  return {
    successor,
    answerWithAgent: () => {
      act(() => {
        successor.store
          .getState()
          .applyTuiAgentRecords([agentRow(sessionState)], null);
      });
    },
  };
}

function renderTile(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <FollowMountedSession>
        <TooltipProvider>
          <TabHostProvider hostId={COMPUTER}>
            <TuiAgentTile
              viewTabId="tab-test"
              node={{
                id: AGENT_ID,
                instanceId: "inst-agent-1",
                type: "terminal-agent",
                name: "claude",
                hostId: COMPUTER,
              }}
              tileId="tile-1"
              isActive
            />
          </TabHostProvider>
        </TooltipProvider>
      </FollowMountedSession>
    </QueryClientProvider>,
  );
}

/**
 * A clock the test can advance. It also ticks on its own, because Testing
 * Library's `waitFor` and `findBy*` settle through a zero-delay timer a clock
 * that only moves when told would never fire.
 */
function installTileClock(): void {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout"],
    shouldAdvanceTime: true,
  });
}

/**
 * Runs the tile's terminal bootstrap past its measuring budget. From then on
 * nothing the bootstrap waits for is outstanding (the grid, the terminal list,
 * the host client), so a launch that has not happened is held back by the tile
 * alone.
 */
async function pastMeasureBudget(): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(MEASURE_GRID_TIMEOUT_MS + 1);
    await Promise.resolve();
  });
}

/**
 * Launch attempts: `agent.tui.prepareLaunch` calls, the first step of every
 * create, revive and restart. The mock never resolves, so `terminal.create`
 * is never reached, on the positive path either; a launch attempt is what is
 * observable.
 */
function launchAttempts(): number {
  return host.prepareCalls.length;
}

describe("<TuiAgentTile /> on a terminal agent carried across a session swap", () => {
  beforeEach(() => {
    __getOpenEpicRegistryForTests().disposeAll();
    signedInAs(VIEWER);
    host.prepareCalls.length = 0;
    host.createCalls.length = 0;
    host.killCalls.length = 0;
    host.listedSessions = [];
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    __getOpenEpicRegistryForTests().disposeAll();
    useAuthStore.getState().setSignedOut();
    vi.restoreAllMocks();
  });

  it("makes no launch attempt (prepareLaunch) while the agent is only carried, and makes one once its real row arrives", async () => {
    const { answerWithAgent } = await swapToSuccessor(null);
    installTileClock();
    renderTile();

    await pastMeasureBudget();
    expect(launchAttempts()).toBe(0);

    answerWithAgent();
    await waitFor(() => {
      expect(launchAttempts()).toBe(1);
    });
  });

  it("kills and relaunches nothing when folders are committed on an agent that is only carried, and does once its real row arrives", async () => {
    host.listedSessions = [
      {
        sessionId: AGENT_ID,
        sessionKind: "terminal-agent",
        status: "running",
      },
    ];
    const { answerWithAgent } = await swapToSuccessor(null);
    installTileClock();
    renderTile();
    await screen.findByRole("toolbar", { name: "Terminal agent controls" });

    fireEvent.click(screen.getByRole("button", { name: "Commit binding" }));
    await pastMeasureBudget();
    expect({ kills: host.killCalls, launches: launchAttempts() }).toEqual({
      kills: [],
      launches: 0,
    });

    answerWithAgent();
    fireEvent.click(screen.getByRole("button", { name: "Commit binding" }));
    expect(host.killCalls).toEqual([{ sessionId: AGENT_ID }]);
  });

  it("makes no launch attempt (prepareLaunch) from Open on a sleeping agent that is only carried, and makes one once its real row arrives", async () => {
    const { answerWithAgent } = await swapToSuccessor("sleeping");
    installTileClock();
    renderTile();
    await screen.findByTestId("terminal-agent-asleep-tile-1");

    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await pastMeasureBudget();
    expect(launchAttempts()).toBe(0);

    answerWithAgent();
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await waitFor(() => {
      expect(launchAttempts()).toBe(1);
    });
  });
});
