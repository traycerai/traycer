/**
 * `useArtifactIndexTree` over a real session and the fake lane: what it holds
 * and covers as a reader scrolls, expands and leaves.
 */
import { act, cleanup, renderHook } from "@testing-library/react";

import { afterEach } from "vitest";

import {
  FakeEpicIndexLane,
  type FakeIndexEntry,
} from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  SORT_BY_NAME,
  indexStreamClientFactory,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";

import { createArtifactIndexSession } from "../artifact-index-stream-session";
import type { ArtifactIndexSession } from "../artifact-index-session";
import { TASK_ROOT } from "../artifact-index-tree";
import {
  useArtifactIndexTree,
  type ArtifactIndexTree,
} from "../use-artifact-index-tree";
import { NO_INDEX_WRITES } from "../index-write-overlay";

export interface Opened {
  readonly lane: FakeEpicIndexLane;
  readonly session: ArtifactIndexSession;
  /** Runs the flushes the session scheduled, inside `act`. */
  settle(): void;
}

const openedSessions: ArtifactIndexSession[] = [];

export function openOn(entries: readonly FakeIndexEntry[]): Opened {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  lane.upsert(entries);
  const tasks: (() => void)[] = [];
  const session = createArtifactIndexSession({
    epicId: "epic-tree-hook",
    streamClientFactory: indexStreamClientFactory(lane),
    schedule: (task) => tasks.push(task),
    // A clock that never moves: no reader is read ahead of, so the pages a
    // level is read in are exactly its window's.
    now: () => 0,
  });
  openedSessions.push(session);
  return {
    lane,
    session,
    settle: () => {
      act(() => {
        for (
          let task = tasks.shift();
          task !== undefined;
          task = tasks.shift()
        ) {
          task();
        }
      });
    },
  };
}

export interface Props {
  readonly opened: Opened | null;
  readonly expanded: ReadonlySet<string>;
}

export function mount(opened: Opened, expanded: ReadonlySet<string>) {
  const view = { sort: SORT_BY_NAME, writes: NO_INDEX_WRITES };
  const hook = renderHook(
    (props: Props) =>
      useArtifactIndexTree(
        props.opened?.session ?? null,
        {
          ...view,
          expanded: props.expanded,
          writes: NO_INDEX_WRITES,
        },
        TASK_ROOT,
      ),
    { initialProps: { opened, expanded } },
  );
  opened.settle();
  return hook;
}

export function setWindow(
  opened: Opened,
  tree: ArtifactIndexTree,
  start: number,
  end: number,
): void {
  act(() => {
    tree.setWindow({ start, end });
  });
  opened.settle();
}

afterEach(() => {
  cleanup();
  for (const session of openedSessions.splice(0)) session.dispose();
});
