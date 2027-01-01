import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { MobileTaskPanelDrawer } from "@/components/epic-canvas/mobile/mobile-task-panel-drawer";
import {
  selectMobileSecondaryTile,
  selectMobileTile,
} from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  chatProjection,
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TerminalsPanelBody } from "@/components/epic-canvas/sidebar/epic-terminal-sidebar";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { disposeAllChatSessions } from "@/lib/registries/chat-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { useMobileTaskPanelStore } from "@/stores/layout/mobile-task-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import {
  replacePlainTerminalState,
  settlePlainTerminalSnapshot,
  type PlainTerminalCollection,
} from "@/lib/terminals/plain-terminal-authority";
import { resetEpicTerminalDurableCreatesForTests } from "@/lib/terminals/epic-terminal-durable-create-coordinator";
import { stubHostQueryResult } from "@/lib/host/test-support/stub-host-query-result";

const EPIC_ID = "drawer-terminal-pick-task";
const HOST_A = mockLocalHostEntry.hostId;
const HOST_B = "unreachable-terminal-host";
const SESSION_ID = "drawer-terminal-session";
const LEFT_CHAT_ID = "drawer-terminal-left-chat";
const RIGHT_CHAT_ID = "drawer-terminal-right-chat";
const viewport = vi.hoisted(() => ({ twoTilesFit: true }));
const terminalData = vi.hoisted(() => ({
  collection: null as PlainTerminalCollection | null,
  unreachableHostId: null as string | null,
}));

vi.mock("@/hooks/ui/use-mobile-layout-form", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-layout-form")>();
  return { ...actual, readMobileTwoTilesFit: () => viewport.twoTilesFit };
});
vi.mock("@/components/epic-canvas/mobile/use-tab-presented", () => ({
  useTabPresented: () => true,
}));
vi.mock("@/components/task-bots/task-panel/task-panel", () => ({
  TaskPanel: (props: { readonly epicId: string; readonly tabId: string }) => (
    <SnapshotLoadingProvider
      value={{ snapshotLoaded: true, snapshotFetchError: null }}
    >
      <TerminalsPanelBody epicId={props.epicId} tabId={props.tabId} />
    </SnapshotLoadingProvider>
  ),
  TaskPanelLoading: () => null,
}));
vi.mock("@/lib/host", () => ({
  useHostDirectory: () => ({ findById: () => null }),
}));
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => HOST_A,
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => ({ request: vi.fn() }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({ request: vi.fn() }),
}));
vi.mock("@/lib/terminals/resolve-plain-terminal-owner-client", () => ({
  useResolvePlainTerminalOwnerHostClient: () => (hostId: string) =>
    hostId === terminalData.unreachableHostId ? null : { request: vi.fn() },
  resolvePlainTerminalOwnerHostClient: () => ({ request: vi.fn() }),
}));
vi.mock("@/hooks/terminal/use-terminal-list-query", () => ({
  useTerminalList: () => ({
    data: { sessions: [] },
    isPending: false,
    isError: false,
    error: null,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));
vi.mock("@/hooks/terminal/use-terminal-kill-for-mutation", () => ({
  useTerminalKillFor: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/terminal/use-terminal-rename-for-mutation", () => ({
  useTerminalRenameFor: () => ({ mutate: vi.fn(), isPending: false }),
}));
vi.mock("@/hooks/terminal/use-plain-terminal-authority", () => ({
  useHostPlainTerminalAuthority: (args: { readonly hostId: string }) => ({
    hostId: args.hostId,
    scope: { kind: "epic", epicId: EPIC_ID },
    capability: { status: "capable", schemaVersion: { major: 2, minor: 1 } },
    canMutate: true,
    query: stubHostQueryResult(undefined),
    collection: terminalData.collection,
    coverage: terminalData.collection?.coverage ?? null,
  }),
}));
vi.mock("@/hooks/terminal/use-plain-terminal-mutations", () => ({
  useHostPlainTerminalMutations: () => ({
    close: { mutateAsync: vi.fn(), isPending: false },
    rename: { mutate: vi.fn(), isPending: false },
  }),
}));
vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation:
    () => (_epicId: string, _tabId: string, prepare: () => unknown) =>
      prepare(),
}));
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

function durableTerminal(hostId: string): PlainTerminalProjection {
  return {
    record: {
      terminalId: SESSION_ID,
      hostId,
      scope: { kind: "epic", epicId: EPIC_ID },
      launch: { cwd: "/tmp/work", shellCommand: "/bin/zsh", shellArgs: [] },
      manualTitle: "Drawer shell",
      revision: 1,
      createdAt: "2026-08-17T10:00:00.000Z",
      updatedAt: "2026-08-17T10:00:00.000Z",
    },
    runtime: {
      status: "running",
      sessionId: SESSION_ID,
      currentCwd: "/tmp/work",
      activeProcessName: null,
      cols: 80,
      rows: 24,
    },
  };
}

function fleet(hostId: string): PlainTerminalCollection {
  return settlePlainTerminalSnapshot(
    replacePlainTerminalState(undefined, {
      coverage: "complete-fleet",
      scope: { kind: "epic", epicId: EPIC_ID },
      terminals: [durableTerminal(hostId)],
    }),
  );
}

function Providers(props: { readonly children: ReactNode }): ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <EpicSessionContext.Provider value={handle}>
          <EpicViewTabContext.Provider value={tabId}>
            {props.children}
          </EpicViewTabContext.Provider>
        </EpicSessionContext.Provider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

let tabId = "";
let leftInstanceId = "";
let rightInstanceId = "";

function setupCanvas(leftType: "chat" | "terminal"): void {
  warmEpic(EPIC_ID, [
    chatProjection(LEFT_CHAT_ID, {
      title: "Left chat",
      userId: "drawer-terminal-owner",
      hostId: HOST_A,
      chatKind: "bot",
    }),
    chatProjection(RIGHT_CHAT_ID, {
      title: "Right chat",
      userId: "drawer-terminal-owner",
      hostId: HOST_A,
      chatKind: "thread",
    }),
  ]);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("expected warmed task");
  handleHostIds.set(handle, HOST_A);
  handle.store.setState({ snapshotLoaded: true });
  const store = useEpicCanvasStore.getState();
  tabId = store.openEpicTab(EPIC_ID, "Task");
  store.openBotsPaneTileInTab(
    tabId,
    leftType === "chat"
      ? {
          id: LEFT_CHAT_ID,
          instanceId: "instance-left-chat",
          type: "chat",
          name: "Left chat",
          hostId: HOST_A,
        }
      : {
          id: SESSION_ID,
          instanceId: "instance-left-terminal",
          type: "terminal",
          name: "Drawer shell",
          hostId: HOST_A,
          authority: "host",
          legacyFallback: {
            name: "Drawer shell",
            titleSource: "manual",
            cwd: "/tmp/work",
          },
        },
  );
  store.openSidePaneTileInTab(tabId, {
    id: RIGHT_CHAT_ID,
    instanceId: "instance-right-chat",
    type: "chat",
    name: "Right chat",
    hostId: HOST_A,
  });
  let canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected canvas");
  if (canvas.root === null) throw new Error("expected two pane canvas");
  const primaryPane = collectPanes(canvas.root).find(
    (pane) => pane.role === "bots",
  );
  if (primaryPane === undefined) throw new Error("expected primary pane");
  useEpicCanvasStore.setState((state) => {
    const current = state.canvasByTabId[tabId];
    if (current === undefined) return state;
    return {
      canvasByTabId: {
        ...state.canvasByTabId,
        [tabId]: { ...current, activePaneId: primaryPane.id },
      },
    };
  });
  canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected selected canvas");
  const left = Object.values(canvas.tilesByInstanceId).find(
    (tile) => tile?.id === (leftType === "chat" ? LEFT_CHAT_ID : SESSION_ID),
  );
  const right = Object.values(canvas.tilesByInstanceId).find(
    (tile) => tile?.id === RIGHT_CHAT_ID,
  );
  if (left === undefined || right === undefined)
    throw new Error("expected both pane tiles");
  leftInstanceId = left.instanceId;
  rightInstanceId = right.instanceId;
  useEpicCanvasStore.getState().setMobileSecondaryTile(tabId, {
    instanceId: rightInstanceId,
    transient: false,
  });
}

function Drawer(props: { readonly slot: "primary" | "secondary" }): ReactNode {
  const canvas = useEpicCanvasStore((state) => state.canvasByTabId[tabId]);
  const mobileSecondary = useEpicCanvasStore(
    (state) => state.mobileSecondaryTileByTabId[tabId],
  );
  const primary = canvas === undefined ? null : selectMobileTile(canvas);
  const secondary =
    canvas === undefined
      ? null
      : selectMobileSecondaryTile(canvas, mobileSecondary, primary);
  const front = props.slot === "secondary" ? secondary : primary;
  return (
    <MobileTaskPanelDrawer
      epicId={EPIC_ID}
      tabId={tabId}
      slot={props.slot}
      frontInstanceId={front?.ref.instanceId ?? null}
      frontChat={null}
    />
  );
}

beforeEach(() => {
  viewport.twoTilesFit = true;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useMobileTaskPanelStore.setState({ openTabId: null, openedFrom: null });
  terminalData.collection = fleet(HOST_A);
  terminalData.unreachableHostId = null;
  resetEpicTerminalDurableCreatesForTests();
  tabId = "";
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  coolAllEpics();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTaskPanelStore.setState(useTaskPanelStore.getInitialState(), true);
  useMobileTaskPanelStore.setState({ openTabId: null, openedFrom: null });
  resetEpicTerminalDurableCreatesForTests();
});

/** What the phone shows on the left and on the right. */
function shownTiles(): {
  readonly left: EpicCanvasTileRef | null;
  readonly right: EpicCanvasTileRef | null;
} {
  const state = useEpicCanvasStore.getState();
  const canvas = state.canvasByTabId[tabId];
  if (canvas === undefined) throw new Error("expected canvas");
  const primary = selectMobileTile(canvas);
  const secondary = selectMobileSecondaryTile(
    canvas,
    state.mobileSecondaryTileByTabId[tabId],
    primary,
  );
  return { left: primary?.ref ?? null, right: secondary?.ref ?? null };
}

async function tapTerminalRow(): Promise<void> {
  await userEvent
    .setup()
    .click(
      await screen.findByTestId(`epic-terminal-sidebar-item-${SESSION_ID}`),
    );
}

function expectDrawerClosed(): void {
  expect(useMobileTaskPanelStore.getState()).toMatchObject({
    openTabId: null,
    openedFrom: null,
  });
  expect(screen.queryByTestId("mobile-task-panel-drawer")).toBeNull();
}

describe("terminal picks in the phone task drawer", () => {
  it("opens the terminal on the right and closes, and closes again when that same terminal is tapped", async () => {
    setupCanvas("chat");
    act(() => useMobileTaskPanelStore.getState().openFrom(tabId, "secondary"));
    render(<Drawer slot="secondary" />, { wrapper: Providers });

    await tapTerminalRow();

    const first = shownTiles();
    expect(first.left?.instanceId).toBe(leftInstanceId);
    expect(first.right?.id).toBe(SESSION_ID);
    expectDrawerClosed();

    act(() => useMobileTaskPanelStore.getState().openFrom(tabId, "secondary"));
    await tapTerminalRow();

    const second = shownTiles();
    expect(second.left?.instanceId).toBe(leftInstanceId);
    expect(second.right?.instanceId).toBe(first.right?.instanceId);
    expectDrawerClosed();
  });

  it("closes the first tile's drawer when the terminal it already shows is tapped", async () => {
    setupCanvas("terminal");
    act(() => useMobileTaskPanelStore.getState().setOpen(tabId, true));
    render(<Drawer slot="primary" />, { wrapper: Providers });

    await tapTerminalRow();

    expect(shownTiles().left?.instanceId).toBe(leftInstanceId);
    expectDrawerClosed();
  });

  it("opens nothing and stays open when the terminal's computer is unreachable", async () => {
    terminalData.collection = fleet(HOST_B);
    terminalData.unreachableHostId = HOST_B;
    setupCanvas("chat");
    act(() => useMobileTaskPanelStore.getState().openFrom(tabId, "secondary"));
    render(<Drawer slot="secondary" />, { wrapper: Providers });

    await tapTerminalRow();

    expect(shownTiles().left?.instanceId).toBe(leftInstanceId);
    expect(shownTiles().right?.instanceId).toBe(rightInstanceId);
    expect(useMobileTaskPanelStore.getState()).toMatchObject({
      openTabId: tabId,
      openedFrom: "secondary",
    });
    expect(screen.getByTestId("mobile-task-panel-drawer")).not.toBeNull();
  });
});
