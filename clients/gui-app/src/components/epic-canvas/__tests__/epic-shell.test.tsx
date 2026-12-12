import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as Y from "yjs";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { PermissionRole } from "@traycer/protocol/host/epic/unary-schemas";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import {
  recordNegotiatedHostMethods,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { EpicShell } from "@/components/epic-canvas/epic-shell";
import {
  DEFAULT_ARRANGEMENT,
  type EdgeSide,
  type TabStripPlacement,
} from "@/lib/layout/layout-arrangement";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { TooltipProvider } from "@/components/ui/tooltip";
import { setMobileApp } from "@/lib/mobile-app";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { FakeBrowserViewBridge } from "@/lib/browser-view/__tests__/fake-browser-view-bridge";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionPresentationContext,
  type EpicSessionPresentation,
} from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { SelectedRestoredChatDraftContext } from "@/lib/composer/restored-chat-draft";
import { StableTileSurfaceHost } from "@/components/epic-canvas/surface-host/stable-tile-surface-host";
import { TileSurfaceSlot } from "@/components/epic-canvas/surface-host/tile-surface-slot";
import { resetTileSurfaceEnvironmentRegistryForTesting } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import { resetTileSurfaceMembershipForTesting } from "@/components/epic-canvas/surface-host/tile-surface-membership";
import { resetTileSurfaceGeometryCoordinatorForTesting } from "@/components/epic-canvas/surface-host/tile-surface-geometry-coordinator";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { pane } from "@/stores/epics/canvas/__tests__/canvas-test-fixtures";
import { createInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

// This window's claim on a tab, which the desktop grants. Absent unless a case
// turns it on, so every other case keeps the browser's unclaimed tab.
const desktopOwnership = vi.hoisted(() => ({ claims: false }));
vi.mock("@/lib/windows/desktop-epic-ownership", () => ({
  setDesktopEpicOwnershipBridge: () => undefined,
  getDesktopEpicOwnershipBridge: () =>
    desktopOwnership.claims ? { windowId: "window-a" } : null,
  claimDesktopEpicOwnership: () => Promise.resolve({ ok: true }),
  releaseDesktopEpicOwnership: () => Promise.resolve(),
  releaseDesktopEpicOwnershipForEpic: () => Promise.resolve(),
}));
// The restored editor's body: the suite asks whether the shell mounts and
// shows it, not what the composer draws.
vi.mock("@/components/chat/composer/chat-composer", () => ({
  ChatComposer: () => <input aria-label="Restored draft" />,
}));

vi.mock("@/components/epic-canvas/chat-stream-prewarm", () => ({
  ChatStreamPrewarm: (props: { readonly snapshotLoaded: boolean }) => (
    <div
      data-testid="chat-stream-prewarm"
      data-snapshot-loaded={String(props.snapshotLoaded)}
    />
  ),
}));

const hostClient = {
  createRequesterForHostId: (hostId: string) => ({
    ...hostClient,
    getActiveHostId: () => hostId,
  }),
  getActiveHostId: () => "host-test",
  getActiveHost: () => null,
  getRequestContextUserId: () => null,
  onChange: () => () => undefined,
  request: vi.fn(() => Promise.resolve({ tasks: [], hasMore: false })),
};

const authService = {
  revalidateCurrentContext: vi.fn(() => Promise.resolve({ kind: "valid" })),
};

vi.mock("@/lib/host", () => ({
  useHostClient: () => hostClient,
  // The SPINE, a separate export.
  useHostRuntimeClient: () => hostClient,
  useHostBinding: () => ({ hostClient }),
  useAuthService: () => authService,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

// `EpicSessionProvider` opens its own durable transport via this factory, and
// UNCONDITIONALLY now: the stream-factory override that used to short-circuit
// before `openTransport` ran is gone, so a stub that threw here - which was
// this file's shape, safe only because it was never reached - would now fail
// every test. The fake supplies "no socket in tests" at the opener instead.
// What this suite drives the session's stream with is the WORKER factory.
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});

vi.mock("@/hooks/epic/use-epic-title-mutation", () => ({
  useEpicUpdateTitle: () => ({
    mutate: vi.fn(),
    mutateAsync: vi.fn(),
    isPending: false,
    isError: false,
    error: null,
    reset: vi.fn(),
    data: undefined,
    variables: undefined,
  }),
}));

vi.mock("@/components/epic-canvas/panels/epic-connection-toasts", () => ({
  EpicConnectionToasts: () => null,
}));

// The pill and the sweep action read the host runtime and the router; the
// suite asks whether the shell puts them in the status row, not what they do.
vi.mock("@/components/epic-canvas/panels/epic-sweep-action", () => ({
  EpicSweepAction: () => (
    <button type="button" data-testid="epic-sweep-action" />
  ),
}));
vi.mock(
  "@/components/epic-canvas/panels/epic-connection-pill",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/panels/epic-connection-pill")
    >()),
    EpicConnectionPill: () => <div data-testid="epic-connection-pill" />,
  }),
);

// The live canvas is a stub that still publishes each seeded tile's real
// slot; `RestoredCanvasGeometry` (the pre-handle canvas) stays real.
vi.mock(
  "@/components/epic-canvas/canvas/tile-canvas",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/canvas/tile-canvas")
    >()),
    TileCanvas: (props: {
      readonly epicId: string;
      readonly tabId: string;
    }) => {
      const tiles = useEpicCanvasStore(
        (state) => state.canvasByTabId[props.tabId]?.tilesByInstanceId ?? null,
      );
      return (
        <div data-testid="tile-canvas-stub">
          {Object.values(tiles ?? {}).map((node) => {
            if (node === undefined) return null;
            return (
              <TileSurfaceSlot
                key={node.instanceId}
                node={node}
                epicId={props.epicId}
                paneId="restored-pane"
                viewTabId={props.tabId}
                tabSelected
                canvasPaneActive
              />
            );
          })}
        </div>
      );
    },
  }),
);

// A marker for the pane's `resources.subscribe` lease: the suite asks only
// whether the shell holds one, not what the stream does.
vi.mock("@/providers/resources-stream-mount", () => ({
  EpicResourcesFallbackMount: (props: { readonly epicId: string }) => (
    <div data-testid="resources-fallback" data-epic-id={props.epicId} />
  ),
}));

interface ControlledStream {
  readonly callbacks: EpicStreamCallbacks;
  closeCount: number;
}

const EPIC_ID = "epic-shell";
const TAB_ID = "epic-shell-tab";

function buildMeta(
  title: string,
  permissionRole: PermissionRole | null,
): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight:
      permissionRole === null
        ? null
        : {
            id: EPIC_ID,
            title,
            initialUserPrompt: "",
            ticketCount: 0,
            specCount: 0,
            storyCount: 0,
            reviewCount: 0,
            status: "open",
            createdAt: 0,
            updatedAt: 0,
            createdBy: "u",
            version: "1",
          },
    permissionRole,
    repos: [
      {
        task: null,
        repoIdentifier: { owner: "traycer", repo: "cached-repo" },
        createdAt: 0,
        createdBy: "u",
      },
    ],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
}

function buildSnapshot(title: string): Uint8Array {
  const donor = new Y.Doc();
  const epic = donor.getMap("epic");
  epic.set("title", title);
  epic.set("artifacts", new Y.Map<unknown>());
  epic.set("chats", new Y.Map<unknown>());
  return Y.encodeStateAsUpdate(donor);
}

/**
 * What was installed before this suite's worker, so `afterEach` can put it
 * back. NEVER `null`: the jsdom setup file installs a coreless worker for every
 * suite, and `null` means "use the production constructor" - the one form
 * (`new Worker(new URL(...))`) jsdom cannot execute.
 */
let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

/**
 * The suite's stream, one seam over.
 *
 * The factory itself is unchanged - the same callbacks, the same `closeCount`.
 * What changed is where it is installed: a stream factory built on MAIN cannot
 * cross `postMessage` to a runtime that lives in the worker, so it is supplied
 * to the worker's own composition instead, through the shared in-process helper
 * `openStoreForTest` also uses.
 */
function installControlledFactory(): {
  readonly streams: () => ReadonlyArray<ControlledStream>;
} {
  const streams: ControlledStream[] = [];
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  // A FRESH helper per spawn. One instance owns one bridge pair and one
  // composition, so a shared one would hand two sessions the same runtime -
  // and would hand a re-acquired session a pipe its predecessor's
  // `terminate()` already severed. Constructing per call is also what the
  // deleted stream override did: the provider called it once per session.
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createInProcessEpicRuntimeWorker({
      streamClientFactory: (_epicId, callbacks) => {
        const stream: ControlledStream = {
          callbacks,
          closeCount: 0,
        };
        streams.push(stream);
        return {
          applyUpdate: () => undefined,
          awareness: () => undefined,
          applyArtifactRoomUpdate: () => undefined,
          artifactRoomAwareness: () => undefined,
          retryMigration: () => undefined,
          close: () => {
            stream.closeCount += 1;
          },
        };
      },
      laneSelection: null,
    }).createWorker(),
  );
  return {
    streams: () => streams,
  };
}

function renderShell(queryClient: QueryClient, active: boolean) {
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
          <EpicShell epicId={EPIC_ID} tabId={TAB_ID} active={active} />
        </TestEpicSessionTab>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/**
 * `EpicSessionProvider` provides its OWN `EpicSessionPresentationContext`
 * value internally, wrapped around its children (between the real
 * `EpicSessionContext.Provider` and whatever is passed in) - so overriding
 * the presentation for a test means re-providing the context BETWEEN the
 * provider and `EpicShell`, not around the provider itself: the nearer
 * provider to the consumer wins. This keeps `EpicSessionContext` (and
 * therefore `useMaybeOpenEpicHandle()`) driven by the real provider/registry
 * machinery - a genuine session handle - while letting the test dictate the
 * `failed` / `ready` shape `EpicShell` reads via `use(...)`.
 */
function renderShellWithPresentation(
  queryClient: QueryClient,
  presentation: EpicSessionPresentation,
) {
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
          <EpicSessionPresentationContext.Provider value={presentation}>
            <EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />
          </EpicSessionPresentationContext.Provider>
        </TestEpicSessionTab>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function buildPresentation(state: {
  readonly kind: EpicSessionPresentation["kind"];
  readonly targetHostId: string | null;
  readonly originalHostId: string | null;
}): EpicSessionPresentation {
  return {
    ...state,
    retry: vi.fn(),
    openOnOriginalHost: vi.fn(),
  };
}

/**
 * `data-session-ready` on the shell root is computed from
 * `useMaybeOpenEpicHandle() !== null` directly in `EpicShell`, ABOVE and
 * OUTSIDE `EpicSessionGate` - so it flips to `"true"` in the exact same
 * commit that the gate resolves to its children arm, regardless of which
 * component that arm goes on to render. That independence is deliberate:
 * `tile-canvas-stub` (the readiness signal the other tests in this file use)
 * only renders from INSIDE `EpicShellSessionBody`, which is exactly
 * the component the `failed`-presentation defect swapped out - so gating on
 * the pill there would time out on the very regression this suite exists to
 * catch, never reaching the canvas-survival assertion at all.
 */
async function waitForSessionReady(): Promise<void> {
  await waitFor(() => {
    expect(screen.getByTestId("epic-shell").dataset.sessionReady).toBe("true");
  });
}

function placeArrangement(patch: {
  readonly tabStripPlacement: TabStripPlacement;
  readonly sidebarSide: EdgeSide;
}): void {
  useLayoutStore.setState({
    arrangement: { ...DEFAULT_ARRANGEMENT, ...patch },
  });
}

function canvasFrame(): HTMLElement {
  const frame = screen
    .getByTestId("tile-canvas-loading")
    .closest("[data-epic-canvas-frame]");
  if (frame === null) throw new Error("canvas frame not rendered");
  return frame as HTMLElement;
}

describe("<EpicShell />", () => {
  beforeEach(() => {
    window.localStorage.clear();
    __getOpenEpicRegistryForTests().disposeAll();
    useLayoutStore.setState({ arrangement: DEFAULT_ARRANGEMENT });
  });

  afterEach(() => {
    cleanup();
    resetNegotiatedManifests();
    __getOpenEpicRegistryForTests().disposeAll();
    // RESTORED, not nulled - see `previousWorkerFactory`.
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    useLayoutStore.setState({ arrangement: DEFAULT_ARRANGEMENT });
  });

  // No platform branch: the chips lease the epic's own stream wherever they
  // draw, so every shell's pane holds only the old-host fallback.
  it.each([false, true])(
    "holds only the old-host fallback lease (installed app: %s)",
    async (mobileApp) => {
      setMobileApp(mobileApp);
      try {
        installControlledFactory();
        const queryClient = new QueryClient();
        renderShell(queryClient, true);
        await waitForSessionReady();

        expect(
          screen.getByTestId("resources-fallback").getAttribute("data-epic-id"),
        ).toBe(EPIC_ID);
        queryClient.clear();
      } finally {
        setMobileApp(false);
      }
    },
  );

  it("renders the stable shell frame while the session is not ready", () => {
    render(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);

    const shell = screen.getByTestId("epic-shell");
    const canvas = screen.getByTestId("tile-canvas-loading");
    expect(shell.dataset.sessionReady).toBe("false");
    expect(shell.className).not.toContain("rounded-r-lg");
    expect(canvas.className).not.toContain("rounded-t-lg");
    // The content sheet owns the border; a second one here doubles it.
    expect(canvas.className).not.toMatch(/\bborder\b/);
    expect(screen.queryByTestId("epic-session-loading")).toBeNull();
    expect(screen.queryByTestId("chat-stream-prewarm")).toBeNull();
  });

  it("draws the status row above the canvas with music only while the session is not ready", () => {
    render(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);

    const row = screen.getByTestId("epic-shell-status-row");
    expect(canvasFrame().previousElementSibling).toBe(row);
    expect(row.parentElement?.firstElementChild).toBe(row);
    expect(within(row).queryByTestId("epic-connection-pill")).toBeNull();
    expect(within(row).queryByTestId("epic-usage-entry-point")).toBeNull();
    expect(within(row).queryByTestId("epic-sweep-action")).toBeNull();
  });

  it("holds the connection pill in the status row above the canvas once the session is ready, and Usage and sweep once its snapshot loads", async () => {
    recordNegotiatedHostMethods("host-test", ["host.usage.summary"]);
    const controlled = installControlledFactory();
    renderShell(new QueryClient(), true);
    await waitForSessionReady();

    const row = screen.getByTestId("epic-shell-status-row");
    expect(row.parentElement?.firstElementChild).toBe(row);
    const frame = screen
      .getByTestId("tile-canvas-stub")
      .closest("[data-epic-canvas-frame]");
    expect(frame?.previousElementSibling).toBe(row);
    expect(within(row).getByTestId("epic-connection-pill")).not.toBeNull();
    expect(within(row).queryByTestId("epic-usage-entry-point")).toBeNull();
    expect(within(row).queryByTestId("epic-sweep-action")).toBeNull();

    act(() => {
      controlled
        .streams()[0]
        .callbacks.onConnectionStatus("open", null, true, null);
      controlled
        .streams()[0]
        .callbacks.onSnapshot(
          buildMeta("Live Epic", "editor"),
          buildSnapshot("Live Epic"),
        );
    });

    expect(
      await within(row).findByTestId("epic-usage-entry-point"),
    ).not.toBeNull();
    expect(within(row).getByTestId("epic-sweep-action")).not.toBeNull();
  });

  it("leaves Usage out of the status row of a task tab that is not on screen, and keeps the pill", async () => {
    recordNegotiatedHostMethods("host-test", ["host.usage.summary"]);
    const controlled = installControlledFactory();
    renderShell(new QueryClient(), false);
    await waitForSessionReady();
    act(() => {
      controlled
        .streams()[0]
        .callbacks.onConnectionStatus("open", null, true, null);
      controlled
        .streams()[0]
        .callbacks.onSnapshot(
          buildMeta("Live Epic", "editor"),
          buildSnapshot("Live Epic"),
        );
    });

    const row = screen.getByTestId("epic-shell-status-row");
    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("true");
    });
    expect(within(row).getByTestId("epic-connection-pill")).not.toBeNull();
    expect(within(row).queryByTestId("epic-usage-entry-point")).toBeNull();
  });

  it("is canvas-only: the sidebar is hoisted out of the keep-alive pane", () => {
    render(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);

    expect(screen.queryByTestId("epic-sidebar")).toBeNull();
    expect(screen.queryByTestId("epic-sidebar-rail")).toBeNull();
    expect(screen.queryByTestId("epic-sidebar-column")).toBeNull();
  });

  it("omits the duplicated epic title from the shell header once the snapshot arrives", async () => {
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: 0,
          staleTime: 60_000,
        },
      },
    });

    renderShell(queryClient, true);

    controlled
      .streams()[0]
      .callbacks.onConnectionStatus("open", null, true, null);
    controlled
      .streams()[0]
      .callbacks.onSnapshot(
        buildMeta("Live Epic", "editor"),
        buildSnapshot("Live Epic"),
      );

    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("true");
    });
    expect(screen.queryByTestId("epic-shell-title")).toBeNull();
    expect(screen.queryByText("Live Epic")).toBeNull();

    queryClient.clear();
  });

  it("renders the session body without a snapshot while withholding title content", async () => {
    installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: 0,
          staleTime: 60_000,
        },
      },
    });

    renderShell(queryClient, true);

    // The session handle publishes on a MICROTASK - `EpicSessionProvider` must
    // not hand it to consumers inside the commit that acquired it - so the
    // body arrives one tick after render rather than synchronously. The title
    // content, gated on a snapshot that never comes, must never arrive at all;
    // asserting its absence AFTER the body settles is the stronger order.
    await waitFor(() => {
      expect(screen.getByTestId("tile-canvas-stub")).not.toBeNull();
    });
    expect(screen.queryByTestId("epic-shell-title-skeleton")).toBeNull();
    expect(screen.queryByText(EPIC_ID)).toBeNull();

    queryClient.clear();
  });

  it("keeps chat stream prewarm mounted through the snapshot for tile handoff", async () => {
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: 0,
          staleTime: 60_000,
        },
      },
    });

    renderShell(queryClient, true);
    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("false");
    });

    controlled
      .streams()[0]
      .callbacks.onConnectionStatus("open", null, true, null);
    controlled
      .streams()[0]
      .callbacks.onSnapshot(
        buildMeta("Prewarmed Epic", "editor"),
        buildSnapshot("Prewarmed Epic"),
      );

    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("true");
    });
    expect(screen.getByTestId("tile-canvas-stub")).not.toBeNull();

    queryClient.clear();
  });

  it("keeps the open-in-editor control out of the shell header", async () => {
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: 0,
          staleTime: 60_000,
        },
      },
    });

    renderShell(queryClient, true);

    controlled
      .streams()[0]
      .callbacks.onConnectionStatus("open", null, true, null);
    controlled
      .streams()[0]
      .callbacks.onSnapshot(
        buildMeta("Epic With Folder", "editor"),
        buildSnapshot("Epic With Folder"),
      );

    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("true");
    });
    expect(screen.queryByTestId("epic-open-button")).toBeNull();

    queryClient.clear();
  });

  it("no longer renders an in-place access-lost banner on revoke (eject is coordinator-owned)", async () => {
    const controlled = installControlledFactory();
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: {
          retry: false,
          gcTime: 0,
          staleTime: 60_000,
        },
      },
    });

    renderShell(queryClient, true);

    controlled
      .streams()[0]
      .callbacks.onConnectionStatus("open", null, true, null);
    controlled
      .streams()[0]
      .callbacks.onSnapshot(
        buildMeta("Hidden Epic", "editor"),
        buildSnapshot("Hidden Epic"),
      );
    await waitFor(() => {
      expect(
        screen.getByTestId("chat-stream-prewarm").dataset.snapshotLoaded,
      ).toBe("true");
    });

    controlled.streams()[0].callbacks.onPermissionChanged(null);

    // The shell does not swap in a banner/pill on revoke anymore -
    // EpicAccessCoordinator (mounted app-level, not in this isolated test)
    // force-closes the tab instead. The body keeps rendering until then.
    await waitFor(() => {
      expect(screen.getByTestId("tile-canvas-stub")).not.toBeNull();
    });
    expect(screen.queryByTestId("epic-access-lost")).toBeNull();
    expect(screen.queryByTestId("epic-access-lost-pill")).toBeNull();

    queryClient.clear();
  });

  describe("EpicSessionGate resolved arm: `failed` presentation over a live session", () => {
    // The two arms below cover the two shapes `kind: "failed"` arrives in -
    // a null `targetHostId` (the ∅-host arm) and a named one (the
    // establishing-deadline arm). Which condition in `epic-session-provider.tsx`
    // produces which is NOT this suite's concern - established there, by
    // reading `presentGap` and the `deadline` callback in the acquire effect.
    // This suite only asserts on what `EpicShell` RENDERS for each shape, and
    // both shapes must render identically: neither trigger disposes the
    // current session (see the doc comment at `EpicShell`'s `EpicSessionGate`
    // call site), so the gate stays resolved through both and the body below
    // still has a session to render.

    it("positive control: a `ready` presentation renders the canvas with no failure card - proves the harness reaches the gate's resolved arm and can render a canvas at all", async () => {
      installControlledFactory();
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            gcTime: 0,
            staleTime: 60_000,
          },
        },
      });

      renderShellWithPresentation(
        queryClient,
        buildPresentation({
          kind: "ready",
          targetHostId: "host-a",
          originalHostId: null,
        }),
      );

      // Proves the harness actually reaches the gate's resolved arm and can
      // render a canvas at all - without this, the survival assertions in
      // the two arms below could be passing against a tree that never had a
      // canvas to begin with.
      await waitForSessionReady();

      expect(screen.queryByTestId("tile-canvas-stub")).not.toBeNull();
      expect(screen.queryByTestId("epic-repoint-failure")).toBeNull();

      queryClient.clear();
    });

    it("the ∅-host failure trigger keeps the canvas mounted, read-only, under the failure card", async () => {
      installControlledFactory();
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            gcTime: 0,
            staleTime: 60_000,
          },
        },
      });

      renderShellWithPresentation(
        queryClient,
        buildPresentation({
          kind: "failed",
          targetHostId: null,
          originalHostId: "host-a",
        }),
      );

      await waitForSessionReady();

      // THE FINDING: the canvas survived the failure. Asserting only that the
      // failure card is shown (below) is precisely the trap this arm exists
      // to avoid - that assertion alone passes on the unfixed tree, which
      // rendered `EpicRepointFailure` INSTEAD OF the session body and
      // unmounted `TileCanvas` (and every tile with it) in the process.
      const canvasSurvivedTheFailure = screen.queryByTestId("tile-canvas-stub");
      expect(canvasSurvivedTheFailure).not.toBeNull();

      expect(screen.queryByTestId("epic-repoint-failure")).not.toBeNull();

      const canvasWrapper = screen
        .getByTestId("tile-canvas-stub")
        .closest("[data-epic-repoint-read-only]");
      expect(canvasWrapper?.getAttribute("data-epic-repoint-read-only")).toBe(
        "true",
      );

      queryClient.clear();
    });

    it("the establishing-deadline failure trigger (a named, merely-slow target) also keeps the canvas mounted, read-only", async () => {
      installControlledFactory();
      const queryClient = new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            gcTime: 0,
            staleTime: 60_000,
          },
        },
      });

      renderShellWithPresentation(
        queryClient,
        buildPresentation({
          kind: "failed",
          targetHostId: "host-b",
          originalHostId: "host-a",
        }),
      );

      await waitForSessionReady();

      // THE FINDING, same as the ∅-host arm above: the canvas survived the
      // failure even though this trigger names a target host (a re-point that
      // was merely slow - nothing is necessarily wrong with the session).
      const canvasSurvivedTheFailure = screen.queryByTestId("tile-canvas-stub");
      expect(canvasSurvivedTheFailure).not.toBeNull();

      expect(screen.queryByTestId("epic-repoint-failure")).not.toBeNull();

      const canvasWrapper = screen
        .getByTestId("tile-canvas-stub")
        .closest("[data-epic-repoint-read-only]");
      expect(canvasWrapper?.getAttribute("data-epic-repoint-read-only")).toBe(
        "true",
      );

      queryClient.clear();
    });
  });

  describe("a restored chat before and after its session handle", () => {
    const RESTORED = {
      tile: {
        epicId: EPIC_ID,
        chatId: "restored-chat",
        viewTabId: TAB_ID,
        tileInstanceId: "restored-tile",
      },
      hostId: "host-test",
      canRetain: () => true,
      mayConfirm: () => true,
      mayEdit: () => true,
    };
    const NODE = {
      id: RESTORED.tile.chatId,
      instanceId: RESTORED.tile.tileInstanceId,
      type: "chat" as const,
      name: "Restored chat",
      hostId: RESTORED.hostId,
    };

    beforeEach(() => {
      desktopOwnership.claims = true;
      installControlledFactory();
      useEpicCanvasStore.setState({
        tabsById: {
          [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Restored" },
        },
        canvasByTabId: {
          [TAB_ID]: {
            root: pane("restored-pane", [NODE.instanceId]),
            activePaneId: "restored-pane",
            tilesByInstanceId: { [NODE.instanceId]: NODE },
            sizesByGroupId: {},
          },
        },
        openTabOrder: [TAB_ID],
        activeTabId: TAB_ID,
      });
      const ref = { kind: "epic" as const, id: TAB_ID };
      useTabsStore.getState().ensurePresent(ref);
      useTabsStore.getState().focusRef(ref);
      // The geometry-only slot and the live slot are the only usable boxes;
      // a record mounts its body on the first usable rect.
      vi.spyOn(
        HTMLElement.prototype,
        "getBoundingClientRect",
      ).mockImplementation(function (this: HTMLElement) {
        const width = this.dataset.testid === "tile-surface-slot" ? 400 : 0;
        return new DOMRect(0, 0, width, width === 0 ? 0 : 300);
      });
    });

    afterEach(() => {
      desktopOwnership.claims = false;
      vi.restoreAllMocks();
      useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
      useTabsStore.setState(useTabsStore.getInitialState(), true);
      resetTileSurfaceMembershipForTesting();
      resetTileSurfaceEnvironmentRegistryForTesting();
      resetTileSurfaceGeometryCoordinatorForTesting();
    });

    function renderRestored(
      presentation: EpicSessionPresentation,
      queryClient: QueryClient,
      withSession: boolean,
    ) {
      const shell = <EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />;
      return (
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <EpicSessionPresentationContext.Provider
              value={{ ...presentation, desktopOwnershipClaimed: true }}
            >
              <SelectedRestoredChatDraftContext value={RESTORED}>
                <StableTileSurfaceHost
                  renderRecordBody={() => <div data-testid="live-body" />}
                />
                {withSession ? (
                  <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
                    {shell}
                  </TestEpicSessionTab>
                ) : (
                  shell
                )}
              </SelectedRestoredChatDraftContext>
            </EpicSessionPresentationContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>
      );
    }

    it.each([
      { kind: "establishing" as const, targetHostId: null, card: false },
      { kind: "failed" as const, targetHostId: null, card: true },
      { kind: "failed" as const, targetHostId: "host-b", card: true },
    ])(
      "keeps one dock and editor from the saved geometry through the live handle ($kind, target $targetHostId)",
      async ({ kind, targetHostId, card }) => {
        const queryClient = new QueryClient();
        const presentation = buildPresentation({
          kind,
          targetHostId,
          originalHostId: null,
        });
        const view = render(renderRestored(presentation, queryClient, false));

        const editor = await screen.findByLabelText("Restored draft");
        const dock = editor.closest("[data-restored-chat-composer]");
        expect(
          screen
            .getByTestId("stable-tile-surface-record-restored-tile")
            .contains(dock),
        ).toBe(true);
        expect(screen.getByTestId("tile-canvas-loading")).toBeTruthy();
        expect(screen.queryByTestId("live-body")).toBeNull();
        expect(screen.queryByTestId("epic-repoint-failure") !== null).toBe(
          card,
        );
        const parent = editor.parentElement;

        view.rerender(renderRestored(presentation, queryClient, true));

        expect(await screen.findByTestId("live-body")).toBeTruthy();
        expect(screen.getByLabelText("Restored draft")).toBe(editor);
        expect(editor.parentElement).toBe(parent);
        expect(editor.closest("[data-restored-chat-composer]")).toBe(dock);
        expect(editor.isConnected).toBe(true);

        queryClient.clear();
      },
    );
  });

  describe("the canvas frame's border (flush surface)", () => {
    it("draws a 1px canvas-border frame around the canvas, on every side while the tabs run across the top", () => {
      placeArrangement({ tabStripPlacement: "top", sidebarSide: "right" });
      render(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);

      const frame = canvasFrame();
      expect(frame.className).toContain("border");
      expect(frame.className).toContain("border-canvas-border/70");
      expect(frame.className).toContain("max-md:border-0");
      expect(frame.className).not.toContain("md:border-s-0");
      expect(frame.className).not.toContain("md:border-e-0");
    });

    it("suppresses its bottom border while the app status bar is shown below it, so the two never double up", () => {
      render(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);

      // DEFAULT_ARRANGEMENT hosts both readings on the status bar, so it is
      // shown by default - the canvas frame's own border-b would otherwise
      // stack directly on the status bar's border-t.
      expect(canvasFrame().className).toContain("md:border-b-0");
    });

    it("draws its own bottom border once the status bar has nothing hosted there to show", () => {
      useLayoutStore.setState({
        arrangement: {
          ...DEFAULT_ARRANGEMENT,
          usageHost: "header",
          resourceHost: "header",
        },
      });
      render(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);

      expect(canvasFrame().className).not.toContain("md:border-b-0");
    });

    it("keeps its own bottom border when both readings name the status bar but both are hidden, since no strip is mounted to draw one", () => {
      // Placement says the footer hosts them; the shell mounts nothing for two
      // hidden readings (U1), so the frame is the only bottom edge.
      useLayoutStore.getState().setRegionValues("usageLimits", {
        shown: "hidden",
      });
      useLayoutStore.getState().setRegionValues("resourceMonitor", {
        shown: "hidden",
      });
      render(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);

      expect(canvasFrame().className).not.toContain("md:border-b-0");
    });

    // `seam = stripEdge === sidebarSide ? null : stripEdge`: only a side strip
    // on the side AWAY from the sidebar meets the canvas, and only that edge
    // drops its border. `suppressed: null` rows keep the full frame.
    it.each([
      {
        tabStripPlacement: "left",
        sidebarSide: "right",
        suppressed: "md:border-s-0",
      },
      {
        tabStripPlacement: "right",
        sidebarSide: "left",
        suppressed: "md:border-e-0",
      },
      { tabStripPlacement: "top", sidebarSide: "left", suppressed: null },
      { tabStripPlacement: "top", sidebarSide: "right", suppressed: null },
      { tabStripPlacement: "left", sidebarSide: "left", suppressed: null },
      { tabStripPlacement: "right", sidebarSide: "right", suppressed: null },
    ] as const)(
      "suppresses only the seam-side border where the canvas meets the side strip: strip=$tabStripPlacement, sidebar=$sidebarSide",
      ({ tabStripPlacement, sidebarSide, suppressed }) => {
        placeArrangement({ tabStripPlacement, sidebarSide });
        render(<EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />);

        const frame = canvasFrame();
        for (const seamClass of ["md:border-s-0", "md:border-e-0"]) {
          if (seamClass === suppressed) {
            expect(frame.className).toContain(seamClass);
          } else {
            expect(frame.className).not.toContain(seamClass);
          }
        }
      },
    );
  });

  it("closes only this task's real tabs in this window when EpicShell's task stops being editable", async () => {
    const controlled = installControlledFactory();
    const browserView = new FakeBrowserViewBridge({});
    const closeSpy = vi.spyOn(browserView, "closeRealTabsOfTask");
    const runnerHost = createFakeRunnerHost({ browserView });
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <RunnerHostContext value={runnerHost}>
          <TooltipProvider>
            <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
              <EpicShell epicId={EPIC_ID} tabId={TAB_ID} active />
            </TestEpicSessionTab>
          </TooltipProvider>
        </RunnerHostContext>
      </QueryClientProvider>,
    );

    controlled
      .streams()[0]
      .callbacks.onConnectionStatus("open", null, true, null);
    controlled
      .streams()[0]
      .callbacks.onSnapshot(
        buildMeta("Live Epic", "editor"),
        buildSnapshot("Live Epic"),
      );
    await waitForSessionReady();
    expect(closeSpy).not.toHaveBeenCalled();

    controlled.streams()[0].callbacks.onPermissionChanged(null);
    await waitFor(() => {
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
    expect(closeSpy).toHaveBeenCalledWith(EPIC_ID);

    queryClient.clear();
  });
});
