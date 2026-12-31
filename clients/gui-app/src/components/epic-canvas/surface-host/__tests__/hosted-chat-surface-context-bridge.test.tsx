/**
 * Pins the environment-to-context bridge for a hosted
 * chat. Scope note - `renderTile` is swapped for a test probe that reads the
 * bridged contexts and surfaces the `isActive` argument the bridge body
 * computed. The full real-`renderTile` path is exercised transitively by the
 * switch-ON ActiveTabBody routing tests; this file's job is narrowly "are
 * the contexts wired right + isActive mirrors ActiveTabBody".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { use } from "react";
import type { ReactNode } from "react";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tileSavedWithMark } from "@/components/task-bots/__tests__/chat-mark-fixture";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import {
  pane,
  TEST_HOST_ID,
} from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { buildSyntheticTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/__tests__/synthetic-tile-surface-fixture";
import type { ReadyTileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import type { HostResourceScope } from "@traycer/protocol/host/resource-scope";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { BrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import {
  defaultTestEpicSessionEnvironment,
  permissiveArtifactIndexLaneSource,
  installTestEpicSessionEnvironment,
  setTestArtifactIndexLane,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import {
  PaneSurfaceActivityContext,
  useHeldPaneFocused,
  usePanePortalContainer,
} from "@/components/epic-tabs/pane-visibility-context";
import {
  useSurfacePresence,
  type SurfacePresence,
} from "@/components/epic-tabs/surface-presence";
import {
  MobileTileOpenTargetContext,
  type MobileTileOpenTarget,
} from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { useMobileHeaderChatId } from "@/components/epic-canvas/mobile/mobile-header-chat-context";
import {
  usePaneActivationFocusIntent,
  type PaneActivationFocusIntent,
} from "@/components/epic-canvas/pane-activation";

function assertTestHandle(
  handle: OpenEpicStoreHandle | null,
): asserts handle is OpenEpicStoreHandle {
  if (handle === null) throw new Error("expected the tab's session handle");
}

const INSTANCE_ID = "chat-bridge-1";
const VIEW_TAB_ID = "view-tab-bridge";
const PANE_ID = "pane-bridge";
const EPIC_ID = "epic-bridge";

const CHAT_NODE = {
  id: INSTANCE_ID,
  instanceId: INSTANCE_ID,
  type: "chat" as const,
  name: "Bridge chat",
  hostId: TEST_HOST_ID,
};

const OPEN_EPIC_HANDLE =
  {} as ReadyTileSurfaceEnvironment["services"]["openEpicHandle"];
const HOST_CLIENT = {} as NonNullable<
  ReadyTileSurfaceEnvironment["services"]["hostClient"]
>;

interface CaptureState {
  lastIsActive: boolean | null;
  lastBrowserSessionsEpicId: string | null;
  lastBrowserSessionsHostClient: ReadyTileSurfaceEnvironment["services"]["hostClient"];
  lastBrowserSessionsHostId: string | null;
  lastOpenSessionsTarget: { epicId: string; tabId: string } | null;
  lastViewTabId: string | null;
  lastOpenEpicHandle: OpenEpicStoreHandle | null;
  lastPanePortalContainer: HTMLElement | null;
  lastPaneActivationFocusIntent: PaneActivationFocusIntent | null;
  lastMobileOpenTarget: MobileTileOpenTarget | null;
  lastMobileHeaderChatId: string | null;
  renderTileCalls: number;
  lastPaneActivity: { visible: boolean; focused: boolean } | null;
  lastHeldPaneFocus: boolean | null;
  lastPresence: SurfacePresence | null;
  lastArtifactIndexSession: ArtifactIndexSession | null;
}

const capture = vi.hoisted((): CaptureState => ({
  lastIsActive: null,
  lastBrowserSessionsEpicId: null,
  lastBrowserSessionsHostClient: null,
  lastBrowserSessionsHostId: null,
  lastOpenSessionsTarget: null,
  lastViewTabId: null,
  lastOpenEpicHandle: null,
  lastPanePortalContainer: null,
  lastPaneActivationFocusIntent: null,
  lastMobileOpenTarget: null,
  lastMobileHeaderChatId: null,
  renderTileCalls: 0,
  lastPaneActivity: null,
  lastHeldPaneFocus: null,
  lastPresence: null,
  lastArtifactIndexSession: null,
}));

interface PermissionRoleState {
  role: string | null;
}

const permissionRole = vi.hoisted((): PermissionRoleState => ({
  role: "owner",
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicPermissionRole: () => permissionRole.role,
}));

vi.mock(
  "@/components/epic-canvas/renderers/browser-sessions-provider",
  async () => {
    const { createElement } = await import("react");
    const { BrowserSessionsContext: Context } =
      await import("@/components/epic-canvas/renderers/browser-sessions-context");
    return {
      BrowserOpenSessionsProvider: (props: {
        readonly epicId: string;
        readonly tabId: string;
        readonly children: ReactNode;
      }) => {
        capture.lastOpenSessionsTarget = {
          epicId: props.epicId,
          tabId: props.tabId,
        };
        return props.children;
      },
      BrowserSessionsHostProvider: (props: {
        readonly scope: HostResourceScope;
        readonly hostClient: ReadyTileSurfaceEnvironment["services"]["hostClient"];
        readonly hostId: string | null;
        readonly children: ReactNode;
      }) => {
        capture.lastBrowserSessionsEpicId =
          props.scope.kind === "epic" ? props.scope.epicId : null;
        capture.lastBrowserSessionsHostClient = props.hostClient;
        return createElement(
          Context.Provider,
          {
            value: {
              hostId: props.hostId,
              lifecycle: "live",
              inventoryReady: true,
              canMaterializeElectron: false,
              remoteDesktopAcceptance: null,
              remoteDesktopPlacementPending: false,
              reopenTabHere: null,
              openTabOnWindow: () => Promise.reject(new Error("not used")),
              prepareOpenTabOnWindow: () => {
                throw new Error("not used");
              },
              connectionGeneration: 0,
              items: [],
              viewports: {},
              setViewport: () => Promise.reject(new Error("not used")),
              reportViewport: () => undefined,
              errorMessage: null,
              retry: () => undefined,
              openTab: () => Promise.reject(new Error("not used")),
              prepareOpenTab: () => {
                throw new Error("not used");
              },
              closeTab: () => Promise.resolve(),
              attachTab: () => Promise.reject(new Error("not used")),
              moveTab: () => Promise.reject(new Error("not used")),
            },
          },
          props.children,
        );
      },
    };
  },
);

vi.mock("@/components/epic-canvas/renderers/tile-render", () => ({
  renderTile: (args: {
    readonly isActive: boolean;
    readonly viewTabId: string;
  }): ReactNode => {
    capture.renderTileCalls += 1;
    capture.lastIsActive = args.isActive;
    // Probe lives under every context the bridge re-provides; reading them
    // here proves the provider wiring without mounting ChatTile.
    function Probe(): ReactNode {
      capture.lastBrowserSessionsHostId =
        use(BrowserSessionsContext)?.hostId ?? null;
      capture.lastViewTabId = use(EpicViewTabContext);
      capture.lastOpenEpicHandle = useOpenEpicHandle();
      capture.lastPanePortalContainer = usePanePortalContainer();
      capture.lastPaneActivationFocusIntent = usePaneActivationFocusIntent();
      capture.lastMobileOpenTarget = use(MobileTileOpenTargetContext);
      capture.lastMobileHeaderChatId = useMobileHeaderChatId();
      capture.lastPaneActivity = use(PaneSurfaceActivityContext);
      capture.lastHeldPaneFocus = useHeldPaneFocused();
      capture.lastPresence = useSurfacePresence(true);
      capture.lastArtifactIndexSession = useArtifactIndexSession();
      return (
        <div
          data-testid="hosted-bridge-probe"
          data-is-active={args.isActive ? "true" : "false"}
          data-view-tab-id={args.viewTabId}
        />
      );
    }
    return <Probe />;
  },
}));

// Import AFTER the mocks so HostedChatSurfaceContextBridge picks them up.
import { HostedChatSurfaceContextBridge } from "@/components/epic-canvas/surface-host/hosted-chat-surface-context-bridge";

function seedChatTile(): void {
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: {
        tabId: VIEW_TAB_ID,
        epicId: EPIC_ID,
        name: "Epic",
      },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        root: pane(PANE_ID, [INSTANCE_ID]),
        activePaneId: PANE_ID,
        tilesByInstanceId: { [INSTANCE_ID]: CHAT_NODE },
        sizesByGroupId: {},
      },
    },
    openTabOrder: [VIEW_TAB_ID],
    activeTabId: VIEW_TAB_ID,
  });
}

function buildEnvironment(
  overrides: Partial<ReadyTileSurfaceEnvironment>,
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
      openEpicHandle: OPEN_EPIC_HANDLE,
      hostClient: HOST_CLIENT,
      geometryAnchorElement: document.createElement("div"),
      panePortalContainer: null,
      isPaneFocusedNow: () => false,
      mobileOpenTarget: null,
      mobileHeaderChatId: null,
    },
    ...overrides,
  });
}

function resetCapture(): void {
  capture.lastIsActive = null;
  capture.lastBrowserSessionsEpicId = null;
  capture.lastBrowserSessionsHostClient = null;
  capture.lastBrowserSessionsHostId = null;
  capture.lastOpenSessionsTarget = null;
  capture.lastViewTabId = null;
  capture.lastOpenEpicHandle = null;
  capture.lastPanePortalContainer = null;
  capture.lastPaneActivationFocusIntent = null;
  capture.lastMobileOpenTarget = null;
  capture.lastMobileHeaderChatId = null;
  capture.renderTileCalls = 0;
  capture.lastPaneActivity = null;
  capture.lastHeldPaneFocus = null;
  capture.lastPresence = null;
  capture.lastArtifactIndexSession = null;
  permissionRole.role = "owner";
}

describe("HostedChatSurfaceContextBridge", () => {
  beforeEach(() => {
    resetCapture();
    handleHostIds.set(OPEN_EPIC_HANDLE, TEST_HOST_ID);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    seedChatTile();
  });
  afterEach(() => {
    cleanup();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    handleHostIds.delete(OPEN_EPIC_HANDLE);
    resetCapture();
  });

  it("re-provides EpicViewTabContext from environment.placement.viewTabId", () => {
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(screen.getByTestId("hosted-bridge-probe")).not.toBeNull();
    expect(capture.lastViewTabId).toBe(VIEW_TAB_ID);
    expect(
      screen
        .getByTestId("hosted-bridge-probe")
        .getAttribute("data-view-tab-id"),
    ).toBe(VIEW_TAB_ID);
  });

  it("provides browser sessions to the hosted chat render root", () => {
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(capture.lastBrowserSessionsEpicId).toBe(EPIC_ID);
    expect(capture.lastBrowserSessionsHostClient).toBe(HOST_CLIENT);
    expect(capture.lastBrowserSessionsHostId).toBe(TEST_HOST_ID);
    // The hosted surface renders in its own React root, so it mounts the open
    // host's inventory itself for the epic and view tab it hosts.
    expect(capture.lastOpenSessionsTarget).toEqual({
      epicId: EPIC_ID,
      tabId: VIEW_TAB_ID,
    });
  });

  it("re-provides the SAME openEpicHandle object reference (no second EpicSessionProvider)", () => {
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(capture.lastOpenEpicHandle).toBe(OPEN_EPIC_HANDLE);
    expect(capture.lastOpenEpicHandle).toBe(
      environment.services.openEpicHandle,
    );
  });

  it("holds the focus its chat had while the task waits behind the screen, and says there that it is away", () => {
    const shownAs = (topLevelVisible: boolean, topLevelFocused: boolean) => (
      <HostedChatSurfaceContextBridge
        environment={buildEnvironment({
          presentation: { topLevelVisible, topLevelFocused },
          canvasActivity: { tabSelected: true, canvasPaneActive: true },
        })}
      />
    );
    const view = render(shownAs(true, true));
    const presence = capture.lastPresence;
    expect(capture.lastHeldPaneFocus).toBe(true);
    expect(presence?.isOnScreen()).toBe(true);

    view.rerender(shownAs(false, false));
    expect(capture.lastPaneActivity).toEqual({
      visible: false,
      focused: false,
    });
    expect(capture.lastHeldPaneFocus).toBe(true);
    expect(presence?.isOnScreen()).toBe(false);

    view.rerender(shownAs(true, false));
    expect(capture.lastHeldPaneFocus).toBe(false);
    expect(capture.lastPresence).toBe(presence);
    expect(presence?.isOnScreen()).toBe(true);
  });

  it("re-provides the exact pane activation focus intent from its environment", () => {
    const focusIntent: PaneActivationFocusIntent = {
      mark: vi.fn(),
      shouldYieldAutoFocus: () => true,
    };
    const environment = {
      ...buildEnvironment({
        canvasActivity: { tabSelected: true, canvasPaneActive: true },
      }),
      paneActivation: { focusIntent },
    };
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(capture.lastPaneActivationFocusIntent).toBe(focusIntent);
    expect(capture.lastPaneActivationFocusIntent?.shouldYieldAutoFocus()).toBe(
      true,
    );
  });

  it("re-provides the phone shell's open target the slot published, so an open from the hosted chat lands in the other tile", () => {
    const mobileOpenTarget: MobileTileOpenTarget = {
      tabId: VIEW_TAB_ID,
      slot: "secondary",
    };
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
      services: {
        openEpicHandle: OPEN_EPIC_HANDLE,
        hostClient: HOST_CLIENT,
        geometryAnchorElement: document.createElement("div"),
        panePortalContainer: null,
        isPaneFocusedNow: () => false,
        mobileOpenTarget,
        mobileHeaderChatId: null,
      },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(capture.lastMobileOpenTarget).toBe(mobileOpenTarget);
  });

  it("re-provides the chat the phone's header names, so the hosted chat's Detailed view eye is not drawn, the task's panel drawer holding the switch", () => {
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
      services: {
        openEpicHandle: OPEN_EPIC_HANDLE,
        hostClient: HOST_CLIENT,
        geometryAnchorElement: document.createElement("div"),
        panePortalContainer: null,
        isPaneFocusedNow: () => false,
        mobileOpenTarget: null,
        mobileHeaderChatId: "chat-in-header",
      },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(capture.lastMobileHeaderChatId).toBe("chat-in-header");
  });

  it("re-provides no header chat for a tile whose own bar carries the controls", () => {
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(capture.lastMobileHeaderChatId).toBeNull();
  });

  it("renders the chat again for a new name, and not for a mark its tab learnt", () => {
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);
    const rendered = capture.renderTileCalls;
    const storeTile = (tile: EpicCanvasTileRef) => {
      act(() => {
        useEpicCanvasStore.setState((state) => ({
          canvasByTabId: {
            ...state.canvasByTabId,
            [VIEW_TAB_ID]: {
              root: pane(PANE_ID, [INSTANCE_ID]),
              activePaneId: PANE_ID,
              tilesByInstanceId: { [INSTANCE_ID]: tile },
              sizesByGroupId: {},
            },
          },
        }));
      });
    };
    const marked = tileSavedWithMark(CHAT_NODE, { kind: "thread" });

    storeTile(marked);
    expect(capture.renderTileCalls).toBe(rendered);
    storeTile({ ...marked, name: "Renamed chat" });
    expect(capture.renderTileCalls).toBeGreaterThan(rendered);
  });

  it("computes isActive = role!==null && tabSelected && canvasPaneActive (true case)", () => {
    permissionRole.role = "owner";
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(capture.lastIsActive).toBe(true);
    expect(
      screen.getByTestId("hosted-bridge-probe").getAttribute("data-is-active"),
    ).toBe("true");
  });

  it.each([
    { tabSelected: true, canvasPaneActive: false },
    { tabSelected: false, canvasPaneActive: true },
  ])("computes isActive = false for %o", (canvasActivity) => {
    permissionRole.role = "owner";
    const environment = buildEnvironment({
      canvasActivity,
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(capture.lastIsActive).toBe(false);
    expect(
      screen.getByTestId("hosted-bridge-probe").getAttribute("data-is-active"),
    ).toBe("false");
  });

  it("computes isActive = false when role is null", () => {
    permissionRole.role = null;
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(capture.lastIsActive).toBe(false);
  });

  it("updates pane consumers for presentation changes without redrawing the tile subtree", () => {
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
    });
    const view = render(
      <HostedChatSurfaceContextBridge environment={environment} />,
    );
    expect(capture.renderTileCalls).toBe(1);
    expect(capture.lastPaneActivity?.visible).toBe(true);

    const initialActivity = capture.lastPaneActivity;
    view.rerender(
      <HostedChatSurfaceContextBridge
        environment={{
          ...environment,
          presentation: { ...environment.presentation },
        }}
      />,
    );
    expect(capture.lastPaneActivity).toBe(initialActivity);

    view.rerender(
      <HostedChatSurfaceContextBridge
        environment={{
          ...environment,
          presentation: { topLevelVisible: false, topLevelFocused: true },
        }}
      />,
    );
    expect(capture.lastPaneActivity).toEqual({ visible: false, focused: true });
    expect(capture.renderTileCalls).toBe(1);

    view.rerender(
      <HostedChatSurfaceContextBridge
        environment={{
          ...environment,
          presentation: { topLevelVisible: false, topLevelFocused: true },
          canvasActivity: { tabSelected: true, canvasPaneActive: false },
        }}
      />,
    );
    expect(capture.lastIsActive).toBe(false);
    expect(capture.renderTileCalls).toBe(2);
  });

  it("design-review F5: re-provides the REAL panePortalContainer value, not the slot's own geometry anchor", () => {
    const realPortalHost = document.createElement("div");
    const geometryAnchor = document.createElement("div");
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
      services: {
        openEpicHandle: OPEN_EPIC_HANDLE,
        hostClient: null,
        geometryAnchorElement: geometryAnchor,
        panePortalContainer: realPortalHost,
        isPaneFocusedNow: () => false,
        mobileOpenTarget: null,
        mobileHeaderChatId: null,
      },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(capture.lastPanePortalContainer).toBe(realPortalHost);
    expect(capture.lastPanePortalContainer).not.toBe(geometryAnchor);
  });

  it("renders nothing when the canvas tile is missing from the store", () => {
    useEpicCanvasStore.setState({
      tabsById: {},
      canvasByTabId: {},
      openTabOrder: [],
      activeTabId: null,
    });
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(screen.queryByTestId("hosted-bridge-probe")).toBeNull();
    expect(capture.lastIsActive).toBeNull();
  });

  it("provides no index session to a tab whose session does not read through the lane", () => {
    const environment = buildEnvironment({
      canvasActivity: { tabSelected: true, canvasPaneActive: true },
    });
    render(<HostedChatSurfaceContextBridge environment={environment} />);

    expect(screen.getByTestId("hosted-bridge-probe")).not.toBeNull();
    expect(capture.lastArtifactIndexSession).toBeNull();
  });

  describe("over a tab whose session reads through the lane", () => {
    beforeEach(() => {
      window.localStorage.clear();
      __getOpenEpicRegistryForTests().disposeAll();
      __resetEpicParkingForTests();
      resetFakeDurableStreamTransports();
      installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
      mountTestSelectionAuthority({
        hosts: [
          {
            hostId: "host-a",
            kind: "remote",
            teamOwned: false,
            route: "relay",
          },
        ],
        readyComputers: ["host-a"],
        pool: "disabled",
      });
    });
    afterEach(() => {
      cleanup();
      __getOpenEpicRegistryForTests().disposeAll();
      __resetEpicParkingForTests();
    });

    async function openedTab() {
      const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
      setTestArtifactIndexLane(permissiveArtifactIndexLaneSource(lane));
      const controller = getEpicSessionController();
      __syncEpicParkingOpenTabsForTests();
      controller.attachSurface(EPIC_ID, VIEW_TAB_ID);
      await waitFor(() =>
        expect(
          controller.readTabSnapshot(EPIC_ID, VIEW_TAB_ID).artifactIndexSession,
        ).not.toBeNull(),
      );
      return controller.readTabSnapshot(EPIC_ID, VIEW_TAB_ID);
    }

    it("re-provides the index session the controller opened for the tab, to an environment carrying the tab's own handle", async () => {
      const snapshot = await openedTab();
      assertTestHandle(snapshot.handle);
      const environment = buildEnvironment({
        canvasActivity: { tabSelected: true, canvasPaneActive: true },
        services: {
          openEpicHandle: snapshot.handle,
          hostClient: HOST_CLIENT,
          geometryAnchorElement: document.createElement("div"),
          panePortalContainer: null,
          isPaneFocusedNow: () => false,
          mobileOpenTarget: null,
          mobileHeaderChatId: null,
        },
      });

      render(<HostedChatSurfaceContextBridge environment={environment} />);

      expect(capture.lastArtifactIndexSession).not.toBeNull();
      expect(capture.lastArtifactIndexSession).toBe(
        snapshot.artifactIndexSession,
      );
    });

    it("provides no index session to an environment carrying another handle than the tab's, so a task's handle is never paired with another's session", async () => {
      await openedTab();
      const environment = buildEnvironment({
        canvasActivity: { tabSelected: true, canvasPaneActive: true },
      });

      render(<HostedChatSurfaceContextBridge environment={environment} />);

      expect(screen.getByTestId("hosted-bridge-probe")).not.toBeNull();
      expect(capture.lastOpenEpicHandle).toBe(OPEN_EPIC_HANDLE);
      expect(capture.lastArtifactIndexSession).toBeNull();
    });
  });
});
