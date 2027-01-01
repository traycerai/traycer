import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  entryOf,
  markerOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import {
  answerTitles,
  requestTitles,
  signInViewer,
} from "@/hooks/notifications/__tests__/pool-viewer-client-test-support";
import { useArtifactTitle } from "@/hooks/notifications/use-artifact-title";
import {
  createIndexLaneRig,
  disposeIndexLaneRig,
} from "@/lib/host/test-support/index-lane-session-rig";
import { createAppQueryClient } from "@/lib/query-client";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { readPressedArtifact } from "@/stores/epics/artifact-index/artifact-index-record-rows";
import { newEmptyEpicSession } from "@/stores/epics/open-epic/test-support/empty-epic-session";
import {
  laneArtifactRecord,
  NO_LANE_STATE_CHANGES,
  type LaneStateDelta,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

vi.mock(
  "@/hooks/host/use-pool-viewer-client",
  () =>
    import("@/hooks/notifications/__tests__/pool-viewer-client-test-support"),
);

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

async function elapse(ms: number): Promise<void> {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

/** Holds the next answers back; `answer` then gives the server's old title. */
function holdAnswers(): () => void {
  const held = Promise.withResolvers<string>();
  answerTitles(held.promise);
  return () => held.resolve(SERVER_TITLE);
}

/** The task is closed in this window: it says nothing about the artifact. */
function closeTask(): void {
  act(() => __getOpenEpicRegistryForTests().disposeAll());
}

/**
 * With a title shown and its refresh on the way, `remove` deletes the
 * artifact; the task is then closed and the refresh answers late.
 */
async function deleteDuringRefreshThenClose(
  task: {
    readonly title: () => string | null;
    readonly titles: ReadonlyArray<string | null>;
  },
  remove: () => Promise<void>,
): Promise<void> {
  const refresh = holdAnswers();
  await elapse(50_000);
  expect(requestTitles).toHaveBeenCalledTimes(2);
  expect(task.title()).toBe(SERVER_TITLE);
  const next = Promise.withResolvers<string>();
  answerTitles(next.promise);

  const beforeDeletion = task.titles.length;
  await remove();
  closeTask();
  refresh();
  await elapse(1_000);

  expect(task.titles.slice(beforeDeletion)).not.toContain(SERVER_TITLE);
  expect(requestTitles).toHaveBeenCalledTimes(3);
  next.resolve("Restored doc");
  await elapse(1_000);
  expect(task.title()).toBe("Restored doc");
  expect(task.titles.slice(beforeDeletion)).not.toContain(SERVER_TITLE);
}

/** The hook, and every title it has given. */
function renderTitle(
  wrapper: (props: { readonly children: ReactNode }) => ReactNode,
) {
  const titles: Array<string | null> = [];
  const view = renderHook(
    () => {
      const title = useArtifactTitle(ARTIFACT);
      titles.push(title);
      return title;
    },
    { wrapper },
  );
  return { title: () => view.result.current, titles };
}

/** A task served by the index lane, with the hook mounted beside it. */
async function openIndexedTask() {
  const rig = createIndexLaneRig({
    epicId: EPIC_ID,
    tabId: "tab-titles",
    lane: true,
  });
  rig.lane.upsert([entryOf("doc", { title: SERVER_TITLE })]);
  const view = renderTitle(rig.Wrapper);
  await elapse(100);
  const index = getEpicSessionController().readArtifactIndexSession(EPIC_ID);
  if (index === null) throw new Error("the task's index has not opened");
  return {
    ...view,
    rig,
    /** As a tab or a list showing the artifact would. */
    holdArtifact: async () => {
      act(() => {
        index.acquirePin("doc", "row");
      });
      await elapse(1_000);
      expect(readPressedArtifact(index, "doc")?.title).toBe(SERVER_TITLE);
    },
  };
}

function record(title: string, revision: number) {
  return laneArtifactRecord({
    id: "doc",
    kind: "spec",
    title,
    parentId: null,
    revision,
  });
}

/** The listed task saying that the artifact is deleted. */
function tombstone(): LaneStateDelta {
  return {
    ...NO_LANE_STATE_CHANGES,
    artifactTombstones: [
      {
        kind: "spec",
        id: "doc",
        title: SERVER_TITLE,
        deletedAt: "2026-01-01T00:00:00.000Z",
        revision: 2,
      },
    ],
  };
}

/** A task that lists all its artifacts, with the hook mounted beside it. */
async function openListedTask() {
  // The task is opened on the real clock: its worker answers on it.
  vi.useRealTimers();
  const { handle, lanes } = newEmptyEpicSession(EPIC_ID, "host-1");
  lanes.deliverStateDelta({
    ...NO_LANE_STATE_CHANGES,
    artifactUpserts: [record(SERVER_TITLE, 1)],
  });
  await handle.flush();
  vi.useFakeTimers();
  const queryClient = createAppQueryClient();
  const view = renderTitle((props) => (
    <QueryClientProvider client={queryClient}>
      {props.children}
    </QueryClientProvider>
  ));
  await elapse(1_000);
  expect(view.title()).toBe(SERVER_TITLE);
  expect(requestTitles).toHaveBeenCalledTimes(1);
  return {
    ...view,
    commit: async (delta: LaneStateDelta) => {
      await act(async () => {
        lanes.deliverStateDelta(delta);
        const delivered = handle.flush();
        await vi.advanceTimersByTimeAsync(10);
        await delivered;
      });
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  requestTitles.mockReset();
  answerTitles(SERVER_TITLE);
  signInViewer();
});

afterEach(async () => {
  cleanup();
  // The queries' timers run out on this clock.
  await vi.advanceTimersByTimeAsync(60_000);
  disposeIndexLaneRig();
  __getOpenEpicRegistryForTests().disposeAll();
  useAuthStore.getState().setSignedOut();
  vi.useRealTimers();
});

describe("useArtifactTitle beside a task read through its index", () => {
  it("reads a renamed artifact again once, keeping the title meanwhile", async () => {
    const task = await openIndexedTask();
    await task.holdArtifact();
    expect(task.title()).toBe(SERVER_TITLE);
    expect(requestTitles).toHaveBeenCalledTimes(1);
    const answer = holdAnswers();

    act(() => task.rig.lane.upsert([entryOf("doc", { title: "Renamed" })]));
    await elapse(100);

    expect(requestTitles).toHaveBeenCalledTimes(2);
    expect(task.title()).toBe(SERVER_TITLE);

    answer();
    await elapse(5_000);

    expect(requestTitles).toHaveBeenCalledTimes(2);
  });

  it("drops the title of a deleted artifact at once", async () => {
    const task = await openIndexedTask();
    await task.holdArtifact();
    expect(task.title()).toBe(SERVER_TITLE);

    act(() => task.rig.lane.remove([markerOf("doc")]));
    await elapse(0);

    expect(task.title()).toBeNull();
    await elapse(60_000);
    expect(task.title()).toBeNull();
    expect(requestTitles).toHaveBeenCalledTimes(1);
  });

  it("never gives the old title again once a deleted artifact's task is closed", async () => {
    const task = await openIndexedTask();
    await task.holdArtifact();

    await deleteDuringRefreshThenClose(task, async () => {
      act(() => task.rig.lane.remove([markerOf("doc")]));
      await elapse(0);
    });
  });

  it("never shows the answer to a read the artifact was deleted during", async () => {
    const answer = holdAnswers();
    const task = await openIndexedTask();
    await task.holdArtifact();
    expect(requestTitles).toHaveBeenCalledTimes(1);

    act(() => task.rig.lane.remove([markerOf("doc")]));
    answer();
    await elapse(5_000);

    expect(task.titles).not.toContain(SERVER_TITLE);
    expect(task.title()).toBeNull();
  });

  it("starts no second read as the task first says the title", async () => {
    const answer = holdAnswers();
    const task = await openIndexedTask();
    expect(requestTitles).toHaveBeenCalledTimes(1);

    await task.holdArtifact();
    answer();
    await elapse(5_000);

    expect(task.title()).toBe(SERVER_TITLE);
    expect(requestTitles).toHaveBeenCalledTimes(1);
  });
});

describe("useArtifactTitle beside a task that lists all its artifacts", () => {
  it("reads a renamed artifact again once, keeping the title meanwhile", async () => {
    const task = await openListedTask();
    const answer = holdAnswers();

    await task.commit({
      ...NO_LANE_STATE_CHANGES,
      artifactUpserts: [record("Renamed", 2)],
    });
    await elapse(100);

    expect(requestTitles).toHaveBeenCalledTimes(2);
    expect(task.title()).toBe(SERVER_TITLE);

    answer();
    await elapse(5_000);

    expect(requestTitles).toHaveBeenCalledTimes(2);
  });

  it("drops the title of a deleted artifact at once", async () => {
    const task = await openListedTask();

    await task.commit(tombstone());

    expect(task.title()).toBeNull();
    await elapse(60_000);
    expect(task.title()).toBeNull();
    expect(requestTitles).toHaveBeenCalledTimes(1);
  });

  it("never gives the old title again once a deleted artifact's task is closed", async () => {
    const task = await openListedTask();

    await deleteDuringRefreshThenClose(task, () => task.commit(tombstone()));
  });
});
