import { TestRouterProvider } from "@/__tests__/with-test-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { ChatTile } from "@/components/epic-canvas/renderers/chat-tile";
import { TabHostProvider } from "@/components/epic-canvas/tab-host-provider";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { HOST_STARTING_BUDGET_MS } from "@/lib/host/bounded-load-budgets";
import { TestEpicSessionWrapper } from "./test-epic-session";
import { createEpicSessionTestHarness } from "./test-epic-session-harness";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

/**
 * At the host startup deadline, replace the starting banner with an
 * unreachable banner offering editors Change host. The body can keep waiting.
 * A disabled query can remain pending without fetching, so pending alone
 * cannot justify keeping a spinner on screen.
 */

vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({
    HostWorkspaceSelector: () => null,
    ActiveHostWorkspaceControls: () => null,
  }),
);

// Hosts whose live session reads as ready. Empty by default, so every case
// starts with no session to any host; a case adds its host and `afterEach`
// clears it.
const readySessionHostIds = vi.hoisted(() => new Set<string>());

vi.mock(
  "@traycer-clients/shared/host-transport/remote/index",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/remote/index")
    >()),
    hasReadyRemoteSession: (hostId: string) => readySessionHostIds.has(hostId),
  }),
);

const MOCK_HOST_CLIENT = {
  request: () => new Promise(() => {}),
  getActiveHostId: () => "host-test",
  getRequestContextUserId: () => "user-test",
  getRequestContext: () => ({ userId: "user-test" }),
  onChange: () => () => undefined,
};
const MOCK_HOST_DIRECTORY = {
  onChange: () => ({ dispose() {} }),
  findById: () => null,
};

vi.mock("@/hooks/environment/use-environment-list-query", () => ({
  useEnvironmentListQuery: () => ({ data: undefined }),
}));

// ENUMERATES deliberately - do NOT convert to an `importOriginal` spread.
// `@/lib/host` is a barrel of provider-coupled hooks, so the un-overridden
// residue is not inert: spreading leaks the real `useAuthService` into
// `EpicSessionProvider` -> `useStreamAuthRevalidator`, which throws "Host
// runtime hooks must be used inside a <HostRuntimeProvider>" from deep inside
// an unrelated component (~55 tests across these files). Enumeration fails the
// useful way instead: vitest names the missing export and the module.
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useOptionalHostClient: () => null,
  useHostDirectory: () => MOCK_HOST_DIRECTORY,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
  useHostClient: () => MOCK_HOST_CLIENT,
  useHostRuntimeClient: () => MOCK_HOST_CLIENT,
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => MOCK_HOST_CLIENT,
}));

vi.mock("@/hooks/epic/use-epic-chat-mutations", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/epic/use-epic-chat-mutations")
  >()),
  useEpicCreateChatForHost: () => ({ mutate: vi.fn(), isPending: false }),
  useEpicCreateChatForHostClient: () => ({ mutate: vi.fn(), isPending: false }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/host/use-host-stream-client-for", async (importActual) => ({
  ...(await importActual<
    typeof import("@/hooks/host/use-host-stream-client-for")
  >()),
  useHostStreamClientFor: () => null,
  useHostStreamClientBindingFor: () => null,
}));

vi.mock("@/lib/host/stream-runtime-context", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/host/stream-runtime-context")
  >()),
  useWsStreamClient: () => null,
  useStreamMethodSupport: () => null,
  useStreamMethodSchemaVersion: () => null,
}));

vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => "host-test",
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

/**
 * Keep useHostReachability real so useLoadDeadline enforces
 * HOST_STARTING_BUDGET_MS when no restart is expected.
 */
const directoryState: {
  data: readonly HostDirectoryEntry[] | undefined;
  fetchStatus: string;
} = { data: [], fetchStatus: "success" };

vi.mock("@/hooks/host/use-host-directory-list-query", () => {
  const useHostDirectoryList = () => directoryState;
  return {
    useHostDirectoryList,
    useHostDirectoryListQuery: useHostDirectoryList,
  };
});

const EPIC_ID = "epic-bounded-loading-catalog";
const CHAT_ARTIFACT = {
  id: "chat-1",
  instanceId: "inst-chat-1",
  type: "chat" as const,
  name: "Chat 1",
  hostId: "host-test",
};

function renderChatTile() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(
    <TestRouterProvider>
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider
          runnerHost={
            new MockRunnerHost({
              signInUrl: "https://example.com",
              authnBaseUrl: "https://auth.example.com",
              localHost: null,
              hosts: [],
              workspaceFolderPickerPaths: undefined,
              hasLocalHost: undefined,
              traycerCli: undefined,
            })
          }
        >
          <TooltipProvider>
            <TestEpicSessionWrapper epicId={EPIC_ID}>
              <TabHostProvider hostId={CHAT_ARTIFACT.hostId}>
                <ChatTile
                  node={CHAT_ARTIFACT}
                  viewTabId="tab-bounded-loading"
                  tileId="pane-bounded-loading"
                  isActive
                />
              </TabHostProvider>
            </TestEpicSessionWrapper>
          </TooltipProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    </TestRouterProvider>,
  );
}

const epicHarness = createEpicSessionTestHarness(EPIC_ID);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.localStorage.clear();
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "owner-1",
      userName: "Owner",
      email: "owner@example.com",
    },
    contextMetadata: { userId: "owner-1", username: "Owner" },
  });
  epicHarness.install(null, "editor");
  directoryState.data = [];
  directoryState.fetchStatus = "success";
});

afterEach(() => {
  readySessionHostIds.clear();
  cleanup();
  epicHarness.teardown();
  useSelectionAuthorityStore.getState().reset();
  __getOpenEpicRegistryForTests().disposeAll();
  vi.useRealTimers();
});

/**
 * Advance past the setTimeout(0) snapshot that lets ChatTile mount.
 */
async function settleEpicSession(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
}

/**
 * A missing directory can mean the host is still starting. Only offer to
 * change hosts once the startup budget elapses.
 */
describe("S2 — host-starting is bounded, and Change host arrives AT the deadline", () => {
  it("withholds Change host while the host may still be starting", async () => {
    renderChatTile();
    await settleEpicSession();

    expect(
      screen.getByTestId(`chat-host-starting-${CHAT_ARTIFACT.id}`),
    ).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
  });

  it("falls to the unreachable banner WITH Change host once the budget elapses", async () => {
    renderChatTile();
    await settleEpicSession();
    expect(
      screen.getByTestId(`chat-host-starting-${CHAT_ARTIFACT.id}`),
    ).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(HOST_STARTING_BUDGET_MS);
    });

    // The starting banner is GONE - not merely joined by a second one.
    expect(
      screen.queryByTestId(`chat-host-starting-${CHAT_ARTIFACT.id}`),
    ).toBeNull();
    expect(
      screen.getByTestId(`chat-dead-tile-${CHAT_ARTIFACT.id}`),
    ).not.toBeNull();
    // The affordance that was withheld forever.
    expect(
      screen.queryByRole("button", { name: "Change host" }),
    ).not.toBeNull();
  });
});

/**
 * The body half. Under either strip the body says what happens to THIS
 * agent and never repeats the strip, and the handle-pending wait no longer
 * ends at the shared 15 s tile budget: only the strip falls there.
 */
describe("S2 — the body under the strip", () => {
  it("says the agent will open once the host is ready, then available - never a terminal body at the 15 s budget", async () => {
    renderChatTile();
    await settleEpicSession();
    const testId = `chat-tile-pre-content-${CHAT_ARTIFACT.id}`;

    const starting = screen.getByTestId(testId);
    expect(starting.getAttribute("data-arm")).toBe("waiting-for-host");
    // The directory has no entry yet, so the only name it has is the host id,
    // and a host id is not a name: the body says "the host".
    expect(
      within(starting).getByText(
        "This agent will open once the host is ready.",
      ),
    ).not.toBeNull();
    expect(starting.textContent).not.toContain(CHAT_ARTIFACT.hostId);
    expect(starting.textContent).not.toContain("Waiting for the host to start");

    act(() => {
      vi.advanceTimersByTime(HOST_STARTING_BUDGET_MS);
    });

    const offline = screen.getByTestId(testId);
    expect(offline.getAttribute("data-arm")).toBe("waiting-for-host");
    expect(
      within(offline).getByText(
        "This agent will open once the host is available.",
      ),
    ).not.toBeNull();
    expect(offline.textContent).not.toContain(CHAT_ARTIFACT.hostId);
    expect(offline.textContent).not.toMatch(/Waiting|Loading/);
    expect(within(offline).queryByRole("button")).toBeNull();
    // Nothing is running under an offline strip with no handle.
    expect(screen.queryByTestId(`${testId}-spinner`)).toBeNull();
  });
});

/**
 * The offline strip follows the lease as well as the directory (the user
 * report: a remote host that went off sat behind a body saying it was offline
 * while nothing above it offered a way to continue). A dead-offline lease
 * mounts the Change host banner while the directory still says the host is
 * reachable, or has not answered yet; any other lease leaves the live tile
 * alone. The real reachability hook, lease hook and tile run; only the
 * directory list and the lease store are driven.
 */
describe("a dead-offline lease draws the Change host banner over a directory that has not caught up", () => {
  const bannerTestId = `chat-dead-tile-${CHAT_ARTIFACT.id}`;

  const remoteEntry: HostDirectoryEntry = {
    hostId: CHAT_ARTIFACT.hostId,
    label: "Office Mac",
    kind: "remote",
    websocketUrl: "wss://office.example.com/rpc",
    version: "1.0.0",
    transportDialability: "dialable",
  };

  const hostId = CHAT_ARTIFACT.hostId;
  const DEAD_OFFLINE: HostLeaseSnapshot = {
    hostId,
    status: "dead",
    dead: { reason: "offline" },
  };
  const DEAD_REMOVED: HostLeaseSnapshot = {
    hostId,
    status: "dead",
    dead: { reason: "removed" },
  };
  const READY: HostLeaseSnapshot = { hostId, status: "ready", dead: null };

  function publishLease(lease: HostLeaseSnapshot): void {
    useSelectionAuthorityStore.setState({ attached: true, leases: [lease] });
  }

  it("mounts the banner and its Change host button while the directory says reachable", async () => {
    directoryState.data = [remoteEntry];
    publishLease(DEAD_OFFLINE);
    renderChatTile();
    await settleEpicSession();

    const banner = screen.getByTestId(bannerTestId);
    expect(banner.textContent).toContain(
      'Continue this agent on another computer while "Office Mac" is offline.',
    );
    expect(screen.getByRole("button", { name: "Change host" })).not.toBeNull();
    // The body above the strip points at the button the strip draws.
    expect(
      screen.getByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`)
        .textContent,
    ).toContain('Open Traycer on "Office Mac", or change host.');
    expect(
      screen.getByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`)
        .textContent,
    ).not.toContain("Turn on");
  });

  it("names the host as the host, not a raw id, while the directory is still checking", async () => {
    directoryState.data = undefined;
    directoryState.fetchStatus = "fetching";
    publishLease(DEAD_OFFLINE);
    renderChatTile();
    await settleEpicSession();

    const banner = screen.getByTestId(bannerTestId);
    expect(banner.textContent).toContain("while the host is offline.");
    expect(banner.textContent).not.toContain(CHAT_ARTIFACT.hostId);
    expect(screen.getByRole("button", { name: "Change host" })).not.toBeNull();
  });

  it("names the host as the host, not its id, when the directory entry has no label", async () => {
    directoryState.data = [{ ...remoteEntry, label: "" }];
    publishLease(DEAD_OFFLINE);
    renderChatTile();
    await settleEpicSession();

    const banner = screen.getByTestId(bannerTestId);
    expect(banner.textContent).toContain("while the host is offline.");
    expect(banner.textContent).not.toContain(CHAT_ARTIFACT.hostId);
    const body = screen.getByTestId(
      `chat-tile-pre-content-${CHAT_ARTIFACT.id}`,
    );
    expect(body.textContent).toContain("Open Traycer on the host");
    expect(body.textContent).not.toContain(CHAT_ARTIFACT.hostId);
  });

  it("offers Change host in the banner and the body for an editor", async () => {
    epicHarness.install(null, "editor");
    directoryState.data = [remoteEntry];
    publishLease(DEAD_OFFLINE);
    renderChatTile();
    await settleEpicSession();

    expect(screen.getByTestId(bannerTestId)).not.toBeNull();
    expect(screen.getByRole("button", { name: "Change host" })).not.toBeNull();
    expect(
      screen.getByTestId(`chat-tile-pre-content-${CHAT_ARTIFACT.id}`)
        .textContent,
    ).toContain("or change host.");
  });

  it("draws no banner for a ready lease on a reachable host", async () => {
    directoryState.data = [remoteEntry];
    publishLease(READY);
    renderChatTile();
    await settleEpicSession();

    expect(screen.queryByTestId(bannerTestId)).toBeNull();
    expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
  });

  it("draws no banner for a removed host the directory still lists", async () => {
    directoryState.data = [remoteEntry];
    publishLease(DEAD_REMOVED);
    renderChatTile();
    await settleEpicSession();

    expect(screen.queryByTestId(bannerTestId)).toBeNull();
    expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
  });

  it("draws no banner while a live session to the host is ready, whatever the lease says", async () => {
    directoryState.data = [remoteEntry];
    readySessionHostIds.add(hostId);
    publishLease(DEAD_OFFLINE);
    renderChatTile();
    await settleEpicSession();

    expect(screen.queryByTestId(bannerTestId)).toBeNull();
    expect(screen.queryByRole("button", { name: "Change host" })).toBeNull();
  });
});
