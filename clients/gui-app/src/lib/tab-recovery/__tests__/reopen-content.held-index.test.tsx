/**
 * A reopened task tab's HTML tile while the task's index is held: the saved
 * layout comes back, and the tile's real content asks for nothing until the
 * index stands again.
 */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import {
  confirmedHead,
  placed,
  resetSessionReads,
  sessionReads,
  sessionRequester,
} from "@/components/epic-canvas/renderers/__tests__/index-lane-session-reads";
import { ObjectArtifactTile } from "@/components/epic-canvas/renderers/object-artifact-tile";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
  type IndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import { useTabRecoveryHistory } from "@/lib/tab-recovery/history";
import { reopenClosedTab } from "@/lib/tab-recovery/reopen";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { pane } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicArtifactRef } from "@/stores/epics/canvas/types";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import type { ArtifactsSlice } from "@/stores/epics/open-epic/types";

const EPIC_ID = "epic-reopen-held";
const TAB_ID = "tab-reopen-held-session";
const PAGE_SHA = "a".repeat(64);
const NO_ARTIFACTS: ArtifactsSlice = { byId: {}, allIds: [] };
const NO_VERSIONS = {
  versions: [],
  nextCursor: null,
  currentVersionNumber: null,
};

const mocks = vi.hoisted(() => ({
  openTile: vi.fn(() => null),
  sessionClient: null as HostClient<
    import("@/lib/host").HostRpcRegistry
  > | null,
  tabHostReads: [] as unknown[],
  frameSource: null as
    | import("@/components/sandbox/sandbox-frame").SandboxSource
    | null,
}));

vi.mock("@/components/sandbox/sandbox-frame", () => ({
  SandboxFrame: (props: {
    readonly source: import("@/components/sandbox/sandbox-frame").SandboxSource;
  }) => {
    mocks.frameSource = props.source;
    return <div data-testid="sandbox-frame" />;
  },
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: mocks.openTile }),
}));
vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useArtifactById: () => null,
  useEpicArtifactBodyLease: () => undefined,
  useEpicCommentRoomAvailability: () => ({ kind: "checking" as const }),
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/host/use-host-query", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/host/use-host-query")>()),
  useHostQuery: () => ({
    data: NO_VERSIONS,
    isPending: false,
    isError: false,
    isFetching: false,
    refetch: () => undefined,
  }),
}));
vi.mock("@/hooks/comments/use-frame-comments-enabled", () => ({
  useFrameCommentsEnabled: () => true,
}));
vi.mock("@/hooks/comments/use-frame-comment-threads", () => ({
  useFrameCommentThreads: () => [],
}));
vi.mock("@/components/comments/anchored-draft-popover", () => ({
  AnchoredDraftPopover: () => null,
}));
vi.mock("@/components/html-artifact/html-artifact-download-button", () => ({
  HtmlArtifactDownloadMenuItem: () => null,
}));
vi.mock("@/hooks/use-epic-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-epic-store")>()),
  useEpicStore: <T,>(
    selector: (state: { artifacts: ArtifactsSlice }) => T,
  ): T => selector({ artifacts: NO_ARTIFACTS }),
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => ({
    requestWithSignal: (...args: unknown[]) => {
      mocks.tabHostReads.push(args);
      return Promise.resolve({ kind: "unavailable", reason: "missing" });
    },
  }),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => mocks.sessionClient,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

const router: KeybindingRouter = {
  getPathname: () => "/",
  navigateHome: () => undefined,
  navigateSettings: () => undefined,
  navigateToEpic: () => undefined,
  navigateToEpicTab: () => undefined,
  navigateToEpicList: () => undefined,
  navigateSettingsSection: () => undefined,
  navigateToTabIntent: () => undefined,
  goBack: () => undefined,
  goForward: () => undefined,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

const NODE: EpicArtifactRef = {
  id: "page",
  instanceId: "instance-page",
  type: "html",
  name: "Report",
  hostId: "host-tile",
};

let rig: IndexLaneRig;

function WhenSessionOpen(props: { readonly children: ReactNode }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : props.children;
}

/** The tile of each artifact the reopened tab's saved layout holds. */
function ReopenedTiles(props: { readonly tabId: string }): ReactNode {
  const open = useEpicCanvasStore((s) => s.openTabOrder.includes(props.tabId));
  const tiles = useEpicCanvasStore(
    (s) => s.canvasByTabId[props.tabId]?.tilesByInstanceId,
  );
  if (!open || tiles === undefined) return null;
  return Object.values(tiles).map((tile) =>
    tile !== undefined && tile.type === "html" ? (
      <EpicViewTabContext key={tile.instanceId} value={props.tabId}>
        <TabHostContext.Provider value="host-tile">
          <ObjectArtifactTile node={NODE} epicId={EPIC_ID} />
        </TabHostContext.Provider>
      </EpicViewTabContext>
    ) : null,
  );
}

/**
 * Puts every open task tab in the strip, `activeTabId` showing: a tab the strip
 * does not list is closed with its neighbour, and takes the session with it.
 */
function seedStrip(activeTabId: string): void {
  const refs = useEpicCanvasStore
    .getState()
    .openTabOrder.map((id) => ({ kind: "epic", id }) as const);
  useTabsStore.setState({
    version: 2,
    items: refs.map((ref) => ({ kind: "tab", id: tabItemId(ref), ref })),
    activeItemId: tabItemId({ kind: "epic", id: activeTabId }),
    stripOrder: refs,
    systemTabs: { history: null, settings: null },
  });
}

/** A second tab of the task holding the page, closed while a first stays open. */
function closeSecondTabHoldingPage(): string {
  useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  const tabId = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
  useEpicCanvasStore.setState((state) => ({
    canvasByTabId: {
      ...state.canvasByTabId,
      [tabId]: {
        root: pane("pane-1", [NODE.instanceId]),
        activePaneId: "pane-1",
        tilesByInstanceId: { [NODE.instanceId]: NODE },
        sizesByGroupId: {},
      },
    },
  }));
  seedStrip(tabId);
  expect(
    tabCommandCoordinator.closeRefAfterConfirmed({ kind: "epic", id: tabId }),
  ).toBe(true);
  return tabId;
}

/** Asks the drawn frame's source for the page, as the frame's loader does. */
async function readPage(): Promise<string> {
  const source = mocks.frameSource;
  if (source === null || source.kind !== "artifact") return "no frame";
  const result = await source.readSpan(
    PAGE_SHA,
    0,
    1,
    new AbortController().signal,
  );
  return "bytes" in result ? "bytes" : result.unavailable;
}

function reads(): number {
  return sessionReads.length + mocks.tabHostReads.length;
}

beforeEach(() => {
  resetSessionReads();
  mocks.tabHostReads = [];
  mocks.frameSource = null;
  mocks.openTile.mockClear();
  rig = createIndexLaneRig({ epicId: EPIC_ID, tabId: TAB_ID, lane: true });
  mocks.sessionClient = sessionRequester(
    rig.questions.hostClient,
    sessionReads,
  );
  setTestEpicSessionHostClientResolver(() => mocks.sessionClient);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabRecoveryHistory.setState({ entries: [], ready: true });
});

afterEach(() => {
  cleanup();
  disposeIndexLaneRig();
  mocks.sessionClient = null;
});

describe("reopening a task tab while its index is held", () => {
  it("restores the layout, and the tile asks for nothing until the index stands", async () => {
    rig.lane.upsert([
      placed(
        {
          id: "page",
          kind: "html",
          folderName: "report",
          layout: "folder",
          relativePath: null,
          parentId: null,
        },
        confirmedHead({ "index.html": PAGE_SHA }, 1),
      ),
    ]);
    let tabId = "";
    function Tiles(): ReactNode {
      return tabId === "" ? null : <ReopenedTiles tabId={tabId} />;
    }
    const tree = () => (
      <rig.Wrapper>
        <WhenSessionOpen>
          <span data-testid="session-open" />
          <Tiles />
        </WhenSessionOpen>
      </rig.Wrapper>
    );
    const view = render(tree());
    await screen.findByTestId("session-open");
    await waitFor(() =>
      expect(
        getEpicSessionController().readArtifactIndexSession(EPIC_ID),
      ).not.toBeNull(),
    );
    tabId = closeSecondTabHoldingPage();
    view.rerender(tree());
    act(() => rig.lane.setIndexConfirmed(false));
    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();

    await act(() => reopenClosedTab(router));
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));

    expect(
      Object.keys(
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ??
          {},
      ),
    ).toEqual([NODE.instanceId]);
    expect(reads()).toBe(0);
    expect(mocks.openTile).not.toHaveBeenCalled();

    act(() => rig.lane.setIndexConfirmed(true));

    await screen.findByTestId("sandbox-frame");
    let after = "";
    await act(async () => {
      after = await readPage();
    });
    expect(after).toBe("bytes");
    expect(reads()).toBeGreaterThan(0);
  });
});
