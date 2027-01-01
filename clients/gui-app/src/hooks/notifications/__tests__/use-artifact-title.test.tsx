import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { useArtifactTitle } from "@/hooks/notifications/use-artifact-title";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  ARTIFACT_TITLE_SHOWN_MS,
  artifactTitles,
  type RequestArtifactTitles,
} from "@/lib/notifications/artifact-titles";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import {
  laneArtifactRecord,
  NO_LANE_STATE_CHANGES,
  type LaneStateDelta,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

// The lane rig's own boundaries.
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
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
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
    useDerivedEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});

const EPIC_ID = "epic-titles";
const ARTIFACT = { epicId: EPIC_ID, artifactId: "doc" };
const SERVER_TITLE = "Design doc";

/** The server's title stays as it was, whatever the open task says. */
const request = vi.fn<RequestArtifactTitles>((artifacts) =>
  Promise.resolve({
    titles: artifacts.map((artifact) => ({
      ...artifact,
      title: SERVER_TITLE,
    })),
  }),
);

async function elapse(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

beforeEach(() => {
  vi.useFakeTimers();
  request.mockClear();
  artifactTitles.connect("viewer-1", request);
});

afterEach(async () => {
  cleanup();
  artifactTitles.connect(null, null);
  // The titles are shared by the window; their timer runs out on this clock.
  await vi.advanceTimersByTimeAsync(ARTIFACT_TITLE_SHOWN_MS);
  disposeIndexLaneRig();
  __getOpenEpicRegistryForTests().disposeAll();
  vi.useRealTimers();
});

describe("useArtifactTitle beside its open task", () => {
  it("reads again once when the artifact is renamed or deleted in the task's index", async () => {
    const rig = createIndexLaneRig({
      epicId: EPIC_ID,
      tabId: "tab-titles",
      lane: true,
    });
    rig.lane.upsert([entryOf("doc", { title: SERVER_TITLE })]);
    const view = renderHook(() => useArtifactTitle(ARTIFACT), {
      wrapper: rig.Wrapper,
    });
    await elapse(100);
    const index = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
    if (index === null) throw new Error("the task's index has not opened");
    // As a tab or a list showing the artifact would.
    const release = index.acquirePin("doc", "row");
    await elapse(1_000);
    expect(view.result.current).toBe(SERVER_TITLE);
    expect(request).toHaveBeenCalledTimes(1);

    act(() => rig.lane.upsert([entryOf("doc", { title: "Renamed" })]));
    await elapse(5_000);

    expect(request).toHaveBeenCalledTimes(2);

    act(() => rig.lane.remove([markerOf("doc")]));
    await elapse(5_000);

    expect(request).toHaveBeenCalledTimes(3);
    act(() => release());
  });

  it("reads again once when the artifact is renamed or deleted in a task that lists all of them", async () => {
    // The task is opened on the real clock: its worker answers on it.
    vi.useRealTimers();
    const { handle, lanes } = newEmptyEpicSession(EPIC_ID, "host-1");
    const record = (title: string, revision: number) =>
      laneArtifactRecord({
        id: "doc",
        kind: "spec",
        title,
        parentId: null,
        revision,
      });
    lanes.deliverStateDelta({
      ...NO_LANE_STATE_CHANGES,
      artifactUpserts: [record(SERVER_TITLE, 1)],
    });
    await handle.flush();
    vi.useFakeTimers();
    const commit = async (delta: LaneStateDelta) => {
      await act(async () => {
        lanes.deliverStateDelta(delta);
        const delivered = handle.flush();
        await vi.advanceTimersByTimeAsync(10);
        await delivered;
      });
    };
    const view = renderHook(() => useArtifactTitle(ARTIFACT));
    await elapse(1_000);
    expect(view.result.current).toBe(SERVER_TITLE);
    expect(request).toHaveBeenCalledTimes(1);

    await commit({
      ...NO_LANE_STATE_CHANGES,
      artifactUpserts: [record("Renamed", 2)],
    });
    await elapse(5_000);

    expect(request).toHaveBeenCalledTimes(2);

    await commit({
      ...NO_LANE_STATE_CHANGES,
      artifactTombstones: [
        {
          kind: "spec",
          id: "doc",
          title: "Renamed",
          deletedAt: "2026-01-01T00:00:00.000Z",
          revision: 3,
        },
      ],
    });
    await elapse(5_000);

    expect(request).toHaveBeenCalledTimes(3);
  });
});
