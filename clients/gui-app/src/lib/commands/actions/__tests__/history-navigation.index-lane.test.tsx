/** Whether a closed tile may be restored, where the task is read through the index lane. */
import { act, cleanup, render, waitFor } from "@testing-library/react";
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
import { cloudChatListQueryKey } from "@/lib/chats/cloud-chat-list-cache";
import { queryClient } from "@/lib/query-client";
import { useAuthStore } from "@/stores/auth/auth-store";
import { preservedTileRecordIsLive } from "@/lib/commands/actions/history-navigation";
import { WHOLE_LIST_MODE } from "@/stores/epics/open-epic/test-support/whole-list-mode";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  getEpicSessionHandleHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";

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

const NO_PENDING_CREATES: ReadonlySet<string> = new Set();

function restoreOf(tile: EpicCanvasTileRef, pendingCreate: boolean): boolean {
  return preservedTileRecordIsLive(
    { node: tile, pendingCreate },
    TASK_EPIC_ID,
    NO_PENDING_CREATES,
  );
}

function specTile(id: string): EpicCanvasTileRef {
  return {
    id,
    instanceId: `inst-${id}`,
    type: "spec",
    name: id,
    hostId: "host-test",
  };
}

/** Mounts the task and returns its index session, or `null` where it has none. */
async function openedTask(
  withLane: boolean,
): Promise<ArtifactIndexSession | null> {
  render(<InIndexLaneTask>{null}</InIndexLaneTask>);
  await waitFor(() =>
    expect(getOpenEpicRegistry().peek(TASK_EPIC_ID)).not.toBeNull(),
  );
  if (!withLane) return null;
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).not.toBeNull(),
  );
  return getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID);
}

async function held(
  session: ArtifactIndexSession | null,
  id: string,
): Promise<void> {
  if (session === null) throw new Error("no index session");
  session.acquirePin(id, "row");
  await waitFor(() =>
    expect(session.store.getState().pins[id]?.answer ?? null).not.toBeNull(),
  );
}

beforeEach(resetIndexLaneTask);
afterEach(() => {
  cleanup();
  disposeIndexLaneTask();
  queryClient.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("preservedTileRecordIsLive through the index lane", () => {
  it("refuses the restore of an artifact whose held pin was answered deleted", async () => {
    const lane = indexLaneWith([]);
    lane.remove([markerOf("gone")]);
    const session = await openedTask(true);
    await held(session, "gone");

    expect(restoreOf(specTile("gone"), false)).toBe(false);
  });

  it("restores an artifact whose pin is live, unknown, or has no holder", async () => {
    const lane = indexLaneWith([entryOf("doc", {})]);
    lane.remove([markerOf("gone")]);
    const session = await openedTask(true);
    await held(session, "doc");
    await held(session, "never");

    expect(restoreOf(specTile("doc"), false)).toBe(true);
    expect(restoreOf(specTile("never"), false)).toBe(true);
    // Nothing holds this deleted artifact's pin, so nothing has answered for it.
    expect(restoreOf(specTile("gone"), false)).toBe(true);
  });

  it("restores a pending create whatever its pin says", async () => {
    const lane = indexLaneWith([]);
    lane.remove([markerOf("gone")]);
    const session = await openedTask(true);
    await held(session, "gone");

    expect(restoreOf(specTile("gone"), true)).toBe(true);
  });

  it("judges a chat by the projection, never by a pin", async () => {
    // The projection says the chat is gone, and the lane knows the id as a live artifact.
    indexLaneWith([entryOf("chat-1", {})]);
    const session = await openedTask(true);
    await held(session, "chat-1");
    const handle = getOpenEpicRegistry().peek(TASK_EPIC_ID);
    if (handle === null) throw new Error("the task is not open");
    const hostId = getEpicSessionHandleHostId(handle) ?? "host-test";
    useAuthStore.setState({
      contextMetadata: { userId: "viewer-a", username: "viewer-a" },
    });
    queryClient.setQueryData(
      cloudChatListQueryKey({
        hostId,
        viewerUserId: "viewer-a",
        taskId: TASK_EPIC_ID,
      }),
      { chats: [] },
    );
    act(() =>
      handle.store.setState({
        snapshotLoaded: true,
        chatRecordListAuthoritative: true,
      }),
    );
    const chat: EpicCanvasTileRef = {
      id: "chat-1",
      instanceId: "inst-chat-1",
      type: "chat",
      name: "Chat",
      hostId,
    };

    expect(restoreOf(chat, false)).toBe(false);
  });

  it("reads the projection where the task has no index session", async () => {
    await openedTask(false);
    const handle = getOpenEpicRegistry().peek(TASK_EPIC_ID);
    if (handle === null) throw new Error("the task is not open");
    act(() =>
      handle.store.setState({
        snapshotLoaded: true,
        artifactRecordMode: WHOLE_LIST_MODE,
      }),
    );

    expect(restoreOf(specTile("absent"), false)).toBe(false);
  });
});
