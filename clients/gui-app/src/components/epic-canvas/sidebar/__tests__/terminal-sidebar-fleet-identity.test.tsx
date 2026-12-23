import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { PlainTerminalProjection } from "@traycer/protocol/host/terminal/plain-schemas";
import { TooltipProvider } from "@/components/ui/tooltip";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import {
  getPaneScopedDndId,
  getTerminalTileDragId,
} from "@/components/epic-canvas/dnd/dnd";
import {
  replacePlainTerminalSnapshot,
  setPlainTerminalStreamStatus,
  settlePlainTerminalSnapshot,
  type PlainTerminalCollection,
} from "@/lib/terminals/plain-terminal-authority";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicCanvasTerminalTileDragData } from "@/components/epic-canvas/dnd/dnd";

const EPIC_ID = "epic-1";
const HOST_A = "host-a";
const HOST_B = "host-b";
const SHARED_ID = "shared-term";

const durableCollection = vi.hoisted(() => ({
  value: null as PlainTerminalCollection | null,
}));

const draggableCalls = vi.hoisted(() => ({
  calls: [] as Array<{
    readonly id: string;
    readonly data: EpicCanvasTerminalTileDragData;
  }>,
}));

const resourceChipCalls = vi.hoisted(() => ({
  calls: [] as Array<{
    readonly kind: string;
    readonly ownerId: string;
    readonly hostId: string | null;
    readonly metrics: ReadonlyArray<string>;
  }>,
}));

function epicRunningPlainTerminal(
  terminalId: string,
  hostId: string,
  title: string,
): PlainTerminalProjection {
  return {
    record: {
      terminalId,
      hostId,
      scope: { kind: "epic", epicId: EPIC_ID },
      launch: {
        cwd: "/tmp/work",
        shellCommand: "/bin/zsh",
        shellArgs: [],
      },
      manualTitle: title,
      revision: 1,
      createdAt: "2026-08-17T10:00:00.000Z",
      updatedAt: "2026-08-17T10:00:00.000Z",
    },
    runtime: {
      status: "running",
      sessionId: terminalId,
      currentCwd: "/tmp/work",
      activeProcessName: null,
      cols: 80,
      rows: 24,
    },
  };
}

function freshPlainCollection(
  terminals: readonly PlainTerminalProjection[],
): PlainTerminalCollection {
  return setPlainTerminalStreamStatus(
    settlePlainTerminalSnapshot(
      replacePlainTerminalSnapshot(undefined, terminals),
    ),
    "open",
  );
}

// A terminal's task directory is named by its host's directory row; this
// suite has no host directory and no task terminal in the task's own folder.
vi.mock("@/hooks/terminal/use-task-home-directory", () => ({
  useTaskHomeDirectory: () => null,
  useTaskHomeDirectoryFor: () => () => null,
}));
vi.mock("@dnd-kit/core", () => ({
  useDraggable: (args: {
    readonly id: string;
    readonly data: EpicCanvasTerminalTileDragData;
  }) => {
    draggableCalls.calls.push(args);
    return {
      attributes: {},
      listeners: {},
      setNodeRef: () => undefined,
      isDragging: false,
    };
  },
}));

// The chips follow the Resource monitor's own region values now (L-60), so
// the row asks this hook rather than reading a settings field. A deliberate
// subset here, so the chip assertions below prove the row passes the hook's
// answer through rather than a default of its own.
vi.mock("@/hooks/resources/use-navigator-resource-metrics", () => ({
  useNavigatorResourceMetrics: () => ["memory"],
}));
vi.mock("@/components/resources/resource-usage-chip", () => ({
  NavigatorResourceHotspotChip: (props: {
    readonly owner: {
      readonly kind: string;
      readonly ownerId: string;
      readonly hostId: string | null;
    } | null;
    readonly metrics: ReadonlyArray<string>;
  }) => {
    if (props.owner === null) return null;
    resourceChipCalls.calls.push({ ...props.owner, metrics: props.metrics });
    return (
      <span
        data-testid={`owner-resource-chip-${props.owner.hostId}-${props.owner.ownerId}`}
      />
    );
  },
}));

vi.mock("@/lib/host", () => ({
  useHostDirectory: () => ({ findById: () => null }),
  useHostClient: () => null,
  useHostRuntimeClient: () => ({
    resolveHostById: () => null,
    getRequestContext: () => null,
    getRequestContextUserId: () => null,
    createRequester: () => null,
  }),
}));

vi.mock("@/lib/terminals/resolve-plain-terminal-owner-client", () => ({
  useResolvePlainTerminalOwnerHostClient: () => () => ({
    request: vi.fn(),
  }),
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => HOST_A,
}));

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => ({ request: vi.fn() }),
}));

vi.mock("@/hooks/epic/use-epic-nested-focus-navigation", () => ({
  useEpicNestedFocusNavigation:
    () => (_epicId: string, _tabId: string, prepare: () => unknown) =>
      prepare(),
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
  useHostPlainTerminalAuthority: () => ({
    hostId: HOST_A,
    scope: { kind: "epic", epicId: EPIC_ID },
    capability: {
      status: "capable",
      schemaVersion: { major: 2, minor: 1 },
    },
    canMutate: true,
    query: stubHostQueryResult(undefined),
    collection: durableCollection.value,
  }),
}));

vi.mock("@/hooks/terminal/use-plain-terminal-mutations", () => ({
  useHostPlainTerminalMutations: () => ({
    close: { mutateAsync: vi.fn(), isPending: false },
    rename: { mutate: vi.fn(), isPending: false },
  }),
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

import { TerminalsPanelBody } from "../epic-terminal-sidebar";
import { stubHostQueryResult } from "@/lib/host/test-support/stub-host-query-result";

function wrapper(node: ReactNode): ReactNode {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return (
    <QueryClientProvider client={queryClient}>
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

describe("terminal sidebar fleet identity consumers", () => {
  beforeEach(() => {
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    draggableCalls.calls = [];
    resourceChipCalls.calls = [];
    durableCollection.value = freshPlainCollection([
      epicRunningPlainTerminal(SHARED_ID, HOST_A, "Host A shell"),
      epicRunningPlainTerminal(SHARED_ID, HOST_B, "Host B shell"),
    ]);
  });

  afterEach(() => {
    cleanup();
  });

  it("highlights, registers DnD, and selects resources per owner host", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Epic");
    store.openTileInTab(tabId, {
      id: SHARED_ID,
      instanceId: "inst-host-a",
      type: "terminal",
      name: "Host A shell",
      hostId: HOST_A,
      authority: "host",
      legacyFallback: {
        name: "Host A shell",
        titleSource: "manual",
        cwd: "/tmp/work",
      },
    });

    render(wrapper(<TerminalsPanelBody epicId={EPIC_ID} tabId={tabId} />));

    const hostARow = screen.getByText("Host A shell").closest("button");
    const hostBRow = screen.getByText("Host B shell").closest("button");
    if (hostARow === null || hostBRow === null) {
      throw new Error("expected both fleet rows");
    }
    expect(hostARow.getAttribute("data-terminal-host-id")).toBe(HOST_A);
    expect(hostBRow.getAttribute("data-terminal-host-id")).toBe(HOST_B);
    expect(hostARow.className).toContain("bg-foreground/8 font-medium");
    expect(hostBRow.className).not.toContain("font-medium");

    const dragIds = draggableCalls.calls.map((call) => call.id);
    expect(dragIds).toEqual(
      expect.arrayContaining([
        getPaneScopedDndId(tabId, getTerminalTileDragId(SHARED_ID, HOST_A)),
        getPaneScopedDndId(tabId, getTerminalTileDragId(SHARED_ID, HOST_B)),
      ]),
    );
    expect(new Set(dragIds).size).toBe(dragIds.length);
    expect(
      draggableCalls.calls.map((call) => call.data.tile.hostId).sort(),
    ).toEqual([HOST_A, HOST_B].sort());

    // Each row's chip carries the hook's metrics for its OWN host.
    expect(resourceChipCalls.calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "terminal",
          ownerId: SHARED_ID,
          hostId: HOST_A,
          metrics: ["memory"],
        }),
        expect.objectContaining({
          kind: "terminal",
          ownerId: SHARED_ID,
          hostId: HOST_B,
          metrics: ["memory"],
        }),
      ]),
    );
  });

  it("pins each opened row, so clicking a second row keeps the first open", () => {
    const store = useEpicCanvasStore.getState();
    const tabId = store.openEpicTab(EPIC_ID, "Epic");

    render(wrapper(<TerminalsPanelBody epicId={EPIC_ID} tabId={tabId} />));

    const hostARow = screen.getByText("Host A shell").closest("button");
    const hostBRow = screen.getByText("Host B shell").closest("button");
    if (hostARow === null || hostBRow === null) {
      throw new Error("expected both fleet rows");
    }

    fireEvent.click(hostARow);
    fireEvent.click(hostBRow);

    // Double-click on a terminal row is RENAME, so a `single` (preview)
    // gesture would leave NO gesture that pins the tile: the second row's
    // preview would evict the first one's.
    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    expect(Object.keys(canvas?.tilesByInstanceId ?? {})).toHaveLength(2);
  });
});
