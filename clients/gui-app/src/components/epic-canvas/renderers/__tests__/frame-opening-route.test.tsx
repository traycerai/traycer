import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement, use, type ReactNode } from "react";
import {
  TaskPresentationContext,
  type TaskPresentation,
} from "@/lib/registries/task-presentation";
import type { SimulatorSessionsState } from "@/lib/simulator-view/simulator-sessions-coordinator";
import type {
  ResolvedBrowserSessionTileRef,
  SimulatorTileRef,
} from "@/stores/epics/canvas/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BrowserCrashRetryPendingContext,
  BrowserNativeHandoffContext,
} from "@/components/browser-tile/browser-tile-placement-context";
import type { BrowserSessionsState } from "../browser-sessions-context";
import type { FrameTile } from "../frame-opening-prepare";

type Session = BrowserSessionsState["items"][number];
type SimulatorState = NonNullable<SimulatorSessionsState["state"]>;
type BrowserCatalog = Pick<
  BrowserSessionsState,
  "lifecycle" | "hostId" | "inventoryReady" | "canMaterializeElectron"
> & {
  items: Array<
    Pick<Session, "sessionId"> & {
      runtime: Pick<Session["runtime"], "kind" | "revision">;
      tabs: Array<Pick<Session["tabs"][number], "tabId" | "status">>;
    }
  >;
};
type SimulatorCatalog = Pick<SimulatorSessionsState, "lifecycle" | "hostId"> & {
  state: {
    sessions: Array<
      Pick<
        SimulatorState["sessions"][number],
        | "simulatorId"
        | "instanceKey"
        | "sessionId"
        | "ownerUserId"
        | "agentId"
        | "platform"
      >
    >;
  };
};

const routeState = vi.hoisted(() => {
  const state: {
    browser: BrowserCatalog | null;
    simulator: SimulatorCatalog | null;
    owner: string | null;
    version: boolean | null;
  } = { browser: null, simulator: null, owner: "viewer-1", version: true };
  return state;
});

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({}),
}));
vi.mock("@/hooks/host/use-request-context-user-id", () => ({
  useRequestContextUserId: () => routeState.owner,
}));
vi.mock("@/hooks/host/use-host-negotiated-method-version", () => ({
  useHostNegotiatedMethodVersion: () => routeState.version,
}));
vi.mock("@/lib/simulator-view/simulator-host-version", () => ({
  simulatorVerbsAreV11: () => routeState.version,
}));
vi.mock("@/lib/simulator-view/use-simulator-sessions", () => ({
  useSimulatorSessionsForHost: () => routeState.simulator,
}));
vi.mock("@/lib/simulator-view/simulator-connect-requests", () => ({
  useSimulatorTileConnectRequest: vi.fn(),
}));
vi.mock("../browser-sessions-context", () => ({
  useBrowserSessionsContext: () => routeState.browser,
}));
vi.mock("../browser-sessions-provider", () => ({
  BrowserSessionsHostBoundary: ({ children }: { children: ReactNode }) =>
    createElement("div", { "data-testid": "browser-boundary" }, children),
}));
vi.mock("../tile-render", () => ({
  renderTile: () => <OrdinaryRouteStub />,
}));
vi.mock("../frame-opening-surface", () => ({
  FrameOpenChat: () =>
    createElement("div", { "data-testid": "frame-open-chat" }),
}));
vi.mock("../../opening/opening-slot", () => ({
  OpeningProgress: () =>
    createElement("div", { "data-testid": "opening-progress" }),
}));

import { FrameOpeningRoute } from "../frame-opening-route";

function OrdinaryRouteStub() {
  const pending = use(BrowserCrashRetryPendingContext);
  return (
    <div data-testid="ordinary-route">
      <button type="button" onClick={() => pending?.(true)}>
        Start recovery
      </button>
      <button type="button" onClick={() => pending?.(false)}>
        Finish recovery
      </button>
    </div>
  );
}

const task = (signal: AbortSignal) =>
  ({
    ready: true,
    task: { signal, opening: { permits: () => !signal.aborted } },
  }) as TaskPresentation;

const browserNode: ResolvedBrowserSessionTileRef = {
  type: "browser-session",
  id: "pane-1",
  name: "Browser",
  hostId: "host-1",
  sessionId: "session-1",
  tabId: "tab-1",
  instanceId: "tile-1",
  viewportPreset: "responsive",
};

const simulatorNode: SimulatorTileRef = {
  type: "simulator",
  id: "pane-2",
  hostId: "host-1",
  simulatorId: "device-1",
  instanceKey: null,
  platform: "ios",
  name: "Phone",
  instanceId: "tile-2",
};

function BoundRouteStub({ node }: { node: FrameTile }) {
  const handoff = use(BrowserNativeHandoffContext);
  return (
    <div
      data-testid="bound-route"
      data-instance-key={node.type === "simulator" ? node.instanceKey : null}
    >
      <button
        type="button"
        onClick={() =>
          handoff?.({
            ok: true,
            sessionId: "session-1",
            tabId: "tab-1",
            runtimeKind: "electron",
            alreadyReachable: false,
          })
        }
      >
        Confirm native move
      </button>
    </div>
  );
}

function route(node: FrameTile, signal: AbortSignal) {
  return (
    <TaskPresentationContext value={task(signal)}>
      <FrameOpeningRoute
        render={(resolved) => <BoundRouteStub node={resolved} />}
        taskReady
        taskStatus="granted"
        taskStart={0}
        taskRetry={vi.fn()}
        node={node}
        epicId="epic-1"
        viewTabId="view-1"
        tileId={node.id}
        isActive
      />
    </TaskPresentationContext>
  );
}

function browserCatalog(
  kind: Session["runtime"]["kind"],
  status: Session["tabs"][number]["status"],
): BrowserCatalog {
  return {
    lifecycle: "live",
    hostId: "host-1",
    inventoryReady: true,
    canMaterializeElectron: kind === "electron",
    items: [
      {
        sessionId: "session-1",
        runtime: { kind, revision: 1 },
        tabs: [{ tabId: "tab-1", status }],
      },
    ],
  };
}

afterEach(() => {
  cleanup();
  routeState.browser = null;
  routeState.simulator = null;
  routeState.owner = "viewer-1";
  routeState.version = true;
});

describe("FrameOpeningRoute", () => {
  it("keeps one bound browser route through native takeover and task loss", () => {
    routeState.browser = browserCatalog("headless", "ready");
    const lifetime = new AbortController();
    const view = render(route(browserNode, lifetime.signal));
    expect(screen.getByTestId("bound-route")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-route")).toBeNull();

    routeState.browser = browserCatalog("electron", "ready");
    view.rerender(route(browserNode, lifetime.signal));
    expect(screen.getByTestId("bound-route")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-route")).toBeNull();

    lifetime.abort("withdrawn");
    view.rerender(route(browserNode, lifetime.signal));
    expect(screen.getByTestId("opening-progress")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-route")).toBeNull();
  });

  it("uses the native route after an acknowledged move and a live native catalog row", () => {
    routeState.browser = browserCatalog("headless", "ready");
    const lifetime = new AbortController();
    const view = render(route(browserNode, lifetime.signal));
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm native move" }),
    );
    expect(screen.queryByTestId("ordinary-route")).toBeNull();

    routeState.browser = browserCatalog("electron", "ready");
    view.rerender(route(browserNode, lifetime.signal));
    expect(screen.queryByTestId("bound-route")).toBeNull();
    expect(screen.getByTestId("ordinary-route")).toBeTruthy();
  });

  it("offers Open chat during browser wake and binds after a headless tab becomes ready", () => {
    routeState.browser = browserCatalog("dormant", "dormant");
    const lifetime = new AbortController();
    const view = render(route(browserNode, lifetime.signal));
    expect(screen.getByTestId("frame-open-chat")).toBeTruthy();
    expect(screen.queryByTestId("bound-route")).toBeNull();

    routeState.browser = browserCatalog("headless", "ready");
    view.rerender(route(browserNode, lifetime.signal));
    expect(screen.getByTestId("bound-route")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-route")).toBeNull();
  });

  it("waits for crash recovery to settle before binding a ready catalog row", () => {
    routeState.browser = browserCatalog("headless", "crashed");
    const lifetime = new AbortController();
    const view = render(route(browserNode, lifetime.signal));
    fireEvent.click(screen.getByRole("button", { name: "Start recovery" }));

    routeState.browser = browserCatalog("headless", "ready");
    view.rerender(route(browserNode, lifetime.signal));
    expect(screen.queryByTestId("bound-route")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Finish recovery" }));
    expect(screen.getByTestId("bound-route")).toBeTruthy();
  });

  it("uses the ordinary browser route for native preflight and ordinary simulator setup", () => {
    routeState.browser = browserCatalog("electron", "ready");
    const lifetime = new AbortController();
    const view = render(route(browserNode, lifetime.signal));
    expect(screen.getByTestId("ordinary-route")).toBeTruthy();
    expect(screen.queryByTestId("bound-route")).toBeNull();

    routeState.simulator = {
      lifecycle: "live",
      hostId: "host-1",
      state: { sessions: [] },
    };
    view.rerender(route(simulatorNode, lifetime.signal));
    expect(screen.getByTestId("ordinary-route")).toBeTruthy();
    expect(screen.queryByTestId("bound-route")).toBeNull();
  });

  it("keeps the bound simulator route if its pinned owner session is replaced", () => {
    routeState.simulator = {
      lifecycle: "live",
      hostId: "host-1",
      state: {
        sessions: [
          {
            simulatorId: "device-1",
            instanceKey: "device-instance-1",
            sessionId: "session-1",
            ownerUserId: "viewer-1",
            agentId: null,
            platform: "ios",
          },
        ],
      },
    };
    const lifetime = new AbortController();
    const view = render(route(simulatorNode, lifetime.signal));
    expect(screen.getByTestId("bound-route")).toBeTruthy();
    expect(
      screen.getByTestId("bound-route").getAttribute("data-instance-key"),
    ).toBe("device-instance-1");
    expect(screen.queryByTestId("ordinary-route")).toBeNull();

    routeState.simulator = {
      lifecycle: "live",
      hostId: "host-1",
      state: { sessions: [] },
    };
    view.rerender(route(simulatorNode, lifetime.signal));
    expect(screen.getByTestId("bound-route")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-route")).toBeNull();
  });
});
