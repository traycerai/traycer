import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IStreamSession } from "@traycer/protocol/host-transport/stream-session";
import type {
  CanvasSubscribeOpenRequestV10,
  CanvasSubscribeServerFrameV10,
} from "@traycer/protocol/host/epic/canvas-subscribe";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import type { ArtifactProjection } from "@/stores/epics/open-epic/types";
import type { CanvasStreamClient } from "../records-canvas-layout-store";

const mockState: {
  recordsHub: boolean | null;
  statusFailed: boolean;
  refetches: number;
  yjsFragmentCalls: number;
  yjsAwarenessCalls: number;
  streamClient: CanvasStreamClient | null;
} = {
  recordsHub: true,
  statusFailed: false,
  refetches: 0,
  yjsFragmentCalls: 0,
  yjsAwarenessCalls: 0,
  streamClient: null,
};

vi.mock("@/hooks/host/use-host-records-hub", () => ({
  useHostRecordsHubQuery: () => ({
    data:
      mockState.recordsHub === null
        ? undefined
        : { recordsHub: mockState.recordsHub },
    isError: mockState.statusFailed,
    refetch: () => {
      mockState.refetches += 1;
      return Promise.resolve();
    },
  }),
}));

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () =>
    mockState.streamClient === null
      ? null
      : {
          wsStreamClient: mockState.streamClient,
          hostId: "host-1",
          retain: () => () => undefined,
        },
}));

vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

vi.mock("@/lib/epic-selectors", () => ({
  useEpicArtifactFragment: () => {
    mockState.yjsFragmentCalls += 1;
    return null;
  },
  useEpicArtifactBodyAwareness: () => {
    mockState.yjsAwarenessCalls += 1;
    return null;
  },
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
  CanvasArtifactEditor: (props: {
    readonly store: {
      readonly getSnapshot: () => {
        readonly tooLarge: boolean;
        readonly writeRefusal: { readonly message: string } | null;
      };
    };
  }) => {
    const snap = props.store.getSnapshot();
    return (
      <div
        data-testid="mock-canvas-editor"
        data-too-large={String(snap.tooLarge)}
        data-refusal={snap.writeRefusal?.message ?? ""}
      />
    );
  },
}));

// This suite exercises the canvas records/legacy switch in isolation.
vi.mock("@/lib/artifacts/use-stable-outside-reference-resolver", () => ({
  useStableOutsideReferenceResolver: () => () => null,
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

afterEach(() => {
  cleanup();
  mockState.recordsHub = true;
  mockState.statusFailed = false;
  mockState.refetches = 0;
  mockState.yjsFragmentCalls = 0;
  mockState.yjsAwarenessCalls = 0;
  mockState.streamClient = null;
});

describe("CanvasArtifactSurface records switch", () => {
  it("uses canvas.subscribe and never leases Yjs when host advertises recordsHub", () => {
    let emit: ((frame: CanvasSubscribeServerFrameV10) => void) | null = null;
    const subscribes: Array<{
      method: string;
      params: CanvasSubscribeOpenRequestV10;
    }> = [];
    let closed = false;
    mockState.streamClient = {
      subscribe: (method, params): IStreamSession => {
        subscribes.push({ method, params });
        return {
          sendClientFrame: () => undefined,
          onServerFrame: (handler) => {
            emit = (frame) => handler(frame, null);
          },
          onStatusChange: () => undefined,
          requestReconnect: () => undefined,
          hasSentOpenRequest: () => true,
          getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
          close: () => {
            closed = true;
          },
        };
      },
    };

    const { unmount } = render(
      <TabHostContext value="host-1">
        <CanvasArtifactSurface
          epicId="epic-1"
          artifactId="art-1"
          artifact={ARTIFACT}
        />
      </TabHostContext>,
    );

    expect(subscribes).toEqual([
      {
        method: "canvas.subscribe",
        params: { epicId: "epic-1", artifactId: "art-1" },
      },
    ]);
    expect(mockState.yjsFragmentCalls).toBe(0);
    expect(mockState.yjsAwarenessCalls).toBe(0);
    expect(screen.getByRole("status").textContent).toContain("Opening canvas");

    act(() => {
      emit?.({
        kind: "snapshot",
        hasBinaryPayload: false,
        artifactId: "art-1",
        snapshot: {
          v: 1,
          title: "Canvas",
          pages: [{ id: "p1", name: "Page 1", pos: "a0" }],
          boards: {},
          order: [],
          notes: {},
          extra: {},
        },
        canUndo: false,
        canRedo: false,
        revision: 1,
        byteLength: 128,
        tooLarge: false,
        readOnly: false,
      });
    });

    expect(screen.getByTestId("mock-canvas-editor")).toBeTruthy();

    unmount();
    expect(closed).toBe(true);
  });

  it("stays on legacy Yjs path and never opens canvas.subscribe when recordsHub is false", () => {
    mockState.recordsHub = false;
    const subscribe = vi.fn<CanvasStreamClient["subscribe"]>();
    mockState.streamClient = { subscribe };

    render(
      <TabHostContext value="host-1">
        <CanvasArtifactSurface
          epicId="epic-1"
          artifactId="art-1"
          artifact={ARTIFACT}
        />
      </TabHostContext>,
    );

    expect(subscribe).not.toHaveBeenCalled();
    expect(mockState.yjsFragmentCalls).toBeGreaterThan(0);
    expect(mockState.yjsAwarenessCalls).toBeGreaterThan(0);
  });

  it("opens neither store before the host has answered whether it uses records", () => {
    mockState.recordsHub = null;
    const subscribe = vi.fn<CanvasStreamClient["subscribe"]>();
    mockState.streamClient = { subscribe };

    render(
      <TabHostContext value="host-1">
        <CanvasArtifactSurface
          epicId="epic-1"
          artifactId="art-1"
          artifact={ARTIFACT}
        />
      </TabHostContext>,
    );

    expect(subscribe).not.toHaveBeenCalled();
    expect(mockState.yjsFragmentCalls).toBe(0);
    expect(mockState.yjsAwarenessCalls).toBe(0);
  });

  it("offers a retry, and opens neither store, when the host's status cannot be read", () => {
    mockState.recordsHub = null;
    mockState.statusFailed = true;
    const subscribe = vi.fn<CanvasStreamClient["subscribe"]>();
    mockState.streamClient = { subscribe };

    render(
      <TabHostContext value="host-1">
        <CanvasArtifactSurface
          epicId="epic-1"
          artifactId="art-1"
          artifact={ARTIFACT}
        />
      </TabHostContext>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(mockState.refetches).toBe(1);
    expect(subscribe).not.toHaveBeenCalled();
    expect(mockState.yjsFragmentCalls).toBe(0);
  });

  it("does not serve a disposed records store when the same wsStreamClient returns after going null", async () => {
    const { useRecordsCanvasLayout } = await import("../use-canvas-layout");
    const sessions: Array<{
      readonly emit: (frame: CanvasSubscribeServerFrameV10) => void;
      closed: boolean;
    }> = [];
    const client: CanvasStreamClient = {
      subscribe: (_method, _params): IStreamSession => {
        let handler: ((frame: CanvasSubscribeServerFrameV10) => void) | null =
          null;
        const entry = {
          emit: (frame: CanvasSubscribeServerFrameV10) => {
            handler?.(frame);
          },
          closed: false,
        };
        sessions.push(entry);
        return {
          sendClientFrame: () => undefined,
          onServerFrame: (fn) => {
            handler = (frame) => fn(frame, null);
          },
          onStatusChange: () => undefined,
          requestReconnect: () => undefined,
          hasSentOpenRequest: () => true,
          getNegotiatedSchemaVersion: () => ({ major: 1, minor: 0 }),
          close: () => {
            entry.closed = true;
          },
        };
      },
    };
    const makeSnapshot = (title: string): CanvasSubscribeServerFrameV10 => ({
      kind: "snapshot",
      hasBinaryPayload: false,
      artifactId: "art-1",
      snapshot: {
        v: 1,
        title,
        pages: [{ id: "p1", name: "Page 1", pos: "a0" }],
        boards: {},
        order: [],
        notes: {},
        extra: {},
      },
      canUndo: false,
      canRedo: false,
      revision: 1,
      byteLength: 128,
      tooLarge: false,
      readOnly: false,
    });

    const observed: Array<boolean | null> = [];
    function Probe({
      streamClient,
    }: {
      readonly streamClient: CanvasStreamClient | null;
    }) {
      const store = useRecordsCanvasLayout(streamClient, "epic-1", "art-1");
      observed.push(store === null ? null : store.isActive());
      return (
        <div data-testid="probe">
          {store === null ? "null" : String(store.isActive())}
        </div>
      );
    }

    const { rerender, unmount } = render(<Probe streamClient={client} />);
    expect(sessions).toHaveLength(1);
    act(() => {
      sessions[0].emit(makeSnapshot("First"));
    });
    expect(observed.at(-1)).toBe(true);

    rerender(<Probe streamClient={null} />);
    expect(sessions[0].closed).toBe(true);
    expect(observed.at(-1)).toBeNull();

    rerender(<Probe streamClient={client} />);
    expect(sessions).toHaveLength(2);
    expect(observed).not.toContain(false);

    act(() => {
      sessions[1].emit(makeSnapshot("Second"));
    });
    expect(observed.at(-1)).toBe(true);

    unmount();
    expect(sessions[1].closed).toBe(true);
  });
});
