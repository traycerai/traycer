/** A same-epic reference to an artifact opens on its pin's live answer, where the task is read through the index lane. */
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import type { ReactElement } from "react";
import {
  act,
  renderHook,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  InIndexLaneTask,
  TASK_EPIC_ID,
  disposeIndexLaneTask,
  indexLaneWith,
  resetIndexLaneTask,
} from "@/hooks/epic/__tests__/index-lane-task";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import { useTraycerReferenceOpenHandler } from "../use-traycer-reference-open";

const opened = vi.hoisted(() => ({ intents: [] as TileOpenIntent[] }));

vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({
    openTile: (intent: TileOpenIntent) => {
      opened.intents.push(intent);
      return null;
    },
  }),
}));
vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => "host-1",
}));
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async () => {
  const { fakeDurableStreamTransports } =
    await import("@/lib/host/test-support/fake-durable-stream-transport");
  return {
    useDurableStreamTransportFactory: () =>
      fakeDurableStreamTransports().opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "host-test",
  useDerivedEffectiveHostId: () => "host-test",
}));

function Reference(props: {
  nodeId: string;
  nodeIsArtifact: boolean;
}): ReactElement {
  const { onOpen } = useTraycerReferenceOpenHandler({
    epicId: TASK_EPIC_ID,
    nodeId: props.nodeId,
    requiresNode: true,
    nodeIsArtifact: props.nodeIsArtifact,
  });
  return onOpen === null ? (
    <span>plain</span>
  ) : (
    <button type="button" onClick={onOpen}>
      reference
    </button>
  );
}

beforeEach(() => {
  resetIndexLaneTask();
  opened.intents.length = 0;
});
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
});

describe("useTraycerReferenceOpenHandler through the index lane", () => {
  it("opens an artifact on a live pin with the pin's kind and title", async () => {
    indexLaneWith([entryOf("doc", { kind: "ticket", title: "Pinned ticket" })]);
    render(
      <InIndexLaneTask>
        <Reference nodeId="doc" nodeIsArtifact />
      </InIndexLaneTask>,
    );

    fireEvent.click(await screen.findByRole("button", { name: "reference" }));

    expect(opened.intents.map((intent) => intent.node)).toEqual([
      expect.objectContaining({
        id: "doc",
        type: "ticket",
        name: "Pinned ticket",
        hostId: "host-1",
      }),
    ]);
  });

  it("stays plain text for a deleted artifact and for one the lane does not know", async () => {
    const lane = indexLaneWith([]);
    lane.remove([markerOf("gone")]);
    render(
      <InIndexLaneTask>
        <Reference nodeId="gone" nodeIsArtifact />
        <Reference nodeId="never" nodeIsArtifact />
      </InIndexLaneTask>,
    );
    await waitFor(() =>
      expect(
        lane.session.sentOfKind("pin").flatMap((f) => f.pins),
      ).toHaveLength(2),
    );

    expect(screen.queryByRole("button", { name: "reference" })).toBeNull();
    expect(screen.getAllByText("plain")).toHaveLength(2);
  });

  it("makes a reference clickable when its chat arrives and withdraws it on removal", async () => {
    const lane = indexLaneWith([]);
    const { result } = renderHook(
      () => ({
        handle: useMaybeOpenEpicHandle(),
        ...useTraycerReferenceOpenHandler({
          epicId: TASK_EPIC_ID,
          nodeId: "late",
          requiresNode: true,
          nodeIsArtifact: false,
        }),
      }),
      { wrapper: InIndexLaneTask },
    );
    await waitFor(() => expect(lane.sessions).toHaveLength(1));
    expect(result.current.onOpen).toBeNull();
    const handle = result.current.handle;
    if (!handle) throw new Error("Missing open task");
    const chat = chatProjection("late", { title: "Late chat" });
    act(() =>
      handle.store.setState({
        chats: { byId: { late: chat }, allIds: ["late"] },
      }),
    );
    expect(result.current.onOpen).not.toBeNull();
    expect(result.current.sameEpicNodeRef).toMatchObject({
      id: "late",
      type: "chat",
    });
    act(() => handle.store.setState({ chats: { byId: {}, allIds: [] } }));
    expect(result.current.onOpen).toBeNull();
  });

  it("never pins a chat reference", async () => {
    const lane = indexLaneWith([entryOf("chat-1", { title: "Not a chat" })]);
    render(
      <InIndexLaneTask>
        <Reference nodeId="chat-1" nodeIsArtifact={false} />
      </InIndexLaneTask>,
    );
    await waitFor(() => expect(lane.sessions).toHaveLength(1));

    expect(lane.session.sentOfKind("pin")).toEqual([]);
    expect(screen.queryByRole("button", { name: "reference" })).toBeNull();
  });
});
