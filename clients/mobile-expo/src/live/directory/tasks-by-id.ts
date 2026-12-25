import { replaceEqualDeep } from "@tanstack/react-query";
import type { ComputerClient } from "../../client";
import { afterCurrent } from "./after-current";
import { keptRead } from "./kept-read";
import { onHistoryChange } from "./organization/view";
import { createPlane, perHome, type Readable } from "./plane";
import { homeOf, linkOf } from "./rpc";
import { readTaskContexts, type TaskContexts } from "./task-contexts";
import { taskEditsSince, watchTaskEdits, type TaskEdit } from "./task-edits";
import { editedRow, taskRowOf, type TaskRow } from "./task-rows";

export type TaskLookup =
  | ({ readonly state: "found" } & TaskRow)
  /** The computer says the task was deleted. */
  | { readonly state: "gone" }
  /** Not read yet, or the computer could not tell. */
  | { readonly state: "unknown" };

const UNKNOWN: TaskLookup = { state: "unknown" };
const GONE: TaskLookup = { state: "gone" };
const KEPT = 200;

/** What the last read said of each task, so a new set of ids starts known. */
const lookupsOf = perHome(() => new Map<string, TaskLookup>());

function lookupOf(
  { rows, results, ownerAnswered }: TaskContexts,
  taskId: string,
  hostId: string,
): TaskLookup {
  if (results.get(taskId)?.status === "confirmed-absent") return GONE;
  const task = rows.get(taskId);
  const found = task === undefined ? null : taskRowOf(task, hostId);
  if (found === null) return UNKNOWN;
  return {
    state: "found",
    ...found,
    row: ownerAnswered.has(taskId)
      ? found.row
      : { ...found.row, ownerUnverified: true },
  };
}

/** These tasks wherever they are listed, such as the ones open in tabs. */
export function tasksById(
  computer: ComputerClient,
  ids: readonly string[],
): Readable<ReadonlyMap<string, TaskLookup>> {
  const remote = linkOf(homeOf(computer));
  const lookups = lookupsOf(computer);
  let readAt = 0;

  function shown(id: string, edit: TaskEdit | undefined): TaskLookup {
    const lookup = lookups.get(id) ?? UNKNOWN;
    if (edit?.deleted === true) return GONE;
    if (lookup.state !== "found" || edit === undefined) return lookup;
    const edited: TaskLookup = { state: "found", ...editedRow(lookup, edit) };
    return replaceEqualDeep(plane.get().get(id) ?? edited, edited);
  }

  function publish(): void {
    const edits = taskEditsSince(remote, readAt);
    const held = plane.get();
    const next = new Map<string, TaskLookup>();
    for (const id of ids) next.set(id, shown(id, edits.get(id)));
    if (
      next.size === held.size &&
      ids.every((id) => next.get(id) === held.get(id))
    )
      return;
    plane.set(next);
  }

  const reads = keptRead(remote, "epic.getTaskContexts", 0, async (signal) => {
    const startedAt = Date.now();
    const contexts = await readTaskContexts(remote, ids, signal);
    readAt = startedAt;
    for (const id of ids) {
      const lookup = lookupOf(contexts, id, remote.hostId);
      const held = lookups.get(id);
      lookups.delete(id);
      lookups.set(
        id,
        lookup.state === "unknown"
          ? (held ?? lookup)
          : replaceEqualDeep(held, lookup),
      );
    }
    for (const id of [...lookups.keys()].slice(0, -KEPT)) lookups.delete(id);
    publish();
  });

  const catchUp = afterCurrent(reads.run);

  const plane = createPlane<ReadonlyMap<string, TaskLookup>>(new Map(), () => {
    const stops = [
      reads.watch(),
      watchTaskEdits(remote, publish, () => void reads.run()),
      onHistoryChange(computer, (change) => {
        if (change === "every-list") catchUp();
      }),
    ];
    publish();
    return () => {
      for (const stop of stops) stop();
    };
  });
  publish();
  return { get: plane.get, subscribe: plane.subscribe };
}
