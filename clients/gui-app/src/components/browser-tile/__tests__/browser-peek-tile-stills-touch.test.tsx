import "../../../../__tests__/test-browser-apis";
import {
  hostDirectoryEntryModule,
  hostStreamClientForModule,
  runnerOpenExternalLinkModule,
  streamAuthRevalidatorModule,
  tabHostIdModule,
} from "@/components/browser-tile/__tests__/browser-peek-tile-module-mocks";
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderPeekTile } from "@/components/browser-tile/__tests__/browser-peek-tile-render";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CURRENT_SCREENCAST_LINE,
  FakeStreamClient,
  PEEK_NODE,
  ScreencastLineStreamClient,
  liveStream as fixtureLiveStream,
} from "@/components/browser-tile/__tests__/browser-peek-tile-stream-fixture";
import { viewportState } from "@/components/browser-tile/__tests__/browser-viewport-fixture";
import { BrowserPeekTile } from "@/components/browser-tile/browser-peek-tile";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { browserTabId } from "@/lib/browser-tab-identity";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { useScreencastSession } from "@/lib/browser-view/sessions/use-screencast-session";

const hookState = vi.hoisted(() => ({
  streamClient: null as FakeStreamClient | null,
  visible: true,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => true,
  isCoarsePointer: () => true,
}));

vi.mock("@/hooks/runner/use-open-external-link-mutation", () =>
  runnerOpenExternalLinkModule(),
);

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () =>
  tabHostIdModule(),
);

vi.mock("@/hooks/host/use-host-directory-entry", () =>
  hostDirectoryEntryModule(),
);

vi.mock("@/hooks/host/use-host-stream-client-for", () =>
  hostStreamClientForModule(hookState),
);

vi.mock("@/lib/host/stream-auth-revalidator", () =>
  streamAuthRevalidatorModule(),
);

interface TouchPoint {
  readonly identifier: number;
  readonly clientX: number;
  readonly clientY: number;
}

function touchList(
  points: readonly TouchPoint[],
): readonly TouchPoint[] & { item(index: number): TouchPoint | null } {
  return Object.assign([...points], {
    item: (index: number): TouchPoint | null => points[index] ?? null,
  });
}

function dispatchSurfaceTouch(
  target: Element,
  type: "touchstart" | "touchmove",
  cancelable: boolean,
): { readonly notCancelled: boolean; readonly defaultPrevented: boolean } {
  const point: TouchPoint = { identifier: 1, clientX: 160, clientY: 220 };
  const event = new Event(type, { bubbles: true, cancelable });
  Object.defineProperty(event, "touches", { value: touchList([point]) });
  Object.defineProperty(event, "changedTouches", {
    value: touchList([point]),
  });
  const notCancelled = target.dispatchEvent(event);
  return { notCancelled, defaultPrevented: event.defaultPrevented };
}

function buildSessionsState(options: {
  readonly agentDriven: boolean;
  readonly fitOwnerId: string | null;
  readonly supportsSharedAgentInput: boolean;
}): BrowserSessionsState {
  const viewport = {
    ...viewportState(800, 600, "fit"),
    sessionId: PEEK_NODE.sessionId,
    tabId: PEEK_NODE.tabId,
    applied: { width: 800, height: 600, dpr: 1 },
    fitOwnerId: options.fitOwnerId,
    touch: true,
  };
  return {
    supportsNativeBrowserShape: true,
    supportsSharedAgentInput: options.supportsSharedAgentInput,
    viewports: { [PEEK_NODE.tabId]: viewport },
    setViewport: () => Promise.resolve(),
    reportViewport: () => undefined,
    hostId: PEEK_NODE.hostId,
    lifecycle: "live",
    inventoryReady: true,
    canMaterializeElectron: false,
    remoteDesktopAcceptance: null,
    remoteDesktopPlacementPending: false,
    reopenTabHere: null,
    openTabOnWindow: () => Promise.reject(new Error("unused")),
    prepareOpenTabOnWindow: () => {
      throw new Error("unused");
    },
    connectionGeneration: 1,
    items: [
      sessionInfo({
        sessionId: PEEK_NODE.sessionId,
        openedBy: "agent",
        hostId: PEEK_NODE.hostId,
        tabs: [
          tabInfo({
            tabId: PEEK_NODE.tabId,
            agentDriven: options.agentDriven,
          }),
        ],
      }),
    ],
    errorMessage: null,
    retry: () => undefined,
    openTab: () => Promise.reject(new Error("unused")),
    prepareOpenTab: () => {
      throw new Error("unused");
    },
    closeTab: () => Promise.resolve(),
    attachTab: () => Promise.resolve(),
    moveTab: () => Promise.resolve(),
  };
}

function LifecycleRemountSurfaceProbe() {
  const session = useScreencastSession({
    client: hookState.streamClient,
    scope: { kind: "epic", epicId: "epic-1" },
    hostId: PEEK_NODE.hostId,
    sessionId: PEEK_NODE.sessionId,
    tabId: PEEK_NODE.tabId,
    visible: true,
    captureArea: { width: 800, height: 600 },
    captureDormantSnapshot: () => undefined,
    onStreamStarted: () => undefined,
    onStreamStopped: () => undefined,
    onRequestNewTab: null,
    onRequestCloseTab: null,
  });
  const { overlayButtonRef } = session.refs;
  return (
    <div>
      <button type="button" onClick={session.retry}>
        Retry stream
      </button>
      {session.lifecycle === "complete" ? null : (
        <button
          ref={overlayButtonRef}
          type="button"
          aria-label="Browser screencast controls"
        />
      )}
    </div>
  );
}

describe("Android stills-phase touch consumption on the screencast surface", () => {
  beforeEach(() => {
    hookState.visible = true;
    hookState.streamClient = new ScreencastLineStreamClient(
      true,
      CURRENT_SCREENCAST_LINE,
    );
  });

  afterEach(() => {
    cleanup();
    hookState.streamClient = null;
    vi.restoreAllMocks();
  });

  it("cancels cancelable touchstart and touchmove on an enabled surface, skips disabled surfaces, and removes listeners on unmount", () => {
    const ownViewerId = JSON.stringify([browserTabId(), PEEK_NODE.instanceId]);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const tileTree = (agentHeld: boolean) => (
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider
          value={buildSessionsState({
            agentDriven: agentHeld,
            fitOwnerId: agentHeld ? "agent-owner" : ownViewerId,
            supportsSharedAgentInput: false,
          })}
        >
          <BrowserPeekTile
            scope={{ kind: "epic", epicId: "epic-1" }}
            visible
            onConvertToPip={() => undefined}
            onRequestNewTab={null}
            onRequestCloseTab={null}
            node={PEEK_NODE}
            completeMeans="ended"
          />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>
    );

    const view = render(tileTree(false));
    const surface = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    if (!(surface instanceof HTMLButtonElement))
      throw new Error("Expected HTMLButtonElement screencast surface");

    expect(surface.disabled).toBe(false);
    expect(dispatchSurfaceTouch(surface, "touchstart", true)).toEqual({
      notCancelled: false,
      defaultPrevented: true,
    });
    expect(dispatchSurfaceTouch(surface, "touchmove", true)).toEqual({
      notCancelled: false,
      defaultPrevented: true,
    });
    expect(dispatchSurfaceTouch(surface, "touchstart", false)).toEqual({
      notCancelled: true,
      defaultPrevented: false,
    });
    expect(dispatchSurfaceTouch(surface, "touchmove", false)).toEqual({
      notCancelled: true,
      defaultPrevented: false,
    });

    view.rerender(tileTree(true));
    expect(surface.disabled).toBe(true);
    expect(dispatchSurfaceTouch(surface, "touchstart", true)).toEqual({
      notCancelled: true,
      defaultPrevented: false,
    });
    expect(dispatchSurfaceTouch(surface, "touchmove", true)).toEqual({
      notCancelled: true,
      defaultPrevented: false,
    });

    view.rerender(tileTree(false));
    expect(surface.disabled).toBe(false);
    expect(dispatchSurfaceTouch(surface, "touchstart", true)).toEqual({
      notCancelled: false,
      defaultPrevented: true,
    });

    const removeSpy = vi.spyOn(surface, "removeEventListener");
    view.unmount();

    const removedTypes = removeSpy.mock.calls.map(([type]) => type);
    expect(removedTypes).toContain("touchstart");
    expect(removedTypes).toContain("touchmove");
    expect(dispatchSurfaceTouch(surface, "touchstart", true)).toEqual({
      notCancelled: true,
      defaultPrevented: false,
    });
    expect(dispatchSurfaceTouch(surface, "touchmove", true)).toEqual({
      notCancelled: true,
      defaultPrevented: false,
    });
  });

  it("re-attaches non-passive touchstart and touchmove listeners when the surface remounts after stream completion", () => {
    renderPeekTile(<LifecycleRemountSurfaceProbe />);
    const initialSurface = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    expect(dispatchSurfaceTouch(initialSurface, "touchstart", true)).toEqual({
      notCancelled: false,
      defaultPrevented: true,
    });

    const firstStream = fixtureLiveStream(hookState);
    act(() => {
      firstStream.emit({ kind: "complete", hasBinaryPayload: false }, null);
    });
    expect(
      screen.queryByRole("button", { name: "Browser screencast controls" }),
    ).toBeNull();

    act(() => {
      screen.getByRole("button", { name: "Retry stream" }).click();
    });
    const remountedSurface = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    expect(remountedSurface).not.toBe(initialSurface);
    expect(dispatchSurfaceTouch(remountedSurface, "touchstart", true)).toEqual({
      notCancelled: false,
      defaultPrevented: true,
    });
    expect(dispatchSurfaceTouch(remountedSurface, "touchmove", true)).toEqual({
      notCancelled: false,
      defaultPrevented: true,
    });
  });

  it("detaches and re-attaches non-passive touch listeners across PeekNativeElsewhereGate remounts while arm, controller, and lifecycle stay unchanged", () => {
    const ownViewerId = JSON.stringify([browserTabId(), PEEK_NODE.instanceId]);
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const reopenTabHere: BrowserSessionsState["reopenTabHere"] = () =>
      Promise.resolve({
        ok: true,
        sessionId: PEEK_NODE.sessionId,
        tabId: PEEK_NODE.tabId,
        runtimeKind: "headless",
        alreadyReachable: false,
      });
    const tileTree = (offerContinueHere: boolean) => (
      <QueryClientProvider client={queryClient}>
        <BrowserSessionsContext.Provider
          value={{
            ...buildSessionsState({
              agentDriven: false,
              fitOwnerId: ownViewerId,
              supportsSharedAgentInput: false,
            }),
            reopenTabHere: offerContinueHere ? reopenTabHere : null,
            items: [
              sessionInfo({
                sessionId: PEEK_NODE.sessionId,
                openedBy: "user",
                hostId: PEEK_NODE.hostId,
                tabs: [
                  tabInfo({
                    tabId: PEEK_NODE.tabId,
                    agentDriven: false,
                  }),
                ],
              }),
            ],
          }}
        >
          <BrowserPeekTile
            scope={{ kind: "epic", epicId: "epic-1" }}
            visible
            onConvertToPip={() => undefined}
            onRequestNewTab={null}
            onRequestCloseTab={null}
            node={PEEK_NODE}
            completeMeans="native-elsewhere"
          />
        </BrowserSessionsContext.Provider>
      </QueryClientProvider>
    );

    const view = render(tileTree(false));
    const stream = fixtureLiveStream(hookState);
    act(() => {
      stream.emit({ kind: "complete", hasBinaryPayload: false }, null);
    });

    const beforeGateSurface = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    expect(dispatchSurfaceTouch(beforeGateSurface, "touchstart", true)).toEqual(
      {
        notCancelled: false,
        defaultPrevented: true,
      },
    );
    const removeSpy = vi.spyOn(beforeGateSurface, "removeEventListener");

    view.rerender(tileTree(true));
    expect(
      screen.queryByRole("button", { name: "Browser screencast controls" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Continue here" })).toBeTruthy();
    const removedTypes = removeSpy.mock.calls.map(([type]) => type);
    expect(removedTypes).toContain("touchstart");
    expect(removedTypes).toContain("touchmove");
    expect(dispatchSurfaceTouch(beforeGateSurface, "touchstart", true)).toEqual(
      {
        notCancelled: true,
        defaultPrevented: false,
      },
    );
    expect(dispatchSurfaceTouch(beforeGateSurface, "touchmove", true)).toEqual({
      notCancelled: true,
      defaultPrevented: false,
    });

    view.rerender(tileTree(false));
    const afterGateSurface = screen.getByRole("button", {
      name: "Browser screencast controls",
    });
    expect(afterGateSurface).not.toBe(beforeGateSurface);
    expect(dispatchSurfaceTouch(afterGateSurface, "touchstart", true)).toEqual({
      notCancelled: false,
      defaultPrevented: true,
    });
    expect(dispatchSurfaceTouch(afterGateSurface, "touchmove", true)).toEqual({
      notCancelled: false,
      defaultPrevented: true,
    });
  });
});
