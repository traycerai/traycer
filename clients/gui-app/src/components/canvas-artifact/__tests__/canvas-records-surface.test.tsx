import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  IStreamSession,
  StatusChangeHandler,
  StreamConnectionStatus,
  StreamContinuity,
} from "@traycer/protocol/host-transport/stream-session";
import type {
  CanvasSubscribeOpenRequestV10,
  CanvasSubscribeServerFrameV10,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import type { CanvasLayoutStorePort } from "../canvas-layout-store";
import type { CanvasStreamClient } from "../records-canvas-layout-store";

const mockYjsLeaseCalls = { fragment: 0, awareness: 0 };
const mockState: {
  binding: boolean;
  bindingHostIds: string[];
  streamClient: CanvasStreamClient | null;
} = {
  binding: true,
  bindingHostIds: [],
  streamClient: null,
};

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: (hostId: string | null) => {
    mockState.bindingHostIds.push(hostId ?? "missing");
    return !mockState.binding || mockState.streamClient === null
      ? null
      : {
          wsStreamClient: mockState.streamClient,
          hostId,
          retain: () => () => undefined,
        };
  },
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicArtifactFragment: () => {
    mockYjsLeaseCalls.fragment += 1;
    return null;
  },
  useEpicArtifactBodyAwareness: () => {
    mockYjsLeaseCalls.awareness += 1;
    return null;
  },
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

vi.mock("@/hooks/use-epic-store", () => ({
  useEpicStore: (
    selector: (state: {
      artifacts: {
        readonly byId: Record<string, ArtifactProjection>;
        readonly allIds: readonly string[];
      };
    }) => unknown,
  ) => selector({ artifacts: { byId: {}, allIds: [] } }),
}));

vi.mock("@/stores/auth/auth-store", () => ({
  useAuthStore: (
    selector: (state: {
      profile: { userName: string; email: string };
    }) => unknown,
  ) => selector({ profile: { userName: "Ada", email: "ada@example.com" } }),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => null,
}));

vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));

vi.mock("../canvas-artifact-editor", () => ({
  CanvasArtifactEditor: (props: { readonly store: CanvasLayoutStorePort }) => {
    const { layout } = props.store.getSnapshot();
    return (
      <div data-testid="mock-canvas-editor">
        {[
          layout.title,
          layout.pages[0]?.name,
          Object.keys(layout.boards)[0],
          Object.values(layout.notes)[0]?.text,
        ].join("|")}
      </div>
    );
  },
}));

import { CanvasArtifactSurface } from "../canvas-artifact-surface";

const ARTIFACT: ArtifactProjection = {
  id: "art-1",
  kind: "canvas",
  title: "Canvas",
  folderName: "art-1",
  parentId: null,
  artifactRoomId: null,
  createdAt: 0,
  updatedAt: 0,
  status: null,
  createdManually: true,
};

type ServerFrameHandler = Parameters<IStreamSession["onServerFrame"]>[0];
type Session = {
  readonly method: string;
  readonly params: CanvasSubscribeOpenRequestV10;
  closed: boolean;
  frameHandler: ServerFrameHandler | null;
  statusHandler: StatusChangeHandler | null;
  emit: (frame: CanvasSubscribeServerFrameV10) => void;
  transition: (
    status: StreamConnectionStatus,
    continuity: StreamContinuity,
  ) => void;
};

function createStreamClient(): {
  readonly client: CanvasStreamClient;
  readonly sessions: Session[];
} {
  const sessions: Session[] = [];
  const client: CanvasStreamClient = {
    subscribe: (method, params): IStreamSession => {
      const session: Session = {
        method,
        params,
        closed: false,
        frameHandler: null,
        statusHandler: null,
        emit: (frame) => session.frameHandler?.(frame, null),
        transition: (status, continuity) =>
          session.statusHandler?.(status, null, null, continuity),
      };
      sessions.push(session);
      return {
        sendClientFrame: () => undefined,
        onServerFrame: (handler) => {
          session.frameHandler = handler;
        },
        onStatusChange: (handler) => {
          session.statusHandler = handler;
        },
        requestReconnect: () => undefined,
        hasSentOpenRequest: () => true,
        getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
        close: () => {
          session.closed = true;
        },
      };
    },
  };
  return { client, sessions };
}

function snapshot(title: string): CanvasSubscribeServerFrameV10 {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    artifactId: "art-1",
    snapshot: {
      v: 1,
      title,
      pages: [{ id: "p1", name: "Flow", pos: "a0" }],
      boards: {
        "boards/overview.html": {
          x: 20,
          y: 30,
          w: 400,
          h: 300,
          pos: "a0",
          page: "p1",
        },
      },
      order: ["boards/overview.html"],
      notes: {
        n1: {
          type: "sticky",
          x: 40,
          y: 50,
          w: 180,
          h: 100,
          text: "Keep the first step simple",
          page: "p1",
        },
      },
      extra: {},
    },
    canUndo: false,
    canRedo: false,
    revision: 1,
    byteLength: 128,
    tooLarge: false,
    readOnly: false,
  };
}

function surfaceTree(hostId: string) {
  return (
    <TabHostContext.Provider value={hostId}>
      <CanvasArtifactSurface
        epicId="epic-task"
        artifactId="art-1"
        artifact={ARTIFACT}
      />
    </TabHostContext.Provider>
  );
}

function mountSurface(hostId: string) {
  return render(surfaceTree(hostId));
}

afterEach(() => {
  cleanup();
  mockState.binding = true;
  mockState.bindingHostIds = [];
  mockState.streamClient = null;
  mockYjsLeaseCalls.fragment = 0;
  mockYjsLeaseCalls.awareness = 0;
});

describe("CanvasArtifactSurface task stream", () => {
  it("opens the task and artifact on the tab host and renders the first board and note snapshot", () => {
    const { client, sessions } = createStreamClient();
    mockState.streamClient = client;

    mountSurface("host-task");

    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      method: "canvas.subscribe",
      params: { epicId: "epic-task", artifactId: "art-1" },
    });
    expect(mockState.bindingHostIds).toContain("host-task");
    expect(screen.getByText("Opening canvas…")).toBeTruthy();

    act(() => sessions[0].emit(snapshot("Project flow")));

    expect(screen.getByTestId("mock-canvas-editor").textContent).toBe(
      "Project flow|Flow|boards/overview.html|Keep the first step simple",
    );
    expect(mockYjsLeaseCalls).toEqual({ fragment: 0, awareness: 0 });
  });

  it("waits when the task host has no stream binding", () => {
    const { client, sessions } = createStreamClient();
    mockState.streamClient = client;
    mockState.binding = false;

    mountSurface("host-task");

    expect(mockState.bindingHostIds).toContain("host-task");
    expect(sessions).toHaveLength(0);
    expect(screen.getByText("Opening canvas…")).toBeTruthy();
  });

  it.each([false, true])(
    "offers Retry when the stream closes before its first snapshot (connecting first: %s), then ignores late frames from the old session",
    (connectingFirst) => {
      const { client, sessions } = createStreamClient();
      mockState.streamClient = client;

      mountSurface("host-task");
      expect(sessions).toHaveLength(1);
      if (connectingFirst) {
        act(() => sessions[0].transition("connecting", null));
      }
      act(() => sessions[0].transition("closed", null));

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));

      expect(sessions).toHaveLength(2);
      expect(sessions[0].closed).toBe(true);
      expect(sessions[1].params).toEqual({
        epicId: "epic-task",
        artifactId: "art-1",
      });

      act(() => sessions[0].emit(snapshot("Late old snapshot")));
      expect(screen.queryByTestId("mock-canvas-editor")).toBeNull();
      expect(screen.getByRole("status").textContent).toContain(
        "Opening canvas",
      );

      act(() => sessions[1].emit(snapshot("Fresh canvas")));
      expect(screen.getByTestId("mock-canvas-editor").textContent).toContain(
        "Fresh canvas|Flow|boards/overview.html|Keep the first step simple",
      );
    },
  );

  it("disposes and replaces a subscription when the same stream client binding disappears and returns", () => {
    const { client, sessions } = createStreamClient();
    mockState.streamClient = client;

    const view = mountSurface("host-task");
    act(() => sessions[0].emit(snapshot("Before binding loss")));

    mockState.binding = false;
    view.rerender(surfaceTree("host-task"));

    expect(sessions[0].closed).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("Opening canvas");

    mockState.binding = true;
    view.rerender(surfaceTree("host-task"));

    expect(sessions).toHaveLength(2);
    act(() => sessions[0].emit(snapshot("Late after binding loss")));
    expect(screen.queryByText(/Late after binding loss/)).toBeNull();

    act(() => sessions[1].emit(snapshot("After binding returns")));
    expect(screen.getByTestId("mock-canvas-editor").textContent).toContain(
      "After binding returns|Flow|boards/overview.html|Keep the first step simple",
    );
    expect(mockYjsLeaseCalls).toEqual({ fragment: 0, awareness: 0 });
  });

  it("keeps the current snapshot and subscription through a held reconnect", () => {
    const { client, sessions } = createStreamClient();
    mockState.streamClient = client;

    mountSurface("host-task");
    act(() => sessions[0].emit(snapshot("Project flow")));

    act(() => {
      sessions[0].transition("reconnecting", "held");
      sessions[0].transition("open", "continued");
    });

    expect(sessions).toHaveLength(1);
    expect(sessions[0].closed).toBe(false);
    expect(screen.getByTestId("mock-canvas-editor").textContent).toContain(
      "Project flow|Flow|boards/overview.html|Keep the first step simple",
    );
  });
});
