import "../../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  type RenderResult,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { renderTile } from "@/components/epic-canvas/renderers/tile-render";
import { useOpenLink } from "@/lib/links/open-link";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { WithTestQueryClient } from "@/__tests__/with-test-query-client";
import {
  BrowserOpenSessionsProvider,
  BrowserSessionsProvider,
} from "@/components/epic-canvas/renderers/browser-sessions-provider";
import { BrowsersPanelActions } from "@/components/epic-canvas/sidebar/epic-browser-sidebar";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useSurfaceHostSelectionStore } from "@/stores/host/surface-host-selection-store";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import type {
  BrowserSessionsSession,
  BrowserSessionsSessionArgs,
} from "@/lib/browser-view/sessions/browser-sessions-session";
import { useMaybeBrowserSessionsContext } from "@/components/epic-canvas/renderers/browser-sessions-context";
import { makeBrowserSessionTileRef } from "@/stores/epics/canvas/tile-schema/browser-tile";
import type { NestedFocusProvenance } from "@/lib/epic-nested-focus-navigation";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";

/**
 * Every link surface below reaches the external-link bridge mutation, which
 * needs a `QueryClientProvider` above it.
 */
function render(ui: ReactNode): RenderResult {
  return renderUi(ui, { wrapper: WithTestQueryClient });
}

const CANVAS_HOST_ID = "host-canvas";
const REPOINTED_CANVAS_HOST_ID = "host-canvas-repointed";
const LOCAL_HOST_ID = "host-local";
const TILE_HOST_ID = "host-tile";
const PINNED_HOST_ID = "host-pinned";
const EPIC_ID = "epic-1";
const VIEW_TAB_ID = "view-1";

/**
 * The two-host fence: which hosts the sessions machinery was acquired for, and
 * which host's stream an `openTab` actually went out on. A tile on a remote
 * host must reach ITS host, never the canvas host's stream.
 */
const sessionsHarness = vi.hoisted(() => ({
  openedKeys: [] as BrowserSessionsSessionArgs["key"][],
  sentFrames: [] as Array<{
    readonly hostId: string;
    readonly frame: Record<string, unknown>;
  }>,
  closedHosts: [] as string[],
  callbacks: [] as BrowserSessionsSessionArgs["callbacks"][],
  localHostId: "host-local" as string | null,
  canvasHostId: "host-canvas",
}));

const pickerHarness = vi.hoisted(() => ({
  hosts: [
    {
      hostId: "host-local",
      name: "Local host",
      platform: null,
      connectable: true,
      sandbox: null,
      entry: null,
      item: null,
      health: { state: "online" as const },
    },
    {
      hostId: "host-tile",
      name: "Tile host",
      platform: null,
      connectable: true,
      sandbox: null,
      entry: null,
      item: null,
      health: { state: "online" as const },
    },
    {
      hostId: "host-pinned",
      name: "Pinned host",
      platform: null,
      connectable: true,
      sandbox: null,
      entry: null,
      item: null,
      health: { state: "online" as const },
    },
  ] as HostScopeOption[],
}));

vi.mock("@/lib/browser-view/sessions/browser-sessions-session", () => ({
  openBrowserSessionsSession: (
    args: BrowserSessionsSessionArgs,
  ): BrowserSessionsSession => {
    sessionsHarness.openedKeys.push(args.key);
    sessionsHarness.callbacks.push(args.callbacks);
    return {
      send: (frame) => {
        sessionsHarness.sentFrames.push({
          hostId: args.key.hostId,
          frame: frame,
        });
        if (frame.kind === "openTab") {
          args.callbacks.onFrame({
            kind: "openTabResult",
            hasBinaryPayload: false,
            requestId: frame.requestId,
            result: {
              ok: true,
              sessionId: "opened-session",
              tabId: "opened-tab",
              handoffToken: null,
            },
          });
        }
      },
      close: () => {
        sessionsHarness.closedHosts.push(args.key.hostId);
      },
    };
  },
}));

vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => sessionsHarness.canvasHostId,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  // `getRequestContextUserId` because the provider asks the client whether
  // this renderer knows who it is signed in as yet (H10); it never names the
  // user to main, so `null` is a complete answer here.
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : { hostId, getRequestContextUserId: () => null },
}));
vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => ({
    hostId: sessionsHarness.canvasHostId,
    getRequestContextUserId: () => null,
  }),
}));
vi.mock("@/hooks/host/use-host-directory-entry", () => ({
  useHostDirectoryEntry: () => null,
}));
vi.mock("@/hooks/host/use-request-context-user-id", () => ({
  useRequestContextUserId: (client: object | null) =>
    client === null ? null : "user-test",
}));
vi.mock("@/lib/host/transport-key", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/transport-key")>()),
  remoteAwareOwnerIdentityKey: (_entry: unknown, userId: string | null) =>
    userId === null ? null : "owner-key",
}));
vi.mock("@/hooks/host/use-host-stream-client-for", () => ({
  hostStreamTransportKeyFor: (_entry: unknown, userId: string | null) =>
    userId === null ? null : "stream-key",
}));
vi.mock("@/lib/host/use-durable-stream-transport", () => ({
  useDurableStreamTransportFactory: () => () => {
    throw new Error("transport is not opened in this test");
  },
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => sessionsHarness.localHostId,
}));
vi.mock("@/hooks/browser/use-browser-catalog-inventory", () => ({
  useBrowserCatalogInventory: () => undefined,
}));
vi.mock("@/components/settings/host-scope/use-host-options", () => ({
  useHostOptions: () => ({
    hosts: pickerHarness.hosts,
    readHosts: () => pickerHarness.hosts,
    isLoading: false,
    directoryResolved: true,
    directoryFailed: false,
    listsResolved: true,
    listsFailed: false,
    retryLists: () => undefined,
    nowMs: 0,
  }),
}));
vi.mock("@/components/settings/host-scope/host-option-row", () => ({
  HostOptionRow: (props: { readonly host: HostScopeOption }) => (
    <span>{props.host.name}</span>
  ),
}));
vi.mock("@/components/epic-canvas/sidebar/browser-create-picker", () => ({
  BrowserCreatePicker: () => null,
}));
// The Browsers header shows search only when the task has browsers, which it
// reads from the sessions provider the picker case does not mount. Only the
// filter's host choice is under test here.
vi.mock("@/components/epic-canvas/sidebar/use-browser-list-model", () => ({
  useBrowserListModel: () => ({ rows: [] }),
}));
// Both exports, because a `vi.mock` factory REPLACES the module: the browser
// tile body reads `useRunnerHostOrNull` for this renderer's desktop window id,
// and a factory naming only `useRunnerHost` fails that import at module init
// rather than at the assertion.
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ browserView: null }),
  useRunnerHostOrNull: () => ({ browserView: null }),
}));

vi.mock("@/components/epic-canvas/tile-find/tile-find-scope", () => ({
  TileFindScope: (props: { readonly children: ReactNode }) => props.children,
}));
vi.mock("@/components/epic-canvas/tile-minimap/tile-minimap-scope", () => ({
  TileMinimapScope: (props: { readonly children: ReactNode }) => props.children,
}));
vi.mock("@/components/epic-canvas/renderers/ticket-tile", () => ({
  TicketTile: () => <LinkClickProbe />,
}));
vi.mock("@/hooks/notifications/use-browser-attention", () => ({
  useConsumeBrowserAttention: () => undefined,
}));
vi.mock(
  "@/components/epic-tabs/pane-visibility-context",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-tabs/pane-visibility-context")
    >()),
    usePaneFocused: () => true,
  }),
);
vi.mock(
  "@/components/epic-canvas/renderers/use-close-canvas-tile-with-nested-focus",
  () => ({
    useCloseCanvasTileWithNestedFocus: () => () => undefined,
  }),
);
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    // A link click sends `openTab` only once its pending tile is on the canvas.
    openTile: (intent: TileOpenIntent, provenance: NestedFocusProvenance) =>
      openTileWithNavigation(intent, commitWithoutNavigation, {
        ...MANUAL_TILE_OPEN,
        provenance,
      }),
  }),
}));
vi.mock("@/components/browser-tile/browser-tab-tile", () => ({
  BrowserTabTile: (props: {
    readonly onOpenLinkInNewTile:
      | ((
          url: string,
          disposition: "foreground" | "background",
          provenance: NestedFocusProvenance,
        ) => void)
      | null;
  }) => (
    <button
      type="button"
      data-testid="browser-popup-link"
      onClick={() => {
        props.onOpenLinkInNewTile?.(
          "https://example.test/popup",
          "foreground",
          "automatic",
        );
      }}
    >
      popup
    </button>
  ),
  PendingBrowserTabTile: () => null,
}));

/**
 * Stands in for any in-tile link surface (Markdown anchors, terminal OSC-8
 * links): it only reads the shared router, with no host knowledge of its own.
 */
function LinkClickProbe() {
  const openLink = useOpenLink();
  const sessions = useMaybeBrowserSessionsContext();
  return (
    <>
      <input data-testid="tile-editor" defaultValue="draft" />
      <button
        type="button"
        data-testid="tile-link"
        onClick={() => {
          void openLink("https://example.test/docs", "markdown", null);
        }}
      >
        link
      </button>
      <button
        type="button"
        data-testid="terminal-link"
        onClick={() => {
          void openLink("http://localhost:5173/ready", "terminal", null);
        }}
      >
        terminal link
      </button>
      <button
        type="button"
        data-testid="tile-direct-open"
        onClick={() => {
          void sessions?.openTab(null, "https://example.test/tile-direct");
        }}
      >
        direct tile open
      </button>
    </>
  );
}

function tileNode(hostId: string): EpicCanvasTileRef {
  return {
    id: "ticket-1",
    instanceId: "ticket-1-instance",
    type: "ticket",
    name: "Ticket",
    hostId,
  };
}

function browserTileNode(hostId: string): EpicCanvasTileRef {
  return makeBrowserSessionTileRef({
    hostId,
    sessionId: "existing-session",
    tabId: "existing-tab",
  });
}

describe("renderTile browser sessions host boundary", () => {
  beforeEach(() => {
    sessionsHarness.openedKeys = [];
    sessionsHarness.sentFrames = [];
    sessionsHarness.callbacks = [];
    sessionsHarness.closedHosts = [];
    sessionsHarness.localHostId = LOCAL_HOST_ID;
    sessionsHarness.canvasHostId = CANVAS_HOST_ID;
    useSurfaceHostSelectionStore.getState().resetForTests();
    useEpicCanvasStore.setState({ canvasByTabId: {}, tabsById: {} });
    useSettingsStore.setState({
      linkOpen: {
        default: "in-app",
        markdown: "in-app",
        terminal: "in-app",
        github: "in-app",
        image: "in-app",
      },
      browserDevOrigins: [],
    });
  });

  afterEach(cleanup);

  afterEach(() => {
    useSurfaceHostSelectionStore.getState().resetForTests();
  });

  function renderTileWithAmbientHost(tileHostId: string) {
    renderTileNodeWithAmbientHost(tileNode(tileHostId));
  }

  function renderTileNodeWithAmbientHost(node: EpicCanvasTileRef) {
    render(
      <BrowserOpenSessionsProvider epicId={EPIC_ID} tabId={VIEW_TAB_ID}>
        {renderTile({
          node,
          viewTabId: VIEW_TAB_ID,
          tileId: "pane-1",
          epicId: EPIC_ID,
          isActive: true,
        })}
      </BrowserOpenSessionsProvider>,
    );
  }

  function makeLive(): void {
    act(() => {
      for (const callbacks of sessionsHarness.callbacks) {
        callbacks.onStatus({
          lifecycle: "live",
          errorMessage: null,
          continuity: null,
          remoteDesktopPlacementPending: false,
          supportsReopenTabHere: false,
        });
      }
    });
  }

  async function selectPinnedHostWithPicker(): Promise<void> {
    const user = userEvent.setup();
    render(<BrowsersPanelActions epicId={EPIC_ID} tabId={VIEW_TAB_ID} />);
    await user.click(
      screen.getByRole("button", { name: "More browser actions" }),
    );
    await user.click(
      screen.getByRole("menuitem", { name: /^Open links on(?: .+)?$/ }),
    );
    fireEvent.click(screen.getByRole("option", { name: /Pinned host/ }));
    expect(
      Object.values(useSurfaceHostSelectionStore.getState().selections),
    ).toContain(PINNED_HOST_ID);
    cleanup();
  }

  function openFramesFor(url: string): Array<Record<string, unknown>> {
    return sessionsHarness.sentFrames
      .filter(({ frame }) => frame.kind === "openTab" && frame.url === url)
      .map(({ frame }) => frame);
  }

  it.each([
    ["a pinned host", PINNED_HOST_ID, LOCAL_HOST_ID, PINNED_HOST_ID],
    ["the serving local host", null, LOCAL_HOST_ID, LOCAL_HOST_ID],
    ["the tile host", null, null, TILE_HOST_ID],
  ] as const)(
    "routes a link to %s in picker order",
    async (_name, pinHostId, localHostId, expectedHostId) => {
      sessionsHarness.localHostId = localHostId;
      if (pinHostId !== null) {
        mountTestSelectionAuthority({
          hosts: [
            {
              hostId: LOCAL_HOST_ID,
              kind: "local",
              teamOwned: false,
              route: "direct",
            },
            {
              hostId: PINNED_HOST_ID,
              kind: "remote",
              teamOwned: false,
              route: "relay",
            },
          ],
          localHostId: LOCAL_HOST_ID,
          readyComputers: [LOCAL_HOST_ID, PINNED_HOST_ID],
        });
        await selectPinnedHostWithPicker();
      }
      renderTileWithAmbientHost(TILE_HOST_ID);
      makeLive();

      await act(async () => {
        fireEvent.click(screen.getByTestId("tile-link"));
        await Promise.resolve();
      });

      expect(openFramesFor("https://example.test/docs")).toHaveLength(1);
      const [frame] = openFramesFor("https://example.test/docs");
      expect(frame).toMatchObject({
        kind: "openTab",
        hasBinaryPayload: false,
        sessionId: null,
        url: "https://example.test/docs",
      });
      expect(typeof frame.requestId).toBe("string");
      expect(
        sessionsHarness.sentFrames.find(
          ({ frame: sentFrame }) =>
            sentFrame.kind === "openTab" &&
            sentFrame.url === "https://example.test/docs",
        )?.hostId,
      ).toBe(expectedHostId);
    },
  );

  it("falls through a dead local lease to the tile host", async () => {
    sessionsHarness.localHostId = LOCAL_HOST_ID;
    const authority = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: LOCAL_HOST_ID,
          kind: "local",
          teamOwned: false,
          route: "direct",
        },
        {
          hostId: PINNED_HOST_ID,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      localHostId: LOCAL_HOST_ID,
      readyComputers: [LOCAL_HOST_ID, PINNED_HOST_ID],
    });
    authority.goCold(LOCAL_HOST_ID);
    await waitFor(() =>
      expect(
        authority
          .snapshot()
          .leases.find((lease) => lease.hostId === LOCAL_HOST_ID)?.status,
      ).toBe("dead"),
    );
    authority.advance(0);
    renderTileWithAmbientHost(TILE_HOST_ID);
    makeLive();

    await act(async () => {
      fireEvent.click(screen.getByTestId("tile-link"));
      await Promise.resolve();
    });

    const [frame] = openFramesFor("https://example.test/docs");
    expect(frame).toMatchObject({
      kind: "openTab",
      hasBinaryPayload: false,
      sessionId: null,
      url: "https://example.test/docs",
    });
    expect(typeof frame.requestId).toBe("string");
    expect(
      sessionsHarness.sentFrames.find(
        ({ frame: sentFrame }) =>
          sentFrame.kind === "openTab" &&
          sentFrame.url === "https://example.test/docs",
      )?.hostId,
    ).toBe(TILE_HOST_ID);
  });

  it("records explicit terminal origins independently of host selection", async () => {
    sessionsHarness.localHostId = CANVAS_HOST_ID;
    renderTileWithAmbientHost(TILE_HOST_ID);
    makeLive();

    await act(async () => {
      fireEvent.click(screen.getByTestId("terminal-link"));
      await Promise.resolve();
    });

    expect(useSettingsStore.getState().browserDevOrigins).toEqual([
      "http://localhost:5173",
    ]);
    const [frame] = openFramesFor("http://localhost:5173/ready");
    expect(frame).toMatchObject({
      kind: "openTab",
      hasBinaryPayload: false,
      sessionId: null,
      url: "http://localhost:5173/ready",
    });
    expect(typeof frame.requestId).toBe("string");
    expect(
      sessionsHarness.sentFrames.find(
        ({ frame: sentFrame }) =>
          sentFrame.kind === "openTab" &&
          sentFrame.url === "http://localhost:5173/ready",
      )?.hostId,
    ).toBe(TILE_HOST_ID);
  });

  it("opens a real browser-tile popup on its origin host and session", async () => {
    sessionsHarness.localHostId = LOCAL_HOST_ID;
    renderTileNodeWithAmbientHost(browserTileNode(TILE_HOST_ID));
    makeLive();

    await act(async () => {
      fireEvent.click(screen.getByTestId("browser-popup-link"));
      await Promise.resolve();
    });

    const [frame] = openFramesFor("https://example.test/popup");
    expect(frame).toMatchObject({
      kind: "openTab",
      hasBinaryPayload: false,
      sessionId: "existing-session",
      url: "https://example.test/popup",
    });
    expect(typeof frame.requestId).toBe("string");
    expect(
      sessionsHarness.sentFrames.find(
        ({ frame: sentFrame }) =>
          sentFrame.kind === "openTab" &&
          sentFrame.url === "https://example.test/popup",
      )?.hostId,
    ).toBe(TILE_HOST_ID);
  });

  it("shares the ambient stream with a same-key tile boundary and retains focus", async () => {
    sessionsHarness.localHostId = CANVAS_HOST_ID;
    sessionsHarness.canvasHostId = CANVAS_HOST_ID;
    const rendered = renderUi(
      <WithTestQueryClient>
        <EpicViewTabContext.Provider value={VIEW_TAB_ID}>
          <BrowserSessionsProvider epicId={EPIC_ID}>
            {renderTile({
              node: tileNode(CANVAS_HOST_ID),
              viewTabId: VIEW_TAB_ID,
              tileId: "pane-1",
              epicId: EPIC_ID,
              isActive: true,
            })}
          </BrowserSessionsProvider>
        </EpicViewTabContext.Provider>
      </WithTestQueryClient>,
    );
    makeLive();

    const editor = screen.getByTestId("tile-editor");
    editor.focus();
    expect(document.activeElement).toBe(editor);
    expect(sessionsHarness.openedKeys).toHaveLength(1);
    expect(sessionsHarness.openedKeys[0]).toMatchObject({
      hostId: CANVAS_HOST_ID,
      scope: { kind: "epic", epicId: EPIC_ID },
    });

    sessionsHarness.canvasHostId = REPOINTED_CANVAS_HOST_ID;
    sessionsHarness.localHostId = REPOINTED_CANVAS_HOST_ID;
    rendered.rerender(
      <WithTestQueryClient>
        <EpicViewTabContext.Provider value={VIEW_TAB_ID}>
          <BrowserSessionsProvider epicId={EPIC_ID}>
            {renderTile({
              node: tileNode(CANVAS_HOST_ID),
              viewTabId: VIEW_TAB_ID,
              tileId: "pane-1",
              epicId: EPIC_ID,
              isActive: true,
            })}
          </BrowserSessionsProvider>
        </EpicViewTabContext.Provider>
      </WithTestQueryClient>,
    );
    makeLive();

    expect(screen.getByTestId("tile-editor")).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect(sessionsHarness.openedKeys).toHaveLength(2);
    expect(sessionsHarness.openedKeys[1]).toMatchObject({
      hostId: REPOINTED_CANVAS_HOST_ID,
      scope: { kind: "epic", epicId: EPIC_ID },
    });
    expect(sessionsHarness.closedHosts).not.toContain(CANVAS_HOST_ID);

    await act(async () => {
      fireEvent.click(screen.getByTestId("tile-direct-open"));
      await Promise.resolve();
    });
    const [frame] = openFramesFor("https://example.test/tile-direct");
    expect(frame).toMatchObject({
      kind: "openTab",
      hasBinaryPayload: false,
      sessionId: null,
      url: "https://example.test/tile-direct",
    });
    expect(typeof frame.requestId).toBe("string");
    expect(
      sessionsHarness.sentFrames.find(
        ({ frame: sentFrame }) =>
          sentFrame.kind === "openTab" &&
          sentFrame.url === "https://example.test/tile-direct",
      )?.hostId,
    ).toBe(CANVAS_HOST_ID);
  });
});
