import { type Dispatch, useEffect, useMemo } from "react";
import type { ComputerClient, Task } from "../../client";
import type { Readable } from "../../live/directory/plane";
import { openTask, type TaskLive } from "../../live/directory/task";
import { tasksById, type TaskLookup } from "../../live/directory/tasks-by-id";
import { useReadable } from "../../live/directory/use-readable";
import type { ChatPatch, Frame, FrameAction } from "./frame";
import { toast } from "./toast";

/** A readable of something that never changes. */
export function fixed<Value>(value: Value): Readable<Value> {
  return { get: () => value, subscribe: () => () => undefined };
}
const NO_TASKS = fixed<ReadonlyMap<string, TaskLookup>>(new Map());
const NO_TASK = fixed<TaskLive | null>(null);

/**
 * Keeps the open tasks and chats true to the server while the app is open: new
 * titles, and tasks that were deleted. It draws nothing, so that a busy task
 * does not draw the whole frame with each change.
 */
export function FrameWatch({
  computer,
  frame,
  dispatch,
}: {
  computer: ComputerClient | null;
  frame: Frame;
  dispatch: Dispatch<FrameAction>;
}) {
  const live = computer?.remote ? computer : null;
  const ids = frame.tabs
    .map((tab) => tab.task.id)
    .sort()
    .join(" ");
  const tasks = useReadable(
    useMemo(
      () => (live && ids ? tasksById(live, ids.split(" ")) : NO_TASKS),
      [live, ids],
    ),
  );
  useEffect(() => {
    const found: Task[] = [];
    const gone = new Set<string>();
    for (const [id, lookup] of tasks) {
      if (lookup.state === "gone") gone.add(id);
      if (lookup.state === "found")
        found.push({
          id,
          title: lookup.row.title,
          placement: lookup.row,
          ...(lookup.row.kind ? { kind: lookup.row.kind } : {}),
          ...(lookup.pinned === null ? {} : { pinned: lookup.pinned }),
        });
    }
    if (found.length) dispatch({ type: "refresh", tasks: found, chats: [] });
    if (gone.size) dispatch({ type: "gone", taskIds: gone });
  }, [tasks, dispatch]);

  const { place } = frame;
  const taskId = place.kind === "home" ? null : place.task.id;
  const title = place.kind === "home" ? "" : place.task.title;
  const task = useReadable<TaskLive | null>(
    useMemo(
      () => (live && taskId ? openTask(live, taskId) : NO_TASK),
      [live, taskId],
    ),
  );
  const rows = task?.rows;
  const sessionHostId = task?.sessionHostId;
  useEffect(() => {
    if (!rows) return;
    const chats = rows.map((row): ChatPatch => ({
      id: row.id,
      ...(row.title.trim() ? { title: row.title } : {}),
      appearance: row.appearance,
      parentId: row.parentId,
      threadOf: row.threadOf,
      archived: row.archivedAt !== null,
      // `undefined` is this computer, and must replace the one it moved from.
      ...(row.hostId === null
        ? {}
        : {
            remoteHostId: row.hostId === sessionHostId ? undefined : row.hostId,
          }),
      ...(row.chatKind
        ? { kind: row.chatKind === "agent" ? "worker" : row.chatKind }
        : {}),
    }));
    dispatch({ type: "refresh", tasks: [], chats });
  }, [rows, sessionHostId, dispatch]);
  const deleted = task?.deleted ?? false;
  useEffect(() => {
    if (!deleted || !taskId) return;
    toast({ message: `“${title}” was deleted.` });
    dispatch({ type: "gone", taskIds: new Set([taskId]) });
    // The title is read once, for the words.
  }, [deleted, taskId, dispatch]);
  return null;
}
