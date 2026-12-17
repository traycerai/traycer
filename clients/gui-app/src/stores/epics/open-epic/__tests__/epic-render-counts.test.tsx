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
import { act, cleanup, render } from "@testing-library/react";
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
}

function newSession(): Session {
  const lanes = createLaneSessionDriver({
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Render Counts",
        permissionRole: "editor",
      }),
    ),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: null,
    factories: lanes.factories,
    // A rename stamps an optimistic overlay, then reaches the host, which
    // accepts it.
    writeCommand: () => Promise.resolve({ hostId: "host-1" }),
  });
  lanes.serve(laneTask({ title: "Render Counts" }));
  return { handle, lanes };
}

let rowSeq = 0;

/** One more root spec on the records lane. */
function addSpec(session: Session): string {
  const id = `spec-${++rowSeq}`;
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
    const session = newSession();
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
      await handle.store.getState().beginRenameMutation(idA, "A renamed once");
      await handle.store.getState().beginRenameMutation(idA, "A renamed twice");
      await handle.store
        .getState()
        .beginRenameMutation(idA, "A renamed thrice");
      await handle.flush();
    });

    expect(handle.store.getState().artifacts.byId[idA].title).toBe(
      "A renamed thrice",
    );
    expect(spy.counts.get("b") ?? 0).toBe(initial);
    handle.dispose();
  });

  it("editing artifact title does NOT re-render the connection-status subscriber", async () => {
    const session = newSession();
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
      await handle.store.getState().beginRenameMutation(idA, "Title 1");
      await handle.store.getState().beginRenameMutation(idA, "Title 2");
    });

    expect(spy.counts.get("conn") ?? 0).toBe(initial);
    handle.dispose();
  });

  it("tree slice stays referentially stable when only a title changes", async () => {
    const session = newSession();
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
      await handle.store.getState().beginRenameMutation(id, "Title only");
    });

    expect(spy.counts.get("root") ?? 0).toBe(initial);
    handle.dispose();
  });

  it("structural change DOES re-render the rootIds subscriber", () => {
    const session = newSession();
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
