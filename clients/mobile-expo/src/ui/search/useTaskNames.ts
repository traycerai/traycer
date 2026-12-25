import { useMemo, useSyncExternalStore } from "react";
import type { ChatSearchTask } from "@/lib/chat-search/chat-search-results";
import type { ComputerClient } from "../../client";
import { createPlane, type Readable } from "../../live/directory/plane";
import { tasksById, type TaskLookup } from "../../live/directory/tasks-by-id";
import { useIds } from "../inbox/useIds";
import type { SearchState } from "./run";

export type TaskNames = ReadonlyMap<string, ChatSearchTask>;
type Lookups = ReadonlyMap<string, TaskLookup | ChatSearchTask>;

const idle = () => () => undefined;
const none: Lookups = new Map();
const nothing: Readable<Lookups> = { get: () => none, subscribe: idle };
const samples = new WeakMap<ComputerClient, Readable<Lookups>>();

function sampleNames(computer: ComputerClient): Readable<Lookups> {
  const held = samples.get(computer);
  if (held) return held;
  const names = createPlane(none, (plane) => {
    computer.tasks().then(
      (tasks) =>
        plane.set(
          new Map(
            tasks.map(({ id, title, kind }) => [
              id,
              { title, kind: kind ?? null, appearance: null },
            ]),
          ),
        ),
      () => undefined,
    );
    return () => undefined;
  });
  samples.set(computer, names);
  return names;
}

/**
 * The tasks these results belong to, by id. One not read yet is left out.
 * While `paused` they stay as they were last read.
 */
export function useTaskNames(
  computer: ComputerClient,
  state: SearchState | null,
  paused: boolean,
): TaskNames {
  const ids = useIds(
    state?.kind === "ready"
      ? [...state.results.chatMatches, ...state.results.messageMatches].map(
          ({ epicId }) => epicId,
        )
      : [],
  );
  const source = useMemo<Readable<Lookups>>(
    () =>
      ids.length === 0
        ? nothing
        : computer.remote
          ? tasksById(computer, ids)
          : sampleNames(computer),
    [computer, ids],
  );
  const lookups = useSyncExternalStore(
    paused ? idle : source.subscribe,
    source.get,
  );
  return useMemo(() => {
    const names = new Map<string, ChatSearchTask>();
    for (const [id, task] of lookups)
      if (!("state" in task)) names.set(id, task);
      else if (task.state === "found")
        names.set(id, {
          title: task.row.title,
          kind: task.row.kind ?? null,
          appearance: null,
        });
    return names;
  }, [lookups]);
}
