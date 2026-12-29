/**
 * A hosted chat gets its contexts only from the surface bridge: what an
 * artifact card there draws while the task's index is held.
 */
import { use, type ReactNode } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { ArtifactCardSegment } from "@/components/chat/segments/artifact-card-segment";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { buildSyntheticTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import type { ReadyTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  installPagedIndexLane,
  type PagedIndexLane,
} from "@/lib/host/test-support/index-lane-session-rig";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  ArtifactIndexDisplaySessionContext,
  ArtifactIndexSessionContext,
} from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  pane,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const provided = vi.hoisted(
  (): {
    active: ArtifactIndexSession | null;
    display: ArtifactIndexSession | null;
  } => ({ active: null, display: null }),
);

vi.mock("@/lib/epic-selectors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-selectors")>()),
  useEpicPermissionRole: () => "owner",
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile: () => null }),
}));
vi.mock("@/components/epic-canvas/renderers/browser-sessions-provider", () => ({
  BrowserOpenSessionsProvider: (props: { readonly children: ReactNode }) =>
    props.children,
  BrowserSessionsHostProvider: (props: { readonly children: ReactNode }) =>
    props.children,
}));
vi.mock("@/components/epic-canvas/renderers/tile-render", () => ({
  renderTile: (): ReactNode => {
    function HostedCard(): ReactNode {
      provided.active = use(ArtifactIndexSessionContext);
      provided.display = use(ArtifactIndexDisplaySessionContext);
      return (
        <TabHostContext.Provider value={TEST_HOST_ID}>
          <ArtifactCardSegment
            findUnitId={null}
            operation="update"
            artifactKind="spec"
            artifactId="doc"
            title="Captured label"
            change={null}
          />
        </TabHostContext.Provider>
      );
    }
    return <HostedCard />;
  },
}));

// Import AFTER the mocks so HostedChatSurfaceContextBridge picks them up.
import { HostedChatSurfaceContextBridge } from "@/components/epic-canvas/surface-host/hosted-chat-surface-context-bridge";

const INSTANCE_ID = "chat-held-card";
const VIEW_TAB_ID = "view-tab-held-card";
const PANE_ID = "pane-held-card";
const EPIC_ID = "epic-held-card";

let paged: PagedIndexLane | null = null;
const openedHandles: OpenedStoreForTest[] = [];

beforeEach(() => {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
  provided.active = null;
  provided.display = null;
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: EPIC_ID, name: "Epic" },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        root: pane(PANE_ID, [INSTANCE_ID]),
        activePaneId: PANE_ID,
        tilesByInstanceId: {
          [INSTANCE_ID]: {
            id: INSTANCE_ID,
            instanceId: INSTANCE_ID,
            type: "chat",
            name: "Held chat",
            hostId: TEST_HOST_ID,
          },
        },
        sizesByGroupId: {},
      },
    },
    openTabOrder: [VIEW_TAB_ID],
    activeTabId: VIEW_TAB_ID,
  });
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  mountTestSelectionAuthority({
    hosts: [
      { hostId: "host-a", kind: "remote", teamOwned: false, route: "relay" },
    ],
    readyComputers: ["host-a"],
    pool: "disabled",
  });
});
afterEach(() => {
  cleanup();
  paged?.restore();
  paged = null;
  for (const handle of openedHandles.splice(0)) handle.dispose();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetEpicParkingForTests();
});

async function openedTask() {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([entryOf("doc", { title: "Pinned spec" })]);
  paged = installPagedIndexLane(lane, "onOpen");
  const controller = getEpicSessionController();
  __syncEpicParkingOpenTabsForTests();
  controller.attachSurface(EPIC_ID, VIEW_TAB_ID);
  await waitFor(() =>
    expect(
      controller.readTabSnapshot(EPIC_ID, VIEW_TAB_ID).artifactIndexSession,
    ).not.toBeNull(),
  );
  const { handle } = controller.readTabSnapshot(EPIC_ID, VIEW_TAB_ID);
  if (handle === null) throw new Error("expected the tab's session handle");
  return { lane, handle };
}

function environmentFor(
  handle: ReadyTileSurfaceEnvironment["services"]["openEpicHandle"],
): ReadyTileSurfaceEnvironment {
  return buildSyntheticTileSurfaceEnvironment(INSTANCE_ID, {
    identity: {
      instanceId: INSTANCE_ID,
      tileKind: "chat",
      contentId: INSTANCE_ID,
      epicId: EPIC_ID,
      hostId: TEST_HOST_ID,
    },
    placement: {
      epicId: EPIC_ID,
      viewTabId: VIEW_TAB_ID,
      paneId: PANE_ID,
      hostId: TEST_HOST_ID,
    },
    services: {
      openEpicHandle: handle,
      hostClient: null,
      geometryAnchorElement: document.createElement("div"),
      panePortalContainer: null,
      isPaneFocusedNow: () => false,
      mobileOpenTarget: null,
      mobileHeaderChatId: null,
    },
    canvasActivity: { tabSelected: true, canvasPaneActive: true },
  });
}

describe("an artifact card in a hosted chat", () => {
  it("keeps its title and does not open while the task's index is held", async () => {
    const { lane, handle } = await openedTask();
    render(
      <HostedChatSurfaceContextBridge environment={environmentFor(handle)} />,
    );
    await screen.findByRole("button", { name: "Open Pinned spec" });

    act(() => lane.setIndexConfirmed(false));

    expect(provided.active).toBeNull();
    expect(screen.getByText("Pinned spec")).toBeTruthy();
    expect(document.querySelector(".line-through")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
  });

  it("gets neither index session with another handle than the tab's", async () => {
    await openedTask();
    const other = openStoreForTest({
      epicId: EPIC_ID,
      userId: null,
      factories: silentLaneFactories(),
      writeCommand: null,
    });
    openedHandles.push(other);

    render(
      <HostedChatSurfaceContextBridge environment={environmentFor(other)} />,
    );

    expect(screen.getByText("Captured label")).toBeTruthy();
    expect(provided.active).toBeNull();
    expect(provided.display).toBeNull();
  });
});
