/**
 * `useArtifactIndexTree` with this device's writes in flight: the tree it
 * draws, the served tree a selection and an authority check read, and the
 * mapping of a `locate` offset.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { EpicIndexLevelKey } from "@traycer/protocol/host/epic/index-subscribe";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  SORT_BY_NAME,
  entryOf,
  indexStreamClientFactory,
  levelKey,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { createArtifactIndexSession } from "../artifact-index-stream-session";
import type { ArtifactIndexSession } from "../artifact-index-session";
import {
  artifactIndexTreeRowAt,
  artifactIndexTreeSelectionLayout,
  type ArtifactIndexTreeLayout,
  TASK_ROOT,
} from "../artifact-index-tree";
import { NO_INDEX_WRITES, type IndexWrites } from "../index-write-overlay";
import { useArtifactIndexTree } from "../use-artifact-index-tree";
import { readArtifactPin } from "../use-artifact-pin";

const sessions: ArtifactIndexSession[] = [];

afterEach(() => {
  cleanup();
  for (const session of sessions.splice(0)) session.dispose();
});

function under(artifactId: string): EpicIndexLevelKey {
  return levelKey({ kind: "artifact", artifactId }, SORT_BY_NAME);
}

function openTask(): {
  readonly session: ArtifactIndexSession;
  readonly moved: () => IndexWrites;
  readonly settle: () => void;
} {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert([
    entryOf("m1", {}),
    entryOf("q", {}),
    entryOf("b1", { parentId: "q" }),
    entryOf("z1", { parentId: "q" }),
  ]);
  const tasks: (() => void)[] = [];
  const session = createArtifactIndexSession({
    epicId: "epic-tree-writes",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    now: () => 0,
  });
  sessions.push(session);
  const settle = (): void => {
    act(() => {
      for (let task = tasks.shift(); task !== undefined; task = tasks.shift())
        task();
    });
  };
  session.acquirePin("m1", "row");
  settle();
  return {
    session,
    settle,
    moved: () => {
      const view = readArtifactPin(session, "m1", "row");
      if (view.state !== "live") throw new Error("m1 has no live pin");
      return {
        overlay: new Map([
          [
            "move-m1",
            {
              kind: "reparent" as const,
              requestId: "move-m1",
              nodeId: "m1",
              parentId: "q",
              baseline: null,
              landed: false,
            },
          ],
        ]),
        identities: new Map([
          [
            "move-m1",
            {
              kind: view.row.artifact.kind,
              createdAt: view.row.artifact.createdAt,
            },
          ],
        ]),
        pinnedRows: new Map([["m1", view.row]]),
        confirmed: new Map(),
        childDeltas: new Map(),
      };
    },
  };
}

function ids(tree: { layout: ArtifactIndexTreeLayout }): string[] {
  const found: string[] = [];
  for (let index = 0; index < tree.layout.root.flatSize; index += 1) {
    const row = artifactIndexTreeRowAt(tree.layout, index);
    if (row?.kind === "artifact") found.push(row.row.artifact.id);
  }
  return found;
}

function mount(
  session: ArtifactIndexSession,
  settle: () => void,
  writes: IndexWrites,
) {
  const hook = renderHook(
    (props: { readonly writes: IndexWrites }) =>
      useArtifactIndexTree(
        session,
        {
          sort: SORT_BY_NAME,
          expanded: new Set(["q"]),
          writes: props.writes,
        },
        TASK_ROOT,
      ),
    { initialProps: { writes } },
  );
  settle();
  act(() => hook.result.current.setWindow({ start: 0, end: 10 }));
  settle();
  return hook;
}

describe("useArtifactIndexTree with writes in flight", () => {
  it("is the served tree itself while no write is in flight", () => {
    const { session, settle } = openTask();

    const hook = mount(session, settle, NO_INDEX_WRITES);

    expect(hook.result.current.servedLayout).toBe(hook.result.current.layout);
  });

  it("draws the move, while the served tree and its selection layout are as with none", () => {
    const task = openTask();
    const none = mount(task.session, task.settle, NO_INDEX_WRITES);
    const servedBefore = artifactIndexTreeSelectionLayout(
      none.result.current.servedLayout,
    );
    const servedIds = ids(none.result.current);

    const hook = mount(task.session, task.settle, task.moved());

    expect(ids(hook.result.current)).not.toEqual(servedIds);
    expect(hook.result.current.servedLayout).not.toBe(
      hook.result.current.layout,
    );
    expect(ids({ layout: hook.result.current.servedLayout })).toEqual(
      servedIds,
    );
    expect(
      artifactIndexTreeSelectionLayout(hook.result.current.servedLayout),
    ).toEqual(servedBefore);
  });

  it("maps a locate offset of the lane to the drawn row, and a hidden row to none", () => {
    const task = openTask();
    const hook = mount(task.session, task.settle, task.moved());
    const { result } = hook;

    // The lane's root lists m1 then q; m1 is drawn under q, not at the root.
    expect(result.current.indexOf(ROOT_LEVEL, 0)).toBeNull();
    expect(result.current.indexOf(ROOT_LEVEL, 1)).toBe(0);
    // The lane's b1 and z1 are q's rows 0 and 1, with m1 drawn between them.
    expect(result.current.indexOf(under("q"), 0)).toBe(1);
    expect(result.current.indexOf(under("q"), 1)).toBe(3);
  });
});
