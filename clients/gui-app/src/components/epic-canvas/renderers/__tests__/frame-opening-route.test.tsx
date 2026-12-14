import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement, use, type ReactNode } from "react";
import {
  TaskAdmission,
  TaskPresentationContext,
  type TaskPresentation,
} from "@/lib/registries/task-presentation";
import type { SimulatorSessionsState } from "@/lib/simulator-view/simulator-sessions-coordinator";
import type {
  PendingBrowserSessionTileRef,
  ResolvedBrowserSessionTileRef,
  SimulatorTileRef,
} from "@/stores/epics/canvas/types";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeStreamClient } from "@traycer-clients/shared/host-transport/__testing__/fake-stream-client";
import {
  BrowserCrashRetryPendingContext,
  BrowserNativeHandoffContext,
  BrowserNativeRecoveryContext,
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
  const recovery = use(BrowserNativeRecoveryContext);
  return (
    <div data-testid="ordinary-route">
      <button type="button" onClick={() => pending?.(true)}>
        Start recovery
      </button>
      <button type="button" onClick={() => pending?.(false)}>
        Finish recovery
      </button>
      {recovery}
    </div>
  );
}

const admissions: TaskAdmission[] = [];

function createTaskPresentation(): TaskPresentation {
  const client = new FakeStreamClient(true);
  const admission = new TaskAdmission({
    epicId: "epic-1",
    hostId: "host-1",
    userId: "viewer-1",
    transport: null,
    retained: client,
    changed: () => undefined,
  });
  admissions.push(admission);
  const session = client.sessions.at(0);
  if (session === undefined) throw new Error("expected task stream");
  session.negotiatedSchemaVersion = { major: 1, minor: 0 };
  const binding = { attemptId: "attempt-1", viewId: "view-1" };
  session.emit(
    {
      kind: "reserved",
      hasBinaryPayload: false,
      binding,
      subscriberId: "sub-1",
      readId: null,
      preview: null,
    },
    null,
  );
  session.emit(
    {
      kind: "granted",
      hasBinaryPayload: false,
      binding,
      sequence: 0,
      remainingMs: 15_000,
      canDraft: false,
      home: { kind: "local", hostId: "host-1", generation: 1 },
      environmentId: null,
    },
    null,
  );
  admission.presentation = { ...admission.presentation, ready: true };
  return admission.presentation;
}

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

const pendingBrowserNode: PendingBrowserSessionTileRef = {
  type: "browser-session",
  id: "pane-pending",
  name: "Browser",
  hostId: "host-1",
  instanceId: "tile-pending",
  viewportPreset: "responsive",
  sessionId: null,
  tabId: null,
  pending: {
    requestId: "pending-1",
    hostId: "host-1",
    scope: { kind: "epic", epicId: "epic-1" },
    requestedUrl: "https://example.com/",
    clickedAt: 0,
  },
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

function route(node: FrameTile, presentation: TaskPresentation) {
  return (
    <TaskPresentationContext value={presentation}>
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
  while (admissions.length > 0) admissions.pop()?.close("test");
  routeState.browser = null;
  routeState.simulator = null;
  routeState.owner = "viewer-1";
  routeState.version = true;
});

describe("FrameOpeningRoute", () => {
  it("keeps one bound browser route through native takeover and task loss", () => {
    routeState.browser = browserCatalog("headless", "ready");
    const presentation = createTaskPresentation();
    const view = render(route(browserNode, presentation));
    expect(screen.getByTestId("bound-route")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-route")).toBeNull();

    routeState.browser = browserCatalog("electron", "ready");
    view.rerender(route(browserNode, presentation));
    expect(screen.getByTestId("bound-route")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-route")).toBeNull();

    presentation.task.close("withdrawn");
    view.rerender(route(browserNode, presentation));
    expect(screen.getByTestId("opening-progress")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-route")).toBeNull();
  });

  it("uses the native route after an acknowledged move and a live native catalog row", () => {
    routeState.browser = browserCatalog("headless", "ready");
    const presentation = createTaskPresentation();
    const view = render(route(browserNode, presentation));
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm native move" }),
    );
    expect(screen.queryByTestId("ordinary-route")).toBeNull();

    routeState.browser = browserCatalog("electron", "ready");
    view.rerender(route(browserNode, presentation));
    expect(screen.queryByTestId("bound-route")).toBeNull();
    expect(screen.getByTestId("ordinary-route")).toBeTruthy();
  });

  it("offers Open chat during browser wake and binds after a headless tab becomes ready", () => {
    routeState.browser = browserCatalog("dormant", "dormant");
    const presentation = createTaskPresentation();
    const view = render(route(browserNode, presentation));
    expect(screen.getByTestId("frame-open-chat")).toBeTruthy();
    expect(screen.queryByTestId("bound-route")).toBeNull();

    routeState.browser = browserCatalog("headless", "ready");
    view.rerender(route(browserNode, presentation));
    expect(screen.getByTestId("bound-route")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-route")).toBeNull();
  });

  it("waits for crash recovery to settle before binding a ready catalog row", () => {
    routeState.browser = browserCatalog("headless", "crashed");
    const presentation = createTaskPresentation();
    const view = render(route(browserNode, presentation));
    fireEvent.click(screen.getByRole("button", { name: "Start recovery" }));

    routeState.browser = browserCatalog("headless", "ready");
    view.rerender(route(browserNode, presentation));
    expect(screen.queryByTestId("bound-route")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Finish recovery" }));
    expect(screen.getByTestId("bound-route")).toBeTruthy();
  });

  it("uses the ordinary browser route for native preflight and ordinary simulator setup", () => {
    routeState.browser = browserCatalog("electron", "ready");
    const presentation = createTaskPresentation();
    const view = render(route(browserNode, presentation));
    expect(screen.getByTestId("ordinary-route")).toBeTruthy();
    expect(screen.queryByTestId("bound-route")).toBeNull();

    routeState.simulator = {
      lifecycle: "live",
      hostId: "host-1",
      state: { sessions: [] },
    };
    view.rerender(route(simulatorNode, presentation));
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
    const presentation = createTaskPresentation();
    const view = render(route(simulatorNode, presentation));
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
    view.rerender(route(simulatorNode, presentation));
    expect(screen.getByTestId("bound-route")).toBeTruthy();
    expect(screen.queryByTestId("ordinary-route")).toBeNull();
  });

  it("supplies FrameOpenChat through BrowserNativeRecoveryContext on the native route only", () => {
    routeState.browser = browserCatalog("electron", "ready");
    const presentation = createTaskPresentation();
    const view = render(route(browserNode, presentation));
    expect(
      screen
        .getByTestId("ordinary-route")
        .contains(screen.getByTestId("frame-open-chat")),
    ).toBe(true);

    view.rerender(route(pendingBrowserNode, presentation));
    expect(screen.getByTestId("ordinary-route")).toBeTruthy();
    expect(screen.queryByTestId("frame-open-chat")).toBeNull();
  });
});
