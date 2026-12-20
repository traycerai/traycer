/**
 * Render-count regression tests using the React Profiler API.
 *
 * Asserts the projector's identity contract end-to-end: editing one
 * artifact must NOT cause a component subscribed to a sibling artifact
 * (or to an unrelated slice such as the connection pill) to re-render.
 *
 * These tests are the safety net for the "records-lane commit -> targeted slice
 * patch -> no cross-component churn" claim that justifies the refactor.
 */
import { afterEach, describe, expect, it } from "vitest";
import { Profiler, type ProfilerOnRenderCallback } from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { taskChatCensus } from "@/lib/bots-in-tasks/task-chat-census";
import { EMPTY_CHATS_SLICE } from "@/stores/epics/open-epic/types";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneArtifactRecord,
  laneTask,
  NO_LANE_STATE_CHANGES,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useStore } from "zustand";

const EPIC_ID = "epic-render-counts";

interface Session {
  readonly handle: OpenedStoreForTest;
  readonly lanes: LaneSessionDriver;
  /** Each served row's current revision; a commit serves the next one. */
  readonly revisions: Map<string, number>;
}

function newSession(epicId: string): Session {
  const lanes = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId,
        title: "Render Counts",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId,
    userId: null,
    factories: lanes.factories,
    // Explicit: every edit here is the host's commit, so this suite never
    // writes.
    writeCommand: null,
  });
  lanes.serve(laneTask({ title: "Render Counts" }));
  return { handle, lanes, revisions: new Map() };
}

let rowSeq = 0;

/** One more root spec on the records lane. */
function addSpec(session: Session): string {
  const id = `spec-${++rowSeq}`;
  session.revisions.set(id, 1);
  session.lanes.deliverStateDelta({
    ...NO_LANE_STATE_CHANGES,
    artifactUpserts: [
      laneArtifactRecord({
        id,
        kind: "spec",
        title: "New spec",
        parentId: null,
        revision: 1,
      }),
    ],
  });
  return id;
}

/**
 * One records-lane commit serving root spec `id` again under `title`, at its
 * next revision: the authoritative edit a host echoes.
 */
function renameOnLane(session: Session, id: string, title: string): void {
  const revision = (session.revisions.get(id) ?? 0) + 1;
  session.revisions.set(id, revision);
  session.lanes.deliverStateDelta({
    ...NO_LANE_STATE_CHANGES,
    artifactUpserts: [
      laneArtifactRecord({ id, kind: "spec", title, parentId: null, revision }),
    ],
  });
}

interface ProfilerSpy {
  readonly callback: ProfilerOnRenderCallback;
  readonly counts: Map<string, number>;
}

function makeSpy(): ProfilerSpy {
  const counts = new Map<string, number>();
  const callback: ProfilerOnRenderCallback = (id) => {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  };
  return { callback, counts };
}

afterEach(() => {
  cleanup();
});

describe("epic projector render-count regressions", () => {
  it("editing artifact A does NOT re-render a component subscribed to artifact B", async () => {
    const session = newSession(EPIC_ID);
    const { handle } = session;
    const idA = addSpec(session);
    const idB = addSpec(session);

    const spy = makeSpy();

    function ArtifactBView() {
      const title = useStore(handle.store, (s) =>
        Object.hasOwn(s.artifacts.byId, idB) ? s.artifacts.byId[idB].title : "",
      );
      return <span data-testid="b">{title}</span>;
    }

    render(
      <Profiler id="b" onRender={spy.callback}>
        <ArtifactBView />
      </Profiler>,
    );

    const initial = spy.counts.get("b") ?? 0;
    expect(initial).toBeGreaterThan(0);

    await act(async () => {
      renameOnLane(session, idA, "A renamed once");
      renameOnLane(session, idA, "A renamed twice");
      renameOnLane(session, idA, "A renamed thrice");
      await handle.flush();
    });

    expect(handle.store.getState().artifacts.byId[idA].title).toBe(
      "A renamed thrice",
    );
    expect(spy.counts.get("b") ?? 0).toBe(initial);
    handle.dispose();
  });

  it("editing artifact title does NOT re-render the connection-status subscriber", async () => {
    const session = newSession(EPIC_ID);
    const { handle } = session;
    const idA = addSpec(session);

    const spy = makeSpy();

    function ConnectionStatusView() {
      const status = useStore(handle.store, (s) => s.connectionStatus);
      return <span>{status}</span>;
    }

    render(
      <Profiler id="conn" onRender={spy.callback}>
        <ConnectionStatusView />
      </Profiler>,
    );

    const initial = spy.counts.get("conn") ?? 0;

    await act(async () => {
      renameOnLane(session, idA, "Title 1");
      renameOnLane(session, idA, "Title 2");
      await handle.flush();
    });

    expect(handle.store.getState().artifacts.byId[idA].title).toBe("Title 2");
    expect(spy.counts.get("conn") ?? 0).toBe(initial);
    handle.dispose();
  });

  it("tree slice stays referentially stable when only a title changes", async () => {
    const session = newSession(EPIC_ID);
    const { handle } = session;
    const id = addSpec(session);

    const spy = makeSpy();

    function RootIdsView() {
      // Subscribes to rootIds reference. Title-only edits should not bump it.
      const rootIds = useStore(handle.store, (s) => s.tree.rootIds);
      return <span>{rootIds.length}</span>;
    }

    render(
      <Profiler id="root" onRender={spy.callback}>
        <RootIdsView />
      </Profiler>,
    );
    const initial = spy.counts.get("root") ?? 0;

    await act(async () => {
      renameOnLane(session, id, "Title only");
      await handle.flush();
    });

    expect(handle.store.getState().artifacts.byId[id].title).toBe("Title only");
    expect(spy.counts.get("root") ?? 0).toBe(initial);
    handle.dispose();
  });

  it("structural change DOES re-render the rootIds subscriber", () => {
    const session = newSession(EPIC_ID);
    const { handle } = session;

    const spy = makeSpy();

    function RootIdsView() {
      const rootIds = useStore(handle.store, (s) => s.tree.rootIds);
      return <span>{rootIds.length}</span>;
    }

    render(
      <Profiler id="root" onRender={spy.callback}>
        <RootIdsView />
      </Profiler>,
    );
    const initial = spy.counts.get("root") ?? 0;

    act(() => {
      addSpec(session);
    });

    // Adding a root invalidates rootIds → at least one extra render.
    expect((spy.counts.get("root") ?? 0) - initial).toBeGreaterThanOrEqual(1);
    handle.dispose();
  });
});

it("retains each artifact census across two stores with no chats", async () => {
  const first = newSession("census-artifacts-a");
  const second = newSession("census-artifacts-b");
  try {
    const idA = addSpec(first);
    const idB = addSpec(second);
    await first.handle.flush();
    await second.handle.flush();

    const storeA = first.handle.store;
    const storeB = second.handle.store;
    const stateA = storeA.getState();
    const stateB = storeB.getState();
    expect(stateA.chats.allIds).toBe(EMPTY_CHATS_SLICE.allIds);
    expect(stateB.chats.allIds).toBe(stateA.chats.allIds);
    const before = taskChatCensus(stateA);
    expect(taskChatCensus(stateB).artifactIds).toEqual(new Set([idB]));
    const after = taskChatCensus(stateA);
    expect(after.artifactIds).toEqual(new Set([idA]));

    const viewA = renderHook(() => useStore(storeA, taskChatCensus));
    const mountedA = viewA.result.current;
    renderHook(() => useStore(storeB, taskChatCensus));
    await act(async () => {
      renameOnLane(first, idA, "Renamed without changing artifact membership");
      await first.handle.flush();
    });
    expect(storeA.getState().artifacts.allIds).toBe(stateA.artifacts.allIds);
    expect(after).toBe(before);
    expect(viewA.result.current).toBe(mountedA);
  } finally {
    cleanup();
    first.handle.dispose();
    second.handle.dispose();
  }
});
