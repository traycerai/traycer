/**
 * Opening a node the task has not projected yet, where the task is read
 * through the index lane: the node's pin decides.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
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
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  openProjectedSidebarNodeInTabWhenAvailable,
  type ProjectedSidebarNodeOpenArgs,
} from "../open-projected-sidebar-node";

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

interface Outcome {
  readonly opened: EpicNodeRef[];
  readonly unavailable: number[];
  start(nodeId: string): () => void;
}

function outcome(): Outcome {
  const opened: EpicNodeRef[] = [];
  const unavailable: number[] = [];
  return {
    opened,
    unavailable,
    start: (nodeId) => {
      const epicHandle = getOpenEpicRegistry().peek(TASK_EPIC_ID);
      if (epicHandle === null) throw new Error("the task is not open");
      const args: ProjectedSidebarNodeOpenArgs = {
        epicHandle,
        nodeId,
        fallbackHostId: "host-fallback",
        openNode: (node) => opened.push(node),
        onBeforeOpen: null,
        onOpened: () => undefined,
        onUnavailable: () => unavailable.push(unavailable.length),
        onCleanup: null,
      };
      return openProjectedSidebarNodeInTabWhenAvailable(args);
    },
  };
}

function unpinned(lane: FakeEpicIndexLane): string[] {
  return lane.session.sentOfKind("unpin").flatMap((frame) => frame.artifactIds);
}

async function taskOnTheLane(lane: FakeEpicIndexLane): Promise<void> {
  render(<InIndexLaneTask>{null}</InIndexLaneTask>);
  await waitFor(() =>
    expect(
      getEpicSessionController().readArtifactIndexSession(TASK_EPIC_ID),
    ).not.toBeNull(),
  );
  await waitFor(() => expect(lane.sessions).toHaveLength(1));
}

beforeEach(resetIndexLaneTask);
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  disposeIndexLaneTask();
});

describe("openProjectedSidebarNodeInTabWhenAvailable through the index lane", () => {
  it("keeps waiting on unknownId, opens on the live answer, and releases the pin", async () => {
    const lane = indexLaneWith([]);
    await taskOnTheLane(lane);
    vi.useFakeTimers();
    const result = outcome();

    result.start("late");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(result.opened).toEqual([]);

    await act(async () => {
      lane.upsert([entryOf("late", { kind: "spec", title: "Late spec" })]);
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(result.opened).toEqual([
      expect.objectContaining({ id: "late", type: "spec" }),
    ]);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(unpinned(lane)).toEqual(["late"]);
    expect(result.unavailable).toEqual([]);
  });

  it("gives up at once on a deleted answer, never opens it, and releases the pin", async () => {
    const lane = indexLaneWith([]);
    lane.remove([markerOf("gone")]);
    await taskOnTheLane(lane);
    vi.useFakeTimers();
    const result = outcome();

    result.start("gone");
    await act(() => vi.advanceTimersByTimeAsync(0));

    expect(result.opened).toEqual([]);
    expect(result.unavailable).toHaveLength(1);
    expect(unpinned(lane)).toEqual(["gone"]);
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(result.unavailable).toHaveLength(1);
  });

  it("keeps waiting on unknownId until the 30 second give-up, then releases the pin", async () => {
    const lane = indexLaneWith([]);
    await taskOnTheLane(lane);
    vi.useFakeTimers();
    const result = outcome();

    result.start("never");
    await act(() => vi.advanceTimersByTimeAsync(29_999));
    expect(result.opened).toEqual([]);
    expect(result.unavailable).toEqual([]);

    await act(() => vi.advanceTimersByTimeAsync(1));

    expect(result.opened).toEqual([]);
    expect(result.unavailable).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(unpinned(lane)).toEqual(["never"]);
  });
});
