import { useAuthStore } from "@/stores/auth/auth-store";
import { moveComputer } from "@/components/epic-canvas/__tests__/computer-move-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { CanonicalTerminalSessionInfo } from "@traycer/protocol/host/terminal/unary-schemas";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";

const SESSION_ID = "term-1";
const TAB_ID = "tab-1";

const killMutate = vi.fn();
const durableCloseMutateAsync =
  vi.fn<
    (request: {
      readonly hostId: string;
      readonly terminalId: string;
    }) => Promise<void>
  >();
// Never invokes any settle callback - and no longer takes one. The editor
// settles on `submitRename`'s SYNCHRONOUS return instead, so a rename that
// stays on the wire for the whole test is exactly the state under assertion.
const durableRenameMutate =
  vi.fn<
    (request: {
      readonly hostId: string;
      readonly terminalId: string;
      readonly manualTitle: string;
    }) => void
  >();
const legacyRenameMutate = vi.fn();
const durableAuthority = vi.hoisted<{
  capability: "unknown" | "legacy" | "capable";
  canMutate: boolean;
  closePending: boolean;
  killPending: boolean;
  renamePending: boolean;
  collectionIncludesSession: boolean;
}>(() => ({
  capability: "legacy",
  canMutate: false,
  closePending: false,
  killPending: false,
  renamePending: false,
  collectionIncludesSession: false,
}));
const hostRequest = vi.hoisted(() =>
  vi.fn<
    (method: string, vars: { readonly terminalId: string }) => Promise<unknown>
  >(),
);
const terminalSessions = vi.hoisted<{
  pending: boolean;
  value: ReadonlyArray<
    CanonicalTerminalSessionInfo & {
      readonly lifecycleOwner?: "registry" | "manager";
    }
  >;
}>(() => ({ value: [], pending: false }));

vi.mock("@/lib/host", () => ({
  useHostDirectory: () => ({ findById: () => null }),
}));
// A terminal's task directory is named by its host's directory row; this
// suite has no host directory and no task terminal in the task's own folder.
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
// The sidebar is outside every tile `TabHostProvider`, so its client and its
// ref host both come from the Epic SESSION - not from the app-wide effective
// host, which this panel deliberately no longer reads.
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => "host-1",
}));

const RUNNING_SESSION: CanonicalTerminalSessionInfo = {
  sessionId: SESSION_ID,
  scope: { kind: "epic", epicId: "epic-1" },
  sessionKind: "terminal",
  cwd: "/tmp/work",
  shellCommand: "/bin/zsh",
  shellArgs: [],
  cols: 80,
  rows: 24,
  status: "running",
  exitCode: null,
  createdAt: 0,
  title: null,
};
const DURABLE_PROJECTION: PlainTerminalProjection = {
  record: {
    terminalId: SESSION_ID,
    hostId: "host-1",
    scope: { kind: "epic", epicId: "epic-1" },
    launch: {
      cwd: RUNNING_SESSION.cwd,
      shellCommand: RUNNING_SESSION.shellCommand,
      shellArgs: RUNNING_SESSION.shellArgs,
    },
    manualTitle: null,
    revision: 1,
    createdAt: "2026-08-17T10:00:00.000Z",
    updatedAt: "2026-08-17T10:00:00.000Z",
  },
  runtime: {
    status: "running",
    sessionId: SESSION_ID,
    currentCwd: RUNNING_SESSION.cwd,
    activeProcessName: null,
    cols: RUNNING_SESSION.cols,
    rows: RUNNING_SESSION.rows,
  },
};

vi.mock("@/hooks/terminal/use-terminal-list-query", () => ({
  useTerminalList: () => ({
    data: terminalSessions.pending
      ? undefined
      : { sessions: terminalSessions.value },
    isPending: terminalSessions.pending,
    isError: false,
    error: null,
  }),
}));

vi.mock("@/hooks/terminal/use-terminal-kill-for-mutation", () => ({
  useTerminalKillFor: () => ({
    mutate: killMutate,
    isPending: durableAuthority.killPending,
  }),
}));

vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({
    mutate: legacyRenameMutate,
    isPending: false,
  }),
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({
    request: hostRequest,
  }),
}));

vi.mock("@/lib/terminals/resolve-plain-terminal-owner-client", () => ({
  useResolvePlainTerminalOwnerHostClient: () => () => ({
    request: hostRequest,
  }),
  resolvePlainTerminalOwnerHostClient: () => ({
    request: hostRequest,
  }),
}));

vi.mock("@/hooks/terminal/use-plain-terminal-authority", () => ({
  useHostPlainTerminalAuthority: () => ({
    hostId: "host-1",
    scope: { kind: "epic", epicId: "epic-1" },
    capability:
      durableAuthority.capability === "capable"
        ? {
            status: "capable",
            schemaVersion: { major: 2, minor: 1 },
          }
        : { status: durableAuthority.capability },
    canMutate: durableAuthority.canMutate,
    query: stubHostQueryResult(undefined),
    collection: {
      terminalsByIdentity: durableAuthority.collectionIncludesSession
        ? {
            [JSON.stringify(["host-1", SESSION_ID])]: DURABLE_PROJECTION,
          }
        : {},
    },
  }),
}));

vi.mock(
  "@/hooks/terminal/use-plain-terminal-mutations",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/terminal/use-plain-terminal-mutations")
      >();
    return {
      ...actual,
      useHostPlainTerminalMutations: (
        authority: Parameters<typeof actual.useHostPlainTerminalMutations>[0],
      ) => {
        const real = actual.useHostPlainTerminalMutations(authority);
        return {
          ...real,
          close: {
            ...real.close,
            mutateAsync: async (request: {
              readonly hostId: string;
              readonly terminalId: string;
            }) => {
              const pending = durableCloseMutateAsync(request);
              const result = await real.close.mutateAsync(request);
              await pending;
              return result;
            },
            isPending: durableAuthority.closePending || real.close.isPending,
          },
          rename: {
            mutate: durableRenameMutate,
            isPending: durableAuthority.renamePending,
          },
        };
      },
    };
  },
);

vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: (props: { readonly children: ReactNode }) => props.children,
  DropdownMenuTrigger: (props: { readonly children: ReactNode }) =>
    props.children,
  DropdownMenuContent: (props: { readonly children: ReactNode }) => (
    <div>{props.children}</div>
  ),
  DropdownMenuItem: (props: {
    readonly children: ReactNode;
    readonly onSelect: () => void;
    readonly "data-testid": string;
    readonly disabled: boolean | undefined;
  }) => (
    <button
      type="button"
      data-testid={props["data-testid"]}
      disabled={props.disabled}
      onClick={props.onSelect}
    >
      {props.children}
    </button>
  ),
  DropdownMenuSeparator: () => null,
}));

import { TerminalsPanelBody } from "../epic-terminal-sidebar";
import {
  findOpenArtifactInTab,
  useEpicCanvasStore,
} from "@/stores/epics/canvas/store";
import type { EpicTerminalRef } from "@/stores/epics/canvas/types";
import {
  acceptEpicTerminalDurableCreate,
  peekEpicTerminalDurableCreate,
  requestEpicTerminalDurableCreate,
  resetEpicTerminalDurableCreatesForTests,
} from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import {
  epicTerminalUiIdentityKey,
  hasTerminalPendingCreate,
} from "@/lib/terminals/pending-create-identity";
import { useProviderLoginTerminalsStore } from "@/stores/providers/provider-login-terminals";
import { useSetupTerminalsStore } from "@/stores/worktree/setup-terminals";
import {
  requestSidebarNodeReveal,
  useSidebarNodeRevealStore,
} from "@/stores/epics/sidebar-node-reveal-store";
import { stubHostQueryResult } from "@/lib/host/test-support/stub-host-query-result";

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
}

let testQueryClient = createTestQueryClient();

function wrapper(node: ReactNode): ReactNode {
  return (
    <QueryClientProvider client={testQueryClient}>
      <TooltipProvider>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          {node}
        </SnapshotLoadingProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

function resolveCloseRequest(vars: { readonly terminalId: string }): {
  readonly terminalId: string;
  readonly revision: number;
} {
  return { terminalId: vars.terminalId, revision: 2 };
}

function seedEmptyTab(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.setState({
    tabsById: {
      [TAB_ID]: { tabId: TAB_ID, epicId: "epic-1", name: "Epic 1" },
    },
  });
}

/**
 * Setup and provider-login shells are host-created `terminal.list`
 * compatibility rows: import-exempt, so their canvas ref stays legacy-shaped
 * even against a capable host, and absent from the durable collection.
 */
function seedOpenCompatibilityTab(origin: "setup" | "provider-login"): void {
  seedEmptyTab();
  const base = {
    id: SESSION_ID,
    instanceId: "inst-term-1",
    type: "terminal" as const,
    name: "New Terminal",
    titleSource: "default" as const,
    hostId: "host-1",
    cwd: "/tmp/work",
  };
  const ref: EpicTerminalRef =
    origin === "setup"
      ? { ...base, origin: "setup" }
      : { ...base, origin: "provider-login", originProviderId: "claude-code" };
  useEpicCanvasStore.getState().openTileInTab(TAB_ID, ref);
}

function seedOpenTerminalTab(authority: "legacy" | "host" | "future"): void {
  seedEmptyTab();
  let ref: EpicTerminalRef = {
    id: SESSION_ID,
    instanceId: "inst-term-1",
    type: "terminal",
    name: "New Terminal",
    titleSource: "default",
    hostId: "host-1",
    cwd: "/tmp/work",
  };
  if (authority === "host") {
    ref = {
      id: SESSION_ID,
      instanceId: "inst-term-1",
      type: "terminal",
      name: "New Terminal",
      hostId: "host-1",
      authority: "host",
      legacyFallback: {
        name: "New Terminal",
        titleSource: "default",
        cwd: "/tmp/work",
      },
    };
  }
  if (authority === "future") {
    ref = {
      id: SESSION_ID,
      instanceId: "inst-term-1",
      type: "terminal",
      name: "New Terminal",
      hostId: "host-1",
      authority: "unsupported",
      rawAuthority: "host-v2",
      legacyFallback: {
        name: "Rollback only",
        titleSource: "default",
        cwd: "/tmp/work",
      },
    };
  }
  useEpicCanvasStore.getState().openTileInTab(TAB_ID, ref);
}

function resetOriginStores(): void {
  useSetupTerminalsStore.setState({
    trackedBySessionKey: {},
    recentKeys: [],
  });
  useProviderLoginTerminalsStore.setState({
    providerBySessionKey: {},
    recentKeys: [],
  });
}

describe("terminal sidebar Close", () => {
  beforeEach(() => {
    testQueryClient = createTestQueryClient();
    resetOriginStores();
    killMutate.mockClear();
    durableCloseMutateAsync.mockReset();
    durableCloseMutateAsync.mockResolvedValue();
    durableRenameMutate.mockReset();
    legacyRenameMutate.mockReset();
    hostRequest.mockReset();
    hostRequest.mockImplementation((method, vars) => {
      if (method === "terminal.plain.close") {
        return Promise.resolve(resolveCloseRequest(vars));
      }
      return Promise.reject(new Error(`unexpected method ${method}`));
    });
    durableAuthority.capability = "legacy";
    durableAuthority.canMutate = false;
    durableAuthority.closePending = false;
    durableAuthority.killPending = false;
    durableAuthority.renamePending = false;
    durableAuthority.collectionIncludesSession = false;
    terminalSessions.value = [RUNNING_SESSION];
    resetEpicTerminalDurableCreatesForTests();
    useSidebarNodeRevealStore.setState(
      { requestsByViewTabId: {}, visibleByViewTabId: {} },
      true,
    );
    seedOpenTerminalTab("legacy");
  });

  afterEach(() => {
    cleanup();
    resetOriginStores();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    resetEpicTerminalDurableCreatesForTests();
    useSidebarNodeRevealStore.setState(
      { requestsByViewTabId: {}, visibleByViewTabId: {} },
      true,
    );
  });

  it("highlights the terminal shown in the active canvas pane", () => {
    const { getByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    expect(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`).className.split(
        " ",
      ),
    ).toContain("bg-accent");
  });

  it("scrolls to and flash-highlights a revealed terminal row", async () => {
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);
    const { getByTestId, findByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );
    fireEvent.click(getByTestId(`epic-terminal-sidebar-rename-${SESSION_ID}`));
    const renameInput = await findByTestId(
      `epic-terminal-sidebar-rename-input-${SESSION_ID}`,
    );
    const row = renameInput.closest<HTMLElement>("[data-sidebar-node-id]");
    expect(row).not.toBeNull();

    act(() => {
      requestSidebarNodeReveal(
        TAB_ID,
        epicTerminalUiIdentityKey("session", "host-1", SESSION_ID),
      );
    });

    await waitFor(() => {
      expect(scrollIntoView.mock.instances).toContain(row);
    });
    expect(row?.dataset.sidebarRevealHighlighted).toBe("true");
    expect(
      useSidebarNodeRevealStore.getState().requestsByViewTabId[TAB_ID],
    ).toBeUndefined();
  });

  it("closes the open canvas tab and kills the session", () => {
    // Precondition: a canvas tab is open for this session.
    expect(findOpenArtifactInTab(TAB_ID, SESSION_ID)).not.toBeNull();

    const { getByTestId, queryByTestId, queryByText } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );
    expect(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`).textContent,
    ).toBe("work · New Terminal");
    expect(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`).className,
    ).toContain("h-7");
    expect(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`).className,
    ).not.toContain("h-9");
    expect(queryByText("/tmp/work")).toBeNull();
    expect(
      getByTestId(`epic-terminal-sidebar-more-${SESSION_ID}`),
    ).not.toBeNull();
    expect(
      getByTestId(`epic-terminal-sidebar-rename-${SESSION_ID}`),
    ).not.toBeNull();
    expect(
      queryByTestId(`epic-terminal-sidebar-kill-${SESSION_ID}`),
    ).toBeNull();

    fireEvent.click(
      getByTestId(`epic-terminal-sidebar-kill-menu-${SESSION_ID}`),
    );

    // The open tab is closed...
    expect(findOpenArtifactInTab(TAB_ID, SESSION_ID)).toBeNull();
    // ...and the PTY is terminated.
    expect(killMutate).toHaveBeenCalledWith({ sessionId: SESSION_ID });
  });

  it("blocks the open terminal menu when a move starts", () => {
    const { contextMetadata } = useAuthStore.getState();
    useAuthStore.setState({
      contextMetadata: { userId: "viewer", username: "Viewer" },
    });
    try {
      const { getByTestId, queryByTestId, unmount } = render(
        wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
      );
      const close = getByTestId(
        `epic-terminal-sidebar-kill-menu-${SESSION_ID}`,
      );
      const rename = getByTestId(`epic-terminal-sidebar-rename-${SESSION_ID}`);
      moveComputer("host-1", "viewer", "team");
      fireEvent.click(rename);
      fireEvent.click(close);
      expect(
        queryByTestId(`epic-terminal-sidebar-rename-input-${SESSION_ID}`),
      ).toBeNull();
      expect(killMutate).not.toHaveBeenCalled();
      expect(findOpenArtifactInTab(TAB_ID, SESSION_ID)).not.toBeNull();
      unmount();
    } finally {
      useAuthStore.setState({ contextMetadata });
    }
  });

  it("keeps a changed terminal title during the next outage in the same move", () => {
    const { contextMetadata } = useAuthStore.getState();
    useAuthStore.setState({
      contextMetadata: { userId: "viewer", username: "Viewer" },
    });
    try {
      moveComputer("host-1", "viewer", "team");
      const panel = () =>
        wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />);
      const { getByTestId, rerender, unmount } = render(panel());
      const title = () =>
        getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`).textContent;
      expect(title()).toContain("New Terminal");
      terminalSessions.value = [{ ...RUNNING_SESSION, title: "Latest title" }];
      rerender(panel());
      expect(title()).toContain("Latest title");
      terminalSessions.pending = true;
      rerender(panel());
      expect(title()).toContain("Latest title");
      unmount();
    } finally {
      terminalSessions.pending = false;
      useAuthStore.setState({ contextMetadata });
    }
  });

  it("offers the ellipsis actions from the row context menu", async () => {
    const { getByTestId, findByRole } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    fireEvent.contextMenu(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    );

    expect(await findByRole("menuitem", { name: "Rename" })).not.toBeNull();
    fireEvent.click(await findByRole("menuitem", { name: "Close" }));

    expect(findOpenArtifactInTab(TAB_ID, SESSION_ID)).toBeNull();
    expect(killMutate).toHaveBeenCalledWith({ sessionId: SESSION_ID });
  });

  it("retains canvas refs when a capable close has not acknowledged", async () => {
    durableAuthority.capability = "capable";
    durableAuthority.canMutate = true;
    durableAuthority.collectionIncludesSession = true;
    seedOpenTerminalTab("host");
    let acknowledge: (() => void) | undefined;
    hostRequest.mockImplementation(
      (method, vars) =>
        new Promise((resolve, reject) => {
          acknowledge = () => {
            if (method !== "terminal.plain.close") {
              reject(new Error(`unexpected method ${method}`));
              return;
            }
            resolve(resolveCloseRequest(vars));
          };
        }),
    );
    const { getByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    fireEvent.click(
      getByTestId(`epic-terminal-sidebar-kill-menu-${SESSION_ID}`),
    );

    await waitFor(() =>
      expect(durableCloseMutateAsync).toHaveBeenCalledTimes(1),
    );
    expect(durableCloseMutateAsync.mock.calls[0]?.[0]).toEqual({
      hostId: "host-1",
      terminalId: SESSION_ID,
    });
    expect(killMutate).not.toHaveBeenCalled();
    expect(findOpenArtifactInTab(TAB_ID, SESSION_ID)).not.toBeNull();
    acknowledge?.();
    await waitFor(() =>
      expect(findOpenArtifactInTab(TAB_ID, SESSION_ID)).toBeNull(),
    );
  });

  it("removes every canvas ref after a capable sidebar close acknowledges", async () => {
    durableAuthority.capability = "capable";
    durableAuthority.canMutate = true;
    durableAuthority.collectionIncludesSession = true;
    durableCloseMutateAsync.mockResolvedValue();
    seedOpenTerminalTab("host");
    const duplicate = {
      id: SESSION_ID,
      instanceId: "inst-term-2",
      type: "terminal" as const,
      name: "Duplicate",
      hostId: "host-1",
      authority: "host" as const,
      legacyFallback: {
        name: "Duplicate",
        titleSource: "manual" as const,
        cwd: "/tmp/work",
      },
    };
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, duplicate);
    const { getByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    fireEvent.click(
      getByTestId(`epic-terminal-sidebar-kill-menu-${SESSION_ID}`),
    );
    await waitFor(() =>
      expect(findOpenArtifactInTab(TAB_ID, SESSION_ID)).toBeNull(),
    );
    expect(durableCloseMutateAsync).toHaveBeenCalledTimes(1);
    expect(killMutate).not.toHaveBeenCalled();
  });

  it("does not render listed rows while capable-host support is unknown", () => {
    durableAuthority.capability = "unknown";
    const { queryByTestId, getByText } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    expect(
      queryByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    ).toBeNull();
    expect(getByText("Loading terminals…")).not.toBeNull();
    expect(durableCloseMutateAsync).not.toHaveBeenCalled();
    expect(killMutate).not.toHaveBeenCalled();
    expect(findOpenArtifactInTab(TAB_ID, SESSION_ID)).not.toBeNull();
  });

  it.each([
    {
      name: "stale durable authority",
      canMutate: false,
      includesSession: true,
      closePending: false,
      killPending: false,
      compatibilityRow: false,
    },
    {
      name: "pending durable close",
      canMutate: true,
      includesSession: true,
      closePending: true,
      killPending: false,
      compatibilityRow: false,
    },
    {
      name: "pending compatibility kill",
      canMutate: true,
      includesSession: false,
      closePending: false,
      killPending: true,
      compatibilityRow: true,
    },
  ] as const)(
    "disables close for $name",
    ({
      canMutate,
      includesSession,
      closePending,
      killPending,
      compatibilityRow,
    }) => {
      durableAuthority.capability = "capable";
      durableAuthority.canMutate = canMutate;
      durableAuthority.collectionIncludesSession = includesSession;
      durableAuthority.closePending = closePending;
      durableAuthority.killPending = killPending;
      if (compatibilityRow) {
        terminalSessions.value = [
          { ...RUNNING_SESSION, lifecycleOwner: "manager" },
        ];
        seedOpenCompatibilityTab("setup");
      } else {
        seedOpenTerminalTab("host");
      }
      const { getByRole, getByTestId } = render(
        wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
      );

      const dropdownClose = getByRole("button", { name: "Close" });
      expect(dropdownClose.getAttribute("disabled")).not.toBeNull();
      fireEvent.click(dropdownClose);

      fireEvent.contextMenu(
        getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
      );
      const contextClose = getByRole("menuitem", { name: "Close" });
      expect(contextClose.getAttribute("data-disabled")).not.toBeNull();
      fireEvent.keyDown(contextClose, { key: "Enter" });
      fireEvent.click(contextClose);

      expect(durableCloseMutateAsync).not.toHaveBeenCalled();
      expect(killMutate).not.toHaveBeenCalled();
      expect(findOpenArtifactInTab(TAB_ID, SESSION_ID)).not.toBeNull();
    },
  );

  it.each([
    { capability: "capable", canMutate: true },
    { capability: "legacy", canMutate: false },
  ] as const)(
    "keeps a future-authority ref presentation-only when capability is $capability",
    ({ capability, canMutate }) => {
      durableAuthority.capability = capability;
      durableAuthority.canMutate = canMutate;
      durableAuthority.collectionIncludesSession = capability === "capable";
      seedOpenTerminalTab("future");
      const { getByTestId } = render(
        wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
      );

      const dropdownClose = getByTestId(
        `epic-terminal-sidebar-kill-menu-${SESSION_ID}`,
      );
      expect(dropdownClose.getAttribute("disabled")).not.toBeNull();
      fireEvent.click(dropdownClose);

      fireEvent.contextMenu(
        getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
      );
      const contextClose = getByTestId(
        `epic-terminal-sidebar-context-kill-${SESSION_ID}`,
      );
      expect(contextClose.getAttribute("data-disabled")).not.toBeNull();
      fireEvent.keyDown(contextClose, { key: "Enter" });
      fireEvent.click(contextClose);

      expect(durableCloseMutateAsync).not.toHaveBeenCalled();
      expect(killMutate).not.toHaveBeenCalled();
      expect(findOpenArtifactInTab(TAB_ID, SESSION_ID)).not.toBeNull();
    },
  );

  it("does not suppress the native context menu while renaming", async () => {
    const { getByTestId, findByTestId, queryByRole } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    fireEvent.click(getByTestId(`epic-terminal-sidebar-rename-${SESSION_ID}`));

    const renameInput = await findByTestId(
      `epic-terminal-sidebar-rename-input-${SESSION_ID}`,
    );
    const contextMenuEvent = createEvent.contextMenu(renameInput);
    fireEvent(renameInput, contextMenuEvent);

    expect(contextMenuEvent.defaultPrevented).toBe(false);
    expect(queryByRole("menuitem", { name: "Rename" })).toBeNull();
    expect(queryByRole("menuitem", { name: "Close" })).toBeNull();
  });

  it("uses shared durable rename for a fresh capable terminal", () => {
    durableAuthority.capability = "capable";
    durableAuthority.canMutate = true;
    durableAuthority.collectionIncludesSession = true;
    const { getByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    fireEvent.doubleClick(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    );
    const input = getByTestId(
      `epic-terminal-sidebar-rename-input-${SESSION_ID}`,
    );
    fireEvent.change(input, { target: { value: "Durable title" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(durableRenameMutate.mock.calls[0]?.[0]).toEqual({
      hostId: "host-1",
      terminalId: SESSION_ID,
      manualTitle: "Durable title",
    });
    expect(legacyRenameMutate).not.toHaveBeenCalled();
  });

  // --- rename settles the editor on COMMIT, not on the ack -----------------

  it.each([
    {
      name: "durable",
      capability: "capable" as const,
      canMutate: true,
      includesSession: true,
      mutateSpy: () => durableRenameMutate,
    },
    {
      name: "legacy",
      capability: "legacy" as const,
      canMutate: false,
      includesSession: false,
      mutateSpy: () => legacyRenameMutate,
    },
  ])(
    "closes the $name rename editor on commit while the rename is still in flight",
    ({ capability, canMutate, includesSession, mutateSpy }) => {
      durableAuthority.capability = capability;
      durableAuthority.canMutate = canMutate;
      durableAuthority.collectionIncludesSession = includesSession;
      const { getByTestId, queryByTestId } = render(
        wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
      );

      fireEvent.doubleClick(
        getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
      );
      const input = getByTestId(
        `epic-terminal-sidebar-rename-input-${SESSION_ID}`,
      );
      fireEvent.change(input, { target: { value: "Committed title" } });
      fireEvent.keyDown(input, { key: "Enter" });

      // Neither rename mock ever calls a settle callback, so the request is
      // still outstanding here. Both paths used to close only from a
      // `mutate`-scoped `onSuccess`, which meant this editor stayed mounted for
      // the whole round trip - and, because no arm called back on rejection,
      // stayed mounted indefinitely after a failed rename.
      expect(mutateSpy()).toHaveBeenCalledTimes(1);
      expect(
        queryByTestId(`epic-terminal-sidebar-rename-input-${SESSION_ID}`),
      ).toBeNull();
    },
  );

  it("keeps a terminal rename editor from opening while one is pending", () => {
    // The counterpart to closing on commit: `canRename` folds in the pending
    // flag, so the editor cannot be OPENED mid-flight - both rename paths share
    // one mutation observer and cannot carry two renames at once.
    //
    // This closes the common case but NOT every case, and reading it as "so a
    // refusal is unreachable from the UI" was wrong: it reasons about the state
    // at OPEN time only. The pair below covers an editor that is already up
    // when availability drops underneath it.
    durableAuthority.capability = "capable";
    durableAuthority.canMutate = true;
    durableAuthority.collectionIncludesSession = true;
    durableAuthority.renamePending = true;
    const { getByTestId, queryByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    fireEvent.doubleClick(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    );

    expect(
      queryByTestId(`epic-terminal-sidebar-rename-input-${SESSION_ID}`),
    ).toBeNull();
    expect(durableRenameMutate).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "the host stops being mutable",
      apply: (): void => {
        durableAuthority.canMutate = false;
      },
    },
    {
      name: "another row's rename goes in flight",
      apply: (): void => {
        durableAuthority.renamePending = true;
      },
    },
  ])("keeps a terminal rename editor open when $name mid-edit", ({ apply }) => {
    durableAuthority.capability = "capable";
    durableAuthority.canMutate = true;
    durableAuthority.collectionIncludesSession = true;
    const view = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    fireEvent.doubleClick(
      view.getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    );
    fireEvent.change(
      view.getByTestId(`epic-terminal-sidebar-rename-input-${SESSION_ID}`),
      { target: { value: "Typed title" } },
    );

    // `canRename` is a CONJUNCTION, and the editor was legitimately opened
    // while all of it held. Either conjunct can go false underneath it:
    // `canMutate` is host-wide (a disconnect, a permission change), and the
    // pending flag is PANEL-wide, since one mutation observer serves every row.
    apply();
    view.rerender(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    fireEvent.keyDown(
      view.getByTestId(`epic-terminal-sidebar-rename-input-${SESSION_ID}`),
      { key: "Enter" },
    );

    expect(durableRenameMutate).not.toHaveBeenCalled();
    expect(legacyRenameMutate).not.toHaveBeenCalled();
    // Nothing was sent and nothing was patched optimistically, so closing on
    // this refusal would have discarded the typed title outright.
    expect(
      screen.getByTestId<HTMLInputElement>(
        `epic-terminal-sidebar-rename-input-${SESSION_ID}`,
      ).value,
    ).toBe("Typed title");
  });

  it("disables sidebar rename for a capable host compatibility row while canMutate is false", () => {
    durableAuthority.capability = "capable";
    durableAuthority.canMutate = false;
    durableAuthority.collectionIncludesSession = false;
    terminalSessions.value = [
      { ...RUNNING_SESSION, lifecycleOwner: "manager" },
    ];
    const { getByTestId, queryByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    const rename = getByTestId(`epic-terminal-sidebar-rename-${SESSION_ID}`);
    expect(rename.getAttribute("disabled")).not.toBeNull();
    fireEvent.click(rename);
    fireEvent.doubleClick(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    );
    expect(
      queryByTestId(`epic-terminal-sidebar-rename-input-${SESSION_ID}`),
    ).toBeNull();
    expect(durableRenameMutate).not.toHaveBeenCalled();
    expect(legacyRenameMutate).not.toHaveBeenCalled();
  });

  it("keeps legacy rename for a capable host's compatibility row", () => {
    // Setup and provider-login shells stay `terminal.list` rows and never
    // enter the durable collection. The host still serves `terminal.rename`
    // for them, so a capable host must not strand them with rename disabled.
    durableAuthority.capability = "capable";
    durableAuthority.canMutate = true;
    durableAuthority.collectionIncludesSession = false;
    terminalSessions.value = [
      { ...RUNNING_SESSION, lifecycleOwner: "manager" },
    ];
    const { getByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    expect(
      getByTestId(`epic-terminal-sidebar-rename-${SESSION_ID}`).getAttribute(
        "disabled",
      ),
    ).toBeNull();
    fireEvent.doubleClick(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    );
    const input = getByTestId(
      `epic-terminal-sidebar-rename-input-${SESSION_ID}`,
    );
    fireEvent.change(input, { target: { value: "Compatibility title" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(legacyRenameMutate.mock.calls[0]?.[0]).toEqual({
      sessionId: SESSION_ID,
      title: "Compatibility title",
    });
    expect(durableRenameMutate).not.toHaveBeenCalled();
  });

  it("retains legacy sidebar rename only for a positively known old host", () => {
    const { getByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    fireEvent.doubleClick(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    );
    const input = getByTestId(
      `epic-terminal-sidebar-rename-input-${SESSION_ID}`,
    );
    fireEvent.change(input, { target: { value: "Legacy title" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(legacyRenameMutate.mock.calls[0]?.[0]).toEqual({
      sessionId: SESSION_ID,
      title: "Legacy title",
    });
    expect(durableRenameMutate).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: "stale capable authority",
      capability: "capable",
      canMutate: false,
      includesSession: true,
      renamePending: false,
    },
    {
      name: "unreachable capable authority",
      capability: "capable",
      canMutate: false,
      includesSession: true,
      renamePending: false,
    },
    {
      name: "pending durable mutation",
      capability: "capable",
      canMutate: true,
      includesSession: true,
      renamePending: true,
    },
  ] as const)(
    "disables sidebar rename for $name",
    ({ capability, canMutate, includesSession, renamePending }) => {
      durableAuthority.capability = capability;
      durableAuthority.canMutate = canMutate;
      durableAuthority.collectionIncludesSession = includesSession;
      durableAuthority.renamePending = renamePending;
      const { getByTestId, queryByTestId } = render(
        wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
      );
      const rename = getByTestId(`epic-terminal-sidebar-rename-${SESSION_ID}`);

      expect(rename.getAttribute("disabled")).not.toBeNull();
      fireEvent.doubleClick(
        getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
      );
      expect(
        queryByTestId(`epic-terminal-sidebar-rename-input-${SESSION_ID}`),
      ).toBeNull();
      expect(durableRenameMutate).not.toHaveBeenCalled();
      expect(legacyRenameMutate).not.toHaveBeenCalled();
    },
  );

  it("disables sidebar rename for an unsupported future-authority ref", () => {
    durableAuthority.capability = "capable";
    durableAuthority.canMutate = true;
    durableAuthority.collectionIncludesSession = true;
    seedOpenTerminalTab("future");
    const { getByTestId, queryByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    const rename = getByTestId(`epic-terminal-sidebar-rename-${SESSION_ID}`);
    expect(rename.getAttribute("disabled")).not.toBeNull();
    fireEvent.doubleClick(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    );
    expect(
      queryByTestId(`epic-terminal-sidebar-rename-input-${SESSION_ID}`),
    ).toBeNull();
    expect(durableRenameMutate).not.toHaveBeenCalled();
    expect(legacyRenameMutate).not.toHaveBeenCalled();
  });

  it("prefixes the active process with the directory for an unnamed terminal", () => {
    terminalSessions.value = [{ ...RUNNING_SESSION, activeProcessName: "vim" }];

    const { getByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    expect(
      getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`).textContent,
    ).toBe("work · vim");
  });

  it("shows the empty terminal panel state when there are no terminals", () => {
    terminalSessions.value = [];

    const { getByTestId, getByText, queryByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    expect(getByTestId("epic-terminal-sidebar-empty")).not.toBeNull();
    expect(getByText("No terminals yet.")).not.toBeNull();
    expect(queryByTestId("epic-terminal-sidebar-list")).toBeNull();
  });
});

describe("terminal sidebar failed headless create", () => {
  beforeEach(() => {
    testQueryClient = createTestQueryClient();
    resetEpicTerminalDurableCreatesForTests();
    terminalSessions.value = [];
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useEpicCanvasStore.setState({
      tabsById: {
        [TAB_ID]: { tabId: TAB_ID, epicId: "epic-1", name: "Epic 1" },
      },
    });
    durableAuthority.capability = "capable";
    durableAuthority.canMutate = true;
    durableAuthority.collectionIncludesSession = false;
  });

  afterEach(() => {
    cleanup();
    resetEpicTerminalDurableCreatesForTests();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  async function seedFailedCreate(
    hostId: string,
    terminalId: string,
  ): Promise<void> {
    acceptEpicTerminalDurableCreate({
      hostId,
      terminalId,
      epicId: "epic-1",
      cwd: "/tmp/work",
      cols: 80,
      rows: 24,
    });
    useEpicCanvasStore.getState().markTerminalPendingCreate(hostId, terminalId);
    await expect(
      requestEpicTerminalDurableCreate({
        hostId,
        terminalId,
        ready: true,
        create: () => Promise.reject(new Error("host offline")),
        onSuccess: () => undefined,
        commit: undefined,
        onCommit: undefined,
        onFailure: undefined,
      }),
    ).rejects.toThrow("host offline");
  }

  function failedCreateTestId(hostId: string, terminalId: string): string {
    return `epic-terminal-sidebar-failed-create-${epicTerminalUiIdentityKey(
      "failed",
      hostId,
      terminalId,
    )}`;
  }

  it("shows Retry and Discard for a failed headless create", async () => {
    await seedFailedCreate("host-1", SESSION_ID);
    const { getByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );
    const identityKey = epicTerminalUiIdentityKey(
      "failed",
      "host-1",
      SESSION_ID,
    );

    expect(
      getByTestId(failedCreateTestId("host-1", SESSION_ID)).textContent,
    ).toContain("host offline");
    fireEvent.click(
      getByTestId(`epic-terminal-sidebar-failed-retry-${identityKey}`),
    );
    expect(peekEpicTerminalDurableCreate("host-1", SESSION_ID)?.status).toBe(
      "accepted",
    );
  });

  it("Discard clears the failed job and pending-create marker", async () => {
    await seedFailedCreate("host-1", SESSION_ID);
    const { getByTestId, queryByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );
    const identityKey = epicTerminalUiIdentityKey(
      "failed",
      "host-1",
      SESSION_ID,
    );

    fireEvent.click(
      getByTestId(`epic-terminal-sidebar-failed-discard-${identityKey}`),
    );
    expect(peekEpicTerminalDurableCreate("host-1", SESSION_ID)).toBeNull();
    expect(
      hasTerminalPendingCreate(
        useEpicCanvasStore.getState().pendingCreateTerminalIdentities,
        "host-1",
        SESSION_ID,
      ),
    ).toBe(false);
    expect(queryByTestId(failedCreateTestId("host-1", SESSION_ID))).toBeNull();
  });

  it("settles a lost-response create when the durable row appears", async () => {
    await seedFailedCreate("host-1", SESSION_ID);
    const view = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );
    expect(
      view.getByTestId(failedCreateTestId("host-1", SESSION_ID)),
    ).not.toBeNull();

    durableAuthority.collectionIncludesSession = true;
    view.rerender(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    await waitFor(() => {
      expect(
        view.queryByTestId(failedCreateTestId("host-1", SESSION_ID)),
      ).toBeNull();
    });
    expect(peekEpicTerminalDurableCreate("host-1", SESSION_ID)).toBeNull();
    expect(
      view.getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    ).not.toBeNull();
    expect(
      hasTerminalPendingCreate(
        useEpicCanvasStore.getState().pendingCreateTerminalIdentities,
        "host-1",
        SESSION_ID,
      ),
    ).toBe(false);

    durableAuthority.collectionIncludesSession = false;
    view.rerender(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );
    expect(
      view.queryByTestId(failedCreateTestId("host-1", SESSION_ID)),
    ).toBeNull();
    expect(peekEpicTerminalDurableCreate("host-1", SESSION_ID)).toBeNull();
  });

  it("keeps Retry/Discard when a cached legacy list row is later patched locally", async () => {
    durableAuthority.capability = "legacy";
    durableAuthority.canMutate = false;
    await seedFailedCreate("host-1", SESSION_ID);
    terminalSessions.value = [RUNNING_SESSION];
    const view = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );
    expect(
      view.getByTestId(failedCreateTestId("host-1", SESSION_ID)),
    ).not.toBeNull();
    expect(peekEpicTerminalDurableCreate("host-1", SESSION_ID)?.status).toBe(
      "failed",
    );
    expect(
      view.getByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    ).not.toBeNull();

    terminalSessions.value = [
      { ...RUNNING_SESSION, title: "local-rename-patch" },
    ];
    view.rerender(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(
      view.getByTestId(failedCreateTestId("host-1", SESSION_ID)),
    ).not.toBeNull();
    expect(peekEpicTerminalDurableCreate("host-1", SESSION_ID)?.status).toBe(
      "failed",
    );
    expect(
      hasTerminalPendingCreate(
        useEpicCanvasStore.getState().pendingCreateTerminalIdentities,
        "host-1",
        SESSION_ID,
      ),
    ).toBe(true);
  });

  it("keeps a failed create on another host independent of this session", async () => {
    await seedFailedCreate("host-2", SESSION_ID);
    const { queryByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    expect(queryByTestId(failedCreateTestId("host-2", SESSION_ID))).toBeNull();
    expect(queryByTestId(failedCreateTestId("host-1", SESSION_ID))).toBeNull();
    expect(peekEpicTerminalDurableCreate("host-2", SESSION_ID)?.status).toBe(
      "failed",
    );
  });

  it("namespaces adversarial failed-create identities away from real rows", async () => {
    const adversarialId = '","term-1';
    await seedFailedCreate("host-1", adversarialId);
    const { getByTestId, queryByTestId } = render(
      wrapper(<TerminalsPanelBody epicId="epic-1" tabId={TAB_ID} />),
    );

    expect(
      getByTestId(failedCreateTestId("host-1", adversarialId)),
    ).not.toBeNull();
    expect(
      queryByTestId(`epic-terminal-sidebar-failed-create-${adversarialId}`),
    ).toBeNull();
    expect(queryByTestId(failedCreateTestId("host-1", SESSION_ID))).toBeNull();
  });
});
