import { isEpicSurfaceVisible } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import type { EpicRouteSessionBodyProps } from "@/components/epic-canvas/epic-route-session-body";
import type { BrowserSessionInfo } from "@traycer/protocol/host/browser/contracts";
import { TabSurfaceActivityProvider } from "@/components/layout/tab-surface-activity";
import type { BrowserSessionsState } from "@/components/epic-canvas/renderers/browser-sessions-context";
import {
  epicScope,
  sessionInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { useImportedUnseenStore } from "@/stores/session-import/imported-unseen-store";
import {
  epicTabRightActionsKey,
  useMobileHeaderStore,
} from "@/stores/layout/mobile-header-store";

/**
 * Controllable open-epic handle: desktop EpicSessionProvider intentionally
 * supplies null during ownership/session acquisition (the cold path).
 */
const openEpicHandleState = vi.hoisted(() => ({
  handle: null as { readonly epicId: string } | null,
}));

const chatRecordsState = vi.hoisted(() => ({
  chats: [{ id: "chat-z" }, { id: "chat-a" }] as ReadonlyArray<{
    readonly id: string;
  }>,
}));

const readySessionsState = vi.hoisted(() => ({
  items: [] as BrowserSessionInfo[],
}));

const pipMountState = vi.hoisted(() => ({
  mounts: 0,
  unmounts: 0,
  nextId: 1,
}));

// A missing match is the phone cold restore, before the route catches up.
interface EpicMatch {
  readonly params: { readonly epicId: string; readonly tabId: string };
  readonly search: {
    readonly focusedAt: number;
    readonly focusArtifactId: string;
    readonly focusTileInstanceId: string;
  };
}
let route: EpicMatch | null = null;
const sidebarDraws = vi.fn<(tabId: string) => void>();
/** What the session body reads from the surface around it, at each draw. */
interface BodyReading extends EpicRouteSessionBodyProps {
  readonly active: boolean;
  readonly focusedAt: number | undefined;
  readonly focusArtifactId: string | undefined;
  readonly focusTileInstanceId: string | undefined;
}
const renderBody = vi.fn<(reading: BodyReading) => void>();

vi.mock("@tanstack/react-router", () => ({
  useRouterState: () => false,
  useMatch: (options: { readonly select: (match: EpicMatch) => unknown }) =>
    route === null ? undefined : options.select(route),
}));

vi.mock("@/providers/use-open-epic-handle", () => ({
  useMaybeOpenEpicHandle: () => openEpicHandleState.handle,
  useOpenEpicHandle: () => {
    if (openEpicHandleState.handle === null) {
      throw new Error(
        "useOpenEpicHandle requires a non-null open epic handle.",
      );
    }
    return openEpicHandleState.handle;
  },
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicChatRecords: () => chatRecordsState.chats,
}));

const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => viewport.mobile,
}));

vi.mock("@/providers/epic-session-provider", () => ({
  EpicSessionProvider: (props: {
    readonly children: ReactNode;
    readonly epicId: string;
    readonly tabId: string;
  }) => (
    <div
      data-epic-id={props.epicId}
      data-tab-id={props.tabId}
      data-testid="epic-session-boundary"
    >
      {props.children}
    </div>
  ),
}));

/**
 * BrowserSessionsProvider stand-in: publishes the same cold/live transition as
 * the real continuously mounted provider without pulling in the host stream.
 */
vi.mock(
  "@/components/epic-canvas/renderers/browser-sessions-provider",
  async () => {
    const { BrowserSessionsContext } =
      await import("@/components/epic-canvas/renderers/browser-sessions-context");
    return {
      BrowserSessionsProvider: (props: {
        readonly epicId: string;
        readonly children: ReactNode;
      }) => {
        const ready = openEpicHandleState.handle !== null;
        const value: BrowserSessionsState = {
          hostId: "host-test",
          lifecycle: ready ? "live" : "connecting",
          inventoryReady: ready,
          canMaterializeElectron: false,
          remoteDesktopAcceptance: null,
          remoteDesktopPlacementPending: false,
          reopenTabHere: null,
          openTabOnWindow: () => Promise.reject(new Error("not used")),
          prepareOpenTabOnWindow: () => {
            throw new Error("not used");
          },
          connectionGeneration: 0,
          items: ready ? readySessionsState.items : [],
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
        };
        return (
          <BrowserSessionsContext.Provider value={value}>
            <div
              data-epic-id={props.epicId}
              data-testid="browser-sessions-provider"
            />
            {props.children}
          </BrowserSessionsContext.Provider>
        );
      },
    };
  },
);

// The task's simulator catalog, the provider beside the browser sessions one:
// it reads `simulator.catalog` through a host query, which a mount with no
// `QueryClientProvider` cannot serve. Its context defaults to `null`, which is
// what every consumer below reads here.
vi.mock(
  "@/components/epic-canvas/renderers/simulator-catalog-provider",
  () => ({
    SimulatorCatalogProvider: (props: { readonly children: ReactNode }) => (
      <>{props.children}</>
    ),
  }),
);

vi.mock("@/components/epic-canvas/epic-route-session-body", async () => {
  const { useEpicSurfaceActive, useEpicSurfaceAddress } =
    await import("@/components/epic-tabs/epic-surface-route-context");
  return {
    EpicRouteSessionBody: (props: EpicRouteSessionBodyProps) => {
      const active = useEpicSurfaceActive();
      const address = useEpicSurfaceAddress();
      renderBody({
        ...props,
        active,
        focusedAt: address?.focusedAt,
        focusArtifactId: address?.focusArtifactId,
        focusTileInstanceId: address?.focusTileInstanceId,
      });
      return <div data-testid={`epic-canvas-body-${props.tabId}`} />;
    },
  };
});

vi.mock("@/components/epic-canvas/pip/agent-browser-pip", async () => {
  const { useEffect, useState } = await import("react");
  return {
    AgentBrowserPip: (props: {
      readonly epicId: string;
      readonly viewTabId: string;
    }) => {
      const [mountId] = useState(() => {
        const id = pipMountState.nextId;
        pipMountState.nextId += 1;
        pipMountState.mounts += 1;
        return id;
      });
      useEffect(() => {
        return () => {
          pipMountState.unmounts += 1;
        };
      }, []);
      return (
        <div
          data-epic-id={props.epicId}
          data-mount-id={String(mountId)}
          data-testid="agent-browser-pip"
          data-view-tab-id={props.viewTabId}
        />
      );
    },
  };
});

vi.mock("@/components/task-bots/bot-settings-window", () => ({
  BotSettingsWindow: (props: { readonly usageActive: boolean }) => (
    <output data-testid="usage-active">{String(props.usageActive)}</output>
  ),
}));

vi.mock("@/components/chat-role-change/task-chats-window", () => ({
  TaskChatsWindowMount: (props: {
    readonly epicId: string;
    readonly tabId: string;
  }) => (
    <div
      data-epic-id={props.epicId}
      data-tab-id={props.tabId}
      data-testid="task-chats-window-mount"
    />
  ),
}));

// The bridge reads the open task's store, which this suite's fake handle lacks.
vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree", () => ({
  ArtifactFolderActivationBridge: () => null,
}));

/** Probe consumer under EpicBrowserSessionsScope (real cold/ready context). */
vi.mock("@/components/epic-canvas/sidebar/epic-sidebar-column", async () => {
  const { useBrowserSessionsContext } =
    await import("@/components/epic-canvas/renderers/browser-sessions-context");
  return {
    EpicSidebarColumn: (props: {
      readonly epicId: string;
      readonly tabId: string;
    }) => {
      sidebarDraws(props.tabId);
      const sessions = useBrowserSessionsContext();
      return (
        <aside
          data-epic-id={props.epicId}
          data-tab-id={props.tabId}
          data-testid="epic-sidebar-column"
        >
          <span data-testid={`browser-session-count-${props.tabId}`}>
            {sessions.items.length}
          </span>
          <span data-testid={`browser-session-lifecycle-${props.tabId}`}>
            {sessions.lifecycle}
          </span>
        </aside>
      );
    },
  };
});

import { EpicSurface } from "@/components/epic-tabs/epic-surface";

const SAMPLE_SESSION: BrowserSessionInfo = sessionInfo({
  sessionId: "sess-1",
  scope: epicScope("epic-a"),
  hostId: "host-test",
  lastActivityAt: 2,
  runtime: { kind: "electron", revision: 0 },
});

function renderEpicSurface(tabId: string, epicId: string) {
  return render(
    <TabSurfaceActivityProvider activity={{ visible: true, focused: true }}>
      <EpicSurface epicId={epicId} tabId={tabId} />
    </TabSurfaceActivityProvider>,
  );
}

describe("<EpicSurface />", () => {
  beforeEach(() => {
    openEpicHandleState.handle = null;
    readySessionsState.items = [];
    chatRecordsState.chats = [{ id: "chat-z" }, { id: "chat-a" }];
    pipMountState.mounts = 0;
    pipMountState.unmounts = 0;
    pipMountState.nextId = 1;
  });

  afterEach(() => {
    cleanup();
    route = null;
    renderBody.mockClear();
    sidebarDraws.mockClear();
    openEpicHandleState.handle = null;
    readySessionsState.items = [];
    viewport.mobile = false;
    useMobileHeaderStore.setState({ rightActionEntries: new Map() });
  });

  it("keeps two split Epic panes under independent session and sidebar boundaries", () => {
    render(
      <>
        <TabSurfaceActivityProvider activity={{ visible: true, focused: true }}>
          <EpicSurface epicId="epic-a" tabId="tab-a" />
        </TabSurfaceActivityProvider>
        <TabSurfaceActivityProvider
          activity={{ visible: true, focused: false }}
        >
          <EpicSurface epicId="epic-b" tabId="tab-b" />
        </TabSurfaceActivityProvider>
      </>,
    );

    const sessions = screen.getAllByTestId("epic-session-boundary");
    const sidebars = screen.getAllByTestId("epic-sidebar-column");
    expect(sessions.map((element) => element.dataset.tabId)).toEqual([
      "tab-a",
      "tab-b",
    ]);
    expect(sidebars.map((element) => element.dataset.epicId)).toEqual([
      "epic-a",
      "epic-b",
    ]);
    expect(
      screen
        .getAllByTestId("task-chats-window-mount")
        .map((element) => [element.dataset.epicId, element.dataset.tabId]),
    ).toEqual([
      ["epic-a", "tab-a"],
      ["epic-b", "tab-b"],
    ]);
    expect(screen.getByTestId("epic-canvas-body-tab-a")).not.toBeNull();
    expect(screen.getByTestId("epic-canvas-body-tab-b")).not.toBeNull();
  });

  it("retires the imported-unseen dot of the task it opens", () => {
    useImportedUnseenStore.getState().markImported("epic-a", "claude");
    renderEpicSurface("tab-a", "epic-a");
    expect(useImportedUnseenStore.getState().unseen).toEqual({});
  });

  it("forwards repeated focus requests only to the matching task and tab", () => {
    const pane = (focused: boolean) => (
      <TabSurfaceActivityProvider activity={{ visible: true, focused }}>
        <EpicSurface epicId="epic-a" tabId="tab-a" />
      </TabSurfaceActivityProvider>
    );
    const search = {
      focusedAt: 1,
      focusArtifactId: "artifact-a",
      focusTileInstanceId: "tile-a",
    };
    const inactive = {
      active: false,
      focusedAt: undefined,
      focusArtifactId: undefined,
      focusTileInstanceId: undefined,
    };
    route = { params: { epicId: "epic-b", tabId: "tab-a" }, search };
    const { rerender } = render(pane(true));
    expect(renderBody).toHaveBeenLastCalledWith(
      expect.objectContaining(inactive),
    );

    route = { params: { epicId: "epic-a", tabId: "tab-b" }, search };
    rerender(pane(true));
    expect(renderBody).toHaveBeenLastCalledWith(
      expect.objectContaining(inactive),
    );

    const params = { epicId: "epic-a", tabId: "tab-a" };
    route = { params, search };
    rerender(pane(true));
    expect(renderBody).toHaveBeenLastCalledWith(
      expect.objectContaining({ active: true, ...search }),
    );

    route = { params, search: { ...search, focusedAt: 2 } };
    rerender(pane(true));
    expect(renderBody).toHaveBeenLastCalledWith(
      expect.objectContaining({ active: true, ...search, focusedAt: 2 }),
    );
    rerender(pane(false));
    expect(renderBody).toHaveBeenLastCalledWith(
      expect.objectContaining({ active: false, focusedAt: 2 }),
    );
  });

  it("lets Usage open on the task's own page while it has the focus, and not before", () => {
    const pane = (focused: boolean) => (
      <TabSurfaceActivityProvider activity={{ visible: true, focused }}>
        <EpicSurface epicId="epic-a" tabId="tab-a" />
      </TabSurfaceActivityProvider>
    );
    const usageActive = () => screen.getByTestId("usage-active").textContent;
    // From its Send until the page moves, the task has the focus and the page
    // is still the draft's.
    const { rerender } = render(pane(true));
    expect(usageActive()).toBe("false");

    route = {
      params: { epicId: "epic-a", tabId: "tab-a" },
      search: {
        focusedAt: 1,
        focusArtifactId: "artifact-a",
        focusTileInstanceId: "tile-a",
      },
    };
    rerender(pane(true));
    expect(usageActive()).toBe("true");

    rerender(pane(false));
    expect(usageActive()).toBe("false");
  });

  it("draws no side bar when its task is shown or left", () => {
    const surface = <EpicSurface epicId="epic-a" tabId="tab-a" />;
    const pane = (shown: boolean) => (
      <TabSurfaceActivityProvider activity={{ visible: shown, focused: shown }}>
        {surface}
      </TabSurfaceActivityProvider>
    );
    route = {
      params: { epicId: "epic-a", tabId: "tab-a" },
      search: {
        focusedAt: 1,
        focusArtifactId: "artifact-a",
        focusTileInstanceId: "tile-a",
      },
    };
    const { rerender } = render(pane(true));
    expect(isEpicSurfaceVisible("epic-a")).toBe(true);
    sidebarDraws.mockClear();

    rerender(pane(false));
    expect(isEpicSurfaceVisible("epic-a")).toBe(false);
    rerender(pane(true));
    expect(isEpicSurfaceVisible("epic-a")).toBe(true);

    expect(sidebarDraws).not.toHaveBeenCalled();
  });

  it("cold-starts browser sessions with a null open-epic handle, then mounts the ready provider when the handle resolves", () => {
    const { rerender } = renderEpicSurface("tab-a", "epic-a");

    // (1) Initial null handle: the real provider remains mounted but has no
    // owner yet, so its one context reports connecting with empty inventory.
    expect(screen.getByTestId("browser-sessions-provider")).not.toBeNull();
    expect(screen.getByTestId("browser-session-count-tab-a").textContent).toBe(
      "0",
    );
    expect(
      screen.getByTestId("browser-session-lifecycle-tab-a").textContent,
    ).toBe("connecting");

    // (2) Handle resolves: the same provider publishes its ready inventory.
    readySessionsState.items = [SAMPLE_SESSION];
    openEpicHandleState.handle = { epicId: "epic-a" };

    act(() => {
      rerender(
        <TabSurfaceActivityProvider activity={{ visible: true, focused: true }}>
          <EpicSurface epicId="epic-a" tabId="tab-a" />
        </TabSurfaceActivityProvider>,
      );
    });

    const provider = screen.getByTestId("browser-sessions-provider");
    expect(provider).not.toBeNull();
    expect(provider.dataset.epicId).toBe("epic-a");
    expect(screen.getByTestId("browser-session-count-tab-a").textContent).toBe(
      "1",
    );
    expect(
      screen.getByTestId("browser-session-lifecycle-tab-a").textContent,
    ).toBe("live");
  });

  it("keeps the same AgentBrowserPip instance across the null open-epic handle to ready handle transition", () => {
    const { rerender } = renderEpicSurface("tab-a", "epic-a");

    const pip = screen.getByTestId("agent-browser-pip");
    const mountId = pip.dataset.mountId;
    expect(mountId).toEqual("1");
    expect(pipMountState.mounts).toBe(1);
    expect(pipMountState.unmounts).toBe(0);

    readySessionsState.items = [SAMPLE_SESSION];
    openEpicHandleState.handle = { epicId: "epic-a" };

    act(() => {
      rerender(
        <TabSurfaceActivityProvider activity={{ visible: true, focused: true }}>
          <EpicSurface epicId="epic-a" tabId="tab-a" />
        </TabSurfaceActivityProvider>,
      );
    });

    const pipAfterReady = screen.getByTestId("agent-browser-pip");
    expect(pipAfterReady.dataset.mountId).toBe(mountId);
    expect(pipMountState.mounts).toBe(1);
    expect(pipMountState.unmounts).toBe(0);
  });

  // Tab focus, not the route: the switcher trigger has to reach the header on a
  // cold restore, when no epic route match exists yet.
  it("registers the mobile header entry from the focused pane", () => {
    viewport.mobile = true;
    render(
      <TabSurfaceActivityProvider activity={{ visible: true, focused: true }}>
        <EpicSurface epicId="epic-a" tabId="tab-a" />
      </TabSurfaceActivityProvider>,
    );

    render(
      <>
        {useMobileHeaderStore
          .getState()
          .rightActionEntries.get(epicTabRightActionsKey("tab-a"))}
      </>,
    );
    expect(screen.getByRole("button", { name: "Switch tab" })).not.toBeNull();
  });

  // A retained-but-unfocused pane registers too: a focus switch onto an
  // already-retained tab must resolve its trigger in that same commit, so the
  // entry has to exist BEFORE the focus flip. Keeping it off the header while
  // unfocused is resolution's job, not the writer's.
  it("registers its entry from a retained unfocused pane", () => {
    viewport.mobile = true;
    render(
      <TabSurfaceActivityProvider activity={{ visible: true, focused: false }}>
        <EpicSurface epicId="epic-b" tabId="tab-b" />
      </TabSurfaceActivityProvider>,
    );

    expect(
      useMobileHeaderStore
        .getState()
        .rightActionEntries.get(epicTabRightActionsKey("tab-b")),
    ).not.toBeUndefined();
  });

  it("registers nothing on desktop", () => {
    viewport.mobile = false;
    render(
      <TabSurfaceActivityProvider activity={{ visible: true, focused: true }}>
        <EpicSurface epicId="epic-a" tabId="tab-a" />
      </TabSurfaceActivityProvider>,
    );

    expect(useMobileHeaderStore.getState().rightActionEntries.size).toBe(0);
  });
});
